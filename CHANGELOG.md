# Firehouse changelog

To update to the latest release, paste this into Claude Code:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest
```

## Unreleased

### Breaking changes

- Three Firehouse keys move, so they no longer replace Herdr's own keys:

  | Action | Before | Now |
  |---|---|---|
  | New session | `⌘N` | `⇧⌘N` |
  | Claude on your Herdr config | `⌘,` | `⌥⌘,` |
  | Shortcuts | `⇧⌘/` | `⇧⌘H` |

- `⌘N`, `⌘,` and `⇧⌘/` do what Herdr does again: new space, Herdr settings and Herdr's keys.
- Installing Firehouse adds its keys to yours and leaves your other keys alone.
- Herdr config is now a normal session in the sessions list, and `⌥⌘,` selects it. The pinned row in the chats list is gone. When a session already runs in your config folder, `⌥⌘,` selects that one.

### Features

- The welcome dialog has an Install button for the Claude skills, or Refresh when they are there. It copies them from your Firehouse release on GitHub.
- The command palette has Welcome to Firehouse and What's new in Firehouse.
- Archiving a chat no longer asks first. You can still open the chat from Archived.

### Bug fixes

- `⌘M` minimizes the window and `⌘A` selects all in a terminal. Firehouse had replaced your key file with one that left them out.
- The new session dialog no longer lists the chats folder, "workspace".

## 0.0.1 · 2026-12-01

- Initial release.
