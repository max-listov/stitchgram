#!/bin/sh
# Installs the signed files of a release on a clean system, from the folder and as a download, before anyone
# else can get them: try-release.sh <folder>. It writes into the home folder of the current user.
set -eu
folder=$(cd "$1" && pwd)
program="$HOME/.local/bin/stitchgram"
[ ! -e "$program" ] || { echo "$program exists. Use a clean system." >&2; exit 1; }
version=$(sed -n 's/^ *"version": *"\([0-9.]*\)".*/\1/p' "$folder/manifest.json" | head -n 1)

expect() { # what must be in the text, the text
  case "$2" in *"$1"*) echo "ok: $1" ;; *) echo "expected $1 in: $2" >&2; exit 1 ;; esac
}

python3 -m http.server 8931 --bind 127.0.0.1 --directory "$folder" > /dev/null 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
tries=0
until curl -fs http://127.0.0.1:8931/SHA256SUMS > /dev/null; do
  tries=$((tries + 1)); [ "$tries" -lt 50 ] || exit 1; sleep 0.2
done

expect '"action":"installed"' "$(STITCHGRAM_RELEASE=http://127.0.0.1:8931 sh "$folder/install.sh" --json)"
expect '"action":"noop"' "$(sh "$folder/install.sh" --from "$folder" --json)"
expect "stitchgram $version" "$("$program" --version)"
expect '"daemonState":"unconfigured"' "$("$program" status --brief --json | tr -d ' ')"
if [ "$(uname -s)" = Darwin ]; then
  codesign --verify --strict "$program"
  # launchd starts the program through the app of the service. Without an account the program says so and ends.
  service="$HOME/.local/libexec/StitchGram Service.app"
  log="$HOME/Library/Logs/stitchgram-service.log"
  mkdir -p "$HOME/.config/stitchgram"
  printf 'TG_API_ID=1\nTG_API_HASH=%032d\n' 0 > "$HOME/.config/stitchgram/.env"
  "$program" service start > /dev/null 2>&1 &
  start=$!
  tries=0
  until grep -qs 'There is no Telegram session yet' "$log"; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || { echo "The service did not start through its app:" >&2; cat "$log" >&2; exit 1; }
    sleep 1
  done
  kill "$start" 2>/dev/null || true
  wait "$start" 2>/dev/null || true
  expect "$service/Contents/MacOS/StitchGramService" "$(cat "$HOME/Library/LaunchAgents/com.stitchgram.service.plist")"
  spctl --assess --type execute --verbose "$service"
  # The archive of the app is only in the program for Apple silicon.
  if [ "$(uname -m)" = arm64 ]; then
    expect '"action":"installed"' "$("$program" app install --open false --json | tr -d ' \n')"
    spctl --assess --type execute --verbose "$HOME/Applications/StitchGram.app"
    "$program" app uninstall > /dev/null
  fi
fi
expect "$program" "$("$program" uninstall --json)"
for path in "$program" "$HOME/.local/libexec/StitchGram Service.app" "$HOME/Library/LaunchAgents/com.stitchgram.service.plist"; do
  [ ! -e "$path" ] || { echo "$path is still there." >&2; exit 1; }
done
echo "StitchGram $version works on $(uname -s) $(uname -m)."
