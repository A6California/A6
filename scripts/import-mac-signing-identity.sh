#!/bin/bash
# CI only: import the Developer ID identity from the apple-signing environment secrets into a
# temporary Keychain, store notarization credentials there as profile a6-notary, and export
# A6_SIGNING_SHA1 and APPLE_KEYCHAIN for `npm run desktop:pack:signed`.
# Used by desktop-mac-signed.yml and release.yml. The caller deletes the Keychain afterwards.
set -euo pipefail
for key in MAC_CERTIFICATE_P12_BASE64 MAC_CERTIFICATE_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID; do
  if [ -z "${!key:-}" ]; then echo "Missing environment secret: $key" >&2; exit 1; fi
done
umask 077
keychain="$RUNNER_TEMP/a6-signing.keychain-db"
certificate="$RUNNER_TEMP/a6-signing.p12"
keychain_password=$(openssl rand -hex 32)
echo "::add-mask::$keychain_password"
printf '%s' "$MAC_CERTIFICATE_P12_BASE64" | base64 --decode > "$certificate"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$certificate" -k "$keychain" -P "$MAC_CERTIFICATE_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/Developer ID Application:/ {print $2}')
if ! [[ "$identity" =~ ^[[:xdigit:]]{40}$ ]]; then echo 'Export exactly one valid Developer ID Application identity.' >&2; exit 1; fi
echo "A6_SIGNING_SHA1=$identity" >> "$GITHUB_ENV"
echo "APPLE_KEYCHAIN=$keychain" >> "$GITHUB_ENV"
xcrun notarytool store-credentials a6-notary --keychain "$keychain" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID"
rm -f "$certificate"
