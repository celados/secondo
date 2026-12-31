#!/usr/bin/env bash
# Build dist/Secondo.app: the signed host with the secondo CLI (Contents/Resources/secondo) and the Bun
# it runs on, the patched cua-driver (both in Contents/Helpers) and Sparkle inside, sealed by one signature.
#   SECONDO_SIGNING_MODE=local         Developer ID signature without a timestamp (default)
#   SECONDO_SIGNING_MODE=distribution  timestamped, for scripts/package-app.sh to notarize
#   SECONDO_DRIVER_BINARY              the cua-driver to ship (default: scripts/build-driver.sh's output)
#   SECONDO_BUN_BINARY                 the Bun to ship (default: the one `bun` runs)
# macOS ties a grant to the bundle id and the team id. Changing either makes every person grant
# the permissions again; a renewed or renamed certificate of the same team does not.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${SECONDO_SIGNING_MODE:-local}"
DRIVER="${SECONDO_DRIVER_BINARY:-$ROOT/dist/cua-driver}"
case "$MODE" in
  local) TIMESTAMP=--timestamp=none ;;
  distribution) TIMESTAMP=--timestamp ;;
  *) echo "SECONDO_SIGNING_MODE must be local or distribution" >&2; exit 1 ;;
esac
[[ -x "$DRIVER" ]] || { echo "no cua-driver at $DRIVER; run scripts/build-driver.sh" >&2; exit 1; }
# Asked of Bun itself: the `bun` on PATH may be a version manager's shim.
BUN="$(realpath "${SECONDO_BUN_BINARY:-$(bun -e 'process.stdout.write(process.execPath)')}")"
IDENTITY="$("$ROOT/scripts/signing-identity.sh")"

VERSION="$(jq -r .version "$ROOT/package.json")"
mkdir -p "$ROOT/dist"
STAGE="$(mktemp -d "$ROOT/dist/.app.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
APP="$STAGE/Secondo.app"
CONTENTS="$APP/Contents"

swift build --package-path "$ROOT/app" --configuration release --product Secondo
BIN="$(swift build --package-path "$ROOT/app" --configuration release --show-bin-path)"
(cd "$ROOT" && bun run build)

mkdir -p "$CONTENTS"/{MacOS,Helpers,Resources,Frameworks}
install -m 0755 "$BIN/Secondo" "$CONTENTS/MacOS/Secondo"
install -m 0755 "$DRIVER" "$CONTENTS/Helpers/cua-driver"
install -m 0755 "$BUN" "$CONTENTS/Helpers/bun"
install -m 0755 "$ROOT/app/support/secondo" "$CONTENTS/Resources/secondo"
install -m 0644 "$ROOT/dist/secondo" "$CONTENTS/Resources/secondo.js"
install -m 0644 "$ROOT/app/support/AppIcon/AppIcon.icns" "$ROOT/app/support/AppIcon/Assets.car" "$CONTENTS/Resources/"
install -m 0644 "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_LICENSES.md" "$CONTENTS/Resources/"
install -m 0644 "$ROOT/app/support/Info.plist" "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VERSION" "$CONTENTS/Info.plist"
# Found in the bundle, not in the build folder SwiftPM linked against.
/usr/bin/ditto "$BIN/Sparkle.framework" "$CONTENTS/Frameworks/Sparkle.framework"
install_name_tool -add_rpath "@executable_path/../Frameworks" "$CONTENTS/MacOS/Secondo"

# Inside out, in the order Sparkle documents; the app's signature seals the rest.
SIGN=(codesign --force --sign "$IDENTITY" --options runtime "$TIMESTAMP")
SPARKLE="$CONTENTS/Frameworks/Sparkle.framework"
"${SIGN[@]}" "$SPARKLE/Versions/B/XPCServices/Installer.xpc"
"${SIGN[@]}" --preserve-metadata=entitlements "$SPARKLE/Versions/B/XPCServices/Downloader.xpc"
"${SIGN[@]}" "$SPARKLE/Versions/B/Autoupdate" "$SPARKLE/Versions/B/Updater.app" "$SPARKLE"
"${SIGN[@]}" --identifier com.celados.secondo.driver "$CONTENTS/Helpers/cua-driver"
"${SIGN[@]}" --identifier com.celados.secondo.bun --entitlements "$ROOT/app/support/bun.entitlements" "$CONTENTS/Helpers/bun"
"${SIGN[@]}" "$APP"
codesign --verify --deep --strict "$APP"
[[ "$("$CONTENTS/MacOS/Secondo" --version)" == "$VERSION" ]] || { echo "Secondo.app is not $VERSION" >&2; exit 1; }
# On its own Bun, with none on PATH.
[[ "$(PATH=/usr/bin:/bin "$CONTENTS/Resources/secondo" --version)" == "$VERSION" ]] || { echo "the bundled secondo is not $VERSION" >&2; exit 1; }

rm -rf "$ROOT/dist/Secondo.app"
mv "$APP" "$ROOT/dist/Secondo.app"
echo "Built $ROOT/dist/Secondo.app ($VERSION, $MODE)"
