#!/usr/bin/env node
/**
 * ralph-run.mjs — Stateless external loop runner for all-dai-sdd
 *
 * Solves the "long-session attention decay" problem: instead of running Claude
 * in one continuous conversation until the board is 100% Done (risking drift
 * and rubber-stamping as the context window fills), this runner drives each
 * task as an independent, fresh claude -p invocation.
 *
 * Flow per task:
 *   1. loop.mjs --next          → JSON with next incomplete task
 *   2. Build a focused prompt   → task spec + failure context + advance sigil instructions
 *   3. claude --print --max-turns 30 < prompt  → Claude works the task
 *   4. Parse ADVANCE_READY sigil from output    → extract evidence
 *   5. loop.mjs --advance <id> --evidence "..."  → gate checks + board write
 *   6. On failure → log to .sdd-failures.log, inject into next task's prompt
 *
 * Usage:
 *   node ralph-run.mjs                           # run until done or first failure
 *   node ralph-run.mjs --initiative <slug>       # target a specific initiative
 *   node ralph-run.mjs --max-tasks <n>           # stop after N tasks (default: unlimited)
 *   node ralph-run.mjs --max-turns <n>           # claude turns per task (default: 60)
 *   node ralph-run.mjs --task-timeout-min <n>    # wall-clock minutes per task (default: 12)
 *   node ralph-run.mjs --no-skip-permissions     # do NOT pass --dangerously-skip-permissions
 *                                                #   (default is to pass it — unattended --print
 *                                                #   runs DENY non-allowlisted tools, killing tasks)
 *   node ralph-run.mjs --dry-run                 # print prompts, no claude invocations
 *   node ralph-run.mjs --claude <path>           # override claude executable (default: claude)
 *
 * Requirements:
 *   - `claude` CLI installed and on PATH (https://claude.ai/claude-code)
 *   - DATASPHERES_API_KEY set in ~/.dataspheres.env or .env
 *   - .sdd-state.json initialised (node sdd-conductor.mjs init)
 */

import { execSync, spawnSync } from 'node:child_process';

/** Per-task wall-clock, so an outlier is visible against the run's own median. */
const taskDurations = [];
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// spec: TK-051 | artifact: VC-051 | initiative: context-ledger — wall-clock accountability: the
// worker transcript is persisted (never discarded), every task prints a
// decomposition line, and slow tasks emit a structured record naming the sink.
import {
  parseStreamTranscript, persistWorkerRun, decompositionLine, topTimeSink,
  isSlowTask, slowTaskRecord, appendStructuredFailure,
} from './run-metrics.mjs';
import { fileURLToPath as __fileURLToPath } from 'node:url';
import { runWorker, hitMaxTurns, isProcessEntry, classifyWorkerFailure, infraBackoffMs } from './worker-exec.mjs';

// ── CLI args ──────────────────────────────────────────────────────────────────
let initiativeSlug = null;
let maxTasks = Infinity;
let dryRun = false;
let claudeExe = 'claude';
let claudeModel = process.env.SDD_CLAUDE_MODEL || 'opus';
let maxTurns = 60;            // heavy scrub/refactor tasks blow past 30
let taskTimeoutMin = 12;   // median task is ~4m; a task at 3x median is hung, not slow      // per-task wall clock (was a hard 10 min)
// Unattended runs MUST skip interactive permission prompts: in --print mode a
// non-allowlisted tool call is DENIED (never prompted), so tasks silently fail
// with "no ADVANCE_READY sigil". Default ON — this runner exists for unattended
// operation. Opt out with --no-skip-permissions under a fully-allowlisted
// settings.json.
let skipPermissions = true;

for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--initiative' && process.argv[i + 1]) initiativeSlug = process.argv[++i];
  else if (process.argv[i] === '--max-tasks' && process.argv[i + 1]) maxTasks = parseInt(process.argv[++i]);
  else if (process.argv[i] === '--max-turns' && process.argv[i + 1]) maxTurns = parseInt(process.argv[++i]);
  else if (process.argv[i] === '--task-timeout-min' && process.argv[i + 1]) taskTimeoutMin = parseInt(process.argv[++i]);
  else if (process.argv[i] === '--dry-run') dryRun = true;
  else if (process.argv[i] === '--no-skip-permissions') skipPermissions = false;
  else if (process.argv[i] === '--claude' && process.argv[i + 1]) claudeExe = process.argv[++i];
}

// ── Paths ─────────────────────────────────────────────────────────────────────
function findGitRoot() {
  try { return execSync('git rev-parse --show-toplevel', { encoding: 'utf-8' }).trim(); }
  catch { return process.cwd(); }
}

const GIT_ROOT = findGitRoot();
const SKILL_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const LOOP_MJS = path.join(SKILL_DIR, 'loop.mjs');
const FAIL_LOG = path.join(GIT_ROOT, '.sdd-failures.log');

function loop(...extraArgs) {
  const base = ['node', LOOP_MJS];
  if (initiativeSlug) base.push('--initiative', initiativeSlug);
  return [...base, ...extraArgs];
}

// ── Failure log ───────────────────────────────────────────────────────────────
function appendFailure(taskId, taskKey, reason) {
  const entry = `[${new Date().toISOString()}] ${taskKey || taskId} — ${reason}\n---\n`;
  fs.appendFileSync(FAIL_LOG, entry, 'utf-8');
}

// spec: TK-051 — the slow-task record is posted to the board item as well, so
// the "why was this 25 minutes" answer lives where the task is reviewed.
function postSlowTaskComment(taskId, record) {
  try {
    const text = `⚠ WALL BUDGET (TK-051): task exceeded ${record.timedOut ? 'its wall-clock ceiling' : '4x the running median'} — top time sink: ${record.sink}\n\n\`\`\`json\n${JSON.stringify(record, null, 2)}\n\`\`\``;
    const r = spawnSync('node', [
      LOOP_MJS, ...(initiativeSlug ? ['--initiative', initiativeSlug] : []),
      '--post-comment', taskId, '--comment-text', text,
    ], { encoding: 'utf-8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    const idm = /"commentId":"([^"]+)"/.exec(r.stdout || '');
    console.log(`   📌 slow-task record posted to board${idm ? ` (comment ${idm[1]})` : r.status !== 0 ? ' — post FAILED: ' + (r.stderr || r.stdout || '').slice(0, 120) : ''}`);
    return idm ? idm[1] : null;
  } catch (e) {
    console.log(`   ⚠ slow-task board comment failed: ${e?.message?.slice(0, 120)}`);
    return null;
  }
}

function recentFailures(n = 5) {
  if (!fs.existsSync(FAIL_LOG)) return '';
  const lines = fs.readFileSync(FAIL_LOG, 'utf-8').split('\n');
  return lines.slice(-Math.min(lines.length, n * 10)).join('\n');
}

// ── Prompt builder ────────────────────────────────────────────────────────────
function buildPrompt(task, failures, hierarchy) {
  const failCtx = failures
    ? `\n## Recent Failures (do NOT repeat these mistakes)\n\`\`\`\n${failures}\n\`\`\`\n`
    : '';

  // --next ships the full parent chain (schema 2) for exactly this purpose:
  // a VC's spec is often thin and delegates the implementation detail to its
  // parent TK. Inline the nearest parent IN FULL and the rest as titles.
  // Without this, headless runs BLOCK on "parent TK not implemented"
  // (VC-031 burned 3 strikes this way on earc-wsm, 2026-08-30).
  let parentCtx = '';
  if (Array.isArray(hierarchy) && hierarchy.length) {
    const chain = hierarchy.filter(a => !a.broken);
    const nearest = chain[0];
    const rest = chain.slice(1).map(a => `- ${a.key || a.type}: ${a.title}`).join('\n');
    if (nearest) {
      parentCtx = `\n## Parent spec (${nearest.key || nearest.type} — the implementation this item validates)\n${nearest.content}\n`
        + (rest ? `\n## Ancestor chain (titles only)\n${rest}\n` : '');
    }
  }

  return `You are the all-dai-sdd loop runner. Your job is to complete the following task and output the ADVANCE_READY sigil when done.

## Task
Key: ${task.key || task.type}
ID:  ${task.id}
Title: ${task.title}

## Task Content (full spec)
${task.content}
${parentCtx}${failCtx}
## Scope rule — a VC OWNS its parent TK's implementation
If the code this VC validates has NOT landed in the tree, that is NOT a blocker —
it IS the work. Implement the parent TK spec above (respect every boundary rule
it states), then run this VC's validations honestly. Output BLOCKED only for a
genuine external gate: a contradiction in the specs, a missing owner decision,
or infrastructure you cannot control. "Parent task not done" is never a valid
BLOCKED reason.

## Instructions

1. READ the task content above carefully. Understand what is required.
2. WORK THE CHECKLIST ONE ITEM AT A TIME. For EACH unchecked checklist item, in order:
   a. Do the real work for that single item (write code, run the test, capture the screenshot)
   b. Verify it with its own evidence:
      node "${LOOP_MJS}" --check-item ${task.id} --item <N> --evidence "<real output for THIS item>"
   c. Only move to the next item after --check-item succeeds.
   --advance will REJECT the task if any box was not earned this way.
3. Task-type specifics:
   - For EX tasks: implement the code (add the spec front-matter comment to every file), verify files exist, run a smoke test
   - For VA tasks: run each acceptance criterion via --check-item, measure actual results vs thresholds; UI flows need Playwright runs + fresh screenshots of before/during/after states
   - For RS tasks: search the web for evidence, populate all required sections with real findings
   - For EP tasks: confirm all child EX+VA tasks are Done, verify epic AC
   - For AR tasks: the artifact must EMBED content — full file text in <pre><code> blocks,
     every cited file listed in single-line <code> tags AND carrying a decorator comment
     that names the parent VC key (e.g. "// artifact: VC-004"), plus raw test output.
     PATCH the task content via the API or loop tooling before advancing.
5. TYPED EVIDENCE REQUIREMENTS — your final evidence text is machine-gated by the
   task's validation_kind (read it from the task content front matter). Include:
   - api: quote the literal /api/... endpoint path(s) you exercised AND the HTTP
     status codes returned (e.g. "GET /api/v2/... -> 200").
   - data: use persisted-state vocabulary with real numbers — counts, rows, records,
     fields READ BACK after the change (e.g. "0 hits", "965 passed", "row count 3"),
     AND the evidence MUST contain a digit immediately followed by the word passed
     (e.g. "5 passed", "12 passed") — the gate regex is \d+ passed, ADJACENT. "5 of 5
     checks passed" does NOT match; "exited 0" does NOT count for data kind (it counts
     only for pure build/general kinds). When the command is a probe, restate its
     result as "N passed" yourself. This exact wording burned 6 strikes on earc-wsm.
   - ui: fresh on-disk screenshot paths (<24h, repo-root-relative, no globs) + the
     Playwright "N passed" line; interaction flows need at least 2 screenshots — AND
     the screenshots must be DURABLY UPLOADED by passing them to the loop call:
     --advance <id> --evidence "..." --attach "path1.png,path2.png". Evidence that
     names screenshots without --attach fails the durable-attachment gate (3 more
     strikes burned the same day).
   - benchmark: measured values WITH UNITS compared to the AC threshold.
   Evidence missing its kind's markers is REJECTED even when the commands passed.
5b. ANTI-RUBBER-STAMP GATE (VC/VA only; owner ruling 2026-09-02; wiring: TK-016 / VC-016, initiative context-ledger) — --advance runs a review
   after the validation commands and, in enforce mode, REJECTS a guard that has never been
   seen red. Before the sigil you MUST declare a red proof on the VC:
     node "${LOOP_MJS}" --declare-red-proof ${task.id} \
       --red-proof-command "node .claude/skills/all-dai-sdd/mutate.mjs <file-under-test> --find \"<exact literal>\" --replace \"<broken literal>\"" \
       --red-proof-files "<file-under-test>"
   Pick a mutation that breaks the BEHAVIOUR the VC claims (a cap -> 10x the cap, a hash
   input dropped, a sort key inverted). The gate snapshots the files, runs the mutation,
   re-runs your validation command and requires it to FAIL, then byte-restores and re-runs
   green - so a mutation your test cannot see is rejected as vacuous. Also: every
   "<measured> tokens (cap N)" style readback must show the cap engaged (include the
   over-cap input on the same line, e.g. "raw=48160 -> built=23914 (budget 24000)", or
   land exactly on it); a cap that is never crossed is flagged unless you pass
   --engagement-waiver "<why>". At least one test must execute the code path -
   assertions against readFileSync'd source text alone are contract-only and fail.
5c. CHECKLIST INTEGRITY (owner ruling 2026-09-02: "even if it is checked, double check it
   is legit"). The gate re-derives EVERY ticked box from its --check-item comment and
   re-runs your validation commands itself, then requires the record's concrete values
   (hashes, counts, file paths, "N passed", HTTP statuses) to REPRODUCE in that fresh run.
   So: (a) tick boxes ONLY via --check-item, never by editing content; (b) paste values
   copied from the actual output - a hash or count typed from memory will not reproduce
   and the tick is rejected; (c) never mention an /api/... path in evidence unless a
   validation command actually hit it (its path must appear in the run output or the
   command) - an untested route claim is an issue; (d) never paste one run under two
   boxes; (e) prose with no concrete value is not evidence. Each box gets its own
   readback line in the guard so each record can quote a distinct value.
5d. FILE WHAT YOU FIND (SOP, owner ruling 2026-09-02: "the whole point of all-dai-sdd is to add
   new issues as they arrive and fix them autonomously"). Any defect, contradiction, stale
   spec, broken route, flaky test or missing coverage you notice OUTSIDE the scope of the
   current VC is NOT yours to fix silently and NOT yours to ignore. File it as intake so it
   becomes a board item the loop will work:
     node .claude/skills/all-dai-sdd/loop.mjs --intake --intake-type instruction \
       --intake-priority high --intake-summary "<one line>" --intake-body "<what, where, how to reproduce>" \
       --initiative <slug>
   (types: instruction | uat-result | stakeholder-feedback). State in your evidence which
   INT-NNN you filed. Fix in-scope defects yourself; file the rest. A VC that passes while
   a known defect goes unfiled is a rubber stamp.
6. When ALL checklist items are individually verified, output the following sigil EXACTLY on its own line, followed by your overall evidence:

ADVANCE_READY
[EXECUTED]
<the command or action you ran>

[OUTPUT]
<real output — file paths, line counts, test results, measured values>

[VERDICT]
<what passed, what failed, what you fixed>

ATTACHMENTS (ui / media validation_kind — REQUIRED, this is the ONLY way to attach):
If this item's validation_kind is ui or media, add ONE line anywhere in your
evidence block, exactly in this form:

ATTACH: path/to/shot-1.png,path/to/shot-2.png

Rules that decide pass/fail — read them twice:
- Paths MUST be repo-root-relative and MUST already exist on disk when you emit
  the sigil (e.g. test-results/vc0NN-thing/ac1-thing.png). Bare filenames and
  globs are dropped and the durable-attachment gate then fails the task.
- The files MUST have been written by the run you just did (page.screenshot()
  during the Playwright run), not copied or reused from an older run.
- Do NOT write any other .png / .jpg filename anywhere in your evidence prose.
  The ui gate resolves EVERY image token it finds in the evidence text
  repo-root-relative, so one stray bare filename fails the whole advance even
  when your real attachments are perfect. Describe screenshots in words; put the
  actual paths ONLY on the ATTACH: line.
- Do NOT run --advance yourself. This runner performs the advance and forwards
  your ATTACH: paths to it.

IMPORTANT:
- The evidence MUST be at least 200 characters
- Do NOT use boilerplate like "job ran", "file saved", "no errors", "all done"
- Include real file paths, actual command output, or measured numbers
- If the task FAILS (cannot be completed), output BLOCKED instead of ADVANCE_READY,
  followed by a clear explanation of what is blocking it
`;
}

// ── Advance sigil parser ──────────────────────────────────────────────────────
function parseClaudeOutput(output) {
  const advIdx = output.indexOf('ADVANCE_READY');
  if (advIdx !== -1) {
    let evidence = output.slice(advIdx + 'ADVANCE_READY'.length).trim();
    // ATTACH: line — the ONLY channel the task agent has to hand result files to
    // this runner. Before it existed, the runner built --advance with --evidence
    // alone, so ui/media VCs could never satisfy the durable-attachment gate no
    // matter what the agent did: it burned 3 strikes on VC-011 and 3 on VC-012
    // for the same reason. The line is stripped out of the evidence text because
    // the ui gate resolves EVERY *.png token in evidence repo-root-relative, and
    // a bare filename left in the prose fails the very gate we are satisfying.
    const attachments = [];
    evidence = evidence.replace(/^[ \t]*ATTACH:[ \t]*(.+)$/gim, (_m, list) => {
      for (const p of String(list).split(',')) {
        const t = p.trim().replace(/^["']|["']$/g, '');
        if (t && !t.includes('*') && !attachments.includes(t)) attachments.push(t);
      }
      return '';
    }).trim();
    return { action: 'advance', evidence, attachments };
  }
  const blockedIdx = output.indexOf('BLOCKED');
  if (blockedIdx !== -1) {
    const reason = output.slice(blockedIdx + 'BLOCKED'.length).trim();
    return { action: 'blocked', reason };
  }
  return { action: 'unknown', raw: output.slice(-500) };
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('\n━━━ ralph-run: all-dai-sdd external loop runner ━━━');
  if (dryRun) console.log('  DRY RUN — no claude invocations, no board writes\n');
  if (initiativeSlug) console.log(`  Initiative: ${initiativeSlug}`);
  console.log(`  Loop script: ${LOOP_MJS}`);
  console.log(`  Claude exe:  ${claudeExe} (max-turns ${maxTurns}, timeout ${taskTimeoutMin}m/task, skip-permissions ${skipPermissions})`);
  console.log(`  Fail log:    ${FAIL_LOG}\n`);

  // Verify loop.mjs exists
  if (!fs.existsSync(LOOP_MJS)) {
    console.error(`✗ loop.mjs not found at ${LOOP_MJS}`);
    process.exit(2);
  }

  let tasksCompleted = 0;
  let consecutiveFailures = 0;
  const MAX_CONSECUTIVE_FAILURES = 3;
  // spec: TK-094 / VC-932 | spec: TK-001 / VC-001 | initiative: ari-runtime-hardening
  //   - per-task backoff attempts; the map key is task.id, incremented on each
  //   infrastructure retry so the exponential backoff (30s, 60s, 120s, cap 5m) grows.
  const infraRetries = new Map();

  // Tasks that died on "Reached max turns" get ONE retry at double the budget
  // before counting as a consecutive failure — heavy refactor tasks routinely
  // need more turns than the default.
  const turnBoost = new Map(); // taskId -> multiplier

  while (tasksCompleted < maxTasks) {
    // ── Step 1: get next task ──────────────────────────────────────────────
    // --next runs board reconciliation (many API writes) — it can legitimately
    // take minutes, and its JSON includes full hierarchy content (>1 MB).
    // 30s/1MB caps here previously killed the runner mid-flight with
    // "Unexpected end of JSON input". Retry transient failures with backoff.
    let nextJson = null;
    // 6 x 15s: workers edit src/, nodemon restarts the dev API, and a socket
    // error is almost always that restart window — outlast it, don't die in it.
    const NEXT_ATTEMPTS = 6;
    for (let attempt = 1; attempt <= NEXT_ATTEMPTS && !nextJson; attempt++) {
      try {
        const result = spawnSync('node', [LOOP_MJS, ...(initiativeSlug ? ['--initiative', initiativeSlug] : []), '--next'], {
          encoding: 'utf-8', timeout: 300000, maxBuffer: 64 * 1024 * 1024,
        });
        if (result.status !== 0 || !result.stdout?.trim()) {
          throw new Error(`exit=${result.status} signal=${result.signal || 'none'} stdoutLen=${result.stdout?.length || 0} stderr: ${(result.stderr || '').slice(-300)}`);
        }
        nextJson = JSON.parse(result.stdout.trim());
      } catch (e) {
        console.error(`✗ --next attempt ${attempt}/${NEXT_ATTEMPTS} failed: ${e.message.slice(0, 400)}`);
        if (attempt === NEXT_ATTEMPTS) { console.error('✗ Giving up on --next.'); process.exit(1); }
        // Portable sleep — never shell out (cmd vs GNU `timeout` are incompatible).
        spawnSync(process.execPath, ['-e', 'setTimeout(()=>{}, 15000)'], { timeout: 20000 });
      }
    }

    if (nextJson.status === 'complete' || nextJson.status === 'done') {
      console.log(`\n✅ All tasks complete! ${nextJson.done}/${nextJson.total} (${nextJson.pct}%)`);
      if (nextJson.generateNextStepsPage) {
        console.log('  ⚡ DONE MODE pending — generate the Next Steps & UAT page (see SKILL.md § Mode: DONE).');
      }
      break;
    }

    if (nextJson.status === 'awaiting-review') {
      console.error(`\n⛔ Loop NOT started — board awaiting human review.`);
      console.error(`  ${nextJson.reason}`);
      if (nextJson.review?.board) console.error(`  Board:     ${nextJson.review.board}`);
      if (nextJson.review?.dashboard) console.error(`  Dashboard: ${nextJson.review.dashboard}`);
      console.error(`  The human must review and green-light before the loop runs:`);
      console.error(`  ${nextJson.action || 'node loop.mjs --greenlight'}`);
      process.exit(1);
    }

    if (nextJson.status === 'intake-blocked' || nextJson.status === 'intake-pending') {
      console.error(`\n⚠ Loop paused — ${nextJson.reason}`);
      console.error(`  ${nextJson.action || 'Triage pending intake items, then re-run.'}`);
      process.exit(1);
    }

    if (!nextJson.task) {
      console.error('✗ --next returned no task but status != complete. Board may be in an inconsistent state.');
      process.exit(1);
    }

    const task = nextJson.task;
    console.log(`\n→ [${tasksCompleted + 1}] ${task.key || task.type} · ${task.title}`);
    console.log(`   Progress: ${nextJson.done}/${nextJson.total} (${nextJson.pct}%)`);

    // ── Step 2: build prompt ───────────────────────────────────────────────
    const failures = recentFailures(3);
    const prompt = buildPrompt(task, failures, nextJson.hierarchy);

    if (dryRun) {
      console.log('\n[DRY RUN] Would send prompt:');
      console.log(prompt.slice(0, 500) + '...');
      tasksCompleted++;
      continue;
    }

    // ── Step 3: invoke claude ──────────────────────────────────────────────
    const boost = turnBoost.get(task.id) || 1;
    const effectiveTurns = maxTurns * boost;
    // spec: TK-051 — stream-json so the transcript carries every tool call.
    // parseStreamTranscript extracts the final text for the sigil parser and
    // falls back to plain text if the CLI ever emits non-JSON output.
    const claudeArgs = ['--print', '--output-format', 'stream-json', '--verbose', '--model', claudeModel, '--max-turns', String(effectiveTurns)];
    if (skipPermissions) claudeArgs.push('--dangerously-skip-permissions');
    console.log(`   [${new Date().toISOString()}] Invoking: ${claudeExe} ${claudeArgs.join(' ')} (timeout ${taskTimeoutMin * boost}m${boost > 1 ? `, boosted x${boost}` : ''})`);
    const taskStartedMs = Date.now();
    // spec: TK-070 / VC-908 - wait on the STREAM, not on process exit. VC-034 emitted
    // its terminal result at 18.2m and then sat there; spawnSync held on until the 45m
    // ceiling, so the runner burned 27 dead minutes AND mislabelled a finished run as a
    // timeout, which also skipped the max-turns boost. runWorker returns on the result
    // record, kills the tree, and reports the reclaimed time.
    const claudeResult = await runWorker({
      exe: claudeExe,
      args: claudeArgs,
      input: prompt,
      timeoutMs: taskTimeoutMin * boost * 60000,
      cwd: GIT_ROOT,            // tasks always execute from the repo root
      shell: process.platform === 'win32', // npm .cmd shims need a shell on Windows
    });

    const elapsedMin = (Date.now() - taskStartedMs) / 60000;
    if (claudeResult.finishedEarly) {
      const rec = claudeResult.resultRecord || {};
      console.log(`   \u23f1 worker finished at ${(Number(rec.duration_ms || 0) / 60000).toFixed(1)}m (${rec.subtype || 'result'}, ${rec.num_turns ?? '?'} turns) - reclaimed ~${(claudeResult.reclaimedMs / 60000).toFixed(1)}m that would have been spent waiting on a done process`);
    }

    // spec: TK-051 — persist the worker transcript FIRST, before any branch can
    // exit. This is the artifact the owner asked for: after a 25-minute task or
    // a 45-minute timeout there is now a transcript, a tool-call count and a
    // timeline instead of only a total.
    const workerRaw = (claudeResult.stdout || '') + (claudeResult.stderr ? `\n[STDERR]\n${claudeResult.stderr}` : '');
    const transcript = parseStreamTranscript(claudeResult.stdout || '');
    let transcriptPath = null;
    try {
      transcriptPath = persistWorkerRun({ gitRoot: GIT_ROOT, initiative: initiativeSlug || 'current', key: task.key || task.id, raw: workerRaw });
      console.log(`   📼 transcript persisted: ${transcriptPath} (${transcript.toolCalls == null ? '?' : transcript.toolCalls} tool call(s))`);
    } catch (e) {
      console.log(`   ⚠ transcript persist failed: ${e?.message?.slice(0, 120)}`);
    }

    if (claudeResult.error) {
      // DISTINGUISH TIMEOUT FROM A MISSING BINARY. These are opposite problems and
      // the old message asserted the second for both: on 2026-08-31 VC-010 hit the
      // wall-clock ceiling and the runner printed "Is the claude CLI installed?"
      // — the CLI was installed and working; the task was hung. That wrong label
      // sent the investigation the wrong way and the ceiling got RAISED (30 -> 75m)
      // instead of the hang being diagnosed. Root cause was a validation command
      // pointing at a deleted scratch file, i.e. a command that could never pass.
      const isTimeout = claudeResult.error.code === 'ETIMEDOUT' || /ETIMEDOUT/.test(String(claudeResult.error.message));
      if (isTimeout) {
        // win32 + shell:true: spawnSync's timeout kills cmd.exe, NOT the claude.exe
        // it launched. On 2026-09-02 (context-ledger VC-003) the orphaned worker kept
        // editing files and racing the supervisor on the same board for 30+ minutes
        // after the runner had reported the timeout. Kill the whole tree.
        if (process.platform === 'win32' && claudeResult.pid) {
          spawnSync('taskkill', ['/PID', String(claudeResult.pid), '/T', '/F'], { stdio: 'ignore' });
        }
        console.error(`✗ TIMEOUT — ${task.key} exceeded ${(taskTimeoutMin * boost)}m of wall clock (ran ${elapsedMin.toFixed(1)}m).`);
        console.error('  This is NOT a missing CLI. The agent was alive and made no progress in time.');
        console.error('  Diagnose in this order, cheapest first:');
        console.error(`    1. Is the validation command runnable at all?  node ${path.relative(GIT_ROOT, LOOP_MJS)} --preflight-cmd ${task.key}`);
        console.error('    2. Does it reference a file that does not exist, or an untracked .probe/ scratch script?');
        console.error('    3. Does the scenario BLOCK on a human gate (HIL approval) the test never clicks?');
        console.error(`  Median task on this board is ~4m; ${elapsedMin.toFixed(0)}m means hung, not slow.`);
        // spec: TK-051 — structured slow-task record INSTEAD of the bare
        // TIMEOUT text: names the top time sink and points at the transcript.
        {
          const sorted0 = [...taskDurations].sort((a, b) => a - b);
          const median0 = sorted0.length ? sorted0[Math.floor(sorted0.length / 2)] : elapsedMin;
          const rec = slowTaskRecord({
            key: task.key || task.id, taskId: task.id, wallMin: elapsedMin, medianMin: median0,
            ceilingMin: taskTimeoutMin * boost, timedOut: true, toolCalls: transcript.toolCalls,
            transcriptPath,
            sink: topTimeSink({ workerMin: elapsedMin, validationMin: 0, gateMin: 0, toolUses: transcript.toolUses, toolCalls: transcript.toolCalls }),
          });
          appendStructuredFailure(FAIL_LOG, task.key || task.id, rec);
          postSlowTaskComment(task.id, rec);
        }
      } else {
        console.error(`✗ Failed to spawn ${claudeExe}: ${claudeResult.error.message}`);
        console.error('  Is the claude CLI installed? https://claude.ai/claude-code');
        appendFailure(task.id, task.key, `spawn failed: ${claudeResult.error.message}`);
      }
      process.exit(2);
    }

    // OBSERVABILITY: a task far above the running median is hung, not slow. Say so
    // while it is still fresh rather than leaving it to be reconstructed from logs.
    taskDurations.push(elapsedMin);
    const sorted = [...taskDurations].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || elapsedMin;
    // spec: TK-051 — WALL BUDGET guardrail: >4x the running median (min 15m)
    // emits a structured slow-task record naming the sink, into the failure log
    // AND as a board comment on the item, instead of a bare duration.
    const slow = isSlowTask(elapsedMin, median, taskDurations.length);
    console.log(`   ⏱  ${task.key} took ${elapsedMin.toFixed(1)}m (median ${median.toFixed(1)}m over ${taskDurations.length} task(s))${slow ? '  ⚠ FAR ABOVE MEDIAN — investigate, do not raise the ceiling' : ''}`);
    if (slow) {
      const rec = slowTaskRecord({
        key: task.key || task.id, taskId: task.id, wallMin: elapsedMin, medianMin: median,
        ceilingMin: taskTimeoutMin * boost, timedOut: false, toolCalls: transcript.toolCalls,
        transcriptPath,
        sink: topTimeSink({ workerMin: elapsedMin, validationMin: 0, gateMin: 0, toolUses: transcript.toolUses, toolCalls: transcript.toolCalls }),
      });
      appendStructuredFailure(FAIL_LOG, task.key || task.id, rec);
      postSlowTaskComment(task.id, rec);
    }

    // ── LOG MONITORING ────────────────────────────────────────────────────
    // Owner 2026-08-31: "+ monitor logs for legit errors". A task can report
    // success while the app it exercised was throwing. Scan the app container's
    // logs for the window this task ran in and surface REAL errors — filtering
    // the known-noisy lines so this stays trustworthy rather than ignorable.
    try {
      const since = Math.max(1, Math.ceil((Date.now() - taskStartedMs) / 60000) + 1);
      const logs = spawnSync('docker', ['compose', 'logs', 'app', `--since=${since}m`], {
        encoding: 'utf-8', timeout: 60000, maxBuffer: 32 * 1024 * 1024, cwd: GIT_ROOT,
      });
      const text = (logs.stdout || '') + (logs.stderr || '');
      const NOISE = /INDEXING-QUEUE|Sending Request|Received Response|DeprecationWarning|ExperimentalWarning|prisma:query|arch-gate-allow/i;
      const REAL = /(prisma:error|PrismaClientValidationError|Unhandled|UnhandledPromiseRejection|TypeError|ReferenceError|ECONNREFUSED|relation "[^"]+" does not exist|500 Internal|FATAL)/;
      const hits = text.split(String.fromCharCode(10)).filter((l) => REAL.test(l) && !NOISE.test(l));
      const uniq = [...new Set(hits.map((h) => h.replace(/^app-1\s*\|\s*/, '').slice(0, 160)))];
      if (uniq.length) {
        console.log(`   ⚠ ${uniq.length} app error line(s) during ${task.key} — these are NOT counted as task failure, but do not ignore them:`);
        for (const u of uniq.slice(0, 6)) console.log(`      ${u}`);
        appendFailure(task.id, task.key, `app-log errors during task (advisory): ${uniq.slice(0, 3).join(' || ')}`);
      }
    } catch (e) {
      console.log(`   (log monitor unavailable: ${e?.message?.slice(0, 80)})`);
    }

    // spec: TK-051 — the sigil lives in the worker's FINAL text (the stream's
    // result event); the raw stream keeps every tool call for the transcript.
    const claudeOutput = transcript.isStream
      ? `${transcript.finalText}\n${claudeResult.stderr || ''}`
      : (claudeResult.stdout || '') + (claudeResult.stderr || '');

    // spec: TK-051 — one-line decomposition after EVERY task outcome.
    const printDecomposition = (validationMin = 0, gateMin = 0) => {
      const wallMin = (Date.now() - taskStartedMs) / 60000;
      console.log(`   ${decompositionLine({
        key: task.key || task.id, wallMin, workerMin: elapsedMin,
        validationMin, gateMin, toolCalls: transcript.toolCalls, transcriptPath,
      })}`);
    };

    // ── Step 4: parse sigil ────────────────────────────────────────────────
    const parsed = parseClaudeOutput(claudeOutput);

    if (parsed.action === 'blocked') {
      console.log(`   ⚠  Task BLOCKED by Claude: ${parsed.reason.slice(0, 200)}`);
      printDecomposition();
      appendFailure(task.id, task.key, `BLOCKED: ${parsed.reason.slice(0, 300)}`);
      consecutiveFailures++;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        console.error(`\n✗ ${MAX_CONSECUTIVE_FAILURES} consecutive failures — halting. Check ${FAIL_LOG} for details.`);
        process.exit(1);
      }
      continue;
    }

    if (parsed.action !== 'advance') {
      // Heavy tasks legitimately outgrow the turn budget — give the SAME task
      // one escalating retry (x2, then x4) before it counts as a failure.
      // spec: TK-051 — stream-json reports max-turns as subtype error_max_turns
      // in the raw stream, not necessarily in the final text.
      // spec: TK-076 / VC-914 | initiative: context-ledger - decide from the PARSED
      // terminal record. The old test read the last 2000 chars of raw output, but the
      // record is one json line (14528 chars on VC-035) with the subtype at offset 28,
      // so the boost never fired and two runs worth 17.53 USD were re-served unchanged.
      // spec: TK-094 / VC-932 - classify BEFORE deciding. An upstream outage is not
      // evidence the task cannot be done, and more turns cannot fix an overloaded API.
      // spec: TK-001 / VC-001 | initiative: ari-runtime-hardening - carried forward.
      const failureKind = classifyWorkerFailure(claudeResult.resultRecord, claudeOutput + workerRaw.slice(-4000));
      if (failureKind === 'infrastructure') {
        const n = (infraRetries.get(task.id) || 0) + 1;
        infraRetries.set(task.id, n);
        const waitMs = infraBackoffMs(n);
        const detail = (claudeOutput.match(/API Error: [^\n]{0,80}/i) || [claudeOutput.slice(-80)])[0];
        console.log(`   \u{1F501} upstream unavailable (attempt ${n}) - NOT a task failure: ${String(detail).trim()}`);
        console.log(`   \u23F8 backing off ${Math.round(waitMs / 1000)}s, then retrying ${task.key} at the SAME budget.`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;   // consecutiveFailures deliberately untouched
      }
      if (failureKind === 'max-turns' && boost < 4) {
        turnBoost.set(task.id, boost * 2);
        console.log(`   ⏫ Reached max turns (${effectiveTurns}) — retrying ${task.key} with x${boost * 2} turn budget.`);
        continue;
      }
      console.log(`   ⚠  No ADVANCE_READY sigil found in Claude output.`);
      printDecomposition();
      console.log(`   Last 300 chars: ${(claudeOutput || '').slice(-300)}`);
      appendFailure(task.id, task.key, `no ADVANCE_READY sigil. Output tail: ${claudeOutput.slice(-200)}`);
      consecutiveFailures++;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        console.error(`\n✗ ${MAX_CONSECUTIVE_FAILURES} consecutive failures — halting. Check ${FAIL_LOG} for details.`);
        process.exit(1);
      }
      continue;
    }

    // ── Step 5: advance task ───────────────────────────────────────────────
    console.log(`   Advancing ${task.key} with evidence (${parsed.evidence.length} chars)...`);
    const attachList = (parsed.attachments || []).filter((p) => fs.existsSync(p));
    const missingAttach = (parsed.attachments || []).filter((p) => !fs.existsSync(p));
    if (missingAttach.length) {
      console.log(`   ⚠ ATTACH paths not on disk (dropped): ${missingAttach.join(', ')}`);
    }
    if (attachList.length) console.log(`   Attaching ${attachList.length} result file(s)`);
    const advStartedMs = Date.now(); // spec: TK-051 — advance = validation + gate
    const advResult = spawnSync('node', [
      LOOP_MJS,
      ...(initiativeSlug ? ['--initiative', initiativeSlug] : []),
      '--advance', task.id,
      '--evidence', parsed.evidence,
      ...(attachList.length ? ['--attach', attachList.join(',')] : []),
    // --advance EXECUTES the VC's validation commands live (playwright suites,
    // dockerized gitleaks, …) — 60s was far too tight. 20 min + big buffer.
    ], { encoding: 'utf-8', timeout: 1200000, maxBuffer: 64 * 1024 * 1024 });

    // spec: TK-051 — split the advance into validation vs gate minutes using
    // the SDD_TIMING marker loop.mjs prints after executing the validation
    // commands, then print the decomposition for this task.
    {
      const advMin = (Date.now() - advStartedMs) / 60000;
      const tm = /SDD_TIMING validation_ms=(\d+)/.exec((advResult.stdout || '') + (advResult.stderr || ''));
      const validationMin = tm ? parseInt(tm[1], 10) / 60000 : 0;
      printDecomposition(validationMin, Math.max(0, advMin - validationMin));
    }

    if (advResult.status !== 0) {
      const errMsg = (advResult.stdout || '') + (advResult.stderr || '');
      console.error(`   ✗ --advance failed for ${task.key}:`);
      console.error(`   ${errMsg.slice(0, 400)}`);
      // 300 chars was the validation transcript only; the gate verdicts (typed evidence,
      // review gate) come AFTER it and were being cut off from the retry's failure context.
      appendFailure(task.id, task.key, `--advance failed: ${errMsg.slice(0, 1500)}`);
      consecutiveFailures++;
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        console.error(`\n✗ ${MAX_CONSECUTIVE_FAILURES} consecutive failures — halting. Check ${FAIL_LOG} for details.`);
        process.exit(1);
      }
      continue;
    }

    console.log(`   ✅ ${task.key} Done`);
    if (advResult.stdout) process.stdout.write(advResult.stdout);
    tasksCompleted++;
    consecutiveFailures = 0;
  }

  if (tasksCompleted >= maxTasks) {
    console.log(`\n⏹  Stopped after ${tasksCompleted} tasks (--max-tasks ${maxTasks}).`);
  }
}

// spec: TK-080 / VC-918 | initiative: context-ledger
// ENTRY-POINT GUARD. This module used to call main() at import time, so merely
// importing it STARTED A LOOP. On 2026-09-03 a probe imported it for one helper and
// spawned a rogue worker against the live board with --dangerously-skip-permissions
// and defaults nobody chose; only an unrelated `timeout 120` contained it. Run only
// when this file IS the process entry point - the same guard claim-task.mjs and
// typecheck-gate.mjs already use.
const __isEntry = isProcessEntry(import.meta.url, process.argv[1]);
if (__isEntry) main().catch(e => {
  console.error('✗ Unexpected error:', e.message);
  process.exit(2);
});
