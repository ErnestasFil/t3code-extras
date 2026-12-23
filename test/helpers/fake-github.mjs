// Runs one of the workflows' scripts in its own process with a fake GitHub: no request leaves the machine.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./fake-app.mjs";

const PRELOAD = `
import fs from "node:fs";
const { routes, log } = JSON.parse(process.env.FAKE_GITHUB);
globalThis.fetch = async (url, { method = "GET", body } = {}) => {
  fs.appendFileSync(log, JSON.stringify({ method, url: String(url), body: body && JSON.parse(body) }) + "\\n");
  const key = Object.keys(routes).find((k) => k.startsWith(method + " ") && String(url).includes(k.slice(method.length + 1)));
  const answer = key ? routes[key] : method === "GET" ? 404 : {};
  if (typeof answer !== "number") return Response.json(answer);
  return new Response(null, { status: answer });
};`;

// `routes`: "METHOD part-of-the-url" -> the JSON answer, or a status. Unknown writes succeed, unknown reads are 404.
export function runWithFakeGitHub(script, args, { env, routes }) {
  const dir = tempDir();
  const [log, output] = ["calls", "output"].map((name) => path.join(dir, name));
  for (const file of [log, output]) fs.writeFileSync(file, "");
  const { status, stderr } = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(PRELOAD)}`,
      fileURLToPath(new URL(`../../scripts/${script}`, import.meta.url)),
      ...args,
    ],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        FAKE_GITHUB: JSON.stringify({ routes, log }),
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_REPOSITORY_OWNER: "owner",
        GITHUB_OUTPUT: output,
        ...env,
      },
    },
  );
  const lines = (file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  return {
    status,
    stderr,
    calls: lines(log).map((line) => JSON.parse(line)),
    outputs: Object.fromEntries(lines(output).map((line) => line.split(/=(.*)/s).slice(0, 2))),
  };
}
