/**
 * all-dai-sdd — HARDENING (owner concept 2026-09-02)
 *
 * "After 100% validation we assess what components or patterns/conventions are
 *  centralized and can never be broken... and then we write gates/scans that
 *  protect certain file directories to enforce those components/modules and/or
 *  patterns/conventions."
 *
 * A validated board proves the work landed ONCE. Hardening makes it stay landed:
 * every centralized component, pattern or convention the initiative established
 * (or leaned on) is declared as an INVARIANT bound to the directories that could
 * break it, with a runnable GUARD that goes red when they do. The manifest is the
 * long-lived binding; the guards are permanent members of the repo wall; the
 * commit gate (sdd-guard-gate.mjs) runs the guards whose protected paths are
 * staged. Protocol graduation (2026-08-28) covered ephemeral construction gates;
 * hardening covers what must outlive the board.
 *
 * Shared by loop.mjs (--harden / --harden-check / the 100% close-out gate) and
 * sdd-guard-gate.mjs (pre-commit). No side effects at import.
 */
import fs from 'fs';
import path from 'path';
import { execSync, execFileSync } from 'child_process';

export const HARDENING_ID_RE = /^HG-\d{3}$/;
export const INVARIANT_KINDS = ['component', 'pattern', 'convention'];
export const SOURCE_RE = /^(VC|TK|IN|INT|RS|EP)-\d+/;
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$|\/__tests__\/|\/tests\//;
const SRC_EXT_RE = /\.(ts|tsx|js|mjs|cjs)$/;

// ── path helpers ─────────────────────────────────────────────────────────────
export function norm(p) { return String(p || '').replace(/\\/g, '/').replace(/^\.\//, ''); }

/** Minimal glob → RegExp: `**` any depth, `*` within a segment, `?` one char. */
export function globToRegex(glob) {
  const g = norm(glob);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (/[.+^${}()|[\]\\]/.test(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp('^' + re + '$');
}

/** The literal prefix of a glob (everything before the first wildcard). */
export function globPrefix(glob) {
  const g = norm(glob);
  const i = g.search(/[*?]/);
  return (i === -1 ? g : g.slice(0, i)).replace(/\/+$/, '');
}

export function listRepoFiles(gitRoot) {
  try {
    return execSync('git ls-files', { cwd: gitRoot, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n').map(norm).filter(Boolean);
  } catch { return []; }
}

export function stagedFiles(gitRoot) {
  try {
    return execSync('git diff --cached --name-only --diff-filter=ACMR', { cwd: gitRoot, encoding: 'utf-8' })
      .split('\n').map(norm).filter(Boolean);
  } catch { return []; }
}

/** Which of `files` fall under any of the `protects` globs. */
export function matchProtected(files, protects) {
  const res = (protects || []).map(globToRegex);
  return files.filter(f => res.some(r => r.test(norm(f))));
}

// ── assessment: what did this board touch, and what already guards it ────────
/** Count production importers of a src module (quoted module-path match, same rule as moduleIsWired). */
export function importerCount(gitRoot, rel) {
  const r = norm(rel);
  if (!/^src\/.+/.test(r) || !SRC_EXT_RE.test(r) || TEST_FILE_RE.test(r)) return 0;
  const base = path.basename(r).replace(SRC_EXT_RE, '');
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // execFileSync: no shell, so the quote class survives cmd.exe/PowerShell/sh alike. git grep exits 1 on no match.
  try {
    const out = execFileSync('git', ['grep', '-lE', `['"][^'"]*[/.]${esc}['"]`, '--', 'src'], { cwd: gitRoot, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map(norm).filter(f => f && f !== r && !TEST_FILE_RE.test(f)).length;
  } catch { return 0; }
}

/** Test files in the repo that mention a path (dir prefix or file) literally. */
export function guardsMentioning(gitRoot, repoFiles, needle) {
  const n = norm(needle);
  const hits = [];
  for (const f of repoFiles) {
    if (!TEST_FILE_RE.test(f) || !SRC_EXT_RE.test(f)) continue; // runnable tests only, not fixtures/baselines
    let text;
    try { text = fs.readFileSync(path.join(gitRoot, f), 'utf-8'); } catch { continue; }
    if (text.includes(n) || text.includes(path.basename(n))) hits.push(f);
  }
  return hits;
}

/**
 * Group the files a board cited (AR code citations) into directories, count how
 * centralized each file is (production importers) and which existing test files
 * already mention it. The executor declares invariants FROM this surface; the
 * check refuses a surface directory that is neither protected nor waived.
 */
export function assessSurface(gitRoot, citedFiles, opts = {}) {
  const repoFiles = opts.repoFiles || listRepoFiles(gitRoot);
  const byDir = new Map();
  for (const raw of citedFiles) {
    const f = norm(raw);
    if (TEST_FILE_RE.test(f)) continue;
    if (!fs.existsSync(path.join(gitRoot, f))) continue;
    const dir = path.posix.dirname(f);
    if (!byDir.has(dir)) byDir.set(dir, { dir, files: [], existingGuards: new Set() });
    const entry = byDir.get(dir);
    const importers = importerCount(gitRoot, f);
    const guards = guardsMentioning(gitRoot, repoFiles, f);
    guards.forEach(g => entry.existingGuards.add(g));
    entry.files.push({ file: f, importers, centralized: importers >= (opts.centralizedAt ?? 3), existingGuards: guards });
  }
  return [...byDir.values()]
    .map(e => ({ ...e, existingGuards: [...e.existingGuards].sort(), unguarded: e.files.filter(x => x.existingGuards.length === 0).map(x => x.file) }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

// ── verification: is the manifest a real wall? ───────────────────────────────
export function runGuard(gitRoot, cmd, timeoutMs = 600000) {
  const started = Date.now();
  try {
    const out = execSync(cmd, { cwd: gitRoot, encoding: 'utf-8', stdio: 'pipe', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return { pass: true, ms: Date.now() - started, tail: String(out).split('\n').slice(-6).join('\n') };
  } catch (e) {
    const out = `${e.stdout || ''}\n${e.stderr || ''}`;
    return { pass: false, ms: Date.now() - started, tail: out.split('\n').filter(Boolean).slice(-12).join('\n') };
  }
}

/**
 * Verify a hardening manifest. Every issue is a reason the wall is not a wall:
 *   - an invariant without a protected directory protects nothing;
 *   - a guard that does not name the invariant cannot be traced back to it;
 *   - a guard that never mentions a protected path is not scanning that path;
 *   - a guard with no red proof was never seen to fail, so it may pass vacuously;
 *   - a surface directory the board touched that no invariant protects is the
 *     silent gap this whole phase exists to close (waive it BY NAME with a why).
 * With `run: true` every guardCommand is executed and must exit 0.
 */
export function verifyHardeningManifest(gitRoot, manifest, opts = {}) {
  const issues = [];
  const results = [];
  const inv = Array.isArray(manifest?.invariants) ? manifest.invariants : [];
  const repoFiles = opts.repoFiles || listRepoFiles(gitRoot);
  if (!manifest || typeof manifest !== 'object') return { pass: false, issues: ['manifest is not an object'], results };
  if (inv.length === 0) issues.push('no invariants declared - a validated board always establishes at least one component, pattern or convention worth protecting');

  const seen = new Set();
  const protectedDirs = new Set();
  const isStub = (v) => typeof v === 'string' && /^<[^>]*>$/.test(v.trim());
  const stubFields = (obj, tag) => {
    for (const [k, v] of Object.entries(obj || {})) {
      if (isStub(v) || (Array.isArray(v) && v.some(isStub)) || (typeof v === 'string' && v.includes('|') && ['kind'].includes(k))) issues.push(`${tag}: ${k} is still the template placeholder`);
    }
  };
  for (const [i, x] of inv.entries()) {
    const tag = x?.id || `#${i + 1}`;
    stubFields(x, tag);
    if (!HARDENING_ID_RE.test(x?.id || '')) issues.push(`${tag}: id must match HG-NNN`);
    if (seen.has(x?.id)) issues.push(`${tag}: duplicate id`);
    seen.add(x?.id);
    if (!INVARIANT_KINDS.includes(x?.kind)) issues.push(`${tag}: kind must be one of ${INVARIANT_KINDS.join('|')}`);
    if (!x?.name || String(x.name).trim().length < 4) issues.push(`${tag}: name missing`);
    if (!x?.statement || String(x.statement).trim().length < 40) issues.push(`${tag}: statement must state the invariant in >=40 chars (what can never be broken, and by whom)`);
    if (!x?.source || !SOURCE_RE.test(String(x.source))) issues.push(`${tag}: source must cite the board item that established it (VC-NNN / TK-NNN / IN-NNN / INT-NNN)`);
    if (!x?.redProof || String(x.redProof).trim().length < 40) issues.push(`${tag}: redProof must describe the mutation that made the guard FAIL (>=40 chars) - a guard never seen red may pass vacuously`);

    const protects = Array.isArray(x?.protects) ? x.protects.map(norm).filter(Boolean) : [];
    if (protects.length === 0) issues.push(`${tag}: protects[] is empty - an invariant must bind to the directories/files that could break it`);
    const covered = matchProtected(repoFiles, protects);
    if (protects.length > 0 && covered.length === 0) issues.push(`${tag}: protects[] resolves to zero tracked files (${protects.join(', ')})`);
    protects.forEach(p => protectedDirs.add(globPrefix(p)));

    const guard = norm(x?.guard);
    const guardAbs = guard ? path.join(gitRoot, guard) : null;
    if (!guard) issues.push(`${tag}: guard (test file path) missing`);
    else if (!fs.existsSync(guardAbs)) issues.push(`${tag}: guard file missing on disk: ${guard}`);
    else {
      if (!TEST_FILE_RE.test(guard)) issues.push(`${tag}: guard must be a test/scan file (*.test.* | *.spec.* | __tests__/) so it is a permanent wall member, not a one-off script: ${guard}`);
      const text = fs.readFileSync(guardAbs, 'utf-8');
      if (x?.id && !text.includes(x.id)) issues.push(`${tag}: guard ${guard} does not contain the literal "${x.id}" - the guard must name the invariant it enforces`);
      const mentionsProtected = protects.some(p => {
        const pre = globPrefix(p);
        return pre && (text.includes(pre) || text.includes(path.basename(pre)));
      });
      if (!mentionsProtected) issues.push(`${tag}: guard ${guard} never mentions any protected path (${protects.map(globPrefix).join(', ')}) - it is not scanning what it claims to protect`);
    }
    if (!x?.guardCommand || !/\S/.test(x.guardCommand)) issues.push(`${tag}: guardCommand missing (the exact command the commit gate runs)`);
    else if (guard && !String(x.guardCommand).includes(path.basename(guard))) issues.push(`${tag}: guardCommand does not run the guard file (${path.basename(guard)})`);

    if (opts.run && x?.guardCommand && guard && fs.existsSync(guardAbs)) {
      const r = runGuard(gitRoot, x.guardCommand, opts.timeoutMs);
      results.push({ id: x.id, pass: r.pass, ms: r.ms, tail: r.tail });
      if (!r.pass) issues.push(`${tag}: guard RED - ${x.guardCommand}\n${r.tail}`);
    }
  }

  // Surface coverage: every directory the board touched is protected or waived by name.
  const surface = Array.isArray(manifest?.surface) ? manifest.surface : [];
  const waived = Array.isArray(manifest?.waived) ? manifest.waived : [];
  for (const w of waived) {
    stubFields(w, `waived ${w?.dir || '?'}`);
    if (!w?.dir) issues.push('waived[] entry without dir');
    if (!w?.why || String(w.why).trim().length < 30) issues.push(`waived ${w?.dir || '?'}: why must explain in >=30 chars what makes this directory not worth a guard`);
  }
  const waivedDirs = new Set(waived.map(w => norm(w?.dir)));
  for (const s of surface) {
    const dir = norm(s?.dir);
    if (!dir) continue;
    const isProtected = [...protectedDirs].some(p => p && (dir === p || dir.startsWith(p + '/') || p.startsWith(dir + '/')));
    if (!isProtected && !waivedDirs.has(dir)) {
      issues.push(`surface directory ${dir} (${(s.files || []).length} cited file(s)) is neither protected by an invariant nor waived by name`);
    }
  }
  return { pass: issues.length === 0, issues, results, invariants: inv.length, protectedDirs: [...protectedDirs].sort() };
}

/** Invariants (across manifests) whose protected paths intersect `files`. */
export function invariantsForFiles(gitRoot, manifests, files) {
  const hits = [];
  for (const { manifestPath, manifest } of manifests) {
    for (const x of manifest?.invariants || []) {
      const touched = matchProtected(files, x.protects || []);
      if (touched.length) hits.push({ manifestPath, initiative: manifest.initiative || null, invariant: x, touched });
    }
  }
  return hits;
}

/** All hardening manifests registered in .sdd-state.json (every initiative — invariants are permanent). */
export function loadAllManifests(gitRoot) {
  const statePath = path.join(gitRoot, '.sdd-state.json');
  if (!fs.existsSync(statePath)) return [];
  let state;
  try { state = JSON.parse(fs.readFileSync(statePath, 'utf-8')); } catch { return []; }
  const out = [];
  for (const [slug, i] of Object.entries(state.initiatives || {})) {
    if (!i?.hardeningManifest) continue;
    const abs = path.join(gitRoot, i.hardeningManifest);
    if (!fs.existsSync(abs)) continue;
    try { out.push({ slug, manifestPath: i.hardeningManifest, manifest: JSON.parse(fs.readFileSync(abs, 'utf-8')) }); } catch { /* unreadable → skip, loop.mjs reports it */ }
  }
  return out;
}
