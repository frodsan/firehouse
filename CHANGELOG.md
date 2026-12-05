# Firehouse changelog

To update to the latest release, paste this into Claude Code:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest
```

## Unreleased

### Enhancements

- The command palette has "New chat".

### Bug fixes

- Fix: "Remove all" in archived chats asks in a dialog that fits its text.

## 0.12.0 · 2026-12-04

### Enhancements

- A review shows the pull request description as its author wrote it, with every section.
- Reviews names who a pull request is for when its assignee is not its author, like "@deps-bot for @alice", unless that is you.
- Collapsible sections in descriptions and comments, `<details>` on GitHub, open and close in a review.

### Bug fixes

- Fix: "Mark as reviewed" on the open pull request moves on to the next one, as an approval does.

## 0.11.0 · 2026-12-04

### New features

- Sessions and chats can run opencode as well as Claude Code. "Coding agent" in Firehouse settings picks the default, and the New session dialog can pick the other one for one session. Auto-fix and the PR panel work with both.
- An opencode session can pick its model and effort in the New session dialog.

### Enhancements

- Firehouse settings has a "Coding agent" section with the default agent and its text generation model. "Merge when ready" starts with "Weekdays only".

### Bug fixes

- Fix: ⌘↵ in the New session box no longer adds a new line to your message.

## 0.10.0 · 2026-12-04

### New features

- "Files changed" in a review has a search box that filters the files by path.
- Reviews has an "Assigned to you" group at the top, with the pull requests assigned to you that you did not open, drafts too.
- "Approvals" can add reviewers: GitHub's suggested reviewers, and a box that searches people and teams as you type.
- A pull request assigned to you has "Merge when ready" without pinning it first. On a draft, it marks it ready for review first.
- Finish your review has "Approve and merge when ready" for a pull request assigned to you. Approved ones stay under "Assigned to you", with their merge state, until they merge.

### Enhancements

- "Remove all" in Settled shows a spinner while it looks for uncommitted changes, and the check is faster.
- In a review, a long title gets a smaller font, and a very long one ends in "…", with the full title on hover.
- The Firehouse skills are named "firehouse-pr-fix" and so on, and also load in opencode and other coding agents. The update installs them again under the new names.

### Bug fixes

- Fix: a pull request assigned to you no longer counts in the Reviews dot once you approved it, also when you commented after the approval.
- Fix: "Approvals" shows an approval with a check even when that person commented later, as on GitHub.
- Fix: "Approvals" shows every current reviewer, also for pinned and recently reviewed pull requests, and updates after you add one.
- Fix: outside merge hours, a pinned pull request says when it queues or merges, like "Monday at 8:00", not only the hour.
- Fix: a reaction in a review shows at once. Posting, resolving or a new commit no longer reloads the whole view.

## 0.9.0 · 2026-12-04

### New features

- When you comment on a changed line in a review, "Suggest" adds a GitHub suggestion with that line, ready to edit.
- Comment boxes in a review have a formatting toolbar like GitHub's, with bold, italic, quote, code, links and lists.

### Enhancements

- "Approvals" lists reviewers like GitHub, with each team's reviewers under it, and a button to request a review again.
- Merge when ready merges only in your merge hours, also in repos without a merge queue, and only on weekdays. You can change both in Firehouse settings.
- Check out in Reviews finds the repo's folder by its GitHub remote, so a clone in a folder with another name works too.

## 0.8.0 · 2026-12-03

### New features

- Recently reviewed in Reviews has a "Clear" button.
- You can edit your own comments in a review.
- "Review again" in the right-click menu brings a recently reviewed pull request back to the top.
- Archived in Chats has a "Remove all" button.
- The right-click menu on a session or a review has "Copy GitHub URL", next to "Open on GitHub". Comments in a review have it too.

### Enhancements

- Comment boxes in Reviews grow as you type.
- "Watch until merged" in Reviews is now "Pin". A pinned pull request stays under Pinned, even after it merges, until you unpin it.
- A pull request you only commented on waits under "Awaiting reply" in Reviews, and comes back up when someone replies or asks you again. "Mark as reviewed" in its right-click menu moves it on.

## 0.7.0 · 2026-12-03

### New features

- Settled has a "Remove all" button.
- In a review, each file has a button to copy its path, and one to expand all its lines.

### Enhancements

- Removing a session also deletes its worktree and conversation.
- Reviews says "All caught up" when nothing waits for you.
- The pull request panel explains when there's no pull request, git repo or GitHub remote.

### Bug fixes

- "Run now" in the pull request panel retries auto-fix.
- The pull request panel stays open after you turn on auto-fix from the right-click menu.
- Reviews no longer lists pull requests you already reviewed.
- Worktrees are removed with Worktrunk, so its hooks run.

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
