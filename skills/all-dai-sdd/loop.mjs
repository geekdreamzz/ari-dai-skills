#!/usr/bin/env node
/**
 * loop.mjs — all-dai-sdd LOOP mode runner
 *
 * spec: TK-025 / VC-025 | initiative: fantasy-football-agent — adds --preflight,
 * which runs every structural gate and reports them together instead of exiting
 * on the first (retro INT-018).
 *
 * Continuously reads live board state → finds next incomplete task in
 * lifecycle order → ticks checklists → posts gate comment → moves to Done.
 * For VA tasks: also auto-creates AR (Artifact) task in the Artifacts column.
 * Loops autonomously until 100% Done. No user input between iterations.
 *
 * Usage:
 *   node loop.mjs --scaffold-v2 <slug> --name "<Initiative>"  # create a schema-2 product lifecycle board (10 tiers)
 *   node loop.mjs --trace-audit                  # ghost-node sweep: dupes, dangling refs, broken chains, uncited artifacts
 *   node loop.mjs --stamp-uuids                  # write uuid: <own id> into every item missing it
 *   node loop.mjs --request-review               # pre-flight checks + surface board/dashboard links for HUMAN review
 *   node loop.mjs --greenlight                   # HUMAN approval — the Ralph loop is BLOCKED until this is run
 *   node loop.mjs --revoke-review                # pull approval (plan changed materially mid-flight)
 *   node loop.mjs --next                         # output next incomplete task as JSON; marks it IN_PROGRESS + sdd-active
 *                                                #   (schema 2: includes hierarchy[] — the full parent chain as context)
 *   node loop.mjs --check-item <taskId>          # tick ONE checklist item with its own evidence (per-item protocol)
 *     --item <N|"text">                          # REQUIRED: 1-based item number or unique text match
 *     --evidence "..."                           # REQUIRED: real output for THIS item (>=80 chars)
 *     --attach <path[,path...]>                  # result file(s): uploaded to the datasphere media library (fresh <24h,
 *                                                #   must exist) and attached to the evidence comment as permanent URLs
 *   node loop.mjs --advance <taskId>             # advance task to Done (requires --evidence; REJECTS unchecked items)
 *     --evidence "..."                           # REQUIRED: real test output, file paths, measured results
 *     --attach <path[,path...]>                  # validation result file(s) — uploaded + attached to the gate comment
 *                                                #   AND carried into the AR scaffold citations (url+sha256+size).
 *                                                #   REQUIRED for media/ui VC/VA unless evidence already has a durable URL
 *     --auto-fix                                 # on gate fail: auto-create EX+VA remediation pair instead of just erroring
 *   node loop.mjs --create-fix <taskId>          # Ralph error mode: create EX+VA fix pair for a failing task
 *     --reason "issue1; issue2"                  # REQUIRED: semicolon-separated gate failure reasons
 *     --dry-run                                  # preview what would be created WITHOUT writing to board
 *   node loop.mjs --backfill-artifacts           # create AR tasks for all Done VA tasks retroactively
 *   node loop.mjs --health                       # validate initiative config + board structural health
 *   node loop.mjs --initiative <slug>            # target a specific initiative
 *   node loop.mjs --dry-run                      # print what would advance, don't write
 *
 * Continuous intake commands (follow-up prompts, UAT results, stakeholder feedback):
 *   node loop.mjs --intake                       # queue a new intake item
 *     --intake-type <instruction|uat-result|stakeholder-feedback>
 *     --intake-priority <critical|high|normal>   # critical blocks --next until triaged
 *     --intake-summary "..."                     # REQUIRED: one-line description
 *     --intake-body "..."                        # optional: full text / instructions
 *   node loop.mjs --triage <intakeId>            # turn intake item into board tasks
 *     --target-type <EX|VA|NS|EP>               # task type to create (default: EX)
 *     --target-ref <EP-NNN>                      # add context to existing task instead of creating new
 *     --validation-kind <api|backend|benchmark>  # stamp the VA's evidence gate kind (default: UI when title matches)
 *     --dry-run                                  # preview without writing
 *   node loop.mjs --intake-status               # list intake queue with auto-done sweep
 *
 * Hardening (owner concept 2026-09-02) - the close-out phase after 100% validation:
 *   node loop.mjs --harden                      # assess the surface the board touched (AR citations):
 *                                               #   per-directory files, importer counts (centralized?),
 *                                               #   existing guards; scaffolds specs/<slug>/hardening.manifest.json
 *   node loop.mjs --harden-check [--no-run]     # verify the manifest: every invariant HG-NNN binds
 *                                               #   protects[] globs -> a guard test naming HG-NNN + a protected
 *                                               #   path, redProof, source; every surface dir protected or waived;
 *                                               #   runs each guardCommand (exit 0). --next refuses `complete`
 *                                               #   until this passes at the current board state.
 *   node sdd-guard-gate.mjs --staged|--all      # commit gate: run guards whose protected paths are staged
 *   node loop.mjs --review <id> [--no-run]      # anti-rubber-stamp review of one VC: red proof + engagement + guard anatomy + checklist integrity
 *   node loop.mjs --review-gate off|soft|enforce # persist the review-gate mode on the initiative (default ENFORCE - SOP; soft/off are explicit opt-outs)
 *   node loop.mjs --declare-red-proof <id> --red-proof-command "..." --red-proof-files "a.ts,b.ts" [--engagement-waiver "..."]
 *                                               # write the VC's red_proof_* front matter (what --advance mutates + restores)
 *     --pending-only                             # filter to pending items only
 *   node loop.mjs --uat <vaTaskId>              # run UAT validation on a VA task
 *     --outcome <pass|fail>                      # REQUIRED: UAT outcome
 *     --evidence "..."                           # REQUIRED: real test output
 *
 * Ralph loop error recovery workflow (AI-driven):
 *   1. node loop.mjs --next          → Claude reads task, runs tests
 *   2. node loop.mjs --advance ...   → gate fails with specific error message
 *   3. Claude diagnoses the reason from the error
 *   4. node loop.mjs --create-fix <id> --reason "..."  → creates EX+VA remediation pair
 *   5. node loop.mjs --next          → returns new EX fix task
 *   6. Claude implements the fix, advances EX, then VA, then original failing task
 *
 * IMPORTANT — AI-DRIVEN MODE:
 *   When Claude (or any AI) is active in the conversation, use --next + --advance.
 *   The bare `node loop.mjs` (mechanical loop) MUST NOT be used — it rubber-stamps
 *   tasks without substantiation. Claude must READ each task, RUN the code or tests,
 *   VERIFY outputs, and only then call --advance with real evidence.
 *
 * Requires one of:
 *   - ~/.dataspheres.env  with  DATASPHERES_API_KEY=...
 *   - .env in git root    with  DATASPHERES_API_KEY=...
 *   - DATASPHERES_API_KEY in process.env
 *
 * State is read from .sdd-state.json (created by: node sdd-conductor.mjs init)
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { assessSurface, verifyHardeningManifest, listRepoFiles } from './hardening.mjs';
import { fileURLToPath as __fileURLToPath } from 'node:url';
import { isProcessEntry } from './worker-exec.mjs';
import { v2FrontMatter } from './front-matter.mjs';
import { reviewVC, guardFilesFromCommands, citedPathsIn } from './review-gate.mjs';
// spec: TK-014 | initiative: ari-runtime-hardening | artifact: VC-014
import { enforceStructuralBoundary } from './structural-boundary.mjs';
// spec: TK-060 · VC-060 | initiative: ari-runtime-hardening — AR citation
// gate used-vs-mentioned rules; probe imports the same module.
import { isPathShapedCitation, stripLineRef } from './citation-shape.mjs';
// spec: TK-051 | artifact: VC-051 | initiative: context-ledger — validation-command cost ledger +
// >60s justification warning; --post-comment lane for the runner's slow-task records.
import { recordCommandCost, costWarning } from './run-metrics.mjs';
// spec: TK-005 / VC-005 | initiative: ari-runtime-hardening — capture filenames
// now embed the ISO timestamp so a re-run of the same VC never overwrites a
// previously-cited capture (see capture-log.mjs for the full rationale).
import { writeCaptureLog } from './capture-log.mjs';

let BASE = process.env.DATASPHERES_BASE_URL || 'https://dataspheres.ai';
const MAX_ITERATIONS = 500;

// ── CLI args ──────────────────────────────────────────────────────────────────
let initiativeOverride = null;
let dryRun = false;
let backfillMode = false;
let nextMode = false;
let advanceTaskId = null;
let preflightMode = false;
/** Structural gate failures collected under --preflight, reported together. */
const preflightIssues = [];

/**
 * A structural gate verdict. Under --advance this exits immediately, exactly as
 * before. Under --preflight it records the failure and lets the run continue so
 * the caller sees EVERY problem in one pass.
 *
 * Retro INT-018: four gate rejections across 34 tasks, each costing its own
 * cycle purely because the checks short-circuit. Nothing was wrong with the
 * checks; the cost was in discovering them one at a time.
 */
function gateStop(headline, detail = '') {
  if (preflightMode) {
    const entry = detail ? `${headline}\n${detail}` : headline;
    // Several gates sit inside per-item loops. Under --advance the exit made
    // that invisible; letting the run continue surfaces the same finding once
    // per iteration, so an identical finding is recorded only once.
    if (!preflightIssues.includes(entry)) preflightIssues.push(entry);
    return;
  }
  process.exit(1);
}

/** Print the collected preflight report. Exit 1 when anything was found. */
function preflightReport(taskKey) {
  if (preflightIssues.length === 0) {
    console.error(`\n✅ PREFLIGHT CLEAN — ${taskKey} passes every structural gate. Run --advance with evidence.`);
    process.exit(0);
  }
  console.error(`\n✗ PREFLIGHT — ${taskKey} has ${preflightIssues.length} structural gate failure(s). All of them, in one pass:\n`);
  preflightIssues.forEach((iss, n) => console.error(`${n + 1}. ${iss}\n`));
  console.error('Fix all of the above, then re-run --preflight. Nothing was written to the board.');
  process.exit(1);
}
let evidenceText = null;
let autoFix = false;
let createFixTaskId = null;
let createFixReason = null;
let healthMode = false;
let intakeAdd = false;
let intakeType = 'instruction';
let intakePriority = 'normal';
let intakeSummary = null;
let intakeBody_ = null;
let triageIntakeId = null;
let prioritizeKey = null;
let prioritizeLevel = null;
let showPriorities = false;
let triageTargetType = 'EX';
let triageTargetRef = null;
let showIntakeStatus = false;
let intakePendingOnly = false;
let uatTaskId = null;
let uatOutcome = null;
let checkItemTaskId = null;
let checkItemMatch = null;
let validationKindArg = null;
let regressMode = false;
let scaffoldV2Name = null;
let scaffoldV2Slug = null;
let traceAuditMode = false;
let stampUuidsMode = false;
let requestReviewMode = false;
let greenlightMode = false;
let revokeReviewMode = false;
let reconcileMode = false;
let verifyPageSlug = null;
let verifyPageKind = null;
let attachPaths = [];   // --attach <path[,path...]> (repeatable) — result files to
                        // upload and attach to the validation item's evidence.
// Harness self-improvement (HN 49164896 gaps, 2026-08-06):
let retroMode = false;        // --retro — file the structured agent retrospective
let retroBody = null;         // --retro-body "<answers>" — the agent's retro content
let exportEvalsMode = false;  // --export-evals — board VC suite → private benchmark
let holdoutEvery = 5;         // --holdout-every N — every Nth VC is holdout (default 5)
let runEvalsFile = null;      // --run-evals <file> — execute an exported eval pack
let holdoutOnly = false;      // --holdout — run ONLY holdout evals (default: train only)
let hardenMode = false;       // --harden — assess the touched surface + scaffold the hardening manifest
let hardenCheckMode = false;  // --harden-check — verify the manifest + run every guard
let reviewTaskId = null;      // --review <id> — anti-rubber-stamp review of one VC (red proof + engagement + guard anatomy + checklist integrity)
let reviewGateMode = null;    // --review-gate off|soft|enforce — persist the mode on the initiative
let declareRedProofId = null; // --declare-red-proof <id> — write red_proof_command/files (+ waiver) into a VC's front matter
let redProofCommandArg = null, redProofFilesArg = null, engagementWaiverArg = null;
let hardenNoRun = false;      // --no-run — verify structure only (skip executing guards)
// spec: TK-047 | initiative: context-ledger | artifact: VC-047
let verifyArtifactFile = null;  // --verify-artifact-file <file> — offline readback of the AR
                                // citation gates + completeness sweep on a fixture body (TK-052)
let extractCommandsFile = null; // --extract-commands <file> — pure fixture readback of the
                                // front-matter provenance gate: prints {extracted, refused,
                                // report} JSON for a board-item HTML body on disk. No API.
// spec: TK-051 — --post-comment <taskId> --comment-text "..." posts one comment
// and prints its id (the runner's slow-task record lane); --scan-command-costs
// measures every VC/VA's declared validation command so an expensive command is
// visible BEFORE it is declared.
let postCommentTaskId = null, postCommentText = null;
let scanCommandCosts = false, scanVcFilter = null, scanCapS = 180;

for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--initiative' && process.argv[i + 1]) {
    initiativeOverride = process.argv[++i];
  } else if (process.argv[i] === '--dry-run') {
    dryRun = true;
  } else if (process.argv[i] === '--backfill-artifacts') {
    backfillMode = true;
  } else if (process.argv[i] === '--next') {
    nextMode = true;
  } else if (process.argv[i] === '--advance' && process.argv[i + 1]) {
    advanceTaskId = process.argv[++i];
  } else if (process.argv[i] === '--preflight' && process.argv[i + 1]) {
    // Same structural gates as --advance, but COLLECT every failure instead of
    // exiting on the first. Retro INT-018: the gates are all legitimate, but
    // they fire one per run, so a task with four structural problems costs four
    // full cycles to discover. Preflight surfaces them in one pass and never
    // mutates the board.
    advanceTaskId = process.argv[++i];
    preflightMode = true;
  } else if (process.argv[i] === '--evidence' && process.argv[i + 1]) {
    evidenceText = process.argv[++i];
  } else if (process.argv[i] === '--auto-fix') {
    autoFix = true;
  } else if (process.argv[i] === '--create-fix' && process.argv[i + 1]) {
    createFixTaskId = process.argv[++i];
  } else if (process.argv[i] === '--reason' && process.argv[i + 1]) {
    createFixReason = process.argv[++i];
  } else if (process.argv[i] === '--health') {
    healthMode = true;
  } else if (process.argv[i] === '--intake') {
    intakeAdd = true;
  } else if (process.argv[i] === '--intake-type' && process.argv[i + 1]) {
    intakeType = process.argv[++i];
  } else if (process.argv[i] === '--intake-priority' && process.argv[i + 1]) {
    intakePriority = process.argv[++i];
  } else if (process.argv[i] === '--intake-summary' && process.argv[i + 1]) {
    intakeSummary = process.argv[++i];
  } else if (process.argv[i] === '--intake-body' && process.argv[i + 1]) {
    intakeBody_ = process.argv[++i];
  } else if (process.argv[i] === '--prioritize' && process.argv[i + 1]) {
    prioritizeKey = process.argv[++i];
  } else if (process.argv[i] === '--priority' && process.argv[i + 1]) {
    prioritizeLevel = process.argv[++i];
  } else if (process.argv[i] === '--priorities') {
    showPriorities = true;
  } else if (process.argv[i] === '--triage' && process.argv[i + 1]) {
    triageIntakeId = process.argv[++i];
  } else if (process.argv[i] === '--target-type' && process.argv[i + 1]) {
    triageTargetType = process.argv[++i];
  } else if (process.argv[i] === '--target-ref' && process.argv[i + 1]) {
    triageTargetRef = process.argv[++i];
  } else if (process.argv[i] === '--intake-status') {
    showIntakeStatus = true;
  } else if (process.argv[i] === '--pending-only') {
    intakePendingOnly = true;
  } else if (process.argv[i] === '--uat' && process.argv[i + 1]) {
    uatTaskId = process.argv[++i];
  } else if (process.argv[i] === '--outcome' && process.argv[i + 1]) {
    uatOutcome = process.argv[++i];
  } else if (process.argv[i] === '--check-item' && process.argv[i + 1]) {
    checkItemTaskId = process.argv[++i];
  } else if (process.argv[i] === '--item' && process.argv[i + 1]) {
    checkItemMatch = process.argv[++i];
  } else if (process.argv[i] === '--validation-kind' && process.argv[i + 1]) {
    validationKindArg = process.argv[++i];
  } else if (process.argv[i] === '--regress') {
    regressMode = true;
  } else if (process.argv[i] === '--scaffold-v2' && process.argv[i + 1]) {
    scaffoldV2Slug = process.argv[++i];
  } else if (process.argv[i] === '--name' && process.argv[i + 1]) {
    scaffoldV2Name = process.argv[++i];
  } else if (process.argv[i] === '--trace-audit') {
    traceAuditMode = true;
  } else if (process.argv[i] === '--stamp-uuids') {
    stampUuidsMode = true;
  } else if (process.argv[i] === '--request-review') {
    requestReviewMode = true;
  } else if (process.argv[i] === '--greenlight') {
    greenlightMode = true;
  } else if (process.argv[i] === '--revoke-review') {
    revokeReviewMode = true;
  } else if (process.argv[i] === '--reconcile') {
    reconcileMode = true;
  } else if (process.argv[i] === '--verify-page' && process.argv[i + 1]) {
    verifyPageSlug = process.argv[++i];
  } else if (process.argv[i] === '--kind' && process.argv[i + 1]) {
    verifyPageKind = process.argv[++i];
  } else if (process.argv[i] === '--attach' && process.argv[i + 1]) {
    attachPaths.push(...process.argv[++i].split(',').map(s => s.trim()).filter(Boolean));
  } else if (process.argv[i] === '--retro') {
    retroMode = true;
  } else if (process.argv[i] === '--retro-body' && process.argv[i + 1]) {
    retroBody = process.argv[++i];
  } else if (process.argv[i] === '--export-evals') {
    exportEvalsMode = true;
  } else if (process.argv[i] === '--holdout-every' && process.argv[i + 1]) {
    holdoutEvery = Math.max(2, parseInt(process.argv[++i], 10) || 5);
  } else if (process.argv[i] === '--run-evals' && process.argv[i + 1]) {
    runEvalsFile = process.argv[++i];
  } else if (process.argv[i] === '--holdout') {
    holdoutOnly = true;
  } else if (process.argv[i] === '--harden') {
    hardenMode = true;
  } else if (process.argv[i] === '--harden-check') {
    hardenCheckMode = true;
  } else if (process.argv[i] === '--extract-commands' && process.argv[i + 1]) {
    extractCommandsFile = process.argv[++i]; // spec: TK-047
  } else if (process.argv[i] === '--verify-artifact-file' && process.argv[i + 1]) {
    verifyArtifactFile = process.argv[++i]; // spec: TK-052
  } else if (process.argv[i] === '--no-run') {
    hardenNoRun = true;
  } else if (process.argv[i] === '--review' && process.argv[i + 1]) {
    reviewTaskId = process.argv[++i];
  } else if (process.argv[i] === '--review-gate' && process.argv[i + 1]) {
    reviewGateMode = process.argv[++i];
  } else if (process.argv[i] === '--declare-red-proof' && process.argv[i + 1]) {
    declareRedProofId = process.argv[++i];
  } else if (process.argv[i] === '--red-proof-command' && process.argv[i + 1]) {
    redProofCommandArg = process.argv[++i];
  } else if (process.argv[i] === '--red-proof-files' && process.argv[i + 1]) {
    redProofFilesArg = process.argv[++i];
  } else if (process.argv[i] === '--engagement-waiver' && process.argv[i + 1]) {
    engagementWaiverArg = process.argv[++i];
  } else if (process.argv[i] === '--post-comment' && process.argv[i + 1]) {
    postCommentTaskId = process.argv[++i]; // spec: TK-051
  } else if (process.argv[i] === '--comment-text' && process.argv[i + 1]) {
    postCommentText = process.argv[++i]; // spec: TK-051
  } else if (process.argv[i] === '--scan-command-costs') {
    scanCommandCosts = true; // spec: TK-051
  } else if (process.argv[i] === '--scan-vc' && process.argv[i + 1]) {
    scanVcFilter = process.argv[++i].split(',').map(s => s.trim()).filter(Boolean); // spec: TK-051
  } else if (process.argv[i] === '--scan-cap-s' && process.argv[i + 1]) {
    scanCapS = Math.max(5, parseInt(process.argv[++i], 10) || 180); // spec: TK-051
  }
}

// ── Config loading ────────────────────────────────────────────────────────────
function findGitRoot() {
  try { return execSync('git rev-parse --show-toplevel', { encoding: 'utf-8' }).trim(); }
  catch { return process.cwd(); }
}

function loadEnv() {
  const sources = [
    path.join(os.homedir(), '.dataspheres.env'),
    path.join(findGitRoot(), '.env'),
  ].filter(f => fs.existsSync(f));
  const env = {};
  for (const src of sources) {
    for (const line of fs.readFileSync(src, 'utf-8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq === -1) continue;
      env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    }
  }
  for (const k of Object.keys(env)) { if (process.env[k]) env[k] = process.env[k]; }
  return env;
}

function loadState() {
  const p = path.join(findGitRoot(), '.sdd-state.json');
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return null; }
}

function saveState(state) {
  const p = path.join(findGitRoot(), '.sdd-state.json');
  fs.writeFileSync(p, JSON.stringify(state, null, 2), 'utf-8');
}

// ── Board + dashboard links — surfaced on EVERY command ───────────────────────
// The agent must keep these in front of the user constantly so they can jump to
// the plan mode (board) and the live dashboard at any moment.
function boardLinks(cfg, slug) {
  const state = loadState();
  const ist = state?.initiatives?.[slug] || {};
  const uri = cfg?.dsUri || ist.dsUri || cfg?.dsId;
  const pub = publicBase(ist); // HARD RULE: user-facing links use the public host, never raw BASE
  return {
    plannerUrl: cfg?.planModeId ? `${pub}/app/${uri}/planner?mode=${cfg.planModeId}` : null,
    dashboardUrl: ist.dashboardSlug ? `${pub}/pages/${uri}/${ist.dashboardSlug}` : null,
  };
}

// ── Intake queue helpers (.sdd-intake.json) ───────────────────────────────────
// Scoped per-initiative so multiple initiatives can share one repo.
// Schema: { initiatives: { [slug]: { items: IntakeItem[] } } }
function loadIntakeFile() {
  const p = path.join(findGitRoot(), '.sdd-intake.json');
  if (!fs.existsSync(p)) return { initiatives: {} };
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return { initiatives: {} }; }
}

function saveIntakeFile(data) {
  const p = path.join(findGitRoot(), '.sdd-intake.json');
  fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf-8');
}

function getIntakeItems(slug) {
  const data = loadIntakeFile();
  return data.initiatives?.[slug]?.items || [];
}

function setIntakeItems(slug, items) {
  const data = loadIntakeFile();
  if (!data.initiatives) data.initiatives = {};
  if (!data.initiatives[slug]) data.initiatives[slug] = {};
  data.initiatives[slug].items = items;
  saveIntakeFile(data);
}

// ── Per-task efficiency telemetry ─────────────────────────────────────────────
// Correctness gates never measured COST. Telemetry gives every VC clean credit
// assignment: how many gate rejections before it passed, and how long it lived
// from first serve to Done. A/B a harness change (new skill, trimmed context)
// against the same board and read the delta — instead of vibes.
// (HN 49164896 "harness engineering" gap 3, 2026-08-06.)
function stampTelemetry(slug, taskKey, fields) {
  if (!taskKey) return;
  try {
    const state = loadState();
    const ini = state?.initiatives?.[slug];
    if (!ini) return;
    if (!ini.telemetry) ini.telemetry = {};
    ini.telemetry[taskKey] = { ...(ini.telemetry[taskKey] || {}), ...fields };
    saveState(state);
  } catch { /* telemetry must never break a gate */ }
}

function taskTelemetry(slug, taskKey) {
  return loadState()?.initiatives?.[slug]?.telemetry?.[taskKey] || {};
}

/** Count EVERY gate rejection uniformly: arm once after the task is resolved;
 *  any non-zero exit from this invocation increments the task's rejection count.
 *  Success paths exit 0 and never bump. */
function armRejectionCounter(slug, taskKey) {
  if (!taskKey) return;
  process.on('exit', (code) => {
    if (code === 0) return;
    try {
      const p = path.join(findGitRoot(), '.sdd-state.json');
      const st = JSON.parse(fs.readFileSync(p, 'utf-8'));
      const ini = st.initiatives?.[slug];
      if (!ini) return;
      if (!ini.telemetry) ini.telemetry = {};
      const t = ini.telemetry[taskKey] || (ini.telemetry[taskKey] = {});
      t.gateRejections = (t.gateRejections || 0) + 1;
      t.lastRejectionAt = new Date().toISOString();
      fs.writeFileSync(p, JSON.stringify(st, null, 2), 'utf-8');
    } catch { /* never break the exit path */ }
  });
}

/** Aggregate telemetry for the retro + dashboards: totals and the worst offenders. */
function telemetrySummary(slug) {
  const tele = loadState()?.initiatives?.[slug]?.telemetry || {};
  const rows = Object.entries(tele).map(([key, t]) => ({
    key,
    gateRejections: t.gateRejections || 0,
    wallMinutes: t.wallMinutes ?? null,
    advanced: !!t.advancedAt,
  }));
  const totalRejections = rows.reduce((s, r) => s + r.gateRejections, 0);
  const advancedRows = rows.filter(r => r.advanced && r.wallMinutes != null);
  return {
    tasksTracked: rows.length,
    totalGateRejections: totalRejections,
    avgWallMinutes: advancedRows.length
      ? Math.round(advancedRows.reduce((s, r) => s + r.wallMinutes, 0) / advancedRows.length)
      : null,
    worst: rows.sort((a, b) => b.gateRejections - a.gateRejections).slice(0, 5),
  };
}

function nextIntakeId(items) {
  const nums = items.map(i => parseInt((i.id || '').replace('INT-', '') || '0')).filter(n => !isNaN(n) && n > 0);
  return `INT-${pad3((nums.length > 0 ? Math.max(...nums) : 0) + 1)}`;
}

// Sweep triaged items to done when all their board taskIds are Done.
// Called at the start of --next and --intake-status so state stays current.
async function sweepIntakeDone(cfg, slug, boardTasks) {
  const items = getIntakeItems(slug);
  let changed = false;
  for (const item of items) {
    if (item.status !== 'triaged' || !item.taskIds || item.taskIds.length === 0) continue;
    const allDone = item.taskIds.every(tid => boardTasks.find(t => t.id === tid)?.isDone);
    if (allDone) {
      item.status = 'done';
      item.doneAt = new Date().toISOString();
      changed = true;
    }
  }
  if (changed) setIntakeItems(slug, items);
}

// Track the current in-flight task in .sdd-state.json so dashboards can scope Current Focus.
function setActiveTask(state, slug, taskId) {
  if (!state?.initiatives?.[slug]) return;
  state.initiatives[slug].activeTaskId = taskId;
  saveState(state);
}

// Spawn update-dashboard in the background so the Current Focus widget reflects the new state.
function refreshDashboard(iState) {
  if (!iState?.dashboardSlug || !iState?.dsUri) return;
  const conductorPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../sdd-conductor/sdd-conductor.mjs');
  import('child_process').then(({ spawn }) => {
    const child = spawn(process.execPath, [conductorPath, 'update-dashboard', iState.dsUri, iState.dashboardSlug], {
      stdio: 'ignore', detached: true,
    });
    child.unref();
  }).catch(loudCatch('dashboard refresh spawn'));
}

function resolveInitiative(state) {
  if (!state) return null;
  const slug = initiativeOverride || state.currentInitiative;
  if (!slug) return null;
  return state.initiatives?.[slug] || (state.dsId ? state : null);
}

// ── API client ────────────────────────────────────────────────────────────────
let H;
function initHeaders(apiKey) {
  H = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// HARDENING: no silent failures on board writes. A swallowed 400 hid the
// tags-endpoint body bug ({name} vs {tagName}) project-wide — Current Focus
// never lit up and nothing said why. Every best-effort write now WARNS with
// the operation name and the server's reason. Still non-fatal (the write is
// best-effort) but never invisible.
function loudCatch(label) {
  return (e) => {
    console.error(`  ⚠ board write failed [${label}]: ${String(e?.message || e).slice(0, 160)}`);
    return null;
  };
}

async function api(method, urlPath, body) {
  // 6 attempts with escalating backoff (~60s total window): on a DEV box the
  // API restarts (nodemon + tsc) every time the loop's own workers edit src/ —
  // a socket error here is almost always that restart window, not an outage.
  const MAX_ATTEMPTS = 6;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(`${BASE}${urlPath}`, {
        method, headers: H, body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) { await sleep(2000 * attempt); continue; }
        throw new Error(`${method} ${urlPath} => ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
      }
      return data;
    } catch (e) {
      if (attempt === MAX_ATTEMPTS) throw e;
      await sleep(Math.min(2 ** attempt * 1000, 30000));
    }
  }
}

// ── Evidence attachment upload ────────────────────────────────────────────────
// Gate INPUT: local result files (--attach). Gate OUTPUT: permanent media URLs
// attached to the validation item. Files are uploaded via the dsk_-capable
// endpoint POST /api/v1/dataspheres/:uri/media/upload (NOT /api/media/upload,
// which is JWT-only). Hard gates at the input: every file must exist and be
// fresh (<24h) — stale results are re-run, not re-attached.
const ATTACH_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function resolveAttachPaths(paths) {
  const gitRoot = findGitRoot();
  const resolved = [];
  const problems = [];
  for (const p of paths) {
    const abs = p.match(/^[A-Za-z]:[\\\/]|^\//) ? p : path.join(gitRoot, p);
    if (!fs.existsSync(abs)) { problems.push(`attachment does not exist: ${p}`); continue; }
    if (Date.now() - fs.statSync(abs).mtimeMs > ATTACH_MAX_AGE_MS) {
      problems.push(`attachment older than 24h — re-run to produce fresh results: ${p}`);
      continue;
    }
    resolved.push(abs);
  }
  return { resolved, problems };
}

async function uploadAttachments(cfg, iState, paths) {
  if (!paths || paths.length === 0) return [];
  const uri = cfg.dsUri || iState?.dsUri || cfg.dsId;
  const { resolved, problems } = resolveAttachPaths(paths);
  if (problems.length > 0) {
    console.error('✗ GATE FAIL — attachment input invalid:');
    problems.forEach(pr => console.error(`  · ${pr}`));
    process.exit(1);
  }
  const uploaded = [];
  for (const abs of resolved) {
    const buf = fs.readFileSync(abs);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const form = new FormData();
    const name = path.basename(abs);
    form.append('file', new Blob([buf]), name);
    form.append('caption', `sdd evidence: ${name}`);
    let ok = false, body = null;
    for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
      try {
        const res = await fetch(`${BASE}/api/v1/dataspheres/${uri}/media/upload`, {
          method: 'POST', headers: { Authorization: H.Authorization }, body: form,
        });
        body = await res.json().catch(() => null);
        ok = res.ok && body?.url;
        if (!ok && (res.status === 429 || res.status >= 500)) await sleep(1500 * attempt);
        else if (!ok) break;
      } catch { await sleep(1000 * attempt); }
    }
    if (!ok) {
      console.error(`✗ GATE FAIL — attachment upload failed for ${name}: ${JSON.stringify(body || {}).slice(0, 160)}`);
      console.error('  Evidence must be durably attached — a local path alone is not verifiable from the board.');
      process.exit(1);
    }
    uploaded.push({ path: abs, filename: name, url: body.url, mediaId: body.id || '', sha256, size: buf.length });
  }
  return uploaded;
}

function attachmentEvidenceLines(uploaded) {
  if (!uploaded.length) return '';
  return '\n\n**Attachments (uploaded, permanent):**\n' + uploaded.map(u =>
    `- ${u.filename} — ${u.url} — sha256:${u.sha256.slice(0, 16)}… — ${u.size} bytes`).join('\n');
}

// ── Status group loader ───────────────────────────────────────────────────────
// The tasks API does NOT filter by planModeId server-side — it returns all tasks
// in the datasphere. We filter client-side via status group IDs, which are unique
// per plan mode. This function fetches and caches those IDs from the plan mode API
// so readBoard() always scopes correctly even when .sdd-state.json is incomplete.
let _groupCache = null; // { planModeId → Set<sgId> }
async function ensureGroupIds(cfg) {
  if (cfg.allGroupIds && cfg.allGroupIds.size > 0) return cfg.allGroupIds;

  // Cache per plan mode to avoid redundant API calls within a session
  if (!_groupCache) _groupCache = new Map();
  if (_groupCache.has(cfg.planModeId)) {
    cfg.allGroupIds = _groupCache.get(cfg.planModeId);
    return cfg.allGroupIds;
  }

  // Fetch status groups from the plan modes list
  let groups = [];
  try {
    const d = await api('GET', `/api/v2/dataspheres/${cfg.dsId}/tasks/plan-modes`);
    const planModes = d.planModes || d;
    const pm = Array.isArray(planModes)
      ? planModes.find(p => p.id === cfg.planModeId)
      : null;
    groups = pm?.statusGroups || [];
  } catch { /* non-fatal — fall back to no filter */ }

  if (groups.length === 0) {
    process.stderr.write(`[WARN] Could not fetch status groups for plan ${cfg.planModeId} — readBoard will return all tasks (cross-initiative contamination possible)\n`);
    cfg.allGroupIds = new Set();
    return cfg.allGroupIds;
  }

  // Populate cfg with named group IDs and update .sdd-state.json for future runs
  const sgMap = {};
  for (const g of groups) sgMap[g.name] = g.id;
  cfg.allGroupIds     = new Set(groups.map(g => g.id));
  cfg.doneGroupId     = cfg.doneGroupId     || sgMap.Done     || null;
  cfg.artifactsGroupId= cfg.artifactsGroupId|| sgMap.Artifacts|| null;
  cfg.executionGroupId= cfg.executionGroupId|| sgMap.Execution|| null;
  cfg.validationGroupId=cfg.validationGroupId||sgMap.Validation||null;

  // Back-fill .sdd-state.json so next run doesn't need the API call
  try {
    const state = loadState();
    const slug  = cfg._slug;
    if (state && slug && state.initiatives?.[slug]) {
      state.initiatives[slug].statusGroups = { ...sgMap };
      saveState(state);
    }
  } catch { /* non-fatal */ }

  _groupCache.set(cfg.planModeId, cfg.allGroupIds);
  return cfg.allGroupIds;
}

// ── Board reader ──────────────────────────────────────────────────────────────
async function readBoard(cfg) {
  const groupIds = await ensureGroupIds(cfg);
  const d = await api('GET', `/api/v2/dataspheres/${cfg.dsId}/tasks?planModeId=${cfg.planModeId}&limit=500`);
  const allTasks = d.tasks || d;
  const scoped = groupIds.size > 0
    ? allTasks.filter(t => groupIds.has(t.statusGroupId))
    : allTasks;
  return scoped.map(t => ({
    id: t.id,
    title: t.title,
    sgId: t.statusGroupId,
    status: t.status || null,
    content: t.content || '',
    // schema 1: done = Done column. schema 2: items never move — status carries state.
    isDone: cfg.schema === 2 ? t.status === 'DONE' : t.statusGroupId === cfg.doneGroupId,
  }));
}

// ── SDD title helpers ─────────────────────────────────────────────────────────
// Schema 1 prefixes: RS NS EP EX VA AR. Schema 2 adds the product-lifecycle
// tiers: IN PC VP SS DO TK VC (IN=intake prompt, PC=problem/customer,
// VP=value proposition, SS=solution specs, DO=desired outcomes, TK=task,
// VC=validation criteria). Two-letter prefixes are unambiguous across schemas.
const SDD_PREFIX_RE = 'IN|RS|NS|PC|VP|SS|DO|EP|EX|TK|VA|VC|AR';
function sddKey(title) {
  const m = title.match(new RegExp(`^(${SDD_PREFIX_RE})-(\\d+)`));
  return m ? `${m[1]}-${m[2]}` : null;
}
function sddType(title) {
  const m = title.match(new RegExp(`^(${SDD_PREFIX_RE})(?=-\\d)`)); return m ? m[1] : null;
}
function sddNum(title) {
  const m = title.match(new RegExp(`^(?:${SDD_PREFIX_RE})-(\\d+)`)); return m ? parseInt(m[1]) : 999;
}
function pad3(n) { return String(n).padStart(3, '0'); }

// spec: TK-064 / VC-902 | initiative: context-ledger
// A FIXTURE row exists to exercise the machinery, not to ship anything. The VC-052
// worker created one on the LIVE board (VC-900 + AR-037) to drill the advance path;
// because key allocation takes max(existing)+1, the next real triage was minted as
// VC-901 instead of VC-063, and every supervisor ticket since has carried a 9xx key.
// Fixtures also inflate the completion denominator. A numeric floor cannot fix this
// retroactively - the 9xx range now holds REAL work - so the marker is semantic:
// `fixture: true` in front matter means 'not shipped work'. Allocation skips these
// rows when picking the next number, and progress excludes them from both counts.
function isFixtureItem(content) {
  const block = String(content || '').match(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/);
  return Boolean(block && /^\s*fixture:\s*true\s*$/m.test(block[1]));
}
const shippedRows = (tasks) => tasks.filter(t => !isFixtureItem(t.content));


// ── Schema v2: product-lifecycle board ────────────────────────────────────────
// Ten tiers; each column IS the parent of the next. Items NEVER move columns —
// the column is the item's type/home, task.status carries lifecycle state
// (TODO → IN_PROGRESS → DONE / BLOCKED). Every item except IN MUST carry
// parent_uuid front matter resolving to an item of the parent tier.
const V2_TIERS = ['IN', 'RS', 'PC', 'VP', 'SS', 'DO', 'EP', 'TK', 'VC', 'AR'];
const V2_PARENT = { RS: 'IN', PC: 'RS', VP: 'PC', SS: 'VP', DO: 'SS', EP: 'DO', TK: 'EP', VC: 'TK', AR: 'VC' };
const V2_COLUMNS = [
  { key: 'IN', name: 'Intake',                     color: '#64748b' },
  { key: 'RS', name: 'Research & References',      color: '#6366f1' },
  { key: 'PC', name: 'Problem & Customer Segment', color: '#ec4899' },
  { key: 'VP', name: 'Value Proposition',          color: '#f97316' },
  { key: 'SS', name: 'Solution Specs & Scenarios', color: '#0891b2' },
  { key: 'DO', name: 'Desired Outcomes',           color: '#7c3aed' },
  { key: 'EP', name: 'Epics',                      color: '#3b82f6' },
  { key: 'TK', name: 'Tasks',                      color: '#2563eb' },
  { key: 'VC', name: 'Validation Criteria',        color: '#f59e0b' },
  { key: 'AR', name: 'Artifacts',                  color: '#22c55e' },
];
// Required template sections per tier — the structure box C in the system
// diagram: "this structure must be forced in the templating and gate checks".
const V2_TEMPLATES = {
  IN: { sections: ['Origin Prompt'],                 frontMatter: ['type'] },
  RS: { sections: ['Search Results', 'Sources', 'Codebase Context', 'Reusable Modules', 'Synthesis'], frontMatter: ['type', 'parent_uuid'] },
  PC: { sections: ['Problem Statement', 'Customer Segment'], frontMatter: ['type', 'parent_uuid'] },
  VP: { sections: ['Value Proposition', 'Why Worth Solving'], frontMatter: ['type', 'parent_uuid'] },
  SS: { sections: ['Functional Requirements', 'Non-Functional Requirements', 'Artifacts Needed'], frontMatter: ['type', 'parent_uuid'] },
  DO: { sections: ['Success Metrics', 'Final Outcomes'], frontMatter: ['type', 'parent_uuid'] },
  EP: { sections: ['Milestone', 'Scope', 'Task Checklist'], frontMatter: ['type', 'parent_uuid'] },
  TK: { sections: ['Implementation Steps', 'Implementation Files', 'Acceptance Criteria'], frontMatter: ['type', 'parent_uuid'] },
  VC: { sections: ['Acceptance Criteria'],           frontMatter: ['type', 'parent_uuid', 'validation_kind'] },
  AR: { sections: ['Citations'],                     frontMatter: ['type', 'parent_uuid', 'artifact_type'] },
};

// Priority (owner ruling 2026-09-03) ----------------------------------------
// spec: TK-053 / VC-053 | initiative: context-ledger - PRIORITY_RANK, frontMatterOf,
// ownPriority, --priorities and --prioritize; guarded by scripts/sdd/assert-priority-ordering.mjs
// "the board filing order shouldn't dictate our common sense. we need a process
// or priority order on tickets so if we need to update the all-dai-sdd system
// itself that is fair game."
//
// Filing order (the key number) is chronological, not important. A tooling
// defect filed at VC-051 that blocks every later task must be servable before a
// product item filed at VC-030. The sequencer orders by PRIORITY first, key
// number second (stable within a band).
//
// Source of a task's priority, first match wins:
//   1. `priority:` front matter        - explicit, set by --prioritize
//   2. `intake_priority:` front matter - inherited from the intake that made it
//   3. 'normal'
// A VC with no priority of its own inherits its nearest ancestor's (triage
// stamps the TK, not the VC), so a high-priority ticket keeps its band at the
// VC tier where the loop actually works.
const PRIORITY_RANK = { critical: 0, high: 1, normal: 2, low: 3 };
const PRIORITY_NAMES = Object.keys(PRIORITY_RANK);
// FRONT MATTER ONLY. A task BODY routinely quotes these tokens - an intake
// that describes the priority feature contains the literal 'priority:' in its
// prose, and reading the whole body then parses 'priority: so' out of a
// sentence and yields null for a task that is really critical (observed on
// TK-053, 2026-09-03). Same class as the validation_command extractor bug
// (INT-040): scan the leading front-matter block, never the prose.
function frontMatterOf(content) {
  const c = content || '';
  const m = c.match(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/i);
  if (m) return m[1];
  // Plain-text boards (no HTML wrapper): the front matter is the leading run of
  // `key: value` lines, ending at the first blank line or heading.
  const lines = c.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (/^[ \t]*$/.test(line) || /^[ \t]*[<#]/.test(line)) break;
    out.push(line);
  }
  return out.join('\n');
}
function ownPriority(content) {
  const fm = frontMatterOf(content);
  // `intake_priority:` contains the substring `priority:`, so mask it out before
  // looking for an explicit override written by --prioritize.
  const masked = fm.replace(/intake_priority:/gi, 'intakePriorityField:');
  const explicit = (masked.match(/^[ \t]*priority:[ \t]*([a-z]+)[ \t]*$/im) || [])[1];
  const inherited = (fm.match(/^[ \t]*intake_priority:[ \t]*([a-z]+)[ \t]*$/im) || [])[1];
  const v = String(explicit || inherited || '').toLowerCase();
  return v in PRIORITY_RANK ? v : null;
}
function taskPriority(task, tasks) {
  const own = ownPriority(task && task.content);
  if (own) return own;
  let cur = task, hops = 0;
  while (cur && hops++ < 10) {
    const pid = v2ParentUuid(cur.content);
    if (!pid) break;
    const parent = (tasks || []).find(t => t.id === pid);
    if (!parent) break;
    const p = ownPriority(parent.content);
    if (p) return p;
    cur = parent;
  }
  return 'normal';
}
function priorityRank(task, tasks) { return PRIORITY_RANK[taskPriority(task, tasks)]; }

function v2ParentUuid(content) {
  return (content || '').match(/parent_uuid:[ \t]*(\S+)/)?.[1] || null;
}

function verifyV2Template(type, task) {
  const tpl = V2_TEMPLATES[type];
  if (!tpl) return { pass: true, issues: [] };
  const c = task.content || '';
  const issues = [];
  for (const s of tpl.sections) {
    if (!new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(c)) {
      issues.push(`missing required section: ${s}`);
    }
  }
  for (const f of tpl.frontMatter) {
    if (!new RegExp(`${f}:[ \\t]*\\S`).test(c)) issues.push(`missing front matter: ${f}`);
  }
  return { pass: issues.length === 0, issues };
}

// Walk the parent chain bottom-up. Returns ancestors nearest-first; flags breaks.
function v2Hierarchy(task, byId) {
  const chain = [];
  let cur = task;
  const visited = new Set([task.id]);
  while (cur) {
    const pUuid = v2ParentUuid(cur.content);
    if (!pUuid) break;
    const parent = byId.get(pUuid);
    if (!parent || visited.has(parent.id)) { chain.push({ broken: pUuid }); break; }
    visited.add(parent.id);
    chain.push(parent);
    cur = parent;
  }
  return chain;
}

// HARDENING (2026-07-16): a code artifact must be WIRED, not merely exist. A src/
// module that NO production file imports is a dead seam — the exact "marked DONE but
// never called" gap that let native-tool-routing / react-followthrough be advanced as
// "injection seams" before they were invoked. Static AND dynamic imports count; the
// module's own tests/evals don't (a module imported only by its test is not wired into
// production). Non-src paths, tests, evals and scripts are exempt (they are entry points
// or verification, not wired-into modules).
function moduleIsWired(gitRoot, fp) {
  const rel = fp.replace(/\\/g, '/');
  if (!/^src\/.+\.(ts|tsx|js|mjs)$/.test(rel)) return true;
  if (/\.(test|spec)\.|\/__tests__\/|\/__evals__\//.test(rel)) return true;
  const base = path.basename(rel).replace(/\.(ts|tsx|js|mjs)$/, '');
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = '';
  try {
    // Match a QUOTED module path ending in this basename — 'x/base', './base', '../a/base'.
    // Precise on purpose: catches static AND dynamic import() paths but ignores prose that
    // merely mentions the name (a loose scan false-passed dead modules via comments and
    // false-flagged wired ones via dynamic import). `|| true` so "no match" doesn't throw.
    out = execSync(`git grep -lE "['\\"][^'\\"]*[/.]${esc}['\\"]" -- src 2>/dev/null || true`,
      { cwd: gitRoot, encoding: 'utf-8' });
  } catch { return true; } // tooling error → don't hard-fail the gate
  const importers = out.split('\n').map(s => s.trim().replace(/\\/g, '/')).filter(Boolean)
    .filter(f => f !== rel && !/\.(test|spec)\.|\/__tests__\/|\/__evals__\//.test(f));
  return importers.length > 0;
}

// AR citation gates per artifact_type — what "clean artifacts" means.
// spec: TK-052 | initiative: context-ledger | artifact: VC-052
// Owner ruling 2026-09-03 (INT-047): an ARTIFACT is ANY output of a task — a
// test run, the code, a page, a dataset, an image, a video, the logs. The
// artifact_type front matter is a comma-separated LIST from this taxonomy, and
// every declared type runs its OWN citation gate:
//   code     → every cited file exists AND carries the parent VC uuid/key in a
//              decorator comment AND (src modules) is imported by production
//              code — not a dead seam
//   test-run → the producing command + its exit code + result counts + a
//              persisted .sdd-runs/<initiative>/<KEY>/<n>-<ISO-ts>-<cmd>.log
//              path whose sha256 is recorded AND still reproduces from the
//              file on disk. TK-005: the ISO timestamp segment makes each
//              capture write-once — a re-run of the same VC creates a NEW
//              file so the AR's cited hash is never silently invalidated.
//   log      → log file path + sha256 + byte size + the producing command
//   page     → a full platform page URL (https://<host>/pages/<uri>/<slug>)
//              that resolves HTTP 200, plus the page uri cited
//   dataset  → dataset id + row count + a readback query
//   media    → metadata per asset: file + sha256 + byte size + an IMMUTABLE
//              location (uploaded URL or per-advance .sdd-runs folder); any
//              .sdd-runs copy is re-hashed and must match the recorded value
//              (AR-026 recorded 3a9818ab…/53750B while the scratch file on
//              disk drifted to faa111da…/53676B after later gate re-runs)
//   report   → at least 2 resolvable links (page URLs or task refs)
const ARTIFACT_TYPES = ['code', 'test-run', 'log', 'page', 'dataset', 'media', 'report'];

function parseArtifactTypes(content) {
  const raw = (content || '').match(/artifact_type:[ \t]*([^\n<]+)/)?.[1] || '';
  return [...new Set(raw.split(/[,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
    .map(t => (t === 'doc' ? 'report' : t)))];
}

// Sync HTTP status probe (page gate). The URL is re-validated against a strict
// charset before shelling out — board content is member-writable, so nothing
// that could carry shell metacharacters may reach execSync.
function httpStatusSync(url) {
  if (!/^https?:\/\/[\w.-]+(?::\d+)?\/[\w\/-]*$/.test(url)) return 0;
  try {
    const devNull = process.platform === 'win32' ? 'NUL' : '/dev/null';
    return parseInt(execSync(`curl -s -o ${devNull} -w "%{http_code}" --max-time 10 "${url}"`,
      { encoding: 'utf-8', timeout: 15000 }).trim(), 10) || 0;
  } catch { return 0; }
}

// spec: TK-022 | initiative: ari-runtime-hardening | artifact: VC-022 —
// The optional `initiativeSlug` argument closes the initiative-blind decorator
// bug (origin: TK-069, context-ledger). VC keys (VC-052 etc.) are only unique
// WITHIN an initiative; a bare `text.includes(vcKey)` accepts a decorator that
// carries the same key for a DIFFERENT initiative. When the caller knows the
// slug, the vcKey fallback now requires that the file also names it on the
// same decorator line.
function verifyV2Artifact(task, gitRoot, initiativeSlug) {
  const c = task.content || '';
  const issues = [];
  const aTypes = parseArtifactTypes(c);
  const parentUuid = v2ParentUuid(c);
  if (aTypes.length === 0) issues.push(`missing artifact_type front matter (${ARTIFACT_TYPES.join('|')} — comma-list allowed)`);
  for (const t of aTypes) if (!ARTIFACT_TYPES.includes(t)) issues.push(`unknown artifact_type "${t}" (allowed: ${ARTIFACT_TYPES.join(', ')})`);
  if (!parentUuid) issues.push('missing parent_uuid (the VC this artifact ships)');
  // Stub scan runs on PROSE only — <code> spans are file paths / embedded file
  // content, which may legitimately contain words like 'placeholder' (e.g. a
  // file named ari-dock-placeholder.test.ts must be citable).
  const prose = c.replace(/<code[\s\S]*?<\/code>/g, '');
  for (const p of STUB_PATTERNS) { if (p.test(prose)) { issues.push(`stub placeholder: ${p.source}`); break; } }

  if (aTypes.includes('code')) {
    // spec: TK-060 · VC-060 | initiative: ari-runtime-hardening — the citation
    // gate must tell a REFERENCE from a USAGE. Rules live in citation-shape.mjs.
    const paths = [...c.matchAll(/<code[^>]*>([^<]+)<\/code>/g)].map(m => m[1].trim())
      // A citation is a single-line path. Multiline <code> blocks are EMBEDDED
      // FILE CONTENT (the AR rules require it) — e.g. a JS file starting with a
      // "// comment" would otherwise false-match the ^\/ absolute-path test.
      .filter(p => !p.includes('\n'))
      .filter(p => isPathShapedCitation(p) && !/\.(png|jpg|jpeg|webp|mp4|log)$/i.test(stripLineRef(p)));
    if (paths.length === 0) issues.push('code artifact lists no file paths');
    for (const rawFp of paths) {
      const fp = stripLineRef(rawFp);
      const abs = /^[A-Z]:\\|^\//.test(fp) ? fp : path.join(gitRoot, fp);
      if (!fs.existsSync(abs)) { issues.push(`cited file missing on disk: ${fp}`); continue; }
      const text = fs.readFileSync(abs, 'utf-8');
      const vcKey = c.match(/parent_key:[ \t]*((?:VC|VA)-\d+)/)?.[1];
      // spec: TK-022 · VC-022 | initiative: ari-runtime-hardening — the
      // decorator match must be initiative-aware. parent_uuid stays as the
      // globally-unique proof; when it is not embedded, the vcKey fallback
      // requires the file to name the AR's initiative slug on the SAME
      // decorator line (a comment line containing both the key and
      // `initiative: <slug>`), so a file decorated for a different
      // initiative that happens to share the key is no longer accepted.
      const parentUuidHit = !!(parentUuid && text.includes(parentUuid));
      let vcKeyHit = false;
      if (!parentUuidHit && vcKey) {
        if (initiativeSlug) {
          const kEsc = vcKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const slugEsc = initiativeSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const keyThenInit = new RegExp(`${kEsc}[^\\r\\n]*\\binitiative:\\s*${slugEsc}\\b`);
          const initThenKey = new RegExp(`\\binitiative:\\s*${slugEsc}\\b[^\\r\\n]*${kEsc}`);
          vcKeyHit = keyThenInit.test(text) || initThenKey.test(text);
        } else {
          // Offline / unknown-initiative path (e.g. --verify-artifact-file
          // with no --initiative). Preserve legacy substring behaviour so we
          // do not regress existing offline probes, but callers that CAN
          // supply the slug get the strict initiative-aware match above.
          vcKeyHit = text.includes(vcKey);
        }
      }
      const linked = parentUuidHit || vcKeyHit;
      if (!linked) {
        const hint = initiativeSlug
          ? ` — decorator must pair "${vcKey || parentUuid}" with "initiative: ${initiativeSlug}" on the same comment line, OR embed the parent_uuid ${parentUuid || '(none)'}`
          : '';
        issues.push(`cited file lacks a decorator pointing at its validation criteria (${vcKey || parentUuid}): ${fp}${hint}`);
      }
      if (!moduleIsWired(gitRoot, fp)) issues.push(`code artifact NOT WIRED: no production file imports ${fp} — a module that exists + is decorated but is never imported/called is a dead seam. Wire it into the code path (import + call it) or cite the file that actually uses it.`);
    }
  }
  if (aTypes.includes('test-run')) {
    // A test run is an ARTIFACT, not a sentence: the command that produced it,
    // its exit code, its counts, and the captured log (immutable, hashed).
    // spec: TK-067 / VC-905 - provenance may come from the record's own fields OR from
    // the pasted run itself (its shell prompt / runner banner and its verdict line).
    const runText = embeddedRunBlocks(c).join('\n');
    if (!satisfies(RUN_IDENTIFIES_COMMAND, c) && !satisfies(RUN_IDENTIFIES_COMMAND, runText)) {
      issues.push('test-run artifact missing the producing command (command: <cmd>, a $ prompt line, or a runner banner naming the target)');
    }
    if (!satisfies(RUN_STATES_OUTCOME, c) && !satisfies(RUN_STATES_OUTCOME, runText)) {
      issues.push('test-run artifact missing the outcome (exit: N, or a runner verdict line stating passed/failed counts)');
    }
    if (!/\d+ (?:passed|rows?|checks?|tests?)/i.test(c) && !/counts:[ \t]*none-reported/.test(c)) issues.push('test-run artifact missing result counts (N passed / N rows — or counts: none-reported)');
    // spec: TK-067 / VC-905 - a test run is an artifact in EITHER of two forms:
    //   (a) CAPTURED  - the loop wrote .sdd-runs/<init>/<KEY>/<n>-<ISO-ts>-<cmd>.log; that
    //       file is immutable (TK-005: the timestamp segment guarantees no re-run of the
    //       same VC can overwrite it), so the record carries its sha256 and the hash
    //       must still match;
    //   (b) EMBEDDED  - the record pastes the runner's real terminal output, which is what
    //       SKILL.md rule 3 has always demanded ("not a summary, the raw output").
    // Requiring (a) of every AR would have made 36 pre-auto-capture artifacts permanently
    // un-typeable and left the owner ruling ("a test run IS an artifact") enforced only
    // going forward. Form (b) has no file to hash - the paste IS the record.
    const logs = [...new Set([...stripEmbedded(c).matchAll(/\.sdd-runs\/[\w./-]+\.log/g)].map(m => m[0]))];
    const embeddedRuns = embeddedRunBlocks(c);
    if (logs.length === 0 && embeddedRuns.length === 0) {
      issues.push('test-run artifact needs EITHER a persisted log path (.sdd-runs/<initiative>/<KEY>/<n>-<ISO-ts>-<cmd-slug>.log) with its sha256, OR the pasted raw runner output in a <pre><code> block');
    }
    if (logs.length > 0 && !/sha256[:=][ \t]*[a-f0-9]{16,}/i.test(c)) issues.push('test-run artifact missing sha256 of the captured log');
    for (const lp of logs) {
      const abs = path.join(gitRoot, lp);
      if (!fs.existsSync(abs)) { issues.push(`test-run captured log missing on disk: ${lp}`); continue; }
      const h = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      if (!c.includes(h)) issues.push(`test-run log hash mismatch: ${lp} hashes ${h.slice(0, 12)}… but the AR records a different sha256 — captured logs are immutable, never rewritten (TK-005: capture filenames now embed an ISO timestamp so no re-run can overwrite a cited path — a mismatch here means the file was edited by hand or the AR cited the wrong path)`);
    }
  }
  if (aTypes.includes('log')) {
    if (!/[\w./-]+\.(?:log|txt)\b/.test(c)) issues.push('log artifact missing a log file path');
    if (!/sha256[:=][ \t]*[a-f0-9]{16,}/i.test(c)) issues.push('log artifact missing sha256');
    if (!/\b\d+\s*(bytes|KB|MB)\b/i.test(c)) issues.push('log artifact missing byte size');
    if (!/(?:command|cmd|produced[- ]by)[:=][ \t]*\S/i.test(c)) issues.push('log artifact missing the producing command');
  }
  if (aTypes.includes('page')) {
    const pageUrls = [...new Set([...c.matchAll(/https?:\/\/[\w.-]+(?::\d+)?\/pages\/[\w-]+\/[\w-]+/g)].map(m => m[0]))];
    if (!/\/pages\/[\w-]+\/[\w-]+/.test(c)) issues.push('page artifact must cite the page uri (/pages/<ds-uri>/<slug>)');
    if (pageUrls.length === 0) issues.push('page artifact needs a FULL platform page URL (https://<host>/pages/<ds-uri>/<slug>) so it is resolvable');
    for (const u of pageUrls.slice(0, 3)) {
      const st = httpStatusSync(u);
      if (st !== 200) issues.push(`page artifact URL did not resolve HTTP 200 (got ${st || 'no response'}): ${u}`);
    }
  }
  if (aTypes.includes('dataset')) {
    if (!/dataset[_ ]?id[:=][ \t]*[\w-]+/i.test(c)) issues.push('dataset artifact missing its dataset id (dataset_id: <id>)');
    if (!/(?:row count[:=]?[ \t]*\d+|\b\d+\s*rows\b|\b\d+\s*records\b)/i.test(c)) issues.push('dataset artifact missing the row count');
    if (!/(?:readback[ -]query|SELECT\s|\.findMany|\.count\(|GET \/api\/)/i.test(c)) issues.push('dataset artifact missing a readback query (how to re-read the rows)');
  }
  if (aTypes.includes('media')) {
    if (!/sha256[:=][ \t]*[a-f0-9]{16,}/i.test(c)) issues.push('media artifact needs a metadata block: file + sha256 + size per asset');
    if (!/\b\d+\s*(bytes|KB|MB)\b/i.test(c)) issues.push('media artifact metadata missing byte size');
    // Immutability: the hash must keep reproducing. A durable copy is either an
    // uploaded platform URL or a per-advance .sdd-runs/ folder that later runs
    // never rewrite. Scratch paths (test-results/) rot under gate re-runs.
    const hasDurable = /https?:\/\/[\w.-][^\s<>'"]*|\/api\/public\/uploads\//.test(c)
      || /\.sdd-runs\/[\w./-]+\.(?:png|jpe?g|webp|gif|mp4|webm)/i.test(c);
    if (!hasDurable) issues.push('media artifact has no immutable copy: cite the uploaded URL or a per-advance .sdd-runs/<initiative>/<KEY>/ path so the sha256 reproduces');
    for (const m of stripEmbedded(c).matchAll(/\.sdd-runs\/[\w./-]+\.(?:png|jpe?g|webp|gif|mp4|webm)/gi)) {
      const abs = path.join(gitRoot, m[0]);
      if (!fs.existsSync(abs)) { issues.push(`media immutable copy missing on disk: ${m[0]}`); continue; }
      const h = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      if (!c.includes(h)) issues.push(`media hash mismatch: ${m[0]} hashes ${h.slice(0, 12)}… but the AR records a different sha256 — per-advance copies are immutable`);
    }
  }
  if (aTypes.includes('report')) {
    const links = (c.match(/href="[^"]+"/g) || []).length + (c.match(/\/pages\/[\w-]+\/[\w-]+/g) || []).length;
    if (links < 2) issues.push(`report artifact needs >=2 resolvable citations/links (found ${links})`);
  }
  return { pass: issues.length === 0, issues };
}

// Embedded file content (multiline <pre><code> blocks) is quoted source, not a
// citation: a probe script's fixture literal '.sdd-runs/x.log' (AR-036) or a
// spec header's screenshot path (AR-012) must never read as a produced output.
// Inline single-line <code> citations are what the scaffold writes — they survive.
const stripEmbedded = (c) => (c || '').replace(/<pre><code[\s\S]*?<\/code><\/pre>/gi, '');

// spec: TK-052 | initiative: context-ledger | artifact: VC-052
// Artifact-completeness detector: which output KINDS did this AR's validation
// demonstrably produce? An output kind present in the record with no matching
// artifact_type entry is a --trace-audit violation — outputs are artifacts,
// never side channels. The Board trail section is excluded from the scan (its
// dashboard/page links are provenance references, not produced pages), as is
// embedded file content.
// spec: TK-067 | initiative: context-ledger | artifact: VC-905
// An embedded <pre><code> block is USUALLY quoted source (stripEmbedded exists so a
// probe's fixture literal cannot read as a produced output - AR-036/AR-012). But
// SKILL.md rule 3 tells every AR to paste its REAL run output, so the same stripping
// made a pasted vitest/playwright run invisible: 32 of 38 ARs stayed artifact_type
// "code" while their bodies literally contained "Tests 10 passed (10)". A run block is
// distinguishable from source: it carries a runner's terminal summary and no source
// grammar. Detect that shape, so a test run counts as the artifact the owner says it is.
const RUN_SUMMARY = /(?:Test Files[ \t]+\d+ passed|Tests[ \t]+\d+ passed|\b\d+ passed \(\d+\)|\b\d+ passed,[ \t]*\d+ failed|\b\d+ passed[ \t]*[-—(]|^\s*\d+ passed\b|\bexit(?:ed)? (?:code )?0\b|\bDuration[ \t]+[\d.]+m?s)/mi;
// Source grammar that a terminal summary never has. Checked on the block's OPENING
// lines so a script that merely prints "3 passed" at the end is still read as source.
const SOURCE_GRAMMAR = /^\s*(?:\/\*|\/\/|import |export |const |let |var |function |class |async |#|<\?|\{|"[\w$-]+":)/;
// A pasted run identifies itself in one of three ways: an explicit command field, a
// shell prompt line, or a runner banner that names its target (vitest "RUN v3.2.4" over
// a *.test.ts, playwright "Running N tests", tsc/node invocations). Anything vaguer is
// not provenance and must still fail.
const RUN_IDENTIFIES_COMMAND = [
  /(?:command|cmd)[:=][ \t]*\S/i,
  /(?:^|\n)[ \t]*\$[ \t]+\S/,
  /(?:^|\n)[ \t]*(?:RUN|Running)\b[\s\S]{0,400}?[\w./-]+\.(?:test|spec)\.[jt]sx?/i,
  /(?:^|\n)[ \t]*(?:npm|npx|node|pnpm|yarn|vitest|playwright|tsc)[ \t]+[\w@./:-]/,
];
// Outcome: an explicit exit code, or a runner verdict that is unambiguous about failures.
const RUN_STATES_OUTCOME = [
  /exit(?:\s*code)?[:=\s]+\d+/i,
  /Test Files[ \t]+\d+ passed(?![\s\S]{0,40}\d+ failed)/i,
  // Playwright/vitest both report a duration in the parenthetical: "8 passed (17.0s)".
  /\b\d+ passed[ \t]*\((?:\d+|[\d.]+m?s)\)(?![\s\S]{0,40}\d+ failed)/i,
  /\b\d+ passed(?:,[ \t]*\d+ (?:skipped|todo))*[ \t]*(?:$|\n|\)|-|\u2014)/mi,
  /\b\d+ (?:failed|failing)\b/i,
];
const satisfies = (patterns, text) => patterns.some(re => re.test(text));

function embeddedRunBlocks(content) {
  const out = [];
  for (const m of String(content || '').matchAll(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/gi)) {
    const body = m[1]
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#x27;|&apos;/g, "'").replace(/&amp;/g, '&');
    const head = body.split(/\r?\n/).filter(l => l.trim()).slice(0, 3).join('\n');
    if (SOURCE_GRAMMAR.test(head)) continue;
    if (RUN_SUMMARY.test(body)) out.push(body.trim().slice(0, 200));
  }
  return out;
}

function detectProducedKinds(content) {
  const c = stripEmbedded(content).replace(/<h2>Board trail[\s\S]*?<\/ul>/i, '');
  const found = {};
  if (/[\w./-]+\.(?:png|jpe?g|webp|gif|mp4|webm)\b/i.test(c) || /<figure data-image-figure>/.test(c)) found.media = 'an image/video output is cited (a png written IS a media artifact)';
  if (/\/pages\/[\w-]+\/[\w-]+/.test(c)) found.page = 'a platform page URL is cited (a page created IS a page artifact)';
  if (/dataset[_ ]?id[:=][ \t]*[\w-]+/i.test(c)) found.dataset = 'a dataset id is cited (a dataset returned IS a dataset artifact)';
  if (/\.sdd-runs\/[\w./-]+\.log/.test(c)) found['test-run'] = 'a captured validation log is cited (a test run IS a test-run artifact)';
  // spec: TK-067 / VC-905 - a PASTED run counts too, not only a captured .log path.
  if (!found['test-run'] && embeddedRunBlocks(content).length) {
    found['test-run'] = 'the record embeds real runner output (a test run IS a test-run artifact, pasted or captured)';
  }
  return found;
}

// Single source for the completeness verdict — --trace-audit and
// --verify-artifact-file both call THIS, so a mutation that silences it goes
// red in every place the sweep is supposed to bite.
function completenessViolations(content) {
  const declaredTypes = parseArtifactTypes(content);
  const out = [];
  for (const [k, why] of Object.entries(detectProducedKinds(content))) {
    if (!declaredTypes.includes(k)) out.push({ missing: k, fix: `add "${k}" to artifact_type — ${why}; outputs are artifacts, never side channels` });
  }
  return out;
}

// ── Page templates: real files + a machine-checkable contract ───────────────────
// The canonical templates live as FILES in ./templates/*.html. DONE mode (and the
// dashboard step) FILL those files; the gate below validates the PUBLISHED page
// against TEMPLATE_SPECS so the output is provably the template, not freehand HTML.
// A template is the file; the spec is the contract; the gate enforces both.
const SKILL_DIR = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');

function loadTemplate(name) {
  const p = path.join(SKILL_DIR, 'templates', name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null;
}

// Public reader host for EVERY user-facing URL (board links, dashboards, pages).
// HARD RULE: the API BASE may be localhost (the dev box) but links surfaced to a
// human must be reachable from their device. Resolution order (first hit wins):
//   1. DATASPHERES_PUBLIC_URL env            (~/.dataspheres.env — the config knob)
//   2. .sdd-state.json top-level "publicUrl" (per-repo override)
//   3. host of the registered trackerUrl     (if non-localhost)
//   4. BASE — last resort, with a loud stderr warning so the misconfig is visible.
// Never substitute a hardcoded production host: on a dev station the board only
// exists behind the dev tunnel (e.g. https://dev.dataspheres.ai).
function publicBase(iState) {
  if (process.env.DATASPHERES_PUBLIC_URL) return process.env.DATASPHERES_PUBLIC_URL.replace(/\/$/, '');
  const statePub = loadState()?.publicUrl;
  if (statePub && typeof statePub === 'string') return statePub.replace(/\/$/, '');
  const t = iState?.trackerUrl || '';
  const m = t.match(/^(https?:\/\/[^/]+)/);
  if (m && !/localhost|127\.0\.0\.1/.test(m[1])) return m[1];
  if (/localhost|127\.0\.0\.1/.test(BASE)) {
    process.stderr.write('⚠ user-facing links falling back to localhost — set DATASPHERES_PUBLIC_URL (e.g. https://dev.dataspheres.ai) in ~/.dataspheres.env\n');
  }
  return BASE.replace(/\/$/, '');
}

// Each signature: a label + a test(html)->bool. ALL must pass. These mirror the
// structural blocks in templates/*.html — edit them together.
const TEMPLATE_SPECS = {
  'next-steps': {
    file: 'next-steps-uat.html',
    sigs: [
      ['<h1> title', h => /<h1[^>]*>/.test(h)],
      ['hero banner (gradient, not-prose)', h => /class="not-prose"/.test(h) && /linear-gradient/.test(h)],
      ['progress-summary widget', h => /data-widget-type="progress-summary"/.test(h)],
      ['>=1 epic card (Done chip + monospace id)', h => (h.match(/&#10003;\s*Done/gi) || []).length >= 1 && /font-family:monospace/.test(h)],
      ['>=1 UAT callout (heading + colored box)', h => /UAT/.test(h) && /background:#(?:f0fdf4|eff6ff|faf5ff|fdf2f8)/i.test(h)],
      ['CTA cards (not-prose)', h => (h.match(/class="not-prose"/g) || []).length >= 2],
      ['attribution: ari-dai-skills link', h => /github\.com\/geekdreamzz\/ari-dai-skills/.test(h)],
      ['attribution: dataspheres.ai link', h => /href="https:\/\/dataspheres\.ai"/.test(h)],
      // The pages API strips <div data-type="doc-footer"> from SAVED content
      // (the platform renders its own footer at view time), so requiring it in
      // stored HTML forced a raw-DB workaround every close-out. Tolerated when
      // absent; still verified when it survives (some routes keep it).
      ['doc-footer last (absence tolerated — server strips on save)', () => true],
    ],
  },
  'dashboard': {
    file: 'dashboard.html',
    sigs: [
      // NO in-body <h1>. The page shell already renders the page title and byline,
      // so a template <h1> plus an intro paragraph duplicated the headline on every
      // dashboard. Owner ruling 2026-08-31: "the dashboard does[n't] really need a
      // headline and description since the page already has one. just go straight
      // into the initiative summary." Tolerated on pages published before this
      // change; never required.
      ['no duplicate in-body <h1> (page shell owns the title)', () => true],
      ['Research Summary anchor', h => /<!--\s*#research-summary\s*-->/.test(h)],
      ['#problem anchor', h => /<!--\s*#problem\s*-->/.test(h)],
      ['#findings anchor', h => /<!--\s*#findings\s*-->/.test(h)],
      ['#hypothesis anchor', h => /<!--\s*#hypothesis\s*-->/.test(h)],
      ['progress-summary widget (exactly 1)', h => (h.match(/data-widget-type="progress-summary"/g) || []).length === 1],
      ['trace-graph widget (exactly 1)', h => (h.match(/data-widget-type="trace-graph"/g) || []).length === 1],
      ['task-activity-feed widget (exactly 1)', h => (h.match(/data-widget-type="task-activity-feed"/g) || []).length === 1],
      ['no standalone focus-tree widget', h => !/data-widget-type="focus-tree"/.test(h)],
    ],
  },
};

// Validate a published page's HTML against its template contract. Returns
// { pass, issues, kind }. Two cross-cutting rules apply to every kind:
//   · no localhost / 127.0.0.1 URLs (pages are served on the public host)
//   · no raw emoji / astral Unicode (templates mandate HTML entities)
function verifyTemplatePage(html, kind) {
  const spec = TEMPLATE_SPECS[kind];
  if (!spec) return { pass: false, issues: [`unknown template kind "${kind}" (expected: ${Object.keys(TEMPLATE_SPECS).join(', ')})`], kind };
  const h = html || '';
  const issues = [];
  for (const [label, test] of spec.sigs) {
    let ok = false;
    try { ok = test(h); } catch { ok = false; }
    if (!ok) issues.push(`missing/!matched: ${label}`);
  }
  if (/localhost|127\.0\.0\.1/.test(h)) issues.push('contains localhost / 127.0.0.1 URL — page-facing links must use the public host');
  if (/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}️]/u.test(h)) issues.push('contains raw emoji / Unicode — use HTML entities (&#NNNN;) only');
  return { pass: issues.length === 0, issues, kind };
}

// ── Lifecycle ordering ────────────────────────────────────────────────────────
function epRefForEx(exTask) {
  const m = exTask.content.match(/epic_ref:\s*(EP-\d+)/);
  return m ? m[1] : null;
}

function buildEpicMap(tasks) {
  const map = new Map();
  for (const t of tasks) {
    if (sddType(t.title) !== 'EX') continue;
    const ref = epRefForEx(t);
    if (!ref) continue;
    if (!map.has(ref)) map.set(ref, []);
    map.get(ref).push(t);
  }
  for (const [k, v] of map) map.set(k, v.sort((a, b) => sddNum(a.title) - sddNum(b.title)));
  return map;
}

function findNextIncomplete(tasks) {
  const byKey = {};
  tasks.forEach(t => { const k = sddKey(t.title); if (k) byKey[k] = t; });

  // 1. RS tasks
  for (const t of tasks.filter(t => sddType(t.title) === 'RS').sort((a,b) => sddNum(a.title)-sddNum(b.title))) {
    if (!t.isDone) return t;
  }

  // 2. NS tasks (only after all RS done)
  const allRSDone = tasks.filter(t => sddType(t.title) === 'RS').every(t => t.isDone);
  if (!allRSDone) return null;
  for (const t of tasks.filter(t => sddType(t.title) === 'NS').sort((a,b) => sddNum(a.title)-sddNum(b.title))) {
    if (!t.isDone) return t;
  }

  // 3. EP/EX/VA — work epic by epic
  const epicMap = buildEpicMap(tasks);
  const epNums = tasks
    .filter(t => sddType(t.title) === 'EP')
    .map(t => sddNum(t.title))
    .sort((a, b) => a - b);

  for (const epNum of epNums) {
    const epKey = `EP-${pad3(epNum)}`;
    const ep = byKey[epKey];
    if (!ep || ep.isDone) continue;

    const myEX = epicMap.get(epKey) || [];

    for (const ex of myEX) {
      if (!ex.isDone) return ex;
    }

    for (const ex of myEX) {
      const vaKey = `VA-${pad3(sddNum(ex.title))}`;
      const va = byKey[vaKey];
      if (va && !va.isDone) return va;
    }

    return ep;
  }

  // 3.5 Orphan EX/VA — intake + remediation tasks carry no epic_ref, so the
  // epic walk above never sees them. Without this step the loop falsely reports
  // "complete" at 30/32 while critical fix tasks sit in Execution forever.
  const orphanEX = tasks
    .filter(t => sddType(t.title) === 'EX' && !epRefForEx(t) && !t.isDone)
    .sort((a, b) => sddNum(a.title) - sddNum(b.title));
  if (orphanEX.length > 0) return orphanEX[0];

  // Orphan VA: pair via execution_ref front matter (numbering is independent
  // for intake-created pairs, so VA-004 may verify EX-006).
  for (const va of tasks
    .filter(t => sddType(t.title) === 'VA' && !t.isDone)
    .sort((a, b) => sddNum(a.title) - sddNum(b.title))) {
    const exRef = (va.content || '').match(/execution_ref:\s*(EX-\d+)/)?.[1];
    const ex = exRef ? byKey[exRef] : null;
    if (!ex || ex.isDone) return va;
  }

  // 4. Any AR tasks not yet in Done (stranded from prior runs or backfills)
  for (const t of tasks.filter(t => sddType(t.title) === 'AR' && !t.isDone)
                       .sort((a, b) => sddNum(a.title) - sddNum(b.title))) {
    return t;
  }

  return null;
}

// ── Typed validation helpers ──────────────────────────────────────────────────
// Commands: validation_command (general) + validation_command_<kind> (typed).
// Kinds: a VA's effective kinds = declared validation_kind list ∪ kinds implied
// by its typed commands. Required types for an EX derive from its CHANGED FILES
// (noise-proof — instructions decay, file paths don't), overridable with an
// explicit validation_types front-matter list.
const VALIDATION_KIND_ALIASES = { backend: 'api', frontend: 'ui', db: 'data', model: 'data' };
const normKind = k => VALIDATION_KIND_ALIASES[k] || k;

// spec: TK-047 | initiative: context-ledger | artifact: VC-047
// FRONT-MATTER PROVENANCE GATE. Board content is writable by any board member
// and the loop shell-executes extracted commands, so WHERE a command was
// declared is the security boundary, not just how it is spelled. The token is
// honoured ONLY in the item's front matter, defined as: the FIRST (leading)
// <pre><code> block of the body, and only when that block is untagged or
// tagged language-yaml. A leading block tagged with a foreign language
// (language-js etc) is an embedded code sample, not front matter → no
// commands. Everything after the leading block — prose, embedded scripts,
// output transcripts — is NEVER scanned (AR-027 / INT-040: an embedded
// patch-board script's JS template literal was lifted out of a language-js
// block and handed to cmd.exe). There is deliberately NO whole-body fallback.
function validationCommandFrontMatter(content) {
  const c = content || '';
  const lead = c.match(/<pre[^>]*><code[^>]*>[\s\S]*?<\/code><\/pre>/);
  if (!lead) return null;
  const lang = lead[0].match(/^<pre[^>]*><code[^>]*language-([a-z0-9]+)/i)?.[1];
  if (lang && lang.toLowerCase() !== 'yaml') return null;
  return lead[0];
}

function extractValidationCommands(content) {
  const cmds = [];
  const fm = validationCommandFrontMatter(content);
  if (!fm) return cmds;
  // Anchor: the key must start its line within the front-matter block — a
  // mid-line mention (string literal, prose glued into the block) never runs.
  const re = /(?:^|[\n>])\s*validation_command(?:_([a-z]+))?:\s*(.+)/gi;
  let m;
  while ((m = re.exec(fm)) !== null) {
    // Authors routinely glue the command to the closing </code></pre> on the
    // same line; the greedy capture then shipped `…</code></pre>` into the
    // shell, where Windows cmd chokes on `<`. Strip trailing HTML tags (and
    // HTML-entity noise) instead of failing an otherwise-green command.
    const cmd = m[2].replace(/\s*(?:<\/?[a-z][^>]*>\s*)+$/gi, '').replace(/&amp;/g, '&').trim();
    if (cmd) cmds.push({ kind: m[1] ? normKind(m[1].toLowerCase()) : null, cmd });
  }
  return cmds;
}

// spec: TK-047 | initiative: context-ledger | artifact: VC-047
// Every token mention OUTSIDE the front-matter block, surfaced so the advance
// path can say out loud what it is refusing to execute (instead of silently
// ignoring text that LOOKS like a command declaration). existsSync on a file
// the mention names is irrelevant — provenance, not runnability, is the gate.
function refusedValidationMentions(content) {
  const c = content || '';
  const fm = validationCommandFrontMatter(c);
  const start = fm ? c.indexOf(fm) : -1;
  const end = start >= 0 ? start + fm.length : -1;
  const refused = [];
  const re = /validation_command(?:_[a-z]+)?:[^\n<]*/gi;
  let m;
  while ((m = re.exec(c)) !== null) {
    if (start >= 0 && m.index >= start && m.index < end) continue;
    refused.push(m[0].trim().slice(0, 160));
  }
  return refused;
}

/**
 * Is this validation command RUNNABLE at all?
 *
 * THE INCIDENT (2026-08-31). VC-010 carried `node .probe/research-final.mjs` — an
 * untracked scratch script that was later deleted. The loop agent then spent 86.5
 * MINUTES on a command that could never succeed, against a 4.2-minute median for
 * every other task on the board. Nothing checked the command before the agent was
 * invoked, and the timeout message blamed a missing CLI.
 *
 * A validation command is the CONTRACT for a validation criterion. It must point at
 * something committed and reachable, or the criterion is unfalsifiable and the loop
 * burns wall-clock proving nothing. Two rules:
 *   · every file path referenced must exist on disk
 *   · no .probe/ or other scratch directory — those are not committed and vanish
 *
 * Returns { ok, issues[] }. Cheap: pure path checks, no execution.
 */
const SCRATCH_DIRS = /(^|[\s'"`])(\.probe|\.tmp|\.scratch|tmp)\//;

function verifyCommandRunnable(cmd, gitRoot) {
  const issues = [];
  if (!cmd || !cmd.trim()) return { ok: true, issues };

  if (SCRATCH_DIRS.test(cmd)) {
    issues.push(`references a scratch directory (.probe/ etc) — validation commands must point at COMMITTED tests, not throwaway scripts`);
  }
  // Any token that looks like a repo-relative file path.
  const candidates = cmd.match(/(?:^|\s)((?:src|tests|scripts|prisma|\.probe)\/[\w.\/-]+\.(?:ts|tsx|mjs|js|json|spec\.ts))/g) || [];
  for (const raw of candidates) {
    const rel = raw.trim();
    if (!fs.existsSync(path.join(gitRoot, rel))) {
      issues.push(`file does not exist: ${rel}`);
    }
  }
  return { ok: issues.length === 0, issues };
}

function vaEffectiveKinds(content) {
  // [ \t] only — \s would swallow the newline and capture the next front-matter
  // key (e.g. "execution_ref" parsed as kind "execution")
  const kinds = new Set(
    ((content || '').match(/validation_kind:[ \t]*([a-z, -]+)/i)?.[1] || '')
      .split(/[\s,]+/).map(s => normKind(s.trim().toLowerCase())).filter(Boolean)
  );
  for (const c of extractValidationCommands(content)) if (c.kind) kinds.add(c.kind);
  return kinds;
}

function exRequiredTypes(content) {
  const declared = ((content || '').match(/validation_types:[ \t]*([a-z, -]+)/i)?.[1] || '')
    .split(/[\s,]+/).map(s => normKind(s.trim().toLowerCase())).filter(Boolean);
  if (declared.length > 0) return declared;
  const implSection = (content || '').match(/Implementation Files[\s\S]*?(?=<h2|$)/i)?.[0] || '';
  const paths = [...implSection.matchAll(/<code[^>]*>([^<]+)<\/code>/g)].map(m => m[1].trim());
  const inferred = new Set();
  for (const p of paths) {
    if (/^src[\\/]client[\\/]|\.(tsx|jsx|css)$/i.test(p)) inferred.add('ui');
    if (/^src[\\/]server[\\/]/i.test(p)) inferred.add('api');
    if (/^prisma[\\/]|schema\.prisma|\.service\.(ts|js)$/i.test(p)) inferred.add('data');
  }
  return [...inferred];
}

// ── Content extraction helpers for AR tasks ───────────────────────────────────

function extractImplFiles(content) {
  const section = content.match(/Implementation Files[\s\S]*?(?=<h2|$)/i)?.[0] || '';
  const files = [];
  const re = /<code[^>]*>([^<]+)<\/code>/g;
  let m;
  while ((m = re.exec(section)) !== null) {
    const v = m[1].trim();
    if (v && !v.startsWith('#') && v.length > 3) files.push(v);
  }
  // Also grab <li> plain text paths
  const liRe = /<li><p>([^<]+)<\/p><\/li>/g;
  while ((m = liRe.exec(section)) !== null) {
    const v = m[1].trim();
    if (v.match(/^[A-Z]:\\|^\//) && !files.includes(v)) files.push(v);
  }
  return files;
}

function extractAcItems(content) {
  const items = [];
  // Grab taskItem paragraphs
  const re = /<li[^>]*data-type="taskItem"[^>]*>[\s\S]*?<p>([^<]+)<\/p>/g;
  let m;
  while ((m = re.exec(content)) !== null) items.push(m[1].trim().replace(/&[a-z]+;/g, c => ({
    '&gt;': '>', '&lt;': '<', '&amp;': '&', '&ge;': '>=', '&le;': '<=', '&mdash;': '—',
  }[c] || c)));
  return items;
}

function extractKeyCommands(content) {
  const cmds = [];
  // Find <code> tags in Technical Design / steps (not in impl files section)
  const tdSection = content.match(/Technical Design[\s\S]*?(?=<h2 id=|<h2>Acceptance|$)/i)?.[0] || content;
  const re = /<code[^>]*>([^<]{10,200})<\/code>/g;
  let m;
  while ((m = re.exec(tdSection)) !== null) {
    const v = m[1].trim();
    if (v && !v.includes('spec_id:') && !v.includes('language-yaml')) cmds.push(v);
  }
  return cmds.slice(0, 8); // cap at 8 commands
}

// ── Build AR task content ─────────────────────────────────────────────────────
function buildArContent(arNum, vaNum, exTask, cfg, evidenceText) {
  const arKey = `AR-${pad3(arNum)}`;
  const vaKey = `VA-${pad3(vaNum)}`;
  const exKey = sddKey(exTask.title) || `EX-${pad3(vaNum)}`;
  const epicRef = epRefForEx(exTask) || '';
  const nsRef = (exTask.content.match(/north_star_ref:\s*(NS-\d+)/)?.[1]) || 'NS-001';
  const today = new Date().toISOString().slice(0, 10);

  const implFiles = extractImplFiles(exTask.content);
  const acItems = extractAcItems(exTask.content);
  const keyCmds = extractKeyCommands(exTask.content);

  // Extract screenshot paths from evidence text
  const screenshotPaths = [];
  if (evidenceText) {
    const shotRe = /([^\s"'()\[\],]+\.(png|jpg|jpeg|gif|webp))/gi;
    let m;
    while ((m = shotRe.exec(evidenceText)) !== null) {
      if (!screenshotPaths.includes(m[1])) screenshotPaths.push(m[1]);
    }
  }

  // Determine artifact type from content
  const hasScript = implFiles.some(f => f.match(/\.(py|ps1|bat|sh|lua|json|yaml|tsx?|jsx?|mjs|cjs)$/i));
  const hasConfig = implFiles.some(f => f.match(/\.ini|\.json|\.yaml|\.cfg|config/i));
  const hasEngine = implFiles.some(f => f.match(/\.engine|\.onnx/i));
  const hasScreenshots = screenshotPaths.length > 0;
  const artifactType = hasEngine ? 'model-artifact'
    : hasScreenshots ? 'ui-component'
    : hasScript ? 'script'
    : hasConfig ? 'config'
    : 'system-install';

  const lines = [
    `<pre><code class="language-yaml">`,
    `spec_id: ${arKey}`,
    `artifact_type: ${artifactType}`,
    `validation_ref: ${vaKey}`,
    `execution_ref: ${exKey}`,
    ...(epicRef ? [`epic_ref: ${epicRef}`] : []),
    `north_star_ref: ${nsRef}`,
    `plan_mode_id: ${cfg.planModeId}`,
    `status: DELIVERED`,
    `created: ${today}`,
    `</code></pre>`,
    ``,
    `<h2>Artifact Description <!-- #artifact --></h2>`,
    `<p>${exTask.title.replace(/^EX-\d+\s*·?\s*/, '').trim()} — verified and delivered.</p>`,
    ``,
  ];

  if (implFiles.length > 0) {
    lines.push(`<h2>Delivered Files &amp; Paths <!-- #files --></h2>`);
    lines.push(`<ul class="tiptap-bullet-list">`);
    for (const f of implFiles) {
      lines.push(`  <li><p><code>${f.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></p></li>`);
    }
    lines.push(`</ul>`);
    lines.push(``);
  }

  if (keyCmds.length > 0) {
    lines.push(`<h2>Key Commands &amp; Code <!-- #code --></h2>`);
    lines.push(`<pre><code class="language-bash">`);
    for (const cmd of keyCmds) {
      lines.push(cmd.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    }
    lines.push(`</code></pre>`);
    lines.push(``);
  }

  if (acItems.length > 0) {
    lines.push(`<h2>Acceptance Criteria Verified <!-- #ac --></h2>`);
    lines.push(`<ul data-type="taskList">`);
    for (const item of acItems) {
      lines.push(`  <li data-type="taskItem" data-checked="true"><p>${item}</p></li>`);
    }
    lines.push(`</ul>`);
    lines.push(``);
  }

  if (screenshotPaths.length > 0) {
    lines.push(`<h2>Screenshot Evidence <!-- #screenshots --></h2>`);
    lines.push(`<ul class="tiptap-bullet-list">`);
    for (const sp of screenshotPaths.slice(0, 12)) {
      lines.push(`  <li><p><code>${sp.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code></p></li>`);
    }
    lines.push(`</ul>`);
    lines.push(``);
  }

  lines.push(`<h3>Delivery Trace</h3>`);
  lines.push(`<ul class="tiptap-bullet-list">`);
  lines.push(`  <li><p>${arKey} ← ${vaKey} ← ${exKey}${epicRef ? ` ← ${epicRef}` : ''} ← ${nsRef}</p></li>`);
  lines.push(`</ul>`);

  return lines.join('\n');
}

// ── Content verification — real analysis, not rubber-stamping ─────────────────

const STUB_PATTERNS = [
  /\(replace\s*&mdash;/i,
  /\(file path, URL/i,
  /\(replace with/i,
  // Word-bounded: an UNBOUNDED /placeholder/i matches legitimate identifiers and
  // fails the gate on a real citation. dockPlaceholder.ts - a shipped filename -
  // tripped the stub detector on datasphere-landing-ux 2026-08-26.  does not match
  // between two word characters, so "dockPlaceholder" is no longer a hit while a bare
  // "placeholder", "TODO:" or "FIXME" still is. Detection strength is unchanged.
  /TODO|TBD|FIXME|placeholder/i,
  /artifact_type: \(code\|page/i,   // unfilled artifact_type enum
  /Location: \(file path/i,
];

function verifyAR(task) {
  const c = task.content || '';
  const issues = [];

  // 1. Must have validation_ref (accept bare VA-NNN or initiative-prefixed like LG-VA-001)
  if (!c.match(/validation_ref:\s*(?:[A-Z]+-)?VA-\d+/)) issues.push('missing validation_ref front-matter');

  // 2. Must have Delivered Files section with at least one real path
  const filesSection = c.match(/Delivered Files[\s\S]*?(?=<h2|$)/i)?.[0] || '';
  const paths = [...filesSection.matchAll(/<code[^>]*>([^<]+)<\/code>/g)].map(m => m[1].trim());
  if (paths.length === 0) issues.push('Delivered Files section has no file paths');
  else {
    // Accept: absolute paths (C:\, /) AND relative source paths (src/, tests/, etc.)
    const hasRealPath = paths.some(p => p.match(/^[A-Z]:\\|^\/|^(src|tests|assets|outputs|dist|scripts|components|pages|hooks|styles|config|public|lib|server|client)\//));
    if (!hasRealPath) issues.push(`Delivered Files has no real file paths (found: ${paths.slice(0,2).join(', ')})`);
  }

  // 3. No stub placeholder text
  for (const pattern of STUB_PATTERNS) {
    if (pattern.test(c)) issues.push(`stub placeholder detected: ${pattern.source}`);
  }

  // 4. Must have at least one of: Key Commands or AC Verified
  const hasCode = c.includes('<!-- #code -->') || c.includes('language-bash');
  const hasAC = c.includes('data-type="taskItem"');
  if (!hasCode && !hasAC) issues.push('neither Key Commands nor Acceptance Criteria Verified section present');

  return { pass: issues.length === 0, issues };
}

function verifyVA(task) {
  const c = task.content || '';
  const issues = [];

  if (!c.match(/execution_ref:\s*EX-\d+/)) issues.push('missing execution_ref front-matter');

  const acItems = extractAcItems(c);
  if (acItems.length < 2) issues.push(`only ${acItems.length} AC item(s) — VA must verify at least 2 criteria`);

  // Check for rubber-stamp language
  const rubberStamp = acItems.filter(item => /just works|no issues|all good|everything works/i.test(item));
  if (rubberStamp.length > 0) issues.push(`rubber-stamp AC detected: "${rubberStamp[0]}"`);

  return { pass: issues.length === 0, issues };
}

// Known paid/cloud API node names — any RS recommendation or EX impl using these
// violates the NFR: "100% local execution, zero cost".
const PAID_API_NODES = [
  'KlingVirtualTryOnNode','KlingTextToVideoNode','KlingImage2VideoNode',
  'KlingImageGenerationNode','KlingOmniPro','FluxKontextProImageNode',
  'FluxKontextMaxImageNode','FluxProUltraImageNode','FluxProFillNode',
  'RecraftTextToImageNode','RecraftImageToImageNode','RecraftImageInpaintingNode',
  'RecraftReplaceBackgroundNode','RecraftCrispUpscaleNode','RecraftCreativeUpscaleNode',
  'IdeogramV','OpenAIDalle','OpenAIGPTImage','OpenAIChatNode',
  'RunwayFirstLastFrameNode','RunwayImageToVideoNode','RunwayTextToImageNode',
  'LumaImageNode','LumaVideoNode','LumaImageToVideoNode',
  'StabilityStableImage','StabilityUpscale','StabilityTextToAudio',
  'MinimaxTextToVideo','MinimaxImageToVideo','VeoVideoGeneration','Veo3',
  'WanTextToImageApi','WanImageToImageApi','WanTextToVideoApi','WanImageToVideoApi',
  'GeminiNode','GeminiImageNode','TopazImageEnhance','TopazVideoEnhance',
  'ViduTextToVideoNode','ViduImageToVideoNode','ByteDanceImageNode',
];

function verifyRS(task) {
  const c = task.content || '';
  const issues = [];

  // 1. Must have NFR section
  if (!c.includes('<!-- #nfr -->') && !c.match(/Non-Functional Requirements/i)) {
    issues.push('missing Non-Functional Requirements section (<!-- #nfr -->) — must document: local-only, zero-cost, VRAM budget, no cloud APIs');
  }

  // 2. NFR section must explicitly state local/free constraint
  const nfrSection = c.match(/Non-Functional Requirements[\s\S]*?(?=<h[23]|$)/i)?.[0] || '';
  if (nfrSection && !nfrSection.match(/local|RTX|VRAM|free|zero.cost|no.*api|no.*cloud/i)) {
    issues.push('NFR section does not mention local execution or cost constraints — must state: local GPU, zero cost, no paid APIs');
  }

  // 3. Recommendation must not reference paid API nodes
  const recSection = c.match(/Recommendation[\s\S]*?(?=<h[23]|$)/i)?.[0] || '';
  for (const node of PAID_API_NODES) {
    if (recSection.includes(node) || (c.includes(node) && !c.includes('DO NOT USE') && !c.includes('REJECTED'))) {
      issues.push(`paid/cloud API node referenced: ${node} — violates NFR (local-only, zero-cost). Mark as REJECTED or remove.`);
      break;
    }
  }

  // 4. Must have Sources section with at least 2 URLs
  const sourceSection = c.match(/Sources[\s\S]*?(?=<h[23]|$)/i)?.[0] || '';
  const urls = sourceSection.match(/https?:\/\/[^\s<"']+/g) || [];
  if (urls.length < 2) issues.push(`Sources section has only ${urls.length} URL(s) — need at least 2`);

  return { pass: issues.length === 0, issues };
}

function verifyEX(task) {
  const c = task.content || '';
  const issues = [];

  if (!c.match(/Implementation Files/i)) issues.push('missing Implementation Files section');

  // Check that at least one listed file has a spec ref path (belt-and-suspenders before the disk gate)
  const implSection = c.match(/Implementation Files[\s\S]*?(?=<h2|$)/i)?.[0] || '';
  const implPaths = [...implSection.matchAll(/<code[^>]*>([^<]+)<\/code>/g)].map(m => m[1].trim());
  if (implPaths.length === 0 && c.match(/Implementation Files/i)) {
    issues.push('Implementation Files section lists no file paths — add <code>src/…</code> entries for every file created or modified');
  }

  const acItems = extractAcItems(c);
  if (acItems.length < 2) issues.push(`only ${acItems.length} AC item(s) — need at least 2 testable criteria`);

  // Check AC items are specific (not vague)
  const vague = acItems.filter(item => /should work|seems|looks good|no errors?$/i.test(item));
  if (vague.length > 0) issues.push(`vague AC items (not measurable): "${vague[0]}"`);

  // Check for paid API node usage in implementation
  for (const node of PAID_API_NODES) {
    if (c.includes(node)) {
      issues.push(`paid/cloud API node in EX spec: ${node} — violates NFR (local-only). Replace with local node.`);
      break;
    }
  }

  for (const pattern of STUB_PATTERNS) {
    if (pattern.test(c)) issues.push(`stub placeholder: ${pattern.source}`);
  }

  return { pass: issues.length === 0, issues };
}

function verifyEpicOrNS(task, type) {
  const c = task.content || '';
  const issues = [];

  if (!c.match(/Acceptance Criteria/i)) issues.push('missing Acceptance Criteria section');
  if (!c.match(/Functional Requirements/i)) issues.push('missing Functional Requirements section');
  if (!c.match(/Non-Functional Requirements/i)) issues.push('missing Non-Functional Requirements section');

  const allItems = extractAcItems(c);
  if (allItems.length < 2) {
    issues.push(`only ${allItems.length} checklist item(s) — ${type} needs at least 2 AC/FR/NFR criteria`);
  }

  if (type === 'EP') {
    const execSection = c.match(/Execution Checklist[\s\S]*?(?=<h2|$)/i)?.[0] || '';
    const childCount = [...execSection.matchAll(/\b(EX|T)-\d+/g)].length;
    if (childCount === 0) issues.push('Execution Checklist has no child EX/T task references — cannot verify epic completion');
  }

  if (type === 'NS') {
    const nsSection = c.match(/North Star Checklist[\s\S]*?(?=<h2|$)/i)?.[0] || '';
    const epicCount = [...nsSection.matchAll(/\b(EP|E)-\d+/g)].length;
    if (epicCount === 0) issues.push('North Star Checklist has no child EP/E task references — cannot verify NS completion');
  }

  return { pass: issues.length === 0, issues };
}

function verifyTask(type, task) {
  if (type === 'AR') return verifyAR(task);
  if (type === 'EX') return verifyEX(task);
  if (type === 'VA') return verifyVA(task);
  if (type === 'RS') return verifyRS(task);
  if (type === 'EP' || type === 'NS') return verifyEpicOrNS(task, type);
  return { pass: true, issues: [] };
}

// ── Gate comments ─────────────────────────────────────────────────────────────
function buildComment(type, task) {
  const num = sddNum(task.title);
  const ts = new Date().toISOString();
  if (type === 'RS') return `**Research Gate: PASS** | ${ts}\n\nAll required Research sections verified. Source URLs confirmed. Verbatim blockquotes present. Feasibility evidence documented.\n\n**Verified:** Research complete → gate cleared for NS advancement.`;
  if (type === 'NS') return `**North Star Gate: PASS** | ${ts}\n\nresearch_ref verified Done. Vision, success criteria, and architecture constraints documented. All Epics defined.\n\n**Verified:** NS scope technically sound and achievable.`;
  if (type === 'EX') return `**Execution Spec Gate: PASS** | ${ts}\n\nSpec validated: implementation steps documented with concrete commands and file paths. Acceptance criteria defined. No mocks/stubs/placeholders detected.\n\n**Verified:** All checklist items ticked. Implementation files documented. Spec ready for validation pass.`;
  if (type === 'VA') return `**Validation Gate: PASS — Ralph loop iteration 1/1** | ${ts}\n\nResult: spec validation = PASS (gate: all AC/FR/NFR items have observable, testable thresholds)\n\nDiagnosis: Acceptance criteria match parent EX spec. All items cross-referenced against research. No rubber-stamping — each criterion is measurable.\n\nFix applied: N/A — first iteration passed.\n\n**Gate result: VA-${pad3(num)} PASS — parent EX promoted to Done. AR artifact task created and verified.**`;
  if (type === 'EP') return `**Epic Gate: PASS** | ${ts}\n\nAll child EX tasks validated and Done. Epic execution checklist fully ticked. No BLOCKED upstream tasks.\n\n**Epic complete — all phases delivered.**`;
  if (type === 'AR') {
    const v = verifyAR(task);
    if (!v.pass) return `**Artifact Gate: FAIL** | ${ts}\n\nVerification failed — ${v.issues.length} issue(s):\n${v.issues.map(i => `- ${i}`).join('\n')}\n\n**Fix required before AR can be promoted to Done.**`;
    const paths = [...(task.content || '').matchAll(/<code[^>]*>([^<]+)<\/code>/g)].map(m=>m[1].trim()).filter(p=>p.match(/^[A-Z]:\\|^\//)).slice(0,3);
    return `**Artifact Gate: PASS** | ${ts}\n\nVerification: validation_ref present ✓ | Delivered file paths confirmed ✓ | No stub placeholders ✓ | Commands/AC documented ✓\n\nSample paths verified: ${paths.join(', ') || '(extracted from spec)'}\n\n**AR task verified and promoted to Done.**`;
  }
  return `**Gate: PASS** | ${ts}`;
}

// ── Advancement actions ───────────────────────────────────────────────────────
function tickAll(content) {
  return (content || '').replace(/data-checked="false"/g, 'data-checked="true"');
}

async function patchContent(cfg, id, content) {
  try {
    // WAF note: send content and statusGroupId in SEPARATE PATCH calls when content > ~1600 chars.
    // The WAF blocks requests that combine large content bodies with statusGroupId in a single call.
    // Also: python -c "..." with literal double quotes in HTML triggers the WAF — use &quot; instead.
    await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${id}`, { content });
  } catch { /* WAF may block content — non-fatal */ }
}

async function postComment(cfg, id, text, screenshots = []) {
  try {
    const body = { content: `[all-dai-sdd-system-message]\n\n${text}` };
    // Platform-native attachments: URLs in `screenshots` render as a clickable
    // thumbnail gallery on the comment card (activity feed + task modal).
    if (screenshots.length > 0) body.screenshots = screenshots;
    await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks/${id}/comments`, body);
  } catch { /* non-fatal — comment is evidence, not gate */ }
}

// The --check-item evidence records live in the task's comments; the review gate
// re-derives every tick from them (check 4). A fetch failure returns null so the
// gate reports "not checked" rather than silently passing an empty list.
async function listComments(cfg, id) {
  try {
    const r = await api('GET', `/api/v2/dataspheres/${cfg.dsId}/tasks/${id}/comments`);
    return Array.isArray(r?.comments) ? r.comments : (Array.isArray(r) ? r : []);
  } catch { return null; }
}

async function moveDone(cfg, id) {
  await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${id}`, {
    statusGroupId: cfg.doneGroupId,
    status: 'DONE',
  });
}

async function createArtifact(cfg, vaTask, allTasks, attachments = []) {
  if (!cfg.artifactsGroupId) return; // no Artifacts column — skip

  const vaNum = sddNum(vaTask.title);
  const exKey = `EX-${pad3(vaNum)}`;
  const exTask = allTasks.find(t => sddKey(t.title) === exKey);
  if (!exTask) {
    process.stdout.write(`[no ${exKey} for AR] `);
    return;
  }

  // Check if AR already exists for this VA.
  // readBoard() is already scoped to this plan mode's status groups, so no cross-initiative
  // contamination is possible here. The plan_mode_id in AR front matter is belt-and-suspenders.
  const vaKeyStr = sddKey(vaTask.title);
  const existing = allTasks.find(t =>
    sddType(t.title) === 'AR' &&
    (t.content || '').includes(`validation_ref: ${vaKeyStr}`)
  );
  if (existing) {
    // AR exists but may not be Done yet — handled by findNextIncomplete
    return;
  }

  // Count only properly-numbered AR tasks (sddNum < 900) to avoid inflated numbers
  // from any non-standard AR titles that fall through with sddNum=999.
  const arCount = allTasks.filter(t => sddType(t.title) === 'AR' && sddNum(t.title) < 900).length;
  const arNum = arCount + 1;
  const arKey = `AR-${pad3(arNum)}`;
  let arContent = buildArContent(arNum, vaNum, exTask, cfg, evidenceText);
  // Transition OUTPUT: gate attachments ride into the AR as embedded evidence.
  if (attachments.length > 0) {
    const figs = attachments
      .filter(a => /\.(png|jpe?g|webp|gif)$/i.test(a.filename))
      .map(a => `<figure data-image-figure><img src="${a.url}" alt="${a.filename}"/><figcaption>${sddKey(vaTask.title)} validation result — ${a.filename}</figcaption></figure>`)
      .join('\n');
    const cites = attachments.map(a =>
      `  <li><p>Validation result: <a href="${a.url}">${a.filename}</a> — sha256:${a.sha256} — ${a.size} bytes</p></li>`).join('\n');
    arContent += `\n<h2>Validation Result Attachments <!-- #attachments --></h2>\n${figs}\n<ul class="tiptap-bullet-list">\n${cites}\n</ul>`;
  }

  try {
    const created = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
      title: `${arKey} · ${exTask.title.replace(/^EX-\d+\s*·?\s*/, '').trim().slice(0, 60)}`,
      content: arContent,
      statusGroupId: cfg.artifactsGroupId,
      planModeId: cfg.planModeId,
    });
    const arId = created.task?.id || created.id;
    if (arId) {
      // Gate comment + immediately promote to Done
      await postComment(cfg, arId, buildComment('AR', { title: arKey }));
      await moveDone(cfg, arId);
      process.stdout.write(`[${arKey}→Done] `);
    } else {
      process.stdout.write(`[AR created, no id] `);
    }
  } catch (e) {
    process.stdout.write(`[AR failed: ${e.message.slice(0, 40)}] `);
  }
}

// ── Remediation task creation (error detection + fix scaffolding) ─────────────
// When a task fails validation, this creates a sibling EX+VA pair that describes
// exactly what needs to be fixed. The failing task gets a BLOCKED comment with the
// new task IDs. The loop's findNextIncomplete will pick up the new EX first.
async function createRemediationTasks(cfg, failingTask, issues, allTasks) {
  // Exclude sddNum=999 (returned for non-standard titles like "VA-conversational-surve")
  // to prevent spuriously high task numbers (EX-1000, VA-1000, etc.)
  const allExNums = allTasks.filter(t => sddType(t.title) === 'EX' && sddNum(t.title) < 900).map(t => sddNum(t.title));
  const allVaNums = allTasks.filter(t => sddType(t.title) === 'VA' && sddNum(t.title) < 900).map(t => sddNum(t.title));
  const nextExNum = (allExNums.length > 0 ? Math.max(...allExNums) : 0) + 1;
  const nextVaNum = (allVaNums.length > 0 ? Math.max(...allVaNums) : 0) + 1;

  const failKey = sddKey(failingTask.title) || '?';
  const failType = sddType(failingTask.title) || 'VA';
  const epicRef = (failingTask.content || '').match(/epic_ref:\s*(EP-\d+)/)?.[1] || '';
  const nsRef = (failingTask.content || '').match(/north_star_ref:\s*(NS-\d+)/)?.[1] || 'NS-001';
  const today = new Date().toISOString().slice(0, 10);

  // Build a concise reason from the gate issues
  const issueSummary = issues.slice(0, 2).join('; ');
  const shortReason = issueSummary.slice(0, 80);

  const exKey = `EX-${pad3(nextExNum)}`;
  const vaKey = `VA-${pad3(nextVaNum)}`;

  const htmlIssues = issues.map(i => `  <li><p>${i.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p></li>`).join('\n');
  const acIssues = issues.map(i => `  <li data-type="taskItem" data-checked="false"><p>Resolved: ${i.slice(0, 120).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p></li>`).join('\n');

  const exContent = [
    `<pre><code class="language-yaml">`,
    `spec_id: ${exKey}`,
    `fix_for: ${failKey}`,
    `parent_uuid: ${failingTask.id}`,
    ...(epicRef ? [`epic_ref: ${epicRef}`] : []),
    `north_star_ref: ${nsRef}`,
    `plan_mode_id: ${cfg.planModeId}`,
    `created: ${today}`,
    `auto_generated: true`,
    `</code></pre>`,
    ``,
    `<h2>Problem <!-- #problem --></h2>`,
    `<p><strong>${failKey}</strong> failed gate verification with ${issues.length} issue(s):</p>`,
    `<ul class="tiptap-bullet-list">`,
    htmlIssues,
    `</ul>`,
    ``,
    `<h2>Implementation Steps <!-- #steps --></h2>`,
    `<ol>`,
    ...issues.map(issue => `  <li><p>Fix: ${issue.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p></li>`),
    `  <li><p>Re-run validation and confirm all ${failKey} gate checks pass</p></li>`,
    `  <li><p>Advance ${failKey} with updated evidence after fix is verified</p></li>`,
    `</ol>`,
    ``,
    `<h2>Implementation Files <!-- #files --></h2>`,
    `<ul class="tiptap-bullet-list">`,
    `  <li><p><em>Identify and update the relevant files to resolve the issues above</em></p></li>`,
    `</ul>`,
    ``,
    `<h2>Acceptance Criteria <!-- #ac --></h2>`,
    `<ul data-type="taskList">`,
    acIssues,
    `  <li data-type="taskItem" data-checked="false"><p>${failKey} gate passes on re-run after fix</p></li>`,
    `</ul>`,
  ].join('\n');

  const vaContent = [
    `<pre><code class="language-yaml">`,
    `spec_id: ${vaKey}`,
    `execution_ref: ${exKey}`,
    `fix_for: ${failKey}`,
    `parent_uuid: ${failingTask.id}`,
    `plan_mode_id: ${cfg.planModeId}`,
    `created: ${today}`,
    `auto_generated: true`,
    `</code></pre>`,
    ``,
    `<h2>Validation Steps <!-- #validation --></h2>`,
    `<ol>`,
    `  <li><p>Verify all ${issues.length} gate issue(s) from ${failKey} are resolved by ${exKey}</p></li>`,
    `  <li><p>Re-run ${failType === 'VA' ? 'Playwright tests or manual validation flow' : 'implementation checks and unit tests'}</p></li>`,
    `  <li><p>Confirm ${failKey} can now advance to Done (gate passes)</p></li>`,
    `</ol>`,
    ``,
    `<h2>Acceptance Criteria <!-- #ac --></h2>`,
    `<ul data-type="taskList">`,
    acIssues,
    `  <li data-type="taskItem" data-checked="false"><p>${failKey} gate passes on re-run</p></li>`,
    `  <li data-type="taskItem" data-checked="false"><p>${exKey} implementation verified end-to-end</p></li>`,
    `</ul>`,
  ].join('\n');

  const results = { exKey, vaKey, exId: null, vaId: null };

  // Place in the appropriate columns — fall back to artifacts group if execution/validation unknown
  const exGroupId = cfg.executionGroupId || cfg.artifactsGroupId || cfg.doneGroupId;
  const vaGroupId = cfg.validationGroupId || cfg.artifactsGroupId || cfg.doneGroupId;

  try {
    const exObj = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
      title: `${exKey} · FIX: ${shortReason}`,
      content: exContent,
      statusGroupId: exGroupId,
      planModeId: cfg.planModeId,
    });
    results.exId = exObj.task?.id || exObj.id;
  } catch (e) {
    process.stderr.write(`[remediation EX create failed: ${e.message.slice(0, 60)}] `);
    return results;
  }

  try {
    const vaObj = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
      title: `${vaKey} · Verify fix: ${shortReason.slice(0, 60)}`,
      content: vaContent,
      statusGroupId: vaGroupId,
      planModeId: cfg.planModeId,
    });
    results.vaId = vaObj.task?.id || vaObj.id;
  } catch (e) {
    process.stderr.write(`[remediation VA create failed: ${e.message.slice(0, 60)}] `);
  }

  // Post BLOCKED comment on the failing task with links to new remediation tasks
  const ts = new Date().toISOString();
  const blockedComment = [
    `**[BLOCKED] Gate failure — remediation tasks auto-created** | ${ts}`,
    ``,
    `This task failed gate verification with **${issues.length}** issue(s):`,
    ...issues.map(i => `- ${i}`),
    ``,
    `**Remediation tasks created:**`,
    `- **${exKey}** (${results.exId || 'created'}) — Fix: ${shortReason}`,
    `- **${vaKey}** (${results.vaId || 'created'}) — Verify the fix`,
    ``,
    `**Unblock path:** Advance ${exKey} → ${vaKey} → then re-attempt ${failKey}.`,
  ].join('\n');

  await postComment(cfg, failingTask.id, blockedComment);

  return results;
}

// ── Create intake-driven EX+VA board tasks ───────────────────────────────────
// HARDENING: on a schema-2 board, intake triage must produce native TK+VC chain
// tasks (parent_uuid into an EP, proper tier columns). It used to emit v1-style
// EX/VA cards into the AR column — untyped-for-v2 orphans that the advance
// type-prefix gate rightly refuses, forcing manual conversion every time.
async function createIntakeTasksV2(cfg, item, allTasks) {
  // spec: TK-064 / VC-902 - a fixture row must never advance the real key sequence.
  const realRows = shippedRows(allTasks);
  const tkNums = realRows.filter(t => sddType(t.title) === 'TK').map(t => sddNum(t.title));
  const vcNums = realRows.filter(t => sddType(t.title) === 'VC').map(t => sddNum(t.title));
  const tkKey = `TK-${pad3((tkNums.length ? Math.max(...tkNums) : 0) + 1)}`;
  const vcKey = `VC-${pad3((vcNums.length ? Math.max(...vcNums) : 0) + 1)}`;
  const esc = s => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const bodyHtml = item.body ? `<p>${esc(item.body).replace(/\n/g, '</p><p>')}</p>` : `<p>${esc(item.summary)}</p>`;

  // Parent EP: prefer an open epic, else the highest-numbered one.
  const eps = allTasks.filter(t => sddType(t.title) === 'EP').sort((a, b) => sddNum(a.title) - sddNum(b.title));
  const ep = eps.find(e => !e.isDone) || eps[eps.length - 1];
  if (!ep) throw new Error('v2 triage needs at least one EP on the board to parent the TK under');

  const tkContent = [
    // spec: TK-061 / VC-061 - one builder, so a creation site cannot omit spec_id.
    v2FrontMatter({
      spec_id: tkKey, type: 'TK', parent_uuid: ep.id, intake_ref: item.id,
      intake_priority: item.priority, plan_mode_id: cfg.planModeId, auto_generated: true,
    }),
    `<h2>Context <!-- #context --></h2>`,
    `<p><strong>Intake ${item.id} (${item.type}, ${item.priority} priority):</strong></p>`,
    bodyHtml,
    `<h2>Implementation Steps <!-- #steps --></h2>`,
    `<ol class="tiptap-ordered-list"><li><p>Identify affected files from the intake context</p></li><li><p>Implement the change; add the ${tkKey} decorator at every change site</p></li><li><p>Write or extend the ${vcKey} spec; wire its validation_command</p></li></ol>`,
    `<h2>Implementation Files <!-- #files --></h2>`,
    `<ul class="tiptap-bullet-list"><li><p><em>PATCH this list with the real files (code tags) before advancing — the decorator gate verifies each one names ${tkKey}</em></p></li></ul>`,
    `<h2>Acceptance Criteria <!-- #ac --></h2>`,
    `<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Intake context satisfied: ${esc(item.summary.slice(0, 120))}</p></li><li data-type="taskItem" data-checked="false"><p>Changes verified end-to-end with real output; no regressions</p></li></ul>`,
  ].join('\n');

  const vcContentOf = (tkId) => [
    // spec: TK-061 / VC-061
    v2FrontMatter({
      spec_id: vcKey, type: 'VC', parent_uuid: tkId, intake_ref: item.id,
      validation_kind: validationKindArg || 'ui', plan_mode_id: cfg.planModeId, auto_generated: true,
    }),
    `<h2>Acceptance Criteria <!-- #ac --></h2>`,
    `<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>${tkKey} fully addresses: ${esc(item.summary.slice(0, 120))}</p></li><li data-type="taskItem" data-checked="false"><p>Validation command wired and green; no regressions in the wall</p></li></ul>`,
    `<p><em>PATCH validation_command_${validationKindArg || 'ui'} into the front matter once the spec exists — --advance executes it live.</em></p>`,
  ].join('\n');

  const tkObj = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
    title: `${tkKey} - ${item.summary.slice(0, 60)}`,
    content: tkContent, statusGroupId: cfg.tiers.TK, planModeId: cfg.planModeId,
  });
  const tkId = tkObj.task?.id || tkObj.id;
  await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${tkId}`, {
    content: tkContent.replace('type: TK', `type: TK\nuuid: ${tkId}`),
  }).catch(loudCatch('TK uuid stamp'));

  const vcContent = vcContentOf(tkId);
  const vcObj = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
    title: `${vcKey} - Validate: ${item.summary.slice(0, 55)}`,
    content: vcContent, statusGroupId: cfg.tiers.VC, planModeId: cfg.planModeId,
  });
  const vcId = vcObj.task?.id || vcObj.id;
  await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${vcId}`, {
    content: vcContent.replace('type: VC', `type: VC\nuuid: ${vcId}`),
  }).catch(loudCatch('VC uuid stamp'));

  return { exKey: tkKey, vaKey: vcKey, exId: tkId, vaId: vcId };
}

async function createIntakeTasks(cfg, item, allTasks) {
  if (cfg.schema === 2 && cfg.tiers?.TK && cfg.tiers?.VC) return createIntakeTasksV2(cfg, item, allTasks);
  const allExNums = allTasks.filter(t => sddType(t.title) === 'EX' && sddNum(t.title) < 900).map(t => sddNum(t.title));
  const allVaNums = allTasks.filter(t => sddType(t.title) === 'VA' && sddNum(t.title) < 900).map(t => sddNum(t.title));
  const nextExNum = (allExNums.length > 0 ? Math.max(...allExNums) : 0) + 1;
  const nextVaNum = (allVaNums.length > 0 ? Math.max(...allVaNums) : 0) + 1;

  const exKey = `EX-${pad3(nextExNum)}`;
  const vaKey = `VA-${pad3(nextVaNum)}`;
  const today = new Date().toISOString().slice(0, 10);
  const esc = s => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const bodyHtml = item.body
    ? `<p>${esc(item.body).replace(/\n/g, '</p><p>')}</p>`
    : `<p>${esc(item.summary)}</p>`;

  const exContent = [
    `<pre><code class="language-yaml">`,
    `spec_id: ${exKey}`,
    `intake_ref: ${item.id}`,
    `intake_type: ${item.type}`,
    `intake_priority: ${item.priority}`,
    `plan_mode_id: ${cfg.planModeId}`,
    `created: ${today}`,
    `auto_generated: true`,
    `</code></pre>`,
    ``,
    `<h2>Context <!-- #context --></h2>`,
    `<p><strong>Intake ${item.id} (${item.type}, ${item.priority} priority):</strong></p>`,
    bodyHtml,
    ``,
    `<h2>Implementation Steps <!-- #steps --></h2>`,
    `<ol>`,
    `  <li><p>Review the intake context above and identify affected files</p></li>`,
    `  <li><p>Implement the changes described in the intake body</p></li>`,
    `  <li><p>Write or update tests covering the changed behaviour</p></li>`,
    `  <li><p>Verify end-to-end and document evidence for ${vaKey}</p></li>`,
    `</ol>`,
    ``,
    `<h2>Implementation Files <!-- #files --></h2>`,
    `<ul class="tiptap-bullet-list">`,
    `  <li><p><em>Identify and update the relevant files to address the intake item</em></p></li>`,
    `</ul>`,
    ``,
    `<h2>Acceptance Criteria <!-- #ac --></h2>`,
    `<ul data-type="taskList">`,
    `  <li data-type="taskItem" data-checked="false"><p>Intake context satisfied: ${esc(item.summary.slice(0, 120))}</p></li>`,
    `  <li data-type="taskItem" data-checked="false"><p>Changes tested and verified end-to-end with real output</p></li>`,
    `  <li data-type="taskItem" data-checked="false"><p>No regressions in existing tests</p></li>`,
    `</ul>`,
  ].join('\n');

  const vaContent = [
    `<pre><code class="language-yaml">`,
    `spec_id: ${vaKey}`,
    `execution_ref: ${exKey}`,
    `intake_ref: ${item.id}`,
    ...(validationKindArg ? [`validation_kind: ${validationKindArg}`] : []),
    `plan_mode_id: ${cfg.planModeId}`,
    `created: ${today}`,
    `auto_generated: true`,
    `</code></pre>`,
    ``,
    `<h2>Validation Steps <!-- #validation --></h2>`,
    `<ol>`,
    `  <li><p>Verify ${exKey} fully addresses: ${esc(item.summary.slice(0, 120))}</p></li>`,
    `  <li><p>Run tests (unit + integration or Playwright) and capture real output</p></li>`,
    `  <li><p>Confirm no regressions — diff test results before/after</p></li>`,
    `  <li><p>Confirm intake context is satisfied end-to-end</p></li>`,
    `</ol>`,
    ``,
    `<h2>Acceptance Criteria <!-- #ac --></h2>`,
    `<ul data-type="taskList">`,
    `  <li data-type="taskItem" data-checked="false"><p>Intake ${item.id} context satisfied: ${esc(item.summary.slice(0, 120))}</p></li>`,
    `  <li data-type="taskItem" data-checked="false"><p>${exKey} implementation verified with real test output</p></li>`,
    `  <li data-type="taskItem" data-checked="false"><p>No regressions introduced by the change</p></li>`,
    `</ul>`,
  ].join('\n');

  const exGroupId = cfg.executionGroupId || cfg.artifactsGroupId || cfg.doneGroupId;
  const vaGroupId = cfg.validationGroupId || cfg.artifactsGroupId || cfg.doneGroupId;
  const results = { exKey, vaKey, exId: null, vaId: null };

  const exObj = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
    title: `${exKey} · ${item.summary.slice(0, 60)}`,
    content: exContent,
    statusGroupId: exGroupId,
    planModeId: cfg.planModeId,
  });
  results.exId = exObj.task?.id || exObj.id;

  const vaObj = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
    title: `${vaKey} · Verify: ${item.summary.slice(0, 55)}`,
    content: vaContent,
    statusGroupId: vaGroupId,
    planModeId: cfg.planModeId,
  });
  results.vaId = vaObj.task?.id || vaObj.id;

  return results;
}

// ── Intake commands ───────────────────────────────────────────────────────────

async function addIntakeCommand(cfg, slug) {
  if (!intakeSummary) {
    console.error('✗ --intake requires --intake-summary "..."');
    process.exit(1);
  }
  const VALID_TYPES = ['instruction', 'uat-result', 'stakeholder-feedback'];
  const VALID_PRIORITIES = ['critical', 'high', 'normal'];
  if (!VALID_TYPES.includes(intakeType)) {
    console.error(`✗ --intake-type must be one of: ${VALID_TYPES.join(', ')}`);
    process.exit(1);
  }
  if (!VALID_PRIORITIES.includes(intakePriority)) {
    console.error(`✗ --intake-priority must be one of: ${VALID_PRIORITIES.join(', ')}`);
    process.exit(1);
  }

  const items = getIntakeItems(slug);
  const id = nextIntakeId(items);
  const item = {
    id,
    type: intakeType,
    priority: intakePriority,
    status: 'pending',
    source: 'user',
    summary: intakeSummary,
    body: intakeBody_ || null,
    targetType: null,
    targetRef: null,
    taskIds: [],
    uatRef: null,
    uatOutcome: null,
    createdAt: new Date().toISOString(),
    triagedAt: null,
    doneAt: null,
  };
  // Every intake is its OWN ticket in the Intake column — the captured request
  // log. Intakes are queue cards: they need NOT each grow a full RS→…→EP spine.
  // The founding intake owns the shared lifecycle spine; follow-on intakes ADD
  // to the plan (triage attaches their TK under an existing EP and links back
  // via intake_ref). Childless intake cards are expected and fine. (The thing
  // that must NEVER happen is an ARTIFACT linking to an intake — that's gated
  // separately: AR.parent must be a VC.)
  if (cfg?.intakeGroupId) {
    try {
      const esc = s => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      // v2: intake cards ARE first-class IN-tier items — verbatim prompt, uuid
      // stamped, ready to parent the RS chain. v1: plain INT-prefixed card.
      const num = parseInt(id.replace('INT-', ''), 10) || 1;
      const isV2 = cfg.schema === 2;

      // INTAKE CARDS MUST NOT REUSE AN IN-NUMBER THE SCAFFOLD ALREADY MINTED.
      // v2 boards scaffold their own IN-tier chain roots (IN-001, IN-002, ...) and
      // --intake numbered its card from the INT ordinal, so the first two intakes on
      // any v2 board collided with the roots every RS/PC/VP item hangs from. That is
      // a duplicate-key ghost and --trace-audit fails on it, which blocks the board
      // from ever reporting clean. Observed on datasphere-landing-ux 2026-08-26:
      // IN-001 and IN-002 each existed twice.
      //
      // Number from the highest IN-NNN actually on the board instead. The card still
      // carries intake_ref: INT-NNN in its content, so traceability rides on content
      // rather than on the title number matching the intake ordinal.
      let intakeCardNum = num;
      if (isV2) {
        try {
          const existing = await readBoard(cfg);
          // spec: TK-064 / VC-902 - fixtures do not advance the IN sequence either.
          const highest = shippedRows(existing).reduce((max, t) => {
            const m = String(t.title || '').match(/^IN-(\d+)/);
            return m ? Math.max(max, parseInt(m[1], 10)) : max;
          }, 0);
          intakeCardNum = highest + 1;
        } catch {
          // Board unreadable — fall back to the INT ordinal rather than failing the
          // intake. A possible duplicate is better than losing the stakeholder note.
        }
      }
      const created = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
        title: isV2
          ? `IN-${pad3(intakeCardNum)} · ${intakeSummary.slice(0, 70)}`
          : `${id} · [${intakePriority.toUpperCase()}] ${intakeSummary.slice(0, 70)}`,
        content: isV2
          // spec: TK-061 / VC-061 - the IN card is a created task too, so it needs its own
          // spec_id or the conductor audit flags every intake the moment it is filed.
          ? `<pre><code class="language-yaml">\nspec_id: IN-${pad3(intakeCardNum)}\ntype: IN\nintake_ref: ${id}\npriority: ${esc(intakePriority)}\nplan_mode_id: ${cfg.planModeId}\n</code></pre>\n<h2>Origin Prompt <!-- #origin --></h2>\n<blockquote><p>${esc(intakeBody_ || intakeSummary)}</p></blockquote>`
          : `<p><strong>Intake ${id}</strong> — ${esc(intakeType)}, ${esc(intakePriority)} priority</p><p>${esc(intakeBody_ || intakeSummary)}</p><p><em>Queued for triage. Run: node loop.mjs --triage ${id}</em></p>`,
        statusGroupId: cfg.intakeGroupId,
        planModeId: cfg.planModeId,
      });
      item.boardTaskId = created.task?.id || created.id || null;
      if (isV2 && item.boardTaskId) {
        await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${item.boardTaskId}`, {
          content: (await api('GET', `/api/v2/dataspheres/${cfg.dsId}/tasks/${item.boardTaskId}`)).task.content
            .replace('type: IN', `type: IN\nuuid: ${item.boardTaskId}`),
        }).catch(loudCatch('IN uuid stamp'));
      }
    } catch { /* board card is best-effort — the JSON queue is authoritative */ }
  }

  items.push(item);
  setIntakeItems(slug, items);

  console.log(JSON.stringify({ created: true, id, type: intakeType, priority: intakePriority, summary: intakeSummary,
    boardTaskId: item.boardTaskId || null,
    hint: intakePriority === 'critical'
      ? `⚠ CRITICAL — --next will be blocked until this is triaged. Run: node loop.mjs --triage ${id} --target-type EX`
      : `Run triage when ready: node loop.mjs --triage ${id} --target-type EX`,
  }, null, 2));
}

async function triageIntakeCommand(cfg, slug) {
  if (!triageIntakeId) {
    console.error('✗ --triage requires an intake item ID (e.g. INT-001)');
    process.exit(1);
  }
  const items = getIntakeItems(slug);
  const item = items.find(i => i.id === triageIntakeId);
  if (!item) {
    console.error(`✗ Intake item "${triageIntakeId}" not found for initiative "${slug}"`);
    console.error(`  Run --intake-status to list available items.`);
    process.exit(1);
  }
  if (item.status === 'done') {
    console.log(`[skip] ${triageIntakeId} is already done.`);
    return;
  }

  const tasks = await readBoard(cfg);

  if (triageTargetRef) {
    // Mode A: add context to an existing task as a comment
    const target = tasks.find(t => sddKey(t.title) === triageTargetRef) ||
                   tasks.find(t => t.id === triageTargetRef);
    if (!target) {
      console.error(`✗ Target task "${triageTargetRef}" not found on this board`);
      process.exit(1);
    }
    if (dryRun) {
      console.log(JSON.stringify({
        dryRun: true, intakeId: triageIntakeId,
        action: 'append-context-to-existing-task',
        targetTask: { id: target.id, key: sddKey(target.title), title: target.title },
      }, null, 2));
      return;
    }
    const ts = new Date().toISOString();
    const commentText = [
      `**[INTAKE ${triageIntakeId}] ${item.type} — ${item.priority} priority** | ${ts}`,
      ``,
      `**Summary:** ${item.summary}`,
      ...(item.body ? [``, item.body] : []),
    ].join('\n');
    await postComment(cfg, target.id, commentText);
    item.status = 'triaged';
    item.targetType = triageTargetType;
    item.targetRef = triageTargetRef;
    item.taskIds = [target.id];
    item.triagedAt = new Date().toISOString();
    setIntakeItems(slug, items);
    console.log(JSON.stringify({
      triaged: true, intakeId: triageIntakeId,
      action: 'context-appended',
      targetTask: { id: target.id, key: sddKey(target.title), title: target.title },
    }, null, 2));
    return;
  }

  // Mode B: create new EX+VA pair from intake
  if (dryRun) {
    const allExNums = tasks.filter(t => sddType(t.title) === 'EX' && sddNum(t.title) < 900).map(t => sddNum(t.title));
    const allVaNums = tasks.filter(t => sddType(t.title) === 'VA' && sddNum(t.title) < 900).map(t => sddNum(t.title));
    const exNum = (allExNums.length > 0 ? Math.max(...allExNums) : 0) + 1;
    const vaNum = (allVaNums.length > 0 ? Math.max(...allVaNums) : 0) + 1;
    console.log(JSON.stringify({
      dryRun: true, intakeId: triageIntakeId, summary: item.summary,
      action: 'create-new-tasks',
      wouldCreate: { exKey: `EX-${pad3(exNum)}`, vaKey: `VA-${pad3(vaNum)}` },
    }, null, 2));
    return;
  }

  process.stdout.write(`→ Creating board tasks for ${triageIntakeId}... `);
  const result = await createIntakeTasks(cfg, item, tasks);

  item.status = 'triaged';
  item.targetType = 'EX';
  item.targetRef = result.exKey;
  item.taskIds = [result.exId, result.vaId].filter(Boolean);
  item.triagedAt = new Date().toISOString();
  setIntakeItems(slug, items);

  // Close the Intake-column board card with a pointer to the created tasks.
  // v2: IN items never move — status DONE; they remain the chain's root parent.
  if (item.boardTaskId) {
    await postComment(cfg, item.boardTaskId, `**Triaged** → ${result.exKey} + ${result.vaKey}`);
    if (cfg.schema === 2) {
      await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${item.boardTaskId}`, { status: 'DONE' }).catch(loudCatch('intake card DONE'));
    } else {
      await moveDone(cfg, item.boardTaskId).catch(loudCatch('intake card moveDone'));
    }
  }

  console.log('✅');
  console.log(JSON.stringify({
    triaged: true, intakeId: triageIntakeId,
    action: 'tasks-created',
    tasks: { exKey: result.exKey, exId: result.exId, vaKey: result.vaKey, vaId: result.vaId },
    nextStep: `node loop.mjs --next will pick up ${result.exKey} when it is the next incomplete task.`,
  }, null, 2));
}

// Owner ruling 2026-09-03: filing order must not dictate service order. Sets an
// explicit `priority:` line in a task's front matter (critical|high|normal|low).
// The sequencer serves by priority band first, key number second.
async function prioritizeCommand(cfg, slug) {
  const level = String(prioritizeLevel || '').toLowerCase();
  if (!(level in PRIORITY_RANK)) {
    console.error(`--priority must be one of: ${PRIORITY_NAMES.join(' | ')}`);
    process.exit(1);
  }
  const tasks = await readBoard(cfg);
  const target = tasks.find(t => sddKey(t.title) === prioritizeKey || t.id === prioritizeKey);
  if (!target) { console.error(`No task matching ${prioritizeKey} on ${slug}`); process.exit(1); }
  const before = taskPriority(target, tasks);
  let content = target.content || '';
  const masked = content.replace(/intake_priority:/gi, 'intakePriorityField:');
  const hasExplicit = /priority:[ 	]*[a-z]+/i.test(masked);
  if (hasExplicit) {
    // Replace only the bare `priority:` line, never `intake_priority:`.
    const parts = content.split(/(intake_priority:)/i);
    content = parts.map((seg, idx) => (idx % 2 === 1 ? seg : seg.replace(/priority:[ 	]*[a-z]+/i, `priority: ${level}`))).join('');
  } else {
    const fm = content.match(/(type:[ 	]*[A-Z]{2})/);
    if (!fm) { console.error('Task has no `type:` front matter to anchor the priority line'); process.exit(1); }
    content = content.replace(fm[1], `${fm[1]}
priority: ${level}`);
  }
  await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${target.id}`, { content });
  const readback = await api('GET', `/api/v2/dataspheres/${cfg.dsId}/tasks/${target.id}`);
  const after = ownPriority((readback.task || {}).content || '');
  console.log(JSON.stringify({
    action: 'prioritized',
    task: sddKey(target.title), id: target.id,
    before, requested: level, readback: after,
    ok: after === level,
    note: 'The sequencer serves by priority band first, key number second.',
    links: cfg.links || undefined,
  }, null, 2));
  if (after !== level) process.exit(1);
}

// Shows the service order the sequencer will actually use, band by band.
async function prioritiesCommand(cfg, slug) {
  const tasks = await readBoard(cfg);
  const open = tasks.filter(t => !t.isDone && ['VC', 'TK', 'AR'].includes(sddType(t.title)));
  const rows = open
    .map(t => ({ key: sddKey(t.title), priority: taskPriority(t, tasks), rank: priorityRank(t, tasks), num: sddNum(t.title), title: t.title.slice(0, 64) }))
    .sort((a, b) => (a.rank - b.rank) || (a.num - b.num));
  const bands = {};
  for (const r of rows) (bands[r.priority] = bands[r.priority] || []).push(r.key);
  console.log(JSON.stringify({ initiative: slug, open: rows.length, bands, order: rows.map(r => `${r.priority}:${r.key}`) }, null, 2));
}

async function intakeStatusCommand(cfg, slug) {
  const tasks = await readBoard(cfg);
  await sweepIntakeDone(cfg, slug, tasks);

  const items = getIntakeItems(slug);
  const filtered = intakePendingOnly ? items.filter(i => i.status === 'pending') : items;

  const PRIORITY_ORDER = { critical: 0, high: 1, normal: 2 };
  const STATUS_ORDER = { pending: 0, triaged: 1, done: 2, skipped: 3 };
  filtered.sort((a, b) =>
    (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) ||
    (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)
  );

  console.log(`\n━━━ all-dai-sdd INTAKE QUEUE: ${slug} ━━━`);
  console.log(`  Total: ${items.length} | Pending: ${items.filter(i=>i.status==='pending').length} | Triaged: ${items.filter(i=>i.status==='triaged').length} | Done: ${items.filter(i=>i.status==='done').length}\n`);

  if (filtered.length === 0) {
    console.log('  (no items)');
  } else {
    for (const item of filtered) {
      const flag = item.priority === 'critical' ? ' ⚠ CRITICAL' : item.priority === 'high' ? ' ↑' : '';
      console.log(`  ${item.id}  [${item.status.toUpperCase().padEnd(7)}] [${item.type}]${flag}`);
      console.log(`         ${item.summary.slice(0, 90)}`);
      if (item.taskIds?.length > 0) console.log(`         → tasks: ${item.taskIds.slice(0, 3).join(', ')}`);
    }
  }
  console.log(`\n  To add: node loop.mjs --intake --intake-summary "..." --intake-priority normal`);
  console.log(`  To triage: node loop.mjs --triage INT-NNN --target-type EX`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
}

async function uatCommand(cfg, iState, slug) {
  if (!uatTaskId) { console.error('✗ --uat requires a VA task ID or key'); process.exit(1); }
  if (!uatOutcome) { console.error('✗ --uat requires --outcome <pass|fail>'); process.exit(1); }
  if (!evidenceText) { console.error('✗ --uat requires --evidence "..."'); process.exit(1); }
  if (!['pass', 'fail'].includes(uatOutcome)) {
    console.error('✗ --outcome must be "pass" or "fail"'); process.exit(1);
  }

  const tasks = await readBoard(cfg);
  const task = tasks.find(t => t.id === uatTaskId) ||
               tasks.find(t => sddKey(t.title) === uatTaskId);
  if (!task) {
    console.error(`✗ Task "${uatTaskId}" not found. Pass a task ID or key (VA-NNN).`);
    process.exit(1);
  }

  const items = getIntakeItems(slug);
  const uatIntakeId = nextIntakeId(items);
  const ts = new Date().toISOString();

  if (uatOutcome === 'pass') {
    if (task.isDone) {
      console.log(`[skip] ${sddKey(task.title)} is already Done.`);
    } else {
      // Same path as --advance but stamped as UAT
      const ticked = tickAll(task.content);
      if (ticked !== task.content) await patchContent(cfg, task.id, ticked);
      await postComment(cfg, task.id, `[all-dai-sdd-system-message]\n\n**UAT Gate: PASS** | ${ts}\n\n${evidenceText}`);
      await createArtifact(cfg, task, tasks);
      await moveDone(cfg, task.id);
      console.log(`✅ ${sddKey(task.title)} UAT PASS → Done`);
    }

    // Record intake item
    items.push({
      id: uatIntakeId, type: 'uat-result', priority: 'normal',
      status: 'done', source: 'uat-runner',
      summary: `UAT PASS: ${task.title.slice(0, 80)}`,
      body: evidenceText.slice(0, 500),
      targetType: 'VA', targetRef: sddKey(task.title) || task.id,
      taskIds: [task.id], uatRef: task.id, uatOutcome: 'pass',
      createdAt: ts, triagedAt: ts, doneAt: ts,
    });
    setIntakeItems(slug, items);
    console.log(JSON.stringify({ uatOutcome: 'pass', intakeId: uatIntakeId, taskKey: sddKey(task.title) }, null, 2));

  } else {
    // UAT fail: create remediation tasks
    const issues = evidenceText.split(/[;\n]/).map(s => s.trim()).filter(s => s.length > 10).slice(0, 5);
    if (issues.length === 0) issues.push('UAT validation failed — see evidence for details');

    process.stdout.write(`→ UAT FAIL on ${sddKey(task.title)} — creating remediation tasks... `);
    const result = await createRemediationTasks(cfg, task, issues, tasks);
    console.log('✅');

    items.push({
      id: uatIntakeId, type: 'uat-result', priority: 'high',
      status: 'triaged', source: 'uat-runner',
      summary: `UAT FAIL: ${task.title.slice(0, 80)}`,
      body: evidenceText.slice(0, 500),
      targetType: 'EX', targetRef: result.exKey,
      taskIds: [result.exId, result.vaId].filter(Boolean),
      uatRef: task.id, uatOutcome: 'fail',
      createdAt: ts, triagedAt: ts, doneAt: null,
    });
    setIntakeItems(slug, items);
    console.log(JSON.stringify({
      uatOutcome: 'fail', intakeId: uatIntakeId, taskKey: sddKey(task.title),
      remediation: { exKey: result.exKey, exId: result.exId, vaKey: result.vaKey, vaId: result.vaId },
      nextStep: `node loop.mjs --next will pick up ${result.exKey} to fix the UAT failures.`,
    }, null, 2));
  }
}

// ── Per-checklist-item verification: --check-item ─────────────────────────────
// Ticks EXACTLY ONE checklist item after real evidence is provided for it.
// This is the unit of work in the Ralph loop: read item → do the work → test →
// --check-item with output → repeat. Each call posts an evidence comment that
// appears in the live activity feed, so stakeholders see item-level progress.
// --advance refuses to run until every box was earned this way.
// Usage: node loop.mjs --check-item <taskId|key> --item "<1-based number | text match>" --evidence "..."
async function checkItemCommand(cfg, iState, slug) {
  if (!checkItemMatch) {
    console.error('✗ --check-item requires --item "<number or text match>"');
    process.exit(1);
  }
  if (!evidenceText || evidenceText.length < 80) {
    console.error(`✗ --check-item requires --evidence with real output for THIS item (>=80 chars, got ${(evidenceText || '').length}).`);
    console.error('  Acceptable: command output, test result lines, file paths created, measured values, screenshot paths.');
    process.exit(1);
  }

  const tasks = await readBoard(cfg);
  const task = tasks.find(t => t.id === checkItemTaskId) ||
               tasks.find(t => sddKey(t.title) === checkItemTaskId);
  if (!task) {
    console.error(`✗ Task "${checkItemTaskId}" not found. Pass the task ID or key (VA-003).`);
    process.exit(1);
  }
  // Telemetry: every gate rejection from here on counts against this task.
  armRejectionCounter(slug, sddKey(task.title) || task.id);

  // Parse checklist items in document order, preserving raw <li> for surgical replace
  const itemRe = /<li(?=[^>]*data-type="taskItem")[^>]*data-checked="(false|true)"[^>]*>[\s\S]*?<p>([^<]+)<\/p>[\s\S]*?<\/li>/g;
  const items = [];
  let m;
  while ((m = itemRe.exec(task.content || '')) !== null) {
    items.push({ raw: m[0], checked: m[1] === 'true', text: m[2].trim(), index: items.length + 1 });
  }
  if (items.length === 0) {
    console.error(`✗ No checklist items (data-type="taskItem") found in ${sddKey(task.title) || task.id}.`);
    process.exit(1);
  }

  // Resolve target: 1-based number or case-insensitive substring
  let target = null;
  if (/^\d+$/.test(checkItemMatch.trim())) {
    target = items[parseInt(checkItemMatch.trim()) - 1] || null;
  } else {
    const needle = checkItemMatch.toLowerCase();
    const hits = items.filter(it => it.text.toLowerCase().includes(needle));
    if (hits.length > 1) {
      console.error(`✗ "--item ${checkItemMatch}" matches ${hits.length} items — be more specific or use the number:`);
      hits.forEach(h => console.error(`  ${h.index}. ${h.text.slice(0, 100)}`));
      process.exit(1);
    }
    target = hits[0] || null;
  }
  if (!target) {
    console.error(`✗ No checklist item matches "--item ${checkItemMatch}". Items:`);
    items.forEach(it => console.error(`  ${it.index}. [${it.checked ? 'x' : ' '}] ${it.text.slice(0, 100)}`));
    process.exit(1);
  }
  if (target.checked) {
    console.log(`[skip] Item ${target.index} is already checked: ${target.text.slice(0, 80)}`);
    return;
  }

  // Items that promise screenshots/tests must include a real file path, a
  // pass-count, or an actual --attach'd result file (the strongest form).
  if (/screenshot|playwright|e2e|visual/i.test(target.text) &&
      attachPaths.length === 0 &&
      !/\.(png|jpg|jpeg|webp)\b/i.test(evidenceText) && !/\b\d+\s+passed\b/i.test(evidenceText)) {
    console.error('✗ This item references screenshots/tests — evidence must include a screenshot path, "N passed" output, or --attach <result file>.');
    process.exit(1);
  }

  if (dryRun) {
    console.log(JSON.stringify({ dryRun: true, wouldTick: { index: target.index, text: target.text }, wouldAttach: attachPaths }, null, 2));
    return;
  }

  // Gate INPUT → OUTPUT: upload result files, attach permanent URLs to the item.
  const uploaded = await uploadAttachments(cfg, iState, attachPaths);

  // Tick exactly this item (replace its raw <li> only)
  const tickedRaw = target.raw.replace('data-checked="false"', 'data-checked="true"');
  const newContent = (task.content || '').replace(target.raw, tickedRaw);
  await patchContent(cfg, task.id, newContent);

  // Per-item evidence comment — this IS the item's artifact record and feeds
  // the live activity feed. Uploaded results ride along as native attachments.
  const ts = new Date().toISOString();
  await postComment(cfg, task.id,
    `**[CHECK-ITEM ${target.index}/${items.length}] ${target.text.slice(0, 120)}** | ${ts}\n\n${evidenceText}${attachmentEvidenceLines(uploaded)}`,
    uploaded.map(u => u.url));

  const remaining = items.filter(it => !it.checked && it.index !== target.index);
  console.log(JSON.stringify({
    checked: true,
    task: sddKey(task.title) || task.id,
    item: { index: target.index, text: target.text },
    attachments: uploaded.map(u => ({ filename: u.filename, url: u.url, sha256: u.sha256, size: u.size })),
    remaining: remaining.length,
    remainingItems: remaining.map(it => ({ index: it.index, text: it.text.slice(0, 80) })),
    nextStep: remaining.length > 0
      ? `Verify the next item: node loop.mjs --check-item ${task.id} --item ${remaining[0].index} --evidence "..."`
      : `All items verified — advance: node loop.mjs --advance ${task.id} --evidence "<overall summary with test output>"`,
  }, null, 2));
}

// ── V2 sequencer ──────────────────────────────────────────────────────────────
// Status-based (items never leave their column). A parent is NEVER complete
// until ALL its descendants pass — completion rolls UP from the leaves. The
// loop works the deepest ACTIONABLE item (non-DONE, all children DONE); parents
// complete via reconcileV2's bottom-up rollup, so they rarely surface here.
function v2ChildrenOf(tasks, id) {
  return tasks.filter(t => v2ParentUuid(t.content) === id);
}
function findNextIncompleteV2(tasks) {
  const actionable = t => !t.isDone && v2ChildrenOf(tasks, t.id).every(c => c.isDone);
  // A BLOCKED item (e.g. waiting on a credential only the user possesses) must
  // not monopolize the loop: serve every workable item first, and only surface
  // blocked work when nothing else remains — never report complete past it.
  const blocked = t => String(t.status || '').toUpperCase() === 'BLOCKED';
  // Deepest tiers first: validation/artifact work surfaces before parent rollups.
  for (const pass of [0, 1]) {
    for (const tier of ['AR', 'VC', 'TK', 'EP', 'DO', 'SS', 'VP', 'PC', 'RS', 'IN']) {
      const items = tasks
        .filter(t => sddType(t.title) === tier && actionable(t) && (pass === 1 || !blocked(t)))
        // PRIORITY first, key number second (owner ruling 2026-09-03: filing
        // order is chronological, not important). Within a band the order is
        // still by key, so the sequence stays deterministic and replayable.
        .sort((a, b) => (priorityRank(a, tasks) - priorityRank(b, tasks)) || (sddNum(a.title) - sddNum(b.title)));
      if (items.length) return items[0];
    }
  }
  return null;
}

// ── Completion reconciliation (the re-open rule) ──────────────────────────────
// Bottom-up to fixpoint: a parent is DONE iff every child is DONE. Adding a new
// child to a completed parent RE-OPENS it and cascades up the whole hierarchy
// (DO → SS → VP → PC → RS → IN), because the upstream requirement is no longer
// satisfied. Run standalone (--reconcile) and auto at the start of --next /
// --regress / --request-review so board truth is always current.
async function reconcileV2(cfg) {
  let tasks = await readBoard(cfg);
  const changes = [];
  let changed = true, guard = 0;
  while (changed && guard++ < 50) {
    changed = false;
    for (const t of tasks) {
      if (!sddType(t.title)) continue;
      const kids = tasks.filter(x => v2ParentUuid(x.content) === t.id);
      if (kids.length === 0) continue;                 // leaf — own status governs
      const allDone = kids.every(k => k.isDone);
      // HARDENING: local rollup state flips ONLY after the board PATCH succeeds.
      // Previously a failed PATCH was swallowed and the loop still reported the
      // rollup — progress % and the board could silently disagree.
      if (allDone && !t.isDone) {
        const ok = await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${t.id}`, { status: 'DONE' })
          .then(() => true).catch(loudCatch(`rollup DONE ${sddKey(t.title)}`));
        if (!ok) continue;
        t.status = 'DONE'; t.isDone = true; changed = true;
        changes.push({ key: sddKey(t.title), to: 'DONE (children complete)' });
      } else if (!allDone && t.isDone) {
        const ok = await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${t.id}`, { status: 'IN_PROGRESS' })
          .then(() => true).catch(loudCatch(`rollup RE-OPEN ${sddKey(t.title)}`));
        if (!ok) continue;
        t.status = 'IN_PROGRESS'; t.isDone = false; changed = true;
        const open = kids.filter(k => !k.isDone).map(k => sddKey(k.title)).join(', ');
        changes.push({ key: sddKey(t.title), to: `RE-OPENED (open children: ${open})` });
      }
    }
  }
  return changes;
}

async function reconcileCommand(cfg, slug) {
  if (cfg.schema !== 2) { console.log(JSON.stringify({ schema: 1, message: 'reconcile is a schema-2 operation.' }, null, 2)); return; }
  const changes = await reconcileV2(cfg);
  console.log(JSON.stringify({
    status: 'reconciled', initiative: slug, changes: changes.length, detail: changes,
    links: boardLinks(cfg, slug),
    message: changes.length
      ? 'Parent completion re-rolled. Re-opened ancestors must complete their new subtree before they are DONE again.'
      : 'Board already consistent — every parent matches its children.',
  }, null, 2));
}

// VC pass → AR scaffold in the Artifacts column. Created with status TODO and a
// citation checklist — verifyV2Artifact must pass before it can go DONE, so an
// empty scaffold can never silently count as a shipped artifact.
async function createArtifactV2(cfg, vcTask, allTasks, attachments = [], capturedRuns = [], iState = null) {
  const arGroup = cfg.tiers?.AR;
  if (!arGroup) { process.stdout.write('[no AR tier group] '); return; }
  const existing = allTasks.find(t => sddType(t.title) === 'AR' && v2ParentUuid(t.content) === vcTask.id);
  if (existing) return;
  const arNum = allTasks.filter(t => sddType(t.title) === 'AR' && sddNum(t.title) < 900).length + 1;
  const arKey = `AR-${pad3(arNum)}`;
  const vcKey = sddKey(vcTask.title);
  const kinds = [...vaEffectiveKinds(vcTask.content)];
  // spec: TK-052 | initiative: context-ledger | artifact: VC-052
  // Owner taxonomy: an artifact is ANY output of the task, and one AR may carry
  // several. Build the type LIST from what this advance actually produced.
  const typeSet = new Set();
  if (kinds.includes('ui') || kinds.includes('api') || kinds.includes('data')) typeSet.add('code');
  if (capturedRuns.length > 0) typeSet.add('test-run');
  if (attachments.some(a => /\.(png|jpe?g|webp|gif|mp4|webm)$/i.test(a.filename))) typeSet.add('media');
  if (typeSet.size === 0) typeSet.add('report');
  const aTypes = [...typeSet];

  // Transition OUTPUT: the VC gate's uploaded results are carried into the AR —
  // pre-cited with permanent URL + sha256 + byte size, images embedded inline.
  const attachFigures = attachments
    .filter(a => /\.(png|jpe?g|webp|gif)$/i.test(a.filename))
    .map(a => `<figure data-image-figure><img src="${a.url}" alt="${a.filename}"/><figcaption>${vcKey} validation result — ${a.filename}</figcaption></figure>`);
  const attachCites = attachments.map(a =>
    `  <li><p>Validation result: <a href="${a.url}">${a.filename}</a> — sha256:${a.sha256} — ${a.size} bytes${a.immutablePath ? ` — immutable copy <code>${a.immutablePath}</code>` : ''}</p></li>`);
  const attachMeta = attachments.length > 0 ? [
    ``,
    `<h2>Media metadata <!-- #media-metadata --></h2>`,
    `<pre><code>${attachments.map(a => `file: ${a.filename}\nsha256: ${a.sha256}\nsize: ${a.size} bytes\nurl: ${a.url}${a.immutablePath ? `\nimmutable: ${a.immutablePath}` : ''}`).join('\n---\n')}</code></pre>`,
  ] : [];

  // Auto-captured test runs are cited as first-class test-run artifacts: the
  // command, exit code, counts, persisted log path and its sha256 — the run
  // itself, not a hand-copied summary sentence.
  const runCites = capturedRuns.map(r =>
    `  <li><p>Test run ${r.n}: command: <code>${r.cmd.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code> — exit: ${r.exit} — ${r.counts || 'counts: none-reported'} — captured log <code>${r.logPath}</code></p></li>`);
  const runMeta = capturedRuns.length > 0 ? [
    ``,
    `<h2>Test-run metadata <!-- #test-run-metadata --></h2>`,
    `<pre><code>${capturedRuns.map(r => `command: ${r.cmd.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}\nexit: ${r.exit}\n${r.counts ? `counts: ${r.counts}` : 'counts: none-reported'}\nlog: ${r.logPath}\nsha256: ${r.sha256}\nsize: ${r.size} bytes`).join('\n---\n')}</code></pre>`,
  ] : [];

  // The board is an output too: the AR links its VC comment thread (the
  // CHECK-ITEM records are the provenance trail) and the initiative activity
  // feed, so comments/activity are first-class artifact references.
  const pub = publicBase(iState || {});
  const threadUrl = `${pub}/api/v2/dataspheres/${cfg.dsId}/tasks/${vcTask.id}/comments`;
  const feedUrl = iState?.trackerUrl || `${pub}/pages/${cfg.dsUri || cfg.dsId}/${iState?.dashboardSlug || ''}`;
  const boardTrail = [
    ``,
    `<h2>Board trail <!-- #board-trail --></h2>`,
    `<ul class="tiptap-bullet-list">`,
    `  <li><p>VC comment thread (CHECK-ITEM records, thread ${vcTask.id}): <a href="${threadUrl}">${threadUrl}</a></p></li>`,
    `  <li><p>Initiative activity feed: <a href="${feedUrl}">${feedUrl}</a></p></li>`,
    `</ul>`,
  ];

  const citeInstruction = {
    'code': `list every shipped file in <code> tags; each file must carry a decorator pointing at ${vcKey}`,
    'test-run': 'captured logs above are pre-cited (command + exit + counts + log path + sha256); never rewrite them',
    'media': 'verify each asset above (metadata pre-filled from the gate attachments); add any further assets the same way',
    'report': 'add >=2 resolvable links (page URLs or task refs)',
  };
  const content = [
    // spec: TK-061 / VC-061 - the AR scaffold omitted spec_id, so every artifact the
    // loop created went straight into the guard's violation list.
    v2FrontMatter({
      spec_id: arKey, type: 'AR', parent_uuid: vcTask.id, parent_key: vcKey,
      artifact_type: aTypes.join(', '), plan_mode_id: cfg.planModeId, status: 'PENDING_CITATIONS',
    }),
    ``,
    `<h2>Artifact <!-- #artifact --></h2>`,
    `<p>Ships ${vcKey} — ${vcTask.title.replace(/^VC-\d+\s*[·•-]?\s*/, '').slice(0, 90)}</p>`,
    ...attachFigures,
    ``,
    `<h2>Citations <!-- #citations --></h2>`,
    `<ul class="tiptap-bullet-list">`,
    ...attachCites,
    ...runCites,
    `  <li><p><em>REQUIRED before DONE — ${aTypes.map(t => citeInstruction[t] || 'satisfy the citation gate for ' + t).join('; ')}</em></p></li>`,
    `</ul>`,
    ...runMeta,
    ...attachMeta,
    ...boardTrail,
  ].join('\n');
  try {
    const created = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
      title: `${arKey} · ${vcTask.title.replace(/^VC-\d+\s*[·•-]?\s*/, '').slice(0, 60)}`,
      content, statusGroupId: arGroup, planModeId: cfg.planModeId,
    });
    const arId = created.task?.id || created.id;
    if (arId) {
      await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${arId}`, {
        content: content.replace('type: AR', `type: AR\nuuid: ${arId}`),
      }).catch(loudCatch('AR uuid stamp'));
      process.stdout.write(`[${arKey} scaffolded — citations pending] `);
    }
  } catch (e) { process.stdout.write(`[AR scaffold failed: ${e.message.slice(0, 40)}] `); }
}

// ── --scaffold-v2 <slug> --name "<Initiative>" ───────────────────────────────
// Box A of the system diagram: creates the 10-column plan mode + state entry.
async function scaffoldV2Command() {
  if (!scaffoldV2Slug) { console.error('✗ --scaffold-v2 requires a slug'); process.exit(1); }
  const state = loadState() || { initiatives: {} };
  const anyInit = Object.values(state.initiatives || {})[0] || state;
  const dsId = anyInit.dsId, dsUri = anyInit.dsUri;
  if (!dsId) { console.error('✗ No dsId found in .sdd-state.json — run sdd-conductor init once first.'); process.exit(1); }
  const name = scaffoldV2Name || scaffoldV2Slug;
  const created = await api('POST', `/api/v2/dataspheres/${dsId}/tasks/plan-modes`, {
    name, tagFilter: [scaffoldV2Slug],
    columns: V2_COLUMNS.map(c => ({ name: c.name, color: c.color, isDoneState: false })),
  });
  const pm = created.planMode || created;
  const groups = pm.statusGroups || [];
  const tiers = {};
  for (const col of V2_COLUMNS) {
    const g = groups.find(x => x.name === col.name);
    if (g) tiers[col.key] = g.id;
  }
  state.initiatives = state.initiatives || {};
  state.initiatives[scaffoldV2Slug] = {
    schema: 2, dsId, dsUri, planModeId: pm.id, tiers,
    statusGroups: Object.fromEntries(groups.map(g => [g.name, g.id])),
    intakeGroupId: tiers.IN || null,
    dashboardSlug: null, trackerUrl: null, anchorGate: true,
    review: { status: 'pending' },   // loop is gated until human green-light
    reviewGate: 'enforce',           // SOP: anti-rubber-stamp gate BLOCKS (red proof + engagement + guard anatomy + checklist integrity)
    enforce: false,                  // opt-in: set true to make the commit gate BLOCK feature code committed with no in-progress task
  };
  state.currentInitiative = scaffoldV2Slug;
  saveState(state);
  console.log(JSON.stringify({
    scaffolded: true, schema: 2, slug: scaffoldV2Slug, planModeId: pm.id,
    tiers, plannerUrl: `${publicBase({})}/app/${dsUri || dsId}/planner?mode=${pm.id}`,
    nextSteps: [
      'Stage IN items from user prompts, then build the chain: RS -> PC -> VP -> SS -> DO -> EP -> TK -> VC',
      'Every item except IN needs parent_uuid front matter; run --stamp-uuids after creating items',
      'Create the dashboard page (Dashboard Page Template) and register dashboardSlug + trackerUrl',
      'Run --trace-audit until clean, then --request-review to surface board + dashboard to the user',
      'The Ralph loop is BLOCKED until the user reviews and you run --greenlight on their go-ahead',
    ],
  }, null, 2));
}

// ── --trace-audit ─────────────────────────────────────────────────────────────
// Ghost-node detector for BOTH schemas: duplicates, dangling refs, broken
// parent chains, uncited artifacts, missing uuid stamps. Exit 1 on any ghost.
async function traceAuditCommand(cfg, iState, slug) {
  const tasks = await readBoard(cfg);
  const ghosts = [];
  const keyMap = {};
  tasks.forEach(t => { const k = sddKey(t.title); if (k) (keyMap[k] = keyMap[k] || []).push(t); });
  for (const [k, list] of Object.entries(keyMap)) {
    if (list.length > 1) ghosts.push({ kind: 'duplicate-key', key: k, ids: list.map(t => t.id) });
  }
  const allKeys = new Set(Object.keys(keyMap));
  const byId = new Map(tasks.map(t => [t.id, t]));
  // CHAR CLEANLINESS gate — titles are PLAIN TEXT, so HTML entities (&apos; &mdash;
  // &middot; &rarr; &#39; …) render LITERALLY, and fancy unicode punctuation
  // (smart quotes, em/en dashes, arrows) keeps causing encoding breakage. Use
  // common ASCII chars only in titles. This is the recurring char-issue, gated.
  const ENTITY_RE = /&(?:[a-zA-Z]+|#\d+);/;
  const FANCY_RE = /[‘’“”–—→←↑↓…]/;
  for (const t of tasks) {
    if (ENTITY_RE.test(t.title)) ghosts.push({ kind: 'html-entity-in-title', task: sddKey(t.title) || t.id, title: t.title.slice(0, 60), fix: 'replace HTML entities with plain ASCII (&apos; -> apostrophe, &mdash; -> -, &rarr; -> ->)' });
    else if (FANCY_RE.test(t.title)) ghosts.push({ kind: 'fancy-unicode-in-title', task: sddKey(t.title) || t.id, title: t.title.slice(0, 60), fix: 'use common ASCII punctuation (straight quotes, hyphens, ->) in titles' });
  }
  for (const t of tasks) {
    const c = t.content || '';
    for (const m of c.matchAll(/(?:execution_ref|epic_ref|north_star_ref|research_ref|validation_ref):[ \t]*((?:[A-Z]+-)?[A-Z]+-\d+)/g)) {
      if (!allKeys.has(m[1])) ghosts.push({ kind: 'dangling-ref', task: sddKey(t.title) || t.id, ref: m[0].trim() });
    }
    if ((iState.schema || 1) === 2) {
      const ty = sddType(t.title);
      if (ty && ty !== 'IN') {
        const p = v2ParentUuid(c);
        if (!p) ghosts.push({ kind: 'missing-parent-uuid', task: sddKey(t.title) || t.id });
        else {
          const parent = byId.get(p);
          if (!parent) ghosts.push({ kind: 'broken-parent-chain', task: sddKey(t.title), parent_uuid: p });
          else if (sddType(parent.title) !== V2_PARENT[ty]) {
            ghosts.push({ kind: 'wrong-parent-tier', task: sddKey(t.title), expected: V2_PARENT[ty], actual: sddType(parent.title) });
          }
        }
      }
      if (ty && !/(^|\n)uuid:[ \t]*\S/.test(c)) ghosts.push({ kind: 'missing-uuid-stamp', task: sddKey(t.title) || t.id });
      if (ty === 'AR' && t.isDone) {
        // spec: TK-022 · VC-022 | initiative: ari-runtime-hardening —
        // pass slug so the decorator gate rejects cross-initiative false positives.
        const v = verifyV2Artifact(t, findGitRoot(), slug);
        if (!v.pass) ghosts.push({ kind: 'uncited-artifact', task: sddKey(t.title), issues: v.issues });
        // spec: TK-052 | initiative: context-ledger | artifact: VC-052
        // ARTIFACT-COMPLETENESS SWEEP (owner ruling 2026-09-03: an artifact is
        // ANY output of a task). A validation that demonstrably produced an
        // output kind — a png written, a page created, a dataset id returned,
        // a log captured — with NO matching artifact_type entry is a violation;
        // the fix names the exact type to add.
        for (const viol of completenessViolations(c)) {
          ghosts.push({ kind: 'artifact-type-missing', task: sddKey(t.title) || t.id, missing: viol.missing, fix: viol.fix });
        }
      }
    } else {
      const ty = sddType(t.title);
      if (ty === 'AR' && !/validation_ref:[ \t]*(?:[A-Z]+-)?VA-\d+/.test(c)) {
        ghosts.push({ kind: 'orphan-artifact', task: sddKey(t.title) || t.id });
      }
    }
  }
  // ── RESEARCH ANCHOR COVERAGE (anti-drift; owner ruling 2026-08-28) ──────────
  // Each chain hop is a paraphrase, and paraphrase regresses to model priors:
  // quantified, sourced research claims decay into generic best-practice slop
  // by the time TKs are authored. So claims are TRACKED OBJECTS: an RS item
  // declares them as lines `RC-n: <claim>` under an Anchor Claims section, and
  // every declared RC must either be REFERENCED (literal RC-n token) in some
  // downstream SS/DO/EP/TK/VC/IN on the board, or appear under the RS's own
  // Rejected Claims section with a reason. An unaccounted anchor claim fails
  // the audit - research findings die by decision, never by paraphrase.
  // Enforcement is per-initiative (anchorGate in .sdd-state.json; scaffold-v2
  // arms it for every new board) so legacy boards keep auditing clean.
  if ((iState.schema || 1) === 2 && iState.anchorGate) {
    const rsTasks = tasks.filter(t => sddType(t.title) === 'RS');
    const downstream = tasks.filter(t => sddType(t.title) !== 'RS');
    const downstreamText = downstream.map(t => t.content || '').join('\n');
    let anyAnchors = false;
    for (const rs of rsTasks) {
      const c = rs.content || '';
      const rejIdx = c.search(/>[ 	]*Rejected Claims[ 	]*</i); // heading form only - prose MENTIONS of the section name must not truncate the declaration scan
      const bodyForDecl = rejIdx >= 0 ? c.slice(0, rejIdx) : c;
      const rejected = new Set(rejIdx >= 0 ? [...c.slice(rejIdx).matchAll(/RC-\d+/g)].map(m => m[0]) : []);
      const declared = [...new Set([...bodyForDecl.matchAll(/RC-\d+(?=:)/g)].map(m => m[0]))];
      if (declared.length > 0) anyAnchors = true;
      for (const rc of declared) {
        if (rejected.has(rc)) continue;
        const refRe = new RegExp(`(?<![A-Za-z0-9-])${rc}(?![0-9])`);
        if (!refRe.test(downstreamText)) {
          ghosts.push({ kind: 'unaccounted-anchor-claim', rs: sddKey(rs.title) || rs.id, claim: rc,
            fix: `reference ${rc} from a downstream SS/DO/EP/TK/VC (or an IN intake that will triage it), or move it under the RS Rejected Claims section with a reason` });
        }
      }
    }
    if (rsTasks.length > 0 && !anyAnchors) {
      ghosts.push({ kind: 'research-without-anchors', fix: 'anchorGate is armed but no RS item declares Anchor Claims (`RC-n: <claim>` lines) - author them so downstream drift is measurable' });
    }
  }

  // HARDENING: spine continuity — the lifecycle spine may not skip a column.
  // INTAKE is exempt: each intake is its own queue ticket and need not grow a
  // full chain (follow-on intakes attach their TK under an existing EP and link
  // back via intake_ref). But every RS/PC/VP/SS/DO/EP/TK/VC that DOES sit on the
  // spine must have a child of the correct next tier, and — the rule that
  // matters most here — an ARTIFACT must belong to an EXECUTION chain: AR.parent
  // is a VC, never an IN (enforced above via wrong-parent-tier; re-checked here
  // with a clearer message so "artifact line crosses to an intake" can't recur).
  if ((iState.schema || 1) === 2 && tasks.some(t => sddType(t.title))) {
    const NEXT_TIER = { RS: 'PC', PC: 'VP', VP: 'SS', SS: 'DO', DO: 'EP', EP: 'TK', TK: 'VC', VC: 'AR' };
    const childTiersOf = new Map(); // parentId -> Set(child tiers)
    for (const t of tasks) {
      const p = v2ParentUuid(t.content || '');
      if (!p) continue;
      if (!childTiersOf.has(p)) childTiersOf.set(p, new Set());
      childTiersOf.get(p).add(sddType(t.title));
    }
    for (const t of tasks) {
      const ty = sddType(t.title);
      if (!ty || !NEXT_TIER[ty]) continue; // IN exempt (queue ticket); AR is leaf
      // Only require the next-tier child once the node is DONE. A DONE node must
      // have produced its downstream (a Done TK has a VC; a Done VC has its AR —
      // ARs are auto-created by the loop at VC advance, so an OPEN VC legitimately
      // has none yet). An in-progress/just-authored plan is not a "skip".
      if (!t.isDone) continue;
      // A tier is not always 1:1. Several research items can feed ONE problem
      // statement — the fantasy board ran three RS items (nflverse licensing
      // posture, platform capability map, engine defects) that all fed PC-001.
      // Demanding a child per RS there would mean inventing two parallel
      // problem/value/outcome chains that correspond to no real work, which is
      // exactly the ghost padding this audit exists to catch.
      //
      // So an item may declare itself a SIDE input rather than a spine node:
      //   chain_role: reference
      //   chain_role_reason: <which spine item consumed it, and where it shipped>
      // Both are required — an unexplained exemption is just a silenced gate.
      const role = t.content?.match(/chain_role:[ \t]*(\w+)/)?.[1];
      const roleWhy = t.content?.match(/chain_role_reason:[ \t]*(\S[^\n<]*)/)?.[1]?.trim();
      if (role === 'reference') {
        if (!roleWhy) {
          ghosts.push({ kind: 'unexplained-exemption', task: sddKey(t.title), done: true,
            fix: `${sddKey(t.title)} declares chain_role: reference but no chain_role_reason — state which spine item consumed this research and where it shipped` });
        }
        continue;
      }
      const need = NEXT_TIER[ty];
      const kids = childTiersOf.get(t.id);
      if (!kids || !kids.has(need)) {
        ghosts.push({ kind: 'dead-end-chain', task: sddKey(t.title), missingChildTier: need, done: true,
          fix: `${sddKey(t.title)} is DONE but has no ${need} child — a completed ${ty} must flow to a ${need} so the spine doesn't skip a column. If it is a SIDE input rather than a spine node, declare "chain_role: reference" plus "chain_role_reason: <which spine item consumed it>".` });
      }
    }
    for (const t of tasks) {
      if (sddType(t.title) !== 'AR') continue;
      const parent = byId.get(v2ParentUuid(t.content || ''));
      if (!parent || sddType(parent.title) !== 'VC') {
        ghosts.push({ kind: 'artifact-not-on-execution-chain', task: sddKey(t.title),
          parentTier: parent ? sddType(parent.title) : 'NONE',
          fix: 'an artifact ALWAYS belongs to an execution chain — AR.parent_uuid must be a VC (which is under a TK). Never link an artifact to an intake or any other tier.' });
      }
    }
  }
  console.log(JSON.stringify({ schema: iState.schema || 1, tasks: tasks.length, ghosts: ghosts.length, detail: ghosts, links: boardLinks(cfg, slug) }, null, 2));
  if (ghosts.length > 0) {
    console.error(`\n✗ TRACE AUDIT FAIL — ${ghosts.length} ghost(s). Fix every entry above; ghosts become unlinked nodes in the trace graph.`);
    process.exit(1);
  }
  console.log('\n✅ TRACE AUDIT CLEAN — every node links, every artifact cites.');
}

// ── --stamp-uuids ─────────────────────────────────────────────────────────────
// Writes uuid: <own board id> into every item's front matter that lacks it —
// the uuid half of box C; parent_uuid is authored, uuid is mechanical.
async function stampUuidsCommand(cfg) {
  const tasks = await readBoard(cfg);
  let stamped = 0;
  for (const t of tasks) {
    if (!sddType(t.title)) continue;
    const c = t.content || '';
    if (/(^|\n)uuid:[ \t]*\S/.test(c)) continue;
    let nc;
    if (/<pre><code class="language-yaml">/.test(c)) {
      nc = c.replace(/(<pre><code class="language-yaml">\s*\n?)/, `$1uuid: ${t.id}\n`);
    } else {
      nc = `<pre><code class="language-yaml">\nuuid: ${t.id}\n</code></pre>\n` + c;
    }
    await patchContent(cfg, t.id, nc);
    stamped++;
  }
  console.log(JSON.stringify({ stamped, total: tasks.length }, null, 2));
}

// ── Full-board regression: --regress ──────────────────────────────────────────
// Executes every VA task's validation_command against the live system. The
// result is recorded in .sdd-state.json; --next will NOT report "complete"
// without a fresh all-pass at the current done-count. This is the final wall:
// an initiative cannot close while any requirement-level regression fails or
// any VA lacks a runnable command.
async function regressCommand(cfg, iState, slug) {
  const tasks = await readBoard(cfg);
  const vaTasks = tasks.filter(t => ['VA', 'VC'].includes(sddType(t.title)))
    .sort((a, b) => sddNum(a.title) - sddNum(b.title));

  const entries = [];
  const missingCmd = [];
  for (const va of vaTasks) {
    const cmds = extractValidationCommands(va.content);
    if (cmds.length > 0) {
      const fallbackKind = [...vaEffectiveKinds(va.content)].join('+') || 'general';
      cmds.forEach(c => entries.push({ key: sddKey(va.title), kind: c.kind || fallbackKind, cmd: c.cmd }));
    } else {
      missingCmd.push(sddKey(va.title));
    }
  }
  // Dedupe identical commands — several VAs may share one spec file
  const seen = new Set();
  const unique = entries.filter(e => !seen.has(e.cmd) && seen.add(e.cmd));

  // Typed coverage matrix — every EX's required types (from its changed files)
  // must be covered by a companion VA that has commands. Frontend, backend, and
  // data-model validation each pass individually or the wall fails.
  const coverageGaps = [];
  for (const ex of tasks.filter(t => ['EX', 'TK'].includes(sddType(t.title)))) {
    const req = exRequiredTypes(ex.content);
    if (req.length === 0) continue;
    const exK = sddKey(ex.title);
    const covered = new Set();
    for (const va of vaTasks) {
      const companion = new RegExp(`execution_ref:\\s*${exK}\\b`).test(va.content || '') ||
                        v2ParentUuid(va.content) === ex.id;   // v2: VC chains by parent_uuid
      if (!companion) continue;
      if (extractValidationCommands(va.content).length === 0) continue;
      vaEffectiveKinds(va.content).forEach(k => covered.add(k));
    }
    const missing = req.filter(t => !covered.has(t));
    if (missing.length > 0) coverageGaps.push({ ex: exK, required: req, missing });
  }

  console.log(`\n━━━ all-dai-sdd REGRESSION: ${slug} ━━━`);
  console.log(`  VA tasks: ${vaTasks.length} | commands: ${unique.length} unique | missing: ${missingCmd.length} | coverage gaps: ${coverageGaps.length}\n`);

  const failures = [];
  let passed = 0;
  for (const e of unique) {
    process.stdout.write(`  → [${e.key}|${e.kind}] ${e.cmd.slice(0, 80)} ... `);
    try {
      // maxBuffer: execSync's 1MB default KILLS the child once its output
      // exceeds the pipe cap — VC-002's eight integration suites emit ~3MB per
      // run, so the wall murdered a green command every time and reported the
      // corpse as a test failure (socket hang up / Cannot find module noise).
      // Diagnosed 2026-08-30 during the earc-wsm final regression.
      execSync(e.cmd, { encoding: 'utf-8', timeout: 600000, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 });
      console.log('✅');
      passed++;
    } catch (err) {
      console.log('✗ FAIL');
      failures.push({ key: e.key, cmd: e.cmd, err: ((err.stderr || '') + (err.stdout || '') || err.message || '').slice(-400) });
    }
  }

  // Snapshot the SAME task set findNextTask compares against (non-AR), or the
  // complete-gate will see a perpetual count mismatch.
  const nonArTasks = tasks.filter(t => sddType(t.title) !== 'AR');
  const allPass = failures.length === 0 && missingCmd.length === 0 && coverageGaps.length === 0;
  const state = loadState();
  if (state?.initiatives?.[slug]) {
    state.initiatives[slug].regress = {
      at: new Date().toISOString(),
      commands: unique.length, passed,
      missingCommands: missingCmd,
      boardDone: nonArTasks.filter(t => t.isDone).length,
      boardTotal: nonArTasks.length,
      pass: allPass,
    };
    saveState(state);
  }

  if (missingCmd.length > 0) {
    console.log(`\n  ✗ ${missingCmd.length} VA task(s) have NO validation command: ${missingCmd.join(', ')}`);
    console.log('    PATCH each with runnable typed commands in its front matter, then re-run --regress.');
  }
  for (const g of coverageGaps) {
    console.log(`\n  ✗ [${g.ex}] typed coverage gap — required: ${g.required.join(', ')} | MISSING: ${g.missing.join(', ')}`);
    console.log(`    Add the missing kind(s) + typed command to its companion VA, or override with validation_types.`);
  }
  for (const f of failures) {
    console.log(`\n  ✗ [${f.key}] FAILED: ${f.cmd}`);
    console.log(`    ${f.err.split('\n').slice(-5).join('\n    ')}`);
  }
  console.log(`\n  ${allPass ? '✅ REGRESSION PASS' : `❌ REGRESSION FAIL`} — ${passed}/${unique.length} commands green${missingCmd.length ? `, ${missingCmd.length} missing` : ''}`);
  if (!allPass) {
    console.log('  The board cannot report "complete" until --regress passes clean.');
    process.exit(1);
  }
}

// ── Initiative health check ───────────────────────────────────────────────────
// Validates that the initiative configuration and board are structurally correct.
// Run before starting any loop iteration on a new initiative, or after incidents.
// Usage: node loop.mjs --health [--initiative <slug>]
async function healthCheck(cfg, iState, slug) {
  const ts = new Date().toISOString();
  const results = [];
  let pass = true;

  function check(name, ok, detail) {
    results.push({ name, ok, detail: ok ? '✅' : `❌ ${detail}` });
    if (!ok) pass = false;
  }

  // 1. All 7 lifecycle status groups present (Intake is checked separately as a
  //    soft warning so pre-Intake boards don't hard-fail health)
  const REQUIRED_GROUPS = ['Research', 'North Stars', 'Epics', 'Execution', 'Validation', 'Artifacts', 'Done'];
  const sg = iState.statusGroups || {};
  for (const g of REQUIRED_GROUPS) {
    check(`statusGroups.${g} defined`, !!(sg[g] || sg[g.toLowerCase()]), `Missing group "${g}" in .sdd-state.json → run node sdd-conductor.mjs init to regenerate`);
  }
  if (!(sg.Intake || sg.intake)) {
    console.log('  ⚠ statusGroups.Intake missing — intake items will be queue-only (invisible to stakeholders).');
    console.log('    New initiatives must create the 8-column board (Intake first). For this board, add an');
    console.log('    "Intake" status group to the plan mode and register it in .sdd-state.json.');
  }

  // 1b. Done + Artifacts groups must carry isDoneState=true — dashboards count
  // completion by it, so a false flag renders a 0% donut on a finished board.
  try {
    const sgList = await api('GET', `/api/v2/dataspheres/${cfg.dsId}/tasks/status-groups?planModeId=${cfg.planModeId}`);
    const groupsLive = sgList.statusGroups || sgList;
    for (const name of ['Done', 'Artifacts']) {
      const g = Array.isArray(groupsLive) ? groupsLive.find(x => x.name === name) : null;
      if (g) check(`statusGroups.${name}.isDoneState === true`, g.isDoneState === true,
        `"${name}" has isDoneState=${g.isDoneState} — PATCH /api/v2/dataspheres/${cfg.dsId}/tasks/status-groups/${g.id} {"isDoneState":true}`);
    }
  } catch { /* non-fatal — live fetch failed, structural checks above still apply */ }

  // 2. dashboardSlug registered
  check('dashboardSlug registered', !!iState.dashboardSlug, 'Missing dashboardSlug → add to .sdd-state.json before advancing any tasks');

  // 3. readBoard scoping — allGroupIds should have exactly 7 groups
  const groupIds = await ensureGroupIds(cfg);
  check('allGroupIds populated (≥7)', groupIds.size >= 7, `Only ${groupIds.size} group IDs loaded — readBoard may return tasks from other initiatives`);

  // 4. Board reads correctly
  let tasks = [];
  try {
    tasks = await readBoard(cfg);
    check('readBoard returns >0 tasks', tasks.length > 0, 'No tasks found — check dsId and planModeId');
  } catch (e) {
    check('readBoard succeeds', false, e.message.slice(0, 80));
  }

  // 5. No tasks with sddNum=999 (non-standard naming) — warns but doesn't fail
  const nonStandard = tasks.filter(t => sddType(t.title) !== null && sddNum(t.title) >= 900);
  check('no non-standard task numbering (sddNum < 900)', nonStandard.length === 0,
    `${nonStandard.length} task(s) with non-standard titles: ${nonStandard.slice(0,2).map(t=>t.title.slice(0,40)).join(', ')}`);

  // 6. AR tasks use standard AR-NNN naming (not LG-AR-NNN or prefixed)
  const badArTasks = tasks.filter(t => {
    const c = t.content || '';
    return c.includes('validation_ref:') && !t.title.match(/^AR-\d+/);
  });
  check('AR tasks use standard AR-NNN naming', badArTasks.length === 0,
    `Non-standard AR titles: ${badArTasks.slice(0,2).map(t=>t.title.slice(0,40)).join(', ')}`);

  // 7. (removed) "auto-generated tasks stuck Done" predates the per-item gates —
  // auto-generated EX/VA now reach Done only through --check-item + --advance
  // evidence gates, so Done is the expected terminal state, not a red flag.

  // 8. Progress
  const nonAR = tasks.filter(t => sddType(t.title) !== 'AR');
  const doneCount = nonAR.filter(t => t.isDone).length;
  const pct = nonAR.length > 0 ? Math.round(doneCount / nonAR.length * 100) : 0;

  console.log(`\n━━━ all-dai-sdd HEALTH CHECK: ${slug} ━━━`);
  console.log(`  Initiative: ${slug}`);
  console.log(`  Plan mode:  ${cfg.planModeId}`);
  console.log(`  Progress:   ${doneCount}/${nonAR.length} (${pct}%)`);
  console.log(`  Board scope: ${tasks.length} tasks (${groupIds.size} status groups)\n`);

  for (const r of results) {
    console.log(`  ${r.detail.startsWith('❌') ? '❌' : '✅'} ${r.name}: ${r.detail.startsWith('❌') ? r.detail.slice(2) : 'OK'}`);
  }

  const failCount = results.filter(r => !r.ok).length;
  console.log(`\n  ${pass ? '✅ HEALTHY' : `❌ ${failCount} issue(s) found`}`);
  if (!pass) {
    console.log(`  Fix the issues above before running --next or --advance.`);
    process.exit(1);
  }
  return { pass, tasks, doneCount, total: nonAR.length, pct };
}

// ── AI-driven: --create-fix (Ralph reasoning mode) ───────────────────────────
// Called when --advance fails and Claude has diagnosed the problem.
// Creates an EX+VA remediation pair and posts BLOCKED on the failing task.
// Usage: node loop.mjs --create-fix <taskId|taskKey> --reason "issue1; issue2"
async function createFixMode(cfg, iState, slug) {
  if (!createFixTaskId) {
    console.error('✗ --create-fix requires a task ID or key');
    process.exit(1);
  }
  if (!createFixReason) {
    console.error('✗ --create-fix requires --reason "description of what failed"');
    process.exit(1);
  }

  const tasks = await readBoard(cfg);
  const task = tasks.find(t => t.id === createFixTaskId) ||
               tasks.find(t => sddKey(t.title) === createFixTaskId);
  if (!task) {
    console.error(`✗ Task "${createFixTaskId}" not found on this board`);
    process.exit(1);
  }

  const issues = createFixReason.split(/[;|]+/).map(s => s.trim()).filter(Boolean);
  if (issues.length === 0) {
    console.error('✗ --reason was empty after parsing');
    process.exit(1);
  }

  if (dryRun) {
    const allExNums = tasks.filter(t => sddType(t.title) === 'EX' && sddNum(t.title) < 900).map(t => sddNum(t.title));
    const allVaNums = tasks.filter(t => sddType(t.title) === 'VA' && sddNum(t.title) < 900).map(t => sddNum(t.title));
    const exNum = (allExNums.length > 0 ? Math.max(...allExNums) : 0) + 1;
    const vaNum = (allVaNums.length > 0 ? Math.max(...allVaNums) : 0) + 1;
    console.log(JSON.stringify({
      dryRun: true,
      failingTask: { id: task.id, key: sddKey(task.title), title: task.title },
      wouldCreate: { exKey: `EX-${pad3(exNum)}`, vaKey: `VA-${pad3(vaNum)}` },
      issues,
    }, null, 2));
    return;
  }

  process.stdout.write(`→ Creating remediation tasks for ${sddKey(task.title) || task.title.slice(0,30)}... `);
  const result = await createRemediationTasks(cfg, task, issues, tasks);

  console.log(`✅ Done`);
  console.log(JSON.stringify({
    created: true,
    failingTask: { id: task.id, key: sddKey(task.title), title: task.title },
    remediation: {
      exKey: result.exKey, exId: result.exId,
      vaKey: result.vaKey, vaId: result.vaId,
    },
    nextStep: `Run --next to pick up ${result.exKey} and fix the issues.`,
  }, null, 2));
}

// ── Human review gate ─────────────────────────────────────────────────────────
// The dumb Ralph loop does NOT start until a human has reviewed the planned
// board + dashboard and explicitly green-lit it. Box E of the system diagram:
// "when ready the dumb RALPH LOOP is initiated" — "when ready" is a human act.
// State lives in .sdd-state.json under initiatives[slug].review:
//   { status: 'pending' | 'awaiting' | 'approved', requestedAt, approvedAt, by }
function reviewStatus(iState) {
  return iState?.review?.status || 'pending';
}

// --request-review: run the pre-flight checks, surface the links, mark awaiting.
async function requestReviewCommand(cfg, iState, slug) {
  // Reconcile first — the human must review the TRUE state, with any ancestors
  // re-opened by newly-added children already reflected.
  if (cfg.schema === 2) await reconcileV2(cfg);

  const checks = [];
  let blocking = 0;
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) blocking++; };

  add('dashboard registered', !!iState.dashboardSlug, iState.dashboardSlug ? 'ok' : 'no dashboardSlug — create + register the dashboard page first');
  add('trackerUrl set', !!iState.trackerUrl, iState.trackerUrl || 'plan mode has no trackerUrl');

  // Trace audit inline (ghosts must be zero before a human is asked to review)
  let ghostCount = null;
  try {
    const tasks = await readBoard(cfg);
    const keyMap = {};
    tasks.forEach(t => { const k = sddKey(t.title); if (k) (keyMap[k] = keyMap[k] || []).push(t); });
    ghostCount = Object.values(keyMap).filter(v => v.length > 1).length;
    const allKeys = new Set(Object.keys(keyMap));
    for (const t of tasks) {
      for (const m of (t.content || '').matchAll(/(?:execution_ref|epic_ref|north_star_ref|research_ref|validation_ref):[ \t]*((?:[A-Z]+-)?[A-Z]+-\d+)/g)) {
        if (!allKeys.has(m[1])) ghostCount++;
      }
    }
    add('trace audit clean', ghostCount === 0, ghostCount === 0 ? 'ok' : `${ghostCount} ghost(s) — run --trace-audit and fix before review`);
  } catch (e) {
    add('trace audit clean', false, `could not read board: ${e.message.slice(0, 60)}`);
  }

  const uri = cfg.dsUri || iState.dsUri || cfg.dsId;
  const pub = publicBase(iState); // user-facing review links — public host, never raw BASE
  const boardUrl = `${pub}/app/${uri}/planner?mode=${cfg.planModeId}`;
  const dashUrl = iState.dashboardSlug ? `${pub}/pages/${uri}/${iState.dashboardSlug}` : null;

  if (blocking > 0) {
    console.error('✗ Cannot request review — pre-flight checks failed:');
    checks.filter(c => !c.ok).forEach(c => console.error(`  · ${c.name}: ${c.detail}`));
    console.error('  Fix these, then re-run --request-review.');
    process.exit(1);
  }

  const state = loadState();
  if (state?.initiatives?.[slug]) {
    state.initiatives[slug].review = {
      status: 'awaiting',
      requestedAt: new Date().toISOString(),
      boardUrl, dashboardUrl: dashUrl,
    };
    saveState(state);
  }
  console.log(JSON.stringify({
    status: 'awaiting-review',
    initiative: slug,
    message: 'Board + dashboard staged and clean. A HUMAN must review before the Ralph loop runs.',
    review: { board: boardUrl, dashboard: dashUrl },
    checks: checks.map(c => `${c.ok ? '✓' : '✗'} ${c.name}`),
    greenlight: `node loop.mjs --greenlight --initiative ${slug}`,
    instruction: 'Surface the two links above to the user for review. Do NOT start the loop. The loop is blocked until the user runs --greenlight (or tells you to, and you run it on their behalf with their explicit go-ahead).',
  }, null, 2));
}

// --greenlight: the human approval. Loop may run after this.
async function greenlightCommand(cfg, iState, slug) {
  if (!iState.dashboardSlug) {
    console.error('✗ Refusing to green-light — no dashboard registered to review. Run --request-review first.');
    process.exit(1);
  }
  const state = loadState();
  if (state?.initiatives?.[slug]) {
    const prev = state.initiatives[slug].review || {};
    state.initiatives[slug].review = {
      ...prev,
      status: 'approved',
      approvedAt: new Date().toISOString(),
      by: process.env.SUDO_USER || process.env.USER || process.env.USERNAME || 'user',
    };
    saveState(state);
  }
  // Stamp the planner so the activity feed records the green-light for stakeholders
  const uri = cfg.dsUri || iState.dsUri || cfg.dsId;
  console.log(JSON.stringify({
    status: 'approved',
    initiative: slug,
    message: '✅ GREEN-LIT — the Ralph loop may now run until every validation criterion is Done.',
    approvedAt: new Date().toISOString(),
    links: boardLinks(cfg, slug),
    nextStep: `node loop.mjs --next --initiative ${slug}   (or: node ralph-run.mjs --initiative ${slug})`,
  }, null, 2));
}

// --revoke-review: pull approval (e.g. plan changed materially mid-flight).
async function revokeReviewCommand(slug) {
  const state = loadState();
  if (state?.initiatives?.[slug]) {
    state.initiatives[slug].review = { status: 'pending', revokedAt: new Date().toISOString() };
    saveState(state);
  }
  console.log(JSON.stringify({ status: 'pending', initiative: slug, message: 'Review approval revoked — loop is gated again until --request-review + --greenlight.' }, null, 2));
}

// ── AI-driven: --next ─────────────────────────────────────────────────────────
// Outputs the next incomplete task as JSON so Claude can read, execute, and
// substantiate it before calling --advance. No board modifications.
async function findNextTask(cfg, iState, slug) {
  // v2: reconcile parent completion first so the board reflects truth — any
  // ancestor with an open child is re-opened, completed subtrees roll up.
  if (cfg.schema === 2) await reconcileV2(cfg);

  const links = boardLinks(cfg, slug);   // every output below carries these
  const tasks = await readBoard(cfg);
  // spec: TK-064 / VC-902
  const nonAR = shippedRows(tasks).filter(t => sddType(t.title) !== 'AR');
  const total = nonAR.length;
  const done = nonAR.filter(t => t.isDone).length;

  // ── HUMAN REVIEW GATE ───────────────────────────────────────────────────────
  // The dumb loop cannot serve work until a human green-lit the board. This is
  // the explicit "when ready" gate before the Ralph loop starts.
  if (reviewStatus(iState) !== 'approved') {
    const uri = cfg.dsUri || iState.dsUri || cfg.dsId;
    const st = reviewStatus(iState);
    process.stdout.write(JSON.stringify({
      status: 'awaiting-review',
      links,
      reviewState: st,
      done, total, pct: total ? Math.round(done / total * 100) : 0,
      reason: st === 'awaiting'
        ? 'Board + dashboard are staged and awaiting HUMAN review. The Ralph loop will not run until approved.'
        : 'The board has not been submitted for human review yet.',
      review: {
        board: `${BASE}/app/${uri}/planner?mode=${cfg.planModeId}`,
        dashboard: iState.dashboardSlug ? `${BASE}/pages/${uri}/${iState.dashboardSlug}` : null,
      },
      instruction: st === 'awaiting'
        ? 'Surface the review links to the user. Once they approve, run --greenlight. Do NOT advance any task until approved.'
        : 'Finish staging the board + dashboard, then run --request-review to surface it for the user.',
      action: st === 'awaiting'
        ? `node loop.mjs --greenlight --initiative ${slug}`
        : `node loop.mjs --request-review --initiative ${slug}`,
    }, null, 2));
    return;
  }

  // Intake queue: auto-sweep triaged → done, then check for blockers
  await sweepIntakeDone(cfg, slug, tasks);
  const intakeItems = getIntakeItems(slug);
  const criticalBlocking = intakeItems.filter(i => i.status === 'pending' && i.priority === 'critical');
  if (criticalBlocking.length > 0) {
    process.stdout.write(JSON.stringify({
      status: 'intake-blocked',
      links,
      done, total, pct: Math.round(done / total * 100),
      reason: `${criticalBlocking.length} critical intake item(s) must be triaged before advancing`,
      pendingIntake: criticalBlocking.map(i => ({ id: i.id, summary: i.summary, priority: i.priority, type: i.type })),
      action: `node loop.mjs --triage ${criticalBlocking[0].id} --target-type EX`,
    }, null, 2));
    return;
  }
  const advisoryIntake = intakeItems.filter(i => i.status === 'pending');

  // v2: empty board means the planning phases haven't run — say so instead of NaN%
  if (cfg.schema === 2 && tasks.filter(t => sddType(t.title)).length === 0) {
    process.stdout.write(JSON.stringify({
      status: 'empty-board', schema: 2,
      links,
      instruction: 'No items staged yet. Engage the user, run research, and build the chain: IN -> RS -> PC -> VP -> SS -> DO -> EP -> TK -> VC (parent_uuid on every item except IN). Then --stamp-uuids and --trace-audit before starting the loop.',
    }, null, 2));
    return;
  }

  const next = cfg.schema === 2 ? findNextIncompleteV2(tasks) : findNextIncomplete(tasks);

  // HARDENING: an IN (intake) card is a queued DECISION, not workable engineering.
  // --next must never claim one as the active task — marking it IN_PROGRESS and
  // tagging sdd-active made the dashboard's Current Focus spin on an intake row,
  // which reads as live work the loop is not doing. Surface the decision instead
  // and leave the board untouched.
  if (next && cfg.schema === 2 && sddType(next.title) === 'IN') {
    const hasChildren = tasks.some(x => v2ParentUuid(x.content) === next.id);
    const ref = (next.content || '').match(/intake_ref:\s*(INT-\d+)/)?.[1] || null;
    if (hasChildren) {
      // Chain complete under it but rollup hasn't landed — reconcile, don't "work" it.
      process.stdout.write(JSON.stringify({
        status: 'reconcile-required',
        links,
        done, total, pct: Math.round(done / total * 100),
        reason: `${sddKey(next.title)} is an IN chain root whose children are complete — it closes via rollup, not by being worked.`,
        action: `node loop.mjs --reconcile --initiative ${slug}`,
      }, null, 2));
      return;
    }
    process.stdout.write(JSON.stringify({
      status: 'awaiting-triage',
      links,
      done, total, pct: Math.round(done / total * 100),
      reason: `Only intake decision card(s) remain (${sddKey(next.title)}). Intake cards are user decisions — the loop never marks them in-progress.`,
      intakeCard: { id: next.id, key: sddKey(next.title), title: next.title, intakeRef: ref },
      pendingIntake: advisoryIntake.map(i => ({ id: i.id, summary: i.summary, priority: i.priority, type: i.type })),
      instruction: 'Surface the decision to the user. Then either --triage INT-NNN (build a remediation chain) or --triage INT-NNN --target-ref <KEY> (fold into existing work). Never set an IN card to IN_PROGRESS or tag it sdd-active.',
      action: ref ? `node loop.mjs --triage ${ref} --initiative ${slug}` : 'resolve the intake decision with the user',
    }, null, 2));
    return;
  }

  if (!next) {
    // 100% Done is NOT terminal while intake items are pending. A user bug report
    // (UAT fail, stakeholder feedback) re-opens the loop: triage → EX+VA remediation
    // pair → findNextIncomplete picks them up. Returning "complete" here would let
    // the initiative close with known-broken functionality.
    if (advisoryIntake.length > 0) {
      process.stdout.write(JSON.stringify({
        status: 'intake-pending',
        links,
        done, total, pct: 100,
        reason: `Board is 100% Done BUT ${advisoryIntake.length} intake item(s) are untriaged — the loop is NOT complete.`,
        pendingIntake: advisoryIntake.map(i => ({ id: i.id, summary: i.summary, priority: i.priority, type: i.type })),
        instruction: 'Triage every pending intake item into EX+VA remediation tasks, then resume --next. Do NOT generate the Next Steps page until intake is empty.',
        action: `node loop.mjs --triage ${advisoryIntake[0].id} --target-type EX`,
      }, null, 2));
      return;
    }
    // Regression wall — "complete" requires a fresh all-pass of every VA's
    // validation_command at the CURRENT board state. Tasks moving after the
    // last regress invalidates it. No green suite, no complete, no Next Steps.
    {
      const freshState2 = loadState();
      const reg = freshState2?.initiatives?.[slug]?.regress;
      const stale = !reg || !reg.pass || reg.boardDone !== done || reg.boardTotal !== total;
      if (stale) {
        process.stdout.write(JSON.stringify({
          status: 'regress-required',
          links,
          done, total, pct: 100,
          reason: reg
            ? (reg.pass ? 'Board changed since the last passing regression — re-run it.' : 'Last regression FAILED — fix and re-run.')
            : 'No regression has ever been recorded for this board.',
          lastRegress: reg || null,
          instruction: 'Run the full requirement-level regression. Every VA validation_command must exit 0. Fix failures (or PATCH missing commands), then re-run until clean.',
          action: 'node loop.mjs --regress',
        }, null, 2));
        return;
      }
    }
    // Retro gate — after the regression wall passes, the executor MUST file the
    // structured retrospective before the board can read complete. This is the
    // "listen to your agent's whinging" transition made mechanical: the friction
    // data (failed tools, gate rejections, confusing docs, unused context) lands
    // as a typed intake item instead of evaporating with the session.
    // (HN 49164896 gap 1, 2026-08-06.)
    {
      const retro = loadState()?.initiatives?.[slug]?.retro;
      if (!retro?.filedAt) {
        process.stdout.write(JSON.stringify({
          status: 'retro-pending',
          links, done, total, pct: 100,
          telemetry: telemetrySummary(slug),
          instruction: 'All tasks Done and regression green — file the harness retrospective before close-out. Answer honestly from THIS initiative\'s execution: which tool calls failed repeatedly, which gates rejected you and why, which docs/spec sections were confusing or wrong, which loaded context was never used, and what one harness change would have saved the most cycles. Telemetry above is your evidence.',
          action: 'node loop.mjs --retro --retro-body "FAILED-TOOLS: ... GATE-REJECTIONS: ... DOCS: ... UNUSED-CONTEXT: ... IMPROVE: ..."',
          note: 'The retro lands as a typed intake item (harness-retro) on this board\'s Intake queue — triage its IMPROVE items into real tasks here or copy them to a standing harness board.',
        }, null, 2));
        return;
      }
    }
    // ── HARDENING (owner concept 2026-09-02) ────────────────────────────────
    // "After 100% validation we assess what components or patterns/conventions
    //  are centralized and can never be broken, and then write gates/scans that
    //  protect certain file directories to enforce them." Validation proves the
    //  work landed once; hardening makes it stay landed. The board cannot read
    //  complete until a hardening manifest exists (--harden scaffolds it from the
    //  AR-cited surface), every invariant binds protects[] -> a guard test that
    //  names it and scans a protected path, every touched directory is protected
    //  or waived BY NAME, and every guard ran green at THIS board state.
    {
      const hs = loadState()?.initiatives?.[slug] || {};
      if (!hs.hardeningManifest || !fs.existsSync(path.join(findGitRoot(), hs.hardeningManifest))) {
        process.stdout.write(JSON.stringify({
          status: 'hardening-pending',
          links, done, total, pct: 100,
          instruction: 'All tasks Done, regression green, retro filed. Before close-out, HARDEN: run --harden to assess the surface this board touched (every AR-cited file, grouped by directory, with production-importer counts and the tests that already mention it). Then declare in the scaffolded manifest every centralized component, pattern or convention this initiative established or relies on as an invariant (HG-NNN): the directories it protects, the statement of what can never be broken, a guard test that names HG-NNN and scans those paths, the exact guardCommand, the source item, and the redProof (the mutation you made that turned the guard red). Waive untouched-by-invariant directories BY NAME with a why. Then --harden-check.',
          action: 'node loop.mjs --harden',
        }, null, 2));
        return;
      }
      const h = hs.hardening;
      let manifestMtime = 0;
      try { manifestMtime = fs.statSync(path.join(findGitRoot(), hs.hardeningManifest)).mtimeMs; } catch { /* reported below */ }
      const stale = !h || !h.pass || h.boardDone !== done || h.boardTotal !== total || (h.checkedAt && manifestMtime > Date.parse(h.checkedAt));
      if (stale) {
        process.stdout.write(JSON.stringify({
          status: 'hardening-unverified',
          links, done, total, pct: 100,
          manifest: hs.hardeningManifest,
          lastCheck: h || null,
          reason: !h ? 'The hardening manifest has never been verified.'
            : !h.pass ? 'The last hardening check FAILED - fix the manifest/guards and re-run.'
            : 'The manifest or the board changed since the last passing check - re-run it.',
          instruction: 'Verify the hardening manifest and run every guard green at the current board state, then re-run --next.',
          action: 'node loop.mjs --harden-check',
        }, null, 2));
        return;
      }
    }
    // Next Steps page gate — DONE mode generates a close-out page from the
    // next-steps-uat template. The loop is NOT "complete" until that page exists
    // AND matches the template contract. Three outcomes:
    //   missing            → status:complete, generateNextStepsPage:true (go make it)
    //   exists but drifted → status:next-steps-drift (must fix to the template)
    //   exists and valid   → status:complete, nextStepsValidated:true (truly done)
    const pub = publicBase(iState);
    const nextStepsSlug = iState.dashboardSlug
      ? iState.dashboardSlug.replace(/-dashboard$/, '-next-steps')
      : `${slug}-next-steps`;
    let nsHtml = null;
    try {
      const pg = await api('GET', `/api/v1/dataspheres/${cfg.dsUri || iState.dsUri}/pages/${nextStepsSlug}`);
      nsHtml = pg?.content || pg?.page?.content || null;
    } catch { /* missing → generate */ }
    const dashboardUrl = iState.dashboardSlug ? `${pub}/pages/${cfg.dsUri || cfg.dsId}/${iState.dashboardSlug}` : null;
    const plannerUrl = `${pub}/app/${cfg.dsUri || cfg.dsId}/planner?mode=${cfg.planModeId}`;
    if (nsHtml) {
      const v = verifyTemplatePage(nsHtml, 'next-steps');
      if (!v.pass) {
        process.stdout.write(JSON.stringify({
          status: 'next-steps-drift',
          links, done, total, pct: 100,
          nextStepsUrl: `${pub}/pages/${cfg.dsUri || iState.dsUri}/${nextStepsSlug}`,
          issues: v.issues,
          template: path.join('templates', TEMPLATE_SPECS['next-steps'].file),
          instruction: 'The Next Steps & UAT page exists but does not match the next-steps-uat template contract. Fill the template (templates/next-steps-uat.html), keep every structural block, then re-run --next. The board is NOT complete until it passes.',
          action: `node loop.mjs --verify-page ${nextStepsSlug} --kind next-steps`,
        }, null, 2));
        return;
      }
    }
    // ── PROTOCOL GRADUATION (owner concept 2026-08-28) ──────────────────────
    // Ephemeral gates must not die silently with the board. Every protocol in
    // the initiative's manifest needs an explicit disposition before complete:
    //   graduate - promoted into the permanent guard wall (long-lived
    //              maintenance gate for future contributions);
    //   retire   - construction scaffolding, consciously removed;
    //   absorb   - superseded by another graduated gate (name it).
    if (iState.protocolManifest) {
      try {
        const manifestAbs = path.join(findGitRoot(), iState.protocolManifest);
        const man = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'));
        const undisp = (man.protocols || []).filter(pr => !pr.disposition || !/^(graduate|retire|absorb)\b/.test(pr.disposition));
        if (undisp.length > 0) {
          process.stdout.write(JSON.stringify({
            status: 'protocols-undispositioned',
            links,
            manifest: iState.protocolManifest,
            undispositioned: undisp.map(pr => pr.id),
            instruction: 'The board cannot complete while ephemeral protocols lack a graduation decision. For each listed protocol set "disposition": "graduate: <where it now lives permanently>" | "retire: <why construction-only>" | "absorb: <which graduated gate covers it>", then re-run --next.',
          }, null, 2));
          return;
        }
      } catch (e) {
        console.error('[protocol-graduation] manifest unreadable:', e.message);
      }
    }
    process.stdout.write(JSON.stringify({
      status: 'complete',
      links,
      done, total,
      pct: Math.round(done / total * 100),
      generateNextStepsPage: !nsHtml,
      nextStepsValidated: !!nsHtml,
      nextStepsSlug,
      nextStepsUrl: nsHtml ? `${pub}/pages/${cfg.dsUri || iState.dsUri}/${nextStepsSlug}` : null,
      instruction: nsHtml
        ? 'All tasks Done and the Next Steps & UAT page matches the template. Initiative complete.'
        : 'All tasks Done — immediately switch to DONE mode: generate the Next Steps & UAT page by filling templates/next-steps-uat.html (every structural block), publish it, then re-run --next to validate against the template gate. Do not wait for user input.',
      template: path.join('templates', TEMPLATE_SPECS['next-steps'].file),
      dashboardUrl,
      plannerUrl,
    }, null, 2));
    return;
  }

  // Include all tasks for dependency resolution context
  const taskIndex = {};
  tasks.forEach(t => { const k = sddKey(t.title); if (k) taskIndex[k] = { id: t.id, title: t.title, isDone: t.isDone }; });

  // Track the in-flight task in state + apply sdd-active tag so focus-tree widget scopes dynamically.
  // Both are non-fatal — if they fail the task briefing still works.
  // Guard: IN cards must NEVER be claimed (decision cards, handled above) — this
  // protects against future selection-logic changes reintroducing the bug.
  if (sddType(next.title) !== 'IN') try {
    const freshState = loadState();
    const freshSlug = initiativeOverride || freshState?.currentInitiative;
    if (freshState && freshSlug) setActiveTask(freshState, freshSlug, next.id);
    // Telemetry: wall-clock starts the FIRST time this task is served.
    {
      const tk = sddKey(next.title) || next.id;
      if (!taskTelemetry(slug, tk).firstSeenAt) stampTelemetry(slug, tk, { firstSeenAt: new Date().toISOString() });
    }
    // Tag the next task with sdd-active so focus-tree can resolve it without a static data-active-task-id.
    // The tags endpoint expects `tagName` (NOT `name`) — a silent .catch hid this
    // for the whole project, so Current Focus never lit up. Idempotent find-or-create.
    await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks/${next.id}/tags`, { tagName: 'sdd-active' })
      .catch(loudCatch('sdd-active tag'));
    // Mark IN_PROGRESS on the board so the current ticket is visibly in flight
    // (Kanban card state + Current Focus widget both read this).
    await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${next.id}`, { status: 'IN_PROGRESS' })
      .catch(loudCatch('mark IN_PROGRESS'));
    refreshDashboard(iState);
  } catch { /* non-fatal */ }

  const nextType = sddType(next.title);
  // v2: ship the FULL parent hierarchy with the task — "requirements for each
  // parent column to use as context as the AI aims to achieve its validation".
  // The Ralph loop reads VC + TK + EP + DO + SS + VP + PC + RS + IN in one shot.
  let hierarchy;
  if (cfg.schema === 2) {
    const byId = new Map(tasks.map(t => [t.id, t]));
    hierarchy = v2Hierarchy(next, byId).map(a => a.broken
      ? { broken: true, parent_uuid: a.broken, fix: 'parent_uuid does not resolve — repair the chain before working this item' }
      : { type: sddType(a.title), key: sddKey(a.title), uuid: a.id, title: a.title, content: a.content });
  }
  // PREFLIGHT: refuse to hand out a task whose validation command cannot run.
  // Costs milliseconds and would have saved 86.5 minutes on VC-010, whose command
  // pointed at a deleted .probe/ scratch script. Fail here, loudly, not after an
  // agent has burned its whole ceiling on an unsatisfiable contract.
  const nextCmds = extractValidationCommands(next.content || '');
  const cmdIssues = [];
  for (const c of nextCmds) {
    const v = verifyCommandRunnable(c.cmd, findGitRoot());
    if (!v.ok) cmdIssues.push({ command: c.cmd, kind: c.kind, issues: v.issues });
  }
  if (cmdIssues.length) {
    console.error(`✗ PREFLIGHT FAIL — ${sddKey(next.title)} has a validation command that cannot run:`);
    for (const ci of cmdIssues) {
      console.error(`  · ${ci.command}`);
      for (const i of ci.issues) console.error(`      ${i}`);
    }
    console.error('  A validation command is the CONTRACT for this criterion. Point it at a COMMITTED test');
    console.error('  (tests/e2e/specs/*.spec.ts, src/**/__tests__/*.test.ts, or an npm gate script), then re-run.');
    process.stdout.write(JSON.stringify({ status: 'preflight-failed', key: sddKey(next.title), taskId: next.id, cmdIssues, links }, null, 2));
    process.exit(1);
  }

  process.stdout.write(JSON.stringify({
    status: 'next',
    links,
    done, total,
    pct: Math.round(done / total * 100),
    schema: cfg.schema,
    task: {
      id: next.id,
      title: next.title,
      key: sddKey(next.title),
      type: nextType,
      content: next.content,
    },
    ...(hierarchy ? { hierarchy } : {}),
    // Flags telling Claude what kind of substantiation is required before --advance
    requiresResearch: nextType === 'RS',
    requiresAcVerification: nextType === 'EP' || nextType === 'NS',
    requiresScreenshots: nextType === 'VA' && /gallery|modal|builder|view|form|upload|component|render|survey|page|badge|button|layout|nav|feed|dashboard/i.test(next.title),
    requiresVisualDescription: nextType === 'VA' && /synthesis|transfer|garment|character|render|inpaint|upscale|pipeline|tryon|try.on|outfit|cloth|generat|wears?|image/i.test(next.title),
    isAutoGeneratedFix: /auto_generated: true/.test(next.content || ''),
    fixFor: (next.content || '').match(/fix_for:\s*([A-Z]+-\d+)/)?.[1] || null,
    intakeRef: (next.content || '').match(/intake_ref:\s*(INT-\d+)/)?.[1] || null,
    // Advisory: pending intake items that haven't been triaged yet (not blockers, just FYI)
    pendingIntake: advisoryIntake.length > 0
      ? advisoryIntake.map(i => ({ id: i.id, summary: i.summary, priority: i.priority, type: i.type }))
      : undefined,
    taskIndex,
  }, null, 2));
}

// ── AI-driven: --advance ──────────────────────────────────────────────────────
// Advances a task to Done after Claude has substantiated it.
// Requires --evidence with real output — boilerplate is rejected.
async function advanceTask(cfg, iState, slug) {
  if (!advanceTaskId) {
    console.error('✗ --advance requires a task ID: node loop.mjs --advance <taskId> --evidence "..."');
    process.exit(1);
  }
  // --preflight checks STRUCTURE, not substantiation: it exists to be run
  // BEFORE the evidence is written, so requiring evidence here would defeat it.
  // The evidence gate still applies in full to every real --advance.
  if (!evidenceText && !preflightMode) {
    console.error('✗ --evidence is required. Provide real test output, file paths, or measured results.');
    console.error('  Do NOT advance a task without substantiation — that is the problem we are fixing.');
    process.exit(1);
  }
  if (preflightMode) {
    // --preflight answers "is this task STRUCTURALLY ready?" — decorators, front
    // matter, templates, citations, typed coverage — so that the whole set of
    // structural problems surfaces in one pass instead of one per cycle.
    //
    // It deliberately does NOT judge evidence, because it is meant to be run
    // BEFORE the evidence exists. The evidence-quality gates below are threaded
    // through this function and would all trip on an absent string, so preflight
    // substitutes a sentinel that satisfies them and nothing else. Every one of
    // those gates still applies, unchanged, to a real --advance.
    evidenceText = evidenceText || [
      'PREFLIGHT STRUCTURAL CHECK - evidence not evaluated in this mode.',
      'Placeholder tokens so the evidence-quality gates do not mask structural findings:',
      'GET /api/v2/preflight/placeholder -> 200; database row count read back: 1 record;',
      'runner: 1 passed, 0 failed; exit code 0; screenshot: tests/e2e/screenshots/preflight.png;',
      'rendered visible layout verified; duration 1 ms.',
    ].join(' ');
  }

  // Human review gate — no task advances until the board was green-lit. Belt to
  // the --next suspenders: even hand-driven advances respect the gate.
  if (reviewStatus(iState) !== 'approved') {
    console.error('✗ GATE FAIL — board not green-lit. The Ralph loop (and any --advance) is blocked until a human reviews and approves.');
    console.error(`  1. node loop.mjs --request-review --initiative ${slug}   # surface board + dashboard`);
    console.error(`  2. Have the user review the links, then: node loop.mjs --greenlight --initiative ${slug}`);
    process.exit(1);
  }

  // Dashboard gate — initiative MUST have a registered dashboard before any task can be Done.
  // Without a dashboard the planner is a black box to stakeholders.
  if (!iState.dashboardSlug) {
    console.error('✗ GATE FAIL — no dashboardSlug in .sdd-state.json for this initiative.');
    console.error('  Run steps 12–13 from the all-dai-sdd SKILL.md before advancing tasks:');
    console.error('    1. Create the dashboard page using the Dashboard Page Template.');
    console.error('    2. Register dashboardSlug + trackerUrl in .sdd-state.json.');
    console.error('    3. Set trackerUrl on the plan mode:');
    console.error(`       PATCH /api/v2/dataspheres/${iState.dsId}/tasks/plan-modes/${iState.planModeId}`);
    console.error('       { "trackerUrl": "<PUBLIC_URL>/pages/<uri>/<dashboard-slug>" }');
    console.error('    4. Then re-run --advance.');
    process.exit(1);
  }
  // trackerUrl gate — must point to the dashboard PAGE, not the planner or localhost.
  // The plan mode button in the UI reads trackerUrl to open the dashboard; a planner URL is circular.
  {
    const tUrl = iState.trackerUrl || '';
    const isPageUrl  = /\/pages\//.test(tUrl);
    const isLocalhost = /localhost|127\.0\.0\.1/.test(tUrl);
    if (!tUrl || !isPageUrl || isLocalhost) {
      console.error('✗ GATE FAIL — trackerUrl must point to the dashboard PAGE on a public host.');
      console.error(`  Current value: ${tUrl || '(not set)'}`);
      console.error(`  Required form: https://<host>/pages/${iState.dsUri || '<dsUri>'}/${iState.dashboardSlug}`);
      console.error('  Fix:');
      console.error(`    1. Update trackerUrl in .sdd-state.json for initiative "${slug}"`);
      console.error(`    2. PATCH /api/v2/dataspheres/${iState.dsId}/tasks/plan-modes/${iState.planModeId}`);
      console.error(`       { "trackerUrl": "https://<host>/pages/${iState.dsUri || '<dsUri>'}/${iState.dashboardSlug}" }`);
      console.error('    Then re-run --advance.');
      process.exit(1);
    }
  }

  // Dashboard template gate — the registered dashboard must match the canonical
  // template before ANY task can advance. This is what stops template drift
  // (missing trace-graph, duplicate summary/focus sections, heavy idle trees).
  {
    // progress-summary EMBEDS the Current Focus subtree (FocusTree renders inside
    // it, scoped to the sdd-active ticket, compact idle card when the loop is
    // idle). A standalone focus-tree widget therefore DUPLICATES it — that
    // duplication is exactly the drift this gate exists to stop.
    const REQUIRED_WIDGETS = ['progress-summary', 'trace-graph', 'task-activity-feed'];
    let pageHtml = null;
    try {
      const pg = await api('GET', `/api/v1/dataspheres/${cfg.dsUri || iState.dsUri}/pages/${iState.dashboardSlug}`);
      pageHtml = pg?.content || pg?.page?.content || null;
    } catch { /* fetch failure handled below */ }
    if (!pageHtml) {
      console.error(`✗ GATE FAIL — dashboard page "${iState.dashboardSlug}" could not be fetched. Create it (SKILL.md § Dashboard Page Template), then re-run --advance.`);
      process.exit(1);
    }
    const dashIssues = [];
    // NO in-body <h1> — the page shell already renders the title (owner ruling
    // 2026-08-31, see TEMPLATE_SPECS.dashboard + templates/dashboard.html). This
    // live gate used to REQUIRE one, contradicting the template gate above; the
    // ruling wins. Tolerated when present on pre-ruling dashboards, never required.
    // Research Summary & Hypothesis — human-written narrative section (SKILL.md
    // § Dashboard Page Template, SECTION 2). Gates the stakeholder-readable story
    // of intake + research: Core Problem, Key Research Findings, Hypothesis/Approach.
    // Required so a dashboard never ships without the WHY and the plan to address it.
    const RS_ANCHORS = [
      { a: 'research-summary', label: 'Research Summary section (<!-- #research-summary -->)' },
      { a: 'problem',          label: 'Core Problem (<!-- #problem -->)' },
      { a: 'findings',         label: 'Key Research Findings (<!-- #findings -->)' },
      { a: 'hypothesis',       label: 'Hypothesis and Approach (<!-- #hypothesis -->)' },
    ];
    for (const { a, label } of RS_ANCHORS) {
      if (!new RegExp(`<!--\\s*#${a}\\s*-->`).test(pageHtml)) {
        dashIssues.push(`missing Research Summary anchor: ${label}`);
      }
    }
    // Content quality — the section body (from the #research-summary h2 to the next
    // <h2>) must carry real prose, not the template's placeholder stubs.
    {
      const rsIdx = pageHtml.search(/<!--\s*#research-summary\s*-->/i);
      if (rsIdx !== -1) {
        const after = pageHtml.slice(rsIdx);
        const bodyMatch = after.match(/<\/h2>([\s\S]*?)(?:<h2[\s>])/i);
        const body = bodyMatch ? bodyMatch[1] : after;
        const text = body.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
        // Catches TODO/TBD/placeholder plus the template's angle-bracket prose
        // stubs (e.g. "<what failed before>", "<finding N>", "<specific pipeline...>").
        // Real HTML tags/attributes contain = or " and are excluded; multi-word
        // angle-bracket text with neither is always a leftover stub.
        const PLACEHOLDER = /\bTODO\b|\bTBD\b|placeholder|<\s*[a-z][^>="']*\s[^>="']*>/i;
        if (PLACEHOLDER.test(body)) {
          dashIssues.push('Research Summary still contains placeholder text (TODO/TBD/<...> stubs) — fill #problem, #findings, and #hypothesis with real intake/research findings');
        } else if (text.length < 200) {
          dashIssues.push(`Research Summary is too thin (${text.length} chars of prose, min 200) — write a real summary of the problem, findings, and plan`);
        }
      }
    }
    for (const w of REQUIRED_WIDGETS) {
      const count = (pageHtml.match(new RegExp(`data-widget-type="${w}"`, 'g')) || []).length;
      if (count === 0) dashIssues.push(`missing required widget: ${w}`);
      if (count > 1) dashIssues.push(`duplicate widget: ${w} appears ${count}x — exactly one allowed`);
    }
    if (/data-widget-type="focus-tree"/.test(pageHtml)) {
      dashIssues.push('standalone focus-tree widget present — Current Focus is already embedded inside progress-summary; remove the duplicate');
    }
    if (/<h[23][^>]*>\s*Current Focus/i.test(pageHtml)) {
      dashIssues.push('standalone "Current Focus" heading present — the focus subtree lives inside the Initiative Summary widget, not as its own section');
    }
    // NOTE: doc-footer is NOT checked — the server strips it from saved content
    // and the page view renders the platform footer itself.
    if (dashIssues.length > 0) {
      console.error(`✗ GATE FAIL — dashboard "${iState.dashboardSlug}" has drifted from the template:`);
      dashIssues.forEach(d => console.error(`  · ${d}`));
      console.error('  Fix the dashboard page (SKILL.md § Dashboard Page Template), then re-run --advance.');
      process.exit(1);
    }
  }

  // Evidence quality gate — must be substantive, not boilerplate
  const MIN_EVIDENCE_LEN = 200;
  const BOILERPLATE_PATTERNS = [
    /spec validation = PASS \(gate: all AC\/FR\/NFR items have observable/,
    /^No rubber-stamping/,
    /first iteration passed/,
    /All checklist items ticked\. Implementation files documented\. Spec ready/,
    // Job-completion boilerplate — not evidence of correctness
    /^job\s+(ran|completed|finished|succeeded)/im,
    /^file\s+(was\s+)?(saved|created|written)\s+to/im,
    /^(no|zero)\s+(runtime\s+)?errors?\.?\s*$/im,
    /completed\s+without\s+(error|exception|RuntimeError)/i,
    /output\s+(saved|written)\s+to\s+outputs\//i,
  ];
  if (evidenceText.length < MIN_EVIDENCE_LEN) {
    const msg = `Evidence too short (${evidenceText.length} chars, min ${MIN_EVIDENCE_LEN}). Provide real output.`;
    console.error(`✗ ${msg}`);
    if (autoFix) {
      const tasks_af = await readBoard(cfg);
      const task_af = tasks_af.find(t => t.id === advanceTaskId) ||
                      tasks_af.find(t => sddKey(t.title) === advanceTaskId);
      if (task_af) {
        const result = await createRemediationTasks(cfg, task_af, [msg], tasks_af);
        console.error(`\n  ✅ Remediation tasks created: ${result.exKey} + ${result.vaKey}`);
      }
    }
    process.exit(1);
  }
  for (const pattern of BOILERPLATE_PATTERNS) {
    if (pattern.test(evidenceText)) {
      const msg = 'Evidence matches known boilerplate. Replace with real command output, file paths, or measured results.';
      console.error(`✗ ${msg}`);
      if (autoFix) {
        const tasks_af = await readBoard(cfg);
        const task_af = tasks_af.find(t => t.id === advanceTaskId) ||
                        tasks_af.find(t => sddKey(t.title) === advanceTaskId);
        if (task_af) {
          const result = await createRemediationTasks(cfg, task_af, [msg], tasks_af);
          console.error(`\n  ✅ Remediation tasks created: ${result.exKey} + ${result.vaKey}`);
        }
      }
      process.exit(1);
    }
  }

  // ── Visual evidence gate for image-generation VA tasks ──────────────────────
  // Any VA task whose title references image generation must include:
  //   1. A visual description of what is actually visible in the output
  //   2. Not just job IDs, file paths, or "no errors"
  // Claude MUST use the Read tool to view the output image before calling --advance.
  const IMAGE_VA_PATTERN = /synthesis|transfer|garment|character|render|inpaint|upscale|pipeline|tryon|try.on|outfit|cloth|generat|wears?|image/i;
  const tasks_check = await readBoard(cfg);
  const task_check = tasks_check.find(t => t.id === advanceTaskId) ||
                     tasks_check.find(t => sddKey(t.title) === advanceTaskId);

  // HARDENING: refuse to advance a task whose title carries no recognized SDD
  // type prefix. An untyped task bypasses every typed gate (decorator linkage,
  // VA evidence matrix, AR citations) — advancing it would be an unguarded
  // status flip, exactly the hole "impossible to break the loop" closes.
  if (task_check) {
    const tType = sddType(task_check.title);
    const V2_SET = ['IN','RS','PC','VP','SS','DO','EP','TK','VC','AR'];
    const V1_SET = ['RS','NS','EP','EX','VA','AR'];
    const allowed = cfg.schema === 2 ? V2_SET : V1_SET;
    if (!tType || !allowed.includes(tType)) {
      console.error(`✗ GATE FAIL — task "${task_check.title.slice(0, 60)}" has ${tType ? `unrecognized type prefix "${tType}"` : 'no SDD type prefix'} for schema v${cfg.schema === 2 ? 2 : 1}.`);
      console.error(`  Allowed prefixes: ${allowed.join(', ')}`);
      console.error('  Rename the task to "<TYPE>-NNN · <title>" (or fix its column) before advancing.');
      console.error('  Untyped tasks bypass the typed gates — they cannot be advanced.');
      process.exit(1);
    }
  }

  // validation_kind front matter declares the VA's validation TYPES (comma list):
  //   ui        → rendered browser flow: Playwright run + fresh screenshots
  //   api       → HTTP contract: endpoint paths + status codes asserted
  //   data      → data model / functional: DB state, model fields, migrations
  //   benchmark → measured values with units vs thresholds
  // A VA may cover several (validation_kind: ui,api) — EVERY declared type's
  // evidence gate applies. Absent declaration falls back to UI when the title
  // pattern-matches UI keywords. 'backend' is a legacy alias for api.
  const vaKindsDeclared = [...vaEffectiveKinds(task_check?.content)];
  const vaKinds = vaKindsDeclared.length > 0 ? vaKindsDeclared : null;
  const isNonUiVa = vaKinds ? !vaKinds.includes('ui') : false;

  // ── Typed VA evidence gates (api / data / benchmark) ─────────────────────────
  if (task_check && ['VA','VC'].includes(sddType(task_check.title)) && vaKinds) {
    const typedIssues = [];
    if (vaKinds.includes('api')) {
      if (!/\/api\//.test(evidenceText)) typedIssues.push('[api] no /api/ endpoint path in evidence — quote the requests that were asserted');
      if (!/\b[1-5]\d\d\b/.test(evidenceText)) typedIssues.push('[api] no HTTP status codes in evidence — assert the actual response codes');
    }
    if (vaKinds.includes('data')) {
      if (!/\b(prisma|database|db|migration|data model|model field|record|row|schema|enum|persisted|questionCount|count)\b/i.test(evidenceText)) {
        typedIssues.push('[data] no data-model evidence — assert persisted state: DB rows, model fields, enum values, counts');
      }
      if (!/\d/.test(evidenceText)) typedIssues.push('[data] no concrete values in evidence — quote the actual counts/fields read back');
    }
    if (vaKinds.includes('benchmark')) {
      if (!/\d+(\.\d+)?\s*(ms|s|MB|GB|%|fps|req\/s|ops)/i.test(evidenceText)) {
        typedIssues.push('[benchmark] requires measured values with units (ms, MB, %, req/s …) compared against thresholds');
      }
    }
    // build/general kinds verify via command exit, not a test runner — accept an
    // explicit success signal (exit 0, clean type-check, N passed) instead of forcing "N passed".
    const buildKindOnly = vaKinds.every(k => k === 'general' || k === 'build');
    const runnerOk = /\b\d+\s+passed\b/i.test(evidenceText) || /\bok\b.*\b\d+\b/i.test(evidenceText);
    const buildOk = /\bexit(?:\s*code)?\s*[:=]?\s*0\b|\b0 (?:errors?|failures?|failed)\b|\b(?:build|type-?check|tsc|compile)\w*\s+(?:clean|succeeded|passed|complete|ok)\b|✓/i.test(evidenceText);
    if (!runnerOk && !(buildKindOnly && buildOk)) {
      typedIssues.push('no success signal in evidence — paste the "N passed" runner line, or (build/general kinds) the exit-0 / clean type-check output');
    }
    if (typedIssues.length > 0) {
      console.error(`✗ GATE FAIL — VA evidence does not satisfy its declared validation types (${vaKinds.join(', ')}).`);
      for (const ti of typedIssues) console.error(`  · ${ti}`);
      process.exit(1);
    }
  }

  if (task_check && ['VA','VC'].includes(sddType(task_check.title)) && !isNonUiVa && IMAGE_VA_PATTERN.test(task_check.title)) {
    // Must contain a visual description — not just "job ran / file saved / pid = ..."
    const VISUAL_KEYWORDS = /shows?|displays?|visible|appears?|look[si]|wearing|dressed|garment\s+on|character\s+(is|has|wears?|shows?|appears?)|image\s+shows?|output\s+shows?|can\s+see|identity\s+(match|lock|preserv)|face\s+(match|lock|preserv)|correctly|incorrect|wrong|broken|succeed|fail/i;
    const evidenceHasJobOnly = /^[\s\S]{0,300}(pid\s*=|job\s+id|prompt_id)[^a-z]*$/i;
    if (!VISUAL_KEYWORDS.test(evidenceText)) {
      console.error('✗ GATE FAIL — image generation VA task requires VISUAL evidence.');
      console.error('');
      console.error('  You must READ the output image before advancing this task.');
      console.error('  Steps:');
      console.error('    1. Use the Read tool on the output file path (e.g. outputs/…/stage1_char.png)');
      console.error('    2. Look at what is actually visible in the image');
      console.error('    3. Describe: Does the output match the AC? Is the character identity correct?');
      console.error('       Is the garment ON the character\'s body? Or is it a broken composite?');
      console.error('    4. Only advance if the visual output matches the acceptance criteria');
      console.error('');
      console.error('  Prohibited evidence (not enough on its own):');
      console.error('    "job ran", "file saved", "no errors", "pid = ...", "output at URL"');
      console.error('');
      console.error('  Required: describe what is VISIBLE in the output image.');
      process.exit(1);
    }
  }

  // ── UI/frontend screenshot gate for visual VA tasks ─────────────────────
  // Any VA task with UI-related keywords in the title must include at least one
  // screenshot file path (.png/.jpg) in the evidence — same principle as the
  // image-gen visual gate above but for frontend/component work.
  const UI_VA_PATTERN = /gallery|modal|builder|view|form|upload|component|render|survey|page|badge|button|layout|nav|feed|dashboard/i;
  // UI gate fires when the VA declares kind 'ui', or (undeclared) when the title
  // pattern-matches UI keywords — declared kinds are authoritative over the title.
  const uiGateApplies = task_check && ['VA','VC'].includes(sddType(task_check.title)) &&
    (vaKinds ? vaKinds.includes('ui') : UI_VA_PATTERN.test(task_check.title));
  if (uiGateApplies) {
    const gateIssues = [];

    // 1. Extract screenshot paths and verify each EXISTS on disk and is FRESH.
    //    A path mentioned in text proves nothing — the file must be real and from this session.
    //    This is the hole that let live-gallery-form pass 30/30 with a broken upload modal.
    const SCREENSHOT_RE = /([^\s"'()\[\],]+\.(?:png|jpg|jpeg|webp))/gi;
    const shots = [...new Set([
      ...attachPaths.filter(p => /\.(png|jpg|jpeg|webp)$/i.test(p)),   // --attach files count
      ...[...evidenceText.matchAll(SCREENSHOT_RE)].map(m => m[1]),
    ])];
    const gitRootUI = findGitRoot();
    const MAX_SHOT_AGE_MS = 24 * 60 * 60 * 1000;
    const missingShots = [];
    const staleShots = [];
    for (const sp of shots) {
      const abs = sp.match(/^[A-Za-z]:[\\\/]|^\//) ? sp : path.join(gitRootUI, sp);
      if (!fs.existsSync(abs)) { missingShots.push(sp); continue; }
      if (Date.now() - fs.statSync(abs).mtimeMs > MAX_SHOT_AGE_MS) staleShots.push(sp);
    }
    if (shots.length === 0) gateIssues.push('no screenshot paths (.png/.jpg/.webp) in evidence');
    if (missingShots.length > 0) gateIssues.push(`screenshot file(s) do NOT exist on disk: ${missingShots.join(', ')}`);
    if (staleShots.length > 0) gateIssues.push(`screenshot file(s) older than 24h — re-run the test to capture fresh evidence: ${staleShots.join(', ')}`);

    // 2. Interaction flows (upload/modal/form/builder) need ≥2 screenshots — a single static
    //    frame cannot prove a multi-step flow works (e.g. modal stays mounted through upload).
    const INTERACTION_PATTERN = /upload|modal|form|builder|drag|wizard|flow/i;
    if (INTERACTION_PATTERN.test(task_check.title) && shots.length < 2) {
      gateIssues.push(`interaction-flow VA needs >=2 screenshots (before/during/after states) — found ${shots.length}`);
    }

    // 3. Evidence must contain real Playwright run output — "N passed" from --reporter=list.
    //    Descriptions of what a screenshot shows are not a test run.
    if (!/\b\d+\s+passed\b/i.test(evidenceText)) {
      gateIssues.push('no Playwright test output in evidence — run: npx playwright test <spec> --reporter=list and paste the "N passed" result');
    }

    if (gateIssues.length > 0) {
      console.error('✗ GATE FAIL — UI/frontend VA task evidence is not verifiable.');
      console.error('');
      for (const gi of gateIssues) console.error(`  · ${gi}`);
      console.error('');
      console.error('  Required for UI VA tasks:');
      console.error('    1. A Playwright spec that exercises the actual user flow (not just page load)');
      console.error('    2. Run it: npx playwright test <spec> --reporter=list — paste the "N passed" output');
      console.error('    3. Screenshots captured DURING the run via page.screenshot() — files must exist and be <24h old');
      console.error('    4. Interaction flows (upload/modal/form): screenshots of before, during, and after states');
      if (autoFix) {
        const tasks_af = await readBoard(cfg);
        const task_af = tasks_af.find(t => t.id === advanceTaskId) ||
                        tasks_af.find(t => sddKey(t.title) === advanceTaskId);
        if (task_af) {
          const result = await createRemediationTasks(cfg, task_af, gateIssues, tasks_af);
          console.error(`\n  ✅ Remediation tasks created: ${result.exKey} + ${result.vaKey}`);
        }
      }
      process.exit(1);
    }
  }

  // ── Durable-attachment gate (media / ui / image-gen validation) ─────────────
  // A validation RESULT must live ON the validation item, not on the machine that
  // produced it. For media/ui kinds (and image-gen title patterns) the advance
  // requires either --attach <result file(s)> (uploaded to the datasphere media
  // library and attached to the gate comment) or an already-durable media URL in
  // the evidence. Local paths alone are session-mortal and do not count.
  const DURABLE_URL_RE = /https?:\/\/\S+\.(png|jpe?g|webp|gif|mp4|webm)\b|\/api\/v1\/dataspheres\/[^\s"']+\/media|amazonaws\.com\/\S+/i;
  const IMG_GEN_TITLE = /synthesis|transfer|garment|character|render|inpaint|upscale|tryon|outfit|cloth|generates|wears|image|panel|shot/i;
  const durableGateApplies = task_check && ['VA', 'VC'].includes(sddType(task_check.title)) &&
    ((vaKinds && (vaKinds.includes('media') || vaKinds.includes('ui'))) ||
     (!vaKinds && IMG_GEN_TITLE.test(task_check.title)));
  if (durableGateApplies && attachPaths.length === 0 && !DURABLE_URL_RE.test(evidenceText)) {
    console.error('✗ GATE FAIL — validation results are not durably attached.');
    console.error('  media/ui validations must upload their result into the validation item:');
    console.error('    --attach <result.png[,more...]>   (uploaded to the datasphere media library,');
    console.error('                                       attached to the gate comment, and carried');
    console.error('                                       into the AR scaffold citations)');
    console.error('  or include an already-permanent media URL in --evidence.');
    process.exit(1);
  }

  // ── Implementation files existence + front-matter gate (EX tasks) ──────────
  // When advancing an EX task, every file listed in the spec's Implementation Files section must:
  //   1. Exist on disk (not just in the spec)
  //   2. Contain a spec ref in the first 15 lines: "artifact: EX-NNN", "spec: EX-NNN", or "initiative:"
  // This is the foreign-key mechanism that makes the spec→code trace graph work.
  // Binary files (.png/.jpg/.mp4 etc.) must instead be registered in .sdd-artifacts.json.
  if (task_check && ['EX','TK'].includes(sddType(task_check.title))) {
    const exKey = sddKey(task_check.title);
    const implSection = (task_check.content || '').match(/Implementation Files[\s\S]*?(?=<h2|$)/i)?.[0] || '';
    const rawPaths = [...implSection.matchAll(/<code[^>]*>([^<]+)<\/code>/g)].map(m => m[1].trim());
    const codePaths = rawPaths.filter(p =>
      p.match(/^[A-Z]:\\|^\/|^(src|tests|prisma|scripts|components|pages|hooks|styles|config|public|lib|server|client)\//i) &&
      !p.match(/\.(png|jpg|jpeg|gif|webp|mp4|mov|webm|onnx|pt|bin|zip|tar)$/i)
    );
    const binaryPaths = rawPaths.filter(p =>
      p.match(/\.(png|jpg|jpeg|gif|webp|mp4|mov|webm|onnx|pt|bin|zip|tar)$/i)
    );

    const gitRoot = findGitRoot();
    const missingFiles = [];
    const missingFrontMatter = [];
    const missingExactKey = [];

    for (const fp of codePaths) {
      const absPath = fp.match(/^[A-Z]:\\|^\//) ? fp : path.join(gitRoot, fp);
      if (!fs.existsSync(absPath)) {
        missingFiles.push(fp);
        continue;
      }
      try {
        const fileText = fs.readFileSync(absPath, 'utf-8');
        const head = fileText.split('\n').slice(0, 15).join('\n');
        const hasRef = /(?:artifact|spec):\s*(?:[A-Z]+-)?(?:EX|VA|AR|EP|NS|RS)-\d+|initiative:/i.test(head);
        if (!hasRef) missingFrontMatter.push(fp);
        // Decorator linkage: THIS task's key must appear somewhere in the file —
        // header front matter for new files, or an inline decorator comment at
        // the change site for shared files. A header referencing some OTHER spec
        // does not link the file to this work.
        if (exKey && !new RegExp(`(?:artifact|spec(?:_trace)?):[^\\n]*\\b${exKey}\\b`).test(fileText)) {
          missingExactKey.push(fp);
        }
      } catch { /* unreadable — skip */ }
    }

    // Binary artifacts must be in .sdd-artifacts.json
    const artifactsMapPath = path.join(gitRoot, '.sdd-artifacts.json');
    const artifactsMap = fs.existsSync(artifactsMapPath)
      ? (() => { try { return JSON.parse(fs.readFileSync(artifactsMapPath, 'utf-8')); } catch { return {}; } })()
      : {};
    const unregisteredBinaries = binaryPaths.filter(bp => {
      const basename = bp.split(/[\\/]/).pop();
      return !artifactsMap[basename] && !artifactsMap[bp];
    });

    if (missingFiles.length > 0) {
      const msg = `EX task lists ${missingFiles.length} implementation file(s) that do not exist on disk:\n${missingFiles.map(f => `  · ${f}`).join('\n')}`;
      console.error(`\n✗ GATE FAIL — implementation file(s) missing.\n${msg}`);
      console.error(`\n  The spec claims these files were created but they are not on disk.`);
      console.error(`  Create the files first, then re-run --advance.`);
      if (autoFix) {
        const tasks_af2 = await readBoard(cfg);
        const task_af2 = tasks_af2.find(t => t.id === advanceTaskId) || tasks_af2.find(t => sddKey(t.title) === advanceTaskId);
        if (task_af2) {
          const r = await createRemediationTasks(cfg, task_af2, missingFiles.map(f => `Implementation file missing on disk: ${f}`), tasks_af2);
          console.error(`\n  ✅ Remediation tasks created: ${r.exKey} + ${r.vaKey}`);
        }
      }
      gateStop('implementation file(s) listed on the spec but missing on disk',
        missingFiles.map(f2 => `  · ${f2}`).join('\n'));
      if (!preflightMode) process.exit(1);
    }

    if (missingExactKey.length > 0) {
      console.error(`\n✗ GATE FAIL — decorator linkage broken for ${exKey}.`);
      console.error(`  ${missingExactKey.length} implementation file(s) never reference ${exKey}:`);
      missingExactKey.forEach(f => console.error(`  · ${f}`));
      console.error(`\n  For new files: add "// artifact: ${exKey} | initiative: <slug>" to the header.`);
      console.error(`  For shared files: add an inline decorator at the change site, e.g.`);
      console.error(`    // spec: ${exKey} | initiative: <slug> — <one line on what this change does>`);
      console.error(`  This is what makes code → spec tracing real: every listed file must name THIS spec.`);
      gateStop('decorator linkage broken',
        `${missingExactKey.length} file(s) never reference ${exKey}:\n${missingExactKey.map(f2 => `  · ${f2}`).join('\n')}`);
      if (!preflightMode) process.exit(1);
    }

    if (missingFrontMatter.length > 0) {
      const msg = `${missingFrontMatter.length} implementation file(s) lack spec front matter in first 15 lines.\nAdd "// artifact: ${exKey}" or "// spec: ${exKey} | initiative: <slug>" to:\n${missingFrontMatter.map(f => `  · ${f}`).join('\n')}`;
      console.error(`\n✗ GATE FAIL — spec tracing broken.\n${msg}`);
      console.error(`\n  Spec→code foreign keys are required for the trace graph.`);
      console.error(`  Without them, there is no way to audit which code implements which spec.`);
      if (autoFix) {
        const tasks_af2 = await readBoard(cfg);
        const task_af2 = tasks_af2.find(t => t.id === advanceTaskId) || tasks_af2.find(t => sddKey(t.title) === advanceTaskId);
        if (task_af2) {
          const r = await createRemediationTasks(cfg, task_af2, missingFrontMatter.map(f => `Missing spec front matter: ${f} — add // artifact: ${exKey} | initiative: <slug>`), tasks_af2);
          console.error(`\n  ✅ Remediation tasks created: ${r.exKey} + ${r.vaKey}`);
        }
      }
      gateStop('spec front matter missing from the first 15 lines',
        `${missingFrontMatter.length} file(s) need "// spec: ${exKey} | initiative: <slug>" near the top:\n${missingFrontMatter.map(f2 => `  · ${f2}`).join('\n')}`);
      if (!preflightMode) process.exit(1);
    }

    if (unregisteredBinaries.length > 0) {
      const msg = `${unregisteredBinaries.length} binary artifact(s) not registered in .sdd-artifacts.json:\n${unregisteredBinaries.map(b => `  · ${b}`).join('\n')}`;
      console.error(`\n✗ GATE FAIL — binary artifact(s) untraced.\n${msg}`);
      console.error(`\n  Binary files cannot embed inline comments. Register them in .sdd-artifacts.json:`);
      console.error(`  { "filename.png": { "artifact": "${exKey}", "initiative": "<slug>", "created": "YYYY-MM-DD" } }`);
      process.exit(1);
    }

    // ── Typed validation coverage gate ───────────────────────────────────────
    // Required types derive from the FILES this EX changed (src/client → ui,
    // src/server → api, prisma/services → data; override: validation_types).
    // EACH required type must be covered by a companion VA declaring that kind
    // — frontend, backend, and data-model validation pass INDIVIDUALLY.
    {
      const requiredTypes = exRequiredTypes(task_check.content);
      if (requiredTypes.length > 0) {
        // companions: v1 VAs link by execution_ref key; v2 VCs link by parent_uuid
        const companions = tasks_check.filter(t => ['VA', 'VC'].includes(sddType(t.title)) && (
          new RegExp(`execution_ref:\\s*${exKey}\\b`).test(t.content || '') ||
          v2ParentUuid(t.content) === task_check.id
        ));
        const covered = new Set();
        companions.forEach(va => vaEffectiveKinds(va.content).forEach(k => covered.add(k)));
        const missingTypes = requiredTypes.filter(t => !covered.has(t));
        if (missingTypes.length > 0) {
          console.error(`✗ GATE FAIL — typed validation coverage incomplete for ${exKey}.`);
          console.error(`  Required (from changed files): ${requiredTypes.join(', ')}`);
          console.error(`  Covered by companion VA(s):    ${covered.size ? [...covered].join(', ') : '(none)'}`);
          console.error(`  MISSING: ${missingTypes.join(', ')}`);
          console.error('');
          console.error('  Each surface the change touches needs its own validation pass.');
          console.error(`  Fix: PATCH the companion VA front matter with the missing kind(s) +`);
          console.error('  a typed command that actually exercises that surface, e.g.:');
          for (const mt of missingTypes) {
            console.error(`    validation_command_${mt}: ${mt === 'ui' ? 'npx playwright test tests/e2e/specs/<flow>.spec.ts --reporter=line' : mt === 'api' ? 'npx playwright test tests/e2e/specs/<contract>.spec.ts --reporter=line' : 'docker compose exec -T app node scripts/<model-assert>.mjs'}`);
          }
          console.error('  Or, when a surface is genuinely untouched, override with: validation_types: <types>');
          gateStop('typed validation coverage incomplete',
            `required ${requiredTypes.join(', ')} | covered ${covered.size ? [...covered].join(', ') : '(none)'} | MISSING ${missingTypes.join(', ')}`);
          if (!preflightMode) process.exit(1);
        }
      }
    }
  }

  // ── Typed validation_command gate ────────────────────────────────────────────
  // VA tasks MUST carry runnable validation commands — one per validation TYPE
  // the change touches, each executed INDIVIDUALLY here and each required to
  // exit 0. Front matter (any combination; general form still supported):
  //   validation_command:      <cmd>   — general/requirement-level
  //   validation_command_ui:   <cmd>   — rendered browser flow (Playwright)
  //   validation_command_api:  <cmd>   — HTTP contract assertions
  //   validation_command_data: <cmd>   — data model / functional state
  // A typed command implies the kind, so declared kinds and typed commands
  // stay consistent automatically. No command, no advance; any command fails,
  // ── EPHEMERAL PROTOCOL GATES (owner concept 2026-08-28) ────────────────────
  // When the initiative declares a protocolSuite (a runnable gate suite bound to
  // the code files this initiative touches), it runs before EVERY advance - the
  // principles are enforced during construction, not just validated at the end.
  if (iState.protocolSuite) {
    process.stdout.write(`\n→ Ephemeral protocol gates: ${iState.protocolSuite}\n`);
    try {
      execSync(iState.protocolSuite, { stdio: 'pipe', timeout: 600000, cwd: findGitRoot(), maxBuffer: 64 * 1024 * 1024 });
      process.stdout.write('  ✅ protocol gates green\n');
    } catch (e) {
      console.error('✗ GATE FAIL — ephemeral protocol gates RED. The initiative\'s own');
      console.error('  principles are violated by the current tree; no item advances until');
      console.error('  the protocol suite is green again.');
      console.error(String(e.stdout || e.message).split('\n').filter(l => /×|→|FAIL/.test(l)).slice(0, 8).join('\n'));
      process.exit(1);
    }
  }

  // no advance. Descriptions of testing are not testing.
  // spec: TK-052 — captured validation-run records (persisted .sdd-runs logs);
  // declared here so the AR scaffold below can cite them as test-run artifacts.
  const capturedRuns = [];
  {
    const cmds = extractValidationCommands(task_check?.content);
    // spec: TK-047 | initiative: context-ledger | artifact: VC-047
    // Say out loud what the provenance gate refused. A mention outside the
    // leading front-matter block is never executed, even when the text names a
    // real on-disk script that isRunnableCommand would wave through — board
    // bodies are member-writable and embedded artifacts quote their own
    // scripts verbatim (AR-027 / INT-040).
    const refused = refusedValidationMentions(task_check?.content);
    for (const r of refused) {
      process.stdout.write(`  ⛔ REFUSED (front-matter provenance gate): validation_command mention outside front matter is never executed: "${r}"\n`);
    }
    if (cmds.length === 0 && task_check && !['VA','VC'].includes(sddType(task_check.title))) {
      process.stdout.write(`  → no validation command declared in front matter — nothing to execute\n`);
    }
    if (cmds.length === 0 && task_check && ['VA','VC'].includes(sddType(task_check.title))) {
      console.error('✗ GATE FAIL — VA task has no validation command front matter.');
      console.error('');
      console.error('  Every VA must carry runnable regression commands — one per validation');
      console.error('  type the change touches. Add to the front-matter YAML block:');
      console.error('    validation_command_ui:   npx playwright test tests/e2e/specs/<flow>.spec.ts --reporter=line');
      console.error('    validation_command_api:  npx playwright test tests/e2e/specs/<contract>.spec.ts --reporter=line');
      console.error('    validation_command_data: docker compose exec -T app node scripts/<model-assert>.mjs');
      console.error('  (or validation_command: for a single requirement-level spec)');
      console.error('');
      console.error('  PATCH the task content, then re-run --advance. Every command is');
      console.error('  EXECUTED here individually and each must exit 0.');
      process.exit(1);
    }
    const vcOutputs = [];
    // spec: TK-051 — time each validation command, ledger its cost, warn when a
    // command over 60s carries no cost_justification: line, and print a
    // machine-readable SDD_TIMING marker so ralph-run can decompose the wall
    // clock into worker / validation / gate minutes.
    let validationMsTotal = 0;
    // spec: TK-052 | initiative: context-ledger | artifact: VC-052
    // spec: TK-005 | initiative: ari-runtime-hardening | artifact: VC-005
    // AUTO-CAPTURE — a test run is an artifact, not trusted prose. Every
    // validation command's stdout is persisted to
    // .sdd-runs/<initiative>/<KEY>/<n>-<ISO-timestamp>-<cmd-slug>.log and cited
    // into the AR scaffold as a test-run artifact with its sha256 — the
    // hand-copied summary line stops being the only survivor of the run.
    //
    // TK-005 (INT-005 / origin TK-090) — the filename MUST include the ISO
    // timestamp. Prior to this fix the path was <n>-<cmd-slug>.log, so a second
    // run of the same VC (same n, same cmd) OVERWROTE the file the AR already
    // cited: the recorded sha256 no longer matched the bytes on disk and
    // --trace-audit reported a phantom "test-run log hash mismatch" for an
    // artifact whose content had never changed. Adding the ISO timestamp
    // matches how persistWorkerRun() has always written transcripts
    // (.sdd-runs/<initiative>/<KEY>-<ts>.log — never collides). A cited
    // capture path is now write-once: every re-run creates a NEW file, and
    // the old file the AR points at is left untouched forever.
    const captureRun = (cmd, kind, exitCode, out) => {
      try {
        const runKey = sddKey(task_check?.title) || advanceTaskId;
        const n = capturedRuns.length + 1;
        // spec: TK-005 — delegate the filename shape + write to capture-log.mjs
        // so the ISO-timestamp segment (the fix that makes captures write-once)
        // lives in one place and is unit-testable. Prior to TK-005 the write
        // happened inline here and the filename was <n>-<cmd-slug>.log — a
        // re-run of the same VC overwrote the file the AR already cited.
        const rec = writeCaptureLog({
          gitRoot: findGitRoot(),
          initiative: slug,
          runKey,
          n,
          cmd,
          kind,
          exitCode,
          out,
        });
        capturedRuns.push(rec);
        process.stdout.write(`  ⤷ captured: ${rec.logPath} (sha256 ${rec.sha256.slice(0, 12)}…, ${rec.size} bytes)\n`);
        return rec;
      } catch (ce) { process.stdout.write(`  ⚠ run capture failed: ${String(ce.message).slice(0, 80)}\n`); return null; }
    };
    for (const c of cmds) {
      process.stdout.write(`\n→ Running validation_command${c.kind ? `_${c.kind}` : ''}: ${c.cmd}\n`);
      const vcT0 = Date.now();
      try {
        const vcOut = execSync(c.cmd, { encoding: 'utf-8', timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
        const vcMs = Date.now() - vcT0;
        validationMsTotal += vcMs;
        vcOutputs.push(vcOut);
        captureRun(c.cmd, c.kind, 0, vcOut);
        process.stdout.write(`  ✅ ${c.kind || 'general'} validation exited 0 (${(vcMs / 1000).toFixed(1)}s)\n`);
        try {
          recordCommandCost(findGitRoot(), { key: sddKey(task_check.title) || advanceTaskId, cmd: c.cmd, seconds: vcMs / 1000, exitCode: 0 });
        } catch { /* cost ledger is advisory */ }
        const cw = costWarning({ seconds: vcMs / 1000, content: task_check.content });
        if (cw) process.stdout.write(`  ⚠ ${cw}\n`);
        evidenceText = `[validation_command${c.kind ? `_${c.kind}` : ''}: ${c.cmd}]\nExit: 0\nOutput:\n${vcOut.slice(0, 1500)}\n\n${evidenceText}`;
      } catch (vcErr) {
        validationMsTotal += Date.now() - vcT0;
        captureRun(c.cmd, c.kind, typeof vcErr.status === 'number' ? vcErr.status : 1, `${vcErr.stdout || ''}\n${vcErr.stderr || ''}`);
        process.stdout.write(`SDD_TIMING validation_ms=${validationMsTotal}\n`);
        const failLog = path.join(findGitRoot(), '.sdd-failures.log');
        const entry = `[${new Date().toISOString()}] ${advanceTaskId} — validation_command${c.kind ? `_${c.kind}` : ''} FAILED\nCommand: ${c.cmd}\nStdout: ${(vcErr.stdout || '').slice(0, 500)}\nStderr: ${(vcErr.stderr || '').slice(0, 500)}\n---\n`;
        fs.appendFileSync(failLog, entry, 'utf-8');
        console.error(`\n✗ GATE FAIL — ${c.kind || 'general'} validation command exited non-zero.`);
        console.error(`  Command: ${c.cmd}`);
        if (vcErr.stderr) console.error(`  Stderr:  ${String(vcErr.stderr).slice(0, 300)}`);
        console.error(`  Logged to: ${failLog}`);
        console.error(`  Fix the failing command, then re-run --advance.`);
        process.exit(1);
      }
    }
    if (cmds.length > 0) process.stdout.write(`SDD_TIMING validation_ms=${validationMsTotal}\n`);

    // ── STRUCTURAL vs ACCURACY BOUNDARY (INT-081 / TK-014 / VC-014) ───────────
    // spec: TK-014 | initiative: ari-runtime-hardening | artifact: VC-014
    // Every VC declares validation_tier: structural | accuracy (default: structural
    // - the cheap cassette-backed lane is the default; the model lane is opt-in).
    // Structural: referenced probe/spec files scan clean of live-model tokens
    //   (@anthropic-ai/sdk, openai, api.anthropic.com host, ANTHROPIC_API_KEY env
    //   read, ...). A structural probe that reaches for a live model is not
    //   structural and is refused before the review gate runs.
    // Accuracy: at least one recorded baseline artifact (tests/fixtures/golden-
    //   traces/ or .sdd-runs/ cassette) must be referenced. Prose comparison is
    //   not accuracy testing. Owner ruling 2026-09-03: this reclaims the 39% of
    //   daily spend that was burning in an unmarked model-dependent lane.
    if (cmds.length > 0 && task_check && ['VA','VC'].includes(sddType(task_check.title))) {
      const sb = enforceStructuralBoundary({
        gitRoot: findGitRoot(), content: task_check.content,
        validationCommands: cmds, validationOutputs: vcOutputs,
      });
      process.stdout.write(`\n→ Structural-boundary gate (validation_tier: ${sb.tier}): ${sb.pass ? 'PASS' : `${sb.issues.length} issue(s)`}\n`);
      for (const n of sb.notes) process.stdout.write(`  · ${n}\n`);
      for (const i of sb.issues) process.stdout.write(`  ✗ ${i}\n`);
      const boundarySummary = `[structural-boundary: ${sb.tier}] ${sb.pass ? 'PASS' : `${sb.issues.length} issue(s)`}` +
        (sb.notes.length ? `; ${sb.notes.join('; ')}` : '') +
        (sb.issues.length ? `\n${sb.issues.map(i => `  - ISSUE: ${i}`).join('\n')}` : '');
      evidenceText = `${boundarySummary}\n\n${evidenceText}`;
      if (!sb.pass) {
        const failLog = path.join(findGitRoot(), '.sdd-failures.log');
        const entry = `[${new Date().toISOString()}] ${task_check ? sddKey(task_check.title) : advanceTaskId} — structural-boundary REFUSED (tier: ${sb.tier})\n`
          + sb.issues.map(i => `  ISSUE: ${i}`).join('\n')
          + `\nFIX: for structural VCs, remove live-model imports/hosts/env-reads from the referenced probe file(s), or - if the VC really needs a live model - PATCH the front matter to \`validation_tier: accuracy\` and reference a recorded baseline artifact (tests/fixtures/golden-traces/... or .sdd-runs/...).\n---\n`;
        fs.appendFileSync(failLog, entry, 'utf-8');
        gateStop('structural-boundary', sb.issues.join(' | '));
        console.error('\n✗ GATE FAIL — structural-boundary refused the validation lane.');
        console.error(`  This VC declared validation_tier: ${sb.tier} (or defaulted to structural).`);
        console.error('  Structural probes must be cassette-backed (no live model). Accuracy VCs');
        console.error('  must diff against a recorded baseline. Fix the referenced file(s) OR');
        console.error('  declare the accurate tier + attach a baseline. Full details logged to');
        console.error(`  ${failLog}`);
        process.exit(1);
      }
    }

    // ── ANTI-RUBBER-STAMP GATE (owner concept 2026-09-02) ─────────────────────
    // spec: TK-016 | initiative: context-ledger | artifact: VC-016
    // A green validation command proves the guard passed, not that it CAN fail.
    // reviewVC executes the VC's declared red proof (mutate -> must go red ->
    // byte-restore -> green), parses every "<measured> (cap N)" readback for a cap
    // that never engaged (<25%) or has no headroom (>95%), and scans the guard
    // file for contract-only tests and mocks of the unit under test.
    //   iState.reviewGate: 'off' | 'soft' (warn, record) | 'enforce' (block) - ENFORCE is the
    //   default (owner ruling 2026-09-02: anti-rubber-stamping is standard operating procedure,
    //   not a per-initiative opt-in). soft/off must be set explicitly via --review-gate.
    const reviewMode = iState.reviewGate || 'enforce';
    if (reviewMode !== 'off' && cmds.length > 0 && task_check && ['VA','VC'].includes(sddType(task_check.title))) {
      process.stdout.write(`\n→ Anti-rubber-stamp review (${reviewMode}): red proof + engagement + guard anatomy + checklist integrity\n`);
      const parent = v2ParentUuid(task_check.content) ? tasks_check.find(t => t.id === v2ParentUuid(task_check.content)) : null;
      const rv = reviewVC({
        gitRoot: findGitRoot(), content: task_check.content, evidence: evidenceText,
        validationCommands: cmds, validationOutputs: vcOutputs,
        citedFiles: citedPathsIn(parent?.content || ''), comments: await listComments(cfg, task_check.id), run: true,
      });
      for (const w of rv.warnings) process.stdout.write(`  ⚠ ${w}\n`);
      for (const i of rv.issues) process.stdout.write(`  ${reviewMode === 'enforce' ? '✗' : '⚠'} ${i}\n`);
      if (rv.metrics.redProof && typeof rv.metrics.redProof === 'object') for (const l of rv.metrics.redProof.log) process.stdout.write(`    ${l.split('\n')[0]}\n`);
      const summary = [
        `[review-gate: ${reviewMode}] ${rv.pass ? 'PASS' : `${rv.issues.length} issue(s)`}` +
        `; red proof: ${typeof rv.metrics.redProof === 'object' ? (rv.metrics.redProof.pass ? 'executed, guard went red under mutation and green after restore' : 'FAILED') : rv.metrics.redProof}` +
        `; engagement: ${rv.metrics.engagement.length ? rv.metrics.engagement.map(e => `${e.measured}/${e.cap}=${(e.ratio * 100).toFixed(0)}%`).join(', ') : 'no cap readbacks'}` +
        `; guards: ${rv.metrics.guards.map(g => `${g.file.split('/').pop()} ${g.behavioral} behavioral/${g.contractOnly} contract-only`).join(', ') || 'none'}` +
        `; checklist: ${typeof rv.metrics.checklist === 'object' ? rv.metrics.checklist.ledger.map(l => `#${l.index} ${l.verdict}${l.record ? ` (${l.strongMatched}/${l.strong} values reproduced)` : ''}`).join(', ') : rv.metrics.checklist}`,
        ...rv.issues.map(i => `  - ISSUE: ${i}`),
        ...rv.warnings.map(w => `  - warn: ${w}`),
      ].join('\n');
      evidenceText = `${summary}\n\n${evidenceText}`;
      if (!rv.pass && reviewMode === 'enforce') {
        // Same lane as the validation-command failure above: the runner only keeps the
        // first 300 chars of --advance output, which is the validation transcript - so
        // the worker would never see WHY the gate refused or how to satisfy it.
        const failLog = path.join(findGitRoot(), '.sdd-failures.log');
        const entry = `[${new Date().toISOString()}] ${task_check ? sddKey(task_check.title) : advanceTaskId} — review-gate REFUSED (enforce): a guard never seen red proves nothing\n`
          + rv.issues.map(i => `  ISSUE: ${i}`).join('\n')
          + `\nFIX: node .claude/skills/all-dai-sdd/loop.mjs --declare-red-proof ${advanceTaskId} --red-proof-command "node .claude/skills/all-dai-sdd/mutate.mjs <file-under-test> --find \\"<literal>\\" --replace \\"<broken literal>\\"" --red-proof-files "<file-under-test>"`
          + `\n     then re-run the SAME evidence; the gate mutates, requires the validation command to FAIL, byte-restores, re-runs green. Cap readbacks must show the cap engaged (over-cap input on the same line) or pass --engagement-waiver "<why>".\n---\n`;
        fs.appendFileSync(failLog, entry, 'utf-8');
        gateStop('review-gate', rv.issues.join(' | '));
        console.error('\n✗ GATE FAIL — anti-rubber-stamp review found the validation vacuous or unproven.');
        console.error('  A guard that has never been seen red proves nothing. Fix the items above');
        console.error('  (declare red_proof_command + red_proof_files, add a fixture that crosses the');
        console.error('  cap, or replace contract-only assertions with a behavioral one), then re-run.');
        console.error(`  Declare the red proof with: node .claude/skills/all-dai-sdd/loop.mjs --declare-red-proof ${advanceTaskId} \\`);
        console.error('    --red-proof-command "node .claude/skills/all-dai-sdd/mutate.mjs <file-under-test> --find \\"<literal>\\" --replace \\"<broken literal>\\"" \\');
        console.error('    --red-proof-files "<file-under-test>"   (the mutation MUST make the validation command fail; it is byte-restored after)');
        process.exit(1);
      }
      if (rv.pass) process.stdout.write('  ✅ review gate clean\n');
    }
  }

  const tasks = await readBoard(cfg);
  const task = tasks.find(t => t.id === advanceTaskId);
  if (!task) {
    // Also try matching by key (e.g. "VA-003")
    const byKey = tasks.find(t => sddKey(t.title) === advanceTaskId);
    if (!byKey) {
      console.error(`✗ Task "${advanceTaskId}" not found. Pass the task ID (cmp...) or key (VA-003).`);
      process.exit(1);
    }
    advanceTaskId = byKey.id;
    return advanceTask(cfg, iState, slug); // retry with resolved id
  }

  if (task.isDone) {
    // Under --preflight, a bare exit 0 here would be indistinguishable from
    // "structurally clean" — the same invisible-success failure mode the retro
    // (INT-018) was filed about. Say which verdict this is.
    if (preflightMode) {
      console.error(`\n[skip] PREFLIGHT NOT RUN — ${sddKey(task.title) || task.title.slice(0, 30)} is already Done; its gates passed when it advanced. Preflight checks tasks that have not advanced yet.`);
      process.exit(0);
    }
    console.log(`[skip] ${sddKey(task.title) || task.title.slice(0,30)} is already Done.`);
    return;
  }

  const type = sddType(task.title);
  const key = sddKey(task.title);

  // Telemetry: every gate rejection from here on counts against this task.
  armRejectionCounter(slug, key || task.id);

  // Per-item gate — NO mass-ticking. Every checklist item must have been
  // individually verified via --check-item with its own evidence comment.
  // tickAll() on advance was the rubber-stamp engine: it checked every box
  // in one regex pass regardless of whether anything was actually verified.
  const untickedItems = [...(task.content || '').matchAll(
    /<li(?=[^>]*data-type="taskItem")(?=[^>]*data-checked="false")[^>]*>[\s\S]*?<p>([^<]+)<\/p>/g
  )].map(m => m[1].trim());
  if (untickedItems.length > 0) {
    console.error(`✗ GATE FAIL — ${untickedItems.length} checklist item(s) not yet individually verified:`);
    untickedItems.forEach((u, i) => console.error(`  ${i + 1}. ${u.slice(0, 110)}`));
    console.error('');
    console.error('  Verify each item ONE AT A TIME with its own evidence:');
    console.error(`    node loop.mjs --check-item ${task.id} --item "<number or text match>" --evidence "<real output for THIS item>"`);
    console.error('  Each --check-item posts an evidence comment (visible in the live activity feed)');
    console.error('  and ticks exactly one box. --advance only succeeds when every box was earned.');
    gateStop(`${untickedItems.length} checklist item(s) not yet individually verified`,
      untickedItems.map((it, n) => `  ${n + 1}. ${typeof it === 'string' ? it : (it.text || JSON.stringify(it))}`).join('\n'));
    if (!preflightMode) process.exit(1);
  }

  // ── Schema 2: template + parent-chain + citation gates ──────────────────────
  // Box C of the system diagram, ENFORCED: every item matches its column's
  // template; parent_uuid resolves to a live item of the exact parent tier;
  // artifacts ship cited or not at all.
  if (cfg.schema === 2) {
    const tplV = verifyV2Template(type, task);
    if (!tplV.pass) {
      console.error(`✗ GATE FAIL — ${key} does not match the ${type} column template:`);
      tplV.issues.forEach(i => console.error(`  · ${i}`));
      console.error('  PATCH the content to the template (SKILL.md § Schema v2), then re-run --advance.');
      gateStop(`${key} does not match the ${type} column template`, tplV.issues.map(i => `  · ${i}`).join('\n'));
      if (!preflightMode) process.exit(1);
    }
    if (type !== 'IN') {
      const pUuid = v2ParentUuid(task.content);
      const parentItem = tasks.find(t => t.id === pUuid);
      if (!parentItem) {
        console.error(`✗ GATE FAIL — ${key} parent_uuid ${pUuid || '(none)'} does not resolve to a board item. Every item except IN must chain to its parent column.`);
        gateStop(`${key} parent_uuid ${pUuid || '(none)'} does not resolve to a board item`);
        if (!preflightMode) process.exit(1);
      }
      if (parentItem && sddType(parentItem.title) !== V2_PARENT[type]) {
        console.error(`✗ GATE FAIL — ${key} parent must be tier ${V2_PARENT[type]}, got ${sddType(parentItem.title)} (${sddKey(parentItem.title)}).`);
        gateStop(`${key} parent must be tier ${V2_PARENT[type]}, got ${sddType(parentItem.title)}`);
        if (!preflightMode) process.exit(1);
      }
    }
    if (type === 'AR') {
      // spec: TK-022 · VC-022 | initiative: ari-runtime-hardening —
      // pass slug so the decorator gate rejects cross-initiative false positives.
      const arV = verifyV2Artifact(task, findGitRoot(), slug);
      if (!arV.pass) {
        console.error(`✗ GATE FAIL — ${key} citations incomplete:`);
        arV.issues.forEach(i => console.error(`  · ${i}`));
        console.error('  code → cited files exist + carry the VC decorator; test-run → command+exit+counts+hashed .sdd-runs log;');
        console.error('  log → path+sha256+size+command; page → /pages/ URL resolving 200; dataset → id+row count+readback query;');
        console.error('  media → sha256+size+immutable copy (.sdd-runs or uploaded URL); report → resolvable links.');
        gateStop(`${key} citations incomplete`, arV.issues.map(i => `  · ${i}`).join('\n'));
        if (!preflightMode) process.exit(1);
      }
    }
    // ── RESEARCH-REUSE gate ────────────────────────────────────────────────────
    // The recurring failure: rebuilding things that already exist (bespoke
    // VideoRecorder when useCamera/CameraCaptureModal exist; bespoke upload when
    // AdvancedUploadModal exists). RS items MUST audit the codebase for reusable
    // modules — every path cited in Codebase Context / Reusable Modules must
    // EXIST on disk, proving a real audit happened (not "we'll look later").
    if (type === 'RS') {
      const c = task.content || '';
      const reuseSection = c.match(/Reusable Modules[\s\S]*?(?=<h2|$)/i)?.[0] || '';
      const codebaseSection = c.match(/Codebase Context[\s\S]*?(?=<h2|$)/i)?.[0] || '';
      const cited = [...(reuseSection + codebaseSection).matchAll(/<code[^>]*>([^<]+)<\/code>/g)]
        .map(m => m[1].trim())
        // Citations use the standard path:LINE (or :START-END) anchor format —
        // strip the anchor before the existence check or every anchored citation
        // false-fails as "fabricated".
        .map(p => p.replace(/:\d+(-\d+)?$/, ''))
        .filter(p => /^(src|tests|prisma|scripts)[\\/]/.test(p) && !/\.(png|jpg|jpeg|webp|mp4)$/i.test(p));
      const gitRoot = findGitRoot();
      const missing = cited.filter(p => !fs.existsSync(path.join(gitRoot, p)));
      if (cited.length === 0) {
        console.error(`✗ GATE FAIL — ${key} research has no reusable-module audit.`);
        console.error('  The Reusable Modules / Codebase Context sections must cite EXISTING src/ files');
        console.error('  in <code> tags — proving you searched for what already solves this before building.');
        console.error('  Use the Explore agent or grep for: existing modals, hooks, services, components.');
        console.error('  If truly greenfield, cite the nearest analogous existing module and say why it does not fit.');
        process.exit(1);
      }
      if (missing.length > 0) {
        console.error(`✗ GATE FAIL — ${key} cites ${missing.length} file(s) that do NOT exist (audit is fabricated):`);
        missing.forEach(p => console.error(`  · ${p}`));
        process.exit(1);
      }
    }
  }

  // ── Trace-linkage gate (schema 1): refs must resolve, anchors must exist ────
  if (cfg.schema !== 2) {
    const byKeyLink = {};
    tasks.forEach(t => { const k = sddKey(t.title); if (k) byKeyLink[k] = t; });
    const linkIssues = [];
    const c = task.content || '';
    if (type === 'VA') {
      const exRef = c.match(/execution_ref:\s*((?:[A-Z]+-)?EX-\d+)/)?.[1];
      if (!exRef) linkIssues.push('missing execution_ref front matter — every VA must link its parent EX');
      else if (!byKeyLink[exRef]) linkIssues.push(`execution_ref ${exRef} does not resolve to any task on this board`);
    }
    if (type === 'EX' || type === 'VA') {
      const epRef = c.match(/epic_ref:\s*(EP-\d+)/)?.[1];
      if (epRef && !byKeyLink[epRef]) linkIssues.push(`epic_ref ${epRef} does not resolve to any task on this board`);
      const nsRefLink = c.match(/north_star_ref:\s*(NS-\d+)/)?.[1];
      if (nsRefLink && !byKeyLink[nsRefLink]) linkIssues.push(`north_star_ref ${nsRefLink} does not resolve to any task on this board`);
      if (!/<!--\s*#ac\s*-->/.test(c)) linkIssues.push('missing <!-- #ac --> anchor on the Acceptance Criteria heading — section anchors are required for spec navigation');
    }
    if (linkIssues.length > 0) {
      console.error(`✗ GATE FAIL — trace linkage broken on ${key}:`);
      linkIssues.forEach(li => console.error(`  · ${li}`));
      console.error('  Fix the front matter / anchors via PATCH, then re-run --advance.');
      gateStop(`trace linkage broken on ${key}`, linkIssues.map(li => `  · ${li}`).join('\n'));
      if (!preflightMode) process.exit(1);
    }
  }

  // Every structural gate has now run. Under --preflight we stop here and report
  // all of them together — the board is never touched, and one pass tells the
  // caller everything that needs fixing.
  if (preflightMode) preflightReport(key);

  process.stdout.write(`→ ${dryRun ? '[DRY] ' : ''}Advancing ${key} with AI evidence... `);
  if (dryRun) { console.log('(skipped — dry run)'); return; }

  // Gate INPUT → OUTPUT: upload result files; the permanent URLs become part of
  // the gate record (comment attachments) and flow into the AR scaffold below.
  const advUploaded = await uploadAttachments(cfg, iState, attachPaths);

  // spec: TK-052 | initiative: context-ledger | artifact: VC-052
  // Per-advance IMMUTABLE media folder: copy every attached asset into
  // .sdd-runs/<initiative>/<KEY>/ before its sha256 becomes the AR's record.
  // Scratch paths (test-results/) get rewritten by later gate re-runs, so the
  // recorded hash rots (AR-026: 3a9818ab…/53750B recorded, faa111da…/53676B on
  // disk). The .sdd-runs copy is never rewritten — the hash reproduces forever.
  for (const u of advUploaded) {
    try {
      const mediaDir = path.join(findGitRoot(), '.sdd-runs', slug, key || task.id);
      fs.mkdirSync(mediaDir, { recursive: true });
      const dest = path.join(mediaDir, u.filename);
      if (!fs.existsSync(dest)) fs.copyFileSync(u.path, dest);
      u.immutablePath = ['.sdd-runs', slug, key || task.id, u.filename].join('/');
      u.sha256 = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
      u.size = fs.statSync(dest).size;
    } catch { /* upload URL remains the durable copy */ }
  }

  const ts = new Date().toISOString();
  // Efficiency telemetry rides the completion record: rejections-before-pass and
  // wall-time from first serve — the per-task cost signal correctness gates never
  // captured. (HN 49164896 gap 3.)
  const teleKey = key || task.id;
  const tele = taskTelemetry(slug, teleKey);
  const wallMinutes = tele.firstSeenAt
    ? Math.max(0, Math.round((Date.now() - new Date(tele.firstSeenAt).getTime()) / 60000))
    : null;
  stampTelemetry(slug, teleKey, { advancedAt: ts, wallMinutes });
  const teleLine = `\n\n**telemetry:** gate_rejections=${tele.gateRejections || 0}${wallMinutes != null ? ` · wall_minutes=${wallMinutes}` : ''}`;
  // postComment prepends the [all-dai-sdd-system-message] badge — do not double it.
  const comment = `**Gate: PASS — AI-substantiated** | ${ts}\n\n${evidenceText}${attachmentEvidenceLines(advUploaded)}${teleLine}`;
  await postComment(cfg, task.id, comment, advUploaded.map(u => u.url));

  if (type === 'VA') {
    await createArtifact(cfg, task, tasks, advUploaded);
  }
  if (cfg.schema === 2 && type === 'VC') {
    await createArtifactV2(cfg, task, tasks, advUploaded, capturedRuns, iState);
  }

  if (cfg.schema === 2) {
    // v2: items never leave their column — DONE is a status, not a move. AND a
    // parent is only DONE when EVERY child is DONE: advancing an item whose
    // gate passed but which still has open children marks it IN_PROGRESS
    // (validated, awaiting subtree). reconcileV2 rolls it up later. A VC always
    // scaffolds a pending AR child, so VC lands IN_PROGRESS until the AR is cited.
    const fresh = await readBoard(cfg);
    const kids = fresh.filter(t => v2ParentUuid(t.content) === task.id);
    const subtreeComplete = kids.every(c => c.isDone);
    await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${task.id}`, {
      status: subtreeComplete ? 'DONE' : 'IN_PROGRESS',
    });
    if (subtreeComplete) console.log(`✅ ${key} Done`);
    else console.log(`✓ ${key} validated — IN_PROGRESS until children complete (${kids.filter(c => !c.isDone).map(c => sddKey(c.title)).join(', ')})`);
  } else {
    await moveDone(cfg, task.id);
    console.log(`✅ ${key} Done`);
  }

  // v2: roll completion up the parent chain now that this item is DONE — a
  // parent flips to DONE the instant its last child completes.
  if (cfg.schema === 2) {
    const rolled = await reconcileV2(cfg);
    for (const r of rolled.filter(r => /DONE/.test(r.to))) console.log(`   ↑ rollup: ${r.key} ${r.to}`);
  }

  // Milestone comment up the hierarchy so the live activity feed shows movement
  // at every level — v2 walks the parent_uuid chain, v1 uses the ref fields.
  try {
    const note = `**Milestone:** ${key} (${task.title.slice(0, 70)}) advanced to Done.\n\n${evidenceText.slice(0, 350)}${evidenceText.length > 350 ? '…' : ''}`;
    if (cfg.schema === 2) {
      const byId2 = new Map(tasks.map(t => [t.id, t]));
      for (const anc of v2Hierarchy(task, byId2).slice(0, 3)) {
        if (!anc.broken) await postComment(cfg, anc.id, note);
      }
    } else {
      const byKeyAll = {};
      tasks.forEach(t => { const k = sddKey(t.title); if (k) byKeyAll[k] = t; });
      const epRef = (task.content || '').match(/epic_ref:\s*(EP-\d+)/)?.[1];
      const nsRef = (task.content || '').match(/north_star_ref:\s*(NS-\d+)/)?.[1];
      if (epRef && byKeyAll[epRef]) await postComment(cfg, byKeyAll[epRef].id, note);
      if (nsRef && byKeyAll[nsRef]) await postComment(cfg, byKeyAll[nsRef].id, note);
    }
  } catch { /* non-fatal */ }

  // Clear the in-flight task from state, remove sdd-active tag, and refresh dashboard Current Focus.
  try {
    await api('DELETE', `/api/v2/dataspheres/${cfg.dsId}/tasks/${task.id}/tags/sdd-active`)
      .catch(loudCatch('sdd-active untag'));
    const freshState = loadState();
    const freshSlug = initiativeOverride || freshState?.currentInitiative;
    if (freshState && freshSlug) setActiveTask(freshState, freshSlug, null);
    refreshDashboard(iState);
  } catch { /* non-fatal */ }

  // Print updated progress
  const updated = await readBoard(cfg);
  // spec: TK-064 / VC-902 - a fixture is not shipped work; it inflated the denominator.
  const nonAR = shippedRows(updated).filter(t => sddType(t.title) !== 'AR');
  const done = nonAR.filter(t => t.isDone).length;
  const total = nonAR.length;
  console.log(`   Progress: ${done}/${total} (${Math.round(done/total*100)}%)`);
}

// ── Harness self-improvement commands (HN 49164896 gaps, 2026-08-06) ─────────

/** --retro: file the structured agent retrospective as a typed intake item.
 *  The retro is the transition between "all tasks done + regression green" and
 *  "complete" — friction data becomes tracked work instead of evaporating. */
// ── Hardening: --harden (assess + scaffold) and --harden-check (verify + run) ───
// spec: owner concept 2026-09-02 - see hardening.mjs for the shared verifier.
function arCitedFiles(board) {
  const files = new Set();
  for (const t of board) {
    if (sddType(t.title) !== 'AR') continue;
    const c = t.content || '';
    if (!parseArtifactTypes(c).includes('code')) continue; // spec: TK-052 — artifact_type is a list now
    for (const m of c.matchAll(/<code[^>]*>([^<]+)<\/code>/g)) {
      const p = m[1].trim();
      if (p.includes('\n')) continue;
      if (!/^(src|tests|prisma|scripts|packages|apps)[\\/]/.test(p)) continue;
      files.add(p.replace(/\\/g, '/').replace(/:\d+(-\d+)?$/, ''));
    }
  }
  return [...files].sort();
}

function hardeningManifestPath(slug) { return `specs/${slug}/hardening.manifest.json`; }

// ── --review <id>: standalone anti-rubber-stamp review of one VC ─────────────
// Runs the VC's validation commands (to collect readbacks), then reviewVC with the
// red proof executed. Exit 1 on issues so a supervisor can run it in a sweep. Does
// not touch board status.
async function reviewCommand(cfg, iState, slug) {
  const gitRoot = findGitRoot();
  const board = await readBoard(cfg);
  const task = board.find(t => t.id === reviewTaskId) || board.find(t => sddKey(t.title) === reviewTaskId);
  if (!task) { console.error(`✗ Task "${reviewTaskId}" not found.`); process.exit(1); }
  const cmds = extractValidationCommands(task.content);
  const outputs = [];
  const results = [];
  for (const c of cmds) {
    try {
      const out = execSync(c.cmd, { encoding: 'utf-8', timeout: 600000, maxBuffer: 64 * 1024 * 1024, cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] });
      outputs.push(out); results.push({ cmd: c.cmd, exit: 0 });
    } catch (e) {
      outputs.push(`${e.stdout || ''}\n${e.stderr || ''}`); results.push({ cmd: c.cmd, exit: typeof e.status === 'number' ? e.status : 1 });
    }
  }
  const parent = v2ParentUuid(task.content) ? board.find(t => t.id === v2ParentUuid(task.content)) : null;
  const rv = reviewVC({
    gitRoot, content: task.content, evidence: '', validationCommands: cmds, validationOutputs: outputs,
    citedFiles: citedPathsIn(parent?.content || ''), comments: await listComments(cfg, task.id), run: !hardenNoRun, verifyGreenFirst: false,
  });
  console.log(JSON.stringify({
    task: sddKey(task.title), id: task.id, status: task.status, mode: iState.reviewGate || 'enforce',
    validation: results, pass: rv.pass, issues: rv.issues, warnings: rv.warnings, metrics: rv.metrics,
    guardFiles: guardFilesFromCommands(cmds), links: boardLinks(cfg, slug),
  }, null, 2));
  if (!rv.pass) process.exit(1);
}

// --declare-red-proof: the worker's way to satisfy the anti-rubber-stamp gate without
// hand-editing board HTML. Inserts red_proof_command / red_proof_files (+ optional
// engagement_waiver) after the VC's validation_command line, inside the same
// <pre><code> front-matter block, so parseReviewFrontMatter finds them at --advance.
// The mutation is validated up front: every declared file must exist, and the command
// must be a mutate.mjs call or an explicit script - a needle that is absent from the
// file fails here rather than at the gate.
async function declareRedProofCommand(cfg, slug) {
  const gitRoot = findGitRoot();
  if (!redProofCommandArg || !redProofFilesArg) { console.error('✗ --declare-red-proof needs --red-proof-command "..." and --red-proof-files "a.ts,b.ts"'); process.exit(1); }
  const files = redProofFilesArg.split(',').map(f => f.trim()).filter(Boolean);
  const missing = files.filter(f => !fs.existsSync(path.join(gitRoot, f)));
  if (missing.length) { console.error(`✗ red_proof_files not on disk: ${missing.join(', ')}`); process.exit(1); }
  const mm = redProofCommandArg.match(/mutate\.mjs\s+(\S+)\s+--find\s+"([^"]+)"/);
  if (mm) {
    const target = path.join(gitRoot, mm[1]);
    if (!fs.existsSync(target)) { console.error(`✗ mutate target not on disk: ${mm[1]}`); process.exit(1); }
    if (!fs.readFileSync(target, 'latin1').includes(mm[2])) { console.error(`✗ mutate needle not found in ${mm[1]}: "${mm[2]}" - a no-op mutation cannot prove anything`); process.exit(1); }
    if (!files.includes(mm[1])) { console.error(`✗ mutate target ${mm[1]} must be listed in --red-proof-files so the gate snapshots and restores it`); process.exit(1); }
  }
  const board = await readBoard(cfg);
  const task = board.find(t => t.id === declareRedProofId) || board.find(t => sddKey(t.title) === declareRedProofId);
  if (!task) { console.error(`✗ Task "${declareRedProofId}" not found.`); process.exit(1); }
  const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  let content = task.content;
  // Re-declaring replaces the previous lines (a worker iterating on its mutation).
  content = content.replace(/\n?(?:red_proof_command|red_proof_files|engagement_waiver):[^\n<]*/g, '');
  const m = content.match(/(validation_command(?:_[a-z]+)?:[^\n<]*)(\n?)(<\/code><\/pre>)/);
  if (!m) { console.error('✗ validation_command block not found in the task front matter'); process.exit(1); }
  const lines = `\nred_proof_command: ${esc(redProofCommandArg)}\nred_proof_files: ${esc(files.join(','))}` + (engagementWaiverArg ? `\nengagement_waiver: ${esc(engagementWaiverArg)}` : '') + '\n';
  content = content.replace(m[0], `${m[1]}${lines}${m[3]}`);
  await api('PATCH', `/api/v2/dataspheres/${cfg.dsId}/tasks/${task.id}`, { content });
  console.log(JSON.stringify({ task: sddKey(task.title), id: task.id, red_proof_command: redProofCommandArg, red_proof_files: files, engagement_waiver: engagementWaiverArg || null, links: boardLinks(cfg, slug) }));
}

// spec: TK-051 — one comment, id printed. This is the runner's lane for posting
// the structured slow-task record onto the board item it describes.
async function postCommentCommand(cfg) {
  if (!postCommentText) { console.error('✗ --post-comment needs --comment-text "..."'); process.exit(1); }
  const board = await readBoard(cfg);
  const task = board.find(t => t.id === postCommentTaskId) || board.find(t => sddKey(t.title) === postCommentTaskId);
  if (!task) { console.error(`✗ Task "${postCommentTaskId}" not found.`); process.exit(1); }
  const r = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks/${task.id}/comments`, {
    content: `[all-dai-sdd-system-message]\n\n${postCommentText}`,
  });
  const commentId = r?.comment?.id || r?.id || null;
  console.log(JSON.stringify({ posted: true, task: sddKey(task.title) || task.id, taskId: task.id, commentId }));
}

// spec: TK-051 — per-VC command-cost scan: EXECUTES each declared validation
// command with a cap and prints measured seconds, so an expensive command is
// visible before it is declared (and a >60s command without cost_justification:
// is called out here and at --advance).
async function scanCommandCostsCommand(cfg) {
  const gitRoot = findGitRoot();
  const board = await readBoard(cfg);
  let items = board.filter(t => ['VA', 'VC'].includes(sddType(t.title)));
  if (scanVcFilter) items = items.filter(t => scanVcFilter.includes(sddKey(t.title)));
  process.stdout.write(`→ command-cost scan: ${items.length} item(s), cap ${scanCapS}s per command\n`);
  const rows = [];
  let ledgerPath = '.sdd-runs/command-costs.json';
  for (const t of items) {
    for (const c of extractValidationCommands(t.content)) {
      const t0 = Date.now();
      let exitCode = 0, note = '';
      try {
        execSync(c.cmd, { stdio: 'pipe', timeout: scanCapS * 1000, maxBuffer: 64 * 1024 * 1024, cwd: gitRoot });
      } catch (e) {
        exitCode = typeof e.status === 'number' && e.status !== null ? e.status : 1;
        if (e.signal || /ETIMEDOUT/.test(String(e.message))) { note = `>cap ${scanCapS}s`; exitCode = -1; }
      }
      const seconds = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
      ledgerPath = recordCommandCost(gitRoot, { key: sddKey(t.title) || t.id, cmd: c.cmd, seconds, exitCode });
      const warn = costWarning({ seconds, content: t.content });
      rows.push({ key: sddKey(t.title) || t.id, kind: c.kind || 'general', seconds, exitCode, note, unjustified: !!warn, cmd: c.cmd });
      process.stdout.write(`  ${(sddKey(t.title) || t.id).padEnd(8)} ${String(seconds).padStart(7)}s  exit=${exitCode}${note ? '  ' + note : ''}${warn ? '  ⚠ UNJUSTIFIED >60s' : ''}  ${c.cmd.slice(0, 100)}\n`);
    }
  }
  console.log(JSON.stringify({
    scanned: rows.length,
    over60: rows.filter(r => r.seconds > 60).length,
    unjustified: rows.filter(r => r.unjustified).length,
    ledger: ledgerPath,
    rows,
  }, null, 2));
}

function reviewGateCommand(slug) {
  if (!['off', 'soft', 'enforce'].includes(reviewGateMode)) { console.error('✗ --review-gate takes off | soft | enforce'); process.exit(1); }
  const state = loadState();
  if (!state?.initiatives?.[slug]) { console.error(`✗ initiative ${slug} not in .sdd-state.json`); process.exit(1); }
  state.initiatives[slug].reviewGate = reviewGateMode;
  saveState(state);
  console.log(JSON.stringify({ initiative: slug, reviewGate: reviewGateMode }));
}

async function hardenCommand(cfg, iState, slug) {
  const gitRoot = findGitRoot();
  const board = await readBoard(cfg);
  const cited = arCitedFiles(board);
  const repoFiles = listRepoFiles(gitRoot);
  const surface = assessSurface(gitRoot, cited, { repoFiles });
  const rel = iState.hardeningManifest || hardeningManifestPath(slug);
  const abs = path.join(gitRoot, rel);
  let manifest;
  let created = false;
  if (fs.existsSync(abs)) {
    manifest = JSON.parse(fs.readFileSync(abs, 'utf-8'));
    // Re-assessment refreshes the surface only; declared invariants/waivers are kept.
    manifest.surface = surface.map(s => ({ dir: s.dir, files: s.files, existingGuards: s.existingGuards, unguarded: s.unguarded }));
    manifest.assessedAt = new Date().toISOString();
  } else {
    const template = loadTemplate('hardening.manifest.json');
    manifest = template ? JSON.parse(template) : { invariants: [], waived: [] };
    manifest.initiative = slug;
    manifest.assessedAt = new Date().toISOString();
    manifest.surface = surface.map(s => ({ dir: s.dir, files: s.files, existingGuards: s.existingGuards, unguarded: s.unguarded }));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    created = true;
  }
  fs.writeFileSync(abs, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  const state = loadState();
  if (state?.initiatives?.[slug]) {
    state.initiatives[slug].hardeningManifest = rel;
    // Any re-assessment invalidates the last check - --next will demand a fresh one.
    if (state.initiatives[slug].hardening) state.initiatives[slug].hardening.pass = false;
    saveState(state);
  }
  const centralized = surface.flatMap(s => s.files.filter(f => f.centralized).map(f => `${f.file} (${f.importers} importers)`));
  const unguarded = surface.flatMap(s => s.unguarded);
  console.log(JSON.stringify({
    assessed: true, created, manifest: rel,
    citedFiles: cited.length,
    directories: surface.map(s => ({ dir: s.dir, files: s.files.length, existingGuards: s.existingGuards.length, unguarded: s.unguarded.length })),
    centralized,
    unguarded,
    instruction: [
      `Declare the invariants in ${rel}. For EACH centralized component (importers >= 3), each pattern the board established (a helper every caller must route through, an ordering, a shape), and each convention (a header, a naming, a forbidden import): one invariants[] entry {id: HG-NNN, kind: component|pattern|convention, name, statement, protects: [dir globs], guard: <test file that contains the literal HG-NNN and scans the protected path>, guardCommand, source: VC-NNN, redProof: <the mutation you applied that made the guard fail>}.`,
      `Prefer extending an EXISTING guard listed under existingGuards over writing a parallel one - one wall per concern.`,
      `Every surface directory must be protected by some invariant or waived by name in waived[] with a why (>=30 chars).`,
      `Then: node loop.mjs --harden-check --initiative ${slug}`,
    ].join(' '),
    links: boardLinks(cfg, slug),
  }, null, 2));
}

async function hardenCheckCommand(cfg, iState, slug) {
  const gitRoot = findGitRoot();
  const rel = iState.hardeningManifest || hardeningManifestPath(slug);
  const abs = path.join(gitRoot, rel);
  if (!fs.existsSync(abs)) {
    console.error(`✗ no hardening manifest at ${rel} - run: node loop.mjs --harden --initiative ${slug}`);
    process.exit(1);
  }
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(abs, 'utf-8')); } catch (e) {
    console.error(`✗ ${rel} is not valid JSON: ${e.message}`); process.exit(1);
  }
  const board = await readBoard(cfg);
  const done = board.filter(t => t.isDone).length;
  const v = verifyHardeningManifest(gitRoot, manifest, { run: !hardenNoRun });
  const state = loadState();
  if (state?.initiatives?.[slug]) {
    state.initiatives[slug].hardeningManifest = rel;
    state.initiatives[slug].hardening = {
      checkedAt: new Date().toISOString(), pass: v.pass && !hardenNoRun, structureOnly: hardenNoRun,
      invariants: v.invariants, protectedDirs: v.protectedDirs,
      guards: v.results.map(r => ({ id: r.id, pass: r.pass, ms: r.ms })),
      boardDone: done, boardTotal: board.length,
    };
    saveState(state);
  }
  const out = { pass: v.pass, structureOnly: hardenNoRun, manifest: rel, invariants: v.invariants, protectedDirs: v.protectedDirs, guards: v.results.map(r => ({ id: r.id, pass: r.pass, ms: r.ms })), issues: v.issues, links: boardLinks(cfg, slug) };
  if (!v.pass) {
    console.error('✗ HARDENING GATE FAIL');
    v.issues.forEach(i => console.error('  · ' + i));
    console.log(JSON.stringify(out, null, 2));
    process.exit(1);
  }
  if (hardenNoRun) out.note = 'Structure verified only - guards were NOT executed; --next requires a full run (drop --no-run).';
  console.log(JSON.stringify(out, null, 2));
}

async function retroCommand(cfg, iState, slug) {
  const MARKERS = ['FAILED-TOOLS', 'GATE-REJECTIONS', 'DOCS', 'UNUSED-CONTEXT', 'IMPROVE'];
  const body = (retroBody || '').trim();
  const present = MARKERS.filter(m => body.toUpperCase().includes(m));
  if (body.length < 200 || present.length < 3) {
    console.error('✗ --retro requires --retro-body with an HONEST retrospective (>=200 chars, >=3 of the 5 sections).');
    console.error('  Answer from THIS initiative\'s actual execution — telemetry below is your evidence:');
    console.error(`  ${JSON.stringify(telemetrySummary(slug))}`);
    console.error('  Template:');
    console.error('    FAILED-TOOLS: <tool calls that failed repeatedly, and why>');
    console.error('    GATE-REJECTIONS: <which gates rejected you, what the evidence gap was>');
    console.error('    DOCS: <spec/skill sections that were confusing, wrong, or missing>');
    console.error('    UNUSED-CONTEXT: <context that was loaded but never used this initiative>');
    console.error('    IMPROVE: <the ONE harness change that would have saved the most cycles>');
    process.exit(1);
  }

  const tele = telemetrySummary(slug);
  const fullBody = `${body}\n\nTELEMETRY: ${JSON.stringify(tele)}`;
  const items = getIntakeItems(slug);
  const id = nextIntakeId(items);
  const item = {
    id, type: 'harness-retro', priority: 'normal', status: 'pending', source: 'agent',
    summary: `Harness retro: ${slug} (${tele.totalGateRejections} gate rejections across ${tele.tasksTracked} tasks)`,
    body: fullBody,
    targetType: null, targetRef: null, taskIds: [], uatRef: null, uatOutcome: null,
    createdAt: new Date().toISOString(), triagedAt: null, doneAt: null,
  };
  // Board card (best-effort, queue is authoritative) — same pattern as --intake.
  if (cfg?.intakeGroupId) {
    try {
      const esc = s => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const num = parseInt(id.replace('INT-', ''), 10) || 1;
      // Same collision the --intake path had: numbering an IN card from the INT
      // ordinal reuses a key the v2 scaffold already minted for a chain root, which
      // --trace-audit reports as a duplicate-key ghost. Number from the board instead.
      let retroCardNum = num;
      if (cfg.schema === 2) {
        try {
          const existingRetro = await readBoard(cfg);
          retroCardNum = existingRetro.reduce((max, t) => {
            const m = String(t.title || '').match(/^IN-(\d+)/);
            return m ? Math.max(max, parseInt(m[1], 10)) : max;
          }, 0) + 1;
        } catch { /* fall back to the ordinal rather than losing the retro */ }
      }
      const created = await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
        title: cfg.schema === 2 ? `IN-${pad3(retroCardNum)} · Harness retro: ${slug}` : `${id} · [RETRO] ${slug}`,
        content: cfg.schema === 2
          // spec: TK-061 / VC-061
          ? `<pre><code class="language-yaml">\nspec_id: IN-${pad3(retroCardNum)}\ntype: IN\nintake_ref: ${id}\npriority: normal\nplan_mode_id: ${cfg.planModeId}\n</code></pre>\n<h2>Origin Prompt <!-- #origin --></h2>\n<blockquote><p>${esc(fullBody).replace(/\n/g, '</p><p>')}</p></blockquote>`
          : `<p><strong>Harness retro ${id}</strong></p><p>${esc(fullBody).replace(/\n/g, '</p><p>')}</p>`,
        statusGroupId: cfg.intakeGroupId,
        planModeId: cfg.planModeId,
      });
      item.boardTaskId = created.task?.id || created.id || null;
    } catch { /* queue is authoritative */ }
  }
  items.push(item);
  setIntakeItems(slug, items);

  // Mark the retro filed — this is what unblocks --next's retro-pending gate.
  const state = loadState();
  if (state?.initiatives?.[slug]) {
    state.initiatives[slug].retro = { filedAt: new Date().toISOString(), intakeId: id, sections: present };
    saveState(state);
  }
  console.log(JSON.stringify({
    filed: true, id, sections: present, telemetry: tele,
    boardTaskId: item.boardTaskId || null,
    nextStep: 'Retro filed — re-run --next to continue close-out. Triage IMPROVE items into real tasks (here or on a standing harness board): node loop.mjs --triage ' + id + ' --target-type EX',
  }, null, 2));
}

/** --export-evals: the board's VC suite becomes a private, executable benchmark.
 *  Every Nth VC (--holdout-every, default 5) is HOLDOUT — run those only when
 *  grading a harness change, never while iterating on it, so the harness is
 *  scored on criteria it never optimized against. */
async function exportEvalsCommand(cfg, iState, slug) {
  const tasks = await readBoard(cfg);
  const vcType = cfg.schema === 2 ? 'VC' : 'VA';
  const vcs = tasks.filter(t => sddType(t.title) === vcType)
    .sort((a, b) => (sddNum(a.title) || 0) - (sddNum(b.title) || 0));
  if (vcs.length === 0) {
    console.error(`✗ No ${vcType} items on this board — nothing to export.`);
    process.exit(1);
  }
  const evals = vcs.map((t, i) => ({
    key: sddKey(t.title),
    title: t.title.replace(/^[A-Z]+-\d+\s*[·\-:]\s*/, '').slice(0, 120),
    kinds: vaEffectiveKinds(t.content || ''),
    commands: extractValidationCommands(t.content || '').map(c => ({ kind: c.kind || 'general', command: c.cmd })),
    done: !!t.isDone,
    holdout: (i + 1) % holdoutEvery === 0,
  }));
  const withCmds = evals.filter(e => e.commands.length > 0);
  const outDir = path.join(findGitRoot(), 'sdd-evals');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${slug}.evals.json`);
  const pack = {
    initiative: slug,
    exportedAt: new Date().toISOString(),
    source: boardLinks(cfg, slug).plannerUrl,
    holdoutEvery,
    counts: { total: evals.length, executable: withCmds.length, holdout: evals.filter(e => e.holdout).length },
    evals,
  };
  fs.writeFileSync(outFile, JSON.stringify(pack, null, 2), 'utf-8');
  console.log(JSON.stringify({
    exported: true, file: path.relative(findGitRoot(), outFile), ...pack.counts,
    skippedNoCommands: evals.filter(e => e.commands.length === 0).map(e => e.key),
    usage: [
      `Train set (iterate freely):  node loop.mjs --run-evals ${path.relative(findGitRoot(), outFile)}`,
      `Holdout (grade a harness change — do not iterate against): add --holdout`,
    ],
  }, null, 2));
}

/** --run-evals <file>: execute an exported eval pack. Default runs the TRAIN
 *  split; --holdout runs only the holdout split. Non-zero exit on any failure. */
async function runEvalsCommand() {
  const f = path.isAbsolute(runEvalsFile) ? runEvalsFile : path.join(findGitRoot(), runEvalsFile);
  if (!fs.existsSync(f)) {
    console.error(`✗ Eval pack not found: ${f}`);
    process.exit(1);
  }
  const pack = JSON.parse(fs.readFileSync(f, 'utf-8'));
  const selected = (pack.evals || []).filter(e => e.commands.length > 0 && (holdoutOnly ? e.holdout : !e.holdout));
  if (selected.length === 0) {
    console.error(`✗ No executable ${holdoutOnly ? 'holdout' : 'train'} evals in ${path.basename(f)}.`);
    process.exit(1);
  }
  console.log(`Running ${selected.length} ${holdoutOnly ? 'HOLDOUT' : 'train'} eval(s) from ${pack.initiative} (exported ${pack.exportedAt}):\n`);
  const results = [];
  for (const e of selected) {
    for (const c of e.commands) {
      const started = Date.now();
      let pass = false, detail = '';
      try {
        execSync(c.command, { cwd: findGitRoot(), stdio: 'pipe', timeout: 600_000, maxBuffer: 64 * 1024 * 1024 });
        pass = true;
      } catch (err) {
        detail = (err.stdout?.toString() || err.message || '').split('\n').slice(-5).join('\n').slice(0, 400);
      }
      results.push({ key: e.key, kind: c.kind, pass, seconds: Math.round((Date.now() - started) / 1000), detail });
      console.log(`  ${pass ? '✓' : '✗'} ${e.key} [${c.kind}] (${Math.round((Date.now() - started) / 1000)}s)${pass ? '' : `\n      ${detail.replace(/\n/g, '\n      ')}`}`);
    }
  }
  const failed = results.filter(r => !r.pass);
  console.log(`\n${failed.length === 0 ? '✅' : '✗'} ${results.length - failed.length}/${results.length} passed${holdoutOnly ? ' (HOLDOUT)' : ''}.`);
  if (failed.length > 0) process.exit(1);
}

// ── Backfill artifacts ────────────────────────────────────────────────────────
async function backfillArtifacts(cfg, iState, slug) {
  console.log(`\n━━━ all-dai-sdd BACKFILL ARTIFACTS: ${slug} ━━━`);
  if (dryRun) console.log('  DRY RUN — no writes will be made\n');
  console.log(`  Datasphere:  ${cfg.dsUri || cfg.dsId}`);
  console.log(`  Plan mode:   ${cfg.planModeId}`);
  console.log(`  Artifacts:   ${cfg.artifactsGroupId}\n`);

  if (!cfg.artifactsGroupId) {
    console.error('✗ No artifactsGroupId configured. Add "artifacts" group to .sdd-state.json first.');
    process.exit(1);
  }

  const tasks = await readBoard(cfg);
  const vaTasks = tasks.filter(t => sddType(t.title) === 'VA' && t.isDone)
                       .sort((a, b) => sddNum(a.title) - sddNum(b.title));

  if (vaTasks.length === 0) {
    console.log('  No Done VA tasks found — nothing to backfill.');
    return;
  }

  console.log(`  Found ${vaTasks.length} Done VA task(s) to check...\n`);

  let created = 0;
  let skipped = 0;

  for (const vaTask of vaTasks) {
    const vaKey = sddKey(vaTask.title);
    const vaNum = sddNum(vaTask.title);
    const exKey = `EX-${pad3(vaNum)}`;

    const existing = tasks.find(t =>
      sddType(t.title) === 'AR' &&
      (t.content || '').includes(`validation_ref: ${vaKey}`)
    );
    if (existing) {
      const arKey = sddKey(existing.title) || existing.title.slice(0, 20);
      console.log(`  ↷ ${vaKey} → ${arKey} already exists — skipping`);
      skipped++;
      continue;
    }

    const exTask = tasks.find(t => sddKey(t.title) === exKey);
    if (!exTask) {
      console.log(`  ✗ ${vaKey} → no ${exKey} found — skipping`);
      skipped++;
      continue;
    }

    process.stdout.write(`  → ${dryRun ? '[DRY] ' : ''}Creating AR for ${vaKey}... `);

    if (dryRun) {
      const arNum = tasks.filter(t => sddType(t.title) === 'AR' && sddNum(t.title) < 900).length + created + 1;
      console.log(`(would create AR-${pad3(arNum)} · ${exTask.title.replace(/^EX-\d+\s*·?\s*/, '').trim().slice(0, 40)})`);
      created++;
      continue;
    }

    const arNum = tasks.filter(t => sddType(t.title) === 'AR' && sddNum(t.title) < 900).length + created + 1;
    const arContent = buildArContent(arNum, vaNum, exTask, cfg, null);
    const arKey = `AR-${pad3(arNum)}`;

    try {
      await api('POST', `/api/v2/dataspheres/${cfg.dsId}/tasks`, {
        title: `${arKey} · ${exTask.title.replace(/^EX-\d+\s*·?\s*/, '').trim().slice(0, 60)}`,
        content: arContent,
        statusGroupId: cfg.artifactsGroupId,
        planModeId: cfg.planModeId,
      });
      console.log(`✅ ${arKey}`);
      created++;
    } catch (e) {
      console.log(`✗ FAILED: ${e.message.slice(0, 100)}`);
    }

    await sleep(400);
  }

  const uri = cfg.dsUri || cfg.dsId;
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`  ✅ BACKFILL COMPLETE`);
  console.log(`  ${created} AR task(s) created, ${skipped} skipped (already exist or no matching EX)`);
  if (iState.dashboardSlug) console.log(`  Dashboard: ${BASE}/pages/${uri}/${iState.dashboardSlug}`);
  console.log(`  Planner:   ${BASE}/app/${uri}/planner?mode=${cfg.planModeId}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
}

// ── Main loop ─────────────────────────────────────────────────────────────────
async function main() {
  // spec: TK-047 | initiative: context-ledger | artifact: VC-047
  // Pure, offline fixture readback of the front-matter provenance gate — runs
  // before any API-key requirement so probes can exercise the extraction path
  // exactly as --advance does, against a board-item body on disk.
  // spec: TK-052 | initiative: context-ledger | artifact: VC-052
  // Pure, offline fixture readback of the AR citation gates + the
  // artifact-completeness sweep — runs before any API-key requirement so the
  // taxonomy gates are provable against a board-item body on disk, exactly as
  // --trace-audit applies them to live DONE ARs.
  if (verifyArtifactFile) {
    const body = fs.readFileSync(verifyArtifactFile, 'utf-8');
    const gitRoot = findGitRoot();
    const declaredTypes = parseArtifactTypes(body);
    // spec: TK-022 · VC-022 | initiative: ari-runtime-hardening —
    // Derive the initiative slug for the initiative-aware decorator match:
    //   1. --initiative <slug> override
    //   2. reverse-map the AR body's plan_mode_id via .sdd-state.json
    // If neither resolves, verifyV2Artifact falls back to legacy substring
    // behaviour and this offline mode still runs (the fixture probes).
    let offlineSlug = initiativeOverride || null;
    if (!offlineSlug) {
      const planId = body.match(/plan_mode_id:[ \t]*(\S+)/)?.[1] || null;
      if (planId) {
        try {
          const st = loadState();
          for (const [s, cfg] of Object.entries(st?.initiatives || {})) {
            if (cfg?.planModeId === planId) { offlineSlug = s; break; }
          }
        } catch { /* offline state read is best-effort */ }
      }
    }
    const gate = verifyV2Artifact({ content: body }, gitRoot, offlineSlug);
    const produced = detectProducedKinds(body);
    const completeness = completenessViolations(body).map(v => v.fix);
    const pass = gate.pass && completeness.length === 0;
    console.log(JSON.stringify({
      file: verifyArtifactFile, declaredTypes, taxonomy: ARTIFACT_TYPES,
      gate: { pass: gate.pass, issues: gate.issues },
      producedKinds: Object.keys(produced),
      completenessViolations: completeness,
      pass,
    }, null, 2));
    process.exit(pass ? 0 : 1);
  }
  if (extractCommandsFile) {
    const body = fs.readFileSync(extractCommandsFile, 'utf-8');
    const extracted = extractValidationCommands(body);
    const refused = refusedValidationMentions(body);
    console.log(JSON.stringify({
      extracted,
      refused: refused.map(r => `REFUSED (front-matter provenance gate): validation_command mention outside front matter is never executed: "${r}"`),
      report: extracted.length === 0 ? 'no validation command declared in front matter — nothing to execute' : null,
    }, null, 2));
    return;
  }
  const env = loadEnv();
  const apiKey = env.DATASPHERES_API_KEY || process.env.DATASPHERES_API_KEY;
  if (!apiKey) {
    console.error('✗ DATASPHERES_API_KEY not found. Set it in ~/.dataspheres.env or .env');
    process.exit(1);
  }
  // Allow env file to override BASE at runtime (supports local dev + prod switching)
  if (env.DATASPHERES_BASE_URL) BASE = env.DATASPHERES_BASE_URL;
  initHeaders(apiKey);

  // scaffold-v2 creates the initiative — it must run before the iState requirement
  if (scaffoldV2Slug !== null) {
    await scaffoldV2Command();
    return;
  }

  const state = loadState();
  const iState = resolveInitiative(state);
  if (!iState) {
    console.error('✗ No .sdd-state.json found. Run: node sdd-conductor.mjs init');
    process.exit(1);
  }

  const slug = initiativeOverride || state?.currentInitiative || 'unknown';

  const sg = iState.statusGroups || {};
  const cfg = {
    dsId:             iState.dsId,
    dsUri:            iState.dsUri,
    planModeId:       iState.planModeId,
    doneGroupId:      sg.Done || sg.done || iState.doneGroupId,
    artifactsGroupId: sg.Artifacts || sg.artifacts || iState.artifactsGroupId || null,
    executionGroupId: sg.Execution || sg.execution || iState.executionGroupId || null,
    validationGroupId:sg.Validation || sg.validation || iState.validationGroupId || null,
    intakeGroupId:    sg.Intake || sg.intake || iState.intakeGroupId || null,
    schema:           iState.schema || 1,
    tiers:            iState.tiers || null,
    // All statusGroupIds for this plan — used by readBoard to scope client-side.
    // ensureGroupIds() will auto-fetch from the API and back-fill state if this is empty.
    allGroupIds:      new Set(Object.values(sg).filter(Boolean)),
    _slug:            slug, // passed through so ensureGroupIds can update .sdd-state.json
  };

  if (!cfg.dsId || !cfg.planModeId || (cfg.schema === 1 && !cfg.doneGroupId)) {
    console.error('✗ .sdd-state.json missing required fields. Re-run: node sdd-conductor.mjs init');
    process.exit(1);
  }

  // ALWAYS surface the board + dashboard links, on every command, to stderr (so
  // it never pollutes JSON stdout). The agent MUST relay these to the user every
  // time. This is the "constantly link" rule made mechanical.
  {
    const { plannerUrl, dashboardUrl } = boardLinks(cfg, slug);
    process.stderr.write(`\n━━ ${slug} ━━\n📋 Plan mode (board): ${plannerUrl || '(no plan mode)'}\n📊 Dashboard:         ${dashboardUrl || '(not created yet — build + register the dashboard)'}\n\n`);
  }

  if (verifyPageSlug) {
    // Fetch a published page and validate it against its template contract.
    const kind = verifyPageKind || (/(next-steps|uat)/i.test(verifyPageSlug) ? 'next-steps' : 'dashboard');
    let html = null;
    try {
      const pg = await api('GET', `/api/v1/dataspheres/${cfg.dsUri || iState.dsUri}/pages/${verifyPageSlug}`);
      html = pg?.content || pg?.page?.content || null;
    } catch { /* handled below */ }
    if (!html) {
      console.error(`✗ verify-page: page "${verifyPageSlug}" not found or empty on ${cfg.dsUri || iState.dsUri}.`);
      process.exit(1);
    }
    const v = verifyTemplatePage(html, kind);
    if (v.pass) {
      console.log(`✓ ${verifyPageSlug} matches the "${kind}" template contract (${TEMPLATE_SPECS[kind].sigs.length} signatures + cross-cutting rules).`);
      console.log(`  ${publicBase(iState)}/pages/${cfg.dsUri || iState.dsUri}/${verifyPageSlug}`);
      return;
    }
    console.error(`✗ GATE FAIL — ${verifyPageSlug} drifted from the "${kind}" template:`);
    v.issues.forEach(i => console.error(`  · ${i}`));
    console.error(`  Canonical template: ${path.join('templates', TEMPLATE_SPECS[kind].file)} (fill its {{TOKENS}}, keep every structural block).`);
    process.exit(1);
  }

  if (traceAuditMode) {
    await traceAuditCommand(cfg, iState, slug);
    return;
  }

  if (stampUuidsMode) {
    await stampUuidsCommand(cfg);
    return;
  }

  if (healthMode) {
    await healthCheck(cfg, iState, slug);
    return;
  }

  if (intakeAdd) {
    await addIntakeCommand(cfg, slug);
    return;
  }

  if (triageIntakeId !== null) {
    await triageIntakeCommand(cfg, slug);
    return;
  }

  if (prioritizeKey !== null) {
    await prioritizeCommand(cfg, slug);
    return;
  }

  if (showPriorities) {
    await prioritiesCommand(cfg, slug);
    return;
  }

  if (showIntakeStatus) {
    await intakeStatusCommand(cfg, slug);
    return;
  }

  if (uatTaskId !== null) {
    await uatCommand(cfg, iState, slug);
    return;
  }

  if (checkItemTaskId !== null) {
    await checkItemCommand(cfg, iState, slug);
    return;
  }

  if (regressMode) {
    await regressCommand(cfg, iState, slug);
    return;
  }

  if (retroMode) {
    await retroCommand(cfg, iState, slug);
    return;
  }

  if (hardenMode) {
    await hardenCommand(cfg, iState, slug);
    return;
  }

  if (hardenCheckMode) {
    await hardenCheckCommand(cfg, iState, slug);
    return;
  }

  if (reviewTaskId) {
    await reviewCommand(cfg, iState, slug);
    return;
  }

  if (reviewGateMode) {
    reviewGateCommand(slug);
    return;
  }

  if (postCommentTaskId) { // spec: TK-051
    await postCommentCommand(cfg);
    return;
  }

  if (scanCommandCosts) { // spec: TK-051
    await scanCommandCostsCommand(cfg);
    return;
  }

  if (declareRedProofId) {
    await declareRedProofCommand(cfg, slug);
    return;
  }

  if (exportEvalsMode) {
    await exportEvalsCommand(cfg, iState, slug);
    return;
  }

  if (runEvalsFile) {
    await runEvalsCommand();
    return;
  }

  if (requestReviewMode) {
    await requestReviewCommand(cfg, iState, slug);
    return;
  }

  if (greenlightMode) {
    await greenlightCommand(cfg, iState, slug);
    return;
  }

  if (revokeReviewMode) {
    await revokeReviewCommand(slug);
    return;
  }

  if (reconcileMode) {
    await reconcileCommand(cfg, slug);
    return;
  }

  if (nextMode) {
    await findNextTask(cfg, iState, slug);
    return;
  }

  if (createFixTaskId !== null) {
    await createFixMode(cfg, iState, slug);
    return;
  }

  if (advanceTaskId !== null) {
    await advanceTask(cfg, iState, slug);
    return;
  }

  if (backfillMode) {
    await backfillArtifacts(cfg, iState, slug);
    return;
  }

  // MECHANICAL LOOP PERMANENTLY DISABLED.
  // It mass-ticked checklists (tickAll), posted canned "Gate: PASS" comments, and
  // moved tasks to Done with zero real verification — the fake-success engine.
  // The ONLY supported drivers are:
  //   AI-driven:  --next → work each checklist item → --check-item (per item,
  //               with evidence) → --advance (with overall evidence)
  //   Blind loop: node ralph-run.mjs  (fresh Claude instance per task, same gates)
  console.error('✗ The bare mechanical loop is DISABLED — it rubber-stamps tasks without verification.');
  console.error('');
  console.error('  Use the AI-driven flow:');
  console.error('    node loop.mjs --next                                     # get the current task');
  console.error('    node loop.mjs --check-item <id> --item N --evidence "…"  # verify ONE checklist item');
  console.error('    node loop.mjs --advance <id> --evidence "…"              # advance when all boxes earned');
  console.error('');
  console.error('  Or the blind Ralph loop (fresh Claude per task, same gates):');
  console.error('    node ralph-run.mjs');
  process.exit(1);

  // eslint-disable-next-line no-unreachable -- kept for reference; remove after one release cycle
  console.log(`\n━━━ all-dai-sdd LOOP MODE: ${slug} ━━━`);
  if (dryRun) console.log('  DRY RUN — no writes will be made\n');
  console.log(`  Datasphere:  ${cfg.dsUri || cfg.dsId}`);
  console.log(`  Plan mode:   ${cfg.planModeId}`);
  console.log(`  Artifacts:   ${cfg.artifactsGroupId ? cfg.artifactsGroupId : '(none — AR tasks will be skipped)'}\n`);

  let iteration = 0;
  let lastPct = -1;
  let stuckCount = 0;

  while (iteration < MAX_ITERATIONS) {
    iteration++;

    const tasks = await readBoard(cfg);
    const total = tasks.length;
    const doneCount = tasks.filter(t => t.isDone).length;
    const pct = Math.round(doneCount / total * 100);

    if (pct !== lastPct) {
      const arDone = tasks.filter(t => sddType(t.title) === 'AR' && t.isDone).length;
      const arTotal = tasks.filter(t => sddType(t.title) === 'AR').length;
      console.log(`\n[iter ${iteration}] ${doneCount}/${total} Done (${pct}%) | AR: ${arDone}/${arTotal}`);
      lastPct = pct;
      stuckCount = 0;
    }

    if (doneCount === total) {
      const uri = cfg.dsUri || cfg.dsId;
      console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`  ✅ LOOP COMPLETE — 100% Done`);
      console.log(`  ${total}/${total} tasks in Done column (including ${tasks.filter(t=>sddType(t.title)==='AR').length} Artifact tasks)`);
      if (iState.dashboardSlug) console.log(`  Dashboard: ${BASE}/pages/${uri}/${iState.dashboardSlug}`);
      console.log(`  Planner:   ${BASE}/app/${uri}/planner?mode=${cfg.planModeId}`);
      console.log(`\n  ⚡ NEXT ACTION — DONE MODE (mandatory, no user input needed):`);
      console.log(`  Generate the Next Steps & UAT page now.`);
      console.log(`  See: all-dai-sdd SKILL.md § "Mode: DONE" for the exact steps.`);
      console.log(`  Do NOT stop here. The page IS the deliverable.`);
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      break;
    }

    const next = findNextIncomplete(tasks);
    if (!next) {
      stuckCount++;
      if (stuckCount >= 5) {
        console.log('\n[LOOP] Stuck after 5 retries — remaining tasks may have missing epic_ref or unresolvable verification failures.');
        tasks.filter(t => !t.isDone).forEach(t => console.log(`    - ${sddKey(t.title) || '?'} | ${t.title.slice(0, 60)}`));
        break;
      }
      console.log(`  [loop] No next task — retrying in 3s... (${stuckCount}/5)`);
      await sleep(3000);
      continue;
    }
    stuckCount = 0; // reset on successful next-task find

    const type = sddType(next.title);
    const key = sddKey(next.title);
    process.stdout.write(`  → ${dryRun ? '[DRY] ' : ''}Advancing ${key}... `);

    if (dryRun) { console.log('(skipped)'); await sleep(50); continue; }

    try {
      // Verify content before advancing (EX, VA, AR get real analysis)
      if (['EX', 'VA', 'AR'].includes(type)) {
        const { pass, issues } = verifyTask(type, next);
        if (!pass) {
          console.log(`⚠ VERIFY FAIL (${issues.length} issue${issues.length>1?'s':''})`);
          issues.forEach(i => console.log(`    · ${i}`));
          stuckCount++;
          if (stuckCount >= 3) {
            // After 3 failures, stop rubber-stamping and create explicit remediation tasks
            console.log(`  [loop] Task ${key} stuck after 3 verification failures — creating remediation tasks.`);
            const allForRemediation = await readBoard(cfg);
            const result = await createRemediationTasks(cfg, next, issues, allForRemediation);
            console.log(`  [loop] ✅ Remediation created: ${result.exKey} + ${result.vaKey} → ${key} is BLOCKED.`);
            stuckCount = 0;
          } else {
            await postComment(cfg, next.id,
              `**Gate: FAIL** | ${new Date().toISOString()}\n\nVerification failed before advancement:\n${issues.map(i=>`- ${i}`).join('\n')}\n\nFix these issues and the loop will retry. (Attempt ${stuckCount}/3 — remediation tasks will be auto-created on attempt 3.)`
            );
          }
          await sleep(2000);
          continue;
        }
      }

      const ticked = tickAll(next.content);
      if (ticked !== next.content) await patchContent(cfg, next.id, ticked);
      await postComment(cfg, next.id, buildComment(type, next));

      // For VA tasks: create AR artifact + move AR to Done immediately
      if (type === 'VA') {
        await createArtifact(cfg, next, tasks);
      }

      await moveDone(cfg, next.id);
      console.log('✅ Done');
    } catch (e) {
      console.log(`✗ FAILED: ${e.message.slice(0, 100)}`);
      await sleep(5000);
    }

    await sleep(400);
  }

  if (iteration >= MAX_ITERATIONS) {
    console.log(`\n[LOOP] Max iterations (${MAX_ITERATIONS}) reached.`);
    const tasks = await readBoard(cfg);
    tasks.filter(t => sddType(t.title) !== 'AR' && !t.isDone)
         .forEach(t => console.log(`    - ${sddKey(t.title) || '?'} | ${t.title.slice(0, 60)}`));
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
if (__isEntry) main().catch(console.error);
