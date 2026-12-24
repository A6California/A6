#!/bin/bash
# Local Developer ID build. Credentials stay in the login Keychain.
set -euo pipefail
cd "$(dirname "$0")/.."
identity="${1:-}"
profile="${2:-a6-notary}"
if [[ "$(uname -s)" != Darwin || ! "$identity" =~ ^[[:xdigit:]]{40}$ ]]; then
  echo 'Usage: npm run desktop:pack:signed -- <Developer-ID-Application-SHA1> [notary-keychain-profile]' >&2
  exit 1
fi
if ! security find-identity -v -p codesigning | grep -F "$identity" | grep -q 'Developer ID Application:'; then
  echo 'The requested Developer ID Application certificate and private key are not available in Keychain.' >&2
  exit 1
fi
# Use the explicitly selected Keychain profile, not ambient publishing credentials.
unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER CSC_LINK CSC_KEY_PASSWORD CSC_NAME CSC_KEYCHAIN
export APPLE_KEYCHAIN_PROFILE="$profile"
export CSC_IDENTITY_AUTO_DISCOVERY=true
notary_keychain=(--keychain-profile "$profile")
if [[ -n "${APPLE_KEYCHAIN:-}" ]]; then notary_keychain+=(--keychain "$APPLE_KEYCHAIN"); fi
xcrun notarytool history "${notary_keychain[@]}" >/dev/null
# Keep signed output separate from existing unsigned tester packages.
trap 'npm rebuild better-sqlite3' EXIT
npm run desktop:icons
VITE_A6_PACKAGED=1 npm run build
npx electron-builder --mac --arm64 --config desktop/electron-builder.yml --publish never \
  -c.directories.output=release/signed \
  -c.mac.identity="$identity" \
  -c.mac.hardenedRuntime=true \
  -c.mac.notarize=true \
  -c.mac.entitlements=desktop/entitlements.mac.plist \
  -c.mac.entitlementsInherit=desktop/entitlements.mac.plist \
  -c.forceCodeSigning=true \
  -c.dmg.sign=true
app='release/signed/mac-arm64/A6.app'
codesign --verify --deep --strict --verbose=2 "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
for dmg in release/signed/*.dmg; do
  xcrun notarytool submit "$dmg" "${notary_keychain[@]}" --wait
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
done
(cd release/signed && shasum -a 256 *.zip *.dmg > SHA256SUMS.txt)
echo 'Signed and notarized packages: release/signed/'
