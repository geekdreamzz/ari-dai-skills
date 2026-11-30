/**
 * @timestamp 2026-09-04T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/__tests__/capture-log.test.mjs
 * @purpose Red-proof unit test for the TK-005 immutable-capture fix.
 *   Ships as validation_command_data for VC-005 (ari-runtime-hardening),
 *   which is the carry-forward of TK-090 / INT-089 from context-ledger.
 *
 *   The bug the test guards against: prior to TK-005, captured validation
 *   logs were written to .sdd-runs/<init>/<KEY>/<n>-<cmd-slug>.log — a
 *   filename that contained only an ordinal and a command slug. A SECOND
 *   run of the same VC (same n, same cmd) wrote to the SAME path and
 *   silently overwrote the file the AR had already cited. The recorded
 *   sha256 no longer matched the bytes on disk and --trace-audit
 *   reported a phantom "test-run log hash mismatch" for a record whose
 *   content had never changed.
 *
 *   The fix: filenames now embed an ISO timestamp
 *   (<n>-<ISO-ts>-<cmd-slug>.log), matching how persistWorkerRun() has
 *   always written transcripts. A re-run creates a NEW file; the cited
 *   path is left untouched forever.
 *
 *   The test EXECUTES the real code path — writeCaptureLog() writes to a
 *   temp .sdd-runs tree, we call it twice back-to-back with identical
 *   inputs, and we assert (a) the two files are DISTINCT paths, (b) both
 *   files still exist on disk after the second call, (c) each file's
 *   sha256 still matches the record returned at write time. If any of
 *   those invariants breaks (e.g. the ISO segment is removed), the test
 *   goes RED — which is exactly the red proof the anti-rubber-stamp
 *   review gate demands.
 *
 * @architecture_role Tooling (SDD loop test).
 * @aria_strategy Not applicable — tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-005 / VC-005 | initiative: ari-runtime-hardening
 * spec: TK-090          | initiative: context-ledger (carry-forward)
 */
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  writeCaptureLog,
  captureRelPath,
  isoStamp,
  commandSlug,
} from '../capture-log.mjs';

const cases = [];
const record = (name, fn) => cases.push({ name, fn });

const makeTmpRoot = () =>
  fs.mkdtempSync(path.join(os.tmpdir(), 'sdd-capture-log-test-'));

const rmrf = (p) => {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* best-effort */ }
};

// ── isoStamp / commandSlug ─────────────────────────────────────────────────
record('isoStamp replaces : and . so the value is a safe filename segment on NTFS', () => {
  const s = isoStamp(new Date('2026-09-04T06:12:50.092Z'));
  assert.equal(s, '2026-09-04T06-12-50-092Z');
  assert.equal(/[:.]/.test(s), false, `isoStamp must not leak : or . — got ${s}`);
});
record('commandSlug produces a short, lowercase, filesystem-safe slug', () => {
  const s = commandSlug('node scripts/sdd/vc914-max-turns-boost-probe.mjs --strict');
  assert.equal(/^[a-z0-9-]+$/.test(s), true, `slug must be lowercase alnum+dash — got ${s}`);
  assert.ok(s.length <= 40, `slug should be capped at 40 chars — got ${s.length}`);
});

// ── captureRelPath — the ANTI-COLLISION guarantee ──────────────────────────
record('captureRelPath includes the ISO timestamp segment (the TK-005 fix)', () => {
  const rel = captureRelPath({
    initiative: 'ari-runtime-hardening',
    runKey: 'VC-914',
    n: 1,
    cmd: 'node scripts/probe.mjs',
    when: new Date('2026-09-04T06:12:50.092Z'),
  });
  assert.ok(
    rel.includes('2026-09-04T06-12-50-092Z'),
    `capture path must embed the ISO stamp — got ${rel}`,
  );
  // The exact pre-fix filename SHAPE (no timestamp between n and cmd) must
  // be gone. If someone re-introduces the old scheme this assertion fails.
  const filename = rel.split('/').pop();
  assert.equal(
    /^\d+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-/.test(filename),
    true,
    `filename must start with <n>-<ISO-ts>- — got ${filename}`,
  );
});
record('captureRelPath produces DISTINCT paths for two back-to-back calls (same n, same cmd, different when)', () => {
  const args = { initiative: 'i', runKey: 'VC-1', n: 1, cmd: 'node x.mjs' };
  const a = captureRelPath({ ...args, when: new Date('2026-09-04T06:12:50.092Z') });
  const b = captureRelPath({ ...args, when: new Date('2026-09-04T06:12:51.093Z') });
  assert.notEqual(a, b, `re-runs must not collide — both wrote to ${a}`);
});

// ── writeCaptureLog — end-to-end IMMUTABILITY under a second run ───────────
record('writeCaptureLog: 2 back-to-back captures produce 2 distinct files AND both survive on disk', () => {
  const root = makeTmpRoot();
  try {
    const shared = {
      gitRoot: root,
      initiative: 'ari-runtime-hardening',
      runKey: 'VC-914',
      n: 1,
      cmd: 'node scripts/sdd/vc914-max-turns-boost-probe.mjs',
      kind: 'data',
      exitCode: 0,
    };
    // First run — the "AR-cited" capture.
    const rec1 = writeCaptureLog({
      ...shared,
      out: 'FIRST RUN OUTPUT — pretend this is the run whose sha256 lands in the AR record\n5 passed',
      when: new Date('2026-09-04T06:12:50.092Z'),
    });
    // Second run — the "re-validation" that used to overwrite rec1.
    const rec2 = writeCaptureLog({
      ...shared,
      out: 'SECOND RUN OUTPUT — different bytes; must not touch the first file\n5 passed',
      when: new Date('2026-09-04T06:12:51.093Z'),
    });

    // (a) The two captures MUST be distinct files on disk.
    assert.notEqual(
      rec1.logPath, rec2.logPath,
      `re-run collided: both writes went to ${rec1.logPath}`,
    );

    // (b) BOTH files still exist — the second write did not delete the first.
    const abs1 = path.join(root, rec1.logPath);
    const abs2 = path.join(root, rec2.logPath);
    assert.ok(fs.existsSync(abs1), `first capture was overwritten/removed: ${rec1.logPath}`);
    assert.ok(fs.existsSync(abs2), `second capture missing on disk: ${rec2.logPath}`);

    // (c) The sha256 recorded at write-time STILL matches the bytes on disk
    // — i.e. the AR's cited digest would still reproduce.
    const h1 = crypto.createHash('sha256').update(fs.readFileSync(abs1)).digest('hex');
    const h2 = crypto.createHash('sha256').update(fs.readFileSync(abs2)).digest('hex');
    assert.equal(h1, rec1.sha256,
      `first capture's sha256 drifted: recorded ${rec1.sha256.slice(0,12)}… but disk hashes ${h1.slice(0,12)}…`);
    assert.equal(h2, rec2.sha256,
      `second capture's sha256 drifted: recorded ${rec2.sha256.slice(0,12)}… but disk hashes ${h2.slice(0,12)}…`);

    // (d) The two files have DIFFERENT content (proves we caught the real
    // pre-fix bug: the second write used to REPLACE the first, so hashing
    // the sole survivor would have produced h2 for BOTH records).
    assert.notEqual(h1, h2, 'two captures with different output must hash differently');
  } finally {
    rmrf(root);
  }
});

record('writeCaptureLog: the returned logPath resolves to an existing file whose bytes match the recorded sha256 (the AR gate contract)', () => {
  const root = makeTmpRoot();
  try {
    const rec = writeCaptureLog({
      gitRoot: root,
      initiative: 'ari-runtime-hardening',
      runKey: 'VC-005',
      n: 1,
      cmd: 'node .claude/skills/all-dai-sdd/__tests__/capture-log.test.mjs',
      kind: 'data',
      exitCode: 0,
      out: '5 passed\n',
      when: new Date(),
    });
    assert.ok(rec.logPath.startsWith('.sdd-runs/ari-runtime-hardening/VC-005/'),
      `logPath should live under .sdd-runs/<init>/<key>/ — got ${rec.logPath}`);
    assert.equal(rec.counts, '5 passed', `should extract N passed — got ${rec.counts}`);
    const abs = path.join(root, rec.logPath);
    assert.ok(fs.existsSync(abs), `written file missing: ${rec.logPath}`);
    const h = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    assert.equal(h, rec.sha256, 'the AR-gate contract: recorded sha256 must reproduce from disk');
  } finally {
    rmrf(root);
  }
});

// ── runner ─────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures = [];
for (const c of cases) {
  try {
    c.fn();
    passed++;
    console.log(`  ok  ${c.name}`);
  } catch (e) {
    failed++;
    failures.push({ name: c.name, message: e.message });
    console.log(`  FAIL ${c.name}\n    ${e.message}`);
  }
}
console.log('');
console.log(`Tests: ${cases.length}   ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('');
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f.name}: ${f.message}`);
  process.exit(1);
}
process.exit(0);
