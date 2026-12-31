// The main-process half of "New branch": what the dialog (client.js) can't ask T3 Code for.
//   roots    which of T3's project folders are git checkouts on this Mac, and which are linked worktrees
//   info     a repository's remote, its branches, and the base to start with (worky.json's baseBranch,
//            else the remote's default branch)
//   refresh  `git fetch` of the remote, so the dialog knows the branches that are there now; not if the
//            project's own git settings name a program or a detour for it, as nobody asked for this fetch
//   check    whether a branch exists here or on the remote, and its worktree
//   prepare  right before the branch is made: `git fetch` of the base and of the branch itself, then `check`
//
// It never makes, moves or deletes a branch or a worktree, and never pushes: T3 Code's server makes them
// (see locate.mjs). All it writes are the remote-tracking refs that `git fetch` updates.
//
// The page reaches it through T3 Code's own app protocol, like the review service. What it sends is
// checked here: the folder must be a git checkout, names must pass git's rules, and git gets them in an
// argument list, as full refs or after `--`. There is no shell.
//
// Runs inside T3 Code's main process (injected with Function.prototype.toString), so it must stay
// self-contained: `require` (Node's), `config` ({ route }), `host` (globalThis), `createRules` (rules.js),
// `createPlainFiles` (src/plain-files.js).
export function createNewBranchService(require, config, host, createRules, createPlainFiles) {
  const childProcess = require("node:child_process");
  const fs = require("node:fs");
  const path = require("node:path");
  const rules = createRules();
  const plainFiles = createPlainFiles(require);

  const MAX_ROOTS = 200;
  const MAX_BASES = 500;
  const LOCAL_MS = 15 * 1000;
  const FETCH_MS = 2 * 60 * 1000;
  const WORKY_MAX = 1024 * 1024;
  const GIT_FILE_MAX = 64 * 1024; // a worktree's .git: one path
  const GIT_FOLDERS = ["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"];

  const isRoot = (p) => typeof p === "string" && p.length > 1 && p.length < 4096 && path.isAbsolute(p);
  const isRemote = (name) => /^[\w][\w./-]*$/.test(name) && !name.includes("..");

  // An error with words for the user.
  class Told extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  // ---------------------------------------------------------------- git
  function findGit() {
    const usual = host.process.env.T3CODE_EXTRAS_GIT_FOLDERS?.split(":") ?? GIT_FOLDERS;
    const folders = [...String(host.process.env.PATH || "").split(":"), ...usual];
    for (const folder of folders.filter((f) => path.isAbsolute(f))) {
      const file = path.join(folder, "git");
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not here
      }
    }
    return null;
  }

  // The repository's git settings can name programs, and it may come from anyone. Off is what a fetch works
  // without: hooks, ext:: remotes (a command as an address), the tidying up afterwards and the command that
  // looks through borrowed objects. What reaching the remote can need stays, for when Create is pressed
  // (see `quietly` for the dialog's own fetch).
  const SETTINGS = [
    ["core.hooksPath", "/dev/null"],
    ["protocol.ext.allow", "never"],
    ["maintenance.auto", "false"],
    ["gc.auto", "0"], // the same for an older git
    ["core.alternateRefsCommand", "true"], // the program `true`: does nothing
  ];

  // Never prompts. The repository is the one at `cwd`, whatever the environment says. `protocols`: the only
  // ways to reach a remote, null for what git's settings say.
  function environment(settings, protocols) {
    const env = { ...host.process.env };
    for (const key of Object.keys(env))
      if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|NAMESPACE)$/.test(key)) delete env[key];
    // Settings given this way win over the repository's; the ones already there stay.
    let count = Number(env.GIT_CONFIG_COUNT) || 0;
    for (const [key, value] of [...SETTINGS, ...settings]) {
      env[`GIT_CONFIG_KEY_${count}`] = key;
      env[`GIT_CONFIG_VALUE_${count}`] = value;
      count++;
    }
    env.GIT_CONFIG_COUNT = String(count);
    if (protocols) env.GIT_ALLOW_PROTOCOL = protocols.join(":");
    return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", SSH_ASKPASS_REQUIRE: "never", LC_ALL: "C" };
  }

  // { ok, out, err }. No protocol at all, unless told: git would get an object that is missing here from the
  // remote by itself, with the project's programs.
  function git(cwd, args, { timeout = LOCAL_MS, signal, settings = [], protocols = [] } = {}) {
    const file = findGit();
    if (!file) throw new Told("no-git", "git isn't installed");
    return new Promise((resolve) => {
      childProcess.execFile(
        file,
        ["-C", cwd, ...args],
        { timeout, signal, maxBuffer: 16 * 1024 * 1024, env: environment(settings, protocols) },
        (error, stdout, stderr) =>
          resolve({
            ok: !error,
            out: String(stdout ?? ""),
            err: error?.killed ? "timed out" : String(stderr ?? "") || (error?.message ?? ""),
          }),
      );
    });
  }
  const lines = (text) => text.split("\n").filter(Boolean);

  // Newer gits also have hooks in the settings (hook.<name>.command), which core.hooksPath doesn't switch
  // off: each one is, by its name.
  async function fetch(root, args, { signal, protocols = null } = {}) {
    const { out } = await git(root, ["config", "-z", "--name-only", "--get-regexp", "^hook\\."]);
    const names = new Set(out.split("\0").map((key) => /^hook\.([^]+)\.[^.]+$/.exec(key)?.[1]));
    names.delete(undefined);
    return git(root, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", ...args], {
      timeout: FETCH_MS,
      signal,
      protocols,
      settings: [...names].map((name) => [`hook.${name}.enabled`, "false"]),
    });
  }

  // The project's settings that keep the dialog from fetching, in two groups.
  // They name a program. The aliases: git runs a credential or remote helper as `git credential-<name>` and
  // `git remote-<name>`, and looks there when it isn't installed.
  const PROGRAM =
    /^(?:core\.(?:sshcommand|gitproxy|askpass)|credential\.[^]*helper|remote\.[^]+\.(?:uploadpack|vcs)|alias\.(?:credential|remote)-[^]+)$/;
  // Or they could hand the user's login, certificate or cookies to someone else (another way to the server, a
  // weaker check of who it is), or have a file written.
  const DETOUR =
    /^(?:http\.(?:[^]+\.)?(?:proxy\w*|curloptresolve|cookiefile|savecookies|delegation|ssl(?:verify|cainfo|capath|cert|certtype|key|keytype|version|cipherlist))|remote\.[^]+\.proxy(?:authmethod)?|credential\.(?:[^]+\.)?protectprotocol)$/;
  // An empty value only switches off the user's helper, askpass or proxy; `true` is the safe one of a check.
  const isHarmless = (key, value) =>
    value === ""
      ? /^credential\.[^]*helper$|^core\.askpass$|\.proxy$/.test(key)
      : /\.(?:sslverify|protectprotocol)$/.test(key) && /^(?:true|yes|on|1)$/i.test(value);

  // The protocols git has itself. For any other name it starts the program git-remote-<name>.
  const PROTOCOLS = ["file", "git", "ssh", "http", "https", "ftp", "ftps"];
  // That name in an address: "<name>::…", or "<name>://…".
  function helperIn(address) {
    const name = /^([a-z0-9][a-z0-9+.-]*):(?::|\/\/)/i.exec(address)?.[1];
    return name && ![...PROTOCOLS, "git+ssh", "ssh+git"].includes(name) ? name : null;
  }

  // The protocols for a fetch that nobody asked for, or null when it must not run: the project's own git
  // settings say how to reach the remote (see above), or can't be read. The user's may say anything. The list also
  // stops a helper that an address leads to in a way not seen here.
  async function quietly(root) {
    const { ok, out } = await git(root, ["config", "--list", "--show-scope", "--includes", "-z"]);
    if (!ok) return null;
    const helpers = [];
    const values = new Map();
    for (const [, scope, key, value = ""] of out.matchAll(/([^\0]*)\0([^\0\n]*)(?:\n([^\0]*))?\0/g)) {
      const address = /^url\.([^]*)\.insteadof$/.exec(key)?.[1] ?? (/^remote\.[^]*\.url$/.test(key) ? value : "");
      const helper = helperIn(address) ?? (/^remote\.[^]*\.vcs$/.test(key) ? value : null);
      // Not "everything but the user's": Apple's git calls its own settings "unknown".
      if (scope === "local" || scope === "worktree") {
        if (helper !== null || ((PROGRAM.test(key) || DETOUR.test(key)) && !isHarmless(key, value))) return null;
      } else if (helper && helper !== "ext") helpers.push(helper);
      values.set(key, value);
    }
    // What the settings and the environment forbid stays forbidden: the list would win over them.
    const env = host.process.env.GIT_ALLOW_PROTOCOL?.split(":");
    return [...PROTOCOLS, ...helpers].filter(
      (name) =>
        (values.get(`protocol.${name}.allow`) ?? values.get("protocol.allow")) !== "never" &&
        (!env || env.includes(name)),
    );
  }

  async function repository(root) {
    if (!isRoot(root)) throw new Told("folder", "The project's folder isn't known");
    if (!fs.existsSync(root)) throw new Told("folder", "The project's folder isn't on this Mac");
    const { ok } = await git(root, ["rev-parse", "--show-toplevel"]);
    if (!ok) throw new Told("folder", "The project's folder isn't a git repository");
    return root;
  }

  // origin, else the first remote; null without one.
  async function remoteOf(root) {
    const names = lines((await git(root, ["remote"])).out).filter(isRemote);
    return names.includes("origin") ? "origin" : (names[0] ?? null);
  }

  // The branches under `prefix`, the newest commit first.
  async function branches(root, prefix) {
    const { out } = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", prefix]);
    return lines(out)
      .map((ref) => ref.slice(prefix.length + 1))
      .filter((name) => name && name !== "HEAD");
  }
  const hasRef = async (root, ref) =>
    (await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`])).ok;

  // Every worktree: { path, branch, gone }. The first one is the main checkout.
  async function worktrees(root) {
    const { out } = await git(root, ["worktree", "list", "--porcelain"]);
    return out
      .split("\n\n")
      .filter((block) => block.startsWith("worktree "))
      .map((block) => {
        const folder = block.split("\n")[0].slice("worktree ".length);
        const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
        return { path: folder, branch, gone: !fs.existsSync(folder) };
      });
  }

  // The git folder that the .git file in `folder` leads to, or null. Only read, as git obeys the settings
  // of a folder it runs in.
  function gitFolderOf(folder) {
    const file = path.join(folder, ".git");
    if (!plainFiles.isPlain(file)) return null;
    const to = /^gitdir: ([^]+?)[\r\n]*$/.exec(plainFiles.read(file, { max: GIT_FILE_MAX }))?.[1];
    return to ? fs.realpathSync.native(path.resolve(folder, to)) : null;
  }

  // Is the repository really the project's? A project's .git can lead to any repository on this Mac, so
  // either it is that repository (no file, no link), or the repository names the project's folder too.
  async function isOwn(root, common) {
    let folder = fs.realpathSync.native(root);
    while (!fs.lstatSync(path.join(folder, ".git"), { throwIfNoEntry: false })) {
      if (folder === path.dirname(folder)) return false;
      folder = path.dirname(folder);
    }
    const own = path.join(folder, ".git");
    if (common === own) return true;
    const at = gitFolderOf(folder);
    if (!at) return false;
    // A linked worktree: <common>/worktrees/<id>/gitdir names its .git.
    if (path.dirname(at) === path.join(common, "worktrees")) {
      const back = plainFiles.read(path.join(at, "gitdir"), { max: GIT_FILE_MAX }).replace(/[\r\n]+$/, "");
      return fs.realpathSync.native(path.resolve(at, back)) === own;
    }
    // A submodule: core.worktree names its folder. Only the repository's own settings are read then.
    if (at !== common) return false;
    const { ok, out } = await git(root, ["config", "--get", "core.worktree"]);
    return ok && fs.realpathSync.native(path.resolve(at, out.replace(/\n$/, ""))) === folder;
  }

  // Is a linked worktree's folder really one of this project? The list comes from files in the project,
  // which may come from anyone and can name any folder. The folder's own .git can't: it must lead back to
  // <common git folder>/worktrees/<id>. That path is put together here, so a link on the way doesn't count.
  // And the repository must be the project's, else its real worktrees would pass.
  async function belongs(root, folder) {
    const { ok, out } = await git(root, ["rev-parse", "--git-common-dir"]);
    if (!ok) return false;
    try {
      const common = fs.realpathSync.native(path.resolve(root, out.replace(/\n$/, "")));
      const at = gitFolderOf(folder);
      return at !== null && path.dirname(at) === path.join(common, "worktrees") && (await isOwn(root, common));
    } catch {
      return false; // not there, or can't be read
    }
  }

  // ---------------------------------------------------------------- the default base
  const baseIn = (text, remote) => {
    try {
      const base = JSON.parse(text)?.baseBranch;
      if (typeof base !== "string") return null;
      const name = remote && base.startsWith(`${remote}/`) ? base.slice(remote.length + 1) : base;
      return rules.branchProblem(name) ? null : name;
    } catch {
      return null; // Review reminders says when a worky.json is broken
    }
  };
  // The checkout's worky.json, else the one on the remote's default branch.
  async function workyBase(root, remote, main) {
    try {
      const own = baseIn(plainFiles.read(path.join(root, "worky.json"), { max: WORKY_MAX, inside: root }), remote);
      if (own) return own;
    } catch {
      // none here, or not a plain file (Review reminders says so)
    }
    if (!remote || !main) return null;
    // Not `git show`: for anything but a file it can start the project's programs (signatures, textconv).
    const { ok, out } = await git(root, ["cat-file", "blob", `refs/remotes/${remote}/${main}:worky.json`]);
    return ok ? baseIn(out, remote) : null;
  }

  async function info({ root }) {
    await repository(root);
    const remote = await remoteOf(root);
    const bases = await branches(root, remote ? `refs/remotes/${remote}` : "refs/heads");
    let main = null;
    if (remote) {
      const head = await git(root, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
      const prefix = `refs/remotes/${remote}/`;
      if (head.ok && head.out.startsWith(prefix)) main = head.out.trim().slice(prefix.length);
    } else {
      const head = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
      if (head.ok) main = head.out.trim();
    }
    main ??= ["main", "master"].find((name) => bases.includes(name)) ?? null;
    const base = (await workyBase(root, remote, main)) ?? main ?? bases[0] ?? null;
    return { remote, bases: bases.slice(0, MAX_BASES), base };
  }

  // ---------------------------------------------------------------- the branch
  function valid(name) {
    const problem = rules.branchProblem(name);
    if (problem) throw new Told("name", problem);
    return name;
  }

  // { state: "new" | "local" | "remote", worktree, isMain, isProject, missing, foreign, elsewhere, conflict }:
  // what is there for `branch`. isMain: it is open in the main checkout; isProject: in the checkout that the
  // project's folder is (in). missing, foreign, elsewhere: the folder listed for it when it's gone, no worktree
  // of this project, or the main checkout while the project is in another one.
  async function look(root, branch, remote) {
    const local = await branches(root, "refs/heads");
    const at = (await worktrees(root)).map((tree, i) => ({ ...tree, isMain: i === 0 }));
    const tree = at.find((t) => t.branch === branch) ?? null;
    // Git takes the main checkout's folder from where the repository is, whatever core.worktree says.
    const foreign = Boolean(tree && !tree.gone && !tree.isMain && !(await belongs(root, tree.path)));
    // Asked in the project's folder, not by comparing paths: for a submodule or a separate git folder, git
    // lists the main checkout with the path of its git folder.
    const head = tree && (await git(root, ["symbolic-ref", "--quiet", "HEAD"])).out.trim();
    const isProject = Boolean(tree && !tree.gone && !foreign && head === `refs/heads/${branch}`);
    const elsewhere = Boolean(tree?.isMain && !tree.gone && !isProject);
    const state = local.includes(branch)
      ? "local"
      : remote && (await hasRef(root, `refs/remotes/${remote}/${branch}`))
        ? "remote"
        : "new";
    return {
      branch,
      state,
      remote,
      worktree: tree && !tree.gone && !foreign && !elsewhere ? tree.path : null,
      isMain: Boolean(tree?.isMain),
      isProject,
      missing: tree?.gone ? tree.path : null,
      foreign: foreign ? tree.path : null,
      elsewhere: elsewhere ? tree.path : null,
      conflict: state === "local" ? null : rules.conflictOf(branch, local),
    };
  }

  async function check({ root, branch }) {
    await repository(root);
    return look(root, valid(branch), await remoteOf(root));
  }

  // One fetch per folder at a time: two would fight over the same refs. Making a branch doesn't wait for
  // the dialog's refresh; it stops it.
  const refreshing = new Map(); // root -> { done, stop }
  async function refresh({ root }) {
    await repository(root);
    const remote = await remoteOf(root);
    if (!remote) return { refreshed: false };
    const protocols = await quietly(root);
    if (!protocols) return { refreshed: false, skipped: true };
    if (!refreshing.has(root)) {
      const stop = new AbortController();
      const done = fetch(root, [remote], { signal: stop.signal, protocols }).finally(() => refreshing.delete(root));
      refreshing.set(root, { done, stop });
    }
    const { ok, err } = await refreshing.get(root).done;
    const refused = /transport '(.*)' not allowed/.exec(err)?.[1];
    if (!ok && refused !== undefined && !PROTOCOLS.includes(refused)) return { refreshed: false, skipped: true };
    return { refreshed: ok, problem: ok ? null : rules.fetchProblem(err, { name: "its branches", remote }).message };
  }

  // The remote's `name` now, into its remote-tracking ref. Throws in plain words.
  async function fetchBranch(root, remote, name) {
    const spec = `+refs/heads/${name}:refs/remotes/${remote}/${name}`;
    const { ok, err } = await fetch(root, [remote, spec]);
    if (ok) return;
    const { code, message } = rules.fetchProblem(err, { name, remote });
    throw new Told(code, message);
  }

  async function prepare({ root, branch, base }) {
    await repository(root);
    valid(branch);
    const running = refreshing.get(root);
    if (running) {
      running.stop.abort();
      await running.done;
    }
    const remote = await remoteOf(root);
    let onRemote = false;
    if (remote && !(await hasRef(root, `refs/heads/${branch}`)))
      try {
        await fetchBranch(root, remote, branch);
        onRemote = true;
      } catch (error) {
        if (error.code !== "gone") throw error;
      }
    const found = await look(root, branch, remote);
    // Known here from before, but no longer on the remote: a new branch.
    if (found.state === "remote" && !onRemote) found.state = "new";
    if (found.missing)
      throw new Told(
        "worktree",
        `The worktree of ${branch} is gone from ${found.missing}. Run "git worktree prune" first`,
      );
    if (found.foreign)
      throw new Told("worktree", `The worktree listed for ${branch} isn't part of this project: ${found.foreign}`);
    if (found.elsewhere)
      throw new Told(
        "elsewhere",
        `The branch ${branch} is open in ${found.elsewhere}, which isn't this project's folder`,
      );
    if (found.state === "local") return found;
    if (found.conflict)
      throw new Told("conflict", `The branch ${found.conflict} exists, so git can't make ${branch} next to it`);
    if (found.state === "remote") return found;
    if (rules.branchProblem(base)) throw new Told("base", "Choose a branch to start from");
    if (remote) await fetchBranch(root, remote, base);
    else if (!(await hasRef(root, `refs/heads/${base}`))) throw new Told("gone", `There is no branch ${base}`);
    return { ...found, baseRef: remote ? `${remote}/${base}` : base };
  }

  // T3 keeps a project per worktree folder too. A linked worktree's .git is a file.
  function roots({ roots: list }) {
    const known = (Array.isArray(list) ? list : []).filter(isRoot).slice(0, MAX_ROOTS);
    return {
      roots: known.map((root) => {
        const stat = fs.statSync(path.join(root, ".git"), { throwIfNoEntry: false });
        return { root, here: fs.existsSync(root), worktree: Boolean(stat?.isFile()) };
      }),
    };
  }

  // ---------------------------------------------------------------- the app protocol
  const json = (body, status = 200) =>
    new host.Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });

  // Only the app's own pages may ask (see the update service).
  function allowed(request, url) {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    return (
      request.method === "POST" &&
      request.headers.get("x-t3code-extras") === "1" &&
      (!origin || origin === `${url.protocol}//${url.host}`) &&
      (!site || site === "same-origin")
    );
  }

  const ACTIONS = new Map(Object.entries({ roots, info, refresh, check, prepare }));
  async function answer(action, request) {
    try {
      const body = await request.json().catch(() => null);
      return json({ t3codeExtrasNewBranch: 1, ...(await action(body && typeof body === "object" ? body : {})) });
    } catch (error) {
      const told = error instanceof Told;
      return json({
        t3codeExtrasNewBranch: 1,
        error: { code: told ? error.code : "unknown", message: String(error?.message ?? error) },
      });
    }
  }

  // A Response promise for our requests, or null for anything else.
  function handle(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(config.route)) return null;
    if (!allowed(request, url)) return Promise.resolve(json({ error: "forbidden" }, 403));
    const action = ACTIONS.get(url.pathname.slice(config.route.length));
    return action ? answer(action, request) : Promise.resolve(json({ error: "not found" }, 404));
  }

  return {
    // Wraps T3 Code's handler of its app protocol (or another service's wrapper of it).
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
    internals: { roots, info, refresh, check, prepare },
  };
}
