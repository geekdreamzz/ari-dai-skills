#!/usr/bin/env node
/**
 * all-dai-sdd — HARDENING GUARD GATE (pre-commit / CI)
 *
 * Reads every hardening manifest registered in .sdd-state.json (all initiatives:
 * a graduated invariant is permanent, it does not retire with its board) and
 *   --staged   runs the guard of every invariant whose protected paths intersect
 *              the STAGED files. Nothing staged under a protected path → pass.
 *   --all      runs every guard (CI / the regression wall).
 *   --list     prints the protected paths and their guards, runs nothing.
 * Exit 1 on any red guard. Wire from the host pre-commit:
 *   node .claude/skills/all-dai-sdd/sdd-guard-gate.mjs --staged || exit 1
 */
import path from 'path';
import { execSync } from 'child_process';
import { loadAllManifests, stagedFiles, invariantsForFiles, runGuard, globPrefix } from './hardening.mjs';

const args = new Set(process.argv.slice(2));
const mode = args.has('--all') ? 'all' : args.has('--list') ? 'list' : 'staged';
const gitRoot = (() => { try { return execSync('git rev-parse --show-toplevel', { encoding: 'utf-8' }).trim(); } catch { return process.cwd(); } })();

const manifests = loadAllManifests(gitRoot);
if (manifests.length === 0) { console.log('  ✓ Hardening: no manifests registered'); process.exit(0); }

if (mode === 'list') {
  for (const { slug, manifest } of manifests) {
    console.log(`${slug}`);
    for (const x of manifest.invariants || []) console.log(`  ${x.id}  ${x.name}\n      protects ${(x.protects || []).join(', ')}\n      guard    ${x.guard}`);
  }
  process.exit(0);
}

let targets;
if (mode === 'all') {
  targets = manifests.flatMap(({ manifestPath, manifest }) => (manifest.invariants || []).map(invariant => ({ manifestPath, initiative: manifest.initiative, invariant, touched: [] })));
} else {
  const staged = stagedFiles(gitRoot);
  targets = invariantsForFiles(gitRoot, manifests, staged);
  if (targets.length === 0) { console.log(`  ✓ Hardening: no protected path staged (${staged.length} file(s))`); process.exit(0); }
}

// One run per distinct guardCommand — several invariants may share a guard file.
const byCmd = new Map();
for (const t of targets) {
  const k = t.invariant.guardCommand;
  if (!byCmd.has(k)) byCmd.set(k, { cmd: k, ids: [], touched: new Set() });
  byCmd.get(k).ids.push(t.invariant.id);
  t.touched.forEach(f => byCmd.get(k).touched.add(f));
}

let failed = 0;
for (const { cmd, ids, touched } of byCmd.values()) {
  const why = mode === 'all' ? '' : ` (staged: ${[...touched].slice(0, 4).join(', ')}${touched.size > 4 ? ` +${touched.size - 4}` : ''})`;
  const r = runGuard(gitRoot, cmd);
  if (r.pass) console.log(`  ✓ ${ids.join(', ')} green${why} ${r.ms}ms`);
  else { failed++; console.log(`  ✗ ${ids.join(', ')} RED${why}\n     ${cmd}\n${r.tail.split('\n').map(l => '     ' + l).join('\n')}`); }
}
if (failed) {
  console.log(`\n  ✗ ${failed} hardening guard(s) red. A protected invariant is broken by this change - fix the change, never the guard.`);
  process.exit(1);
}
console.log(`  ✓ Hardening: ${byCmd.size} guard(s) green over ${targets.length} invariant(s)`);
