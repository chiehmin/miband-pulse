#!/usr/bin/env bash
set -euo pipefail

APK_FILE="${1:-$(ls release-apk/*.apk 2>/dev/null | head -n 1 || true)}"
if [ -z "${APK_FILE}" ] || [ ! -f "${APK_FILE}" ]; then
  echo "::error::Android APK not found (checked argument and release-apk/*.apk)."
  exit 1
fi

echo "Installing APK: ${APK_FILE}"
adb logcat -c
adb install -r "${APK_FILE}"
adb shell am start -W -n dev.cmwang.mibandpulse/.MainActivity

# Wait for WebView, CapacitorSQLite, and React app bootstrap to settle
sleep 15

PID="$(adb shell pidof dev.cmwang.mibandpulse | tr -d '\r\n' || true)"
if [ -z "${PID}" ]; then
  echo "::error::MiBand Pulse Android process crashed or exited after launch."
  adb logcat -d > logcat.txt || true
  grep -A 25 "FATAL EXCEPTION" logcat.txt | tail -n 80 || true
  exit 1
fi
echo "App running cleanly with PID=${PID}"

adb logcat -d > logcat.txt
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui.xml ui.xml >/dev/null 2>&1 || touch ui.xml

echo "--- Capacitor / App logcat summary ---"
grep -Ei "Capacitor|MiBand Pulse|SQLite|chromium" logcat.txt | tail -n 40 || true
echo "--------------------------------------"

if grep -Eqi "Unable to Open Local Storage|Queries can be performed using SQLiteDatabase|SQLiteException|Failed to initialize on-device SQLite|MiBand Pulse mobile init failed" logcat.txt ui.xml; then
  echo "::error::Android startup / SQLite failure detected!"
  grep -Eni "Unable to Open Local Storage|Queries can be performed using SQLiteDatabase|SQLiteException|Failed to initialize on-device SQLite|MiBand Pulse mobile init failed|Capacitor" logcat.txt ui.xml | tail -n 80 || true
  exit 1
fi

if grep -A 5 "FATAL EXCEPTION" logcat.txt | grep -q "dev.cmwang.mibandpulse"; then
  echo "::error::Android FATAL EXCEPTION in dev.cmwang.mibandpulse!"
  grep -A 25 "FATAL EXCEPTION" logcat.txt | tail -n 80 || true
  exit 1
fi

if ! grep -Eqi "CapacitorSQLite|Capacitor/Plugin|Capacitor/Console|Loading app at https://localhost" logcat.txt; then
  echo "::error::Capacitor WebView did not appear to initialize in logcat."
  exit 1
fi

echo "Android emulator smoke test PASSED (process alive, Capacitor WebView & SQLite initialized cleanly)."
