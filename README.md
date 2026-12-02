# Firehouse

Put out many fires at once. Firehouse runs your coding agents in Herdr and gets their pull requests merged.

## Start a task in one keystroke

![The New session dialog, with a prompt box, folder and worktree choices, and the folded Claude options](docs/new-session.png)

- **New session.** `⇧⌘N` takes a prompt and starts an agent in its own worktree and branch. Don't wait for it. Type the next prompt and start that one too. Every task runs at the same time, and none touches another's files.
- **Spin-offs.** Find a side task while the agent works on something else? Say "spin off a session to fix the login bug". The agent writes the brief, starts the new session on its own branch, and goes back to what it was doing.

## See only what needs you

![Focus mode: only the sessions you picked, one that needs you, one working, one snoozed until tomorrow and one settled, with the right-click menu open](docs/focus-mode.png)

Get each pull request merged, and see a session only when its agent needs you.

- **Focus mode.** `⇧⌘F` shows only the sessions you're pushing to merge.
- **Autopilot.** The agent fixes CI, conflicts and review comments, and merges. The session then leaves your list.
- **Snooze.** Waiting on a reviewer? The session comes back when someone asks for changes, comments or approves.

## Your pull request, next to the agent

![The Pull request panel beside an agent: a failing check with Why, Fix and Re-run, and review threads from a person and a bot](docs/pull-request-panel.png)

The Pull request panel (`⌥⌘P`) shows the session's failing checks and review threads. Reply, react and resolve threads there, or send them to the agent in one click.

## Reviews in the same place

![The Reviews tab: pull requests that wait for your review, grouped by repo, with one open on its overview](docs/reviews.png)

![Files changed in a review: Yours, All and Unresolved comments, Viewed boxes and a split diff](docs/reviews-files.png)

The Reviews tab (`⇧⌘R`) lists the pull requests that wait for your review. Open one to see only your files, mark them viewed, comment, and approve or request changes, all synced with GitHub. Check out a branch into its own session, or watch a pull request until it merges.

## Everything else

- **Chats.** `⇧⌘C` holds questions that belong to no repo, and each chat names itself.
- **Tools.** Files opens Neovim and Changes opens lazygit, beside the agent, in the session's worktree.
- **Custom commands.** Your own shell commands go in the command palette and stay on your machine.
- **Settings.** `⇧⌘,` opens the settings for most of Firehouse, like the branch prefix, settling, snooze and reviews.
- **Customize it.** `⌥⌘,` opens an agent that can change Firehouse for you. Just say what you want.
- **Shortcuts.** `⇧⌘H` shows every shortcut.

## Try it

For the latest release, paste this into Claude Code:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest
```
