#!/usr/bin/env node
/**
 * Architecture boundary & static hygiene checker for MiBand Pulse monorepo.
 *
 * Uses the TypeScript compiler AST (`ts.createSourceFile`) with lexical scope tracking
 * so template literal expressions, ternaries, regex literals, dynamic `import()`,
 * extensionless/normalized relative imports, globalThis/self bracket & destructuring
 * accesses, and quoted SQLite table names are analyzed accurately.
 *
 * Enforces:
 *  1. `packages/mobile/src/native/` never imports `@miband-pulse/web` (or any path inside `packages/web`).
 *  2. `packages/core/src/analytics/` and `packages/core/src/storage/` never import `packages/core/src/miclient`.
 *  3. `packages/core/src/` never references browser-only DOM globals (`window`, `document`, `localStorage`, `sessionStorage`).
 *  4. `packages/core/src/` has zero circular relative imports (strict DAG).
 *  5. Metric SQLite table DDL (`CREATE TABLE ... heart_rate_samples|...`) lives only in `packages/core/src/storage/schema.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_PKG_ROOT = path.join(ROOT, 'packages/web');
const CORE_MICLIENT_ROOT = path.join(ROOT, 'packages/core/src/miclient');
const BROWSER_GLOBALS = new Set(['window', 'document', 'localStorage', 'sessionStorage']);
const GLOBAL_OBJECT_IDENTIFIERS = new Set(['globalThis', 'self']);
const MOBILE_WEB_PKG_RE = /^@miband-pulse\/web(?:\/|$)/;
const METRIC_TABLE_DDL_RE =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"|`|\[)?(?:heart_rate_samples|resting_hr_daily|sleep_sessions|spo2_samples|stress_samples|steps_hourly|calories_hourly|workouts|meal_logs|ai_profiles|ai_chat_messages)(?:"|`|\])?)(?![\w$])/i;

function walkTs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__') continue;
      out.push(...walkTs(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function rel(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, '/');
}

function isPathWithin(targetPath, rootPath) {
  const normalizedTarget = path.resolve(targetPath);
  const normalizedRoot = path.resolve(rootPath);
  return (
    normalizedTarget === normalizedRoot ||
    normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)
  );
}

export function isForbiddenMobileWebSpecifier(fromFile, spec, webRoot = WEB_PKG_ROOT) {
  if (MOBILE_WEB_PKG_RE.test(spec)) return true;
  if (!spec.startsWith('.')) return false;
  const resolved = path.resolve(path.dirname(fromFile), spec);
  return isPathWithin(resolved, webRoot);
}

export function isForbiddenCoreMiclientSpecifier(fromFile, spec, miclientRoot = CORE_MICLIENT_ROOT) {
  if (!spec.startsWith('.')) return false;
  const stripped = spec.replace(/\.(?:[cm]?[jt]sx?)$/, '');
  const resolved = path.resolve(path.dirname(fromFile), stripped);
  return isPathWithin(resolved, miclientRoot);
}

export function parseSourceFile(filePath, text) {
  const kind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, kind);
}

/**
 * Collects all static import/export specifiers, dynamic `import('...')`, `require('...')`,
 * and TypeScript `import('...').Type` module specifiers from a parsed SourceFile.
 */
export function collectModuleSpecifiers(sf) {
  const specs = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (
        ts.isStringLiteralLike(firstArg) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      ) {
        specs.push(firstArg.text);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specs.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

function unwrapExpr(expr) {
  let cur = expr;
  while (cur) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isNonNullExpression(cur)
    ) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function collectBindingNames(binding, targetSet) {
  if (!binding) return;
  if (ts.isIdentifier(binding)) {
    targetSet.add(binding.text);
  } else if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
    for (const el of binding.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(el.name, targetSet);
      }
    }
  }
}

function isFunctionLikeNode(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function collectHoistedVars(rootNode, targetSet) {
  const walk = (n) => {
    if (n !== rootNode && isFunctionLikeNode(n)) return;
    if (ts.isVariableDeclarationList(n) && (n.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
      for (const decl of n.declarations) {
        collectBindingNames(decl.name, targetSet);
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(rootNode);
}

function collectStatementsScopeNames(statements, targetSet) {
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, targetSet);
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      targetSet.add(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      targetSet.add(stmt.name.text);
    } else if (ts.isEnumDeclaration(stmt)) {
      targetSet.add(stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const clause = stmt.importClause;
      if (clause.name) targetSet.add(clause.name.text);
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          targetSet.add(clause.namedBindings.name.text);
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const spec of clause.namedBindings.elements) {
            targetSet.add(spec.name.text);
          }
        }
      }
    }
  }
}

function isShadowed(name, scopeStack) {
  for (let i = scopeStack.length - 1; i >= 0; i--) {
    if (scopeStack[i].has(name)) return true;
  }
  return false;
}

function isUnshadowedGlobalObject(expr, scopeStack) {
  const inner = unwrapExpr(expr);
  return (
    inner != null &&
    ts.isIdentifier(inner) &&
    GLOBAL_OBJECT_IDENTIFIERS.has(inner.text) &&
    !isShadowed(inner.text, scopeStack)
  );
}

function extractPropertyKeyName(propNameNode) {
  if (!propNameNode) return null;
  if (ts.isIdentifier(propNameNode) || ts.isStringLiteralLike(propNameNode)) {
    return propNameNode.text;
  }
  if (ts.isComputedPropertyName(propNameNode)) {
    const inner = unwrapExpr(propNameNode.expression);
    if (inner && ts.isStringLiteralLike(inner)) return inner.text;
  }
  return null;
}

/**
 * Returns browser-only DOM global identifiers referenced as runtime values in `sf`,
 * tracking lexical scopes so local parameters/variables named `window` are not flagged,
 * while catching direct references, `globalThis`/`self` property & bracket reads (even
 * through parentheses or type assertions), and destructuring from `globalThis`/`self`.
 */
export function findBrowserGlobalReferences(sf) {
  const found = [];
  const scopeStack = [];

  const pushScope = (names) => scopeStack.push(names);
  const popScope = () => scopeStack.pop();

  const visit = (node) => {
    // Skip pure type-level constructs (never execute at runtime)
    if (
      ts.isTypeNode(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node)
    ) {
      return;
    }

    // Track lexical scope boundaries
    let pushed = false;
    if (ts.isSourceFile(node)) {
      const names = new Set();
      collectStatementsScopeNames(node.statements, names);
      collectHoistedVars(node, names);
      pushScope(names);
      pushed = true;
    } else if (isFunctionLikeNode(node)) {
      const names = new Set();
      if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name) {
        names.add(node.name.text);
      }
      for (const param of node.parameters) {
        collectBindingNames(param.name, names);
      }
      if (node.body) {
        collectHoistedVars(node.body, names);
      }
      pushScope(names);
      pushed = true;
    } else if (ts.isBlock(node)) {
      const names = new Set();
      collectStatementsScopeNames(node.statements, names);
      pushScope(names);
      pushed = true;
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      const names = new Set();
      collectBindingNames(node.variableDeclaration.name, names);
      pushScope(names);
      pushed = true;
    } else if (
      (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.initializer)
    ) {
      const names = new Set();
      for (const decl of node.initializer.declarations) {
        collectBindingNames(decl.name, names);
      }
      pushScope(names);
      pushed = true;
    } else if (ts.isClassExpression(node) && node.name) {
      pushScope(new Set([node.name.text]));
      pushed = true;
    }

    try {
      // 1. Property access on globalThis / self (e.g. `(globalThis as any).window`, `self.document`)
      if (
        ts.isPropertyAccessExpression(node) &&
        BROWSER_GLOBALS.has(node.name.text) &&
        isUnshadowedGlobalObject(node.expression, scopeStack)
      ) {
        found.push(node.name.text);
      }

      // 2. Bracket access on globalThis / self (e.g. `globalThis['window']`, `(self as any)["localStorage"]`)
      if (ts.isElementAccessExpression(node) && isUnshadowedGlobalObject(node.expression, scopeStack)) {
        const arg = unwrapExpr(node.argumentExpression);
        if (arg && ts.isStringLiteralLike(arg) && BROWSER_GLOBALS.has(arg.text)) {
          found.push(arg.text);
        }
      }

      // 3. Destructuring from globalThis / self (`const { window: w } = globalThis`, `({ document } = self)`)
      if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer &&
        isUnshadowedGlobalObject(node.initializer, scopeStack)
      ) {
        for (const el of node.name.elements) {
          const propName = el.propertyName
            ? extractPropertyKeyName(el.propertyName)
            : ts.isIdentifier(el.name)
              ? el.name.text
              : null;
          if (propName && BROWSER_GLOBALS.has(propName)) {
            found.push(propName);
          }
        }
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isUnshadowedGlobalObject(node.right, scopeStack)
      ) {
        const lhs = unwrapExpr(node.left);
        if (lhs && ts.isObjectLiteralExpression(lhs)) {
          for (const prop of lhs.properties) {
            const propName = ts.isShorthandPropertyAssignment(prop)
              ? prop.name.text
              : ts.isPropertyAssignment(prop)
                ? extractPropertyKeyName(prop.name)
                : null;
            if (propName && BROWSER_GLOBALS.has(propName)) {
              found.push(propName);
            }
          }
        }
      }

      // 4. Direct identifier reference (`window`, `document`, `localStorage`, `sessionStorage`)
      if (ts.isIdentifier(node) && BROWSER_GLOBALS.has(node.text)) {
        const parent = node.parent;
        let isNonReference = false;

        if (parent) {
          if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
            // `globalThis.window` & `self.window` are already captured in rule #1 above
            isNonReference = true;
          } else if (
            (ts.isPropertyAssignment(parent) ||
              ts.isPropertySignature(parent) ||
              ts.isPropertyDeclaration(parent) ||
              ts.isMethodDeclaration(parent) ||
              ts.isMethodSignature(parent) ||
              ts.isGetAccessorDeclaration(parent) ||
              ts.isSetAccessorDeclaration(parent) ||
              ts.isEnumMember(parent) ||
              ts.isParameter(parent) ||
              ts.isTypeAliasDeclaration(parent) ||
              ts.isInterfaceDeclaration(parent) ||
              ts.isClassDeclaration(parent) ||
              ts.isClassExpression(parent) ||
              ts.isFunctionDeclaration(parent) ||
              ts.isFunctionExpression(parent) ||
              ts.isTypeParameterDeclaration(parent) ||
              ts.isLabeledStatement(parent) ||
              ts.isBreakOrContinueStatement(parent) ||
              ts.isJsxAttribute(parent)) &&
            parent.name === node
          ) {
            isNonReference = true;
          } else if (
            (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isBindingElement(parent)) &&
            (parent.propertyName === node || parent.name === node)
          ) {
            isNonReference = true;
          } else if (ts.isTypeReferenceNode(parent) && parent.typeName === node) {
            isNonReference = true;
          } else if (ts.isQualifiedName(parent) && parent.right === node) {
            isNonReference = true;
          } else if (ts.isVariableDeclaration(parent) && parent.name === node) {
            isNonReference = true;
          }
        }

        if (!isNonReference && !isShadowed(node.text, scopeStack)) {
          found.push(node.text);
        }
      }

      ts.forEachChild(node, visit);
    } finally {
      if (pushed) popScope();
    }
  };
  visit(sf);
  return found;
}

/**
 * Checks whether any string or template literal chunk in `sf` defines metric table DDL.
 */
export function containsMetricTableDdl(sf) {
  let matched = false;
  const visit = (node) => {
    if (matched) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (METRIC_TABLE_DDL_RE.test(node.text)) {
        matched = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return matched;
}

export function resolveRelativeTsModule(fromFile, spec, existsSync = fs.existsSync) {
  if (!spec.startsWith('.')) return null;
  const dir = path.dirname(fromFile);
  const strippedJs = spec.replace(/\.js$/, '');
  const candidates = [
    path.resolve(dir, spec),
    path.resolve(dir, `${strippedJs}.ts`),
    path.resolve(dir, `${strippedJs}.tsx`),
    path.resolve(dir, strippedJs, 'index.ts'),
    path.resolve(dir, strippedJs, 'index.tsx'),
  ];
  for (const cand of candidates) {
    if (/\.(ts|tsx)$/.test(cand) && existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

export function runArchitectureAudit() {
  const failures = [];

  // 1. Mobile native layer must never import @miband-pulse/web (static, dynamic, or normalized relative)
  for (const file of walkTs(path.join(ROOT, 'packages/mobile/src/native'))) {
    const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
    for (const spec of collectModuleSpecifiers(sf)) {
      if (isForbiddenMobileWebSpecifier(file, spec)) {
        failures.push(`[mobile-boundary] ${rel(file)} imports "${spec}"`);
      }
    }
  }

  // 2. Core analytics, storage, meals & ai must never depend on miclient
  for (const subdir of ['analytics', 'storage', 'meals', 'ai']) {
    for (const file of walkTs(path.join(ROOT, 'packages/core/src', subdir))) {
      const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
      for (const spec of collectModuleSpecifiers(sf)) {
        if (isForbiddenCoreMiclientSpecifier(file, spec)) {
          failures.push(`[core-layer] ${rel(file)} imports "${spec}"`);
        }
      }
    }
  }

  // 3. Core must stay runtime-agnostic (no browser-only DOM globals)
  // 4. Zero circular relative imports in packages/core/src
  const coreFiles = walkTs(path.join(ROOT, 'packages/core/src'));
  const coreGraph = new Map();
  for (const file of coreFiles) {
    const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
    const browserRefs = findBrowserGlobalReferences(sf);
    if (browserRefs.length > 0) {
      failures.push(`[core-portable] ${rel(file)} references browser global "${browserRefs[0]}"`);
    }
    const deps = [];
    for (const spec of collectModuleSpecifiers(sf)) {
      const candidate = resolveRelativeTsModule(file, spec);
      if (candidate) deps.push(candidate);
    }
    coreGraph.set(file, deps);
  }

  const visited = new Set();
  const onStack = new Set();
  const stack = [];
  function dfs(node) {
    visited.add(node);
    onStack.add(node);
    stack.push(node);
    for (const dep of coreGraph.get(node) ?? []) {
      if (!visited.has(dep)) {
        dfs(dep);
      } else if (onStack.has(dep)) {
        const cycleStart = stack.indexOf(dep);
        const cycle = [...stack.slice(cycleStart), dep].map(rel).join(' -> ');
        failures.push(`[core-cycle] Circular import detected: ${cycle}`);
      }
    }
    stack.pop();
    onStack.delete(node);
  }
  for (const file of coreFiles) {
    if (!visited.has(file)) dfs(file);
  }

  // 5. Metric table DDL must stay unified in packages/core/src/storage/schema.ts
  for (const pkg of ['packages/server/src', 'packages/mobile/src']) {
    for (const file of walkTs(path.join(ROOT, pkg))) {
      const r = rel(file);
      const sf = parseSourceFile(file, fs.readFileSync(file, 'utf8'));
      if (containsMetricTableDdl(sf)) {
        failures.push(`[ddl-drift] ${r} defines metric table DDL outside core/src/storage/schema.ts`);
      }
    }
  }

  return { failures, coreModuleCount: coreFiles.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failures, coreModuleCount } = runArchitectureAudit();
  if (failures.length > 0) {
    console.error(`❌ Architecture audit failed (${failures.length} issue(s)):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    `✅ Architecture audit passed (${coreModuleCount} core modules verified: zero cycles, strict layer boundaries, single DDL source).`,
  );
}
