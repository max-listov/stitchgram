#!/bin/sh
# Puts the Developer ID identity into a keychain of its own on a GitHub runner. The release workflow deletes it.
set -eu
: "${RUNNER_TEMP:?}" "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_NOTARY_KEY:?}"
umask 077
keychain="$RUNNER_TEMP/release.keychain-db"
certificate="$RUNNER_TEMP/certificate.p12"
password=$(openssl rand -hex 24)
trap 'rm -f "$certificate"' EXIT
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$certificate"
printf '%s\n' "$APPLE_NOTARY_KEY" > "$RUNNER_TEMP/notary.p8"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$certificate" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
# Without this list codesign would open a window and wait.
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" > /dev/null
security list-keychains -d user -s "$keychain" login.keychain-db
security find-identity -v -p codesigning "$keychain" | grep -q "Developer ID Application" ||
  { echo "The certificate has no Developer ID Application identity." >&2; exit 1; }
