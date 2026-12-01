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

### Enhancements

- Review comments in the pull request panel have one Send to Claude button instead of Ask Claude and Fix with Claude. Claude fixes what it agrees with and asks about the rest.
- The pull request panel shows checks only while some fail or run, and folds Automatically, with its heading naming the switches that are on.
- In the pull request panel, you can read and reply to review threads, and filter them by humans or bots.
- Review comments in the pull request panel show as formatted Markdown, with compact suggestions and reactions you can add.
- The pull request panel has Reopen and GitHub buttons, and its automatic actions are On and Off switches, as in the right-click menu.
- The pull request panel has Re-run all for failed checks.
- Right-click a session to mark its draft pull request ready for review, or to reopen a closed one.
- In a review, All and Unresolved comments open every file that is not marked Viewed, so you no longer open them one by one.
- Firehouse settings shows when a new release is out.
- The welcome dialog can install the Firehouse skills, or refresh them, with one click.
- The command palette has Welcome to Firehouse and What's new in Firehouse.
- Archiving a chat no longer asks first. You can still open the chat from Archived.

### Bug fixes

- The pull request panel no longer lists review threads that you started.
- `⌘M` minimizes the window and `⌘A` selects all in a terminal. Firehouse had replaced your key file with one that left them out.
- The new session dialog no longer lists the chats folder, "workspace".

## 0.0.1 · 2026-12-01

- Initial release.
