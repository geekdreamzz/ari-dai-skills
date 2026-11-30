/**
 * @timestamp 2026-09-03T11:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/worker-exec.mjs
 * @purpose Run a stream-json worker and stop waiting once it has actually finished.
 *   ralph-run.mjs used spawnSync, which waits on process EXIT. On 2026-09-03 VC-034
 *   emitted its terminal result record at 18.2m (error_max_turns, 101 turns) and the
 *   process then sat there; spawnSync did not return until the 45m ceiling, so the
 *   runner burned 27 minutes of dead wall clock and reported "TIMEOUT - the agent made
 *   no progress", which was false - it had finished. Worse, the max-turns retry path
 *   keys off the result text, so the boost never engaged.
 *   This waits on the STREAM instead: the first line that parses as {"type":"result"}
 *   means the worker is done. We give it a short grace period to flush, then kill the
 *   whole tree (on win32 the child is cmd.exe, so the shim must die too) and return.
 * @architecture_role Tooling (SDD loop runner).
 * @aria_strategy Not applicable - tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-070 / VC-908 | initiative: context-ledger
 */
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

/** A stream-json terminal record: `{"type":"result", ...}` on its own line. */
export function findResultRecord(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{') || !t.includes('"type"')) continue;
    let j;
    try { j = JSON.parse(t); } catch { continue; }
    if (j && j.type === 'result') return j;
  }
  return null;
}

export function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch { /* already gone */ }
}

/**
 * Same result shape as spawnSync ({ stdout, stderr, status, error, pid }) plus:
 *   resultRecord   - the parsed terminal record, when the stream produced one
 *   finishedEarly  - true when we stopped on the record rather than on exit
 *   reclaimedMs    - wall clock saved by not waiting for a process that was done
 */
export function runWorker({ exe, args, input, timeoutMs, cwd, shell = false, graceMs = 5000, onFirstResult }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(exe, args, { cwd, shell, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let resultRecord = null;
    let resultAt = 0;
    let graceTimer = null;
    let timeoutTimer = null;
    let scanFrom = 0;

    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      clearTimeout(timeoutTimer);
      resolve({
        stdout, stderr, pid: child.pid, resultRecord,
        finishedEarly: false, reclaimedMs: 0,
        status: child.exitCode ?? null, error: undefined,
        ...extra,
      });
    };

    child.stdout.on('data', (b) => {
      stdout += b.toString();
      if (resultRecord) return;
      // Only scan the unscanned tail, minus a partial-line remainder.
      const tail = stdout.slice(scanFrom);
      const lastNl = tail.lastIndexOf('\n');
      if (lastNl < 0) return;
      const rec = findResultRecord(tail.slice(0, lastNl));
      scanFrom += lastNl + 1;
      if (!rec) return;
      resultRecord = rec;
      resultAt = Date.now();
      if (typeof onFirstResult === 'function') { try { onFirstResult(rec); } catch { /* reporting only */ } }
      // The worker is done. Let it flush, then take the tree down so the runner
      // does not sit on a finished process until its ceiling.
      graceTimer = setTimeout(() => {
        killTree(child.pid);
        finish({ finishedEarly: true, reclaimedMs: Math.max(0, (timeoutMs ?? 0) - (Date.now() - started)), status: 0 });
      }, graceMs);
    });
    child.stderr.on('data', (b) => { stderr += b.toString(); });

    child.on('error', (error) => finish({ error, status: null }));
    child.on('close', (code) => finish({
      status: code,
      finishedEarly: Boolean(resultRecord) && resultAt > 0 && Date.now() - resultAt >= graceMs,
    }));

    if (timeoutMs) {
      timeoutTimer = setTimeout(() => {
        killTree(child.pid);
        const error = new Error('ETIMEDOUT');
        error.code = 'ETIMEDOUT';
        finish({ error, status: null });
      }, timeoutMs);
    }

    if (input != null) {
      child.stdin.on('error', () => { /* worker may close stdin first */ });
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

// spec: TK-076 / VC-914 | initiative: context-ledger
// Decide max-turns from the PARSED terminal record, never from a substring window.
// The old test was /reached max turns|error_max_turns/ over the last 2000 chars of raw
// output. Under stream-json the terminal record is ONE json line - measured at 14528
// characters, with the subtype at offset 28 - so slice(-2000) lands inside the usage
// object and never sees it. An out-of-turns run also has an empty result field, so the
// final text is no help either. The boost therefore never fired: VC-034 burned 18.2
// minutes at 9.49 USD and VC-035 15.9 minutes at 8.04 USD, each re-served at the SAME
// budget, so a task needing more turns could never get them. The text test stays as a
// fallback for the legacy plain --print path, which has no record to parse.
export function hitMaxTurns(resultRecord, text) {
  if (resultRecord && typeof resultRecord === 'object') {
    if (resultRecord.subtype === 'error_max_turns') return true;
    // A record that parsed and says something else is authoritative - do not guess
    // from prose that may merely quote the phrase.
    if (resultRecord.subtype) return false;
  }
  return /reached max turns|error_max_turns/i.test(String(text || ''));
}

// spec: TK-080 / VC-918 | initiative: context-ledger
// True only when `moduleUrl` IS the file node was asked to run. ralph-run.mjs and
// loop.mjs call main() at import time; on 2026-09-03 a probe imported one of them for a
// single helper and started a rogue loop against the live board, with
// --dangerously-skip-permissions and defaults nobody chose. It lives HERE, in the
// import-safe module, so a guard can exercise it without spawning anything.
export function isProcessEntry(moduleUrl, argv1) {
  if (!argv1) return false;              // no entry script: never auto-run
  try {
    const self = moduleUrl.startsWith('file:')
      ? decodeURIComponent(new URL(moduleUrl).pathname).replace(/^\/([A-Za-z]:)/, '$1')
      : moduleUrl;
    const norm = (p) => path.resolve(String(p)).replace(/\\/g, '/').toLowerCase();
    return norm(self) === norm(argv1);
  } catch {
    return false;                        // unparseable: prefer inert over rogue
  }
}

// spec: TK-094 / VC-932 | initiative: context-ledger
// spec: TK-001 / VC-001 | initiative: ari-runtime-hardening — carried forward, same
//   classifier, now covered by a red-proof unit test at
//   .claude/skills/all-dai-sdd/__tests__/classify-worker-failure.test.mjs.
// The runner had ONE failure bucket where it needs several. On 2026-09-03 three
// transient 'API Error: 529 Overloaded' responses halted the whole loop: none was a
// task failure, the API was healthy again minutes later, and because the run had
// previously hit max turns the runner ALSO kept the x2 turn boost - escalating turns
// against an overloaded API, a lever that cannot possibly help. Eight attempts on
// VC-929 cost ~30 minutes of wall clock for zero progress.
//   'infrastructure' -> retry the SAME task at the SAME budget, after a backoff, and
//                      do NOT count it toward the consecutive-failure halt.
//   'max-turns'      -> the budget really was exhausted; escalate TURNS.
//   'task'           -> a genuine failure; count it.
const INFRA_PATTERNS = [
  /API Error: 5\d\d/i, /\b529\b/, /\b503\b/, /\b502\b/, /\b429\b/,
  /overloaded/i, /rate.?limit/i, /service unavailable/i, /bad gateway/i,
  /ECONNRESET/i, /ECONNREFUSED/i, /ETIMEDOUT/i, /socket hang up/i, /fetch failed/i,
];
export function classifyWorkerFailure(resultRecord, text) {
  const t = String(text || '');
  // Infrastructure wins over max-turns: a 529 on a previously-boosted run is still a 529.
  if (INFRA_PATTERNS.some((re) => re.test(t))) return 'infrastructure';
  if (hitMaxTurns(resultRecord, t)) return 'max-turns';
  return 'task';
}
/** Exponential backoff for an infrastructure retry: 30s, 60s, 120s, capped at 5m. */
export function infraBackoffMs(attempt) {
  return Math.min(300000, 30000 * Math.pow(2, Math.max(0, attempt - 1)));
}
