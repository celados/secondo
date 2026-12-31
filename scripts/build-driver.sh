#!/usr/bin/env bash
# Build our cua-driver (app/driver/README.md) for this Mac's architecture → dist/cua-driver.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TAG=cua-driver-rs-v0.88.2
COMMIT=f5c4e1bfbe292157595242c554881ab4505c30e0
SRC="$ROOT/.build/cua-driver"

# This script and the patches are all that decides the result.
STAMP="$(cat "$0" "$ROOT"/app/driver/*.patch | shasum -a 256)"
if [[ -x "$ROOT/dist/cua-driver" && "$(cat "$ROOT/dist/cua-driver.stamp" 2>/dev/null || true)" == "$STAMP" ]]; then
	echo "dist/cua-driver is current"
	exit 0
fi

# Cargo never reclaims a target folder; a runner keeps only the result.
[[ -z "${CI:-}" ]] || trap 'rm -rf "$SRC"' EXIT

if [[ "$(git -C "$SRC" rev-parse HEAD 2>/dev/null || true)" != "$COMMIT" ]]; then
	# A runner's leftover of a killed run; on a person's Mac it may hold work.
	[[ -z "${CI:-}" ]] || rm -rf "$SRC"
	[[ ! -e "$SRC" ]] || { echo "$SRC is not $TAG; move it away first" >&2; exit 1; }
	mkdir -p "$ROOT/.build"
	git clone --quiet --depth 1 --branch "$TAG" -c advice.detachedHead=false https://github.com/trycua/cua.git "$SRC"
	# A moved tag must not change what we ship.
	[[ "$(git -C "$SRC" rev-parse HEAD)" == "$COMMIT" ]] || { echo "$TAG is no longer $COMMIT" >&2; exit 1; }
fi
# The patches of an earlier run may not be today's.
[[ -z "${CI:-}" ]] || git -C "$SRC" checkout --quiet -- .
for patch in "$ROOT"/app/driver/*.patch; do
	git -C "$SRC" apply --reverse --check "$patch" 2>/dev/null || git -C "$SRC" apply "$patch"
done

cd "$SRC/libs/cua-driver/rust"
cargo build --release --locked -p cua-driver
mkdir -p "$ROOT/dist"
install -m 0755 "${CARGO_TARGET_DIR:-target}/release/cua-driver" "$ROOT/dist/cua-driver"
echo "$STAMP" >"$ROOT/dist/cua-driver.stamp"
