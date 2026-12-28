// Where t3code-extras is published. The update notice checks this repository's latest release.
// (install.sh and uninstall.sh, being shell scripts, carry their own copy.)
export const REPOSITORY = "ErnestasFil/t3code-extras";
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`;
// Where the T3 nightly check records which T3 Code builds work with which release: a check run of this name
// on this commit (docs/t3-nightly-check.md). The same values as in scripts/t3-nightly.mjs, which writes it
// (a unit test compares them).
export const T3_CHECK = { name: "T3 nightly check", commit: "b2200b8af58e671b1dc30a6c2d45e3cf8ad6394d" };
