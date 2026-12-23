# Frame Cord: start here

Frame Cord is Discord as a standalone app on the Valve Steam Frame headset: voice calls and Go Live of the game you are playing, with no PC. It is Vesktop (pinned) plus a patch queue, a SteamVR overlay helper in C++, and a bash installer and launcher. The repository is public.

## Your first job (set by the owner, Dec 23)

Read the entire plan, check that it is feasible, work out what has to be done, and prepare it all. Read everything below before changing anything, including [PERFORMANCE](docs/PERFORMANCE.md) and [OVERLAY-WINDOW](docs/OVERLAY-WINDOW.md) in full. Then:

1. **Check feasibility.** For the window, start with section 6 of [OVERLAY-WINDOW](docs/OVERLAY-WINDOW.md) (decided, verified, assumed, first headset test), then the steps in section 5. Go through both plans and mark each assumption as confirmed, refuted or only testable on the headset. The big open ones are listed in [ROADMAP](docs/ROADMAP.md#unproven-assumptions-to-check).
2. **Look at the code that is not on `main`** ([which draft holds what](docs/STATUS.md#code-that-is-not-on-main)) and decide how it gets there: order, rebases, patch numbers.
3. **Write the work plan** (tasks, order, dependencies, what needs the owner or the headset) into ROADMAP on a draft pull request, and show it to the owner with the open choices.
4. **Prepare** what can be done without the headset: builds, tests, test scripts. No merge, release or headset action without the owner's go-ahead.

## Read in this order

1. [docs/STATUS.md](docs/STATUS.md): where the project stands today, what is released, what is untested, open pull requests, known bugs.
2. [docs/ROADMAP.md](docs/ROADMAP.md): what comes next, the owner's wishes, what was rejected and why.
3. [docs/WORKING-RULES.md](docs/WORKING-RULES.md): the owner's standing rules. They apply to every change.
4. [docs/DEVICE.md](docs/DEVICE.md): **read before anything touches a headset.** Safety rules, how to test, measurements and lessons.
5. Before speed or window work: [docs/PERFORMANCE.md](docs/PERFORMANCE.md) and [docs/OVERLAY-WINDOW.md](docs/OVERLAY-WINDOW.md). Both describe code that sits in draft pull requests 9 and 8, not on `main`.
6. As needed: [ARCHITECTURE](docs/ARCHITECTURE.md), [TESTING](docs/TESTING.md), [CONTRIBUTING](CONTRIBUTING.md) (patches, release, rollback), [DECISIONS](docs/DECISIONS.md), [LITE-PLAN](docs/LITE-PLAN.md).

## Five things that will hurt if you miss them

1. **Merging to `main` reaches headsets.** There are two paths, and only the owner decides to merge either:
   - `app/**`: if `app/VERSION` names a version with no release yet, CI builds and publishes it, and every installed launcher picks it up.
   - `tools/install.sh`: ships **immediately**, without any version bump. Every app start downloads it from `main` and rewrites the launcher.

   Also: **never run the `app` workflow by hand** (`workflow_dispatch`) on a branch. That run publishes a release from whatever branch you pick.
2. **Never call `SetOverlayRaw` on the Frame.** It crashed SteamVR's compositor. Use Vulkan textures (`SetOverlayTexture`).
3. **No headset test without the smoke check first.** Build and automated tests pass, then a headless smoke over SSH, then an announced, time-limited test that switches itself off. Only then does the owner get one in-headset step. See [docs/DEVICE.md](docs/DEVICE.md).
4. **One chat at a time on the headset.** The hand-tracking project uses the same device. Before you install, restart or test, make sure no other session is using it; ask the owner if you cannot tell.
5. **Never invent a status or a number.** Say "not verified" where you have not checked.

## Commands

```bash
app/build.sh --check          # patches apply, upstream lint and types, our tests
tests/install.test.sh         # installer against a fake GitHub
shellcheck -S warning tools/*.sh tests/*.sh app/*.sh app/tests/*.sh app/vr-probe/*.sh app/fc-overlay/*.sh
bash tools/check-sync.sh
```

What these need installed is in [docs/TESTING.md](docs/TESTING.md). If one of them cannot run where you are, say so and rely on CI for that part.

## Keep these true

Update STATUS, ROADMAP and DECISIONS in the same pull request as the change that makes them stale. A new session knows only what is in this repository.
