# Firehouse

Put out many fires at once. Firehouse runs your coding agents in Herdr and gets their pull requests merged.

## Start a task in one keystroke

- **New session.** `⇧⌘N` takes a prompt and starts an agent, Claude Code or opencode, in its own worktree and branch. Don't wait for it. Type the next prompt and start that one too. Every task runs at the same time, and none touches another's files.
- **Spin-offs.** Find a side task while the agent works on something else? Say "spin off a session to fix the login bug". The agent writes the brief, starts the new session on its own branch, and goes back to what it was doing.

![The New session dialog over a sidebar of sessions in three repos and two sections, with folder, section and worktree choices, and the agent options open: Claude Code or opencode, model, effort and mode](docs/new-session.png)

## See only what needs you

Get each pull request merged, and see a session only when its agent needs you.

- **Focus mode.** `⇧⌘F` shows only the sessions you're pushing to merge.
- **Autopilot.** The agent fixes CI, conflicts and review comments, and merges. The session then leaves your list.
- **Snooze.** Waiting on a reviewer? The session comes back when someone asks for changes, comments or approves.

![Focus mode: only the sessions you picked, with the agent of one asking you a question, and one snoozed and one settled below](docs/focus-mode.png)

## Your pull request, next to the agent

The Pull request panel (`⌥⌘P`) shows the session's failing checks and review threads. Reply, react and resolve threads there, or send them to the agent in one click.

![The Pull request panel beside an agent: a failing check with Why, Fix and Re-run, and review threads from a person and a bot](docs/pull-request-panel.png)

## Reviews in the same place

The Reviews tab (`⇧⌘R`) lists the pull requests that wait for your review, and those assigned to you first. Open one to see its reviewers, only your files, mark them viewed, comment, and approve or request changes, all synced with GitHub. Check out a branch into its own session, or pin a pull request and merge it when it's ready.

![The Reviews tab: a bot's draft assigned to you, the pull requests that wait for your review grouped by repo, and one open on its overview, with its teams, reviewers and suggested reviewers](docs/reviews.png)

![Files changed in a review: Yours, All and Unresolved comments, a file filter, Viewed boxes and a split diff](docs/reviews-files.png)

## Everything else

- **Chats.** `⇧⌘C` holds questions that belong to no repo, and each chat names itself.
- **Tools.** Files opens Neovim and Changes opens lazygit, beside the agent, in the session's worktree.
- **Custom commands.** Your own shell commands go in the command palette and stay on your machine.
- **Settings.** `⇧⌘,` opens the settings for most of Firehouse, like the coding agent, the branch prefix, settling, snooze and reviews.
- **Customize it.** `⌥⌘,` opens an agent that can change Firehouse for you. Just say what you want.
- **Shortcuts.** `⇧⌘H` shows every shortcut.

## Try it

For the latest release, paste this into Claude Code:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest
```
