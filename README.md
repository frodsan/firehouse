# Firehouse

Firehouse is my Herdr setup for running many Claude Code agents at once and getting work done.

## Start a task in one keystroke

- **New session.** `⇧⌘N` takes a prompt and starts an agent in its own worktree and branch. Don't wait for it. Type the next prompt and start that one too. Every task runs at the same time, and none touches another's files.
- **Spin-offs.** Find a side task while the agent works on something else? Say "spin off a session to fix the login bug". The agent writes the brief, starts the new session on its own branch, and goes back to what it was doing.

## See only what needs you

Get each pull request merged, and see a session only when its agent needs you.

- **Focus mode.** `⇧⌘F` shows only the sessions you're pushing to merge.
- **Autopilot.** The agent fixes CI, conflicts and review comments, and merges. The session then leaves your list.
- **Snooze.** Waiting on a reviewer? The session comes back when someone asks for changes, comments or approves.

## Pull requests without leaving the terminal

The Pull request panel (`⌥⌘P`) shows the session's failing checks and review threads. Reply, react and resolve threads there, or send them to the agent in one click. Switches turn on auto-fix, auto-merge and auto-settle for each session.

## Reviews in the same place

`⇧⌘R` lists the pull requests that wait for your review. Open one to see only your files, mark them viewed, comment, and approve or request changes, all synced with GitHub. Check out a branch into its own session, or watch a pull request until it merges.

## Everything else

- **Tools beside the agent.** Files in Neovim, Changes in lazygit and a Rails console open in the session's worktree.
- **Chats.** `⇧⌘C` holds questions that belong to no repo, and each chat names itself.
- **Custom commands.** Your own shell commands go in the command palette and stay on your machine.
- **Settings.** `⇧⌘,` sets the branch prefix, settling, focus mode, snooze time, reviews and the model for text generation.
- **Change it with an agent.** `⌥⌘,` opens an agent in the folder that holds your setup: this repo when you installed from a clone, or `~/.config/herdr-app`. It is a normal session in the sessions list.
- **Shortcuts.** `⇧⌘H` shows every shortcut.

## Try it

For the latest release, paste this into Claude Code:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout from its latest release: https://github.com/frodsan/firehouse/releases/latest
```
