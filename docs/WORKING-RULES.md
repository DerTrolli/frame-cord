# Working rules

These are the owner's standing rules (GitHub: DerTrolli), as they apply to Frame Cord.

## Product
- It must feel like a finished product, not "vibe coded": every button works, one consistent look, tested before it is shown.
- One style, the **Trolli Tools style sheet**: [docs/STYLE.md in frame-hand-tests](https://github.com/DerTrolli/frame-hand-tests/blob/main/docs/STYLE.md). Apply it and the Trolli Tools branding to everything we are allowed to brand (not to Discord's own page). If a case is not covered, extend the sheet; do not make a one-off look. The installer's terminal colours follow its section 14.
- Only better versions ship. Do not keep a setting that brings an old behaviour back; remove the old one.
- Installing must be one line in Konsole, in the home folder, without sudo.

## Truth
- Never estimate. Report only checked numbers and states, otherwise "not verified".
- Do not accept a claim because the owner or an older note says it. Check it, correct it if it is wrong, say when you are unsure.
- Search for current evidence before stating a technical fact, and cite the source in the docs.
- Say what a number covers (which build, which game, how many runs, what date).

## Testing and delivery
- The device rules are in [DEVICE.md](DEVICE.md).
- No piecemeal installs: finish the fixes, then give the owner one combined update and one test round.
- Recordings and logs can contain personal data. Never commit recordings, serial numbers, addresses or user names; the repository is public.

## Documents and history
- Keep README, STATUS, ROADMAP and DECISIONS current with the change that affects them.
- Releases go through `app/VERSION` on `main` ([CONTRIBUTING](../CONTRIBUTING.md#releasing)). Merging is the owner's call.
- The hand-tracking repos have promotion rules (what stays in a test repo, what reaches a fork). Frame Cord has no fork and no test repo: work goes to a branch and a draft pull request.

## Models and effort
- Sonnet for most work, Haiku only for mechanical tasks, Opus for large design and coordination. Fable only when the owner asks, or for a short consult on a problem Opus could not solve.
- "Ultracode" only for a single big job the owner asks for, not as a standing mode.
- Use subagents when they help, not by default.
