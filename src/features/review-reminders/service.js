// The main-process half of "Review reminders": what the sidebar (client.js) can't do from the page.
//   - reads each project's worky.json and the GitHub repository its checkout pushes to,
//   - reads the branch checked out in a folder (threads' worktrees, project roots),
//   - reads Worky's working hours from VS Code's user settings,
//   - asks GitHub, through the GitHub CLI the user is signed into (`gh api graphql`), for the pull
//     requests waiting for their review and their own open ones: one query for all projects.
// The sidebar reaches it through T3 Code's own app protocol, like the update service:
// <app origin>/__t3code-extras/reviews/... is answered here, every other request goes to T3's
// handler unchanged.
//
// Nothing here may break T3 Code: a broken worky.json is that project's `error`, a gh failure is the
// answer's `status`, and anything unexpected falls through to T3's handler.
//
// GitHub's limits: one check a minute at most, for the repositories that are due (see "the check"):
// one gh call (one GraphQL query), and a second one only when some pull request's CI looks failing
// (see "the newest runs"). After a rate-limited answer, or when fewer
// than a fifth of the points (or ten checks' worth) are left, gh waits for GitHub's reset time.
//
// Runs inside T3 Code's main process (its source is injected with Function.prototype.toString), so
// it must be self-contained: everything comes in through `require` (Node's and Electron's), `config`
// ({ route }), `host` (globalThis: process, timers, Response), `createReviewRules` (rules.js) and
// `createPlainFiles` (src/plain-files.js).
//
// A project folder may come from anyone: its files are read with `plainFiles` only, and git gets no
// network (see `git`).
export function createReviewService(require, config, host, createReviewRules, createPlainFiles) {
  const { reviewConfig } = createReviewRules();
  const plainFiles = createPlainFiles(require);
  const childProcess = require("node:child_process");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const MINUTE_MS = 60 * 1000;
  const RATE_LIMIT_WAIT = { min: 60 * 1000, max: 60 * 60 * 1000 };
  const ERROR_WAIT_MS = 60 * 1000;
  const GH_TIMEOUT_MS = 30 * 1000;
  // T3 keeps a project per worktree folder too, so there can be many.
  const MAX_PROJECTS = 200;
  const MAX_PATHS = 500;
  // One query's budget. Measured with rateLimit(dryRun:true): a repository costs 1 point without
  // My PRs and 3 with them (about 2,100 and 6,100 nodes); 25 repositories with My PRs cost 63
  // points (71 while merged PRs were asked for too) and about 150,000 nodes (GitHub allows
  // 500,000). Before the polling fields were cut down it was 13 points and 19,300 nodes a repository.
  const MAX_REPOS = 25;
  const GH_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  const GIT_FOLDERS = ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"];
  const GIT_TIMEOUT_MS = 10 * 1000;
  const WORKY_FILE = "worky.json";
  const WORKY_MAX = 1024 * 1024;
  // git's own files: a config with thousands of branches is still far smaller.
  const GIT_FILE_MAX = 16 * 1024 * 1024;

  // ---------------------------------------------------------------- files
  const isAbsolutePath = (p) => typeof p === "string" && p.length > 1 && p.length < 4096 && path.isAbsolute(p);

  // A worky.json's text -> { config, json } | { config: null, json } (no review time) | { error }.
  // `name` is how the file is called in messages, `file` the path "Open file" opens (or null).
  function parseWorky(text, name, file) {
    let json;
    try {
      json = JSON.parse(text);
    } catch (error) {
      const message = String(error.message);
      const line =
        Number(/line (\d+)/.exec(message)?.[1]) ||
        (/position (\d+)/.test(message)
          ? text.slice(0, Number(/position (\d+)/.exec(message)[1])).split("\n").length
          : null);
      return {
        error: { message: line ? `${name} has an error on line ${line}` : `${name} is not valid JSON`, line, file },
      };
    }
    try {
      return { config: reviewConfig(json), json };
    } catch (error) {
      return { error: { message: `${name}: ${error.message}`, line: null, file } };
    }
  }

  // The working tree's worky.json: as parseWorky, or null when there is none. A link is followed inside the
  // project only, and "Open file" is offered for a plain file only (see openFile).
  function readWorky(root) {
    const file = path.join(root, WORKY_FILE);
    let toOpen = null;
    let text;
    try {
      toOpen = plainFiles.isPlain(file) ? file : null;
      text = plainFiles.read(file, { max: WORKY_MAX, inside: root });
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      const why = error.code === "NOT_PLAIN" ? error.message : `can't be read (${error.code ?? error.message})`;
      return { error: { message: `${WORKY_FILE} ${why}`, line: null, file: toOpen } };
    }
    return parseWorky(text, WORKY_FILE, toOpen);
  }

  const readGitFile = (file) => plainFiles.read(file, { max: GIT_FILE_MAX });

  // The branch the team's worky.json is on: origin/<baseBranch> when the working tree's worky.json
  // names one, otherwise the remote's default branch (origin/HEAD). Local refs only: nothing is
  // fetched. Null when git can't tell (no remote, no origin/HEAD, no git).
  async function baseRef(root, remote, baseBranch) {
    if (typeof baseBranch === "string" && isRefName(baseBranch) && isRefName(remote)) return `${remote}/${baseBranch}`;
    if (!isRefName(remote)) return null;
    const symbolic = await git(root, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]);
    if (symbolic) return isRefName(symbolic) ? symbolic : null;
    const parsed = await git(root, [
      "rev-parse",
      "--abbrev-ref",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${remote}/HEAD`,
    ]);
    return parsed && isRefName(parsed) ? parsed : null;
  }

  // The project's review settings: the working tree's worky.json when it has reviewTimeHours,
  // otherwise the one on the remote's base branch (`git cat-file blob <ref>:worky.json`), so a checkout of
  // an older branch still follows the team's rules. Any git failure means "no settings there".
  //   { config, source } | { error } | null (no review time anywhere)
  async function projectWorky(root) {
    const local = readWorky(root);
    if (local?.error) return local;
    if (local?.config) return { config: local.config, source: "working tree" };
    const remote = repositoryOf(root).remote ?? null;
    if (!remote) return null;
    const ref = await baseRef(root, remote, local?.json?.baseBranch);
    if (!ref || !isRefName(ref)) return null;
    // Not `git show`: for a commit or a tag in the file's place it can start the project's programs.
    const text = await git(root, ["cat-file", "blob", `${ref}:${WORKY_FILE}`]);
    if (text === null) return null;
    const base = parseWorky(text, `${WORKY_FILE} on ${ref}`, null);
    if (base.error) return base;
    return base.config ? { config: base.config, source: ref } : null;
  }

  // The folder git keeps a checkout's data in: <dir>/.git, or the one a worktree's .git file names.
  function gitDir(dir) {
    const dotGit = path.join(dir, ".git");
    let stat;
    try {
      stat = fs.statSync(dotGit);
    } catch {
      return null;
    }
    if (stat.isDirectory()) return dotGit;
    try {
      const target = /^gitdir:\s*(.+)$/m.exec(readGitFile(dotGit))?.[1]?.trim();
      return target ? path.resolve(dir, target) : null;
    } catch {
      return null;
    }
  }

  // The branch checked out in `dir`, or null (no checkout, detached HEAD).
  function branchAt(dir) {
    const git = gitDir(dir);
    if (!git) return null;
    try {
      return /^ref:\s*refs\/heads\/(.+)$/m.exec(readGitFile(path.join(git, "HEAD")))?.[1]?.trim() ?? null;
    } catch {
      return null;
    }
  }

  // A remote or ref name safe to pass to git as an argument: never an option ("-..."), no ":".
  const isRefName = (name) => typeof name === "string" && /^[\w.][\w./-]*$/.test(name) && !name.includes("..");

  // "owner/name" from a GitHub remote URL, or null.
  function githubRepo(url) {
    const match =
      /^(?:git@|ssh:\/\/git@|https?:\/\/(?:[^@/]+@)?|git:\/\/)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
        String(url).trim(),
      );
    return match ? `${match[1]}/${match[2]}` : null;
  }

  // The GitHub repository of the checkout at `root`: origin's, or else the first GitHub remote's.
  function repositoryOf(root) {
    const git = gitDir(root);
    if (!git) return { error: "not a git checkout" };
    let common = git;
    try {
      common = path.resolve(git, readGitFile(path.join(git, "commondir")).trim());
    } catch {
      // not a linked worktree
    }
    let text;
    try {
      text = readGitFile(path.join(common, "config"));
    } catch {
      return { error: "its git settings can't be read" };
    }
    const remotes = [];
    let current = null;
    for (const line of text.split(/\r?\n/)) {
      const section = /^\s*\[\s*remote\s+"([^"]+)"\s*\]/.exec(line);
      if (section) current = section[1];
      else if (/^\s*\[/.test(line)) current = null;
      else if (current) {
        const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line)?.[1];
        if (url) remotes.push({ name: current, url });
      }
    }
    const ordered = [...remotes.filter((r) => r.name === "origin"), ...remotes.filter((r) => r.name !== "origin")];
    // A linked worktree (its .git is a file pointing into the main checkout's).
    const worktree = git !== path.join(root, ".git");
    // A remote name goes into git's arguments (<remote>/HEAD): plain names only.
    for (const remote of ordered.filter((r) => isRefName(r.name))) {
      const repo = githubRepo(remote.url);
      if (repo) return { repo, remote: remote.name, worktree };
    }
    return { error: "it has no GitHub remote", worktree };
  }

  // VS Code's settings.json is JSONC: comments and trailing commas are allowed.
  function parseJsonc(text) {
    let out = "";
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '"') {
        let j = i + 1;
        while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
        out += text.slice(i, j + 1);
        i = j + 1;
      } else if (c === "/" && text[i + 1] === "/") {
        while (i < text.length && text[i] !== "\n") i++;
      } else if (c === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        i = end < 0 ? text.length : end + 2;
      } else {
        out += c;
        i++;
      }
    }
    // Trailing commas, outside strings.
    let clean = "";
    for (let j = 0; j < out.length; j++) {
      const c = out[j];
      if (c === '"') {
        let k = j + 1;
        while (k < out.length && out[k] !== '"') k += out[k] === "\\" ? 2 : 1;
        clean += out.slice(j, k + 1);
        j = k;
      } else if (c === "," && /^\s*[}\]]/.test(out.slice(j + 1, j + 200))) continue;
      else clean += c;
    }
    return JSON.parse(clean);
  }

  // VS Code's user settings, then VS Code Insiders' and Cursor's: the first with Worky's settings counts.
  const vscodeSettingsFiles = () =>
    host.process.env.T3CODE_EXTRAS_VSCODE_SETTINGS
      ? host.process.env.T3CODE_EXTRAS_VSCODE_SETTINGS.split(":")
      : ["Code", "Code - Insiders", "Cursor"].map((app) =>
          path.join(os.homedir(), "Library", "Application Support", app, "User", "settings.json"),
        );

  // Worky's working hours from VS Code: { workingHours?, timeZone?, found, file, error }.
  function workyHours() {
    let error = null;
    for (const file of vscodeSettingsFiles()) {
      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      try {
        const settings = parseJsonc(text);
        const workingHours = settings?.["worky.reviews.workingHours"];
        const timeZone = settings?.["worky.reviews.timeZone"];
        if (workingHours !== undefined || timeZone !== undefined)
          return { found: true, workingHours, timeZone, file, error: null };
      } catch {
        error ??= `${path.basename(path.dirname(path.dirname(file)))}'s settings.json can't be read; using the default hours`;
      }
    }
    return { found: false, file: null, error };
  }

  // ---------------------------------------------------------------- gh
  function findGh() {
    // As in the update service: PATH first, then the usual install folders (tests replace those with
    // T3CODE_EXTRAS_GH_FOLDERS, so a real gh is never found). Relative PATH entries are never used.
    const usual = host.process.env.T3CODE_EXTRAS_GH_FOLDERS?.split(":") ?? GH_FOLDERS;
    const folders = [...String(host.process.env.PATH || "").split(":"), ...usual].filter((f) => path.isAbsolute(f));
    for (const folder of folders) {
      const file = path.join(folder, "gh");
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
    return null;
  }

  function findTool(name, folders) {
    const all = [...String(host.process.env.PATH || "").split(":"), ...folders].filter((f) => path.isAbsolute(f));
    for (const folder of all) {
      const file = path.join(folder, name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
    return null;
  }

  // git's output (trimmed for one-line answers), or null when it fails. Never prompts, never locks, never
  // contacts a remote: in a partial clone `git cat-file` would get a missing file by itself, with the SSH command
  // and other programs the project's git settings name, and this runs without a click.
  async function git(cwd, args) {
    const file = findTool("git", host.process.env.T3CODE_EXTRAS_GIT_FOLDERS?.split(":") ?? GIT_FOLDERS);
    if (!file) return null;
    const result = await new Promise((resolve) => {
      try {
        childProcess.execFile(
          file,
          ["-C", cwd, ...args],
          {
            timeout: GIT_TIMEOUT_MS,
            maxBuffer: 1024 * 1024,
            env: {
              ...host.process.env,
              GIT_TERMINAL_PROMPT: "0",
              GIT_OPTIONAL_LOCKS: "0",
              GIT_NO_LAZY_FETCH: "1",
              GIT_ALLOW_PROTOCOL: "", // no protocol at all: for a git that doesn't know the line above
            },
          },
          (error, stdout) => resolve(error ? null : String(stdout ?? "")),
        );
      } catch {
        resolve(null);
      }
    });
    if (result === null) return null;
    return args[0] === "cat-file" ? result : result.trim() || null;
  }

  function run(file, args) {
    return new Promise((resolve) => {
      childProcess.execFile(
        file,
        args,
        {
          timeout: GH_TIMEOUT_MS,
          maxBuffer: 32 * 1024 * 1024,
          env: { ...host.process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
        },
        (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }),
      );
    });
  }

  // `gh api -i` prints the status line and headers, a blank line, then the body.
  function parseResponse(stdout) {
    const text = stdout.replace(/\r\n/g, "\n");
    const statusLine = /^HTTP\/[\d.]+ (\d{3})/.exec(text);
    if (!statusLine) return { status: null, headers: {}, body: text.trim() };
    const split = text.indexOf("\n\n");
    const head = split < 0 ? text : text.slice(0, split);
    const headers = {};
    for (const line of head.split("\n").slice(1)) {
      const at = line.indexOf(":");
      if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
    }
    return { status: Number(statusLine[1]), headers, body: split < 0 ? "" : text.slice(split + 2).trim() };
  }

  function rateLimitWait(headers, now) {
    const retryAfter = Number(headers["retry-after"]);
    const reset = Number(headers["x-ratelimit-reset"]) * 1000;
    const wait = retryAfter > 0 ? retryAfter * 1000 : reset > now ? reset - now : RATE_LIMIT_WAIT.min;
    return Math.min(RATE_LIMIT_WAIT.max, Math.max(RATE_LIMIT_WAIT.min, wait));
  }

  const notSignedIn = (text) =>
    /gh auth login|not logged in|no oauth token|authentication required|HTTP 401|Bad credentials/i.test(text);

  // ---------------------------------------------------------------- the query
  const PR_FIELDS = `id number title url isDraft createdAt updatedAt headRefName isCrossRepository
    author{login} repository{nameWithOwner} labels(first:20){nodes{name color}}
    reviewRequests(first:20){nodes{requestedReviewer{__typename ...on User{login} ...on Team{slug}}}}
    timelineItems(last:30,itemTypes:[REVIEW_REQUESTED_EVENT,READY_FOR_REVIEW_EVENT]){nodes{__typename
      ...on ReviewRequestedEvent{createdAt requestedReviewer{__typename ...on User{login} ...on Team{slug}}}
      ...on ReadyForReviewEvent{createdAt}}}`;
  // Polling keeps the user's own pull requests light. GitHub's cost counts every nested connection
  // once per parent, so there are no nested lists under the pull requests: review threads only say
  // whether they are resolved (the count of open ones), inline comments show up through their
  // review (every inline comment belongs to one), and CI comes as counts by state (the checks
  // themselves only for pull requests that look failing: CHECK_FIELDS). The comments
  // themselves are asked for only when they are sent to a thread (THREAD_FIELDS). Merged and
  // closed pull requests are never asked for.
  const MINE_FIELDS = `${PR_FIELDS} reviewDecision mergeable
    latestReviews(first:10){nodes{author{login} state submittedAt}}
    reviews(last:15){nodes{author{login} state submittedAt body url}}
    comments(last:15){nodes{author{login} createdAt body url}}
    reviewThreads(last:50){nodes{isResolved}}
    commits(last:1){nodes{commit{statusCheckRollup{state contexts{totalCount
      checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}`;
  // A page of a pull request's checks, for "the newest runs". Measured: 1 point for 1 to 50 pull
  // requests in one query (about 0.7 s for 1, 5 s for 50 with 2,100 checks).
  const CHECK_FIELDS = `commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100,after:AFTER){
    pageInfo{hasNextPage endCursor} nodes{__typename
      ...on CheckRun{databaseId name status conclusion checkSuite{databaseId createdAt app{databaseId}
        workflowRun{runNumber event workflow{databaseId}}}}
      ...on StatusContext{context state}}}}}}}`;
  const CHECK_PRS = 40;
  const CHECK_CALLS = 5;
  // Everything a review left, for "Send review comments to thread".
  const THREAD_FIELDS = `comments(last:50){nodes{author{login} createdAt body url}}
    reviews(last:30){nodes{author{login} state submittedAt body url}}
    reviewThreads(last:60){nodes{isResolved path line comments(last:30){nodes{author{login} createdAt body url}}}}`;

  // One GraphQL query for every repository: per repository the review requests (review-requested
  // includes team requests; drafts are left out), and with `mine` the user's open pull requests
  // (merged and closed ones are never listed). One search each, so a repository gh can't see fails
  // alone.
  // `repos`: [{ repo, mine }] (mine: also the user's own pull requests).
  function buildQuery(repos) {
    const variables = {};
    const fields = [];
    const declare = [];
    repos.forEach(({ repo, mine }, i) => {
      const add = (alias, query, fragment, first) => {
        variables[alias] = query;
        declare.push(`$${alias}:String!`);
        fields.push(
          `${alias}:search(query:$${alias},type:ISSUE,first:${first}){nodes{...on PullRequest{${fragment}}}}`,
        );
      };
      add(`r${i}`, `repo:${repo} is:pr is:open draft:false review-requested:@me`, PR_FIELDS, 30);
      if (mine) {
        add(`m${i}`, `repo:${repo} is:pr is:open draft:false author:@me`, MINE_FIELDS, 20);
      }
    });
    const query = `query(${declare.join(",")}){viewer{login} rateLimit{limit remaining resetAt cost} ${fields.join(" ")}}`;
    return { query, variables };
  }

  const text = (value, max = 4000) => (typeof value === "string" ? value.slice(0, max) : "");

  // GitHub's label color is six hex digits without a "#"; anything else is no color.
  const labelColor = (value) => (typeof value === "string" && /^[0-9a-f]{6}$/i.test(value) ? value : null);

  // GitHub's pull request -> what the sidebar needs (see rules.js).
  function normalize(node, mine) {
    if (!node || typeof node.number !== "number") return null;
    const labels = (node.labels?.nodes ?? [])
      .map((l) => ({ name: text(l?.name, 100), color: labelColor(l?.color) }))
      .filter((l) => l.name);
    const login = (actor) => (typeof actor?.login === "string" ? actor.login : null);
    const reviewer = (r) =>
      r?.__typename === "User" ? { login: login(r) } : r?.__typename === "Team" ? { team: r.slug } : {};
    const requests = (node.reviewRequests?.nodes ?? []).map((n) => reviewer(n?.requestedReviewer));
    const pr = {
      id: String(node.id ?? ""),
      number: node.number,
      title: text(node.title, 500),
      url: text(node.url, 500),
      repo: text(node.repository?.nameWithOwner, 200),
      author: login(node.author) ?? "ghost",
      isDraft: node.isDraft === true,
      createdAt: node.createdAt ?? null,
      updatedAt: node.updatedAt ?? null,
      headRefName: text(node.headRefName, 300),
      crossRepository: node.isCrossRepository === true,
      labels: labels.map((l) => l.name),
      // Next to the names, in their order: the names alone are what the review-time rules match.
      labelColors: labels.map((l) => l.color),
      requested: requests.filter((r) => r.login),
      requestedTeams: requests.filter((r) => r.team).map((r) => r.team),
      events: (node.timelineItems?.nodes ?? []).flatMap((e) =>
        e?.__typename === "ReviewRequestedEvent"
          ? [{ type: "requested", at: e.createdAt, ...reviewer(e.requestedReviewer) }]
          : e?.__typename === "ReadyForReviewEvent"
            ? [{ type: "ready", at: e.createdAt }]
            : [],
      ),
    };
    if (!mine) return pr;
    const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup ?? null;
    const counts = (list, failing) =>
      (Array.isArray(list) ? list : []).reduce(
        (n, c) => n + (failing.includes(c?.state) ? Number(c.count) || 0 : 0),
        0,
      );
    const failed =
      counts(rollup?.contexts?.checkRunCountsByState, FAILED_RUNS) +
      counts(rollup?.contexts?.statusContextCountsByState, FAILED_STATUSES);
    const state = rollup?.state ?? null;
    return {
      ...pr,
      reviewDecision: node.reviewDecision ?? null,
      mergeable: node.mergeable ?? null,
      latestReviews: (node.latestReviews?.nodes ?? [])
        .map((r) => ({ author: login(r?.author), state: r?.state, at: r?.submittedAt }))
        .filter((r) => r.author),
      comments: commentsOf(node),
      openThreads: (node.reviewThreads?.nodes ?? []).filter((t) => t && t.isResolved === false).length,
      // These counts include runs that were replaced since. Failing ones are counted again
      // (newestRuns); for the others the number of checks isn't known, so none is given.
      ci: { state, failed, total: looksFailing(state) ? (rollup?.contexts?.totalCount ?? 0) : 0 },
    };
  }

  // ---------------------------------------------------------------- the newest runs
  // GitHub's rollup (its state and its counts) also has the runs that were replaced: with
  // cancel-in-progress, a cancelled run keeps it at FAILURE after the next run passed. GitHub's own
  // pages leave those out: of each workflow and event only the newest run counts, with every job in
  // it. Not the newest of each job by name: a run cancelled early leaves jobs the next run never
  // has ("test (${{ matrix.os }})").
  const FAILED_RUNS = ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];
  const FAILED_STATUSES = ["FAILURE", "ERROR"];
  const PASSED = ["SUCCESS", "NEUTRAL", "SKIPPED"];
  const looksFailing = (state) => state === "FAILURE" || state === "ERROR";

  // Is suite `a` newer than `b` (of the same workflow and event, or of the same app)? Never by when
  // a run started: a queued one hasn't, and of two made in the same second either may start first.
  function newerSuite(a, b) {
    const order = (s) => [s.workflowRun?.runNumber ?? 0, Date.parse(s.createdAt ?? "") || 0, s.databaseId ?? 0];
    const [x, y] = [order(a), order(b)];
    const i = x.findIndex((value, at) => value !== y[at]);
    return i >= 0 && x[i] > y[i];
  }

  // A commit's checks (CHECK_FIELDS) -> { state, failed, total } of the ones GitHub's page counts.
  function ciOf(contexts) {
    const statuses = new Map();
    const groups = new Map(); // workflow and event, or an app's check -> { suite, runs }
    for (const c of contexts) {
      if (c?.__typename === "StatusContext") statuses.set(c.context, c.state);
      if (c?.__typename !== "CheckRun") continue;
      const suite = c.checkSuite ?? {};
      const run = suite.workflowRun;
      const app = suite.app?.databaseId ?? null;
      // An app without workflows has no run that belongs together: its newest check of each name.
      const key = JSON.stringify(run ? [app, run.workflow?.databaseId ?? null, run.event ?? null] : [app, c.name]);
      const group = groups.get(key);
      if (!group || newerSuite(suite, group.suite)) groups.set(key, { suite, runs: new Map([[c.databaseId, c]]) });
      else if (!newerSuite(group.suite, suite)) {
        if (run) group.runs.set(c.databaseId, c);
        else if (c.databaseId > Math.max(...group.runs.keys())) group.runs = new Map([[c.databaseId, c]]);
      }
    }
    const runs = [...groups.values()].flatMap((g) => [...g.runs.values()]);
    const states = [
      ...runs.map((c) => (c.status === "COMPLETED" ? c.conclusion : "PENDING")),
      ...[...statuses.values()].map((s) => (FAILED_STATUSES.includes(s) ? "FAILURE" : s)),
    ];
    const failed = states.filter((s) => FAILED_RUNS.includes(s)).length;
    const passed = states.every((s) => PASSED.includes(s));
    return { state: failed ? "FAILURE" : passed ? "SUCCESS" : "PENDING", failed, total: states.length };
  }

  // Counts the CI of the pull requests that look failing again, from the newest runs only: one query
  // for all of them, and another only for those with more than 100 checks (or past CHECK_PRS). One
  // that can't be read, or has more checks than CHECK_CALLS pages, keeps the rollup's counts.
  // Asked on every check, although it is often the same: a rerun changes neither the pull request's
  // updatedAt nor, when it ends the same way, the counts.
  // -> the last answer's { rate, limited (ms to wait) }.
  async function newestRuns(gh, prs, now) {
    const queue = prs.map((pr) => ({ pr, after: null, oid: null, contexts: [] }));
    let seen = {};
    for (let i = 0; i < CHECK_CALLS && queue.length; i++) {
      const page = queue.splice(0, CHECK_PRS);
      const variables = {};
      const fields = page.map(({ pr, after }, n) => {
        variables[`p${n}`] = pr.id;
        if (after) variables[`c${n}`] = after;
        return `p${n}:node(id:$p${n}){...on PullRequest{${CHECK_FIELDS.replace("AFTER", after ? `$c${n}` : "null")}}}`;
      });
      const declare = Object.keys(variables).map((name) => `$${name}:${name[0] === "p" ? "ID" : "String"}!`);
      const query = `query(${declare.join(",")}){rateLimit{limit remaining resetAt cost} ${fields.join(" ")}}`;
      const { data, limited } = await graphql(gh, query, variables, now);
      if (limited) return { ...seen, limited };
      if (!data) return seen;
      seen = { rate: data.rateLimit };
      page.forEach((item, n) => {
        const commit = data[`p${n}`]?.commits?.nodes?.[0]?.commit;
        const contexts = commit?.statusCheckRollup?.contexts;
        // Not readable, or pushed to between two pages: the next check gets it.
        if (!Array.isArray(contexts?.nodes) || (item.oid && item.oid !== commit.oid)) return;
        item.contexts.push(...contexts.nodes);
        if (!contexts.pageInfo?.hasNextPage) item.pr.ci = ciOf(item.contexts);
        else queue.push({ ...item, oid: commit.oid, after: contexts.pageInfo.endCursor });
      });
    }
    return seen;
  }

  // A pull request's comments, oldest first: its conversation, its reviews (a review with inline
  // comments counts once, as "left review comments" when it has no text of its own) and, when they
  // were asked for (THREAD_FIELDS), the comments of its open review threads.
  function commentsOf(node) {
    const login = (actor) => (typeof actor?.login === "string" ? actor.login : null);
    const time = (iso) => {
      const t = Date.parse(iso ?? "");
      return Number.isFinite(t) ? t : 0;
    };
    return [
      ...(node.comments?.nodes ?? []).map((c) => ({
        author: login(c?.author),
        at: c?.createdAt,
        body: text(c?.body),
        url: text(c?.url, 500),
        review: false,
      })),
      ...(node.reviews?.nodes ?? [])
        .filter((r) => text(r?.body).trim() !== "" || r?.state === "COMMENTED" || r?.state === "CHANGES_REQUESTED")
        .map((r) => ({
          author: login(r?.author),
          at: r?.submittedAt,
          body: text(r?.body).trim() || "left review comments",
          url: text(r?.url, 500),
          review: true,
          state: r?.state,
          summary: text(r?.body).trim() === "",
        })),
      ...(node.reviewThreads?.nodes ?? [])
        .filter((t) => t && !t.isResolved)
        .flatMap((t) =>
          (t.comments?.nodes ?? []).map((c) => ({
            author: login(c?.author),
            at: c?.createdAt,
            body: text(c?.body),
            url: text(c?.url, 500),
            path: text(t.path, 500) || null,
            line: typeof t.line === "number" ? t.line : null,
            review: true,
            inline: true,
          })),
        ),
    ]
      .filter((c) => c.author)
      .sort((a, b) => time(a.at) - time(b.at));
  }

  // ---------------------------------------------------------------- the check
  // How often each repository is asked, and when.
  //
  // The sidebar calls `check` on a shared one-minute tick (and on focus, ⟳ and Retry). Each project
  // has an interval: its own from Labs, or its group's default (with review time: 5 min, other: 15).
  // A repository's interval is the shortest of its enabled projects'. A tick asks GitHub only when
  // some repository is due, and then also takes every repository that falls due within the next
  // quarter of its own interval (at least a minute), so the cadences line up: a 5-minute and a
  // 15-minute project share calls. All repositories taken go into ONE gh call with ONE query (then
  // newestRuns' for the pull requests that look failing); past
  // the query budget (MAX_REPOS) the most overdue go first and the rest wait for the next tick.
  // Never more than one check a minute (FLOOR_MS), whatever the windows ask.
  const FLOOR_MS = 60 * 1000;
  const SLACK_MS = 5 * 1000;
  const LOOKAHEAD = 0.25;
  const SHORT_PAUSE_MS = 2 * 60 * 1000;
  // A project's git facts (remote, worky.json, default branch) are kept 5 minutes, or until its
  // worky.json changes; at most GIT_LANES projects are looked up at a time.
  const PROJECT_CACHE_MS = 5 * 60 * 1000;
  const GIT_LANES = 4;
  const clock = () => (typeof host.now === "function" ? host.now() : Date.now());
  const DEFAULTS = { timedMinutes: 5, otherMinutes: 15, others: true, mine: true };
  const minutesOf = (value, fallback) => (Number.isInteger(value) && value >= 1 && value <= 120 ? value : fallback);

  // Per repository: { at (when the call that answered started), data: { requests, mine, mineFetched }, error }.
  const repos = new Map();
  // The projects of the last check (for Labs and open-file).
  let lastProjects = [];
  let checking = null;
  let lastCallAt = -Infinity;
  let calls = 0;
  let last = { status: "idle", error: null, viewer: null };
  let pause = { until: 0, reason: null, error: null };
  const projectCache = new Map(); // root -> { at, worky, defaultBranch }

  // The remote's default branch (origin/HEAD as last fetched), or null.
  async function defaultBranchOf(root, remote) {
    const ref = await git(root, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]);
    return ref && ref.startsWith(`${remote}/`) ? ref.slice(remote.length + 1) : null;
  }

  const workyStamp = (root) => {
    try {
      const stat = fs.statSync(path.join(root, WORKY_FILE));
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return "none";
    }
  };
  async function projectFacts(root) {
    const hit = projectCache.get(root);
    const stamp = workyStamp(root);
    if (hit && clock() - hit.at < PROJECT_CACHE_MS && hit.stamp === stamp) return hit;
    const remote = repositoryOf(root);
    const [worky, defaultBranch] = await Promise.all([
      projectWorky(root).catch(() => null),
      remote.remote ? defaultBranchOf(root, remote.remote).catch(() => null) : null,
    ]);
    const facts = { at: clock(), stamp, remote, worky, defaultBranch };
    if (projectCache.size > 2 * MAX_PROJECTS) projectCache.clear();
    projectCache.set(root, facts);
    return facts;
  }

  // T3's projects -> the ones on GitHub, with their review time and settings applied:
  //   { key, root, title, repo, config, source, timed, error, defaultBranch,
  //     enabled, intervalMinutes, intervalCustom, mine }
  async function projectsFrom(list, defaults, repoSettings) {
    const d = { ...DEFAULTS, ...(defaults && typeof defaults === "object" ? defaults : {}) };
    const timedDefault = minutesOf(d.timedMinutes, DEFAULTS.timedMinutes);
    const otherDefault = minutesOf(d.otherMinutes, DEFAULTS.otherMinutes);
    const seen = new Set();
    const items = [];
    for (const item of Array.isArray(list) ? list.slice(0, MAX_PROJECTS) : []) {
      const root = item?.root;
      if (!isAbsolutePath(root) || seen.has(root)) continue;
      seen.add(root);
      items.push(item);
    }
    // At most GIT_LANES at a time (each may run a few git processes).
    const facts = new Array(items.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(GIT_LANES, items.length) }, async () => {
        while (next < items.length) {
          const i = next++;
          facts[i] = await projectFacts(items[i].root);
        }
      }),
    );
    // GitHub names are case-insensitive: every project of a repository gets the first spelling.
    const spelling = new Map();
    const sameRepo = (repo) => {
      if (!repo) return null;
      const key = repo.toLowerCase();
      if (!spelling.has(key)) spelling.set(key, repo);
      return spelling.get(key);
    };
    const settingsOf = new Map(
      Object.entries(repoSettings && typeof repoSettings === "object" ? repoSettings : {}).map(([repo, value]) => [
        repo.toLowerCase(),
        value,
      ]),
    );
    const resolved = items.map((item, i) => {
      // T3's own idea of the repository ("github.com/owner/name") first, else the git remote.
      const identity = /^github\.com\/([\w.-]+\/[\w.-]+)$/i.exec(String(item.identity ?? ""))?.[1] ?? null;
      const remote = identity ? { ...facts[i].remote, repo: identity, error: undefined } : facts[i].remote;
      return { remote, repo: sameRepo(remote.repo ?? null) };
    });
    // A repository has review time when one of its projects has (its worktree projects may be on
    // branches without a worky.json): its defaults are the "with review time" ones.
    const timedRepos = new Set(
      resolved.filter((r, i) => r.repo && facts[i].worky?.config).map((r) => r.repo.toLowerCase()),
    );
    const projects = [];
    for (const [i, item] of items.entries()) {
      const { worky, defaultBranch } = facts[i];
      const { remote, repo } = resolved[i];
      const timed = Boolean(worky?.config);
      const repoTimed = timed || (repo !== null && timedRepos.has(repo.toLowerCase()));
      // Without a GitHub remote only a project that asks for review time is shown (with why not).
      if (remote.error && !timed && !worky?.error) continue;
      // A repository's settings from Labs (every T3 project of it shares them), else the project's own.
      const byRepo = repo ? settingsOf.get(repo.toLowerCase()) : null;
      const own =
        byRepo && typeof byRepo === "object"
          ? byRepo
          : item.settings && typeof item.settings === "object"
            ? item.settings
            : {};
      const custom = Number.isInteger(own.intervalMinutes) && own.intervalMinutes >= 1 && own.intervalMinutes <= 120;
      const project = {
        key: String(item.key ?? item.root),
        root: item.root,
        title: typeof item.title === "string" ? item.title.slice(0, 200) : null,
        repo,
        worktree: Boolean(remote.worktree),
        config: worky?.config ?? null,
        source: worky?.source ?? null,
        timed,
        repoTimed,
        error: worky?.error ?? null,
        defaultBranch,
        enabled: typeof own.enabled === "boolean" ? own.enabled : repoTimed || d.others !== false,
        intervalMinutes: custom ? own.intervalMinutes : repoTimed ? timedDefault : otherDefault,
        intervalCustom: custom,
        mine: typeof own.mine === "boolean" ? own.mine : d.mine !== false,
      };
      if (!project.error && remote.error)
        project.error = {
          message: `This project's repository isn't on GitHub: ${remote.error}`,
          line: null,
          file: null,
        };
      projects.push(project);
    }
    return projects;
  }

  function branches(paths) {
    const out = {};
    for (const p of Array.isArray(paths) ? paths.slice(0, MAX_PATHS) : []) if (isAbsolutePath(p)) out[p] = branchAt(p);
    return out;
  }

  // What each enabled repository wants: { repo -> { interval (ms), mine } }.
  function wantedRepos(projects) {
    const wanted = new Map();
    for (const p of projects) {
      if (!p.enabled || !p.repo || p.error) continue;
      const w = wanted.get(p.repo) ?? { repo: p.repo, interval: Infinity, mine: false };
      w.interval = Math.min(w.interval, p.intervalMinutes * MINUTE_MS);
      w.mine ||= p.mine;
      wanted.set(p.repo, w);
    }
    return wanted;
  }

  // The repositories this check asks for, most overdue first, within the query budget.
  //   reason "tick": only when one is due, then also those due within the look-ahead;
  //   "focus": those at least half their interval old; "force": every one older than the floor.
  function selectRepos(wanted, reason, now) {
    const list = [...wanted.values()].map((w) => {
      const state = repos.get(w.repo);
      // Never asked, or My PRs turned on since: due now.
      const age = !state || (w.mine && !state.data?.mineFetched) ? Infinity : now - state.at;
      return { ...w, age, ratio: age / w.interval };
    });
    let chosen;
    if (reason === "tick") {
      if (!list.some((r) => r.age >= r.interval - SLACK_MS)) return [];
      chosen = list.filter((r) => r.age + Math.max(LOOKAHEAD * r.interval, MINUTE_MS) >= r.interval);
    } else if (reason === "focus")
      // Back after a while away: the ones at least half way to being due (so a quick look at
      // another window doesn't ask for everything).
      chosen = list.filter((r) => r.age >= Math.max(FLOOR_MS - SLACK_MS, r.interval / 2));
    else chosen = list.filter((r) => r.age >= FLOOR_MS - SLACK_MS);
    return chosen.sort((a, b) => b.ratio - a.ratio).slice(0, MAX_REPOS);
  }

  // One `gh api graphql` call -> { data (null without one), errors, limited (ms to wait, or 0),
  // response, result }.
  async function graphql(gh, query, variables, now) {
    const args = ["api", "graphql", "-i", "-f", `query=${query}`];
    for (const [name, value] of Object.entries(variables)) args.push("-f", `${name}=${value}`);
    calls++;
    const result = await run(gh, args);
    const response = parseResponse(result.stdout);
    let body = null;
    try {
      body = response.body ? JSON.parse(response.body) : null;
    } catch {
      body = null;
    }
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    const limited =
      response.status === 429 ||
      errors.some((e) => e?.type === "RATE_LIMITED") ||
      (response.status === 403 &&
        (response.headers["x-ratelimit-remaining"] === "0" || response.headers["retry-after"]));
    return {
      data: body?.data ?? null,
      errors,
      limited: limited ? rateLimitWait(response.headers, now) : 0,
      response,
      result,
    };
  }

  async function askGitHub(selected, now) {
    const gh = findGh();
    if (!gh) return { status: "missing", error: "The GitHub CLI (gh) isn't installed." };
    const { query, variables } = buildQuery(selected);
    const { data, errors, limited, response, result } = await graphql(gh, query, variables, now);
    if (limited) return { status: "limited", wait: limited, error: "GitHub's rate limit is used up" };
    if (notSignedIn(`${result.stderr}\n${response.status === 401 ? "HTTP 401" : ""}`))
      return { status: "auth", error: "The GitHub CLI isn't signed in." };
    if (!data) {
      const line = (result.stderr || errors[0]?.message || result.error?.message || "no answer")
        .trim()
        .split("\n")
        .at(-1);
      return {
        status: "error",
        error: String(line)
          .replace(/^gh:\s*/, "")
          .slice(0, 300),
      };
    }
    // Errors of single searches (a repository gh can't see) belong to that repository.
    const repoErrors = {};
    for (const error of errors) {
      const alias = Array.isArray(error?.path) ? error.path[0] : null;
      const index = /^[rm](\d+)$/.exec(String(alias))?.[1];
      if (index !== undefined && selected[Number(index)])
        repoErrors[selected[Number(index)].repo] ??= text(error.message, 300) || "GitHub can't search it";
    }
    const byRepo = {};
    selected.forEach(({ repo, mine }, i) => {
      const nodes = (alias) => data[alias]?.nodes ?? [];
      byRepo[repo] = {
        requests: nodes(`r${i}`)
          .map((n) => normalize(n, false))
          .filter(Boolean),
        mine: mine
          ? nodes(`m${i}`)
              .map((n) => normalize(n, true))
              .filter(Boolean)
          : [],
        mineFetched: mine,
      };
    });
    const failing = Object.values(byRepo).flatMap((r) => r.mine.filter((pr) => pr.id && looksFailing(pr.ci.state)));
    // Whatever goes wrong there, the list itself is fine.
    const runs = failing.length ? await newestRuns(gh, failing, now).catch(() => ({})) : {};
    // Close to the limit (under a fifth of it, or under ten checks like this one): wait for the
    // reset rather than use up what other gh users on this account need.
    const rate = { ...data.rateLimit, ...runs.rate, cost: data.rateLimit?.cost };
    const [limit, remaining, cost] = [Number(rate.limit), Number(rate.remaining), Number(rate.cost) || 1];
    const resetAt = Date.parse(rate.resetAt ?? "");
    const low = Number.isFinite(remaining) && (remaining < 0.2 * (Number(limit) || 5000) || remaining < 10 * cost);
    const nearLimit =
      runs.limited ||
      (low && resetAt > now ? Math.min(RATE_LIMIT_WAIT.max, Math.max(RATE_LIMIT_WAIT.min, resetAt - now)) : 0);
    return { status: "ok", viewer: data.viewer?.login ?? null, byRepo, repoErrors, nearLimit };
  }

  // One call for the selected repositories; every window waiting meanwhile shares it.
  function call(selected, now) {
    checking ??= (async () => {
      lastCallAt = now;
      const github = await askGitHub(selected, now).catch((error) => ({
        status: "error",
        error: String(error?.message ?? error),
      }));
      const at = clock();
      if (github.status === "ok") {
        for (const { repo } of selected)
          repos.set(repo, { at: now, data: github.byRepo[repo], error: github.repoErrors[repo] ?? null });
        last = { status: "ok", error: null, viewer: github.viewer ?? last.viewer };
        pause = github.nearLimit
          ? { until: at + github.nearLimit, reason: "limited", error: "Close to GitHub's rate limit" }
          : { until: 0, reason: null, error: null };
      } else {
        // Keep what was known; the status says why it is old.
        last = { ...last, status: github.status, error: github.error ?? null };
        const wait =
          github.status === "limited" ? github.wait : github.status === "error" ? ERROR_WAIT_MS : SHORT_PAUSE_MS;
        pause = { until: at + wait, reason: github.status, error: github.error ?? null };
      }
    })().finally(() => (checking = null));
    return checking;
  }

  // The answer for the sidebar. `request`:
  //   { projects: [{ key, root, title, settings: { enabled, intervalMinutes, mine } }],
  //     defaults: { timedMinutes, otherMinutes, others, mine },
  //     repoSettings: { "owner/name": { enabled, intervalMinutes, mine } }, paths: [...],
  //     reason: "tick" | "focus" | "force" }
  async function check(request) {
    const now = clock();
    const projects = await projectsFrom(request?.projects, request?.defaults, request?.repoSettings);
    lastProjects = projects;
    const wanted = wantedRepos(projects);
    const reason = ["focus", "force"].includes(request?.reason) ? request.reason : "tick";
    if (checking) await checking;
    else if (wanted.size) {
      // A pause holds timed and focus checks; ⟳ / Retry go through, except while rate limited.
      const paused = pause.until > now && (reason !== "force" || pause.reason === "limited");
      const selected = now - lastCallAt >= FLOOR_MS - SLACK_MS && !paused ? selectRepos(wanted, reason, now) : [];
      if (selected.length) await call(selected, now);
    }
    const at = clock();
    const paused = pause.until > at;
    const byRepo = {};
    let oldest = null;
    for (const repo of wanted.keys()) {
      const state = repos.get(repo);
      if (!state?.data) continue;
      byRepo[repo] = { ...state.data, fetchedAt: state.at };
      oldest = oldest === null ? state.at : Math.min(oldest, state.at);
    }
    return {
      t3codeExtrasReviews: 1,
      hours: workyHours(),
      branches: branches(request?.paths),
      projects: projects.map((p) => ({
        ...p,
        error:
          p.error ??
          (p.repo && repos.get(p.repo)?.error
            ? { message: `GitHub: ${repos.get(p.repo).error}`, line: null, file: null }
            : null),
      })),
      status: wanted.size === 0 ? "ok" : paused && pause.reason ? pause.reason : last.status,
      error: paused && pause.reason ? pause.error : last.error,
      viewer: last.viewer,
      byRepo,
      checkedAt: oldest,
      pausedUntil: paused ? pause.until : null,
      // The earliest a ⟳ / Retry can ask GitHub again.
      nextCheckAt: Math.max(lastCallAt + FLOOR_MS, paused && pause.reason === "limited" ? pause.until : 0),
    };
  }

  // "Send review comments to thread": every comment of one pull request (THREAD_FIELDS), oldest first.
  async function comments(request) {
    const repo = String(request?.repo ?? "");
    const number = Number(request?.number);
    if (!lastProjects.some((p) => p.repo === repo) || !Number.isInteger(number) || number < 1)
      return json({ error: "unknown pull request" }, 404);
    const gh = findGh();
    if (!gh) return json({ error: "The GitHub CLI (gh) isn't installed." }, 503);
    const [owner, name] = repo.split("/");
    const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){${THREAD_FIELDS}}}}`;
    calls++;
    const result = await run(gh, [
      "api",
      "graphql",
      "-f",
      `query=${query}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ]);
    let body = null;
    try {
      body = JSON.parse(result.stdout);
    } catch {
      body = null;
    }
    const node = body?.data?.repository?.pullRequest;
    if (!node) return json({ error: body?.errors?.[0]?.message ?? "GitHub didn't answer" }, 502);
    return json({ t3codeExtrasReviews: 1, comments: commentsOf(node) });
  }

  // What Labs shows: the projects found by the last check and where the working hours come from.
  function status() {
    return {
      t3codeExtrasReviews: 1,
      hours: workyHours(),
      projects: lastProjects,
      gh: findGh() !== null,
      calls,
    };
  }

  // "Open file" next to a worky.json error: only a worky.json of a project the last check saw, and only a
  // plain file, looked at now. macOS picks the program by what a link leads to, so a link could start an app
  // or a script of the project, also when its target is inside it.
  async function openFile(request) {
    const project = lastProjects.find((p) => p.root === request?.root);
    if (!project) return json({ error: "unknown project" }, 404);
    const file = path.join(project.root, WORKY_FILE);
    const plain = plainFiles.isPlain(file);
    if (plain === null) return json({ error: `${WORKY_FILE} isn't there any more` }, 404);
    if (!plain) return json({ error: `${WORKY_FILE} isn't a plain file, so it isn't opened` }, 409);
    const { shell } = require("electron");
    const failure = await shell.openPath(file);
    return failure ? json({ error: failure }, 500) : json({ t3codeExtrasReviews: 1, opened: true });
  }

  const json = (body, code = 200) =>
    new host.Response(JSON.stringify(body), {
      status: code,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });

  // Only the app's own pages may ask (see the update service).
  function allowed(request, url) {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    return (
      request.headers.get("x-t3code-extras") === "1" &&
      (!origin || origin === `${url.protocol}//${url.host}`) &&
      (!site || site === "same-origin")
    );
  }

  // A Response promise for our requests, or null for anything else.
  function handle(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return null;
    }
    if (!url.pathname.startsWith(config.route)) return null;
    const action = url.pathname.slice(config.route.length);
    if (!allowed(request, url)) return Promise.resolve(json({ error: "forbidden" }, 403));
    const body = () => request.json().catch(() => ({}));
    if (action === "status" && request.method === "GET") return Promise.resolve(json(status()));
    if (action === "check" && request.method === "POST")
      return body()
        .then(check)
        .then((answer) => json(answer))
        .catch((error) => json({ error: String(error?.message ?? error) }, 500));
    if (action === "comments" && request.method === "POST")
      return body()
        .then(comments)
        .catch((error) => json({ error: String(error?.message ?? error) }, 500));
    if (action === "open-file" && request.method === "POST")
      return body()
        .then(openFile)
        .catch((error) => json({ error: String(error?.message ?? error) }, 500));
    return Promise.resolve(json({ error: "not found" }, 404));
  }

  return {
    // Wraps T3 Code's handler of its app protocol (or the update service's wrapper of it). Anything
    // going wrong here falls through to it.
    protocolHandler(original) {
      return function (request, ...rest) {
        let response = null;
        try {
          response = handle(request);
        } catch {
          response = null;
        }
        return response ?? original.call(this, request, ...rest);
      };
    },
    handle,
    internals: {
      readWorky,
      projectWorky,
      baseRef,
      repositoryOf,
      githubRepo,
      branchAt,
      parseJsonc,
      workyHours,
      buildQuery,
      parseResponse,
      normalize,
      ciOf,
      check,
      status,
      selectRepos,
      calls: () => calls,
    },
  };
}
