#!/usr/bin/env bash
# Print the SHA-1 of our team's Developer ID certificate that expires last. By team id, not by
# name: a renewed certificate may carry another name, and two can share one.
set -euo pipefail
TEAM=PS6CVRZBZ6

certificates="$(security find-certificate -a -Z -p)"
best=""
latest=0
while read -r sha; do
  pem="$(awk -v sha="$sha" '
    /^SHA-1 hash: / { on = ($3 == sha) } on && /BEGIN CERT/ { p = 1 } p { print } /END CERT/ { p = 0; on = 0 }' <<<"$certificates")"
  end="$(/usr/bin/openssl x509 -noout -enddate <<<"$pem" | cut -d= -f2)"
  at="$(LC_ALL=C /bin/date -j -u -f '%b %e %T %Y %Z' "$end" +%s)"
  if ((at > latest)); then latest="$at" best="$sha"; fi
done < <(security find-identity -v -p codesigning | sed -nE "s/^ *[0-9]+\) ([0-9A-F]{40}) \"Developer ID Application: .*\($TEAM\)\"$/\1/p" | sort -u)
[[ -n "$best" ]] || { echo "no valid Developer ID Application certificate of team $TEAM in the keychain" >&2; exit 1; }
echo "$best"
