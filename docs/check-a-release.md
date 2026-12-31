# Check a release

[Back to README](../README.md)

You don't have to take our word for what is in a release. There are three ways to check it. The first two work for
releases after v0.7.16.

The checksum next to the download (`t3code-extras.mjs.sha256`) is not one of them: it comes from the same place as the
file, so it only shows that the download isn't damaged.

## Ask GitHub where a file was built

GitHub signs every release file while it is built. The signature says: this exact file came out of this repository's
release workflow, on its `main` branch. With the [GitHub CLI](https://cli.github.com), signed in:

```sh
gh release download --repo ErnestasFil/t3code-extras --pattern t3code-extras.mjs

gh attestation verify t3code-extras.mjs --repo ErnestasFil/t3code-extras \
  --signer-workflow ErnestasFil/t3code-extras/.github/workflows/release.yml \
  --source-ref refs/heads/main
```

"Verification succeeded" is what you want to see. An error means that the file wasn't built here, or was changed
afterwards: don't use it. It works the same for the zip, `install.sh` and `uninstall.sh`, and for the copy you have
installed: `~/.t3code-extras/t3code-extras.mjs`.

The signature names the commit the release was started from. The release's own commit, "Release v…", comes right after
it and only raises the version number.

## Build it yourself and compare

The same source always gives the same `t3code-extras.mjs`, byte for byte. With Node.js 24 (what releases are built
with) and the version you want to check:

```sh
git clone --branch v1.2.3 https://github.com/ErnestasFil/t3code-extras.git
cd t3code-extras
npm ci --omit=dev --ignore-scripts
npm run build
shasum -a 256 dist/t3code-extras.mjs
```

Compare the result with the sha256 that GitHub shows next to `t3code-extras.mjs` on the
[release page](https://github.com/ErnestasFil/t3code-extras/releases/latest). Only this file can be compared like that:
the zip also contains the time it was made. The zip has the same `t3code-extras.mjs` inside.

## Read it

`t3code-extras.mjs` isn't minified. It is the source from this repository in one file, with a comment above each part
that names the file it comes from, so you can open it in any editor and read what it does.

## How a release is made

The [release workflow](../.github/workflows/release.yml) is split into parts that can do little each:

| Part                            | npm packages                   | May                     |
| ------------------------------- | ------------------------------ | ----------------------- |
| Pick the version                | None                           | Read                    |
| Lint and tests                  | All                            | Read                    |
| Build the bundle                | Only the ones the bundle needs | Read                    |
| Make and sign the release files | None                           | Read, sign              |
| Commit the version and publish  | None                           | Write to the repository |

- The install scripts of packages never run, and every GitHub action is fixed to one exact version.
- Each part checks the sha256 of the files it gets from the one before, and refuses files it doesn't expect.
- What this can't rule out: a bad version of one of the few packages that make the bundle (`esbuild`, `acorn` and
  `acorn-walk`, each fixed to one version by its checksum in `package-lock.json`) could still change the bundle
  itself. That is what reading it is for.

[Back to README](../README.md)
