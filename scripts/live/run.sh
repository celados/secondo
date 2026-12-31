#!/usr/bin/env bash
# The installed Secondo.app, checked for real on a Mac nobody is using. It takes that
# Mac's screen for about two minutes.
#
#   scripts/live/run.sh <ssh host> [--app dist/Secondo.app] [--film]
#
# --app    install this build there first
# --film   also film the whole screen, for a look at what happened
#
# Pictures, and the film, come back to dist/live.
set -euo pipefail
cd "$(dirname "$0")/../.."
host="${1:?usage: scripts/live/run.sh <ssh host> [--app <build>] [--film]}"
shift
app='' film=''
while [ $# -gt 0 ]; do
	case "$1" in
	--app) app="$2" && shift 2 ;;
	--film) film=1 && shift ;;
	*) echo "unknown: $1" >&2 && exit 2 ;;
	esac
done

there=/tmp/secondo-live
mkdir -p dist/live
[ dist/live/eyes -nt scripts/live/eyes.swift ] || swiftc -O -o dist/live/eyes scripts/live/eyes.swift
ssh "$host" "mkdir -p $there/repo $there/out"
rsync -a --delete --exclude node_modules --exclude /dist --exclude /app --exclude .git ./ "$host:$there/repo/"
rsync -a dist/live/eyes "$host:$there/"
if [ -n "$app" ]; then
	rsync -a --delete "$app/" "$host:$there/Secondo.app/"
	ssh "$host" bash -s <<-'IN'
		set -e
		"$HOME/.local/bin/secondo" stop >/dev/null
		pid=$(pgrep -u "$(id -u)" -f '^/Applications/Secondo.app/Contents/MacOS/Secondo( |$)') || true
		[ -z "$pid" ] || { kill "$pid"; while kill -0 "$pid" 2>/dev/null; do sleep .2; done; }
		rsync -a --delete /tmp/secondo-live/Secondo.app/ /Applications/Secondo.app/
		open -g /Applications/Secondo.app --args --background
		sleep 2
	IN
fi
status=0
ssh "$host" "export PATH=\$HOME/.bun/bin:\$HOME/.local/bin:\$PATH; cd $there/repo &&
	bun install --frozen-lockfile --ignore-scripts --silent && FILM=$film bun scripts/live/live.ts $there" || status=$?
rsync -a --delete "$host:$there/out/" dist/live/out/
ssh "$host" "rm -r $there"
echo "Pictures: $PWD/dist/live/out"
exit "$status"
