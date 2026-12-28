// What kind of work a thread is, from what T3 knows about it (the facts of service.js) and only then from
// its title. Injected with Function.prototype.toString, so it must stay self-contained.
//
// The rules, the first that fits (also in docs/features/usage-by-project.md; keep both the same):
//   1 Reviews    T3 opened the thread to review a pull request, or a row of Review reminders did
//   2 the parent's  a provider's own subagent does part of its parent's work
//   3 Planning   the thread's agent started three or more other threads, not counting its helpers
//   4 Reviews    an agent started the thread, and its title says it is a review or a check
//   5 Releases   the thread made or linked pull requests itself, all of them releases
//   6 Building   the thread made or linked a pull request itself
//   7 by the start of the title, when it is plain
//   8 Not known
export function createKinds() {
  const KINDS = ["building", "planning", "reviews", "releases", "unknown"];
  const MANY_THREADS = 3;
  const REVIEW = /^(?:re-?)?(?:review|audit|verify|second opinion)\b/i;
  const DELEGATED_REVIEW = /\b(?:re-?)?(?:review|reviewer|audit|verify|double-check)\b|^check\b/i;
  const PLANNING = /^(?:plan|planning|roadmap|orchestrate|orchestrator|coordinate|brainstorm)\b/i;
  const RELEASE = /^(?:release|publish|deploy)\b/i;
  const BUILDING =
    /^(?:(?:feat|fix|perf|refactor|build|chore|docs|test|style|ci)(?:\([^)]*\))?!?:|(?:add|build|change|create|fix|implement|improve|make|migrate|move|refactor|remove|rename|replace|rewrite|support|update)\b)/i;

  // `threads`: id -> { title, facts }; `isOwnReview(id)`: a thread Review reminders opened as a review.
  function kindsOf(threads, isOwnReview = () => false) {
    const known = new Map();
    const kindOf = (id, depth = 0) => {
      if (known.has(id)) return known.get(id);
      const thread = threads.get(id);
      if (!thread) return "unknown";
      const kind = decide(id, thread, depth);
      known.set(id, kind);
      return kind;
    };
    function decide(id, { title, facts = {} }, depth) {
      const text = String(title ?? "").trim();
      if (facts.review || isOwnReview(id)) return "reviews";
      if (facts.helper && threads.has(facts.parent) && depth < 20) return kindOf(facts.parent, depth + 1);
      if (facts.starts >= MANY_THREADS) return "planning";
      if (facts.agent && facts.parent && DELEGATED_REVIEW.test(text)) return "reviews";
      if (facts.release) return "releases";
      if (facts.built) return "building";
      if (REVIEW.test(text)) return "reviews";
      if (PLANNING.test(text)) return "planning";
      if (RELEASE.test(text)) return "releases";
      if (BUILDING.test(text)) return "building";
      return "unknown";
    }
    return kindOf;
  }

  return { KINDS, kindsOf };
}
