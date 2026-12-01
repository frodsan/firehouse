#!/usr/bin/env bash

# For working on Firehouse: installs it from this clone into Herdr and Claude Code.
# People who only use Firehouse install it with the Claude prompt in the README.
# It links the layout, themes and keys into ~/.config/herdr-app, and VERSION and CHANGELOG.md
# into ~/.config/herdr-app/firehouse. It copies the mods, because Herdr reloads copied mods
# but not linked ones, and links the Claude skills into ~/.claude/skills/firehouse.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HERDR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
SKILLS="$HOME/.claude/skills/firehouse"
FORCE="${FORCE:-0}"
SYNC_ONLY=0

LINKS=(
  layouts/Firehouse.json
  themes/firehouse-dark.json
  themes/firehouse-light.json
  keys.json
)

usage() {
  echo "Usage: dev/install.sh [--force] [--sync]"
  echo
  echo "Links the Firehouse layout, themes and keys into $HERDR, and VERSION and"
  echo "CHANGELOG.md into $HERDR/firehouse. Copies the mods there and links the skills"
  echo "into $SKILLS."
  echo "An existing link is replaced. An existing file is left alone unless you pass"
  echo "--force or set FORCE=1, which moves it to <name>.bak first."
  echo "With --sync, it only copies the mods, for example after a git pull."
}

for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --sync) SYNC_ONLY=1 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Unknown option: $arg"; usage; exit 1 ;;
  esac
done

link() {
  local source="$1" target="$2" shown="${2/#$HOME/~}"

  if [[ -L "$target" && "$(readlink "$target")" == "$source" ]]; then
    echo "  ok       $shown"
    return
  fi
  if [[ -L "$target" ]]; then
    rm "$target"
  elif [[ -e "$target" ]]; then
    if [[ "$FORCE" != "1" ]]; then
      echo "  skipped  $shown exists. Run with --force to replace it."
      return
    fi
    mv "$target" "$target.bak.$(date +%Y%m%d%H%M%S)"
    echo "  moved    $shown aside"
  fi
  mkdir -p "$(dirname "$target")"
  ln -s "$source" "$target"
  echo "  linked   $shown"
}

sync_mods() {
  echo "==> Mods"
  local dir name target
  for dir in "$ROOT"/mods/*/; do
    name="$(basename "$dir")"
    target="$HERDR/mods/$name"
    [[ -L "$target" ]] && rm "$target"
    mkdir -p "$target"
    rsync -a --delete --exclude gpui-kit.d.ts --exclude jsconfig.json --exclude .DS_Store "$dir" "$target/"
    echo "  synced   ${target/#$HOME/~}"
  done
}

if [[ "$SYNC_ONLY" -eq 1 ]]; then
  sync_mods
  exit
fi

echo "==> Herdr"
for file in "${LINKS[@]}"; do
  link "$ROOT/$file" "$HERDR/$file"
done
# Older installs linked the whole firehouse folder. Replace that link with a real folder.
[[ -L "$HERDR/firehouse" ]] && rm "$HERDR/firehouse"
for file in VERSION CHANGELOG.md; do
  link "$ROOT/$file" "$HERDR/firehouse/$file"
done
sync_mods

echo "==> Claude skills"
link "$ROOT/skills/firehouse" "$SKILLS"
