# all-dai-sdd — The Enforced, Templated Protocol

This is the contract. all-dai-sdd is not a suggestion or a set of habits — it is a **protocol**
with three properties that the tooling guarantees:

1. **Templated** — every board item is authored from a canonical template. The template is a
   file; the required structure is a machine-readable spec; the two are kept in lock-step.
2. **Enforced** — the templates, the dependency chain, and the code↔task link are checked by
   gates that *block*, not gates that advise.
3. **Traceable** — every shipped artifact resolves, parent by parent, back to a verbatim user
   prompt. Nothing ships uncited.

> Principle (already true for page templates, now true for every tier):
> **the template is the file; the spec is the contract; the gate enforces both.**

---

## The ten tiers

Each column **is** the parent type of the next. Items never change column; `task.status`
carries lifecycle state (`TODO → IN_PROGRESS → DONE` / `BLOCKED`).

```
IN → RS → PC → VP → SS → DO → EP → TK → VC → AR
```

| Tier | Column | Template |
|------|--------|----------|
| IN | Intake | [templates/columns/IN.md](templates/columns/IN.md) |
| RS | Research & References | [templates/columns/RS.md](templates/columns/RS.md) |
| PC | Problem & Customer Segment | [templates/columns/PC.md](templates/columns/PC.md) |
| VP | Value Proposition | [templates/columns/VP.md](templates/columns/VP.md) |
| SS | Solution Specs & Scenarios | [templates/columns/SS.md](templates/columns/SS.md) |
| DO | Desired Outcomes | [templates/columns/DO.md](templates/columns/DO.md) |
| EP | Epics | [templates/columns/EP.md](templates/columns/EP.md) |
| TK | Tasks | [templates/columns/TK.md](templates/columns/TK.md) |
| VC | Validation Criteria | [templates/columns/VC.md](templates/columns/VC.md) |
| AR | Artifacts | [templates/columns/AR.md](templates/columns/AR.md) |

---

## Templated — where the templates live and how they stay honest

- **The files:** [`templates/columns/*.md`](templates/columns/) — one per tier, with the exact
  required front matter and section headers, plus guidance for each.
- **The spec:** `V2_TEMPLATES` in [`loop.mjs`](loop.mjs) — the same required sections and
  front-matter keys, as data.
- **The link:** [`templates/columns/generate.mjs`](templates/columns/generate.mjs) regenerates
  the files from that spec, so a template can never silently diverge from what the gate checks.

To author an item: copy the tier's template, fill every `_TODO_` section (no empties), set
`parent_uuid`, run `--stamp-uuids`, then `--advance`.

---

## Enforced — the four gates that block

| Gate | Runs on | Blocks when | Command |
|------|---------|-------------|---------|
| **Template gate** | every `--advance` | a required section or front-matter key for the item's tier is missing (`verifyV2Template`) | `loop.mjs --advance <id>` |
| **Chain gate** | every `--advance` + full-board sweep | `parent_uuid` is missing, dangling, or points at the wrong parent tier; duplicates; uncited artifacts | `loop.mjs --trace-audit` |
| **Review gate** | before the Ralph loop runs | the board has not been human-approved (`--request-review` → `--greenlight`) | `loop.mjs --greenlight` |
| **Hardening gate** | `--next` at 100% + every `git commit` | no `specs/<slug>/hardening.manifest.json`, an invariant without a guard that names it and scans a protected path, a touched directory neither protected nor waived, or a red guard at the current board state ([`hardening.mjs`](hardening.mjs)); at commit, [`sdd-guard-gate.mjs`](sdd-guard-gate.mjs) runs the guards whose protected paths are staged | `loop.mjs --harden` / `--harden-check`, `sdd-guard-gate.mjs --staged` |
| **Anti-rubber-stamp gate** | every VC/VA `--advance`, after the validation commands | **default `enforce`** (SOP since 2026-09-02): the VC has no `red_proof_command`, its guard stays green under the declared mutation, a cap readback never engages (<25%) or has no headroom (>95%), a cited guard is contract-only / mocks the unit under test, or a checklist tick is not traced to a `--check-item` record whose concrete values reproduce in the gate's own run (`review-gate.mjs`, four checks). `--review-gate soft|off` is an explicit, logged opt-out | `loop.mjs --review <id> [--no-run]` |
| **Commit gate** | every `git commit` | an **enforced** initiative has feature code staged with no task in-progress ([`sdd-commit-gate.sh`](sdd-commit-gate.sh)) | — |

### Standard operating procedure — adversarial review + file what you find

These are not per-initiative options; they are how every board runs:

1. **Every VC tick is re-derived, never trusted.** `--check-item` is the only sanctioned tick.
   At `--advance` the review gate (default `enforce`) re-runs the validation commands itself and
   requires every ticked box to trace to a `[CHECK-ITEM n/N]` record whose concrete values
   (hashes, counts, paths, "N passed", HTTP statuses) reproduce in that fresh run. A ticked box
   with no record, a hand-edited tick, one run pasted under two boxes, an `/api/...` path no
   command touched, or prose with no value is an **issue** and the item does not move.
2. **Every guard must have been seen red.** A VC declares `red_proof_command:` /
   `red_proof_files:` (`--declare-red-proof`); the gate mutates, requires red, byte-restores,
   requires green. A guard never seen red proves nothing.
3. **Supervisors do live readbacks, not existence checks.** Drive the real endpoint, read the DB
   row, open the screenshot. The gate proves a guard CAN fail — it does not prove the guard
   covers the real code path. `node loop.mjs --review <id> [--no-run]` is the sweep command.
4. **Findings become tickets, immediately.** Anything found outside the current item — by the
   worker, the supervisor, UAT, or a stakeholder — is filed with `--intake` (never fixed
   silently, never deferred to "a follow-on initiative"), lands as an `IN-NNN` card, and is
   triaged (`--triage INT-NNN --target-type TK --validation-kind <ui|api|data>`) into a TK+VC
   pair the loop works autonomously. `--next` returns `awaiting-triage` until the queue is empty;
   a board is not complete while intake is pending. The Ralph worker prompt carries this as
   rule 5d.
5. **Priority beats filing order** (owner ruling 2026-09-03, VC-053). The sequencer serves open items by priority band
   (`critical > high > normal > low`, then key number), read from `priority:` front matter or
   inherited down the parent chain (`intake_priority:` set at triage is the default). Set it with
   `--prioritize <KEY> --priority <band>`; inspect the order with `--priorities`. Repairs to
   all-dai-sdd itself (gate false positives, worker hangs, command-extraction holes) are
   legitimately `critical` — a broken loop blocks every ticket queued behind it.

### The commit gate — code must trace to a task

[`sdd-commit-gate.sh`](sdd-commit-gate.sh) is a portable, self-contained gate. Wire it into a
host repo's pre-commit hook:

```sh
sh .claude/skills/all-dai-sdd/sdd-commit-gate.sh || exit 1
```

It reads `.sdd-state.json` from the git root and, for the current initiative:

- **A task is in-progress** → pass.
- **No task in-progress, but `src/ apps/ packages/` code is staged:**
  - initiative has `"enforce": true` → **commit BLOCKED** ("start a task first").
  - initiative is `soft` (no flag) → **loud warning**, commit allowed.
- No feature code staged (docs, config, tests only) → pass.

**Enforcement is opt-in per initiative** — the hard block is a deliberate choice, not a default,
so it never surprise-blocks unrelated commits or in-flight work:

- Boards default to `soft` (`enforce` absent/`false`) → **warn only**.
- Turn on the hard block for a dedicated initiative with `"enforce": true` in `.sdd-state.json`.
- Opt back out any time with `"enforce": false`.
- Emergency bypass for one commit (discouraged): `git commit --no-verify`.

> Why opt-in: an `enforced` initiative that is idle blocks *any* staged feature code, including
> commits that belong to a different initiative or a hotfix. Keep it on only for a board whose
> work you want strictly gated to its tasks.

---

## Traceable — nothing ships uncited

A VC passing its typed acceptance criteria scaffolds its AR with `status: TODO` and a citation
checklist. The AR cannot reach `DONE` until `verifyV2Artifact` passes:

- `code` → every cited file exists **and** carries the parent VC's uuid/key in a decorator comment
- `media` → per-asset metadata block: file name + sha256 + byte size
- `report` → at least two resolvable links

An empty scaffold can never count as shipped. `--trace-audit` sweeps the whole board and exits
non-zero on any ghost (dangling ref, broken chain, uncited artifact, missing stamp).

---

## The loop, start to finish

```bash
node loop.mjs --scaffold-v2 <slug> --name "<Initiative>"   # 10-tier board (reviewGate: enforce by default)
# author IN→AR from templates/columns/*, then:
node loop.mjs --stamp-uuids
node loop.mjs --trace-audit            # chain + template + citation sweep (must be clean)
node loop.mjs --request-review         # surface board + dashboard; loop stays BLOCKED
node loop.mjs --greenlight             # HUMAN go-ahead — only now does work start
node loop.mjs --next                   # serve the next VC with its full parent chain
# ...implement against the in-progress task; commit gate keeps code traced...
node loop.mjs --advance <id>           # template + chain gates verify before it moves
# ...at 100%: --regress, --retro, then HARDEN before the close-out page...
node loop.mjs --harden                 # assess the AR-cited surface -> specs/<slug>/hardening.manifest.json
#   declare HG-NNN invariants (component | pattern | convention) -> protects[] -> guard test + redProof
node loop.mjs --harden-check           # verify + run every guard; --next refuses `complete` until green
node .claude/skills/all-dai-sdd/sdd-guard-gate.mjs --staged   # what pre-commit [7c] runs forever after
```
