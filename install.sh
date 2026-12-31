#!/usr/bin/env sh
set -eu

version="${SECONDO_VERSION:-latest}"

usage() {
  cat <<'EOF'
Usage: install.sh [--version <version>]

On a Mac, installs Secondo.app into /Applications and links ~/.local/bin/secondo to the
CLI inside it. From then on the app updates itself, so without --version an
installed app is left alone. Elsewhere, installs the CLI alone (one Bun script),
which can only do `browse.*` there and needs Bun: https://bun.sh

Environment:
  SECONDO_VERSION   Version to install, for example 0.10.0. Defaults to latest.
EOF
}

fail() {
  echo "install.sh: $1" >&2
  exit "${2:-1}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      [ $# -ge 2 ] || fail "--version requires a value" 2
      version="$2"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      fail "unknown argument: $1" 2
      ;;
  esac
done
version="${version#v}"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT INT TERM

install_app() {
  app=/Applications/Secondo.app
  if [ -d "$app" ] && [ "$version" = latest ]; then
    "$app/Contents/MacOS/Secondo" --link
    echo "Secondo.app $("$app/Contents/MacOS/Secondo" --version) is installed and updates itself."
    return
  fi
  if [ "$version" = latest ]; then file=latest.tar.gz; else file="secondo-$version.tar.gz"; fi
  curl -fsSL --retry 3 -o "$tmp_dir/secondo.tar.gz" "https://static.celados.com/secondo/$file" ||
    fail "cannot download https://static.celados.com/secondo/$file"
  # bsdtar and the system's codesign: what a Mac without Homebrew has.
  /usr/bin/tar -xzf "$tmp_dir/secondo.tar.gz" -C "$tmp_dir"
  /usr/bin/codesign --verify --deep --strict \
    -R='identifier "com.celados.secondo" and anchor apple generic and certificate leaf[subject.OU] = "PS6CVRZBZ6"' \
    "$tmp_dir/Secondo.app" || fail "the download is not signed by Celados"

  [ -w /Applications ] || fail "this user cannot write to /Applications"
  # The running copy, by its exact path: it must go before its files do.
  pid="$(pgrep -u "$(id -u)" -f "^$app/Contents/MacOS/Secondo( |\$)" || true)"
  if [ -n "$pid" ]; then
    # shellcheck disable=SC2086 # one pid per line
    kill $pid
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      # shellcheck disable=SC2086
      kill -0 $pid 2>/dev/null || break
      sleep 0.5
    done
    # shellcheck disable=SC2086
    ! kill -0 $pid 2>/dev/null || fail "the running Secondo.app (pid $pid) does not quit; nothing was changed"
  fi
  [ ! -d "$app" ] || mv "$app" "$tmp_dir/previous.app"
  if ! mv "$tmp_dir/Secondo.app" "$app"; then
    [ ! -d "$tmp_dir/previous.app" ] || mv "$tmp_dir/previous.app" "$app"
    fail "cannot write $app"
  fi
  "$app/Contents/MacOS/Secondo" --link
  [ -z "$pid" ] || open -g "$app" --args --background
  echo "Secondo.app $("$app/Contents/MacOS/Secondo" --version) installed. Open it once at this Mac to set it up."
}

install_cli() {
  repo=celados/secondo
  command -v bun >/dev/null 2>&1 || fail "secondo runs on Bun: https://bun.sh"
  if [ "$version" = latest ]; then from=latest/download; else from="download/v$version"; fi
  for file in secondo secondo.sha256; do
    curl -fsSL --retry 3 -o "$tmp_dir/$file" "https://github.com/$repo/releases/$from/$file" ||
      fail "cannot download $file of $version"
  done
  (cd "$tmp_dir" && sha256sum -c secondo.sha256 >/dev/null) || fail "checksum mismatch for secondo $version"
  mkdir -p "$HOME/.local/bin"
  install -m 755 "$tmp_dir/secondo" "$HOME/.local/bin/secondo"
  echo "secondo $("$HOME/.local/bin/secondo" --version) installed to $HOME/.local/bin/secondo"
}

if [ "$(uname -s)" = Darwin ]; then install_app; else install_cli; fi
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "Add $HOME/.local/bin to PATH." >&2 ;;
esac
