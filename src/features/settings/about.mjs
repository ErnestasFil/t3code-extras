// What the "T3 Code Extras" header in Settings > Labs says about the build that patched T3 Code.
// Worked out when the patch is made (from src/build-info.mjs) and baked into the patched chunk, so
// the page shows the version that actually patched T3, not whatever is installed now.
//
//   release (bundled, with a version):  "v0.4.0", a GitHub link and that release's notes
//   checkout (not bundled):              "dev build <codeHash>" and a GitHub link
import { REPOSITORY } from "../../repository.mjs";

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REPOSITORY_NAME = /^[\w.-]+\/[\w.-]+$/;

export function aboutInfo(build, repository = REPOSITORY) {
  if (!REPOSITORY_NAME.test(repository)) throw new Error(`not a GitHub repository: ${repository}`);
  const github = `https://github.com/${repository}`;
  const codeHash = /^[0-9a-f]{6,64}$/.test(String(build?.codeHash ?? "")) ? build.codeHash : "unknown";
  const version = String(build?.version ?? "");
  if (build?.bundled === true && VERSION.test(version))
    return {
      repository,
      release: true,
      version,
      codeHash,
      label: `v${version}`,
      tooltip: `t3code-extras ${version} (${codeHash}) patched this T3 Code`,
      github,
      releaseNotes: `${github}/releases/tag/v${version}`,
    };
  return {
    repository,
    release: false,
    version: VERSION.test(version) ? version : null,
    codeHash,
    label: `dev build ${codeHash}`,
    tooltip: `t3code-extras${VERSION.test(version) ? ` ${version}` : ""} from a checkout, not a release`,
    github,
    releaseNotes: null,
  };
}
