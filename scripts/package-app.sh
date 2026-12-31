#!/usr/bin/env bash
# Notarize and staple dist/Secondo.app (from SECONDO_SIGNING_MODE=distribution scripts/build-app.sh), then
# pack it: dist/secondo-macos.dmg for a person to drag, dist/secondo-macos.tar.gz for install.sh.
#   NOTARY_KEY_ID, NOTARY_ISSUER_ID, NOTARY_KEY_FILE (path to the .p8)
#   SECONDO_NOTARIZE=0  skips Apple, to look at the packages on the Mac that built them
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/dist/Secondo.app"
DMG="$ROOT/dist/secondo-macos.dmg"
TARBALL="$ROOT/dist/secondo-macos.tar.gz"
NOTARIZE="${SECONDO_NOTARIZE:-1}"
WORK="$(mktemp -d "$ROOT/dist/.package.XXXXXX")"
# Spotlight may hold a fresh volume for a moment.
unmount() { hdiutil detach -quiet "$WORK/mounted" 2>/dev/null || hdiutil detach -force -quiet "$WORK/mounted"; }
trap '[[ ! -d "$WORK/mounted/Secondo.app" ]] || unmount; rm -rf "$WORK"' EXIT

codesign --verify --deep --strict "$APP"

notarize() { # <file>
  # The answer is checked, not the exit code alone: a rejected upload still "completes".
  xcrun notarytool submit "$1" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER_ID" --key "$NOTARY_KEY_FILE" \
    --wait --no-progress --no-s3-acceleration --output-format json >"$WORK/notary.json"
  [[ "$(jq -r .status "$WORK/notary.json")" == Accepted ]] || {
    jq . "$WORK/notary.json" >&2
    xcrun notarytool log "$(jq -r .id "$WORK/notary.json")" \
      --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER_ID" --key "$NOTARY_KEY_FILE" >&2 || true
    exit 1
  }
}

if [[ "$NOTARIZE" == 1 ]]; then
  : "${NOTARY_KEY_ID:?}" "${NOTARY_ISSUER_ID:?}" "${NOTARY_KEY_FILE:?}"
  /usr/bin/ditto -c -k --keepParent "$APP" "$WORK/Secondo.zip"
  notarize "$WORK/Secondo.zip"
  xcrun stapler staple "$APP"
  # What a downloaded, quarantined copy faces.
  spctl -a -t exec -vv "$APP"
fi

# bsdtar: GNU tar does not keep what the signature covers.
/usr/bin/tar -czf "$WORK/secondo.tar.gz" -C "$ROOT/dist" Secondo.app

/usr/bin/ditto "$APP" "$WORK/Secondo.app"
sips -s format png -z 432 640 "$ROOT/app/support/dmg/background.svg" --out "$WORK/background.png" >/dev/null
sips -s format png -z 864 1280 "$ROOT/app/support/dmg/background.svg" --out "$WORK/background@2x.png" >/dev/null
tiffutil -cathidpicheck "$WORK/background.png" "$WORK/background@2x.png" -out "$WORK/background.tiff" >/dev/null 2>&1
# dmgbuild writes the window layout itself; driving Finder would need a person's session.
uvx --quiet dmgbuild -s "$ROOT/app/support/dmg/settings.py" \
  -D app="$WORK/Secondo.app" -D background="$WORK/background.tiff" Secondo "$WORK/secondo.dmg"
mkdir "$WORK/mounted"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$WORK/mounted" "$WORK/secondo.dmg"
sealed=0
codesign --verify --deep --strict "$WORK/mounted/Secondo.app" && [[ -L "$WORK/mounted/Applications" ]] && sealed=1
unmount
[[ "$sealed" == 1 ]] || { echo "the DMG does not hold the sealed app and an Applications link" >&2; exit 1; }

if [[ "$NOTARIZE" == 1 ]]; then
  codesign --force --timestamp --sign "$("$ROOT/scripts/signing-identity.sh")" "$WORK/secondo.dmg"
  notarize "$WORK/secondo.dmg"
  xcrun stapler staple "$WORK/secondo.dmg"
  spctl -a -t open --context context:primary-signature -vv "$WORK/secondo.dmg"
fi
mv -f "$WORK/secondo.dmg" "$DMG"
mv -f "$WORK/secondo.tar.gz" "$TARBALL"
echo "Packaged $DMG and $TARBALL (notarized: $NOTARIZE)"
