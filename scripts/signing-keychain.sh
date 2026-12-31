#!/usr/bin/env bash
# CI only. `setup` puts the Developer ID certificate in a keychain of its own, first in the search
# list; `cleanup` undoes both and must always run, or codesign later finds the identity twice.
#   DEVELOPER_ID_CERT_BASE64  base64 of the .p12
#   P12_PASSWORD              its password
# The search list belongs to the whole Mac, so one signing job runs at a time: a lock directory
# shared with our other apps' jobs on the same runner. One older than an hour is a killed job's.
set -euo pipefail

STATE="$RUNNER_TEMP/secondo-signing.env"
LOCK="${TMPDIR:-/tmp}/latch-signing.lock"

case "${1:-}" in
  setup)
    : "${DEVELOPER_ID_CERT_BASE64:?}" "${P12_PASSWORD:?}"
    for ((waited = 0; ; waited += 5)); do
      mkdir "$LOCK" 2>/dev/null && break
      if (($(date +%s) - $(/usr/bin/stat -f %m "$LOCK" 2>/dev/null || date +%s) > 3600)); then
        echo "taking over the lock of a killed job" >&2
        rm -rf "$LOCK"
        continue
      fi
      ((waited < 1800)) || { echo "another signing job holds $LOCK" >&2; exit 1; }
      sleep 5
    done
    # Written as soon as the lock is ours, so cleanup gives it back whatever happens next.
    printf 'WORK=\nPREVIOUS=\n' >"$STATE"
    # A killed job's keychain, still in the search list with the same certificate in it.
    while IFS= read -r stale; do
      security delete-keychain "$stale" || true
      rm -rf "$(dirname "$stale")"
    done < <(security list-keychains -d user | sed -nE 's/^ *"(.*\/secondo-signing\.[^/]*\/secondo-signing\.keychain-db)"$/\1/p')
    umask 077
    work="$(mktemp -d "$RUNNER_TEMP/secondo-signing.XXXXXX")"
    keychain="$work/secondo-signing.keychain-db"
    previous="$(security list-keychains -d user | sed -e 's/^ *"//' -e 's/"$//' | tr '\n' ' ')"
    # Written before anything changes, so cleanup can undo half a setup.
    printf 'WORK=%q\nPREVIOUS=%q\n' "$work" "$previous" >"$STATE"
    password="$(uuidgen)"
    base64 --decode <<<"$DEVELOPER_ID_CERT_BASE64" >"$work/certificate.p12"
    security create-keychain -p "$password" "$keychain"
    security set-keychain-settings -lut 21600 "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    security import "$work/certificate.p12" -P "$P12_PASSWORD" -A -t cert -f pkcs12 -k "$keychain"
    rm "$work/certificate.p12"
    # shellcheck disable=SC2086 # a list of paths
    security list-keychains -d user -s "$keychain" $previous
    security set-key-partition-list -S 'apple-tool:,apple:' -s -k "$password" "$keychain" >/dev/null
    "$(dirname "${BASH_SOURCE[0]}")/signing-identity.sh" >/dev/null
    ;;
  cleanup)
    # Without a state file this job never held the lock.
    [[ -f "$STATE" ]] || exit 0
    # shellcheck disable=SC1090,SC2153
    source "$STATE"
    # shellcheck disable=SC2153
    if [[ -n "$WORK" ]]; then
      # shellcheck disable=SC2086
      security list-keychains -d user -s $PREVIOUS || true
      security delete-keychain "$WORK/secondo-signing.keychain-db" || true
      rm -rf "$WORK"
    fi
    rm -rf "$STATE" "$LOCK"
    ;;
  *) echo "usage: $0 setup|cleanup" >&2; exit 2 ;;
esac
