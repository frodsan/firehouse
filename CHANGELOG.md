# Firehouse changelog

To update to the latest release, paste this into Claude Code:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest
```

## Unreleased

### Enhancements

- Settled has a Remove all button. It warns first about sessions with uncommitted changes, and lets you remove all of them or only the ones without changes. Removed sessions leave the list at once, and their worktrees and conversations are deleted in the background.
- Removing one settled session works like Remove: it warns about uncommitted changes, then deletes everything. "Remove kept" is gone, since nothing is kept anymore.
- The pull request panel shows a centered note when the session has no pull request yet, with the Fix switch to turn auto-fix on early.
- The pull request panel explains in plain words when a session isn't in a git repo, or its repo isn't on GitHub.
- When nothing waits for your review, Reviews says All caught up, with what you reviewed today, drafts and watched pull requests, instead of showing the last one you reviewed.

### Bug fixes

- Turning on auto-fix from the right-click menu no longer closes the pull request panel right after opening it.
- Run now in the pull request panel retries the failing checks and comments auto-fix already sent, and the status says when that is why it waits.
- Worktrees are deleted with Worktrunk, so its remove hooks run, processes left in the worktree stop, and a merged branch is deleted with it.
- Removing a session in its own worktree now deletes its worktree and Claude conversation too, even with uncommitted changes. The dialog says first what is lost. The branch stays, unless it is merged.
- A pull request you already reviewed no longer stays in Reviews while GitHub's search lags behind. It moves to Recently reviewed.

## 0.6.0 · 2026-12-02

### Enhancements

- Focus mode is now a filter button in the Sessions heading, next to Refresh, instead of its own tab.
- The Working group now folds working sessions in the full list too. If you'd rather keep them in place, turn it off in Firehouse settings, under Sessions.

### Bug fixes

- Auto-fix waited for as long as a session stayed selected, even with Herdr in the background. Now it waits only while Herdr is in front, and at most 3 minutes.
- Snoozed sessions are hidden in the sessions list too, not only in focus mode. They wait under Snoozed.

## 0.5.0 · 2026-12-02

### Enhancements

- The pull request panel shows what auto-fix is doing: running, waiting and why, or needs you, when it checks next, and its recent rounds. Run now starts a round right away.
- In the pull request panel, Automatically unfolds while auto-fix runs, needs you or has just finished a round.
- Auto-fix can be turned on before the pull request exists, and starts when one opens.
- Turning on auto-fix from the right-click menu opens the pull request panel.
- The pull request panel has a close button next to Refresh.

### Bug fixes

- The Reviews tab no longer shows a dot when only drafts wait for your review.
- What's new opens only when Firehouse starts, not at a random moment later.

## 0.4.0 · 2026-12-02

### Enhancements

- After you approve a pull request in Reviews, the next one that waits for you opens.
- Files changed shows All when none of the changed files are yours.

### Bug fixes

- Long lines in a review's diff wrap instead of being cut off.

## 0.3.0 · 2026-12-02

### Enhancements

- The top of the sidebar has separate Sessions and Focus tabs, so you can see which list you are on.

## 0.2.1 · 2026-12-02

### Enhancements

- `⇧⌘S` also turns off focus mode, so it shows every session.

### Bug fixes

- Update Firehouse no longer says an old version is the latest. It now reads the installed version each time, and says so when it cannot reach GitHub.

## 0.2.0 · 2026-12-02

### Enhancements

- `⇧⌘S` jumps to the sessions list.
- Open on GitHub in the right-click menu opens the repo when the session has no pull request.
- New session folds the Claude options by default. You can change it in Firehouse settings.
- The top of the sidebar has buttons to open the command palette (`⇧⌘P`) and hide the sidebar (`⌘B`).

## 0.1.0 · 2026-12-01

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

- Revamped pull request panel: read, reply to and react on review threads, send comments to Claude in one click, and see only failing checks, with Re-run all.
- The right-click menu on a session can mark a draft pull request ready for review, or reopen a closed one.
- In a review, All opens every file you have not marked Viewed.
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
