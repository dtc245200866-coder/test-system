#!/usr/bin/env bash
# Build APK WebView, không cần Gradle.
# Yêu cầu: JDK 17+, Android SDK; đặt ANDROID_HOME hoặc ANDROID_SDK_ROOT.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$ROOT/app"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$SDK" ]]; then
  echo "Lỗi: hãy đặt ANDROID_HOME hoặc ANDROID_SDK_ROOT tới Android SDK." >&2
  exit 1
fi

PLATFORM_VERSION="${ANDROID_PLATFORM_VERSION:-34}"
BUILD_TOOLS_VERSION="${ANDROID_BUILD_TOOLS_VERSION:-}"
if [[ -z "$BUILD_TOOLS_VERSION" ]]; then
  BUILD_TOOLS_VERSION="$(find "$SDK/build-tools" -mindepth 1 -maxdepth 1 -type d -printf '%f\\n' | sort -V | tail -n 1)"
fi
BT="$SDK/build-tools/$BUILD_TOOLS_VERSION"
PLATFORM_JAR="$SDK/platforms/android-$PLATFORM_VERSION/android.jar"
OUT="$ROOT/build"
PROJECT_ROOT="$(cd "$ROOT/../.." && pwd)"
FINAL="$PROJECT_ROOT/dist/OnThiCNXHKH.apk"

for tool in "$BT/aapt2" "$BT/zipalign" "$BT/lib/d8.jar" "$BT/lib/apksigner.jar" "$PLATFORM_JAR"; do
  [[ -e "$tool" ]] || { echo "Thiếu SDK file: $tool" >&2; exit 1; }
done
rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex" "$(dirname "$FINAL")"

echo "==> 1/7 aapt2 compile resources"
"$BT/aapt2" compile --dir "$APP/res" -o "$OUT/res.zip"

echo "==> 2/7 aapt2 link"
"$BT/aapt2" link -o "$OUT/app-unsigned.apk" -I "$PLATFORM_JAR" \
  --manifest "$APP/AndroidManifest.xml" -A "$APP/assets" \
  --min-sdk-version 21 --target-sdk-version "$PLATFORM_VERSION" "$OUT/res.zip"

echo "==> 3/7 javac"
javac -source 1.8 -target 1.8 -classpath "$PLATFORM_JAR" \
  -d "$OUT/classes" "$APP/src/vn/cnxhkh/onthi/MainActivity.java"

echo "==> 4/7 d8"
java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --lib "$PLATFORM_JAR" \
  --output "$OUT/dex" "$OUT/classes/vn/cnxhkh/onthi/MainActivity.class"

echo "==> 5/7 thêm classes.dex"
(cd "$OUT/dex" && jar -uf "$OUT/app-unsigned.apk" classes.dex)

echo "==> 6/7 zipalign"
"$BT/zipalign" -f 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"

echo "==> 7/7 ký APK"
KS="$OUT/debug.keystore"
if [[ ! -f "$KS" ]]; then
  keytool -genkeypair -keystore "$KS" -alias androiddebugkey -keyalg RSA \
    -keysize 2048 -validity 10000 -storepass android -keypass android \
    -dname "CN=OnThiCNXHKH,O=CNXHKH,C=VN" >/dev/null 2>&1
fi
java -jar "$BT/lib/apksigner.jar" sign --ks "$KS" --ks-pass pass:android \
  --key-pass pass:android --out "$FINAL" "$OUT/app-aligned.apk"
java -jar "$BT/lib/apksigner.jar" verify "$FINAL"
echo "HOÀN TẤT: $FINAL"
