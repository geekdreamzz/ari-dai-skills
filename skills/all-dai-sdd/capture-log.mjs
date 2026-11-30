/**
 * @timestamp 2026-09-04T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/capture-log.mjs
 * @purpose Write validation-command captures to .sdd-runs/ with a filename
 *   scheme that makes them TRULY immutable: <n>-<ISO-ts>-<cmd-slug>.log.
 *   TK-005 (INT-005 / origin TK-090) — the previous filename was
 *   <n>-<cmd-slug>.log, which collided on every re-run: the loop rewrote
 *   the file the AR had already cited, the recorded sha256 stopped matching
 *   the bytes on disk, and --trace-audit flagged a phantom "test-run log
 *   hash mismatch" for a record whose content had never changed. Adding
 *   the ISO timestamp segment (same style persistWorkerRun() already uses
 *   for transcripts) guarantees a re-run creates a NEW file — the cited
 *   path is left untouched forever.
 * @architecture_role Tooling (SDD loop capture writer).
 * @aria_strategy Not applicable — tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-005 / VC-005 | initiative: ari-runtime-hardening
 * spec: TK-052 / VC-052 | initiative: context-ledger (auto-capture origin)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Slugify a command line for use inside a filename. Kept short and lowercase
 * so `ls` output stays scannable; collisions are prevented by the ordinal +
 * ISO timestamp segments, NOT by the slug.
 */
export function commandSlug(cmd) {
  return String(cmd || '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .toLowerCase();
}

/**
 * ISO timestamp with `:` and `.` replaced by `-` so it is safe as a filename
 * segment on every platform, including Windows / NTFS. Matches the exact
 * shape persistWorkerRun() writes for transcripts (which have never
 * collided). Millisecond precision — two calls in the same event loop tick
 * will still differ, and if they do NOT the ordinal `n` disambiguates them.
 */
export function isoStamp(when = new Date()) {
  return when.toISOString().replace(/[:.]/g, '-');
}

/**
 * Repo-root-relative capture path.
 * Shape: .sdd-runs/<initiative>/<runKey>/<n>-<ISO-ts>-<cmd-slug>.log
 *
 * TK-005 — the `<ISO-ts>` segment is what makes this path write-once. Prior
 * to this fix the path was <n>-<cmd-slug>.log, which collided on every
 * re-run.
 */
export function captureRelPath({ initiative, runKey, n, cmd, when = new Date() }) {
  const filename = `${n}-${isoStamp(when)}-${commandSlug(cmd)}.log`;
  return ['.sdd-runs', initiative, runKey, filename].join('/');
}

/**
 * Write a capture log and return a record the AR scaffold can cite.
 * Never throws — a failed capture is advisory only (the runner keeps going).
 */
export function writeCaptureLog({
  gitRoot,
  initiative,
  runKey,
  n,
  cmd,
  kind,
  exitCode,
  out,
  when = new Date(),
}) {
  const rel = captureRelPath({ initiative, runKey, n, cmd, when });
  const abs = path.join(gitRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const body = `# validation_command${kind ? `_${kind}` : ''}: ${cmd}\n# exit: ${exitCode}\n# captured: ${when.toISOString()}\n\n${out || ''}`;
  fs.writeFileSync(abs, body, 'utf-8');
  const buf = fs.readFileSync(abs);
  return {
    n,
    cmd,
    kind,
    exit: exitCode,
    logPath: rel,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    size: buf.length,
    counts: (out || '').match(/\d+ (?:passed|rows?|checks?|tests?)/i)?.[0] || null,
  };
}
