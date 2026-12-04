#!/usr/bin/env bash

# For working on Firehouse: installs it from this clone into Herdr and Claude Code.
# People who only use Firehouse install it with the Claude prompt in the README.
# It links the layout and themes into ~/.config/herdr-app, and VERSION and CHANGELOG.md
# into ~/.config/herdr-app/firehouse. It copies the mods, because Herdr reloads copied mods
# but not linked ones, and links each skill, named firehouse-<name>, into ~/.claude/skills for
# Claude Code and into ~/.agents/skills, which opencode and other coding agents read.
# It merges the Firehouse keys into your keys.json, because Herdr reads that file as the whole
# key map: a link to the Firehouse keys alone would drop the Herdr defaults.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HERDR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CLAUDE_SKILLS="$HOME/.claude/skills"
AGENT_SKILLS="$HOME/.agents/skills"
FORCE="${FORCE:-0}"
SYNC_ONLY=0

LINKS=(
  layouts/Firehouse.json
  themes/firehouse-dark.json
  themes/firehouse-light.json
)

usage() {
  echo "Usage: dev/install.sh [--force] [--sync]"
  echo
  echo "Links the Firehouse layout and themes into $HERDR, and VERSION and"
  echo "CHANGELOG.md into $HERDR/firehouse. Copies the mods there and links the skills"
  echo "into $CLAUDE_SKILLS and $AGENT_SKILLS. Merges the Firehouse keys into $HERDR/keys.json."
  echo "An existing link is replaced. An existing file is left alone unless you pass"
  echo "--force or set FORCE=1, which moves it to <name>.bak first."
  echo "With --sync, it only copies the mods and merges the keys, for example after a git pull."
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
  # The chats mod has its own copy of agents.js, because a mod cannot import from another mod's folder.
  if ! cmp -s "$ROOT/mods/sessions/agents.js" "$ROOT/mods/chats/agents.js"; then
    echo "mods/chats/agents.js differs from mods/sessions/agents.js. Copy it: cp mods/sessions/agents.js mods/chats/agents.js" >&2
    exit 1
  fi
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

# Adds the Firehouse keys to the person's keys.json and keeps every other key. It first removes
# the sessions.* bindings, so a Firehouse key that moved does not stay on its old key too.
merge_keys() {
  echo "==> Keys"
  local target="$HERDR/keys.json" shown="${HERDR/#$HOME/~}/keys.json"
  if [[ -L "$target" ]]; then
    echo "  skipped  $shown is a link. Replace it with a copy of your keys, then run this again."
    return
  fi
  if [[ ! -f "$target" ]]; then
    echo "  skipped  $shown does not exist. Open Herdr once so it writes its keys, then run this again."
    return
  fi
  local merged
  merged="$(jq -s '
    (.[0] | map_values(with_entries(select((.value | type) != "string" or (.value | startswith("sessions.") | not)))))
    * .[1]' "$target" "$ROOT/keys.json")"
  if [[ "$merged" == "$(jq . "$target")" ]]; then
    echo "  ok       $shown"
    return
  fi
  printf '%s\n' "$merged" > "$target.tmp"
  mv "$target.tmp" "$target"
  echo "  merged   $shown"
}

if [[ "$SYNC_ONLY" -eq 1 ]]; then
  sync_mods
  merge_keys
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
merge_keys

echo "==> Skills"
for skill in "$ROOT"/skills/firehouse-*/; do
  name="$(basename "$skill")"
  link "${skill%/}" "$CLAUDE_SKILLS/$name"
  link "${skill%/}" "$AGENT_SKILLS/$name"
done
# Earlier versions linked the skills as one Claude plugin, ~/.claude/skills/firehouse, and without the
# firehouse- prefix into ~/.agents/skills and ~/.config/opencode/skills. Those links point into this
# clone at folders that are gone now.
for old in "$CLAUDE_SKILLS/firehouse" "$AGENT_SKILLS"/{pr-autofix,pr-fix,spin-off,update-branch} \
  "${XDG_CONFIG_HOME:-$HOME/.config}"/opencode/skills/{pr-autofix,pr-fix,spin-off,update-branch}; do
  if [[ -L "$old" && "$(readlink "$old")" == "$ROOT/"* ]]; then rm "$old"; echo "  removed  ${old/#$HOME/~}"; fi
done
