# Status

## Done
- Research and plan: https://claude.ai/artifact/KA2VU67rHhyvx5bWGK8zBZ
- Phase 0 probe script (`tools/probe.sh`) and bootstrap (`tools/get.sh`), tested on generic Linux.

## Next
- User runs the one-liner on the Steam Frame and sends `~/frame-cord-report.txt`.
- Read the report; choose the window route and the game capture route; write the Phase 1 spec.

## Required for the v1 beta (user requirements)
- Full docs: README with screenshots, CONTRIBUTING (setup, build, test on a Frame), ARCHITECTURE, TESTING checklist, CHANGELOG.
- Update check on app start, update with rollback.
- Upstream watch: pinned Vesktop version, scheduled CI bump PRs gated by tests.

## Known leftovers
- `get.sh` downloads `main` without a checksum. Phase 1 moves to tagged releases with SHA-256 checks, like Babble.
