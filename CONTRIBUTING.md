# Contributing

Thanks for helping. Frame Cord is Vesktop plus a patch queue, so most changes are changes to a patch. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first, and [docs/TESTING.md](docs/TESTING.md) for the tests. [docs/DECISIONS.md](docs/DECISIONS.md) lists choices already made and why.

## Set up

You need git, node >= 22, pnpm (`corepack enable`), cmake and g++. For our tests you also need Playwright Chromium, ffmpeg and xvfb (see TESTING.md). An ARM64 or x64 Linux host works.

```bash
app/build.sh --check     # patches apply, upstream checks pass, our tests pass
app/build.sh             # the same, then builds app/out/frame-cord-<version>-arm64.tar.gz
```

## Changing a patch

The patches in `app/patches/` are `git format-patch` output on top of the pinned Vesktop commit (`VESKTOP_COMMIT` in `app/UPSTREAM`). To change one, work in a tree where each patch is a commit:

1. Make the tree: clone Vesktop, check out `VESKTOP_COMMIT` and run `git am <repo>/app/patches/*.patch`, which gives one commit per patch. (`app/build.sh --keep DIR` is for looking at the result only: it **deletes `DIR` first**, builds the whole package unless you add `--check`, and leaves the patches staged rather than committed, so step 4 does not work from it.)
2. Edit the code in the tree and commit it. Put each change in the commit of the patch it belongs to (for example with `git commit --fixup` and `git rebase -i --autosquash`), or add a new commit for a new patch.
3. Run `pnpm install` and `pnpm test` in the tree for the upstream checks.
4. Write the patches back into the repo. This is the command we use, with `<VESKTOP_COMMIT>` from `app/UPSTREAM`:

   ```bash
   cd <tree> && git format-patch -q --no-signature --zero-commit -o <repo>/app/patches <VESKTOP_COMMIT>..HEAD
   ```

   `--zero-commit` keeps the diffs stable. If you removed or renamed a patch, delete the old file from `app/patches/` first.
5. In the repo, run `app/build.sh --check`. It applies the patches to a fresh clone and runs all tests.
6. Add or update tests in `app/tests/` for your change. Our code is in `src/main/frame*.ts`, `src/renderer/frame/` and `src/renderer/workers/vaapiH264.js` inside the tree.
7. Test on a Steam Frame if the change touches something only the device can check (list in TESTING.md).

Patch commit messages: a short subject (for example "Frame Cord: headset camera on demand ..."), then a few plain lines on what and why. New source files carry the GPL-3.0-or-later header.

## Changing the installer or launcher

`tools/install.sh` reaches installed headsets as soon as it is on `main`: each app start fetches it from there and runs `--refresh-launcher`. The only checks on the device are `bash -n` and `--help`, and `install.sh --rollback` does not undo it. Run `tests/install.test.sh` and treat a merge like a release. If you change the launcher text inside it, raise `frame-cord-launcher-version` so the app also refreshes old launchers from the copy it ships with.

**Never revert it to an older launcher version.** The app ships its own copy and puts a newer launcher back, so the two would replace each other at every start (seen with stand-ins on Dec 24). Take a bad launcher back with a fixed one and a higher number.

## Releasing

CI publishes a release from `main` when `app/VERSION` names a version that has no release yet. The tag is `app-v<app/VERSION>`.

**Version numbers** (the owner's choice, Dec 24): `first.second.third`, on our own count and independent of Vesktop's.

| Number | Goes up for |
| --- | --- |
| First | 1.0.0 when everything on the roadmap is done, later a big overhaul or very many new features at once |
| Second | Bigger changes and new features |
| Third | Small fixes and optimizations |

Up to Dec 24 versions were called like `1.7.3-frame.25` (Vesktop's version, then our counter). That one counts as 0.25.0 and the next one is 0.26.0. The installer knows this (`version_key` in `tools/install.sh`): without it 0.26.0 would look older than 1.7.3. Never publish an old-style name again.


- **Do not start the `app` workflow by hand on a branch:** a manual run builds and publishes a release from that branch.
- To release: change `app/VERSION` in your pull request (or a follow-up commit). When it reaches `main` and all checks pass, the release is built and published.
- If you do not bump it, `main` builds and tests but publishes nothing.
- The launcher on every Frame picks up the new release on its next start.

Before you push a version bump, `app/build.sh --check` must pass locally or on the pull request, and after the merge watch both the `app` and `ci` workflows: the release appears only if `app` passes.

## Rolling back

- On one headset: `~/.local/share/frame-cord/install.sh --rollback` swaps to the previous version and stops the background update from installing the one you left. `install.sh` (no argument) updates again. Only two versions are kept.
- For everyone: there is no "unpublish" step in CI. Revert the change on `main`, raise `app/VERSION` and let CI publish the fixed release; installed launchers never downgrade. The owner can delete a bad release on GitHub, which stops new installs of it but does not remove it from headsets that have it.

## Vesktop bumps

`.github/workflows/vesktop-bump.yml` runs every Monday at 06:00 UTC (and on demand). If there is a newer Vesktop release, it runs `tools/bump-vesktop.sh`, which updates:

- `tools/try-vesktop.sh` (version and SHA-256 of the ARM64 tarball), and
- `app/UPSTREAM` (tag and commit),

and opens a pull request `bump/vesktop-<version>`. The app check on that pull request shows whether the patches still apply. If one does not, fix it as described above. Before merging, run the device checks on the Frame. You can run `tools/bump-vesktop.sh [version]` yourself; it prints the new version, or nothing if the pins are current.

## Commits and pull requests

- Short subject in the imperative, no trailing full stop needed, for example "Launcher restarts Frame Cord after a crash, and updates refresh the launcher". Release commits are named after the version, for example "frame.8: ffmpeg dies with the app; headset camera feed only while needed".
- Add a few plain lines on what changed and why when it is not obvious.
- Shell scripts must pass `shellcheck -S warning` (CI checks this).
- Keep docs in step with the code. Write short, plain sentences, and only facts you checked.

## Licence

Frame Cord is licensed under the GNU General Public License v3.0 or later, see [LICENSE](LICENSE). By contributing you agree that your contribution is under the same licence. Vesktop and the other projects we build on keep their own licences (see the README credits).
