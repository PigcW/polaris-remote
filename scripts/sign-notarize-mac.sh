#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 3 ]; then
  echo "Usage: $0 <AppBundlePath> <EntitlementsPlistPath> <OutputZipPath> [OutputDmgPath]"
  exit 1
fi

APP_BUNDLE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
ENTITLEMENTS="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
ZIP_OUT="$3"
DMG_OUT="${4:-}"

PRIVATE_RELEASE_ENV="${POLARIS_RELEASE_ENV:-$HOME/.polaris-release/release.env}"
if [ -f "$PRIVATE_RELEASE_ENV" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|'#'*) continue ;;
    esac
    key="${line%%=*}"
    val="${line#*=}"
    if [ -n "$key" ] && [ -z "${!key:-}" ]; then
      export "$key=$val"
    fi
  done < "$PRIVATE_RELEASE_ENV"
fi

IDENTITY="${POLARIS_SIGN_IDENTITY:-}"
NOTARY_PROFILE="${POLARIS_NOTARY_PROFILE:-}"

if [ -z "$IDENTITY" ] || [ -z "$NOTARY_PROFILE" ]; then
  echo "缺少签名或公证配置：请设置 POLARIS_SIGN_IDENTITY 与 POLARIS_NOTARY_PROFILE，或配置 ~/.polaris-release/release.env" >&2
  exit 1
fi

echo "=== [1/5] Stripping xattrs ==="
xattr -cr "$APP_BUNDLE"

sign_target() {
  local target="$1"
  codesign --force --options runtime --timestamp --entitlements "$ENTITLEMENTS" -s "$IDENTITY" "$target"
}

echo "=== [2/5] Signing nested Mach-O binaries inside Resources/app ==="
if [ -d "$APP_BUNDLE/Contents/Resources/app" ]; then
  while IFS= read -r -d '' f; do
    if file "$f" | grep -qE "Mach-O|shared library|dynamically linked"; then
      sign_target "$f"
    fi
  done < <(find "$APP_BUNDLE/Contents/Resources/app" -type f \( -perm -111 -o -name "*.node" -o -name "*.dylib" -o -name "*.so" \) -print0)
fi

echo "=== [3/5] Signing Frameworks and Helper Apps (bottom-up) ==="
if [ -d "$APP_BUNDLE/Contents/Frameworks" ]; then
  while IFS= read -r -d '' f; do
    if file "$f" | grep -qE "Mach-O|shared library|dynamically linked"; then
      sign_target "$f"
    fi
  done < <(find "$APP_BUNDLE/Contents/Frameworks" -type f \( -name "*.dylib" -o -name "*.so" \) -print0)

  for fw in "$APP_BUNDLE/Contents/Frameworks/"*.framework; do
    [ -e "$fw" ] || continue
    while IFS= read -r -d '' f; do
      if file "$f" | grep -qE "Mach-O"; then
        sign_target "$f"
      fi
    done < <(find "$fw/Versions" -type f \( -perm -111 -o -name "*.dylib" \) 2>/dev/null -print0 || true)
    sign_target "$fw"
  done

  for helper_app in "$APP_BUNDLE/Contents/Frameworks/"*.app; do
    [ -e "$helper_app" ] || continue
    sign_target "$helper_app"
  done
fi

echo "=== [4/5] Signing main bundle ==="
sign_target "$APP_BUNDLE"
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

echo "=== [5/5] Submitting for Apple Notarization & Stapling ==="
TMP_SUBMIT_ZIP="${ZIP_OUT}.submit.zip"
rm -f "$TMP_SUBMIT_ZIP" "$ZIP_OUT"
ditto -c -k --sequesterRsrc --keepParent "$APP_BUNDLE" "$TMP_SUBMIT_ZIP"
xcrun notarytool submit "$TMP_SUBMIT_ZIP" --keychain-profile "$NOTARY_PROFILE" --wait
rm -f "$TMP_SUBMIT_ZIP"

xcrun stapler staple "$APP_BUNDLE"
xcrun stapler validate "$APP_BUNDLE"
spctl -a -vv "$APP_BUNDLE"

ditto -c -k --sequesterRsrc --keepParent "$APP_BUNDLE" "$ZIP_OUT"
echo "SIGNED & NOTARIZED ZIP READY: $ZIP_OUT"

if [ -n "$DMG_OUT" ]; then
  echo "=== [6/6] Building, Signing, Notarizing & Stapling DMG ==="
  DMG_STAGE="$(mktemp -d)"
  rm -f "$DMG_OUT"
  mkdir -p "$(dirname "$DMG_OUT")"
  ditto "$APP_BUNDLE" "$DMG_STAGE/Polaris.app"
  ln -s /Applications "$DMG_STAGE/Applications"
  hdiutil create -volname "Polaris" -srcfolder "$DMG_STAGE" -format ULMO -ov "$DMG_OUT"
  rm -rf "$DMG_STAGE"

  codesign --force --timestamp -s "$IDENTITY" "$DMG_OUT"
  xcrun notarytool submit "$DMG_OUT" --keychain-profile "$NOTARY_PROFILE" --wait
  xcrun stapler staple "$DMG_OUT"
  xcrun stapler validate "$DMG_OUT"
  spctl -a -t open --context context:primary-signature -vv "$DMG_OUT"
  echo "SIGNED & NOTARIZED DMG READY: $DMG_OUT"
fi
