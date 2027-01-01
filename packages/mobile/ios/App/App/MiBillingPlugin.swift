import Foundation
import StoreKit
import UIKit
import Capacitor

/// Zero-server StoreKit 2 consumable tip jar plugin for iOS / iPadOS.
/// - Strictly scoped to `dev.cmwang.mibandpulse.tip.<suffix>` product IDs (max 16 per query).
/// - Requires no `.entitlements` file (compatible with unsigned CI archives).
/// - Observes `Transaction.updates` and drains `Transaction.unfinished` so interrupted or
///   Ask-to-Buy approved tips are cleanly finished without stalling future purchases.
@objc(MiBillingPlugin)
public class MiBillingPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MiBillingPlugin"
    public let jsName = "MiBilling"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getTipProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchaseTip", returnType: CAPPluginReturnPromise)
    ]

    static let tipProductPrefix = "dev.cmwang.mibandpulse.tip."
    static let maxTipProductIds = 16

    private let billingLock = NSLock()
    private var billingTransactionTask: Task<Void, Never>?
    private var billingPurchaseInFlight = false
    private var cachedTipProducts: [String: Product] = [:]
    private var finishingTipTransactionTasks: [UInt64: Task<Void, Never>] = [:]

    override public func load() {
        super.load()
        startBillingTransactionObserverIfNeeded()
    }

    deinit {
        billingLock.lock()
        billingTransactionTask?.cancel()
        billingTransactionTask = nil
        cachedTipProducts.removeAll()
        for task in finishingTipTransactionTasks.values {
            task.cancel()
        }
        finishingTipTransactionTasks.removeAll()
        billingLock.unlock()
    }

    static func isValidTipProductId(_ raw: String) -> Bool {
        guard raw.hasPrefix(tipProductPrefix) else { return false }
        let suffix = raw.dropFirst(tipProductPrefix.count)
        guard !suffix.isEmpty, suffix.count <= 40 else { return false }
        for scalar in suffix.unicodeScalars {
            let v = scalar.value
            let isLower = v >= 97 && v <= 122
            let isDigit = v >= 48 && v <= 57
            let isUnderscore = v == 95
            if !isLower && !isDigit && !isUnderscore {
                return false
            }
        }
        return true
    }

    private func finishTipTransaction(_ transaction: Transaction) async {
        let txId = transaction.id
        billingLock.lock()
        if let existing = finishingTipTransactionTasks[txId] {
            billingLock.unlock()
            await existing.value
            return
        }
        let task = Task<Void, Never> {
            await transaction.finish()
        }
        finishingTipTransactionTasks[txId] = task
        billingLock.unlock()
        await task.value
        billingLock.lock()
        finishingTipTransactionTasks.removeValue(forKey: txId)
        billingLock.unlock()
    }

    private func cacheTipProducts(_ products: [String: Product]) {
        billingLock.lock()
        for (id, product) in products {
            cachedTipProducts[id] = product
        }
        billingLock.unlock()
    }

    private func clearBillingPurchaseInFlight() {
        billingLock.lock()
        billingPurchaseInFlight = false
        billingLock.unlock()
    }

    private func finishVerifiedTipTransactionIfNeeded(_ verification: VerificationResult<Transaction>) async {
        guard case .verified(let transaction) = verification else { return }
        guard Self.isValidTipProductId(transaction.productID) else { return }
        await finishTipTransaction(transaction)
    }

    private func startBillingTransactionObserverIfNeeded() {
        billingLock.lock()
        if billingTransactionTask != nil {
            billingLock.unlock()
            return
        }
        let task = Task.detached(priority: .utility) { [weak self] in
            await withTaskGroup(of: Void.self) { group in
                group.addTask { [weak self] in
                    for await verification in Transaction.updates {
                        if Task.isCancelled { break }
                        await self?.finishVerifiedTipTransactionIfNeeded(verification)
                    }
                }
                group.addTask { [weak self] in
                    await self?.drainUnfinishedTipTransactions()
                }
                await group.waitForAll()
            }
        }
        billingTransactionTask = task
        billingLock.unlock()
    }

    private func drainUnfinishedTipTransactions() async {
        for await verification in Transaction.unfinished {
            if Task.isCancelled { break }
            await finishVerifiedTipTransactionIfNeeded(verification)
        }
    }

    private func parseRequestedTipProductIds(_ call: CAPPluginCall) -> [String]? {
        guard let rawArray = call.getArray("productIds"), !rawArray.isEmpty else {
            return nil
        }
        guard rawArray.count <= Self.maxTipProductIds else {
            return nil
        }
        var seen = Set<String>()
        var result: [String] = []
        result.reserveCapacity(rawArray.count)
        for item in rawArray {
            guard let id = item as? String, Self.isValidTipProductId(id) else {
                return nil
            }
            if seen.insert(id).inserted {
                result.append(id)
            }
        }
        return result.isEmpty ? nil : result
    }

    @objc public func getTipProducts(_ call: CAPPluginCall) {
        guard let requestedIds = parseRequestedTipProductIds(call) else {
            call.reject("Invalid tip productIds", "INVALID_ARGUMENT")
            return
        }
        startBillingTransactionObserverIfNeeded()
        guard AppStore.canMakePayments else {
            call.resolve(["available": false, "products": []])
            return
        }

        Task { [weak self] in
            guard let self = self else {
                call.resolve(["available": false, "products": []])
                return
            }
            await self.drainUnfinishedTipTransactions()
            do {
                let fetched = try await Product.products(for: Set(requestedIds))
                var byId: [String: Product] = [:]
                for product in fetched where product.type == .consumable && Self.isValidTipProductId(product.id) {
                    byId[product.id] = product
                }
                self.cacheTipProducts(byId)

                var ordered: [[String: Any]] = []
                ordered.reserveCapacity(byId.count)
                for id in requestedIds {
                    guard let product = byId[id] else { continue }
                    let micros = NSDecimalNumber(decimal: product.price).multiplying(byPowerOf10: 6).int64Value
                    ordered.append([
                        "id": product.id,
                        "title": product.displayName,
                        "description": product.description,
                        "displayPrice": product.displayPrice,
                        "priceMicros": micros,
                        "currencyCode": product.priceFormatStyle.currencyCode
                    ])
                }
                call.resolve([
                    "available": true,
                    "products": ordered
                ])
            } catch {
                call.resolve([
                    "available": false,
                    "products": []
                ])
            }
        }
    }

    @objc public func purchaseTip(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"), Self.isValidTipProductId(productId) else {
            call.reject("Invalid tip productId", "INVALID_ARGUMENT")
            return
        }
        startBillingTransactionObserverIfNeeded()
        guard AppStore.canMakePayments else {
            call.reject("In-app purchases are not allowed on this device", "BILLING_UNAVAILABLE")
            return
        }

        billingLock.lock()
        if billingPurchaseInFlight {
            billingLock.unlock()
            call.reject("Another purchase is already in progress", "PURCHASE_IN_PROGRESS")
            return
        }
        billingPurchaseInFlight = true
        let cached = cachedTipProducts[productId]
        billingLock.unlock()

        Task { [weak self] in
            guard let self = self else {
                call.reject("Plugin unavailable", "BILLING_UNAVAILABLE")
                return
            }
            defer {
                self.clearBillingPurchaseInFlight()
            }

            do {
                let product: Product
                if let existing = cached {
                    product = existing
                } else {
                    let fetched = try await Product.products(for: [productId])
                    guard let found = fetched.first(where: { $0.id == productId && $0.type == .consumable }) else {
                        call.reject("Tip product not found", "PRODUCT_NOT_FOUND")
                        return
                    }
                    self.cacheTipProducts([productId: found])
                    product = found
                }

                let purchaseResult: Product.PurchaseResult
                if #available(iOS 17.0, *),
                   let scene = await MainActor.run(body: { self.bridge?.viewController?.view.window?.windowScene }) {
                    purchaseResult = try await product.purchase(confirmIn: scene)
                } else {
                    purchaseResult = try await product.purchase()
                }

                switch purchaseResult {
                case .success(let verification):
                    switch verification {
                    case .verified(let transaction):
                        await self.finishTipTransaction(transaction)
                        call.resolve([
                            "status": "purchased",
                            "productId": productId,
                            "transactionId": String(transaction.id)
                        ])
                    case .unverified:
                        call.reject("Transaction verification failed", "VERIFICATION_FAILED")
                    }
                case .userCancelled:
                    call.resolve([
                        "status": "cancelled",
                        "productId": productId
                    ])
                case .pending:
                    call.resolve([
                        "status": "pending",
                        "productId": productId
                    ])
                @unknown default:
                    call.reject("Unknown purchase result", "PURCHASE_FAILED")
                }
            } catch {
                if let purchaseError = error as? Product.PurchaseError {
                    switch purchaseError {
                    case .productUnavailable:
                        call.reject("Tip product not found", "PRODUCT_NOT_FOUND")
                        return
                    case .purchaseNotAllowed:
                        call.reject("In-app purchases are not allowed on this device", "BILLING_UNAVAILABLE")
                        return
                    case .invalidQuantity:
                        call.reject("Invalid tip purchase quantity", "INVALID_ARGUMENT")
                        return
                    default:
                        break
                    }
                }
                if let skError = error as? StoreKitError {
                    switch skError {
                    case .userCancelled:
                        call.resolve([
                            "status": "cancelled",
                            "productId": productId
                        ])
                        return
                    case .notAvailableInStorefront, .notEntitled:
                        call.reject("In-app purchase is not available in this storefront", "BILLING_UNAVAILABLE")
                        return
                    case .networkError:
                        call.reject("Network error during purchase", "NETWORK_ERROR")
                        return
                    default:
                        break
                    }
                }
                call.reject("Purchase failed", "PURCHASE_FAILED")
            }
        }
    }
}
