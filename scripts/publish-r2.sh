#!/usr/bin/env bash
# Publish dist/secondo-macos.{dmg,tar.gz} to static.celados.com/secondo and offer them to installed apps.
#   R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY
#   SPARKLE_ED_PRIVATE_KEY   signs the DMG; its public half is Info.plist's SUPublicEDKey
#
#   secondo/secondo-<version>.dmg, .tar.gz   never change once published
#   secondo/latest.dmg, latest.tar.gz    copies of the newest
#   secondo/appcast.xml                  what Sparkle reads; written last
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(jq -r .version "$ROOT/package.json")"
DMG="$ROOT/dist/secondo-macos.dmg"
TARBALL="$ROOT/dist/secondo-macos.tar.gz"
BASE=https://static.celados.com/secondo
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a release version: $VERSION" >&2; exit 2; }
[[ -f "$DMG" && -f "$TARBALL" ]] || { echo "run scripts/package-app.sh first" >&2; exit 1; }
: "${R2_ENDPOINT:?}" "${R2_BUCKET:?}" "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${SPARKLE_ED_PRIVATE_KEY:?}"

# Signed before anything is uploaded, and with the key installed apps trust.
trusted="$(plutil -extract SUPublicEDKey raw -o - "$ROOT/app/support/Info.plist")"
[[ "$(swift "$ROOT/scripts/sparkle-sign.swift" public)" == "$trusted" ]] ||
  { echo "SPARKLE_ED_PRIVATE_KEY does not match SUPublicEDKey" >&2; exit 1; }
signature="$(swift "$ROOT/scripts/sparkle-sign.swift" sign "$DMG")"

# A dropped TLS handshake is not among the errors curl retries by itself.
RETRY=(--retry 5 --retry-delay 10 --retry-all-errors --connect-timeout 20)
work="$(mktemp -d "${TMPDIR:-/tmp}/secondo-publish.XXXXXX")"
trap 'rm -rf "$work"' EXIT

s3() {
  # The key pair goes through a config on stdin: an argument would show in the process list.
  curl -fsS "${RETRY[@]}" --speed-limit 102400 --speed-time 60 \
    --aws-sigv4 "aws:amz:auto:s3" --config - "$@" <<<"user = \"$R2_ACCESS_KEY_ID:$R2_SECRET_ACCESS_KEY\""
}
put() { # <file> <name> <content-type> <cache-control>
  s3 -o /dev/null -H "content-type: $3" -H "cache-control: $4" -T "$1" "$R2_ENDPOINT/$R2_BUCKET/secondo/$2"
}
latest() { # <name> <latest name> <content-type>
  s3 -o /dev/null -X PUT -H "x-amz-copy-source: /$R2_BUCKET/secondo/$1" -H "x-amz-metadata-directive: REPLACE" \
    -H "content-type: $3" -H "cache-control: no-cache" "$R2_ENDPOINT/$R2_BUCKET/secondo/$2"
}

# An offered version keeps its bytes: caches and the appcast's signature describe them. Until the
# appcast offers it, nothing has asked for it, and a rerun may upload it again.
# Only a 404 means nothing is offered yet: any other failure to read it stops here.
case "$(curl -sS "${RETRY[@]}" -o "$work/offered.xml" -w '%{http_code}' "$BASE/appcast.xml")" in
200) offered="$(sed -n 's/.*<sparkle:version>\(.*\)<\/sparkle:version>.*/\1/p' "$work/offered.xml")" ;;
404) offered="" ;;
*) echo "cannot read $BASE/appcast.xml" >&2; exit 1 ;;
esac
if [[ "$offered" == "$VERSION" ]]; then
  echo "$BASE already offers $VERSION"
  exit 0
fi
if [[ -n "$offered" ]]; then
  newest="$(printf '%s\n%s\n' "$offered" "$VERSION" | sort -V | tail -n 1)"
  [[ "$newest" == "$VERSION" ]] ||
    { echo "$VERSION is not newer than the published $offered" >&2; exit 1; }
fi

forever="public, max-age=31536000, immutable"
put "$TARBALL" "secondo-$VERSION.tar.gz" application/gzip "$forever"
put "$DMG" "secondo-$VERSION.dmg" application/x-apple-diskimage "$forever"
# Read back past the cache: these bytes must not stay in it while they may still be replaced.
sha="$(shasum -a 256 <"$DMG" | cut -d' ' -f1)"
curl -fsS "${RETRY[@]}" -o "$work/served.dmg" "$BASE/secondo-$VERSION.dmg?sha256=$sha"
[[ "$(shasum -a 256 <"$work/served.dmg" | cut -d' ' -f1)" == "$sha" ]] ||
  { echo "the served DMG is not the one built" >&2; exit 1; }
latest "secondo-$VERSION.tar.gz" latest.tar.gz application/gzip
latest "secondo-$VERSION.dmg" latest.dmg application/x-apple-diskimage

appcast="$work/appcast.xml"
cat >"$appcast" <<XML
<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Secondo</title>
    <link>$BASE/appcast.xml</link>
    <item>
      <title>Secondo $VERSION</title>
      <pubDate>$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S +0000')</pubDate>
      <sparkle:version>$VERSION</sparkle:version>
      <sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>$(plutil -extract LSMinimumSystemVersion raw -o - "$ROOT/app/support/Info.plist")</sparkle:minimumSystemVersion>
      <enclosure url="$BASE/secondo-$VERSION.dmg" length="$(wc -c <"$DMG" | tr -d ' ')" type="application/octet-stream" sparkle:edSignature="$signature"/>
    </item>
  </channel>
</rss>
XML
xmllint --noout "$appcast"
put "$appcast" appcast.xml application/xml no-cache

# Read back the way an app does.
served="$(curl -fsS "${RETRY[@]}" "$BASE/appcast.xml")"
[[ "$served" == *"$signature"* ]] || { echo "appcast.xml is not served yet" >&2; exit 1; }
echo "Published $BASE/latest.dmg ($VERSION)"
