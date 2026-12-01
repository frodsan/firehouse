# Firehouse changelog

Newest first. To update, paste an install prompt from the README into Claude Code again.

## Unreleased

### Breaking changes

Firehouse keys now use `⌥⌘`, so they no longer replace Herdr's own keys.

| Action | Before | Now |
|---|---|---|
| New session | `⌘N` | `⌥⌘N` |
| Focus mode | `⇧⌘F` | `⌥⌘F` |
| Open the pull request on GitHub | `⇧⌘G` | `⌥⌘G` |
| Files | `⌘E` | `⌥⌘E` |
| Rails console | `⇧⌘T` | `⌥⌘T` |
| Chats | `⇧⌘C` | `⌥⌘L` |
| Reviews | `⇧⌘R` | `⌥⌘R` |
| Firehouse settings | `⇧⌘,` | `⌥⌘,` |
| Claude on your Herdr config | `⌘,` | `⌥⌘K` |
| Shortcuts | `⇧⌘/` | `⌥⌘/` |

- `⌘N`, `⌘,` and `⇧⌘/` do what Herdr does again: new space, Herdr settings and Herdr's keys.
- `⌘M` minimizes the window again, and `⌘A` selects all in a terminal again.
- Installing Firehouse adds its keys to yours and leaves your other keys alone.

### Features

- Archiving a chat no longer asks first. You can still open the chat from Archived.
- Herdr config, the Claude session on your setup, is now pinned at the top of the chats list with a gear icon. It no longer shows in the sessions list.

### Bug fixes

- The new session dialog no longer lists the chats folder, "workspace".

## 0.0.1 · 2026-12-01

- Initial release.
