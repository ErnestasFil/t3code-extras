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
// GitHub's limits: the sidebar asks every 1, 2 or 5 minutes (and when the window regains focus or
// ⟳ is clicked); answers are shared for MIN_GAP_MS between windows, and after a rate-limited answer
// gh is not run again until the limit resets (GitHub's reset time, within RATE_LIMIT_WAIT).
//
// Runs inside T3 Code's main process (its source is injected with Function.prototype.toString), so
// it must be self-contained: everything comes in through `require` (Node's and Electron's), `config`
// ({ route }), `host` (globalThis: process, timers, Response) and `createReviewRules` (rules.js).
export function createReviewService(require, config, host, createReviewRules) {
  const { reviewConfig } = createReviewRules();
  const childProcess = require("node:child_process");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const MIN_GAP_MS = 20 * 1000;
  const FORCED_GAP_MS = 5 * 1000;
  const RATE_LIMIT_WAIT = { min: 60 * 1000, max: 60 * 60 * 1000 };
  const ERROR_WAIT_MS = 60 * 1000;
  const GH_TIMEOUT_MS = 30 * 1000;
  const MAX_PROJECTS = 40;
  const MAX_PATHS = 500;
  // GitHub allows 500,000 nodes per query; a repository's searches can reach about 17,000.
  const MAX_REPOS = 25;
  const GH_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  const GIT_FOLDERS = ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"];
  const GIT_TIMEOUT_MS = 10 * 1000;
  const WORKY_FILE = "worky.json";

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

  // The working tree's worky.json: as parseWorky, or null when there is none.
  function readWorky(root) {
    const file = path.join(root, WORKY_FILE);
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      return { error: { message: `worky.json can't be read (${error.code ?? error.message})`, line: null, file } };
    }
    return parseWorky(text, WORKY_FILE, file);
  }

  // The branch the team's worky.json is on: origin/<baseBranch> when the working tree's worky.json
  // names one, otherwise the remote's default branch (origin/HEAD). Local refs only: nothing is
  // fetched. Null when git can't tell (no remote, no origin/HEAD, no git).
  async function baseRef(root, remote, baseBranch) {
    if (typeof baseBranch === "string" && /^[\w./-]+$/.test(baseBranch) && !baseBranch.startsWith("-"))
      return `${remote}/${baseBranch}`;
    const symbolic = await git(root, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]);
    if (symbolic) return symbolic;
    return (await git(root, ["rev-parse", "--abbrev-ref", "--verify", "--quiet", `${remote}/HEAD`])) || null;
  }

  // The project's review settings: the working tree's worky.json when it has reviewTimeHours,
  // otherwise the one on the remote's base branch (`git show <ref>:worky.json`), so a checkout of
  // an older branch still follows the team's rules. Any git failure means "no settings there".
  //   { config, source } | { error } | null (no review time anywhere)
  async function projectWorky(root) {
    const local = readWorky(root);
    if (local?.error) return local;
    if (local?.config) return { config: local.config, source: "working tree" };
    const remote = repositoryOf(root).remote ?? null;
    if (!remote) return null;
    const ref = await baseRef(root, remote, local?.json?.baseBranch);
    if (!ref) return null;
    const text = await git(root, ["show", `${ref}:${WORKY_FILE}`]);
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
      const target = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"))?.[1]?.trim();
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
      return /^ref:\s*refs\/heads\/(.+)$/m.exec(fs.readFileSync(path.join(git, "HEAD"), "utf8"))?.[1]?.trim() ?? null;
    } catch {
      return null;
    }
  }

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
      common = path.resolve(git, fs.readFileSync(path.join(git, "commondir"), "utf8").trim());
    } catch {
      // not a linked worktree
    }
    let text;
    try {
      text = fs.readFileSync(path.join(common, "config"), "utf8");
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
    for (const remote of ordered) {
      const repo = githubRepo(remote.url);
      if (repo) return { repo, remote: remote.name };
    }
    return { error: "it has no GitHub remote" };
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
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  }

  const vscodeSettingsFile = () =>
    host.process.env.T3CODE_EXTRAS_VSCODE_SETTINGS ||
    path.join(os.homedir(), "Library", "Application Support", "Code", "User", "settings.json");

  // Worky's working hours from VS Code: { workingHours?, timeZone?, found, error }.
  function workyHours() {
    let text;
    try {
      text = fs.readFileSync(vscodeSettingsFile(), "utf8");
    } catch {
      return { found: false, error: null };
    }
    try {
      const settings = parseJsonc(text);
      const workingHours = settings?.["worky.reviews.workingHours"];
      const timeZone = settings?.["worky.reviews.timeZone"];
      const found = workingHours !== undefined || timeZone !== undefined;
      return { found, workingHours, timeZone, error: null };
    } catch {
      return { found: false, error: "VS Code's settings.json can't be read; using the default hours" };
    }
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

  // git's output (trimmed for one-line answers), or null when it fails. Never prompts, never locks.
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
            env: { ...host.process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
          },
          (error, stdout) => resolve(error ? null : String(stdout ?? "")),
        );
      } catch {
        resolve(null);
      }
    });
    if (result === null) return null;
    return args[0] === "show" ? result : result.trim() || null;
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
    author{login} repository{nameWithOwner} labels(first:20){nodes{name}}
    reviewRequests(first:20){nodes{requestedReviewer{__typename ...on User{login} ...on Team{slug}}}}
    timelineItems(last:30,itemTypes:[REVIEW_REQUESTED_EVENT,READY_FOR_REVIEW_EVENT]){nodes{__typename
      ...on ReviewRequestedEvent{createdAt requestedReviewer{__typename ...on User{login} ...on Team{slug}}}
      ...on ReadyForReviewEvent{createdAt}}}`;
  const MINE_FIELDS = `${PR_FIELDS} merged mergedAt reviewDecision mergeable
    latestReviews(first:20){nodes{author{login} state submittedAt}}
    reviews(last:20){nodes{author{login} state submittedAt body url}}
    comments(last:30){nodes{author{login} createdAt body url}}
    reviewThreads(last:30){nodes{isResolved path line comments(first:10){nodes{author{login} createdAt body url}}}}
    commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:100){totalCount nodes{__typename
      ...on CheckRun{conclusion} ...on StatusContext{state}}}}}}}`;

  const day = (time) => new Date(time).toISOString().slice(0, 10);

  // One GraphQL query for every repository: per repository the review requests (review-requested
  // includes team requests; drafts are left out), and with `mine` the user's open pull requests and
  // those merged since yesterday. One search per repository, so a repository gh can't see fails
  // alone.
  function buildQuery(repos, mine, now) {
    const variables = {};
    const fields = [];
    const declare = [];
    repos.forEach((repo, i) => {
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
        add(
          `g${i}`,
          `repo:${repo} is:pr is:merged author:@me merged:>=${day(now - 24 * 60 * 60 * 1000)}`,
          MINE_FIELDS,
          10,
        );
      }
    });
    const query = `query(${declare.join(",")}){viewer{login} rateLimit{remaining resetAt cost} ${fields.join(" ")}}`;
    return { query, variables };
  }

  const text = (value, max = 4000) => (typeof value === "string" ? value.slice(0, max) : "");

  // GitHub's pull request -> what the sidebar needs (see rules.js).
  function normalize(node, mine) {
    if (!node || typeof node.number !== "number") return null;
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
      labels: (node.labels?.nodes ?? []).map((l) => text(l?.name, 100)).filter(Boolean),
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
    const contexts = rollup?.contexts?.nodes ?? [];
    const failed = contexts.filter((c) =>
      c?.__typename === "CheckRun"
        ? ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(c.conclusion)
        : ["FAILURE", "ERROR"].includes(c?.state),
    ).length;
    const comments = [
      ...(node.comments?.nodes ?? []).map((c) => ({
        author: login(c?.author),
        at: c?.createdAt,
        body: text(c?.body),
        url: text(c?.url, 500),
        review: false,
      })),
      ...(node.reviews?.nodes ?? [])
        .filter((r) => text(r?.body).trim() !== "")
        .map((r) => ({
          author: login(r?.author),
          at: r?.submittedAt,
          body: text(r?.body),
          url: text(r?.url, 500),
          review: true,
          state: r?.state,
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
          })),
        ),
    ].filter((c) => c.author);
    return {
      ...pr,
      merged: node.merged === true,
      mergedAt: node.mergedAt ?? null,
      reviewDecision: node.reviewDecision ?? null,
      mergeable: node.mergeable ?? null,
      latestReviews: (node.latestReviews?.nodes ?? [])
        .map((r) => ({ author: login(r?.author), state: r?.state, at: r?.submittedAt }))
        .filter((r) => r.author),
      comments,
      ci: { state: rollup?.state ?? null, failed, total: rollup?.contexts?.totalCount ?? contexts.length },
    };
  }

  // ---------------------------------------------------------------- the check
  // The last answer, shared by every window; projects as last sent (for Labs and open-file).
  let last = null;
  let lastProjects = [];
  let checking = null;
  let pause = { until: 0, reason: null }; // after a rate limit or a failure

  async function projectsFrom(list) {
    const seen = new Set();
    const items = [];
    for (const item of Array.isArray(list) ? list.slice(0, MAX_PROJECTS) : []) {
      const root = item?.root;
      if (!isAbsolutePath(root) || seen.has(root)) continue;
      seen.add(root);
      items.push(item);
    }
    const found = await Promise.all(items.map((item) => projectWorky(item.root).catch(() => null)));
    const projects = [];
    for (const [i, item] of items.entries()) {
      const root = item.root;
      const worky = found[i];
      if (worky === null || (!worky.config && !worky.error)) continue; // doesn't use review time
      const project = {
        key: String(item.key ?? root),
        root,
        config: worky.config ?? null,
        source: worky.source ?? null,
        error: worky.error ?? null,
        repo: null,
      };
      if (!project.error) {
        const remote = repositoryOf(root);
        if (remote.error)
          project.error = {
            message: `This project's repository isn't on GitHub: ${remote.error}`,
            line: null,
            file: null,
          };
        else project.repo = remote.repo;
      }
      projects.push(project);
    }
    return projects;
  }

  function branches(paths) {
    const out = {};
    for (const p of Array.isArray(paths) ? paths.slice(0, MAX_PATHS) : []) if (isAbsolutePath(p)) out[p] = branchAt(p);
    return out;
  }

  async function askGitHub(projects, mine, now) {
    const repos = [...new Set(projects.filter((p) => p.repo).map((p) => p.repo))].slice(0, MAX_REPOS);
    if (repos.length === 0) return { status: "ok", viewer: null, byRepo: {}, repoErrors: {} };
    const gh = findGh();
    if (!gh) return { status: "missing", error: "The GitHub CLI (gh) isn't installed." };
    const { query, variables } = buildQuery(repos, mine, now);
    const args = ["api", "graphql", "-i", "-f", `query=${query}`];
    for (const [name, value] of Object.entries(variables)) args.push("-f", `${name}=${value}`);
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
    if (limited)
      return { status: "limited", wait: rateLimitWait(response.headers, now), error: "GitHub's rate limit is used up" };
    if (notSignedIn(`${result.stderr}\n${response.status === 401 ? "HTTP 401" : ""}`))
      return { status: "auth", error: "The GitHub CLI isn't signed in." };
    if (!body?.data) {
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
      const index = /^[rmg](\d+)$/.exec(String(alias))?.[1];
      if (index !== undefined)
        repoErrors[repos[Number(index)]] ??= text(error.message, 300) || "GitHub can't search it";
    }
    const byRepo = {};
    repos.forEach((repo, i) => {
      const nodes = (alias) => body.data[alias]?.nodes ?? [];
      byRepo[repo] = {
        requests: nodes(`r${i}`)
          .map((n) => normalize(n, false))
          .filter(Boolean),
        mine: mine ? [...nodes(`m${i}`), ...nodes(`g${i}`)].map((n) => normalize(n, true)).filter(Boolean) : [],
      };
    });
    const remaining = Number(body.data.rateLimit?.remaining);
    const resetAt = Date.parse(body.data.rateLimit?.resetAt ?? "");
    // Close to the limit: wait for the reset rather than use up what other gh users on this account need.
    const nearLimit =
      Number.isFinite(remaining) && remaining < 50 && resetAt > now ? Math.min(RATE_LIMIT_WAIT.max, resetAt - now) : 0;
    return { status: "ok", viewer: body.data.viewer?.login ?? null, byRepo, repoErrors, nearLimit };
  }

  // The answer for the sidebar. `request`: { projects: [{ key, root }], paths: [...], mine, force }.
  async function check(request) {
    const now = Date.now();
    const projects = await projectsFrom(request?.projects);
    lastProjects = projects;
    const hours = workyHours();
    const answer = (github, extra = {}) => ({
      t3codeExtrasReviews: 1,
      hours,
      branches: branches(request?.paths),
      projects: projects.map((p) => ({
        key: p.key,
        root: p.root,
        repo: p.repo,
        config: p.config,
        source: p.source,
        error:
          p.error ??
          (p.repo && github?.repoErrors?.[p.repo]
            ? { message: `GitHub: ${github.repoErrors[p.repo]}`, line: null, file: null }
            : null),
      })),
      ...extra,
    });
    const reposKey = JSON.stringify([projects.map((p) => p.repo).sort(), request?.mine === true]);
    const fresh = last && last.reposKey === reposKey && now - last.at < (request?.force ? FORCED_GAP_MS : MIN_GAP_MS);
    if (fresh || pause.until > now)
      return answer(last?.github, {
        ...(last?.result ?? { status: "idle", checkedAt: null }),
        ...(pause.until > now && !fresh
          ? { status: last?.result?.status === "ok" ? "ok" : pause.reason, pausedUntil: pause.until }
          : {}),
        cached: true,
      });
    checking ??= askGitHub(projects, request?.mine === true, now)
      .catch((error) => ({ status: "error", error: String(error?.message ?? error) }))
      .finally(() => (checking = null));
    const github = await checking;
    const at = Date.now();
    if (github.status === "limited") pause = { until: at + github.wait, reason: "limited" };
    else if (github.status === "error") pause = { until: at + ERROR_WAIT_MS, reason: "error" };
    else if (github.nearLimit) pause = { until: at + github.nearLimit, reason: "limited" };
    else pause = { until: 0, reason: null };
    const result =
      github.status === "ok"
        ? { status: "ok", checkedAt: at, viewer: github.viewer, byRepo: github.byRepo, error: null }
        : {
            // Keep showing what was known; the status says why it is old.
            ...(last?.result?.status === "ok"
              ? { byRepo: last.result.byRepo, viewer: last.result.viewer, checkedAt: last.result.checkedAt }
              : { checkedAt: null }),
            status: github.status,
            error: github.error ?? null,
            ...(github.status === "limited" ? { pausedUntil: pause.until } : {}),
          };
    // A failure must not replace the last good answer for the other windows.
    if (github.status === "ok" || !last) last = { at, reposKey, github, result };
    return answer(github, result);
  }

  // What Labs shows: the projects found by the last check and where the working hours come from.
  function status() {
    return {
      t3codeExtrasReviews: 1,
      hours: workyHours(),
      projects: lastProjects.map((p) => ({
        key: p.key,
        root: p.root,
        repo: p.repo,
        error: p.error,
        config: p.config,
        source: p.source,
      })),
      checkedAt: last?.result?.checkedAt ?? null,
      gh: findGh() !== null,
    };
  }

  // "Open file" next to a worky.json error: only a worky.json of a project the last check saw.
  async function openFile(request) {
    const project = lastProjects.find((p) => p.root === request?.root);
    if (!project) return json({ error: "unknown project" }, 404);
    const { shell } = require("electron");
    const failure = await shell.openPath(path.join(project.root, WORKY_FILE));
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
      check,
      status,
    },
  };
}
