import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { exec, run, notify, theme, shared, setShared, props, openOverlay, closeOverlay, settings } from "herdr";

const DAY_MS = 24 * 60 * 60000;
const GAP = "\u0001gap:";

// Pull requests that ask for your review, and, in a second search, those assigned to you that you did not open.
const REVIEWS_QUERY = `query {
  viewer { login }
  search(query: "is:pr is:open archived:false user-review-requested:@me sort:updated-desc", type: ISSUE, first: 50) { nodes { ...listed } }
  assigned: search(query: "is:pr is:open archived:false assignee:@me -author:@me sort:updated-desc", type: ISSUE, first: 30) { nodes { ...listed } }
}
fragment listed on PullRequest {
  number title url isDraft createdAt updatedAt body additions deletions changedFiles headRefName baseRefName headRefOid reviewDecision
  author { __typename login ... on User { name } }
  assignees(first: 5) { nodes { login } }
  repository { nameWithOwner }
  latestReviews(first: 20) { nodes { state author { __typename login } onBehalfOf(first: 5) { nodes { slug name } } } } latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
  reviewRequests(first: 20) { nodes { asCodeOwner requestedReviewer { ... on User { login } ... on Bot { login } ... on Team { slug name } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`;

const COMMENTS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { __typename ... on CheckRun { name status conclusion detailsUrl startedAt completedAt checkSuite { workflowRun { workflow { name } } } } ... on StatusContext { context state targetUrl } } } } } } }
    reviews(states: PENDING, first: 1) { nodes { id comments { totalCount } } }
    suggestedReviewers { reviewer { login } }
    latestReviews(first: 20) { nodes { state author { __typename login } onBehalfOf(first: 5) { nodes { slug name } } } } latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
    reviewRequests(first: 20) { nodes { asCodeOwner requestedReviewer { ... on User { login } ... on Bot { login } ... on Team { slug name } } } }
    reviewThreads(first: 100) { nodes { id isResolved isOutdated path line diffSide comments(first: 50) { nodes { id url state author { __typename login } body createdAt reactionGroups { content viewerHasReacted reactors { totalCount } } } } } }
    timelineItems(last: 60, itemTypes: [PULL_REQUEST_REVIEW, ISSUE_COMMENT]) {
      nodes {
        __typename
        ... on PullRequestReview { id url state body createdAt author { __typename login } comments { totalCount } reactionGroups { content viewerHasReacted reactors { totalCount } } }
        ... on IssueComment { id url body createdAt author { __typename login } reactionGroups { content viewerHasReacted reactors { totalCount } } }
      }
    }
  } }
}`;

const SNOOZED = "reviews.snoozed";
// Watched PRs stay in a Watching section until they merge or close. Each entry is
// { pr, at, state, merge, job, remove }. merge is null, "pending", "queue", "auto" or "disable".
// The menus only set flags. The watch copy makes every gh call, because a menu closes before an await ends.
const WATCHED = "reviews.watched";

const WATCH_FIELDS = `id title state isDraft mergeable mergeStateStatus reviewDecision isMergeQueueEnabled isInMergeQueue autoMergeRequest { enabledAt } baseRefName
  repository { nameWithOwner defaultBranchRef { name } } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const EMOJI = {
  THUMBS_UP: "👍",
  THUMBS_DOWN: "👎",
  LAUGH: "😄",
  HOORAY: "🎉",
  CONFUSED: "😕",
  HEART: "❤️",
  ROCKET: "🚀",
  EYES: "👀",
};

export default class Reviews extends View {
  init(_props, cx) {
    if (props()?.watch) return this.initWatch(cx);
    if (props()?.menu) return;
    if (props()?.view) {
      this.details = {};
      this.rules = {};
      this.me = {};
      this.toggled = new Set();
      this.newComment = TextareaState.new({ placeholder: "Leave a comment", rows: 3 });
      this.fileSearch = InputState.new({ placeholder: "Filter files…" });
      this.reviewerInput = InputState.new({ placeholder: "Add a reviewer: login, or org/team" });
      this.reviewerInput.on("submit", (_e, cx) => {
        const name = this.reviewerInput.value().trim();
        const shown = this.reviewerShown ?? [];
        const first =
          this.reviewerMatches?.text === name ? shown[Math.min(this.reviewerPick ?? 0, shown.length - 1)]?.value : null;
        if (name && this.pr) this.addReviewer(this.pr, first ?? name, cx);
      });
      this.reviewerInput.on("change", (_e, cx) => this.searchReviewers(cx));
      this.fileSearch.on("change", (_e, cx) => cx.notify());
      this.newComment.on("change", (_e, cx) => cx.notify());
      this.reviewBody = TextareaState.new({ placeholder: "Leave a comment", rows: 4 });
      this.reviewBody.on("change", (_e, cx) => cx.notify());
      this.fileFilter = null;
      this.tab = ["files", "checks"].includes(localStorage.getItem("tab"))
        ? localStorage.getItem("tab")
        : "description";
      this.shown = null;
      cx.timer.every(2000, (cx) => cx.notify());

      return;
    }
    // The watch copy fetches. Redraw when a refresh starts or ends, so the spinner shows and stops.
    cx.timer.every(500, (cx) => {
      const seen = JSON.stringify(shared(WATCHED) ?? null);
      if (isRefreshing() === this.refreshing && seen === this.seenWatched) return;
      this.refreshing = isRefreshing();
      this.seenWatched = seen;
      cx.notify();
    });
    cx.timer.every(30000, (cx) => cx.notify());
  }

  initWatch(cx) {
    cx.timer.every(2000, (cx) => this.runReviews(cx));
    this.watchedAt = 0;
    cx.timer.every(2000, (cx) => {
      const asked = Math.max(shared("reviews.watchKick") ?? 0, shared("reviews.refresh") ?? 0);
      if (Date.now() - this.watchedAt > 60000 || asked > this.watchedAt) this.runWatched(cx);
    });
  }

  // Follows the watched PRs once a minute: refreshes their state, runs Merge when ready,
  // and moves a merged or closed PR to Recently reviewed.
  runWatched(cx) {
    const urls = Object.keys(watched());
    if (this.watching || !urls.length) return;
    this.watching = true;
    this.watchedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const states = await fetchWatched(urls);
        if (!states) return;
        const gh = (args) => exec("gh", args).catch(() => ({ code: 1, stderr: "gh failed" }));
        const fail = (title, r) =>
          notify({ title, body: (r.stderr || r.stdout || "").trim().slice(0, 300), level: "error" });
        for (const url of urls) {
          const entry = watched()[url];
          const s = states[url];
          if (!entry || !s) continue;
          const name = `${base(s.repo)}#${entry.pr.number}`;
          // Unpin: it leaves Pinned. A merged or closed one goes to Recently reviewed; one you approved is there already.
          if (entry.remove) {
            if (entry.merge === "auto" && s.autoMerge && s.state === "OPEN")
              await gh(["pr", "merge", url, "--disable-auto"]);
            if (s.state !== "OPEN")
              setShared("reviews.settled", {
                ...settledReviews(),
                [url]: { pr: entry.pr, reason: s.state === "MERGED" ? "merged" : "closed", at: Date.now() },
              });
            setShared(WATCHED, Object.fromEntries(Object.entries(watched()).filter(([key]) => key !== url)));
            continue;
          }
          // A pin made by Merge when ready on a pull request assigned to you goes away once it merges or closes.
          if (s.state !== "OPEN" && entry.auto) {
            setShared("reviews.settled", {
              ...settledReviews(),
              [url]: { pr: entry.pr, reason: s.state === "MERGED" ? "merged" : "closed", at: Date.now() },
            });
            setShared(WATCHED, Object.fromEntries(Object.entries(watched()).filter(([key]) => key !== url)));
            continue;
          }
          // A pin stays until you unpin it, merged or not. Its row says Merged or Closed.
          if (s.state !== "OPEN") {
            if (entry.state?.state !== s.state)
              setShared(WATCHED, {
                ...watched(),
                [url]: { ...entry, state: s, job: null, pr: { ...entry.pr, title: s.title, state: s.state } },
              });
            continue;
          }
          const change = {
            state: s,
            pr: { ...entry.pr, title: s.title, isDraft: s.isDraft, ci: s.checks, reviewDecision: s.reviewDecision },
          };
          const ready = async () => {
            if (!s.isDraft) return true;
            const r = await gh([
              "api",
              "graphql",
              "-f",
              "query=mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
              "-f",
              `id=${s.id}`,
            ]);
            if (r.code !== 0) {
              fail(`Could not mark ${name} ready for review`, r);

              return false;
            }
            s.isDraft = false;
            change.pr.isDraft = false;

            return true;
          };
          if (entry.merge === "disable") {
            if (s.autoMerge) {
              const r = await gh(["pr", "merge", url, "--disable-auto"]);
              if (r.code !== 0) fail(`Could not turn off auto-merge: ${name}`, r);
            }
            change.merge = null;
          } else if (entry.merge === "pending") {
            if (!(await ready())) change.merge = null;
            else if (s.stacked) {
              notify({
                title: `Merge when ready is off: ${name}`,
                body: "This PR is stacked on another branch. Merge the PR below it first.",
                level: "error",
              });
              change.merge = null;
            } else if (s.isMergeQueueEnabled) {
              change.merge = "queue";
              change.job = s.isInMergeQueue ? "queued" : "waiting";
            } else {
              // No merge queue: Firehouse merges it itself, in your merge hours, instead of GitHub auto-merge at any hour.
              const m = await gh([
                "repo",
                "view",
                s.repo,
                "--json",
                "viewerDefaultMergeMethod",
                "--jq",
                ".viewerDefaultMergeMethod",
              ]);
              change.merge = "direct";
              change.method = (m.stdout ?? "").trim();
            }
          } else if (entry.merge === "auto" && !s.autoMerge) {
            change.merge = null;
          }
          if (
            (change.merge ?? entry.merge) === "direct" &&
            inMergeHours() &&
            !s.isDraft &&
            s.mergeable === "MERGEABLE" &&
            s.reviewDecision === "APPROVED" &&
            ["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(s.mergeStateStatus)
          ) {
            const method = change.method ?? entry.method;
            const r = await gh([
              "pr",
              "merge",
              url,
              method === "SQUASH" ? "--squash" : method === "REBASE" ? "--rebase" : "--merge",
            ]);
            if (r.code !== 0) fail(`Could not merge ${name}`, r);
          }
          if ((change.merge ?? entry.merge) === "queue") {
            const job = change.job ?? entry.job;
            if (s.isInMergeQueue) change.job = "queued";
            else if (job === "queued") {
              change.job = "dropped";
              notify({
                title: `Left the merge queue: ${name}`,
                body: "Look at the PR. Turn Merge when ready off and on to queue it again.",
                level: "error",
              });
            } else if (
              job === "waiting" &&
              inMergeHours() &&
              !s.isDraft &&
              s.mergeable === "MERGEABLE" &&
              s.reviewDecision === "APPROVED" &&
              ["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(s.mergeStateStatus)
            ) {
              const r = await gh([
                "api",
                "graphql",
                "-f",
                "query=mutation($id: ID!) { enqueuePullRequest(input: { pullRequestId: $id }) { mergeQueueEntry { position } } }",
                "-f",
                `id=${s.id}`,
              ]);
              if (r.code === 0) change.job = "queued";
            }
          }
          updateWatched(url, change);
        }
      } finally {
        this.watching = false;
        cx.notify();
      }
    });
  }

  runReviews(cx) {
    const data = shared("reviews.list");
    const asked = shared("reviews.refresh") ?? 0;
    if (this.reviewsLoading || (Date.now() - (data?.at ?? 0) < refreshMs() && asked <= (data?.at ?? 0))) return;
    this.reviewsLoading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", ["api", "graphql", "-f", `query=${REVIEWS_QUERY}`]).catch(() => null);
        if (r?.code !== 0) {
          setShared("reviews.list", {
            ...(data ?? { items: [] }),
            at: Date.now(),
            error: "Could not load review requests. Is gh logged in?",
          });

          return;
        }
        const parsed = JSON.parse(r.stdout).data ?? {};
        const me = parsed.viewer?.login ?? null;
        const assignedUrls = new Set((parsed.assigned?.nodes ?? []).filter((n) => n?.url).map((n) => n.url));
        const nodes = [...(parsed.search?.nodes ?? []), ...(parsed.assigned?.nodes ?? [])].filter(
          (n, i, all) => n?.url && all.findIndex((x) => x?.url === n.url) === i,
        );
        const found = nodes.map((n) => ({
          assigned: assignedUrls.has(n.url),
          number: n.number,
          title: n.title,
          url: n.url,
          isDraft: n.isDraft,
          createdAt: n.createdAt,
          updatedAt: n.updatedAt,
          body: n.body,
          additions: n.additions,
          deletions: n.deletions,
          changedFiles: n.changedFiles,
          headRefName: n.headRefName,
          baseRefName: n.baseRefName,
          headRefOid: n.headRefOid,
          reviewDecision: n.reviewDecision,
          author: n.author?.login ?? "ghost",
          authorName: n.author?.name || null,
          authorBot: isBot(n.author),
          assignees: (n.assignees?.nodes ?? []).map((a) => a.login),
          repo: n.repository.nameWithOwner,
          reviews: reviewsOf(n),
          requested: requestsOf(n),
          ci: n.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
        }));
        // GitHub's search can lag: a pull request you just reviewed may still show as asking you. With no open
        // request for you and a review of yours, it counts as reviewed.
        const reviewedAlready = (pr) =>
          Boolean(me) && !pr.requested.some((q) => q.name === me) && pr.reviews.some((v) => v.author === me);
        // One assigned to you stays listed after your review, until it merges, closes or you are unassigned.
        const list = found.filter((pr) => pr.assigned || !reviewedAlready(pr));
        const open = new Set(list.map((pr) => pr.url));
        const fetchedAt = Date.now();
        const settled = { ...settledReviews() };
        for (const [url, entry] of Object.entries(settled)) {
          if (
            (entry.reason !== "commented" && fetchedAt - entry.at > settledMs()) ||
            (open.has(url) && entry.at < (data?.at ?? 0))
          )
            delete settled[url];
        }
        const gone = (data?.items ?? []).filter((pr) => !open.has(pr.url) && !settled[pr.url]);
        if (gone.length) {
          const query = `query { ${gone.map((pr, i) => `r${i}: resource(url: ${JSON.stringify(pr.url)}) { ... on PullRequest { state viewerLatestReview { state } } }`).join(" ")} }`;
          const g = await exec("gh", ["api", "graphql", "-f", `query=${query}`]).catch(() => null);
          const found = g?.code === 0 ? (JSON.parse(g.stdout).data ?? {}) : {};
          gone.forEach((pr, i) => {
            const node = found[`r${i}`] ?? {};
            const mine = node.viewerLatestReview?.state;
            const reason =
              node.state === "MERGED"
                ? "merged"
                : node.state === "CLOSED"
                  ? "closed"
                  : mine === "APPROVED"
                    ? "approved"
                    : mine === "CHANGES_REQUESTED"
                      ? "changes requested"
                      : mine === "COMMENTED"
                        ? "commented"
                        : pr.assigned
                          ? "unassigned"
                          : "no longer requested";
            settled[pr.url] = { pr, reason, at: fetchedAt };
          });
        }
        for (const pr of found.filter((pr) => !pr.assigned && reviewedAlready(pr))) {
          if (settled[pr.url]) continue;
          const mine = pr.reviews.find((v) => v.author === me)?.state;
          settled[pr.url] = {
            pr,
            reason: mine === "APPROVED" ? "approved" : mine === "CHANGES_REQUESTED" ? "changes requested" : "commented",
            at: fetchedAt,
          };
        }
        // In progress ones: once you approve or request changes, or the pull request merges or closes, they
        // move on to Recently reviewed.
        const progress = Object.entries(settled).filter(([url, e]) => e.reason === "commented" && !open.has(url));
        if (progress.length) {
          const fields =
            "state assignees(first: 5) { nodes { login } } viewerLatestReview { state submittedAt } comments(last: 10) { nodes { author { login } createdAt } } reviewThreads(last: 50) { nodes { comments(last: 1) { nodes { author { login } createdAt } } } }";
          const query = `query { viewer { login } ${progress.map(([url], i) => `p${i}: resource(url: ${JSON.stringify(url)}) { ... on PullRequest { ${fields} } }`).join(" ")} }`;
          const g = await exec("gh", ["api", "graphql", "-f", `query=${query}`]).catch(() => null);
          const nodes = g?.code === 0 ? (JSON.parse(g.stdout).data ?? {}) : {};
          const self = nodes.viewer?.login ?? me;
          progress.forEach(([url, e], i) => {
            const node = nodes[`p${i}`];
            if (!node) return;
            // Its assignees stay current, so the list can say who it is for.
            const assignees = (node.assignees?.nodes ?? []).map((a) => a.login);
            if (JSON.stringify(assignees) !== JSON.stringify(e.pr.assignees ?? [])) {
              e = { ...e, pr: { ...e.pr, assignees } };
              settled[url] = e;
            }
            // For one you put back with Review again, only a review after that moment counts.
            const reviewedAt = Date.parse(node.viewerLatestReview?.submittedAt ?? "") || 0;
            const mine = !e.again || reviewedAt > e.at ? node.viewerLatestReview?.state : null;
            const reason =
              node.state === "MERGED"
                ? "merged"
                : node.state === "CLOSED"
                  ? "closed"
                  : mine === "APPROVED"
                    ? "approved"
                    : mine === "CHANGES_REQUESTED"
                      ? "changes requested"
                      : null;
            if (reason) {
              settled[url] = { ...e, reason, again: false, replied: false, at: fetchedAt };

              return;
            }
            // Something new from someone else after your last review: a pull request comment, or the last word in a thread.
            const since = Date.parse(node.viewerLatestReview?.submittedAt ?? "") || e.at;
            const others = [
              ...(node.comments?.nodes ?? []),
              ...(node.reviewThreads?.nodes ?? []).map((th) => th.comments?.nodes?.[0]).filter(Boolean),
            ];
            const replied = others.some(
              (c) => c.author?.login && c.author.login !== self && Date.parse(c.createdAt) > since,
            );
            if (replied !== Boolean(e.replied)) settled[url] = { ...e, replied };
          });
        }
        setShared("reviews.settled", settled);
        const snoozed = shared(SNOOZED) ?? {};
        const kept = Object.fromEntries(
          Object.entries(snoozed).filter(([url, v]) => open.has(url) && v.until > fetchedAt),
        );
        if (Object.keys(kept).length !== Object.keys(snoozed).length) setShared(SNOOZED, kept);
        setShared("reviews.list", { items: list, at: fetchedAt, error: null, me });
      } finally {
        this.reviewsLoading = false;
        cx.notify();
      }
    });
  }

  snooze(pr) {
    openOverlay({
      mod: "sessions",
      kind: "popup",
      width: 280,
      height: 300,
      props: { menu: { id: pr.url, snoozeOnly: true, store: SNOOZED, extra: { head: pr.headRefOid } } },
    });
  }

  checkout(pr) {
    setShared("sessions.checkout", { url: pr.url, at: Date.now() });
    run("sessions.checkout-pr");
  }

  renderMenu() {
    const t = theme();
    const { pr } = props().menu;
    const close = () => closeOverlay(props().overlay);
    const item = (key, label, icon, action) =>
      h_flex()
        .id(`menu-${key}`)
        .h(28)
        .px(10)
        .gap(8)
        .items_center()
        .rounded(6)
        .text_size(12.5)
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => {
          close();
          action(cx);
        })
        .child(svg(icon).size(13).flex_none().text_color(t.muted))
        .child(div().flex_1().truncate().child(label));

    return v_flex()
      .id("reviews-menu")
      .w_full()
      .p(5)
      .bg(t.popover)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          close();
          cx.stop_propagation();
        }
      })
      .child(item("checkout", "Check out", ICON("branch"), () => this.checkout(pr)))
      .child(div().my(4).h(1).bg(t.border))
      .child(
        item("snooze", isSnoozed(pr) ? `Snoozed until ${when(snoozedUntil(pr))}…` : "Snooze…", ICON("clock"), () =>
          this.snooze(pr),
        ),
      )
      .child(div().my(4).h(1).bg(t.border))
      .child(
        item("watch", watchEntry(pr.url) ? "Unpin" : "Pin", "mods/workspace-chrome/pin.svg", () =>
          setWatched(pr, !watchEntry(pr.url)),
        ),
      )
      .when(Boolean(mergeAction(pr)), (el) =>
        el.child(item("merge", mergeAction(pr)?.label ?? "", SICON("pr-merged"), () => mergeAction(pr)?.run())),
      )
      .when(!mergeAction(pr) && Boolean(watchEntry(pr.url)), (el) =>
        el.child(
          item(
            "merge",
            merging(watchEntry(pr.url)) ? "Stop merge when ready" : "Merge when ready",
            SICON("pr-merged"),
            () => setMerge(pr.url, !merging(watchEntry(pr.url))),
          ),
        ),
      )
      .when(Boolean(settledReviews()[pr.url]) && settledReviews()[pr.url].reason !== "commented", (el) =>
        el.child(
          item("again", "Review again", ICON("refresh"), () => {
            const all = { ...settledReviews() };
            all[pr.url] = { ...all[pr.url], reason: "commented", again: true, at: Date.now() };
            setShared("reviews.settled", all);
          }),
        ),
      )
      .when(settledReviews()[pr.url]?.reason === "commented", (el) =>
        el.child(
          item("reviewed", "Mark as reviewed", SICON("check"), () => {
            const all = { ...settledReviews() };
            all[pr.url] = { ...all[pr.url], reason: "reviewed", again: false, replied: false, at: Date.now() };
            setShared("reviews.settled", all);
            // As after an approval: the main view moves on to the next pull request that waits, or to All caught up.
            if (shared("reviews.selected") === pr.url) {
              const next = firstWaiting();
              if (next) selectReview(next.url);
              else setShared("reviews.selected", null);
            }
          }),
        ),
      )
      .child(div().my(4).h(1).bg(t.border))
      .child(item("github", "Open on GitHub", ICON("external-link"), () => exec("open", [pr.url])))
      .child(
        item("github-copy", "Copy GitHub URL", ICON("link"), (cx) => {
          cx.write_to_clipboard(pr.url);
          notify({ title: "Copied the GitHub URL", body: pr.url, level: "success", timeout: 2000 });
        }),
      );
  }

  repoGroups(waiting, row, t) {
    const collapsed = new Set(JSON.parse(localStorage.getItem("reviews.collapsed") ?? "[]"));
    const groups = new Map();
    for (const pr of waiting) {
      const repo = base(pr.repo);
      groups.set(repo, [...(groups.get(repo) ?? []), pr]);
    }

    return [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .flatMap(([repo, prs]) => {
        const closed = collapsed.has(repo);
        const head = h_flex()
          .id(`repo-${repo}`)
          .mt(10)
          .px(6)
          .py(4)
          .gap(6)
          .items_center()
          .rounded(6)
          .text_size(13)
          .font_semibold()
          .text_color(t.foreground)
          .cursor_pointer()
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => {
            if (closed) collapsed.delete(repo);
            else collapsed.add(repo);
            localStorage.setItem("reviews.collapsed", JSON.stringify([...collapsed]));
            cx.notify();
          })
          .child(
            svg(ICON(closed ? "chevron-right" : "chevron-down"))
              .size(12)
              .flex_none()
              .text_color(t.dim),
          )
          .child(div().flex_1().min_w(0).truncate().child(repo))
          .child(div().flex_none().text_size(11.5).font_normal().text_color(t.dim).child(String(prs.length)));

        return closed ? [head] : [head, ...prs.map((pr) => row(pr, true))];
      });
  }

  // action: { label, tip, onClick } shows a small button in the header while the group is open.
  folded(id, icon, title, rows, t, openByDefault = false, action = null) {
    if (!rows.length) return [];
    const stored = localStorage.getItem(`reviews.${id}.open`);
    const open = stored === null ? openByDefault : stored === "1";
    const head = h_flex()
      .id(`reviews-${id}`)
      .mt(12)
      .px(6)
      .py(4)
      .gap(6)
      .items_center()
      .rounded(6)
      .text_size(12)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        localStorage.setItem(`reviews.${id}.open`, open ? "0" : "1");
        cx.notify();
      })
      .child(
        svg(ICON(open ? "chevron-down" : "chevron-right"))
          .size(12)
          .flex_none(),
      )
      .child(svg(icon).size(12).flex_none())
      .child(div().flex_1().font_medium().child(`${title} · ${rows.length}`))
      .when(Boolean(action) && open, (el) =>
        el.child(
          div()
            .id(`reviews-${id}-action`)
            .flex_none()
            .px(6)
            .py(2)
            .rounded(4)
            .text_size(11.5)
            .text_color(t.dim)
            .hover((st) => st.bg(t.raised).text_color(t.foreground))
            .tooltip(action.tip)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              action.onClick();
              cx.notify();
            })
            .child(action.label),
        ),
      );

    return open ? [head, ...rows] : [head];
  }

  renderList() {
    const t = theme();
    const data = shared("reviews.list");
    const refreshing = isRefreshing();
    const settled = settledReviews();
    const live = items().filter((pr) => !settled[pr.url]);
    const open = live.filter((pr) => !isSnoozed(pr));
    // Drafts sit in their own folded group, so the main list and its count show only pull requests ready for review.
    const progress = inProgress().filter((p) => !open.some((pr) => pr.url === p.url));
    // Assigned to you has its own group at the top, drafts too: an assignment asks you directly.
    const assigned = open.filter((pr) => pr.assigned);
    const waiting = [...open.filter((pr) => !pr.isDraft && !pr.assigned), ...progress.filter((p) => p.replied)];
    const awaiting = progress.filter((p) => !p.replied);
    const drafts = open.filter((pr) => pr.isDraft && !pr.assigned);
    const sleeping = live.filter(isSnoozed).sort((a, b) => snoozedUntil(a) - snoozedUntil(b));
    const done = Object.values(settled)
      .filter((e) => e.reason !== "commented" && !watchEntry(e.pr.url) && Date.now() - e.at < settledMs())
      .sort((a, b) => b.at - a.at);
    const following = Object.values(watched())
      .filter((e) => !e.remove && !live.some((pr) => pr.url === e.pr.url))
      .sort((a, b) => a.at - b.at);
    const menu = (pr) =>
      openOverlay({
        mod: "reviews",
        kind: "popup",
        width: 240,
        height: watchEntry(pr.url) || mergeAction(pr) ? 229 : 201,
        props: { menu: { pr } },
      });
    const selected = shared("reviews.selected");
    // Assigned to you: once pinned for Merge when ready, or approved by you, the row shows where it stands.
    const statusColor = (status) =>
      ["Conflicts", "CI failing", "Changes requested", "Left the merge queue"].includes(status)
        ? t.blocked
        : ["Ready to merge", "In the merge queue", "Merged", "Approved by you"].includes(status)
          ? t.done
          : t.dim;
    const assignedStatus = (pr) => {
      if (!pr.assigned) return null;
      const entry = watchEntry(pr.url);
      if (entry?.state) return watchStatus(entry);
      if (entry) return "Checking…";

      return approvedByMe(pr) ? "Approved by you" : null;
    };
    const row = (pr, grouped = false) => {
      const key = `review-${pr.url}`;
      const on = pr.url === selected;
      const status = assignedStatus(pr);

      return h_flex()
        .id(key)
        .px(8)
        .py(6)
        .gap(8)
        .items_center()
        .rounded(8)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((st) => st.bg(t.hover)))
        .on_click(() => selectReview(pr.url))
        .on_mouse_down("right", () => menu(pr))
        .child(
          svg(ICON(pr.isDraft ? "pr-draft" : "pr-open"))
            .size(13)
            .flex_none()
            .text_color(pr.isDraft ? t.dim : t.done),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_size(13).text_color(t.foreground).child(pr.title))
            .child(
              status
                ? div()
                    .truncate()
                    .text_size(11)
                    .text_color(statusColor(status))
                    .child(`${base(pr.repo)}#${pr.number} · ${status}`)
                : div()
                    .truncate()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(
                      isSnoozed(pr)
                        ? `${base(pr.repo)}#${pr.number} · until ${when(snoozedUntil(pr))}`
                        : `${grouped ? "" : base(pr.repo)}#${pr.number} · @${pr.author}${openedFor(pr) ? ` for @${openedFor(pr)}` : ""} · ${pr.isDraft ? "draft · " : ""}${pr.inProgress ? (pr.again ? "review again" : pr.replied ? "new reply" : "commented") : ago(pr.updatedAt)}`,
                    ),
            ),
        )
        .when(merging(watchEntry(pr.url)) && Boolean(pr.assigned), (el) =>
          el.child(
            div()
              .id(`${key}-merge`)
              .flex_none()
              .text_color(t.done)
              .tooltip("Merge when ready is on")
              .child(svg(SICON("pr-merged")).size(12)),
          ),
        );
    };
    const settledRow = (e) =>
      h_flex()
        .id(`review-settled-${e.pr.url}`)
        .px(8)
        .py(5)
        .gap(8)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .when(e.pr.url === selected, (el) => el.bg(t.selected))
        .when(e.pr.url !== selected, (el) => el.hover((st) => st.bg(t.hover)))
        .on_click(() => selectReview(e.pr.url))
        .on_mouse_down("right", () => menu(e.pr))
        .child(svg(SICON("archive")).size(12).flex_none().text_color(t.dim))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_size(12.5).text_color(t.muted).child(e.pr.title))
            .child(
              div()
                .truncate()
                .text_size(11)
                .text_color(e.reason === "approved" ? t.done : t.dim)
                .child(`${base(e.pr.repo)}#${e.pr.number} · ${e.reason} ${when(e.at)}`),
            ),
        );
    const watchRow = (e) => {
      const status = watchStatus(e);
      const color = ["Conflicts", "CI failing", "Changes requested", "Left the merge queue"].includes(status)
        ? t.blocked
        : ["Ready to merge", "In the merge queue", "Merged"].includes(status)
          ? t.done
          : t.dim;
      const mergeTip =
        e.merge === "queue"
          ? "Merge when ready: Herdr adds it to the merge queue once it is approved and green"
          : e.merge === "auto"
            ? "Auto-merge is on: GitHub merges this PR when it is ready"
            : "Turning on merge when ready…";

      return h_flex()
        .id(`review-watched-${e.pr.url}`)
        .px(8)
        .py(6)
        .gap(8)
        .items_center()
        .rounded(8)
        .cursor_pointer()
        .when(e.pr.url === selected, (el) => el.bg(t.selected))
        .when(e.pr.url !== selected, (el) => el.hover((st) => st.bg(t.hover)))
        .on_click(() => selectReview(e.pr.url))
        .on_mouse_down("right", () => menu(e.pr))
        .child(
          svg(e.job === "queued" ? SICON("git-merge-queue") : ICON("pr-open"))
            .size(13)
            .flex_none()
            .text_color(e.job === "queued" ? t.working : t.done),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_size(13).text_color(t.foreground).child(e.pr.title))
            .child(
              div()
                .truncate()
                .text_size(11)
                .text_color(color)
                .child(`${base(e.pr.repo)}#${e.pr.number} · ${status}`),
            ),
        )
        .when(merging(e), (el) =>
          el.child(
            div()
              .id(`review-watched-merge-${e.pr.url}`)
              .flex_none()
              .text_color(t.done)
              .tooltip(mergeTip)
              .child(svg(SICON("pr-merged")).size(12)),
          ),
        );
    };

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_color(t.foreground)
      .child(
        h_flex()
          .flex_none()
          .px(14)
          .pt(4)
          .pb(2)
          .gap(8)
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(12.5)
              .font_medium()
              .child(data ? `Reviews · ${waiting.length + assigned.filter(waitsForYou).length}` : "Reviews"),
          )
          .child(
            div()
              .id("reviews-refresh")
              .p(4)
              .rounded(6)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover).text_color(t.foreground))
              .tooltip(refreshing ? "Refreshing…" : "Refresh")
              .on_click((_e, cx) => {
                if (!refreshing) {
                  setShared("reviews.refresh", Date.now());
                  cx.notify();
                }
              })
              .child(refreshing ? svg(SICON("spinner")).size(12).spin(900) : svg(ICON("refresh")).size(12)),
          ),
      )
      .when(Boolean(data?.error), (el) =>
        el.child(
          div()
            .flex_none()
            .px(14)
            .pb(4)
            .text_size(11)
            .text_color(t.blocked)
            .child(data?.error ?? ""),
        ),
      )
      .child(
        v_flex()
          .id("reviews-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(14)
          .gap(2)
          .overflow_y_scrollbar()
          .when(!data, (el) => el.child(div().px(8).py(8).text_size(12.5).text_color(t.dim).child("Asking GitHub…")))
          .when(Boolean(data) && waiting.length + assigned.filter(waitsForYou).length === 0, (el) =>
            el.child(
              v_flex()
                .px(8)
                .py(8)
                .gap(2)
                .child(
                  h_flex()
                    .gap(6)
                    .items_center()
                    .text_size(12.5)
                    .text_color(t.muted)
                    .child(svg(SICON("check")).size(12).text_color(t.done))
                    .child("All caught up"),
                )
                .child(
                  div()
                    .pl(18)
                    .text_size(11.5)
                    .text_color(t.dim)
                    .child(
                      `Checked ${ago(new Date(data.at).toISOString())} ago · every ${Math.round(refreshMs() / 60000)} min`,
                    ),
                ),
            ),
          )
          .children(
            this.folded(
              "assigned",
              ICON("user"),
              "Assigned to you",
              assigned.map((pr) => row(pr)),
              t,
              true,
            ),
          )
          .children(this.repoGroups(waiting, row, t))
          .children(
            this.folded("watching", "mods/workspace-chrome/pin.svg", "Pinned", following.map(watchRow), t, true),
          )
          .children(
            this.folded(
              "awaiting",
              SICON("clock"),
              "Awaiting reply",
              awaiting.map((pr) => row(pr)),
              t,
            ),
          )
          .children(
            this.folded(
              "drafts",
              ICON("pr-draft"),
              "Drafts",
              drafts.map((pr) => row(pr)),
              t,
            ),
          )
          .children(
            this.folded(
              "snoozed",
              ICON("clock"),
              "Snoozed",
              sleeping.map((pr) => row(pr)),
              t,
            ),
          )
          .children(
            this.folded("settled", SICON("check"), "Recently reviewed", done.map(settledRow), t, false, {
              label: "Clear",
              tip: "Clear the pull requests you reviewed from this list. Pinned ones stay.",
              onClick: () => {
                const shown = new Set(done.map((e) => e.pr.url));
                setShared(
                  "reviews.settled",
                  Object.fromEntries(Object.entries(settledReviews()).filter(([url]) => !shown.has(url))),
                );
                if (shown.has(shared("reviews.selected"))) setShared("reviews.selected", null);
              },
            }),
          ),
      );
  }

  async identity(org) {
    const cached = this.me[org];
    if (cached && Date.now() - cached.at < DAY_MS) return cached;
    const who = await exec("gh", ["api", "user", "--jq", ".login"]).catch(() => null);
    const login = who?.code === 0 ? who.stdout.trim() : "";
    if (login) this.login = login;
    const query = `query { organization(login: ${JSON.stringify(org)}) { teams(first: 100, userLogins: [${JSON.stringify(login)}]) { nodes { slug } } } }`;
    const r = login ? await exec("gh", ["api", "graphql", "-f", `query=${query}`]).catch(() => null) : null;
    const teams =
      r?.code === 0
        ? (JSON.parse(r.stdout).data?.organization?.teams?.nodes ?? []).map((n) => `@${org}/${n.slug}`.toLowerCase())
        : [];
    this.me[org] = { mine: new Set([`@${login}`.toLowerCase(), ...teams]), at: Date.now() };

    return this.me[org];
  }

  async ownerRules(repo, ref) {
    const key = `${repo}@${ref}`;
    const cached = this.rules[key];
    if (cached && Date.now() - cached.at < DAY_MS) return cached.rules;
    let rules = [];
    for (const path of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
      const r = await exec("gh", [
        "api",
        `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
        "-H",
        "Accept: application/vnd.github.raw",
      ]).catch(() => null);
      if (r?.code === 0) {
        rules = parseOwners(r.stdout);
        break;
      }
    }
    this.rules[key] = { rules, at: Date.now() };

    return rules;
  }

  load(pr, cx) {
    const key = `${pr.url}@${pr.headRefOid}`;
    const current = this.details[key];
    if (current && !current.stale) return current;
    // A reload, or a new commit, keeps what is on screen until the new data is in, so the view does not
    // flash Loading. The last commit's data stands in for a new one.
    const older = !current
      ? Object.entries(this.details).find(([k, d]) => k.startsWith(`${pr.url}@`) && !d.loading && !d.error)?.[0]
      : null;
    const previous = current?.stale ? current : older ? this.details[older] : null;
    if (older) delete this.details[older];
    this.details[key] = previous ? { ...previous, stale: false } : { loading: true };
    cx.spawn(async (cx) => {
      try {
        const [owner, name] = pr.repo.split("/");
        const [me, rules, files, talk, viewed] = await Promise.all([
          this.identity(owner),
          this.ownerRules(pr.repo, pr.baseRefName),
          exec("gh", [
            "api",
            "--paginate",
            `repos/${pr.repo}/pulls/${pr.number}/files?per_page=100`,
            "--jq",
            ".[] | {filename, status, additions, deletions, patch}",
          ]),
          exec("gh", [
            "api",
            "graphql",
            "-f",
            `query=${COMMENTS_QUERY}`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
            "-F",
            `number=${pr.number}`,
          ]).catch(() => null),
          this.viewedStates(pr),
        ]);
        const data = talk?.code === 0 ? JSON.parse(talk.stdout).data?.repository?.pullRequest : null;
        const person = (c) => ({
          id: c.id,
          url: c.url,
          pending: c.state === "PENDING",
          author: c.author?.login ?? "ghost",
          bot: isBot(c.author),
          body: c.body ?? "",
          at: c.createdAt,
          reactions: groups(c),
        });
        const threads = (data?.reviewThreads?.nodes ?? []).map((th) => ({
          id: th.id,
          resolved: th.isResolved,
          outdated: th.isOutdated,
          path: th.path,
          line: th.line,
          side: th.diffSide,
          comments: th.comments.nodes.map(person),
        }));
        const activity = buildActivity(data?.timelineItems?.nodes ?? []);
        const checks = { passed: 0, pending: 0, failing: 0, list: [] };
        for (const c of data?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []) {
          const state = c.__typename === "CheckRun" ? (c.status !== "COMPLETED" ? "PENDING" : c.conclusion) : c.state;
          const kind = ["SUCCESS", "NEUTRAL"].includes(state)
            ? "passed"
            : ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS"].includes(state)
              ? "pending"
              : state === "SKIPPED"
                ? "skipped"
                : "failing";
          if (kind !== "skipped") checks[kind] += 1;
          const seconds =
            c.startedAt && c.completedAt
              ? Math.round((Date.parse(c.completedAt) - Date.parse(c.startedAt)) / 1000)
              : null;
          checks.list.push({
            kind,
            state,
            name: c.name ?? c.context ?? "check",
            workflow: c.checkSuite?.workflowRun?.workflow?.name ?? null,
            url: c.detailsUrl ?? c.targetUrl ?? null,
            seconds,
          });
        }
        if (files.code !== 0) throw new Error(files.stderr.trim() || "Could not load the files");
        const list = files.stdout
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .map((file) => {
            const owners = ownersOf(rules, file.filename);

            return {
              ...file,
              owners,
              mine: owners.some((o) => me.mine.has(o)),
              viewed: viewed.states[file.filename] === "VIEWED",
              threads: threads.filter((th) => th.path === file.filename),
            };
          });
        this.details[key] = {
          files: list,
          hasRules: rules.length > 0,
          activity,
          checks,
          threads,
          prId: viewed.id,
          pending: data?.reviews?.nodes?.[0]
            ? { id: data.reviews.nodes[0].id, count: data.reviews.nodes[0].comments?.totalCount ?? 0 }
            : null,
          loadedComments: Boolean(data),
          reviews: data ? reviewsOf(data) : null,
          requested: data ? requestsOf(data) : null,
          suggested: (data?.suggestedReviewers ?? []).map((x) => x.reviewer?.login).filter(Boolean),
        };
      } catch (error) {
        this.details[key] = previous ? { ...previous, stale: false } : { error: String(error.message ?? error) };
      }
      cx.notify();
    });

    return this.details[key];
  }

  comment(t, c, th = null) {
    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(6)
          .text_size(11.5)
          .text_color(t.dim)
          .child(div().font_semibold().text_color(t.muted).child(c.author))
          .when(Boolean(c.bot), (el) => el.child(div().child("bot")))
          .when(Boolean(c.pending), (el) =>
            el.child(div().px(6).rounded(8).bg(t.raised).text_color(t.working).child("Pending")),
          )
          .when(Boolean(c.state) && c.state !== "COMMENTED", (el) =>
            el.child(
              div()
                .text_color(c.state === "APPROVED" ? t.done : c.state === "CHANGES_REQUESTED" ? t.blocked : t.dim)
                .child((c.state ?? "").toLowerCase().replace(/_/g, " ")),
            ),
          )
          .child(div().child(`${ago(c.at)} ago`)),
      )
      .child(
        this.editing?.id === c.id
          ? this.editBox(t)
          : div()
              .text_size(12.5)
              .child(
                plainBody(c.body)
                  ? this.richText(`comment-${c.id}`, (c.body ?? "").slice(0, 8000), this.repo, t, plainBody)
                  : TextView.markdown(`comment-${c.id}`, "_(empty)_"),
              ),
      )
      .child(
        this.reactionsRow(
          t,
          c.id,
          c.reactions,
          th
            ? this.commentActions(t, c, (cx, quoted) => {
                if (!(this.draft?.kind === "reply" && this.draft.thread === th.id))
                  this.startDraft({ kind: "reply", thread: th.id }, cx);
                const current = this.draft.state.value().trim();
                this.draft.state.set_value(`${current ? `${current}\n\n` : ""}${quoted}\n\n`);
                this.previews?.delete("draft");
                this.draft.state.focus?.();
              })
            : null,
        ),
      );
  }

  thread(t, th) {
    this.openThreads ??= new Set();
    this.closedThreads ??= new Set();
    const open = th.resolved ? this.openThreads.has(th.id) : !this.closedThreads.has(th.id);
    const first = th.comments[0];
    const head = h_flex()
      .id(`thread-${th.id}`)
      .gap(6)
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .cursor_pointer()
      .on_click((_e, cx) => {
        const set = th.resolved ? this.openThreads : this.closedThreads;
        if (set.has(th.id)) set.delete(th.id);
        else set.add(th.id);
        cx.notify();
      })
      .child(
        div()
          .flex_none()
          .child(open ? "▾" : "▸"),
      )
      .child(
        div()
          .flex_none()
          .child(
            th.resolved
              ? "✓ Resolved"
              : th.outdated
                ? "Outdated"
                : `${th.comments.length} comment${th.comments.length === 1 ? "" : "s"}`,
          ),
      )
      .when(!open, (el) =>
        el.child(
          div()
            .min_w(0)
            .truncate()
            .child(`· ${first?.author ?? ""}: ${(first?.body ?? "").split("\n")[0].slice(0, 120)}`),
        ),
      )
      .child(div().flex_1())
      .child(
        div()
          .id(`resolve-${th.id}`)
          .flex_none()
          .px(8)
          .py(2)
          .rounded(6)
          .text_size(11.5)
          .text_color(t.muted)
          .border_1()
          .border_color(t.border)
          .cursor_pointer()
          .hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.resolveThread(th, cx);
          })
          .child(this.busyThread === th.id ? "…" : th.resolved ? "Unresolve" : "Resolve"),
      );

    return v_flex()
      .mx(14)
      .my(6)
      .px(12)
      .py(8)
      .gap(8)
      .rounded(8)
      .border_l_2()
      .border_color(th.resolved ? t.border : t.accent)
      .bg(t.raised)
      .when(th.resolved, (el) => el.opacity(0.7))
      .child(head)
      .when(open, (el) => el.children(th.comments.map((c) => this.comment(t, c, th))))
      .when(open && !(this.draft?.kind === "reply" && this.draft.thread === th.id), (el) =>
        el.child(
          h_flex().child(
            div()
              .id(`reply-${th.id}`)
              .px(10)
              .py(4)
              .rounded(6)
              .text_size(12)
              .text_color(t.muted)
              .border_1()
              .border_color(t.border)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                this.startDraft({ kind: "reply", thread: th.id }, cx);
              })
              .child("Reply"),
          ),
        ),
      )
      .when(this.draft?.kind === "reply" && this.draft.thread === th.id, (el) => el.child(this.draftBox(t)));
  }

  // Expanding the hidden lines around hunks, like GitHub's expand buttons. A gap is the hidden range before
  // hunk i, with i = hunks.length for the range after the last hunk. this.expand[key][i] = { down, up }
  // counts the lines shown after the previous hunk and before the next one. Lines come from the file at the
  // head commit. Hidden lines are unchanged, so the head text is right for both sides.
  expandKey(file) {
    return `${this.pr?.url}@${this.pr?.headRefOid}|${file.filename}`;
  }

  revealed(file) {
    return Object.values(this.expand?.[this.expandKey(file)] ?? {}).reduce((sum, g) => sum + g.down + g.up, 0);
  }

  patchLines(file) {
    const raw = file.patch.split("\n");
    const state = this.expand?.[this.expandKey(file)];
    const canExpand = file.status !== "added" && file.status !== "removed";
    if (!canExpand) return raw;
    const hunks = [];
    for (const line of raw) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (m) {
        hunks.push({ header: line, oldStart: Number(m[1]), newStart: Number(m[2]), lines: [] });
        continue;
      }
      if (hunks.length) hunks[hunks.length - 1].lines.push(line);
    }
    for (const h of hunks) {
      let o = h.oldStart;
      let n = h.newStart;
      for (const line of h.lines) {
        if (line.startsWith("\\")) continue;
        if (!line.startsWith("+")) o += 1;
        if (!line.startsWith("-")) n += 1;
      }
      h.oldEnd = o;
      h.newEnd = n;
    }
    if (!hunks.length) return raw;
    const text = this.fileText?.[this.expandKey(file)];
    const total = text?.lines?.length ?? null;
    const out = [];
    let needHeader = true;
    const context = (n, delta) => {
      if (needHeader) {
        out.push(`@@ -${n - delta} +${n} @@`);
        needHeader = false;
      }
      out.push(` ${text.lines[n - 1] ?? ""}`);
    };
    for (let i = 0; i <= hunks.length; i++) {
      const prev = hunks[i - 1];
      const next = hunks[i];
      const from = prev ? prev.newEnd : 1;
      const to = next ? next.newStart - 1 : total;
      const delta = prev ? prev.newEnd - prev.oldEnd : next.newStart - next.oldStart;
      const size = to == null ? null : Math.max(0, to - from + 1);
      if (size !== 0) {
        const g = state?.[i] ?? { down: 0, up: 0 };
        const down = prev ? Math.min(g.down, size ?? g.down) : 0;
        const up = next ? Math.min(g.up, (size ?? 0) - down) : 0;
        if (text?.lines && size != null && down + up >= size) {
          for (let n = from; n <= to; n++) context(n, delta);
        } else {
          if (text?.lines) for (let n = from; n < from + down; n++) context(n, delta);
          out.push(`${GAP}${i}|${size == null ? "" : size - down - up}|${prev ? 1 : 0}|${next ? 1 : 0}`);
          needHeader = true;
          if (text?.lines) for (let n = to - up + 1; n <= to; n++) context(n, delta);
        }
      }
      if (next) {
        if (needHeader) out.push(next.header);
        needHeader = false;
        out.push(...next.lines);
      }
    }

    return out;
  }

  expandGap(file, gap, how, cx) {
    const key = this.expandKey(file);
    this.expand ??= {};
    this.fileText ??= {};
    const apply = () => {
      const all = { ...this.expand[key] };
      // gap "*": every hidden range of the file, for Expand all in the file header.
      const gaps =
        gap === "*"
          ? this.patchLines(file)
              .filter((l) => l.startsWith(GAP))
              .map((l) => l.slice(GAP.length).split("|")[0])
          : [gap];
      for (const id of gaps) {
        const g = { down: 0, up: 0, ...all[id] };
        if (how === "all") {
          g.down = 1e9;
          g.up = 1e9;
        } else g[how] += 20;
        all[id] = g;
      }
      this.expand[key] = all;
      cx.notify();
    };
    if (this.fileText[key]?.lines) return apply();
    if (this.fileText[key]?.loading) return;
    this.fileText[key] = { loading: true };
    cx.notify();
    const pr = this.pr;
    const path = file.filename.split("/").map(encodeURIComponent).join("/");
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        "-H",
        "Accept: application/vnd.github.raw",
        `repos/${pr.repo}/contents/${path}?ref=${pr.headRefOid}`,
      ]).catch(() => null);
      if (r?.code !== 0) {
        this.fileText[key] = { error: "Could not load the file" };
        cx.notify();

        return;
      }
      this.fileText[key] = { lines: r.stdout.replace(/\n$/, "").split("\n") };
      apply();
    });
  }

  expander(t, file, line) {
    const [gap, left, hasPrev, hasNext] = line.slice(GAP.length).split("|");
    const hidden = left === "" ? null : Number(left);
    const state = this.fileText?.[this.expandKey(file)];
    const mono = settings().font_family;
    const button = (id, icon, tip, how) =>
      div()
        .id(`expand-${file.filename}-${gap}-${id}`)
        .px(8)
        .py(2)
        .rounded(4)
        .cursor_pointer()
        .text_color(t.muted)
        .hover((st) => st.bg(t.hover).text_color(t.foreground))
        .tooltip(tip)
        .on_click((_e, cx) => this.expandGap(file, Number(gap), how, cx))
        .child(icon);
    const small = hidden != null && hidden <= 20;

    return h_flex()
      .id(`gap-${file.filename}-${gap}`)
      .w_full()
      .my(2)
      .px(6)
      .gap(4)
      .items_center()
      .bg(t.raised)
      .font_family(mono)
      .text_size(11.5)
      .when(small || (hidden == null && hasPrev === "1"), (el) =>
        el.child(
          button(
            "all",
            "↕",
            hidden == null ? "Show the rest of the file" : `Show ${hidden} more ${hidden === 1 ? "line" : "lines"}`,
            "all",
          ),
        ),
      )
      .when(!small && hidden != null && hasPrev === "1", (el) =>
        el.child(button("down", "↓", "Show 20 more lines below", "down")),
      )
      .when(!small && hidden != null && hasNext === "1", (el) =>
        el.child(button("up", "↑", "Show 20 more lines above", "up")),
      )
      .child(
        div()
          .flex_1()
          .text_color(t.dim)
          .child(
            state?.loading
              ? "Loading…"
              : state?.error
                ? state.error
                : hidden != null
                  ? `${hidden} hidden ${hidden === 1 ? "line" : "lines"}`
                  : "",
          ),
      );
  }

  splitDiff(t, file) {
    const threads = file.threads ?? [];
    const placed = new Set();
    const lines = this.patchLines(file);
    const shown = lines.slice(0, 600 + this.revealed(file));
    const mono = settings().font_family;
    const rows = [];
    const after = (spots) => {
      for (const spot of spots) {
        if (!spot) continue;
        if (
          this.draft?.kind === "line" &&
          this.draft.path === spot.path &&
          this.draft.side === spot.side &&
          this.draft.line === spot.line
        )
          rows.push(this.draftBox(t));
        for (const th of threads) {
          if (placed.has(th.id) || th.line == null || (th.side ?? "RIGHT") !== spot.side || th.line !== spot.line)
            continue;
          placed.add(th.id);
          rows.push(this.thread(t, th));
        }
      }
    };
    const half = (entry, side, kind) => {
      const spot = entry ? { path: file.filename, side, line: entry.n, text: entry.text ?? "" } : null;

      return (
        h_flex()
          .id(`half-${file.filename}-${rows.length}-${side}`)
          .w("50%")
          .min_w(0)
          .overflow_hidden()
          .font_family(mono)
          .text_size(11.5)
          .when(side === "RIGHT", (el) => el.border_l_1().border_color(t.border))
          .when(Boolean(spot), (el) =>
            el
              .cursor_pointer()
              .hover((st) => st.bg(t.hover))
              .on_click((_e, cx) => {
                this.startDraft({ kind: "line", ...spot }, cx);
              }),
          )
          .child(
            div()
              .w(46)
              .flex_none()
              .pr(10)
              .text_right()
              .text_color(t.dim)
              .child(entry ? String(entry.n) : ""),
          )
          // Long lines wrap, as on GitHub, so their end stays readable.
          .child(
            div()
              .flex_1()
              .min_w(0)
              .whitespace_normal()
              .text_color(kind === "del" ? t.blocked : kind === "add" ? t.done : t.muted)
              .child(entry ? entry.text || " " : " "),
          )
      );
    };
    const row = (left, right, leftKind, rightKind) => {
      rows.push(
        h_flex()
          .id(`split-${file.filename}-${rows.length}`)
          .w_full()
          .child(half(left, "LEFT", leftKind))
          .child(half(right, "RIGHT", rightKind)),
      );
      after([
        left ? { path: file.filename, side: "LEFT", line: left.n } : null,
        right ? { path: file.filename, side: "RIGHT", line: right.n } : null,
      ]);
    };
    let oldLine = 0;
    let newLine = 0;
    let dels = [];
    let adds = [];
    const flush = () => {
      for (let i = 0; i < Math.max(dels.length, adds.length); i++)
        row(dels[i] ?? null, adds[i] ?? null, dels[i] ? "del" : null, adds[i] ? "add" : null);
      dels = [];
      adds = [];
    };
    for (const line of shown) {
      if (line.startsWith(GAP)) {
        flush();
        rows.push(this.expander(t, file, line));
        continue;
      }
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (hunk) {
        flush();
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        rows.push(
          div().px(14).mt(4).font_family(mono).text_size(11.5).whitespace_nowrap().text_color(t.dim).child(line),
        );
      } else if (line.startsWith("\\")) continue;
      else if (line.startsWith("-")) dels.push({ n: oldLine++, text: line.slice(1) });
      else if (line.startsWith("+")) adds.push({ n: newLine++, text: line.slice(1) });
      else {
        flush();
        row({ n: oldLine++, text: line.slice(1) }, { n: newLine++, text: line.slice(1) }, null, null);
      }
    }
    flush();
    const loose = threads.filter((th) => !placed.has(th.id));

    return v_flex()
      .id(`diff-${file.filename}`)
      .border_t_1()
      .border_color(t.border)
      .py(4)
      .when(loose.length > 0, (el) =>
        el.child(
          v_flex()
            .pb(4)
            .children(loose.map((th) => this.thread(t, th))),
        ),
      )
      .child(v_flex().children(rows))
      .when(lines.length > shown.length, (el) =>
        el.child(
          div()
            .px(14)
            .py(4)
            .text_size(12)
            .text_color(t.dim)
            .child(`${lines.length - shown.length} more lines on GitHub`),
        ),
      );
  }

  diff(t, file) {
    const threads = file.threads ?? [];
    const placed = new Set();
    if (!file.patch)
      return v_flex()
        .child(
          div()
            .px(14)
            .py(8)
            .text_size(12)
            .text_color(t.dim)
            .child(
              file.status === "renamed"
                ? "Renamed, no changes."
                : "No diff to show (binary or too large). Open it on GitHub.",
            ),
        )
        .children(threads.map((th) => this.thread(t, th)));
    if ((conf().reviewsDiffLayout ?? "split") === "split") return this.splitDiff(t, file);
    const lines = this.patchLines(file);
    const shown = lines.slice(0, 600 + this.revealed(file));
    const mono = settings().font_family;
    let oldLine = 0;
    let newLine = 0;
    const rows = [];
    for (const line of shown) {
      if (line.startsWith(GAP)) {
        rows.push(this.expander(t, file, line));
        continue;
      }
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      let at = null;
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
      } else if (line.startsWith("-")) {
        at = ["LEFT", oldLine];
        oldLine += 1;
      } else if (line.startsWith("+")) {
        at = ["RIGHT", newLine];
        newLine += 1;
      } else {
        at = ["RIGHT", newLine];
        oldLine += 1;
        newLine += 1;
      }
      const spot = at ? { path: file.filename, side: at[0], line: at[1], text: line.slice(1) } : null;
      rows.push(
        div()
          .id(`line-${file.filename}-${rows.length}`)
          .px(14)
          .font_family(mono)
          .text_size(11.5)
          .whitespace_normal()
          .when(Boolean(spot), (el) =>
            el
              .cursor_pointer()
              .hover((st) => st.bg(t.hover))
              .on_click((_e, cx) => {
                this.startDraft({ kind: "line", ...spot }, cx);
              }),
          )
          .when(line.startsWith("+"), (el) => el.text_color(t.done))
          .when(line.startsWith("-"), (el) => el.text_color(t.blocked))
          .when(line.startsWith("@@"), (el) => el.text_color(t.dim).mt(4))
          .when(!/^[+\-@]/.test(line), (el) => el.text_color(t.muted))
          .child(line || " "),
      );
      if (
        spot &&
        this.draft?.kind === "line" &&
        this.draft.path === spot.path &&
        this.draft.side === spot.side &&
        this.draft.line === spot.line
      )
        rows.push(this.draftBox(t));
      if (at)
        for (const th of threads) {
          if (placed.has(th.id) || th.line == null || (th.side ?? "RIGHT") !== at[0] || th.line !== at[1]) continue;
          placed.add(th.id);
          rows.push(this.thread(t, th));
        }
    }
    const loose = threads.filter((th) => !placed.has(th.id));

    return v_flex()
      .id(`diff-${file.filename}`)
      .border_t_1()
      .border_color(t.border)
      .py(4)
      .when(loose.length > 0, (el) =>
        el.child(
          v_flex()
            .pb(4)
            .children(loose.map((th) => this.thread(t, th))),
        ),
      )
      .child(v_flex().children(rows))
      .when(lines.length > shown.length, (el) =>
        el.child(
          div()
            .px(14)
            .py(4)
            .text_size(12)
            .text_color(t.dim)
            .child(`${lines.length - shown.length} more lines on GitHub`),
        ),
      );
  }

  ruleFor(pr, cx) {
    this.rulesets ??= {};
    const key = `${pr.repo}@${pr.baseRefName}`;
    const cached = this.rulesets[key];
    if (cached && (cached.loading || Date.now() - cached.at < DAY_MS)) return cached;
    this.rulesets[key] = { loading: true, at: Date.now() };
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        `repos/${pr.repo}/rules/branches/${encodeURIComponent(pr.baseRefName)}`,
      ]).catch(() => null);
      const rules =
        r?.code === 0
          ? JSON.parse(r.stdout)
              .filter((x) => x.type === "pull_request")
              .map((x) => x.parameters ?? {})
          : [];
      this.rulesets[key] = {
        approvals: Math.max(0, ...rules.map((x) => x.required_approving_review_count ?? 0)),
        at: Date.now(),
      };
      cx.notify();
    });

    return this.rulesets[key];
  }

  statusBar(t, pr, details, cx) {
    const segments = (parts) => {
      const total = parts.reduce((sum, [n]) => sum + n, 0);
      if (!total) return div().w_full().h(6).rounded(3).border_1().border_color(t.border);

      return h_flex()
        .w_full()
        .h(6)
        .gap(2)
        .rounded(3)
        .overflow_hidden()
        .children(
          parts
            .filter(([n]) => n > 0)
            .map(([n, color]) =>
              div()
                .h_full()
                .bg(color)
                .w(`${(n / total) * 100}%`),
            ),
        );
    };
    const card = (id, title, note, noteColor, bar, onClick, tip = null) =>
      v_flex()
        .id(`status-${id}`)
        .flex_1()
        .min_w(0)
        .gap(10)
        .px(14)
        .py(12)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover))
        .when(Boolean(tip), (el) => el.tooltip(tip ?? ""))
        .on_click((_e, cx) => {
          onClick();
          cx.notify();
        })
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(title))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(12)
                .text_color(noteColor ?? t.dim)
                .child(note),
            )
            .child(svg(ICON("chevron-right")).size(12).flex_none().text_color(t.dim)),
        )
        .child(bar);
    const ready = details && !details.loading && !details.error;
    const c = ready ? details.checks : { passed: 0, pending: 0, failing: 0 };
    const checkNote = !ready
      ? "Loading…"
      : c.failing
        ? `${c.failing} failing`
        : c.pending
          ? `${c.pending} running`
          : c.passed
            ? "All passed"
            : "None";
    const threads = ready ? (details.threads ?? []) : [];
    const open = threads.filter((th) => !th.resolved).length;
    const threadNote = !ready ? "Loading…" : !threads.length ? "None" : open ? `${open} unresolved` : "All resolved";
    const rule = this.ruleFor(pr, cx);
    // The reviewers come from the details, loaded fresh with the view. The saved copy stands in until then.
    const live = { ...pr, reviews: details?.reviews ?? pr.reviews, requested: details?.requested ?? pr.requested };
    const people = (live.reviews ?? []).filter((r) => !r.bot);
    const approved = people.filter((r) => r.state === "APPROVED").length;
    const changes = people.filter((r) => r.state === "CHANGES_REQUESTED").length;
    const need = rule.approvals ?? 0;
    const missing = Math.max(0, need - approved);
    const approvalNote = rule.loading
      ? "Loading…"
      : changes
        ? "Changes requested"
        : missing
          ? `${missing} still required`
          : approved
            ? "Approved"
            : "None required";
    const bar = h_flex()
      .child(
        card(
          "checks",
          "Checks",
          checkNote,
          c.failing ? t.ansi1 : null,
          segments([
            [c.passed, t.done],
            [c.pending, t.working],
            [c.failing, t.ansi1],
          ]),
          () => {
            this.tab = "checks";
            localStorage.setItem("tab", "checks");
          },
        ),
      )
      .child(div().w(1).h_full().flex_none().bg(t.border))
      .child(
        card(
          "comments",
          "Comments",
          threadNote,
          null,
          segments([
            [threads.length - open, t.done],
            [open, t.dim],
          ]),
          () => {
            this.tab = "files";
            localStorage.setItem("tab", "files");
            this.fileFilter = open ? "unresolved" : this.fileFilter;
            this.toggled = new Set();
          },
          threads.length ? `${threads.length - open} resolved, ${open} unresolved` : null,
        ),
      )
      .child(div().w(1).h_full().flex_none().bg(t.border))
      .child(
        card(
          "approvals",
          "Approvals",
          approvalNote,
          changes ? t.blocked : null,
          segments([
            [approved, t.done],
            [changes, t.blocked],
            [missing, t.dim],
          ]),
          () => {
            this.approvalsOpen = !this.approvalsOpen;
          },
        ),
      );
    const panel = this.reviewersPanel(t, live, cx, details);

    return v_flex()
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .overflow_hidden()
      .child(bar)
      .when(Boolean(this.approvalsOpen), (el) => el.child(div().h(1).bg(t.border)).child(panel));
  }

  // The members of a team, from GitHub, kept for a day. Null until they load, or when GitHub does not say.
  teamMembers(org, slug, cx) {
    this.teams ??= {};
    const key = `${org}/${slug}`;
    const cached = this.teams[key];
    if (cached && (cached.loading || Date.now() - cached.at < DAY_MS)) return cached.members ?? null;
    this.teams[key] = { loading: true, members: cached?.members ?? null, at: Date.now() };
    cx.spawn(async (cx) => {
      const r = await exec("gh", ["api", `orgs/${org}/teams/${slug}/members?per_page=100`, "--jq", ".[].login"]).catch(
        () => null,
      );
      this.teams[key] = { members: r?.code === 0 ? r.stdout.split("\n").filter(Boolean) : null, at: Date.now() };
      cx.notify();
    });

    return this.teams[key].members;
  }

  // The reviewers, laid out like GitHub's Reviewers list: each team with the people who reviewed for it and
  // its members who still have to review, then the people on their own. A dot waits for a review, an icon
  // shows the latest one.
  reviewersPanel(t, pr, cx, details) {
    const reviews = pr.reviews ?? [];
    // Lists saved before teams had their own field name them "team <slug>".
    const requested = (pr.requested ?? []).map((q) =>
      q.team || !q.name.startsWith("team ") ? q : { ...q, team: { slug: q.name.slice(5), name: null } },
    );
    const teams = new Map();
    for (const q of requested.filter((q) => q.team))
      teams.set(q.team.slug, { ...q.team, owner: q.owner, waiting: true });
    for (const r of reviews)
      for (const tm of r.teams ?? [])
        if (!teams.has(tm.slug)) teams.set(tm.slug, { ...tm, owner: false, waiting: false });
    const users = new Map();
    for (const r of reviews)
      users.set(r.author, {
        login: r.author,
        bot: r.bot,
        state: r.state,
        teams: (r.teams ?? []).map((tm) => tm.slug),
        waiting: false,
        owner: false,
      });
    for (const q of requested.filter((q) => !q.team)) {
      const u = users.get(q.name);
      users.set(q.name, {
        login: q.name,
        bot: u?.bot ?? false,
        state: u?.state ?? null,
        teams: u?.teams ?? [],
        waiting: true,
        owner: q.owner,
      });
    }
    // A waiting reviewer who is in a listed team goes under that team, as on GitHub.
    const org = pr.repo.split("/")[0];
    for (const u of users.values()) {
      if (!u.waiting || u.teams.some((slug) => teams.has(slug))) continue;
      const tm = [...teams.values()].find((tm) => (this.teamMembers(org, tm.slug, cx) ?? []).includes(u.login));
      if (tm) u.teams = [...u.teams, tm.slug];
    }
    const mark = {
      APPROVED: ["check", t.done, "Approved"],
      CHANGES_REQUESTED: ["x", t.blocked, "Requested changes"],
      COMMENTED: ["overview", t.dim, "Left a comment"],
      DISMISSED: ["overview", t.dim, "Review dismissed"],
    };
    const dot = (tip) =>
      div()
        .id(`dot-${tip}`)
        .size(16)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .tooltip("Waiting for a review")
        .child(div().size(8).rounded(4).bg(t.working));
    const icon = (id, name, color, tip) =>
      div()
        .id(id)
        .size(16)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .tooltip(tip)
        .child(svg(ICON(name)).size(14).text_color(color));
    const userRow = (u, nested, last) => {
      const m = u.waiting ? null : mark[u.state];
      const again = !u.waiting && !u.bot && u.login !== this.login && u.login !== pr.author;
      const key = `reviewer-${u.login}`;

      return (
        h_flex()
          .id(key)
          .h(30)
          .pr(14)
          .pl(nested ? 0 : 14)
          .gap(10)
          .items_center()
          .text_size(12.5)
          .hover((st) => st.bg(t.hover))
          .on_hover((hovered, cx) => {
            const next = hovered ? key : this.reviewerHover === key ? null : this.reviewerHover;
            if (next !== this.reviewerHover) {
              this.reviewerHover = next;
              cx.notify();
            }
          })
          .when(nested, (el) =>
            el.child(
              div()
                .w(24)
                .h_full()
                .flex_none()
                .relative()
                .child(
                  div()
                    .absolute()
                    .left(21)
                    .top(0)
                    .w(1)
                    .h(last ? "50%" : "100%")
                    .bg(t.border),
                )
                .child(div().absolute().left(21).top("50%").w(9).h(1).bg(t.border)),
            ),
          )
          .child(u.waiting ? dot(u.login) : m ? icon(`state-${u.login}`, m[0], m[1], m[2]) : div().size(16).flex_none())
          .child(div().flex_shrink(1).min_w(0).truncate().font_semibold().text_color(t.foreground).child(u.login))
          .when(u.owner && u.waiting, (el) =>
            el.child(div().flex_none().px(6).rounded(8).bg(t.raised).text_size(11).text_color(t.muted).child("owner")),
          )
          // Request again sits next to the name and shows while the pointer is on the row.
          .when(again && this.reviewerHover === key, (el) =>
            el.child(
              h_flex()
                .id(`again-${u.login}`)
                .gap(4)
                .px(6)
                .py(1)
                .rounded(5)
                .flex_none()
                .items_center()
                .cursor_pointer()
                .text_size(11.5)
                .text_color(t.dim)
                .hover((st) => st.bg(t.raised).text_color(t.foreground))
                .tooltip("Ask for a new review")
                .on_click((_e, cx) => this.requestAgain(pr, u.login, cx))
                .child(svg(ICON("refresh")).size(12))
                .child("Request again"),
            ),
          )
          .child(div().flex_1())
      );
    };
    const rows = [];
    for (const tm of teams.values()) {
      rows.push(
        h_flex()
          .id(`team-${tm.slug}`)
          .h(30)
          .px(14)
          .gap(10)
          .items_center()
          .text_size(12.5)
          .child(
            tm.waiting && tm.owner
              ? icon(`owner-${tm.slug}`, "shield", t.dim, "Code owner review required")
              : tm.waiting
                ? dot(tm.slug)
                : div().size(16).flex_none(),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .font_semibold()
              .text_color(t.foreground)
              .child(tm.name || tm.slug),
          ),
      );
      const members = [...users.values()].filter((u) => u.teams.includes(tm.slug));
      members.forEach((u, i) => rows.push(userRow(u, true, i === members.length - 1)));
    }
    const alone = [...users.values()].filter((u) => !u.teams.some((slug) => teams.has(slug)));
    alone.sort((a, b) => Number(a.bot) - Number(b.bot));
    for (const u of alone) rows.push(userRow(u, false, false));
    // Add reviewers: GitHub's suggestions as chips, and a box for a login or org/team.
    const taken = new Set([...users.keys(), pr.author, this.login].filter(Boolean));
    const suggested = (details?.suggested ?? []).filter((login) => !taken.has(login)).slice(0, 6);
    const adding = this.addingReviewer;
    const add = v_flex()
      .mx(14)
      .mt(4)
      .mb(6)
      .pt(10)
      .gap(8)
      .border_t_1()
      .border_color(t.border)
      .when(suggested.length > 0, (el) =>
        el.child(
          h_flex()
            .gap(6)
            .items_center()
            .flex_wrap()
            .child(div().text_size(11.5).text_color(t.dim).child("Suggested"))
            .children(
              suggested.map((login) =>
                h_flex()
                  .id(`suggest-${login}`)
                  .h(22)
                  .px(8)
                  .gap(4)
                  .items_center()
                  .rounded(11)
                  .border_1()
                  .border_color(t.border)
                  .text_size(12)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .hover((st) => st.bg(t.hover).text_color(t.foreground))
                  .tooltip(`Ask ${login} for a review`)
                  .on_click((_e, cx) => this.addReviewer(pr, login, cx))
                  .child("+")
                  .child(login),
              ),
            ),
        ),
      )
      .child(
        h_flex()
          .id("reviewer-box")
          .h(28)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          // Up and Down move through the matches, Escape closes them. Enter, in the input, adds the highlighted one.
          .on_key_down((e, cx) => {
            const n = (this.reviewerShown ?? []).length;
            if (e.key === "escape" && this.reviewerMatches) {
              this.reviewerMatches = null;
              cx.stop_propagation();
              cx.notify();
            } else if ((e.key === "down" || e.key === "up") && n) {
              this.reviewerPick = ((this.reviewerPick ?? 0) + (e.key === "down" ? 1 : n - 1)) % n;
              cx.stop_propagation();
              cx.notify();
            }
          })
          .child(Input.new(this.reviewerInput).flex_1().h_full().text_size(12.5).text_color(t.foreground))
          .child(
            adding
              ? svg(SICON("spinner")).size(12).flex_none().text_color(t.dim).spin(900)
              : div().flex_none().text_size(11).text_color(t.dim).child("Enter"),
          ),
      )
      .map((el) => {
        const typed = this.reviewerInput.value().trim();
        const m = this.reviewerMatches;
        if (!typed || !m) {
          this.reviewerShown = [];

          return el;
        }
        const list = m.list.filter((x) => !taken.has(x.value));
        this.reviewerShown = list;
        const pick = Math.min(this.reviewerPick ?? 0, Math.max(0, list.length - 1));

        return el.child(
          v_flex()
            .rounded(7)
            .border_1()
            .border_color(t.border)
            .bg(t.popover)
            .py(3)
            .when(!list.length, (el) =>
              el.child(
                div()
                  .px(10)
                  .py(5)
                  .text_size(12)
                  .text_color(t.dim)
                  .child(m.text === typed ? "No one matches. Enter asks GitHub anyway." : "Searching…"),
              ),
            )
            .children(
              list.map((x, i) =>
                h_flex()
                  .id(`match-${x.value}`)
                  .h(26)
                  .px(10)
                  .gap(8)
                  .items_center()
                  .text_size(12.5)
                  .cursor_pointer()
                  .when(i === pick, (el) => el.bg(t.selected))
                  .when(i !== pick, (el) => el.hover((st) => st.bg(t.hover)))
                  .on_click((_e, cx) => this.addReviewer(pr, x.value, cx))
                  .child(div().flex_none().text_color(t.foreground).font_medium().child(x.label))
                  .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(x.note))
                  .when(Boolean(x.team), (el) =>
                    el.child(
                      div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).child("team"),
                    ),
                  ),
              ),
            ),
        );
      });

    return v_flex()
      .py(6)
      .children(rows)
      .when(!rows.length, (el) =>
        el.child(div().px(14).py(8).text_size(12.5).text_color(t.dim).child("No reviewers yet.")),
      )
      .when(pr.state !== "MERGED" && pr.state !== "CLOSED", (el) => el.child(add));
  }

  // Search as you type: the repo's assignable people and the org's teams, 250 ms after the last key.
  searchReviewers(cx) {
    const pr = this.pr;
    const text = this.reviewerInput.value().trim().replace(/^@/, "");
    const seq = (this.reviewerSeq ?? 0) + 1;
    this.reviewerSeq = seq;
    this.reviewerPick = 0;
    if (!pr || !text) {
      this.reviewerMatches = null;
      cx.notify();

      return;
    }
    cx.timer.after(250, (cx) => {
      if (this.reviewerSeq !== seq) return;
      cx.spawn(async (cx) => {
        const [owner, name] = pr.repo.split("/");
        const query =
          "query($owner: String!, $name: String!, $q: String!) { repository(owner: $owner, name: $name) { assignableUsers(query: $q, first: 8) { nodes { login name } } } organization(login: $owner) { teams(query: $q, first: 5) { nodes { slug name } } } }";
        // A personal repo has no organization, so GitHub answers with an error next to the people. Both are read.
        const r = await exec("gh", [
          "api",
          "graphql",
          "-f",
          `query=${query}`,
          "-f",
          `owner=${owner}`,
          "-f",
          `name=${name}`,
          "-f",
          `q=${text}`,
        ]).catch(() => null);
        if (this.reviewerSeq !== seq) return;
        let data = {};
        try {
          data = JSON.parse(r?.stdout || "{}").data ?? {};
        } catch {
          data = {};
        }
        const people = (data.repository?.assignableUsers?.nodes ?? []).map((u) => ({
          value: u.login,
          label: u.login,
          note: u.name || "",
        }));
        const teams = (data.organization?.teams?.nodes ?? []).map((tm) => ({
          value: `${owner}/${tm.slug}`,
          label: `${owner}/${tm.slug}`,
          note: tm.name || "",
          team: true,
        }));
        const exact = (x) =>
          x.value.toLowerCase() === text.toLowerCase() || x.value.toLowerCase().endsWith(`/${text.toLowerCase()}`);
        const list = [...people, ...teams].sort((a, b) => Number(exact(b)) - Number(exact(a)));
        this.reviewerMatches = { text: this.reviewerInput.value().trim(), list };
        cx.notify();
      });
    });
  }

  // Asks a person, or a team written as org/team, for a review.
  addReviewer(pr, name, cx) {
    if (this.addingReviewer) return;
    const clean = name.replace(/^@/, "").trim();
    const team = clean.includes("/") ? clean.split("/").pop() : null;
    this.addingReviewer = clean;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        "-X",
        "POST",
        `repos/${pr.repo}/pulls/${pr.number}/requested_reviewers`,
        "-f",
        team ? `team_reviewers[]=${team}` : `reviewers[]=${clean}`,
      ]).catch(() => null);
      this.addingReviewer = null;
      if (r?.code !== 0) {
        notify({
          title: `Could not add ${clean}`,
          body: (r?.stderr ?? "").trim().split("\n").pop() || "GitHub refused the request.",
          level: "error",
        });
        cx.notify();

        return;
      }
      notify({ title: `Asked ${clean} for a review`, level: "success", timeout: 3000 });
      this.reload(pr);
      this.reviewerInput.set_value("");
      this.reviewerMatches = null;
      const entry = team
        ? { name: `team ${team}`, owner: false, team: { slug: team, name: null } }
        : { name: clean, owner: false, team: null };
      const list = shared("reviews.list");
      if (list?.items)
        setShared("reviews.list", {
          ...list,
          items: list.items.map((p) => (p.url === pr.url ? { ...p, requested: [...(p.requested ?? []), entry] } : p)),
        });
      setShared("reviews.refresh", Date.now());
      cx.notify();
    });
  }

  // Asks a reviewer for a new review, like GitHub's re-request button.
  requestAgain(pr, login, cx) {
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        "-X",
        "POST",
        `repos/${pr.repo}/pulls/${pr.number}/requested_reviewers`,
        "-f",
        `reviewers[]=${login}`,
      ]).catch(() => null);
      if (r?.code !== 0) {
        notify({
          title: `Could not ask ${login} again`,
          body: (r?.stderr ?? "").trim().split("\n").pop() || "GitHub refused the request.",
          level: "error",
        });

        return;
      }
      notify({ title: `Asked ${login} for a review`, level: "success", timeout: 3000 });
      this.reload(pr);
      const list = shared("reviews.list");
      if (list?.items)
        setShared("reviews.list", {
          ...list,
          items: list.items.map((p) =>
            p.url === pr.url
              ? { ...p, requested: [...(p.requested ?? []), { name: login, owner: false, team: null }] }
              : p,
          ),
        });
      setShared("reviews.refresh", Date.now());
      cx.notify();
    });
  }

  // Markdown with GitHub's collapsible blocks: each <details> becomes a row that opens and closes, with its
  // <summary> as the label, as on github.com. The text view shows Markdown only, so the HTML would show flat.
  // clean turns each piece of text into Markdown. Open blocks are kept per key, for the life of the view.
  richText(key, raw, repo, t, clean) {
    this.openDetails ??= new Set();
    const parts = [];
    const re = /<details[^>]*>([\s\S]*?)<\/details>/gi;
    let last = 0;
    let m;
    while ((m = re.exec(raw))) {
      parts.push({ text: raw.slice(last, m.index) });
      const inner = m[1];
      const summary = inner.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
      parts.push({
        label: summary
          ? summary[1]
              .replace(/<[^>]+>/g, "")
              .replace(/\s+/g, " ")
              .trim()
          : "Details",
        body: summary ? inner.replace(summary[0], "") : inner,
      });
      last = m.index + m[0].length;
    }
    parts.push({ text: raw.slice(last) });
    if (parts.length === 1) return TextView.markdown(key, linkRefs(clean(raw), repo)).selectable(true);

    return v_flex()
      .gap(8)
      .children(
        parts
          .map((part, i) => {
            if (part.label == null) {
              const text = clean(part.text);

              return text ? TextView.markdown(`${key}-${i}`, linkRefs(text, repo)).selectable(true) : null;
            }
            const id = `${key}-details-${i}`;
            const open = this.openDetails.has(id);

            return v_flex()
              .gap(6)
              .child(
                h_flex()
                  .id(id)
                  .gap(6)
                  .items_center()
                  .cursor_pointer()
                  .text_color(t.foreground)
                  .hover((st) => st.text_color(t.accent))
                  .on_click((_e, cx) => {
                    if (open) this.openDetails.delete(id);
                    else this.openDetails.add(id);
                    cx.notify();
                  })
                  .child(
                    svg(ICON(open ? "chevron-down" : "chevron-right"))
                      .size(12)
                      .flex_none(),
                  )
                  .child(
                    div()
                      .font_semibold()
                      .child(part.label || "Details"),
                  ),
              )
              .when(open, (el) =>
                el.child(
                  div()
                    .pl(18)
                    .child(
                      TextView.markdown(`${id}-body`, linkRefs(clean(part.body) || "_(empty)_", repo)).selectable(true),
                    ),
                ),
              );
          })
          .filter(Boolean),
      );
  }

  checkCount(pr) {
    const d = this.details?.[`${pr.url}@${pr.headRefOid}`];

    return d?.checks?.list ? d.checks.list.length : null;
  }

  checksTab(t, details) {
    if (!details || details.loading) return div().text_size(12.5).text_color(t.dim).child("Loading checks…");
    if (details.error) return div().text_size(12.5).text_color(t.blocked).child(details.error);
    const list = details.checks?.list ?? [];
    if (!list.length) return div().text_size(12.5).text_color(t.dim).child("No checks on the latest commit.");
    const color = { failing: t.ansi1, pending: t.working, passed: t.done, skipped: t.dim };
    const duration = (s) =>
      s == null ? "" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
    const row = (c, i) =>
      h_flex()
        .id(`check-${i}`)
        .px(12)
        .py(7)
        .gap(10)
        .items_center()
        .text_size(12.5)
        .when(Boolean(c.url), (el) =>
          el
            .cursor_pointer()
            .hover((st) => st.bg(t.hover))
            .on_click(() => exec("open", [c.url])),
        )
        .child(div().size(8).flex_none().rounded(4).bg(color[c.kind]))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_color(c.kind === "skipped" ? t.dim : t.foreground)
            .child(c.workflow ? `${c.workflow} / ${c.name}` : c.name),
        )
        .when(c.kind === "pending", (el) =>
          el.child(div().flex_none().text_size(11.5).text_color(t.working).child("running")),
        )
        .child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration(c.seconds)))
        .when(Boolean(c.url), (el) => el.child(svg(ICON("external-link")).size(11).flex_none().text_color(t.dim)));
    const group = (kind, title, foldedByDefault) => {
      const rows = list.map((c, i) => [c, i]).filter(([c]) => c.kind === kind);
      if (!rows.length) return [];
      const key = `checks.${kind}.open`;
      const open = localStorage.getItem(key) == null ? !foldedByDefault : localStorage.getItem(key) === "1";

      return [
        v_flex()
          .gap(6)
          .child(
            h_flex()
              .id(`checks-${kind}`)
              .gap(6)
              .items_center()
              .cursor_pointer()
              .on_click((_e, cx) => {
                localStorage.setItem(key, open ? "0" : "1");
                cx.notify();
              })
              .child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(open ? "▾" : "▸"),
              )
              .child(
                div()
                  .text_size(11)
                  .font_semibold()
                  .text_color(t.muted)
                  .child(`${title.toUpperCase()} (${rows.length})`),
              ),
          )
          .when(open, (el) =>
            el.child(
              v_flex()
                .rounded(10)
                .border_1()
                .border_color(t.border)
                .overflow_hidden()
                .children(rows.map(([c, i]) => row(c, i))),
            ),
          ),
      ];
    };

    return v_flex()
      .gap(18)
      .children(group("failing", "Failing", false))
      .children(group("pending", "Running", false))
      .children(group("passed", "Passed", true))
      .children(group("skipped", "Skipped", true));
  }

  commentActions(t, e, quote = null) {
    const pill = (id, label, icon, action) =>
      h_flex()
        .id(`${id}-${e.id}`)
        .h(20)
        .items_center()
        .px(7)
        .rounded(10)
        .text_size(12)
        .text_color(t.dim)
        .border_1()
        .border_color(t.border)
        .cursor_pointer()
        .hover((st) => st.bg(t.hover))
        .tooltip(label)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          action(cx);
          cx.notify();
        })
        .child(svg(ICON(icon)).size(12).flex_none());

    return h_flex()
      .gap(4)
      .child(
        pill("quote", "Quote reply", "overview", (cx) => {
          const quoted = plainBody(e.body)
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n");
          if (quote) return quote(cx, quoted);
          const current = this.newComment.value().trim();
          this.newComment.set_value(`${current ? `${current}\n\n` : ""}${quoted}\n\n`);
          this.previews?.delete("comment");
          this.newComment.focus?.();
        }),
      )
      .when(Boolean(e.url), (el) =>
        el.child(pill("link", "Copy GitHub URL", "link", (cx) => cx.write_to_clipboard(e.url))),
      )
      .when(Boolean(this.login) && (e.author ?? e.actor) === this.login && Boolean(e.id), (el) =>
        el.child(pill("edit", "Edit", "edit", (cx) => this.startEdit(e, cx))),
      );
  }

  // Edit your own comment: a line comment or reply, a top-level comment, or a review summary.
  startEdit(e, cx) {
    const kind = e.type === "review" ? "review" : e.type === "comment" ? "comment" : "thread";
    const state = TextareaState.new({ placeholder: "Edit your comment", rows: 3, value: e.body ?? "" });
    state.on("change", (_e, cx) => cx.notify());
    this.editing = { id: e.id, kind, state, saving: false, error: null };
    this.previews?.delete("edit");
    cx.timer.after(40, () => state.focus?.());
  }

  editBox(t) {
    const ed = this.editing;
    const pr = this.pr;
    const save = (_e, cx) => {
      const body = ed.state.value().trim();
      if (!body || ed.saving || !pr) return;
      ed.saving = true;
      ed.error = null;
      cx.notify();
      const mutation = {
        comment:
          "mutation($id: ID!, $b: String!) { updateIssueComment(input: { id: $id, body: $b }) { issueComment { id } } }",
        thread:
          "mutation($id: ID!, $b: String!) { updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $b }) { pullRequestReviewComment { id } } }",
        review:
          "mutation($id: ID!, $b: String!) { updatePullRequestReview(input: { pullRequestReviewId: $id, body: $b }) { pullRequestReview { id } } }",
      }[ed.kind];
      cx.spawn(async (cx) => {
        const r = await exec("gh", [
          "api",
          "graphql",
          "-f",
          `query=${mutation}`,
          "-f",
          `id=${ed.id}`,
          "-f",
          `b=${body}`,
        ]).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code === 0) {
          this.editing = null;
          this.reload(pr);
        } else {
          ed.saving = false;
          ed.error = (r.stderr ?? "").trim().split("\n")[0] || "Could not save the comment.";
        }
        cx.notify();
      });
    };

    return v_flex()
      .gap(8)
      .child(this.input(t, ed.state, 3, "edit"))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(11.5)
              .text_color(t.blocked)
              .child(ed.error ?? ""),
          )
          .child(
            div()
              .id("edit-cancel")
              .px(12)
              .py(5)
              .rounded(7)
              .text_size(12.5)
              .text_color(t.muted)
              .border_1()
              .border_color(t.border)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover))
              .on_click((_e, cx) => {
                this.editing = null;
                cx.notify();
              })
              .child("Cancel"),
          )
          .child(this.sendButton(t, "edit-save", ed.saving ? "Saving…" : "Save", ed.saving, save)),
      );
  }

  reactionsRow(t, subjectId, list, extra = null) {
    const shown = (list ?? []).filter((g) => g.count > 0);
    const picking = this.picker === subjectId;
    const pill = (g) =>
      h_flex()
        .id(`react-${subjectId}-${g.content}`)
        .h(20)
        .items_center()
        .px(7)
        .rounded(10)
        .text_size(12)
        .cursor_pointer()
        .border_1()
        .border_color(g.mine ? t.accent : t.border)
        .bg(g.mine ? t.raised : t.background)
        .text_color(t.muted)
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.react(subjectId, g.content, g.mine, cx);
        })
        .child(`${EMOJI[g.content] ?? g.content} ${g.count}`);

    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .flex_wrap()
          .children(shown.map(pill))
          .child(
            h_flex()
              .id(`react-${subjectId}-open`)
              .h(20)
              .items_center()
              .px(7)
              .rounded(10)
              .text_size(12)
              .cursor_pointer()
              .text_color(t.dim)
              .border_1()
              .border_color(picking ? t.accent : t.border)
              .hover((st) => st.bg(t.hover))
              .tooltip("Add a reaction")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.picker = picking ? null : subjectId;
                cx.notify();
              })
              .child("☺"),
          )
          .when(Boolean(extra), (el) => el.child(extra)),
      )
      .when(picking, (el) =>
        el.child(
          h_flex()
            .gap(2)
            .p(4)
            .rounded(10)
            .border_1()
            .border_color(t.border)
            .bg(t.popover)
            .children(
              Object.entries(EMOJI).map(([content, emoji]) => {
                const mine = (list ?? []).some((g) => g.content === content && g.mine);

                return div()
                  .id(`pick-${subjectId}-${content}`)
                  .px(6)
                  .py(2)
                  .rounded(6)
                  .text_size(15)
                  .cursor_pointer()
                  .when(mine, (el) => el.bg(t.raised))
                  .hover((st) => st.bg(t.hover))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.picker = null;
                    this.react(subjectId, content, mine, cx);
                  })
                  .child(emoji);
              }),
            ),
        ),
      );
  }

  react(subjectId, content, mine, cx) {
    const pr = this.pr;
    if (!pr) return;
    const field = mine ? "removeReaction" : "addReaction";
    // The reaction shows at once, without a reload. If GitHub refuses it, it goes back.
    const flip = (adding) => {
      const d = this.details?.[`${pr.url}@${pr.headRefOid}`];
      const items = [...(d?.activity ?? []), ...(d?.threads ?? []).flatMap((th) => th.comments)].filter(
        (item) => item.id === subjectId,
      );
      for (const item of items) {
        const list = (item.reactions ??= []);
        let g = list.find((x) => x.content === content);
        if (!g) {
          g = { content, count: 0, mine: false };
          list.push(g);
        }
        if (g.mine === adding) continue;
        g.mine = adding;
        g.count = Math.max(0, g.count + (adding ? 1 : -1));
      }
    };
    flip(!mine);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        "graphql",
        "-f",
        `query=mutation($s: ID!, $c: ReactionContent!) { ${field}(input: { subjectId: $s, content: $c }) { reaction { content } } }`,
        "-f",
        `s=${subjectId}`,
        "-f",
        `c=${content}`,
      ]).catch(() => null);
      if (r?.code !== 0 || /"errors"/.test(r?.stdout ?? "")) {
        flip(mine);
        notify({
          title: "Could not change the reaction",
          body: (r?.stderr ?? "").trim().split("\n").pop() || "GitHub refused it.",
          level: "error",
        });
      }
      cx.notify();
    });
  }

  resolveThread(th, cx) {
    const pr = this.pr;
    if (!pr || this.busyThread) return;
    this.busyThread = th.id;
    cx.notify();
    const field = th.resolved ? "unresolveReviewThread" : "resolveReviewThread";
    cx.spawn(async (cx) => {
      await exec("gh", [
        "api",
        "graphql",
        "-f",
        `query=mutation($t: ID!) { ${field}(input: { threadId: $t }) { thread { isResolved } } }`,
        "-f",
        `t=${th.id}`,
      ]).catch(() => null);
      this.busyThread = null;
      this.reload(pr);
      cx.notify();
    });
  }

  reload(pr) {
    const key = `${pr.url}@${pr.headRefOid}`;
    const current = this.details[key];
    if (current && !current.loading && !current.error) this.details[key] = { ...current, stale: true };
    else delete this.details[key];
    setShared("reviews.refresh", Date.now());
  }

  // Markdown formatting like GitHub's comment toolbar. It works on the selection, or at the cursor, and
  // leaves the new text selected, or the cursor where you type next.
  format(state, kind, suggestion) {
    const v = state.value();
    const r = state.selected_range?.() ?? { start: v.length, end: v.length };
    const start = Math.min(r.start, r.end),
      end = Math.max(r.start, r.end);
    const picked = v.slice(start, end);
    const put = (from, to, text, selStart, selEnd) => {
      state.set_selected_range({ start: from, end: to });
      state.replace(text);
      state.set_selected_range({ start: from + selStart, end: from + selEnd });
    };
    const wrap = (before, after) =>
      put(start, end, `${before}${picked}${after}`, before.length, before.length + picked.length);
    // Line formats change every line the selection touches.
    const lineStart = v.lastIndexOf("\n", start - 1) + 1;
    const nl = v.indexOf("\n", end > start && v[end - 1] === "\n" ? end - 1 : end);
    const lineEnd = nl === -1 ? v.length : nl;
    const prefix = (mark) => {
      const text = v
        .slice(lineStart, lineEnd)
        .split("\n")
        .map((line, i) => `${typeof mark === "function" ? mark(i) : mark}${line}`)
        .join("\n");
      put(lineStart, lineEnd, text, text.length, text.length);
    };
    if (kind === "bold") wrap("**", "**");
    else if (kind === "italic") wrap("_", "_");
    else if (kind === "code") {
      if (picked.includes("\n")) wrap("```\n", "\n```");
      else wrap("`", "`");
    } else if (kind === "link") {
      const text = `[${picked}](url)`;
      put(start, end, text, picked ? text.length - 4 : 1, picked ? text.length - 1 : 1);
    } else if (kind === "quote") prefix("> ");
    else if (kind === "list") prefix("- ");
    else if (kind === "numbered") prefix((i) => `${i + 1}. `);
    else if (kind === "task") prefix("- [ ] ");
    else if (kind === "suggest") {
      const before = v.slice(0, start).replace(/\s+$/, "");
      const block = `${before ? "\n\n" : ""}\`\`\`suggestion\n${suggestion ?? ""}\n\`\`\`\n`;
      put(before.length, end, block, block.length, block.length);
    }
    state.focus?.();
  }

  toolbar(t, state, key, suggestion) {
    const tools = [
      ...(suggestion !== null ? [["suggest", "Suggest a change to this line"], null] : []),
      ["bold", "Bold"],
      ["italic", "Italic"],
      ["quote", "Quote"],
      ["code", "Code"],
      ["link", "Link"],
      null,
      ["list", "Unordered list"],
      ["numbered", "Numbered list"],
      ["task", "Task list"],
    ];

    return h_flex()
      .gap(1)
      .items_center()
      .children(
        tools.map((tool) =>
          !tool
            ? div().w(1).h(14).mx(4).bg(t.border)
            : div()
                .id(`${key}-fmt-${tool[0]}`)
                .p(4)
                .rounded(5)
                .cursor_pointer()
                .text_color(t.dim)
                .hover((st) => st.bg(t.hover).text_color(t.foreground))
                .tooltip(tool[1])
                .on_click((_e, cx) => {
                  this.format(state, tool[0], suggestion);
                  cx.notify();
                })
                .child(svg(ICON(`fmt-${tool[0]}`)).size(14)),
        ),
      );
  }

  input(t, state, rows, key, suggestion = null) {
    this.previews ??= new Set();
    const preview = this.previews.has(key);
    const toggle = (id, label, on) =>
      div()
        .id(`${key}-${id}`)
        .px(8)
        .py(3)
        .rounded(6)
        .text_size(12)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.raised).text_color(t.foreground))
        .when(!on, (el) => el.text_color(t.dim).hover((st) => st.text_color(t.foreground)))
        .on_click((_e, cx) => {
          if (id === "preview") this.previews.add(key);
          else this.previews.delete(key);
          cx.notify();
        })
        .child(label);
    const text = state.value().trim();
    // The box grows with its text, a line for each new or wrapped line of about 90 characters, up to 18 lines;
    // past that it scrolls. It starts at `rows` lines, with no spare line below the text.
    const lines = state
      .value()
      .split("\n")
      .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 90)), 0);
    const height = Math.min(18, Math.max(rows, lines)) * 20 + 16;

    return v_flex()
      .gap(6)
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .child(toggle("write", "Write", !preview))
          .child(toggle("preview", "Preview", preview))
          .child(div().flex_1())
          .when(!preview, (el) => el.child(this.toolbar(t, state, key, suggestion))),
      )
      .child(
        div()
          .w_full()
          .when(!preview, (el) => el.h(height))
          .min_h(rows * 20 + 16)
          .rounded(8)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          .p(8)
          .when(!preview, (el) => el.child(Textarea.new(state).size_full().text_size(12.5).text_color(t.foreground)))
          .when(preview, (el) =>
            el
              .text_size(12.5)
              .text_color(text ? t.foreground : t.dim)
              .child(
                text
                  ? TextView.markdown(`${key}-preview-${text.length}`, linkRefs(text, this.repo)).selectable(true)
                  : "Nothing to preview.",
              ),
          ),
      );
  }

  sendButton(t, id, label, busy, onClick) {
    return div()
      .id(id)
      .px(12)
      .py(5)
      .rounded(7)
      .text_size(12.5)
      .bg(t.solid)
      .text_color(t.solid_foreground)
      .when(!busy, (el) =>
        el
          .cursor_pointer()
          .hover((st) => st.opacity(0.88))
          .on_click(onClick),
      )
      .when(busy, (el) => el.opacity(0.6))
      .child(busy ? "Posting…" : label);
  }

  commentBox(t) {
    const pr = this.pr;
    const busy = this.posting === "comment";

    return v_flex()
      .gap(8)
      .child(this.input(t, this.newComment, 3, "comment"))
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(11.5)
              .text_color(t.blocked)
              .child(this.postError?.where === "comment" ? this.postError.text : ""),
          )
          .child(
            this.sendButton(t, "comment-send", "Comment", busy, (_e, cx) => {
              const body = this.newComment.value().trim();
              if (!body || !pr) return;
              this.posting = "comment";
              this.postError = null;
              cx.notify();
              cx.spawn(async (cx) => {
                const r = await exec("gh", [
                  "api",
                  `repos/${pr.repo}/issues/${pr.number}/comments`,
                  "-f",
                  `body=${body}`,
                ]).catch((e) => ({ code: 1, stderr: String(e) }));
                this.posting = null;
                if (r.code === 0) {
                  this.newComment.set_value("");
                  this.previews?.delete("comment");
                  this.reload(pr);
                } else
                  this.postError = {
                    where: "comment",
                    text: (r.stderr ?? "").trim().split("\n")[0] || "Could not post the comment.",
                  };
                cx.notify();
              });
            }),
          ),
      );
  }

  startDraft(target, cx) {
    const state = TextareaState.new({
      placeholder: target.kind === "reply" ? "Reply" : "Comment on this line",
      rows: 3,
    });
    state.on("change", (_e, cx) => cx.notify());
    this.draft = { ...target, state };
    this.previews?.delete("draft");
    this.postError = null;
    cx.timer.after(40, () => state.focus?.());
    cx.notify();
  }

  draftBox(t) {
    const pr = this.pr;
    const draft = this.draft;
    const busy = this.posting === "draft";

    return (
      v_flex()
        .mx(14)
        .my(6)
        .gap(8)
        .p(10)
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .bg(t.raised)
        // Suggest, like GitHub's: GitHub takes suggestions only on the new code, the right side.
        .child(
          this.input(
            t,
            draft.state,
            3,
            "draft",
            draft.kind === "line" && draft.side === "RIGHT" ? (draft.text ?? "") : null,
          ),
        )
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(
              div()
                .flex_1()
                .text_size(11.5)
                .text_color(t.blocked)
                .child(this.postError?.where === "draft" ? this.postError.text : ""),
            )
            .child(
              div()
                .id("draft-cancel")
                .px(12)
                .py(5)
                .rounded(7)
                .text_size(12.5)
                .text_color(t.muted)
                .border_1()
                .border_color(t.border)
                .cursor_pointer()
                .hover((st) => st.bg(t.hover))
                .on_click((_e, cx) => {
                  this.draft = null;
                  cx.notify();
                })
                .child("Cancel"),
            )
            .child(
              this.sendButton(t, "draft-send", draft.kind === "reply" ? "Reply" : "Comment", busy, (_e, cx) => {
                const body = draft.state.value().trim();
                if (!body || !pr) return;
                this.posting = "draft";
                this.postError = null;
                cx.notify();
                cx.spawn(async (cx) => {
                  const args =
                    draft.kind === "reply"
                      ? [
                          "api",
                          "graphql",
                          "-f",
                          "query=mutation($t: ID!, $b: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $t, body: $b }) { comment { id } } }",
                          "-f",
                          `t=${draft.thread}`,
                          "-f",
                          `b=${body}`,
                        ]
                      : [
                          "api",
                          `repos/${pr.repo}/pulls/${pr.number}/comments`,
                          "-f",
                          `body=${body}`,
                          "-f",
                          `commit_id=${pr.headRefOid}`,
                          "-f",
                          `path=${draft.path}`,
                          "-F",
                          `line=${draft.line}`,
                          "-f",
                          `side=${draft.side}`,
                        ];
                  const r = await exec("gh", args).catch((e) => ({ code: 1, stderr: String(e) }));
                  this.posting = null;
                  if (r.code === 0) {
                    this.draft = null;
                    this.reload(pr);
                  } else
                    this.postError = {
                      where: "draft",
                      text: (r.stderr ?? "").trim().split("\n")[0] || "Could not post the comment.",
                    };
                  cx.notify();
                });
              }),
            )
            .child(
              this.sendButton(
                t,
                "draft-review",
                this.currentPending()
                  ? draft.kind === "reply"
                    ? "Add to review"
                    : "Add review comment"
                  : "Start a review",
                this.posting === "review-draft",
                (_e, cx) => this.addToReview(draft, cx),
              ),
            ),
        )
    );
  }

  currentPending() {
    const pr = this.pr;

    return pr ? (this.details?.[`${pr.url}@${pr.headRefOid}`]?.pending ?? null) : null;
  }

  async gql(query, vars) {
    const args = ["api", "graphql", "-f", `query=${query}`];
    for (const [k, v] of Object.entries(vars)) args.push(typeof v === "number" ? "-F" : "-f", `${k}=${v}`);
    const r = await exec("gh", args).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) throw new Error((r.stderr ?? "").trim().split("\n")[0] || "GitHub refused the request.");
    const out = JSON.parse(r.stdout);
    if (out.errors?.length) throw new Error(out.errors[0].message);

    return out.data;
  }

  async pendingReviewId(pr) {
    const key = `${pr.url}@${pr.headRefOid}`;
    const existing = this.details?.[key]?.pending?.id;
    if (existing) return existing;
    const prId = this.details?.[key]?.prId;
    if (!prId) throw new Error("The pull request is still loading.");
    const data = await this.gql(
      "mutation($p: ID!, $c: GitObjectID!) { addPullRequestReview(input: { pullRequestId: $p, commitOID: $c }) { pullRequestReview { id } } }",
      { p: prId, c: pr.headRefOid },
    );

    return data.addPullRequestReview.pullRequestReview.id;
  }

  addToReview(draft, cx) {
    const pr = this.pr;
    const body = draft.state.value().trim();
    if (!body || !pr) return;
    this.posting = "review-draft";
    this.postError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const review = await this.pendingReviewId(pr);
        if (draft.kind === "reply")
          await this.gql(
            "mutation($r: ID!, $t: ID!, $b: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewId: $r, pullRequestReviewThreadId: $t, body: $b }) { comment { id } } }",
            { r: review, t: draft.thread, b: body },
          );
        else
          await this.gql(
            "mutation($r: ID!, $path: String!, $l: Int!, $s: DiffSide!, $b: String!) { addPullRequestReviewThread(input: { pullRequestReviewId: $r, path: $path, line: $l, side: $s, body: $b }) { thread { id } } }",
            { r: review, path: draft.path, l: draft.line, s: draft.side, b: body },
          );
        this.draft = null;
        this.reload(pr);
      } catch (error) {
        this.postError = { where: "draft", text: error.message };
      }
      this.posting = null;
      cx.notify();
    });
  }

  // Not pinned: "Pin". Pinned: a Merge when ready toggle. Unpin is in the row menu.
  watchButton(t, pr) {
    const entry = watchEntry(pr.url);
    if (entry?.state && entry.state.state !== "OPEN") return div();
    const assigned = mergeAction(pr);
    const on = assigned ? assigned.on : merging(entry);
    const [label, icon, tip, action] = assigned
      ? [assigned.on ? "Merge when ready ✓" : "Merge when ready", SICON("pr-merged"), assigned.tip, assigned.run]
      : !entry
        ? [
            "Pin",
            "mods/workspace-chrome/pin.svg",
            "Keep this pull request under Pinned until it merges or closes",
            () => setWatched(pr, true),
          ]
        : [
            on ? "Merge when ready ✓" : "Merge when ready",
            SICON("pr-merged"),
            on
              ? "Turn off merge when ready"
              : "Add it to the merge queue, or turn on auto-merge, once it is approved and green",
            () => setMerge(pr.url, !on),
          ];

    return h_flex()
      .id("review-watch")
      .flex_none()
      .h(30)
      .px(12)
      .gap(6)
      .items_center()
      .rounded(7)
      .text_size(12.5)
      .cursor_pointer()
      .bg(t.raised)
      .border_1()
      .border_color(t.border)
      .hover((st) => st.bg(t.hover))
      .when(on, (el) => el.text_color(t.done))
      .tooltip(tip)
      .on_click((_e, cx) => {
        action();
        cx.notify();
      })
      .child(svg(icon).size(13).flex_none())
      .child(label);
  }

  checkoutButton(t, pr) {
    return h_flex()
      .id("review-checkout")
      .flex_none()
      .h(30)
      .px(12)
      .gap(6)
      .items_center()
      .rounded(7)
      .text_size(12.5)
      .cursor_pointer()
      .bg(t.raised)
      .border_1()
      .border_color(t.border)
      .hover((st) => st.bg(t.hover))
      .tooltip("Open the pull request's branch in a new session with focus mode")
      .on_click(() => this.checkout(pr))
      .child(svg(ICON("branch")).size(13).flex_none())
      .child("Check out");
  }

  reviewButton(t, pr, details) {
    const count = details?.pending?.count ?? 0;

    return h_flex()
      .id("review-changes")
      .flex_none()
      .h(30)
      .px(12)
      .gap(6)
      .items_center()
      .rounded(7)
      .text_size(12.5)
      .cursor_pointer()
      .bg(t.solid)
      .text_color(t.solid_foreground)
      .hover((st) => st.opacity(0.88))
      .on_click((_e, cx) => {
        this.finishing = !this.finishing;
        this.postError = null;
        if (this.finishing && this.tab !== "files") {
          this.tab = "files";
          localStorage.setItem("tab", "files");
        }
        cx.notify();
      })
      .child("Review changes")
      .when(count > 0, (el) =>
        el.child(div().px(6).rounded(8).bg(t.background).text_size(11).text_color(t.foreground).child(String(count))),
      );
  }

  finishPanel(t, pr, details) {
    const kinds = [
      ["COMMENT", "Comment", "Submit general feedback without explicit approval."],
      ["APPROVE", "Approve", "Submit feedback and approve merging these changes."],
      // For one assigned to you, approving is usually the step before merging it.
      ...(mergeAction(pr) && !mergeAction(pr).on
        ? [
            [
              "APPROVE_MERGE",
              "Approve and merge when ready",
              `Approve, then add it to the merge queue, or merge it in your merge hours, once it is green.${pr.isDraft ? " It marks the draft ready for review first." : ""}`,
            ],
          ]
        : []),
      ["REQUEST_CHANGES", "Request changes", "Submit feedback that must be addressed before merging."],
    ];
    const pick = this.reviewEvent ?? "COMMENT";
    const busy = this.posting === "review";
    const option = ([id, title, hint]) =>
      h_flex()
        .id(`event-${id}`)
        .gap(10)
        .items_start()
        .py(4)
        .cursor_pointer()
        .on_click((_e, cx) => {
          this.reviewEvent = id;
          cx.notify();
        })
        .child(
          div()
            .mt(2)
            .size(14)
            .flex_none()
            .rounded(7)
            .border_2()
            .border_color(pick === id ? t.accent : t.dim)
            .when(pick === id, (el) => el.bg(t.accent)),
        )
        .child(
          v_flex()
            .child(div().text_size(13).font_semibold().child(title))
            .child(div().text_size(12).text_color(t.dim).child(hint)),
        );
    const pending = details?.pending?.count ?? 0;

    return v_flex()
      .gap(14)
      .p(16)
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(14).font_semibold().child("Finish your review"))
          .when(pending > 0, (el) =>
            el.child(
              div()
                .text_size(12)
                .text_color(t.dim)
                .child(`${pending} pending comment${pending === 1 ? "" : "s"}`),
            ),
          ),
      )
      .child(this.input(t, this.reviewBody, 4, "review"))
      .child(v_flex().gap(4).children(kinds.map(option)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(11.5)
              .text_color(t.blocked)
              .child(this.postError?.where === "review" ? this.postError.text : ""),
          )
          .child(
            div()
              .id("review-cancel")
              .px(12)
              .py(5)
              .rounded(7)
              .text_size(12.5)
              .text_color(t.muted)
              .border_1()
              .border_color(t.border)
              .cursor_pointer()
              .hover((st) => st.bg(t.hover))
              .on_click((_e, cx) => {
                this.finishing = false;
                cx.notify();
              })
              .child("Cancel"),
          )
          .child(
            this.sendButton(t, "review-submit", "Submit review", busy, (_e, cx) =>
              this.submitReview(pr, details, pick, cx),
            ),
          ),
      );
  }

  submitReview(pr, details, choice, cx) {
    const body = this.reviewBody.value().trim();
    const event = choice === "APPROVE_MERGE" ? "APPROVE" : choice;
    this.posting = "review";
    this.postError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (details?.pending?.id)
          await this.gql(
            "mutation($r: ID!, $e: PullRequestReviewEvent!, $b: String) { submitPullRequestReview(input: { pullRequestReviewId: $r, event: $e, body: $b }) { pullRequestReview { id } } }",
            { r: details.pending.id, e: event, b: body },
          );
        else {
          if (!details?.prId) throw new Error("The pull request is still loading.");
          await this.gql(
            "mutation($p: ID!, $c: GitObjectID!, $e: PullRequestReviewEvent!, $b: String) { addPullRequestReview(input: { pullRequestId: $p, commitOID: $c, event: $e, body: $b }) { pullRequestReview { id } } }",
            { p: details.prId, c: pr.headRefOid, e: event, b: body },
          );
        }
        const reason = { APPROVE: "approved", REQUEST_CHANGES: "changes requested", COMMENT: "commented" }[event];
        if (choice === "APPROVE_MERGE") mergeAction(pr)?.run();
        // An approval moves on to the next pull request that waits for you, when there is one. One assigned to
        // you stays, in Assigned to you, until it merges, so you can see its merge state.
        const stays = Boolean(pr.assigned);
        const next = event === "APPROVE" && !stays ? nextWaiting(pr.url) : null;
        if (event === "APPROVE" && !stays)
          setShared("reviews.settled", { ...settledReviews(), [pr.url]: { pr, reason, at: Date.now() } });
        this.reviewBody.set_value("");
        this.previews?.delete("review");
        this.finishing = false;
        this.reviewEvent = null;
        // After the last approval there is nothing left to show, so the main area shows All caught up.
        if (event === "APPROVE" && !next && !stays) setShared("reviews.selected", null);
        if (stays && event === "APPROVE")
          notify({
            title: `Approved ${base(pr.repo)}#${pr.number}`,
            body:
              choice === "APPROVE_MERGE"
                ? "Merge when ready is on."
                : "It stays under Assigned to you until it merges.",
            level: "success",
            timeout: 3000,
          });
        if (next) {
          selectReview(next.url);
          notify({
            title: `Approved ${base(pr.repo)}#${pr.number}`,
            body: `Next: ${next.title}`,
            level: "success",
            timeout: 3000,
          });
        } else this.reload(pr);
      } catch (error) {
        this.postError = { where: "review", text: error.message };
      }
      this.posting = null;
      cx.notify();
    });
  }

  activity(t, details) {
    const heading = (text) => div().text_size(11).font_semibold().text_color(t.muted).child(text.toUpperCase());
    if (!details || details.loading) return div();
    if (!details.loadedComments)
      return v_flex()
        .gap(8)
        .child(heading("Activity"))
        .child(div().text_size(12.5).text_color(t.dim).child("Could not load the activity."));
    const list = details.activity ?? [];
    const open = localStorage.getItem("activity.open") !== "0";
    this.openBodies ??= new Set();
    const label = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes", COMMENTED: "commented" };
    const color = (e) => (e.state === "APPROVED" ? t.done : e.state === "CHANGES_REQUESTED" ? t.blocked : t.muted);
    const what = (e) =>
      e.type === "review"
        ? `${label[e.state] ?? "reviewed"}${e.inline ? ` · ${e.inline} inline comment${e.inline === 1 ? "" : "s"}` : ""}`
        : "commented";
    const body = (e) => {
      const text = plainBody(e.body);
      if (!text) return null;
      const long = text.length > 700 && !this.openBodies.has(e.id);

      return v_flex()
        .gap(4)
        .child(
          div()
            .text_size(12.5)
            .child(
              TextView.markdown(
                `activity-${e.id}-${long ? "short" : "full"}`,
                linkRefs(long ? `${text.slice(0, 700)}…` : text.slice(0, 8000), this.repo),
              ).selectable(true),
            ),
        )
        .when(text.length > 700, (el) =>
          el.child(
            div()
              .id(`activity-more-${e.id}`)
              .text_size(11.5)
              .text_color(t.accent)
              .cursor_pointer()
              .on_click((_e, cx) => {
                if (this.openBodies.has(e.id)) this.openBodies.delete(e.id);
                else this.openBodies.add(e.id);
                cx.notify();
              })
              .child(long ? "Show all" : "Show less"),
          ),
        );
    };
    const row = (e, i) => {
      const text = body(e);
      const last = i === list.length - 1;

      return h_flex()
        .gap(12)
        .items_start()
        .child(
          v_flex()
            .w(11)
            .flex_none()
            .h_full()
            .items_center()
            .child(div().mt(4).size(11).flex_none().rounded(6).bg(color(e)))
            .when(!last, (el) => el.child(div().w(1).flex_1().mt(4).bg(t.border))),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(8)
            .pb(last ? 0 : 18)
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .text_size(12.5)
                .child(div().flex_none().font_semibold().text_color(t.foreground).child(e.actor))
                .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(what(e)))
                .child(
                  div()
                    .flex_none()
                    .text_size(11.5)
                    .text_color(t.dim)
                    .child(`${ago(e.at)} ago`),
                ),
            )
            .when(this.editing?.id === e.id, (el) => el.child(this.editBox(t)))
            .when(Boolean(text) && this.editing?.id !== e.id, (el) =>
              el.child(div().px(14).py(10).rounded(8).border_1().border_color(t.border).bg(t.surface).child(text)),
            )
            .when(Boolean(text), (el) => el.child(this.reactionsRow(t, e.id, e.reactions, this.commentActions(t, e)))),
        );
    };

    return v_flex()
      .gap(12)
      .child(v_flex().pb(8).child(this.commentBox(t)))
      .child(
        h_flex()
          .id("activity-toggle")
          .gap(6)
          .items_center()
          .cursor_pointer()
          .on_click((_e, cx) => {
            localStorage.setItem("activity.open", open ? "0" : "1");
            cx.notify();
          })
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(open ? "▾" : "▸"),
          )
          .child(heading(list.length ? `Activity (${list.length})` : "Activity")),
      )
      .when(open && list.length === 0, (el) => el.child(div().text_size(12.5).text_color(t.dim).child("Nothing yet.")))
      .when(open && list.length > 0, (el) => el.child(v_flex().children(list.map(row))));
  }

  tabs(t, pr, _cx) {
    const tab = (id, text, count = null, icon = null) => {
      const on = (this.tab ?? "description") === id;

      return div()
        .id(`tab-${id}`)
        .px(2)
        .pb(8)
        .text_size(13)
        .cursor_pointer()
        .border_b_2()
        .border_color(on ? t.accent : t.background)
        .text_color(on ? t.foreground : t.dim)
        .hover((st) => st.text_color(t.foreground))
        .on_click((_e, cx) => {
          this.tab = id;
          localStorage.setItem("tab", id);
          cx.notify();
        })
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .when(Boolean(icon), (el) =>
              el.child(
                svg(ICON(icon ?? ""))
                  .size(13)
                  .flex_none(),
              ),
            )
            .child(text)
            .when(count != null, (el) =>
              el.child(
                div()
                  .px(7)
                  .rounded(9)
                  .bg(t.raised)
                  .text_size(11.5)
                  .font_medium()
                  .text_color(t.muted)
                  .child(String(count)),
              ),
            ),
        );
    };

    return h_flex()
      .gap(20)
      .border_b_1()
      .border_color(t.border)
      .child(tab("description", "Overview", null, "overview"))
      .child(tab("files", "Files changed", pr.changedFiles || null, "files"))
      .child(tab("checks", "Checks", this.checkCount(pr), "checks"));
  }

  async viewedStates(pr) {
    const [owner, name] = pr.repo.split("/");
    const states = {};
    let id = null;
    let after = null;
    for (let page = 0; page < 30; page++) {
      const query =
        "query($o: String!, $n: String!, $num: Int!, $a: String) { repository(owner: $o, name: $n) { pullRequest(number: $num) { id files(first: 100, after: $a) { pageInfo { hasNextPage endCursor } nodes { path viewerViewedState } } } } }";
      const r = await exec("gh", [
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        `o=${owner}`,
        "-f",
        `n=${name}`,
        "-F",
        `num=${pr.number}`,
        ...(after ? ["-f", `a=${after}`] : []),
      ]).catch(() => null);
      if (r?.code !== 0) break;
      const node = JSON.parse(r.stdout).data?.repository?.pullRequest;
      id = node?.id ?? id;
      for (const f of node?.files?.nodes ?? []) states[f.path] = f.viewerViewedState;
      if (!node?.files?.pageInfo?.hasNextPage) break;
      after = node.files.pageInfo.endCursor;
    }

    return { id, states };
  }

  toggleViewed(file, details, cx) {
    if (!details.prId) return;
    const on = !file.viewed;
    file.viewed = on;
    if (on) this.toggled.delete(file.filename);
    cx.notify();
    const field = on ? "markFileAsViewed" : "unmarkFileAsViewed";
    cx.spawn(async (cx) => {
      const r = await exec("gh", [
        "api",
        "graphql",
        "-f",
        `query=mutation($p: ID!, $f: String!) { ${field}(input: { pullRequestId: $p, path: $f }) { clientMutationId } }`,
        "-f",
        `p=${details.prId}`,
        "-f",
        `f=${file.filename}`,
      ]).catch(() => null);
      if (r?.code !== 0) {
        file.viewed = !on;
        cx.notify();
      }
    });
  }

  layoutSwitch(t) {
    const layout = conf().reviewsDiffLayout ?? "split";
    const option = (id, label) =>
      div()
        .id(`layout-${id}`)
        .px(10)
        .py(4)
        .rounded(6)
        .text_size(12)
        .cursor_pointer()
        .when(layout === id, (el) => el.bg(t.raised).text_color(t.foreground))
        .when(layout !== id, (el) => el.text_color(t.dim).hover((st) => st.text_color(t.foreground)))
        .on_click((_e, cx) => {
          setShared("firehouse.settings", { ...shared("firehouse.settings"), reviewsDiffLayout: id });
          cx.notify();
        })
        .child(label);

    return h_flex()
      .p(2)
      .gap(2)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .child(option("unified", "Unified"))
      .child(option("split", "Split"));
  }

  filesSection(t, pr, details) {
    const heading = (text) => div().text_size(11).font_semibold().text_color(t.muted).child(text.toUpperCase());
    if (!details || details.loading)
      return v_flex()
        .gap(8)
        .child(heading(`Files (${pr.changedFiles})`))
        .child(div().text_size(12.5).text_color(t.dim).child("Loading files…"));
    if (details.error)
      return v_flex()
        .gap(8)
        .child(heading(`Files (${pr.changedFiles})`))
        .child(div().text_size(12.5).text_color(t.blocked).child(details.error));
    const mine = details.files.filter((file) => file.mine);
    const unresolved = details.files.filter((file) => (file.threads ?? []).some((th) => !th.resolved));
    // Yours first when the repo has CODEOWNERS and some changed files are yours. Otherwise All.
    const filter = this.fileFilter ?? (details.hasRules && mine.length > 0 ? "mine" : "all");
    const inFilter = filter === "mine" ? mine : filter === "unresolved" ? unresolved : details.files;
    // The search box narrows the list: every word must be in the path, in any case.
    const query = this.fileSearch.value().trim().toLowerCase();
    const words = query.split(/\s+/).filter(Boolean);
    const files = words.length
      ? inFilter.filter((file) => words.every((w) => file.filename.toLowerCase().includes(w)))
      : inFilter;
    const hint =
      words.length && !files.length
        ? `No files match "${query}".`
        : !details.hasRules && filter === "all"
          ? "This repo has no CODEOWNERS, so all files show."
          : !this.fileFilter && filter === "all"
            ? "None of the changed files are yours, so all files show."
            : files.length
              ? null
              : filter === "mine"
                ? "None of these files belong to you or your teams."
                : filter === "unresolved"
                  ? "No unresolved comments."
                  : null;
    const fileRow = (file) => {
      const byDefault = !file.viewed;
      const open = byDefault !== this.toggled.has(file.filename);

      return v_flex()
        .child(
          h_flex()
            .id(`file-${file.filename}`)
            .px(12)
            .py(6)
            .gap(8)
            .items_center()
            .text_size(12)
            .cursor_pointer()
            .hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => {
              if (this.toggled.has(file.filename)) this.toggled.delete(file.filename);
              else this.toggled.add(file.filename);
              cx.notify();
            })
            .child(
              div()
                .flex_none()
                .text_color(t.dim)
                .child(open ? "▾" : "▸"),
            )
            .child(
              div()
                .flex_shrink(1)
                .min_w(0)
                .truncate()
                .text_color(file.viewed ? t.dim : file.mine ? t.foreground : t.muted)
                .child(file.filename),
            )
            // Copies the path, as GitHub's button next to the file name does, without folding the file.
            .child(
              div()
                .id(`copy-path-${file.filename}`)
                .flex_none()
                .p(3)
                .rounded(4)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((st) => st.bg(t.raised).text_color(t.foreground))
                .tooltip("Copy the path")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  cx.write_to_clipboard(file.filename);
                  notify({ title: "Copied the path", body: file.filename, level: "success", timeout: 2000 });
                })
                .child(svg(ICON("copy")).size(12)),
            )
            .child(div().flex_1())
            // Expand all: every hidden line of the file, or back to the changes only.
            .when(
              Boolean(file.patch) &&
                !["added", "removed"].includes(file.status) &&
                this.patchLines(file).some((l) => l.startsWith(GAP)),
              (el) => {
                const open = Object.keys(this.expand?.[this.expandKey(file)] ?? {}).length > 0;

                return el.child(
                  div()
                    .id(`expand-all-${file.filename}`)
                    .flex_none()
                    .p(3)
                    .rounded(4)
                    .text_color(open ? t.accent : t.dim)
                    .cursor_pointer()
                    .hover((st) => st.bg(t.raised).text_color(t.foreground))
                    .tooltip(open ? "Show only the changes" : "Expand all lines")
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      if (open) {
                        this.expand[this.expandKey(file)] = {};
                        cx.notify();
                      } else this.expandGap(file, "*", "all", cx);
                    })
                    .child(svg(ICON("unfold")).size(12)),
                );
              },
            )
            .when(
              (file.threads ?? []).some((th) => !th.resolved),
              (el) =>
                el.child(
                  div()
                    .flex_none()
                    .px(6)
                    .rounded(8)
                    .bg(t.raised)
                    .text_size(11)
                    .text_color(t.accent)
                    .tooltip("Open comment threads")
                    .child(`💬 ${file.threads.filter((th) => !th.resolved).length}`),
                ),
            )
            .when((file.threads ?? []).length > 0 && (file.threads ?? []).every((th) => th.resolved), (el) =>
              el.child(
                div()
                  .flex_none()
                  .text_size(11)
                  .text_color(t.dim)
                  .tooltip("All threads resolved")
                  .child(`💬 ${file.threads.length} ✓`),
              ),
            )
            .when(filter !== "mine" && details.hasRules && file.mine, (el) =>
              el.child(
                div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent).child("yours"),
              ),
            )
            .child(div().flex_none().text_color(t.done).child(`+${file.additions}`))
            .child(div().flex_none().text_color(t.blocked).child(`−${file.deletions}`))
            .child(
              h_flex()
                .id(`viewed-${file.filename}`)
                .flex_none()
                .gap(5)
                .items_center()
                .px(7)
                .py(1)
                .rounded(6)
                .text_size(11.5)
                .border_1()
                .border_color(file.viewed ? t.done : t.border)
                .text_color(file.viewed ? t.done : t.dim)
                .cursor_pointer()
                .hover((st) => st.bg(t.hover))
                .tooltip(file.viewed ? "Mark as not viewed" : "Mark as viewed. It also shows as viewed on GitHub.")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.toggleViewed(file, details, cx);
                })
                .child(
                  div()
                    .size(10)
                    .flex_none()
                    .rounded(2)
                    .border_1()
                    .border_color(file.viewed ? t.done : t.dim)
                    .when(file.viewed, (el) => el.bg(t.done)),
                )
                .child("Viewed"),
            ),
        )
        .when(open, (el) => el.child(this.diff(t, file)));
    };
    const chip = (id, label, count) => {
      const on = filter === id;

      return h_flex()
        .id(`filter-${id}`)
        .px(10)
        .py(4)
        .gap(6)
        .items_center()
        .rounded(7)
        .text_size(12.5)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(!on, (el) => el.text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => {
          this.fileFilter = id;
          this.toggled = new Set();
          cx.notify();
        })
        .child(label)
        .child(div().px(6).rounded(8).bg(t.raised).text_size(11).text_color(t.muted).child(String(count)));
    };

    return v_flex()
      .gap(10)
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .when(details.hasRules, (el) => el.child(chip("mine", "Yours", mine.length)))
          .child(chip("all", "All", details.files.length))
          .child(chip("unresolved", "Unresolved comments", unresolved.length))
          .child(div().flex_1())
          .child(
            div()
              .flex_none()
              .text_size(12)
              .text_color(t.dim)
              .child(`${files.filter((f) => f.viewed).length} of ${files.length} viewed`),
          )
          .child(this.layoutSwitch(t)),
      )
      .child(
        h_flex()
          .h(30)
          .px(10)
          .gap(8)
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(t.input)
          .bg(t.background)
          .child(svg(ICON("search")).size(13).flex_none().text_color(t.dim))
          .child(Input.new(this.fileSearch).flex_1().h_full().text_size(12.5).text_color(t.foreground))
          .when(words.length > 0, (el) =>
            el
              .child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${files.length} of ${inFilter.length}`))
              .child(
                div()
                  .id("file-search-clear")
                  .flex_none()
                  .p(2)
                  .rounded(4)
                  .text_color(t.dim)
                  .cursor_pointer()
                  .hover((st) => st.bg(t.hover).text_color(t.foreground))
                  .tooltip("Clear")
                  .on_click((_e, cx) => {
                    this.fileSearch.set_value("");
                    cx.notify();
                  })
                  .child(svg(ICON("x")).size(11)),
              ),
          ),
      )
      .when(Boolean(hint), (el) =>
        el.child(
          div()
            .text_size(12)
            .text_color(t.dim)
            .child(hint ?? ""),
        ),
      )
      .when(files.length > 0, (el) =>
        el.child(v_flex().rounded(10).border_1().border_color(t.border).overflow_hidden().children(files.map(fileRow))),
      );
  }

  button(t, id, icon, label, onClick) {
    return h_flex()
      .id(id)
      .flex_none()
      .h(28)
      .px(10)
      .gap(6)
      .items_center()
      .rounded(7)
      .text_size(12.5)
      .cursor_pointer()
      .bg(t.raised)
      .border_1()
      .border_color(t.border)
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        onClick();
        cx.notify();
      })
      .child(svg(ICON(icon)).size(13))
      .child(label);
  }

  // The main area when nothing waits for your review: a calm summary instead of an old pull request.
  caughtUp(t) {
    const data = shared("reviews.list");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const reviewed = Object.values(settledReviews()).filter(
      (e) => e.at >= today.getTime() && ["approved", "commented", "changes requested"].includes(e.reason),
    ).length;
    const drafts = items().filter((p) => p.isDraft && !p.assigned && !settledReviews()[p.url]).length;
    const watching = Object.values(watched()).filter((e) => !e.remove).length;
    const line = (text) => div().text_size(12.5).text_color(t.muted).child(text);

    return v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .gap(10)
      .text_color(t.dim)
      .child(svg(SICON("check")).size(26).text_color(t.done))
      .child(div().text_size(15).font_medium().text_color(t.foreground).child("All caught up"))
      .child(
        v_flex()
          .items_center()
          .gap(4)
          .when(reviewed > 0, (el) =>
            el.child(line(`You reviewed ${reviewed} ${reviewed === 1 ? "pull request" : "pull requests"} today.`)),
          )
          .when(drafts > 0, (el) =>
            el.child(
              line(
                `${drafts} ${drafts === 1 ? "draft asks" : "drafts ask"} for your review. ${drafts === 1 ? "It shows" : "They show"} here when ready.`,
              ),
            ),
          )
          .when(watching > 0, (el) =>
            el.child(
              line(
                `You pinned ${watching} ${watching === 1 ? "pull request" : "pull requests"}. ${watching === 1 ? "It stays" : "They stay"} until merged.`,
              ),
            ),
          )
          .when(Boolean(data?.at), (el) =>
            el.child(
              div()
                .text_size(11.5)
                .text_color(t.dim)
                .child(
                  `Checked ${ago(new Date(data.at).toISOString())} ago. Firehouse checks every ${Math.round(refreshMs() / 60000)} min.`,
                ),
            ),
          ),
      )
      .child(
        this.button(t, "caught-up-refresh", "refresh", isRefreshing() ? "Checking…" : "Check now", () => {
          if (!isRefreshing()) setShared("reviews.refresh", Date.now());
        }),
      );
  }

  detail(t, pr, cx) {
    if (!pr) return this.caughtUp(t);
    // The description as its author wrote it, every section included.
    const body = markdownOf(pr.body);
    const rawBody = (pr.body ?? "").slice(0, 20000);
    this.repo = pr.repo;
    this.pr = pr;
    const details = this.load(pr, cx);

    return v_flex()
      .id("review-detail")
      .flex_1()
      .min_w(0)
      .h_full()
      .overflow_y_scroll()
      .px(28)
      .py(22)
      .gap(18)
      .child(
        v_flex()
          .gap(8)
          .child(
            h_flex()
              .gap(10)
              .items_center()
              .when(pr.ci === "SUCCESS", (el) =>
                el.child(svg(ICON("check")).size(16).flex_none().text_color(t.done).tooltip("CI passed")),
              )
              .when(pr.ci === "FAILURE" || pr.ci === "ERROR", (el) =>
                el.child(svg(ICON("x")).size(16).flex_none().text_color(t.blocked).tooltip("CI failing")),
              )
              .when(pr.ci === "PENDING" || pr.ci === "EXPECTED", (el) =>
                el.child(
                  div()
                    .size(9)
                    .mx(3)
                    .flex_none()
                    .rounded(5)
                    .bg(t.working)
                    .loop("opacity", { from: 0.35, to: 1, period: 1200 })
                    .tooltip("CI running"),
                ),
              )
              // A long title gets smaller, and a very long one stays on one line, cut with "…", the full title on hover.
              .child(
                div()
                  .id("review-title")
                  .flex_1()
                  .min_w(0)
                  .font_semibold()
                  .text_size((pr.title ?? "").length > 60 ? 15 : 17)
                  .when((pr.title ?? "").length > 110, (el) => el.truncate().tooltip(pr.title ?? ""))
                  .child(pr.title),
              )
              .child(this.watchButton(t, pr))
              .child(this.checkoutButton(t, pr))
              .child(this.reviewButton(t, pr, this.load(pr, cx))),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .text_size(12.5)
              .text_color(t.dim)
              .child(
                div().child(
                  `${pr.authorName ?? pr.author} opened ${ago(pr.createdAt)} ago${openedFor(pr) ? ` for ${openedFor(pr)}` : ""}`,
                ),
              )
              .child(div().child("·"))
              .child(
                div()
                  .text_color(t.done)
                  .child(`+${pr.additions ?? 0}`),
              )
              .child(
                div()
                  .text_color(t.blocked)
                  .child(`−${pr.deletions ?? 0}`),
              ),
          ),
      )
      .when(Boolean(this.finishing), (el) => el.child(this.finishPanel(t, pr, this.load(pr, cx))))
      .child(this.tabs(t, pr, cx))
      .child(
        this.tab === "checks"
          ? this.checksTab(t, this.load(pr, cx))
          : this.tab !== "files"
            ? v_flex()
                .gap(28)
                .child(this.statusBar(t, pr, details, cx))
                .child(
                  v_flex().child(
                    div()
                      .px(18)
                      .py(14)
                      .rounded(10)
                      .border_1()
                      .border_color(t.border)
                      .bg(t.surface)
                      .text_size(12.5)
                      .text_color(body ? t.foreground : t.dim)
                      .child(
                        body
                          ? this.richText(`review-body-${pr.number}`, rawBody, pr.repo, t, markdownOf)
                          : "No description.",
                      ),
                  ),
                )
                .child(this.activity(t, details))
            : this.filesSection(t, pr, details),
      );
  }

  render(cx) {
    if (props()?.watch) return div();
    if (props()?.menu) return this.renderMenu();
    if (!props()?.view) return this.renderList();
    const t = theme();
    // A selected pull request that still waits always shows. A reviewed or watched one shows for 30 minutes after
    // you click it; after that the next one that waits shows, or All caught up.
    const url = shared("reviews.selected");
    const live =
      items().find((p) => p.url === url && !settledReviews()[p.url]) ?? inProgress().find((p) => p.url === url) ?? null;
    const recent = Date.now() - (shared("reviews.selectedAt") ?? 0) < 30 * 60000;
    const pr = live ?? (recent ? findPr(url) : null) ?? firstWaiting();
    if (pr?.url !== this.shown) {
      this.shown = pr?.url ?? null;
      this.toggled = new Set();
      this.fileFilter = null;
    }

    return h_flex()
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .child(this.detail(t, pr, cx));
  }
}

function ICON(name) {
  return `mods/reviews/assets/${name}.svg`;
}

function SICON(name) {
  return `mods/sessions/assets/${name}.svg`;
}

function conf() {
  return shared("firehouse.settings") ?? {};
}

function base(path) {
  return (path ?? "").replace(/\/+$/, "").split("/").pop() || "~";
}

function refreshMs() {
  return (conf().reviewsRefreshMinutes ?? 5) * 60000;
}

// Same rule as the sessions mod: merge when ready queues pull requests only within the Firehouse merge hours.
function inMergeHours() {
  const now = new Date();
  const h = now.getHours();
  if ((conf().mergeWeekdays ?? true) && (now.getDay() === 0 || now.getDay() === 6)) return false;

  return h >= (conf().mergeFromHour ?? 8) && h < (conf().mergeToHour ?? 17);
}

function settledMs() {
  return (conf().reviewsKeepDays ?? 1) * DAY_MS;
}

function items() {
  return shared("reviews.list")?.items ?? [];
}

// A pull request assigned to someone other than its author is for that person, as when a bot opens it for whoever
// asked. The list names that person, unless it is you. Many bots run as user accounts, so this does not ask for one.
function openedFor(pr) {
  return (pr.assignees ?? []).find((login) => login !== shared("reviews.list")?.me && login !== pr.author) ?? null;
}

// One assigned to you that you approved stays in Assigned to you, but no longer waits for you.
function approvedByMe(pr) {
  return pr.reviews?.some((v) => v.author === shared("reviews.list")?.me && v.state === "APPROVED") ?? false;
}

function waitsForYou(pr) {
  return !pr.assigned || !approvedByMe(pr);
}

function settledReviews() {
  return shared("reviews.settled") ?? {};
}

function snoozedUntil(pr) {
  const entry = (shared(SNOOZED) ?? {})[pr.url];

  return entry && entry.until > Date.now() && (!entry.head || entry.head === pr.headRefOid) ? entry.until : 0;
}

function isSnoozed(pr) {
  return snoozedUntil(pr) > 0;
}

function isBot(author) {
  return author?.__typename === "Bot";
}

// The latest review of each person, and the open review requests, from a pull request node.
// A comment after an approval does not undo it on GitHub, so an approval or change request wins over a later comment.
function reviewsOf(n) {
  return (n?.latestReviews?.nodes ?? []).map((v) => ({
    state: (n.latestOpinionatedReviews?.nodes ?? []).find((o) => o.author?.login === v.author?.login)?.state ?? v.state,
    author: v.author?.login ?? "ghost",
    bot: isBot(v.author),
    teams: (v.onBehalfOf?.nodes ?? []).map((t) => ({ slug: t.slug, name: t.name })),
  }));
}

function requestsOf(n) {
  return (n?.reviewRequests?.nodes ?? [])
    .map((q) => ({
      name: q.requestedReviewer?.login ?? (q.requestedReviewer?.slug ? `team ${q.requestedReviewer.slug}` : null),
      owner: Boolean(q.asCodeOwner),
      team: q.requestedReviewer?.slug ? { slug: q.requestedReviewer.slug, name: q.requestedReviewer.name } : null,
    }))
    .filter((q) => q.name);
}

function watched() {
  return shared(WATCHED) ?? {};
}

function watchEntry(url) {
  const e = watched()[url];

  return e && !e.remove ? e : null;
}

// In progress: pull requests you only commented on. GitHub counts a comment as a review and drops the request, but
// you are not done until you approve or request changes. They wait under Awaiting reply, and come back to the
// waiting ones, tagged "new reply", when someone else comments or replies after you (replied, set on each refresh).
// Review again, from the right-click menu on a recently reviewed one, marks it again: it waits like one with a reply.
function inProgress() {
  return Object.values(settledReviews())
    .filter((e) => e.reason === "commented" && !watchEntry(e.pr.url))
    .map((e) => ({ ...e.pr, inProgress: true, replied: Boolean(e.replied || e.again), again: Boolean(e.again) }));
}

function updateWatched(url, change) {
  return setShared(WATCHED, { ...watched(), [url]: { ...watched()[url], ...change } });
}

function kickWatched() {
  return setShared("reviews.watchKick", Date.now());
}
function setWatched(pr, on) {
  if (on) setShared(WATCHED, { ...watched(), [pr.url]: { pr, at: Date.now(), state: null, merge: null } });
  else updateWatched(pr.url, { remove: true });
  kickWatched();
}
function setMerge(url, on) {
  const entry = watchEntry(url);
  if (!entry) return;
  updateWatched(
    url,
    on ? { merge: "pending", job: null } : { merge: entry.merge === "auto" ? "disable" : null, job: null },
  );
  kickWatched();
}

function merging(entry) {
  return ["pending", "queue", "auto"].includes(entry?.merge);
}
// Merge when ready for a pull request assigned to you, with no need to pin it first: turning it on pins it.
// The watch copy then queues it, or merges it in a repo without a merge queue, and marks a draft ready for
// review first. Null when it does not apply.
function mergeAction(pr) {
  const entry = watchEntry(pr.url);
  if (!pr.assigned || (entry?.state && entry.state.state !== "OPEN")) return null;
  const on = merging(entry);
  const draft = pr.isDraft ? " It marks the draft ready for review first." : "";

  return {
    label: on ? "Stop merge when ready" : "Merge when ready",
    on,
    tip: on
      ? "Turn off merge when ready"
      : `Add it to the merge queue, or merge it in your merge hours, once it is approved and green.${draft}`,
    run: () => {
      if (!entry) {
        setWatched(pr, true);
        updateWatched(pr.url, { auto: true });
      }
      setMerge(pr.url, !on);
    },
  };
}

function findPr(url) {
  return items().find((p) => p.url === url) ?? settledReviews()[url]?.pr ?? watched()[url]?.pr ?? null;
}

// The first pull request the list shows as waiting, for when nothing is selected. Null when you are all caught up.
function firstWaiting() {
  return nextWaiting(null);
}
async function fetchWatched(urls) {
  const query = `query { ${urls.map((url, i) => `w${i}: resource(url: ${JSON.stringify(url)}) { ... on PullRequest { ${WATCH_FIELDS} } }`).join(" ")} }`;
  const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`]).catch(() => null);
  if (r?.code !== 0) return null;
  const data = JSON.parse(r.stdout).data ?? {};
  const out = {};
  urls.forEach((url, i) => {
    const n = data[`w${i}`];
    if (!n?.id) return;
    const base = n.repository?.defaultBranchRef?.name;
    out[url] = {
      id: n.id,
      title: n.title,
      state: n.state,
      isDraft: n.isDraft,
      mergeable: n.mergeable,
      mergeStateStatus: n.mergeStateStatus,
      reviewDecision: n.reviewDecision,
      isMergeQueueEnabled: n.isMergeQueueEnabled,
      isInMergeQueue: n.isInMergeQueue,
      autoMerge: Boolean(n.autoMergeRequest),
      repo: n.repository?.nameWithOwner,
      stacked: Boolean(base) && n.baseRefName !== base,
      checks: n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
    };
  });

  return out;
}

// When merge hours start next: "8:00" later today, or "tomorrow at 8:00", or "Monday at 8:00" past a weekend.
function nextMergeStart() {
  const from = conf().mergeFromHour ?? 8;
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() >= from) day.setDate(day.getDate() + 1);
  while ((conf().mergeWeekdays ?? true) && (day.getDay() === 0 || day.getDay() === 6)) day.setDate(day.getDate() + 1);
  const days = Math.round((day - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / DAY_MS);

  return days === 0
    ? `${from}:00`
    : days === 1
      ? `tomorrow at ${from}:00`
      : `${day.toLocaleDateString([], { weekday: "long" })} at ${from}:00`;
}

function watchStatus(entry) {
  const s = entry.state;
  if (!s) return "Checking…";
  if (s.state === "MERGED") return "Merged";
  if (s.state === "CLOSED") return "Closed";
  if (entry.job === "queued") return "In the merge queue";
  if (entry.job === "dropped") return "Left the merge queue";
  if (s.mergeable === "CONFLICTING") return "Conflicts";
  if (s.checks === "FAILURE" || s.checks === "ERROR") return "CI failing";
  if (s.reviewDecision === "CHANGES_REQUESTED") return "Changes requested";
  if (s.reviewDecision === "REVIEW_REQUIRED") return "Needs another approval";
  if (s.checks === "PENDING" || s.checks === "EXPECTED") return "CI running";
  if (s.isDraft) return "Draft";
  if (entry.merge === "queue" && !inMergeHours())
    return `Ready, queues ${/^\d/.test(nextMergeStart()) ? "at " : ""}${nextMergeStart()}`;
  if (entry.merge === "direct" && !inMergeHours())
    return `Ready, merges ${/^\d/.test(nextMergeStart()) ? "at " : ""}${nextMergeStart()}`;

  return "Ready to merge";
}

function ago(iso) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);

  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

function when(until) {
  const d = new Date(until);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((new Date(d.toDateString()) - new Date(new Date().toDateString())) / 86400000);
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;

  return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

// The text as GitHub shows it, in Markdown: HTML comments, which GitHub hides, go, and HTML links and line breaks
// become Markdown. Images go, because the view cannot show pictures from the web.
function markdownOf(body) {
  return (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<img[^>]*>/gi, "")
    .replace(
      /<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href, text) => `[${text.replace(/<[^>]+>/g, "").trim() || href}](${href})`,
    )
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Comments: also without the blocks that tools add between "start of" and "end of" markers.
function plainBody(body) {
  return markdownOf((body ?? "").replace(/<!-{2,3} start of ([\w-]+) -->[\s\S]*?<!-{2,3} end of \1 -->/g, ""));
}

function ownersRegex(pattern) {
  let p = pattern;
  const anchored = p.startsWith("/") || p.replace(/\/$/, "").includes("/");
  p = p.replace(/^\//, "").replace(/\/$/, "");
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*" && p[i + 1] === "*") {
      if (p[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }

  return new RegExp(`${anchored ? "^" : "^(?:.*/)?"}${re}(?:/.*)?$`);
}

function parseOwners(text) {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean)
    .map((line) => {
      const [pattern, ...owners] = line.split(/\s+/);
      try {
        return { re: ownersRegex(pattern), owners: owners.map((o) => o.toLowerCase()) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function ownersOf(rules, path) {
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i].re.test(path)) return rules[i].owners;

  return [];
}

function groups(node) {
  return (node?.reactionGroups ?? []).map((g) => ({
    content: g.content,
    count: g.reactors?.totalCount ?? 0,
    mine: Boolean(g.viewerHasReacted),
  }));
}

function buildActivity(nodes) {
  const out = [];
  for (const n of nodes) {
    if (isBot(n.author)) continue;
    const actor = n.author?.login ?? "ghost";
    if (n.__typename === "IssueComment") {
      out.push({
        id: n.id,
        url: n.url,
        type: "comment",
        actor,
        at: n.createdAt,
        body: n.body ?? "",
        reactions: groups(n),
      });
      continue;
    }
    if (n.__typename !== "PullRequestReview" || n.state === "PENDING" || n.state === "DISMISSED") continue;
    const body = (n.body ?? "").trim();
    const inline = n.comments?.totalCount ?? 0;
    if (n.state === "COMMENTED" && !body && !inline) continue;
    out.push({
      id: n.id,
      url: n.url,
      type: "review",
      state: n.state,
      actor,
      at: n.createdAt,
      body,
      inline,
      reactions: groups(n),
    });
  }

  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function linkRefs(markdown, repo) {
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(
            /(^|[^\w/[\]#&`])(?:([\w.-]+\/[\w.-]+))?#(\d+)\b(?!\])/g,
            (_m, before, other, number) =>
              `${before}[${other ? `${other}#` : "#"}${number}](https://github.com/${other ?? repo}/pull/${number})`,
          ),
    )
    .join("");
}

// The pull requests the list shows as waiting, in its order: by repo name, then as GitHub listed them.
// After the review of `url`, the next one to show: the one after it, or the first when it was last.
function nextWaiting(url) {
  const settled = settledReviews();
  const listed = items().filter(
    (pr) => !settled[pr.url] && !isSnoozed(pr) && (!pr.isDraft || pr.assigned) && waitsForYou(pr),
  );
  const waiting = [...listed, ...inProgress().filter((p) => p.replied && !listed.some((pr) => pr.url === p.url))];
  // Assigned to you comes first, as in the list.
  const ordered = waiting
    .map((pr, i) => ({ pr, i }))
    .sort(
      (a, b) =>
        Number(Boolean(b.pr.assigned)) - Number(Boolean(a.pr.assigned)) ||
        base(a.pr.repo).localeCompare(base(b.pr.repo), undefined, { sensitivity: "base" }) ||
        a.i - b.i,
    )
    .map((e) => e.pr);
  const at = ordered.findIndex((pr) => pr.url === url);
  const rest = ordered.filter((pr) => pr.url !== url);
  if (!rest.length) return null;

  return at < 0 ? rest[0] : rest[at % rest.length];
}

function selectReview(url) {
  setShared("reviews.selected", url);
  setShared("reviews.selectedAt", Date.now());
  run("layout.select", { stack: "views", child: "reviews-view" });
}

function isRefreshing() {
  return (shared("reviews.refresh") ?? 0) > (shared("reviews.list")?.at ?? 0);
}
