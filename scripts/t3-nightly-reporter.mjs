// node:test reporter for scripts/t3-nightly.mjs: one JSON line per finished test, so the check can count
// what really ran instead of trusting the exit code (which is 0 when every test skipped itself).
export default async function* reporter(events) {
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const error = data.details?.error;
    yield `${JSON.stringify({
      name: data.name,
      ok: type === "test:pass",
      suite: data.details?.type === "suite",
      skipped: data.skip !== undefined && data.skip !== false,
      seconds: Math.round((data.details?.duration_ms ?? 0) / 100) / 10,
      message: error ? String(error.cause?.message ?? error.message) : null,
    })}\n`;
  }
}
