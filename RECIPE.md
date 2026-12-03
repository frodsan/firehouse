# Firehouse

A Herdr layout for running many Claude Code sessions on git repos at once. The left sidebar lists sessions grouped by repo, each with a status dot and its pull request. The right side shows the active session's tabs as pills, its panes as cards and a Pull request panel. Each session is a Herdr space with its own git worktree and Claude. Claude fixes CI failures, conflicts and review comments on its own pull requests. A session settles after its pull request merges. A second sidebar list holds chats with Claude that belong to no repo.

## Add Firehouse

Read Herdr's `AGENTS.md` and every file here before you write anything. Firehouse is a layout folder plus Claude skills, so it needs more than the general steps in `AGENTS.md`, which copy only `layouts/` and `mods/`.

1. Tell the person what Firehouse does outside its folders. The mods run `gh`, `git`, `wt`, `claude`, `lazygit` and `nvim`, and `jq` when it is installed. They reach GitHub through `gh`, read `~/.claude/projects` for chat titles and conversations, and write `appearance` and `sounds` in `~/.config/herdr-app/settings.json`.
2. Copy these into `~/.config/herdr-app` at the same paths: `layouts/Firehouse.json`, the six folders in `mods/`, `themes/firehouse-dark.json`, `themes/firehouse-light.json`. Copy `VERSION` and `CHANGELOG.md` into `~/.config/herdr-app/firehouse/`.
3. Copy `skills/firehouse` to `~/.claude/skills/firehouse`. Auto-fix, the update-branch button and spin-offs need it.
4. Merge `keys.json` into the person's `~/.config/herdr-app/keys.json`, as `AGENTS.md` says. It has only the Firehouse keys, and none of them is a Herdr default, so add them and keep every other key. Never copy it over the person's file, because Herdr reads that file as the whole key map. Ask before you replace a key the person bound themselves.
5. Run `herdr-app check` on each mod, then `layout.switch {name: "Firehouse"}`. The welcome dialog lists any missing tools.

### Update

If `~/.config/herdr-app/firehouse/VERSION` exists, Firehouse is already installed, and this is an update. Do not rename anything. If `layouts/Firehouse.json` exists without that file, it is an install from before versions, so update it the same way, and show the whole `CHANGELOG.md`.

- Use the files of the latest release, at https://github.com/frodsan/firehouse/releases/latest, unless the person asked for the master branch. Then use master, and say that it may have unreleased changes. Compare the installed `VERSION` with the new `VERSION`, and tell the person the `CHANGELOG.md` entries in between.
- Replace the files from steps 2 and 3 with the ones here. If they are links into a clone of this repo, run `git pull` and `dev/install.sh --sync` in the clone instead.
- Keep the person's `settings.json`, `shared.json`, `data/` and their own changes to `keys.json`. Add new Firehouse keys. When a `sessions.*` action moved to a new key, remove the old binding, and give that key back its Herdr default if it has one. Each `sessions.*` action has one key, the one in this `keys.json`, unless the person bound it themselves.
- Then run step 5. Herdr shows the changes in a What's new dialog.

## What you see

The window has no system title bar. The macOS window buttons sit at 12px, 16px. The window background is `canvas`, `#262624`. Dividers are 1px `border`, `#3e3d39`.

Left to right:

1. **Sidebar**, 296px wide, between 200px and 520px, background `chrome`, `#1f1e1d`. Top to bottom:
   - Brand row, 46px, the `sessions` mod with `brand`. It drags the window, and has the Herdr logo and title like Herdr's own header, with a command palette button and Hide the sidebar. While the sidebar is hidden, the tab bar shows a Show the sidebar button at its left.
   - Header row, 34px, 14px icons in `dim`, `#85837b`. On the left, as tabs with one always highlighted: sessions, chats, reviews with a 7px `accent` dot while pull requests that are not drafts wait, and one icon per sidebar extension. Focus mode is a filter on the sessions list: a fire button left of Refresh in its heading, `accent` while on, with a Focus mode banner over the list. On the right: settings. An active icon is `accent`, `#d97757`, on `raised`, `#30302e`.
   - The list, a stack of three children: sessions, chats and reviews. The sessions list shows first, under a "Sessions" heading with refresh, add a folder and new session buttons. Refresh asks git and GitHub now and spins until the pull requests come back.
   - Two 0px blocks: a background copy of `chats` and `custom-commands`.
   - Footer, 69px, `workspace-chrome` with its footer role: Settings and Add machine.
2. **Work column**. Top to bottom:
   - Tab bar, 42px, `chrome`, 1px bottom border. It drags the window. Tab pills are 29px tall, 10px side padding, 7px corners, 12.8px text, names cut at 170px. The active pill is `raised` with a `border` outline and a close button. Each pill shows the program icon, a spinning 12px spinner in `working`, `#e3b341`, while an agent works, and a 6px dot in `blocked`, `#f0883e`, or `done`, `#3fb950`. On the right are 26px buttons: Files, Changes and Pull request. The Pull request button shows the number, such as `#1234`, and a 7px CI dot. The dot is `ansi1`, `#f85149`, for failed, `working` for running and `done` for passed. When auto-fix is waiting, an "Auto-fix: …" button with a wrench and a "Run" label comes before them.
   - Body, a row with 8px padding and 8px gaps. The active tab's panes are cards with 10px corners, a 1px `border` frame and a 1px `accent` frame when focused. Each card has Herdr's `pane` header, 30px, at the top. Terminal padding is 14px by 12px.
   - Pull request panel, on the right of the body, 368px wide, between 280px and 900px, hidden at start.
   - Status bar, 28px, Herdr's `workspace-status` mod.

Type is Herdr's UI font. Sidebar rows are 13px, meta lines 11px to 12px.

**Session row.** 6px by 8px padding, 6px corners, `selected`, `#45443f`, when active. A 7px status dot: `working` pulsing from 35% to 100% opacity every 1.2 seconds, `blocked`, `done`, or `idle`, `#85837b`, at 60%. Then the name and a meta line. With a pull request, the meta line is `#1234`, the review state, Merged, Closed or Draft, and its age. A review state is "Approved" in `done`, "Changes requested" in `ansi1` or "Review" in `dim`. A pull request icon in front is `done` when open, `ansi5`, `#a371f7`, when merged and `ansi1` when closed. On hover, a star and a settle button appear.

**Groups.** Folders, then Working, Snoozed and Settled. Working, Snoozed and Settled fold, and show a count such as "Settled · 34".

**Chats list.** A "Chats" heading with a + button, then one row per chat: a 6px dot, the name and "5m ago". On hover, an archive button and a remove button appear. A folded "Archived · N" group is at the bottom.

**Dialogs**, `popover`, `#30302e`: new session, Firehouse settings, keyboard shortcuts, custom commands and welcome.

## How it behaves

**Agent status.** Working shows a pulsing `working` dot in the row and a spinner in the tab pill. Blocked and done show solid `blocked` and `done` dots, and count as needing you. Idle shows a dimmed `idle` dot.

**Keys.** These are in `keys.json`:

| Key | Action |
|---|---|
| `⇧⌘N` | New session dialog. It takes a prompt and a folder. While the sidebar shows the chats list, it starts a new chat. |
| `⌘B` | Shows or hides the sidebar. |
| `⌘↑`, `⌘↓` | Previous and next session in the order the sidebar shows. |
| `⇧⌘F` | Focus mode. It shows starred sessions only and turns sounds off. |
| `⇧⌘G` | Opens the pull request on GitHub. |
| `⌘E` | Files: Neovim in a pane on the right, in the session's worktree. |
| `⌥⌘C` | Changes: lazygit in a pane on the right. |
| `⇧⌘T` | A "Rails console" tab running `bin/rails console`. |
| `⌥⌘P` | Shows or hides the Pull request panel. |
| `⇧⌘S` | Shows every session: the sessions list, from the chats or reviews list, with the sidebar shown and focus mode off. |
| `⇧⌘C` | Swaps the sessions list and the chats list. |
| `⇧⌘R` | Swaps the sessions list and the reviews list. |
| `⇧⌘,` | Firehouse settings. The gear in the header opens it too. |
| `⌥⌘,` | Herdr config: Claude in the git repo that holds `layouts/Firehouse.json`, through its link, or in `~/.config/herdr-app` when there is none. It runs on the current branch, with no worktree. It shows as a normal session, and it selects a session already open in that folder instead of starting a new one. |
| `⇧⌘H` | Keyboard shortcuts dialog. |

**New session.** Herdr fetches the default branch and creates a worktree with `wt switch <branch> --create`. Worktrunk runs its hooks, and Herdr starts Claude with the prompt and the model, effort and mode you picked. The dialog remembers the last choices. Model, Effort and Mode fold under a Claude row that names the current choice. For a Default choice it names Claude Code's own default: `ANTHROPIC_MODEL`, then `model` and `effortLevel` in `~/.claude/settings.json`. The Claude options setting picks folded or open, and a click changes it for that dialog only. The branch is the settings prefix plus a slug that `claude -p` writes with the Text generation model and effort, Haiku at low effort by default, with a fallback from the prompt words.

**Clicks.** A row click selects the space and focuses its Claude pane. The unfolded Settled group header has Remove all. It checks every settled worktree with `git status --porcelain` first. With no uncommitted changes, a plain confirm; with some, its own dialog names them and offers Remove all or Only the N without changes. The ✕ on a settled row checks the same way and deletes everything on Confirm. The chosen sessions leave the list at once, and `wt remove --force` deletes their worktrees, with their conversations, in the background. Remove asks first. For a session in its own worktree, the list checks the worktree with `git status --porcelain` and `git log HEAD --not --remotes`, and the dialog says when uncommitted changes are lost or unpushed commits stay on the branch. On confirm it closes the session, deletes the worktree with `wt remove --force --reap`, and deletes its Claude conversation. The branch stays unless Worktrunk finds it merged. The dialog runs `sessions.remove-confirmed`, which reads the session from the shared key `sessions.removeAsk`. Right-clicking a row opens its menu: focus mode and settle, then Open on GitHub, which opens the pull request, or the repo from its GitHub `origin` when there is none, and Copy GitHub URL, which copies that link, Update branch, Ready for review on a draft pull request and Reopen pull request on a closed one, then the Automatically toggles, Move to section, and last Rename and Remove. A starred session's menu also has Snooze… and Pin. A snoozed row has a clock button to change the time or unsnooze. Dragging moves a session.

**Pull request panel.** It shows checks, reviews and the branch state. Its header has Refresh and a close button. Comments lists the unresolved review threads that someone else started, with each first comment rendered as Markdown, without HTML comments or images. A ```suggestion block shows as a small "Suggested change" box in the terminal font, with its first 4 lines until Show more. Each comment shows its reactions as pills that toggle yours, and ☺ opens the 8 GitHub reactions. The pills change at once, and `addReaction` or `removeReaction` runs in the background. The query reads up to 30 comments for each thread. "N replies" in a card unfolds the replies under it. Reply opens a reply box under that card only, and Reply posts with `addPullRequestReviewThreadReply`. When some threads come from bots, All, Humans and Bots chips pick which ones show, All first. Each card has Send to Claude, and the heading has Send all to Claude for the threads that show. Both send the comments to the `pr-fix` skill in `address` mode. Claude fixes what it agrees with, and explains and asks about the rest. Under the title, a row of buttons has Ready for review on a draft, Reopen on a closed pull request, Update branch while it is open, and GitHub, which opens the pull request. While it is open, an Automatically group, folded by default, has the same On and Off rows as the right-click menu. Folded, its heading names the switches that are on. Fix turns on auto-fix, Merge turns on merge when ready, and Settle turns on auto-settle. The Checks section shows only while checks fail or run. It lists the failing ones, and its heading counts failing and running checks. A failed GitHub Actions check has Why?, Fix and Re-run, which runs `gh run rerun <run id> --failed`. With more than one failing check, the Checks heading has Why?, Fix all and Re-run all, which reruns the failed jobs of each run once. 

**Auto-fix.** Every 2 minutes, Herdr reads failed checks, conflicts, unresolved review threads and 👎 reactions with `gh api graphql`. Each pass saves its decision for every session in `pr.autoFixWhy`: watching, waiting with the reason (Claude busy, checks running, you are in the session, no pull request yet) or fixing. `pr.autoFixRounds` keeps the last 5 rounds and their results, and `pr.autoFixPassAt` the time of the pass. Under the Fix switch, the panel shows that status, the next check, the last round, Run now and the recent rounds. Run now clears a pause or needs you, forgets the checks and threads already sent, except 👎 warnings, and starts a round. When everything on the commit was already sent, the status says so. A panel requested from the right-click menu goes through the shared key `panel.want`, so the tab bar shows it instead of restoring the session's saved panel. Automatically opens by itself while a round runs, auto-fix needs you or is paused, or a round ended in the last 10 minutes, until you fold it. Auto-fix can be on before the pull request exists. Turning it on from the right-click menu selects the session and opens its panel. It sends the work to the session's Claude with `hc send` as a `/firehouse:pr-autofix` request. The first round starts within 2 seconds of turning auto-fix on, or as soon as Claude goes idle, even while you look at the session. While you look at the session, meaning it is selected and Herdr is the app in front, it waits and shows the "Auto-fix" button in the tab bar, for at most 3 minutes. Then it sends the round anyway. After 5 rounds of review threads, or when Claude writes `needs_you` to `data/autofix/<PR>.json`, it stops and marks the session blocked. When Claude ends a round without writing that file, Herdr counts the round as done after Claude is idle for a minute, so merge when ready does not wait forever. A 👎 from someone else on a reply that contains `[AI-generated]` posts a warning notification.

**Merge when ready.** Herdr adds the pull request to GitHub's merge queue once it is approved, mergeable and not a draft, and its merge state is clean, unstable or has hooks. It queues only during the merge hours in Firehouse settings, 8:00 to 17:00 local time by default. Pull requests already in the queue still merge after that. Repos without a merge queue use GitHub auto-merge, which ignores the hours. It takes the pull request out of the queue while auto-fix works on it, and queues it again afterwards. Once the pull request is in the queue, Herdr snoozes the session while it is queued, shown as "Snoozed while queued", unless you snoozed it yourself. With auto-fix on, a drop from a conflict or a failing check on the pull request stays snoozed as "Until you need me", because auto-fix fixes it. Any other drop wakes the session with an error notification, and Herdr queues it again after a new commit or an auto-fix round. Turning Merge when ready off and on also queues it again.

**Settle.** A merged or closed pull request moves its session to Settled. After the keep setting, 7 days by default, Herdr removes the worktree, uncommitted changes included, and the Claude conversation, with `wt remove --force --reap`. The branch stays, with its commits, unless Worktrunk finds it merged. Restore brings Claude back on the same conversation.

**Snooze.** It hides a session, in the sessions list and in focus mode, until a time, such as tomorrow at 9:00 or next Monday at 9:00. Hidden sessions wait in a folded Snoozed group at the end of the list. The settings set the hour. A session with an open pull request also has "Until you need me". Every 2 minutes, Herdr checks the pull request with `gh api graphql` and wakes the session when a person asks for changes or writes a comment, when it closes, when a person approves and neither merge when ready nor auto-merge is on, or, without auto-fix, when a person leaves a review. Bots, your own comments and approvals that Herdr will merge do not wake it. Auto-fix wakes a snoozed session early when it needs you. In focus mode, that plays the blocked sound.

**Chats.** A new chat opens a space in `data/chats/workspace` running `claude --session-id <uuid>`. Opening a closed chat runs `claude --resume <uuid>`. The background copy names each chat once from its first message with `claude -p` and the Text generation settings, and marks it `titled`. When Claude exits, the space closes and the chat moves to Archived. Opening an archived chat restores it. After the archived chats setting, 7 days by default, an archived chat's conversation moves to `~/.Trash`.

**Custom commands.** The palette's "Edit custom commands…" opens an editor of title and shell command pairs. Each one becomes a palette entry that opens a terminal on the right running the command in the login shell.

## Built from

Layout `layouts/Firehouse.json`:

```
root row
  sidebar column, 296px
    brand block, 46px: sessions {brand: true}
    sidebar-header block, 34px: sessions {header: true}
    sidebar-lists stack, active "sessions"
      sessions block: sessions
      chats block: chats
      reviews block: reviews
    chats-watch block, 0px: chats {watch: true}
    reviews-watch block, 0px: reviews {watch: true}
    custom-commands block, 0px: custom-commands
    sidebar-footer block, 69px: workspace-chrome {footer: true}
  views stack, active "work"
    work column
      tabs block, 42px: sessions {bar: true}
      work-body row, padding 8, gap 8
        main block: the active tab, pane header mod "pane"
        panel column, 368px, hidden
          panel-body stack: pull-request block: sessions {pr: true}
      status block, 28px: workspace-status
    reviews-view block: reviews {view: true}
```

Themes `themes/firehouse-dark.json` for dark mode and `themes/firehouse-light.json` for light mode. The layout sets `"theme": { "light": "firehouse-light", "dark": "firehouse-dark" }`, so Herdr follows the system appearance or `appearance` in settings.json. The mods use theme color names only, so both themes recolor them. `keys.json` has only the Firehouse keys. None of them replaces a Herdr default. New session uses `⇧⌘N`, Herdr config `⌥⌘,` and Shortcuts `⇧⌘H`, because Herdr binds their old keys.

Mods:

- `sessions`. With no props it is the list and owns all background work. Its roles are `brand`, `header`, `bar`, `pr`, `composer`, `menu` and `welcome`. The welcome dialog opens on the first start, with `herdr-app do sessions.welcome` and from the command palette. `mod.json` adds Welcome to Firehouse, What's new in Firehouse and Update Firehouse to the palette. `VERSION` and `CHANGELOG.md` install into `~/.config/herdr-app/firehouse`. When VERSION is newer than the shared key `firehouse.seenVersion`, the list opens a What's new dialog with the newer changelog entries. A first start only saves the version. `sessions.whats-new` and the What's new link in Firehouse settings show the whole changelog. Twice a day, the list reads the latest release with `gh api`, or with `curl` when `gh` is not logged in, and saves it in `firehouse.latest`. Each check, and Update Firehouse, first reads `VERSION` again into `firehouse.seenVersion`, because an update that changes no mod file does not reload the mod. Only the read at start opens What's new, and not on a clone install, where the layout links into a git repo; later reads save the version quietly. A check that cannot reach GitHub says so. When it is newer than the installed version, the settings gear has a dot, and Firehouse settings starts with a row that opens the update dialog. `sessions.update`, also in the command palette as Update Firehouse, opens that dialog, or says the version is the latest. The dialog shows the release's `CHANGELOG.md` entries newer than the installed version, read from `raw.githubusercontent.com` at the tag. Update starts a Claude session in the config folder, the same folder as Herdr config, with the README install prompt as its first message. Skip this version saves it in `firehouse.updateSkipped`, which hides the dot until a newer release. Its Set up card has the branch prefix, an Appearance choice of Dark, Light or Match system that writes `appearance` in settings.json, and the tool checks. The Firehouse skills check has Install, or Refresh once they are there. It downloads the GitHub archive of tag `v<VERSION>` and replaces `~/.claude/skills/firehouse` with its `skills/firehouse`. The button is hidden when that folder is a link, as in a clone install. The header is the only copy that takes `sessions.*` commands. It forwards the rest to the list through the shared key `sessions.forward`. Code is split into `main.js`, `bar.js` for the tab bar, `pr.js` for the panel and `config.js` for the settings defaults. Icons are in `assets/`.
- `chats`. With no props it draws the list. With `watch` it links new chat spaces, names them, closes exited chats, moves old archived chats to the Trash and handles `chats.new`. While Archived is open, its header has Remove all, which asks, then moves every archived chat's conversation to the Trash; `chats.removing` holds one chat id or that list.
- `custom-commands`. With no props it publishes the palette entries into a generated mod, `mods/custom-commands-local`. With `editor` it is the editor dialog.
- `firehouse-settings`. The Firehouse settings dialog. It holds its own copy of the defaults and writes the shared key `firehouse.settings`. Each duration setting has chips and a field that takes `1m`, `12h`, `3d` or `5d1m`, saved in the setting's own unit, days or minutes, as a fraction when needed. Its last group, GitHub API, runs `gh api rate_limit` when it opens and every 10 seconds, and shows the GraphQL, REST and search limits with bars and reset times.
- `shortcuts`. The shortcuts dialog. It reads `keys()`.

- `reviews`. With `watch` it runs a GraphQL search for `is:pr is:open user-review-requested:@me` every 5 minutes, or as Firehouse settings says, and saves `{ items, at, error }` in the shared key `reviews.list`. A result counts as waiting only while GitHub has a review request open for you: GitHub's search can lag, so one you already reviewed, with no open request for you, goes to Recently reviewed. Pull requests that leave the list move to `reviews.settled` for a day, or as the Reviews settings say, with the reason: approved, merged, closed or no longer requested. While Recently reviewed is open, its header has Clear, which drops those entries, but not watched ones. With no props it draws the list, grouped by repo, without drafts. Drafts go in a folded Drafts group, then folded Snoozed and Recently reviewed groups follow. The Reviews count leaves drafts out. With `menu` it is the right-click menu, on waiting, watched and recently reviewed rows: Check out, Snooze…, Watch until merged or Stop watching, Merge when ready for a watched PR, and Open on GitHub. A watched PR is in `reviews.watched` and shows in a Watching group, open by default, with what blocks its merge, such as "Needs another approval". The watch copy reads watched PRs with `resource(url:)` once a minute, or at once after a menu click or Refresh, and makes every `gh` call, because a menu closes before an await ends. Merge when ready adds the PR to the merge queue with `enqueuePullRequest` once it is approved and clean, or turns on GitHub auto-merge in a repo without a queue. A merged or closed watched PR moves to Recently reviewed. The view header has Watch, which becomes a Merge when ready toggle once the PR is watched. Snooze… opens the sessions snooze menu with `store: "reviews.snoozed"` and the head commit, so new commits wake it. With `view` it is the main panel view in the `reviews-view` block of the `views` stack: Overview, Files changed and Checks tabs, each with an icon and a count pill. The header has Check out, which runs `sessions.checkout-pr` to start a session in a worktree of the PR branch, starred for focus, with no first message, and Review changes, which opens Finish your review: a comment, Comment, Approve or Request changes, and Submit review. Line and reply boxes have Comment, which posts now, and Start a review, which adds to a pending review through `addPullRequestReview`, `addPullRequestReviewThread` and `addPullRequestReviewThreadReply`. Submit review sends it with `submitPullRequestReview`. Pending comments show a Pending label, and an approval moves the pull request to Recently reviewed. With nothing waiting, the list says All caught up with the last check time, and the main view shows a summary: reviews today, drafts that ask you, watched pull requests and Check now. A selected pull request that still waits always shows; a reviewed or watched one shows for 30 minutes after you click it, kept in `reviews.selectedAt`. After an approval, the view moves to the next pull request that waits for you, in the list's order, and a toast names it. You can write from the view, as yourself: a comment box above the Activity heading posts a pull request comment, a click on a diff line opens a box that posts an inline comment on that line, side and head commit, and Reply on a thread posts with `addPullRequestReviewThreadReply`. Each box has Write and Preview, and Preview renders the Markdown with linked `#123` references. A box starts at 3 lines, 4 for the review summary, and grows a line for each new or wrapped line, up to 18, then scrolls. Your own comments, review summaries and replies have an Edit pill, which opens the same box with your text and saves with `updateIssueComment`, `updatePullRequestReviewComment` or `updatePullRequestReview`. Every comment, and every review with text, shows its reactions as pills, which toggle yours, and a ☺ button opens a picker with the 8 GitHub reactions. Each thread has Resolve or Unresolve in its header. In Activity, comments and reviews with text have Quote reply, which quotes the text into the comment box, and Copy link, as icon pills with tooltips after the reactions. Thread comments in Files changed have the same pills, and their Quote reply opens the thread's Reply box with the quote. The view reloads the pull request after each post. Overview starts with three cards. Checks counts the head commit's checks as passed, running and failing, skips skipped ones, and opens the Checks tab. Checks lists the head commit's checks as Failing, Running, Passed and Skipped, with the workflow, name and duration, and opens each one on GitHub. Comments counts resolved and unresolved review threads and opens Files changed. Approvals counts approvals and change requests from people against the branch rules' required approvals, and a click opens a panel under the bar with the requested reviewers, then each person's review, then bot reviews. Then it shows the description in a card, then an Activity timeline from the pull request's `timelineItems`, newest first: approvals, change requests and comments, with their text and inline comment counts. `#123` and `owner/repo#123` references in the description and comments become links, except in code. Files reads CODEOWNERS and your teams through `gh`, and filters the files with Yours, All and Unresolved comments, each with a count. Yours is the default when the repo has CODEOWNERS and some changed files are yours. Otherwise All is, with a hint that says why. A Unified and Split switch at the right of the filters sets the diff layout, saved as `reviewsDiffLayout` in `firehouse.settings`, Split by default, and also set in the Reviews group of Firehouse settings. Split pairs removed and added lines side by side with their line numbers. Long lines wrap in both layouts. A row between hunks, and above the first and below the last, shows how many lines are hidden. Its ↑ and ↓ buttons show 20 more lines above or below, and ↕ shows them all. The first click reads the file at the head commit with `gh api` and the raw media type. Added and removed files have no hidden lines. The Comments card opens Files changed with Unresolved comments when there are any. Each file has a Viewed checkbox that uses GitHub's `markFileAsViewed` and `unmarkFileAsViewed`, so it matches github.com. Next to each file name, a copy button copies the path, and an expand button shows every hidden line of the file, or only the changes again. Viewed files start folded and dimmed, and a count like "12 of 150 viewed", for the files the filter shows, sits next to the layout switch. Every file not marked Viewed starts with its diff open, under each filter. Comments from bot accounts are hidden. 

Shipped mods it uses: `workspace-chrome`, `workspace-status`, `pane`, `menu`, `files` and `changes` for their icons.

`herdr` functions: `spaces`, `panes`, `layout`, `keys`, `machines`, `window`, `settings`, `shared`, `setShared`, `props`, `nextCommand`, `run`, `exec`, `hc`, `openOverlay`, `closeOverlay`, `notify`, `playSound`, `pickFolder`, `readTextFile`, `writeTextFile`, `appHome`, `home` and `checking`.

App commands: `space.new`, `space.select`, `space.close`, `space.rename`, `tab.new`, `tab.select`, `tab.close`, `tab.move`, `tab.rename`, `pane.focus`, `pane.close`, `terminal.open`, `layout.select`, `layout.show`, `layout.hide` and `window.minimize`, `window.maximize` and `window.close`.

Programs: `gh`, `git`, `wt`, `claude`, `nvim`, `lazygit`, `bin/rails`, `sh`, `open`, `dscl`, `mkdir`, `test`, `rm` and `rmdir`.

Shared keys: `firehouse.settings` holds the settings, `commands.list` the custom commands, and `chats.space` the chat to space links. Files go under `~/.config/herdr-app/data/`: `new-session/`, `spinoff/`, `autofix/` and `chats/`.

## Watch out

- The mods reach GitHub through `gh`, run programs with `exec` and `hc`, and read `~/.claude/projects` for chat titles and conversations.
- Auto-fix, the update-branch button and spin-offs call Claude Code skills from the `firehouse` plugin: `pr-autofix`, `pr-fix`, `update-branch` and `spin-off`. In this repo they are in `skills/firehouse`. Without them those features do nothing.
- `shared(key)` returns `null` for a missing key. Test with `== null`, not `=== undefined`.
- A mod copy starts the first time its block shows. A stack child that never showed, like the chats list, runs no timers. Background work needs a 0px block. Only one copy should handle a mod command, so the chats list does not call `nextCommand()`.
- Herdr runs `argv` agents in the login shell, which stays open after the agent exits. After Claude exits, the terminal still reports `app: "claude-code"`. Check `program.key === "claude"` or an agent status instead.
- `hc send` delivers text as a message from another terminal, so Claude does not run `/exit` from it. To test an exit, press `ctrl+d` twice with `hc keys`.
- Herdr does not reload a mod folder that is a link when a file behind the link changes. Copy mod folders into `~/.config/herdr-app/mods` instead of linking them.
- The auto-fix reply check matches `[AI-generated]`, the label that the `pr-fix` skill writes. Change both together.
- It assumes macOS: `dscl` for the login shell, `~/.Trash`, and the window button spot.
- The Rails console key assumes a `bin/rails` in the worktree.

## Done when

- `herdr-app check` passes for `mods/sessions`, `mods/chats`, `mods/custom-commands` and `mods/shortcuts`, and `herdr-app status` shows no errors.
- `layout.switch {name: "Firehouse"}` shows the sidebar, the tab bar and the status bar with the sizes above.
- `⇧⌘N` with a prompt creates a worktree on a new branch with the settings prefix, and the space shows Claude working with a pulsing dot.
- A session with an open pull request shows its number, review state and CI dot, and `⌥⌘P` opens the panel with its checks.
- `herdr-app do chats.new` works while the chats list is hidden, and pressing `ctrl+d` twice in that chat closes its space within 2 seconds and moves the chat to Archived.
- `⇧⌘R` shows the pull requests waiting for your review, and a click shows one in the main panel with only your files under Files.
- `⇧⌘H` lists every key from `keys.json`, and `⇧⌘,` opens Firehouse settings.
- A custom command added in the editor shows in the command palette and opens a terminal on the right.
