// The rules of "New branch" that need neither T3 Code nor git: what a branch may be called, what a pasted
// Linear link means, and what a git or T3 failure is in plain words. Used by the dialog (client.js) and by
// the main process (service.js), which checks everything again.
//
// Injected with Function.prototype.toString, so it must stay self-contained.
export function createNewBranchRules() {
  const MAX_LENGTH = 200;

  // The issue code of a Linear issue link ("https://linear.app/acme/issue/SHOP-214/some-title" ->
  // "SHOP-214"), or null for anything else.
  function linearIssue(text) {
    const match = /^(?:https?:\/\/)?linear\.app\/[^/\s]+\/issue\/([a-z][a-z0-9_]*-\d+)(?:[/?#]\S*)?$/i.exec(
      String(text).trim(),
    );
    return match ? match[1].toUpperCase() : null;
  }

  // What was typed or pasted -> the branch: exactly that, without spaces around it.
  const branchOf = (text) => linearIssue(text) ?? String(text ?? "").trim();

  // Why git won't take `name` as a branch (git check-ref-format --branch), in a few words, or null.
  function branchProblem(name) {
    if (typeof name !== "string" || name === "") return "Type a name";
    if (/^(?:https?:\/\/|linear\.app\/)/i.test(name)) return "This is not a link to a Linear issue";
    if (/\s/.test(name)) return "No spaces in a branch name";
    // eslint-disable-next-line no-control-regex
    const bad = /[\x00-\x20\x7f~^:?*[\\]/.exec(name);
    if (bad) return bad[0] > " " && bad[0] < "\x7f" ? `No ${bad[0]} in a branch name` : "No control characters";
    if (name.startsWith("-")) return "Can't start with -";
    if (name.includes("..")) return "No .. in a branch name";
    if (name.includes("@{")) return "No @{ in a branch name";
    if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) return "A / needs a name on both sides";
    if (name.endsWith(".")) return "Can't end with a dot";
    if (name.split("/").some((part) => part.startsWith("."))) return "No part can start with a dot";
    if (name.split("/").some((part) => part.endsWith(".lock"))) return "No part can end with .lock";
    if (name === "@" || name === "HEAD" || name.startsWith("refs/")) return `"${name}" is git's own name`;
    if (name.length > MAX_LENGTH) return `At most ${MAX_LENGTH} characters`;
    return null;
  }

  // An existing branch that keeps `name` from being made, or null: "a" and "a/b" can't both exist, and on a
  // Mac's disk names that differ only in capitals are the same file.
  function conflictOf(name, branches) {
    const lower = name.toLowerCase();
    for (const other of branches) {
      if (other === name) continue;
      const known = other.toLowerCase();
      if (known === lower || known.startsWith(`${lower}/`) || lower.startsWith(`${known}/`)) return other;
    }
    return null;
  }

  // git's stderr -> { code, message }, for the branch `name` that was fetched from `remote`.
  function fetchProblem(stderr, { name, remote }) {
    const text = String(stderr ?? "");
    if (/couldn't find remote ref|no such ref/i.test(text))
      return { code: "gone", message: `${name} is not on ${remote} any more` };
    if (/permission denied|authentication failed|could not read username|terminal prompts disabled|403|401/i.test(text))
      return { code: "login", message: `git isn't signed in to ${remote}, so it can't get ${name}` };
    if (/timed out|time-out/i.test(text)) return { code: "network", message: `${remote} took too long to answer` };
    if (/resolve host|unable to access|could not read from remote|connection|network|unreachable/i.test(text))
      return { code: "network", message: `${remote} can't be reached. Check your internet connection` };
    const line = text
      .split("\n")
      .map((part) => part.replace(/^(?:fatal|error):\s*/, "").trim())
      .find(Boolean);
    return { code: "git", message: `git could not get ${name}${line ? `: ${line.slice(0, 200)}` : ""}` };
  }

  // T3's own words for a failure, without its prefix ("Workspace preparation failed during ...: ").
  function t3Problem(result) {
    const failure = result?.failure ?? result?.cause ?? result;
    const found = [failure?.message, failure?.error?.message, failure?.cause?.message, result?.message].find(
      (text) => typeof text === "string" && text.trim(),
    );
    const text = (found ?? "T3 Code could not do it").trim();
    return text.replace(/^Workspace preparation failed(?: during [^:]+)?:\s*/, "").slice(0, 300);
  }

  return { linearIssue, branchOf, branchProblem, conflictOf, fetchProblem, t3Problem };
}
