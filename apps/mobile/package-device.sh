#!/bin/sh
# Build a Release device package. The output extension picks the platform:
#   ./package-device.sh [build/BatonMobile.ipa]   iPhone: ad-hoc IPA (Xcode signing)
#   ./package-device.sh build/BatonMobile.apk     Android: release APK (template debug key)
# Android defaults: JDK 17 from Homebrew, SDK in ~/Library/Android/sdk, arm64-v8a only
# (override with JAVA_HOME, ANDROID_HOME and ANDROID_ARCHS, e.g. "arm64-v8a,x86_64").
set -eu
cd "$(dirname "$0")"
OUT="${1:-build/BatonMobile.ipa}"
mkdir -p "$(dirname "$OUT")"
distribution=${BATON_MOBILE_DISTRIBUTION:-local}
case "$distribution" in local|github) ;; *) echo "Unknown distribution: $distribution" >&2; exit 1;; esac

case "$OUT" in
  *.apk)
    : "${JAVA_HOME:=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
    : "${ANDROID_HOME:=$HOME/Library/Android/sdk}"
    export JAVA_HOME ANDROID_HOME
    [ -x "$JAVA_HOME/bin/java" ] || { echo "JDK 17 not found at $JAVA_HOME (brew install openjdk@17)"; exit 1; }
    [ -d "$ANDROID_HOME/platforms" ] || { echo "Android SDK not found at $ANDROID_HOME"; exit 1; }
    [ -d android ] || npx expo prebuild --platform android --no-install
    # A cached native project can have different push settings than the new JS bundle.
    firebase=$(node -p "require('./app.config.js')().android.googleServicesFile || ''")
    native_firebase=android/app/google-services.json
    if [ -n "$firebase" ]; then
      if ! cmp -s "$firebase" "$native_firebase" || ! grep -q 'com.google.gms.google-services' android/app/build.gradle; then
        echo "Firebase 配置已变更，请用相同环境运行 npm run prebuild:android 后打包。" >&2
        exit 1
      fi
    elif [ -f "$native_firebase" ]; then
      echo "Android 原生工程仍含旧 Firebase 配置，请用相同环境运行 npm run prebuild:android 后打包。" >&2
      exit 1
    fi
    (unset BATON_ANDROID_KEYSTORE_PASSWORD; cd android && ./gradlew --console=plain -PreactNativeArchitectures="${ANDROID_ARCHS:-arm64-v8a}" assembleRelease)
    apk=android/app/build/outputs/apk/release/app-release.apk
    if [ "$distribution" = github ]; then
      : "${BATON_ANDROID_KEYSTORE:=$HOME/.config/baton-signing/android-release.p12}"
      if [ -z "${BATON_ANDROID_KEYSTORE_PASSWORD:-}" ] && [ "$(uname -s)" = Darwin ]; then
        BATON_ANDROID_KEYSTORE_PASSWORD=$(security find-generic-password -s com.baton.android.release -a baton-release -w)
        export BATON_ANDROID_KEYSTORE_PASSWORD
      fi
      : "${BATON_ANDROID_KEYSTORE_PASSWORD:?Set the release keystore password}"
      : "${APKSIGNER:=$ANDROID_HOME/build-tools/37.0.0/apksigner}"
      "$APKSIGNER" sign --ks "$BATON_ANDROID_KEYSTORE" --ks-key-alias baton-release \
        --ks-pass env:BATON_ANDROID_KEYSTORE_PASSWORD --v4-signing-enabled false --out "$OUT" "$apk"
      "$APKSIGNER" verify "$OUT"
    else
      cp "$apk" "$OUT"
    fi
    echo "APK: $OUT"
    exit 0
    ;;
esac

[ -d ios ] || npx expo prebuild --platform ios
native_push=0
if /usr/libexec/PlistBuddy -c 'Print :aps-environment' ios/Baton/Baton.entitlements >/dev/null 2>&1; then native_push=1; fi
requested_push=0
if [ "${BATON_MOBILE_PUSH:-0}" = 1 ]; then requested_push=1; fi
if [ "$native_push" != "$requested_push" ]; then
  echo "iOS 原生工程与推送开关不一致，请用相同环境运行 npm run prebuild 后打包。" >&2
  exit 1
fi
case "$distribution" in
  github) set -- CODE_SIGNING_ALLOWED=NO ;;
  local) set -- -allowProvisioningUpdates ;;
esac
(cd ios && pod install)
xcodebuild -workspace ios/Baton.xcworkspace -scheme Baton -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath ios/build-$distribution \
  "$@" build
APP="ios/build-$distribution/Build/Products/Release-iphoneos/Baton.app"
[ -s "$APP/Baton" ] || { echo "Baton.app not found"; exit 1; }
# zip runs inside the staging directory, so the output path must be absolute.
OUT="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/Payload"
cp -R "$APP" "$STAGE/Payload/"
(cd "$STAGE" && rm -f "$OUT" && zip -qr "$OUT" Payload)
echo "IPA: $OUT"
