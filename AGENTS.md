# Firehouse

The instructions for coding agents that work in this repo. `CLAUDE.md` imports this file for Claude Code.

Firehouse is a Herdr layout for running many coding agent sessions on git repos. For now it starts Claude Code. The repo has the same folders as `~/.config/herdr-app`: `layouts/`, `mods/`, `themes/`, `keys.json` and `firehouse/`. The skills are in `skills/`, one `firehouse-<name>` folder each. `RECIPE.md` describes how everything works.

## Keep work and secrets out

This repo is public. Everything in it, including commit messages, is published.

- Never put anything from a work project in this repo: company, product, repo or service names, paths, hostnames, URLs, ticket IDs, branch names, people's names or code.
- Write examples with neutral placeholders, such as `~/Code/app`, `bin/setup` or `me/fix-login`.
- Never commit a secret: tokens, API keys, passwords, SSH keys, cookies or `.env` files.
- Never add a screenshot of a window that shows work sessions, chats or terminals.
- Before each commit, read the diff for any of the above. If you find something, stop and ask.

## Change a mod

After you change a file in `mods/`, and after a pull that changes one, run `dev/install.sh --sync`. It copies the mods into `~/.config/herdr-app/mods`, and Herdr reloads them. It also merges the Firehouse keys into `~/.config/herdr-app/keys.json`. Edit the mods only in this repo, because the sync overwrites the copies. Then run `herdr-app check ~/.config/herdr-app/mods/<mod>` and look for "check passed". `node --check` misses QuickJS parse errors.

Before each commit that changes `mods/`, run `npm run format`, then `npm run check`. oxfmt formats the mods at a line length of 120, and oxlint lints them. Keep a helper next to the code that uses it. Don't reshape code for unit tests: check a change with `herdr-app check` and a run in the demo window. Let names and small functions explain the code. Write a comment only for a reason the code cannot show, such as a Herdr limit, and no JSDoc. Choose between values with early returns, `if` and `else`, or a lookup object, not nested ternaries: oxlint rejects them in mods that follow this, listed in `.oxlintrc.json`. Leave a blank line before the `return` that ends a block after other statements. Order a file as imports, constants, then what it exports, then its private helpers, written as `function` declarations so they can come after their callers. Name JavaScript files in lowercase with underscores, such as `chat_row.js`. Mod folders keep dashes, as Herdr's own do, such as `firehouse-settings`, and so do skills, whose format allows only dashes. Run `npm install` once to get both. They are dev tools only: Herdr runs the mods as plain JavaScript and never reads `package.json` or `node_modules/`. A commit that only reformats goes in `.git-blame-ignore-revs`, so `git blame` skips it.

## Version

The version is in `VERSION`, and the changes are in `CHANGELOG.md`. Both install into `~/.config/herdr-app/firehouse/`, where the mods read them. The sessions mod shows a "What's new" dialog when the version goes up.

- When a commit changes what a Firehouse user sees or does, bump the version in the same commit. Raise the minor number for a feature and the patch number for a fix. Internal changes, like refactors or RECIPE edits, need no bump.
- Add an entry at the top of `CHANGELOG.md`: `## <version> · <date>`, then one short line for each change, written for the user. Start a fix with "Fix:".
- Changes since the last bump can share one entry. Bump the version once per push, not once per commit.
- Push, then tag the commit `v<version>`, push the tag and create a GitHub release named `<version>` with that version's changelog lines. The install prompt reads https://github.com/frodsan/firehouse/releases/latest, so users get a change only once it is in a release.

## Commit

Commit straight to master. Do not create branches.
