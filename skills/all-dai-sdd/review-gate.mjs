/**
 * @timestamp 2026-09-02T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/review-gate.mjs
 * @purpose ANTI-RUBBER-STAMP GATE (owner concept 2026-09-02: "can we add a guardrail to
 *   enforce no rubber stamping?"). A green validation command proves that a test passed;
 *   it does not prove that the test could fail. Three real misses on context-ledger, one
 *   supervisor sweep: VC-006's guard satisfied "under 24K tokens" without ever reaching the
 *   compress/drop code (built 2,045/24,000 = 8.5% of the cap); VC-004's "under 12K" held only
 *   for a fixture with no history (11,823/12,000 = 98.5%); and the supervisor had read test
 *   NAMES, not assertion bodies. This module makes those failure shapes machine-visible:
 *
 *   1. RED PROOF, EXECUTED - the VC declares `red_proof_command:` (a mutation that must turn
 *      its validation commands red) and `red_proof_files:` (what it touches). The gate
 *      snapshots those files byte-for-byte, runs green, applies the mutation, REQUIRES red,
 *      restores the bytes, and re-runs green. A guard never seen red proves nothing.
 *   2. ENGAGEMENT RATIO - every "<measured> (cap|budget|max|limit <N>)" readback is parsed.
 *      measured < 25% of the cap means the mechanism never engaged; > 95% means it holds
 *      only for the fixture. `engagement_waiver: <why>` acknowledges a legitimate case.
 *   3. GUARD ANATOMY - the guard files named by the validation commands are scanned:
 *      contract-only tests (every expect() targets a readFileSync'd source string) are
 *      counted; a VC with ZERO behavioral tests fails; a vi.mock()/jest.mock() whose path
 *      resolves to a file the parent TK/AR cites means the unit under test is mocked.
 *   4. CHECKLIST INTEGRITY (owner ruling 2026-09-02) - every acceptance box must be ticked,
 *      every tick must trace to a --check-item evidence record, and that record's concrete
 *      values (hashes, counts, paths, "N passed", HTTP statuses) must REPRODUCE in the
 *      validation run the gate itself performs. Any /api/ path the evidence names must have
 *      been touched by a validation run. Prose, hand-ticks and copy-pasted evidence fail.
 *
 *   Modes (iState.reviewGate): 'off' | 'soft' (default: warn + record) | 'enforce' (block).
 *   loop.mjs runs it inside --advance for VC/VA items and standalone via --review <id>.
 * @architecture_role Gate - all-dai-sdd protocol enforcement.
 * @aria_strategy Not applicable - tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-016 | initiative: context-ledger | artifact: VC-016
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

export const ENGAGEMENT_LOW = 0.25;
export const ENGAGEMENT_HIGH = 0.95;

const stripTags = (s) => String(s || '').replace(/\s*(?:<\/?[a-z][^>]*>\s*)+$/gi, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

/** Front-matter fields the gate reads from a VC body (plain lines, like validation_command_*). */
export function parseReviewFrontMatter(content) {
  const text = String(content || '');
  const grab = (key) => { const m = text.match(new RegExp(`${key}:\\s*(.+)`, 'i')); return m ? stripTags(m[1]) : ''; };
  const filesRaw = grab('red_proof_files');
  return {
    redProofCommand: grab('red_proof_command'),
    redProofFiles: filesRaw ? filesRaw.split(/[,\s]+/).map(f => f.trim().replace(/\\/g, '/')).filter(Boolean) : [],
    engagementWaiver: grab('engagement_waiver'),
  };
}

/** Test/spec files mentioned in the validation commands (the guards under review). */
export function guardFilesFromCommands(cmds) {
  const out = new Set();
  for (const c of cmds) {
    for (const m of String(c.cmd || '').matchAll(/((?:src|tests|scripts|packages|apps)\/[^\s'"]+?\.(?:test|spec|probe)\.[cm]?[jt]sx?)/g)) out.add(m[1]);
  }
  return [...out];
}

/** Repo-relative code paths cited in an item body (`<code>src/...</code>`, backticks, or bare). */
export function citedPathsIn(content) {
  const out = new Set();
  for (const m of String(content || '').matchAll(/(?:^|[\s>`("'])((?:src|tests|prisma|scripts|packages|apps)\/[A-Za-z0-9_./-]+\.[a-z]{2,4})(?::\d+(?:-\d+)?)?(?=$|[\s<`)"',;])/gm)) out.add(m[1].replace(/\\/g, '/'));
  return [...out];
}

function resolveMockPath(gitRoot, guardFile, spec) {
  if (!spec.startsWith('.')) return null; // package mock - not a repo unit
  const base = path.resolve(gitRoot, path.dirname(guardFile), spec);
  const cands = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, path.join(base, 'index.ts'), path.join(base, 'index.js')];
  for (const c of cands) { try { if (fs.statSync(c).isFile()) return path.relative(gitRoot, c).replace(/\\/g, '/'); } catch { /* next */ } }
  return path.relative(gitRoot, base).replace(/\\/g, '/');
}

/**
 * Anatomy of one guard file: per-test behavioral vs contract-only, and mocked repo units.
 * Heuristic on purpose - it flags, the reviewer decides; enforce mode blocks only the
 * unambiguous cases (zero behavioral tests, unit-under-test mocked).
 */
export function scanGuardFile(gitRoot, guardFile) {
  const abs = path.resolve(gitRoot, guardFile);
  if (!fs.existsSync(abs)) return { file: guardFile, missing: true, tests: [], mocks: [], behavioral: 0, contractOnly: 0 };
  const src = fs.readFileSync(abs, 'utf-8');
  // A factory that spreads importOriginal()/importActual() is a PARTIAL mock - a spy on
  // one export with the rest real. That is how a call count is measured (VC-005 spies the
  // extractor to prove it runs once) and is not the unit under test being stubbed out.
  const mockRe = /\b(?:vi|jest)\.mock\(\s*['"]([^'"]+)['"]/g;
  const mocks = [...src.matchAll(mockRe)].map(m => {
    const tail = src.slice(m.index, m.index + 600);
    const partial = /importOriginal|importActual|requireActual/.test(tail.split(/\b(?:vi|jest)\.mock\(/)[1] || '');
    return { spec: m[1], resolved: resolveMockPath(gitRoot, guardFile, m[1]), partial };
  });
  // Split on test declarations; each block runs to the next declaration.
  const decl = /\b(?:it|test)(?:\.(?:only|skip|each))?\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g;
  const marks = [...src.matchAll(decl)].map(m => ({ name: m[2], at: m.index }));
  const tests = marks.map((m, i) => {
    const block = src.slice(m.at, i + 1 < marks.length ? marks[i + 1].at : src.length);
    const sourceVars = new Set([...block.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:fs\.)?(?:readFileSync|read|readFile)\(/g)].map(x => x[1]));
    const expects = [...block.matchAll(/expect\(\s*([A-Za-z_$][\w$]*)/g)].map(x => x[1]);
    const expectCount = (block.match(/expect\(/g) || []).length;
    const contractOnly = sourceVars.size > 0 && expectCount > 0 && expects.length === expectCount && expects.every(v => sourceVars.has(v));
    const readback = /console\.log\(|readback/i.test(block);
    return { name: m.name, expects: expectCount, contractOnly, readback };
  });
  return {
    file: guardFile, missing: false, tests, mocks,
    behavioral: tests.filter(t => !t.contractOnly && t.expects > 0).length,
    contractOnly: tests.filter(t => t.contractOnly).length,
  };
}

/**
 * "<measured> [unit] (cap|budget|max|limit <N>)" readbacks -> ratios. When several numbers
 * precede the cap token on one line ("built=23914 tokens over 25 messages (budget 24000)"),
 * the measured value is the nearest number carrying a cap-bearing unit (tokens/chars/ms/
 * bytes), else the nearest number. ANSI colour codes are stripped first.
 */
const CAP_UNITS = /^(tokens?|chars?|characters?|ms|bytes?|kb|mb)$/i;
export function parseEngagement(text) {
  const out = [];
  const capRe = /\(\s*(?:cap|budget|max|limit)\s*:?\s*(\d[\d,]*)\s*(?:tokens?|chars?|ms|bytes?)?\s*\)/gi;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '');
    let m;
    capRe.lastIndex = 0;
    while ((m = capRe.exec(line)) !== null) {
      const cap = Number(m[1].replace(/,/g, ''));
      if (!cap || cap < 10) continue;
      const before = line.slice(0, m.index);
      const nums = [...before.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([A-Za-z%]+)?/g)].map(x => ({ v: Number(x[1].replace(/,/g, '')), unit: x[2] || '', at: x.index }));
      if (nums.length === 0) continue;
      const unitised = nums.filter(n => CAP_UNITS.test(n.unit));
      const pick = (unitised.length ? unitised : nums).at(-1);
      if (Number.isNaN(pick.v)) continue;
      // Any OTHER number on the line above the cap ("raw=48160 -> built=23914 (budget
      // 24000)") is the readback proving the input crossed the line - the mechanism
      // demonstrably engaged, whatever ratio it landed at.
      const rest = line.slice(0, m.index) + line.slice(m.index + m[0].length);
      const over = [...rest.matchAll(/\d[\d,]*(?:\.\d+)?/g)].some(x => Number(x[0].replace(/,/g, '')) > cap && Number(x[0].replace(/,/g, '')) !== pick.v);
      out.push({ measured: pick.v, cap, ratio: pick.v / cap, over, line: line.trim().slice(0, 160) });
    }
  }
  return out;
}

// ── 4. CHECKLIST INTEGRITY (owner ruling 2026-09-02: "challenge if the tasklist check
// boxes are checked or not... and even if it is checked double check it is legit") ──
// A ticked box is a claim. --check-item is the only sanctioned way to tick one and it
// leaves a `[CHECK-ITEM n/N] <text>` comment carrying the item's evidence. The gate
// re-derives every tick from those records and then challenges each record against the
// validation run the gate itself just executed: evidence written from the real output
// carries values (hashes, counts, paths, "N passed") that REPRODUCE in a fresh run;
// evidence typed from memory does not. Claims about HTTP paths are held to the same
// standard - an `/api/...` mentioned in evidence that no validation run touched is an
// untested claim (VC-010 item 2 cited a route that 500'd on its first real call).

const STOP = new Set(['after', 'their', 'there', 'these', 'those', 'which', 'while', 'where', 'with', 'from', 'that', 'this', 'have', 'each', 'both', 'read', 'back', 'must', 'when', 'into', 'than', 'then', 'them', 'they', 'were', 'been', 'being', 'every', 'should', 'would', 'could', 'about', 'between', 'through', 'without', 'within', 'identical', 'state', 'value', 'values', 'array', 'entry', 'call', 'calls', 'turns', 'turn', 'row', 'rows', 'chars', 'each']);

/** Every task-list item in a board body, in document order, with its tick state. */
export function parseChecklist(content) {
  const re = /<li(?=[^>]*data-type="taskItem")[^>]*data-checked="(false|true)"[^>]*>[\s\S]*?<p>([^<]*)<\/p>[\s\S]*?<\/li>/g;
  const items = [];
  let m;
  while ((m = re.exec(String(content || ''))) !== null) {
    items.push({ index: items.length + 1, checked: m[1] === 'true', text: stripTags(m[2]) });
  }
  return items;
}

/** The --check-item evidence records among a task's comments, keyed by item index. */
export function parseCheckItemComments(comments) {
  const out = [];
  for (const c of comments || []) {
    const body = String(c?.content || '');
    const m = body.match(/\[CHECK-ITEM\s+(\d+)\s*\/\s*(\d+)\]\s*([^*|\n]*)/);
    if (!m) continue;
    const evidence = body.slice(body.indexOf(m[0]) + m[0].length).replace(/^[^\n]*\n/, '').trim();
    out.push({ index: Number(m[1]), of: Number(m[2]), text: stripTags(m[3]), evidence, screenshots: Array.isArray(c.screenshots) ? c.screenshots.length : 0, createdAt: c.createdAt || null });
  }
  return out;
}

/**
 * Concrete, reproducible values in an evidence body. `strong` anchors are near-impossible
 * to type by accident (hashes, paths, "N passed", 3+ digit counts, HTTP statuses);
 * `weak` anchors are 2-digit counts. Elapsed-time figures are excluded - they never
 * reproduce and are not evidence of anything.
 */
export function anchorsIn(text) {
  const t = String(text || '');
  const strong = new Set();
  const weak = new Set();
  for (const m of t.matchAll(/\b[0-9a-f]{16,64}\b/g)) strong.add(m[0]);
  for (const m of t.matchAll(/\b(\d+)\s+passed\b/g)) strong.add(`${m[1]} passed`);
  for (const m of t.matchAll(/\bHTTP\s+(\d{3})\b/gi)) strong.add(`HTTP ${m[1]}`);
  for (const m of t.matchAll(/(?:^|[\s"'`(])((?:src|tests|scripts|specs|docs)\/[\w./-]+\.[a-z]{2,4})/g)) strong.add(m[1]);
  for (const m of t.matchAll(/(\/api\/[\w/:.-]+)/g)) strong.add(m[1]);
  for (const m of t.matchAll(/(?<![\w.])(\d[\d,]{2,})(?![\w.]*(?:ms|s\b|%))/g)) { const v = m[1].replace(/,/g, ''); if (!/^(19|20)\d{2}$/.test(v)) strong.add(v); }
  for (const m of t.matchAll(/(?<![\w.])(\d{2})(?![\w.]*(?:ms|%))/g)) weak.add(m[1]);
  for (const s of strong) if (/^\d+$/.test(s)) weak.delete(s.slice(0, 2));
  return { strong: [...strong], weak: [...weak] };
}

/**
 * Artifact URLs are OUTPUTS of a task, not claims about a route (spec: TK-045 / VC-045,
 * INT-037 + INT-049). The loop itself mints `/api/public/uploads/...` URLs into evidence
 * when it uploads ui screenshots, and a ui VC is REQUIRED to attach them - so treating
 * every `/api/` token as an HTTP-route claim made the gate refuse the evidence it demands.
 * Two exclusions: URLs listed in the record's own attachment block, and static asset paths.
 */
export function attachmentUrlsIn(evidence) {
  const out = new Set();
  const t = String(evidence || '');
  const block = t.split(/\*\*Attachments \(uploaded, permanent\):\*\*/)[1];
  if (!block) return out;
  for (const m of block.matchAll(/^\s*-\s+\S+\s+[—-]+\s+(\/api\/\S+?)\s+[—-]/gm)) out.add(m[1]);
  return out;
}
const STATIC_ASSET_PATH = /^\/api\/public\/uploads\/|\.(?:png|jpe?g|gif|webp|svg|mp4|webm|pdf|csv|txt|md)$/i;
export function isArtifactUrl(p, attached) {
  return (attached && attached.has(p)) || STATIC_ASSET_PATH.test(p);
}

/**
 * Source of every guard file the validation commands name (plus one hop of relative
 * imports): a browser-driven spec calls its routes from application code, so the route
 * token lives in the spec source, not in the run stdout or the command string.
 */
export function guardSourceText(gitRoot, cmds) {
  const seen = new Set();
  const chunks = [];
  const read = (rel, hop) => {
    const abs = path.resolve(gitRoot, rel);
    if (seen.has(abs)) return;
    seen.add(abs);
    let src = '';
    try { src = fs.readFileSync(abs, 'utf8'); } catch { return; }
    chunks.push(src);
    if (hop > 0) {
      for (const m of src.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
        const base = path.resolve(path.dirname(abs), m[1]);
        for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, path.join(base, 'index.ts')]) {
          // Follow only test-side helpers: an app module (src/...) imported by a spec would
          // make every route the app defines count as "touched", which is the vacuity we want gone.
          const relCand = path.relative(gitRoot, cand).replace(/\\/g, '/');
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { if (/^(?:tests|scripts)\//.test(relCand)) read(relCand, hop - 1); break; }
        }
      }
    }
  };
  // Every source file the command names is guard source - a scripts/sdd/assert-*.mjs probe
  // is a guard just as much as a *.spec.ts (guardFilesFromCommands stays narrow for anatomy).
  const named = new Set(guardFilesFromCommands(cmds));
  for (const c of cmds) for (const m of String(c.cmd || '').matchAll(/((?:src|tests|scripts|packages|apps)\/[^\s'"]+?\.[cm]?[jt]sx?)(?=[\s'"]|$)/g)) named.add(m[1]);
  for (const f of named) read(f, 1);
  return chunks.join('\n');
}

/**
 * Route shape: `/api/v2/reality/:convId/debug`, `/api/v2/reality/${convId}/debug` and
 * `/api/v2/reality/cmtkv1ttu00w8mhbe8q0qg800/debug` are the same route. Parameter segments
 * (`:x`, `${x}`, `<x>`, `{x}`, cuids, bare numbers) collapse to `*`; trailing punctuation drops.
 */
export function routeShape(p) {
  return String(p || '').replace(/[/:.,;)]+$/, '').split('/').map(seg =>
    /^(?::\w+|\$\{[^}]*\}|<[^>]+>|\{[^}]+\}|[a-z0-9]{20,}|\d+)$/i.test(seg) ? '*' : seg).join('/');
}
/** Every route literal in a source text (template `${}` segments included), as shapes. */
export function routeShapesIn(src) {
  const out = new Set();
  for (const m of String(src || '').matchAll(/\/api\/(?:[\w:.-]+|\$\{[^}]*\})(?:\/(?:[\w:.-]+|\$\{[^}]*\}))*/g)) out.add(routeShape(m[0]));
  return out;
}

const hasToken = (hay, tok) => {
  const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w])${esc}(?![\\w])`).test(hay);
};

/**
 * Challenge every box. Returns issues/warnings plus a per-item ledger so the verdict is
 * auditable. `validationOutputs` MUST be the outputs of the run the gate performed now -
 * never the worker's pasted transcript, or the check collapses into comparing a claim
 * against itself.
 */
export function reviewChecklist({ gitRoot = process.cwd(), content, comments = [], validationCommands = [], validationOutputs = [] }) {
  const issues = [];
  const warnings = [];
  const items = parseChecklist(content);
  const records = parseCheckItemComments(comments);
  const fresh = validationOutputs.map(o => String(o || '').replace(/\[[0-9;]*m/g, '')).join('\n');
  const cmdText = validationCommands.map(c => String(c?.cmd || c || '')).join('\n');
  const guardSrc = guardSourceText(gitRoot, validationCommands.map(c => (typeof c === 'string' ? { cmd: c } : c)));
  const guardShapes = routeShapesIn(guardSrc);
  const ledger = [];
  const seenEvidence = new Map();

  for (const it of items) {
    const row = { index: it.index, text: it.text.slice(0, 90), checked: it.checked, record: false, strong: 0, strongMatched: 0, weak: 0, weakMatched: 0, verdict: 'ok' };
    ledger.push(row);
    if (!it.checked) { row.verdict = 'unticked'; issues.push(`checklist item ${it.index} is NOT ticked: "${it.text.slice(0, 90)}" - unverified acceptance criterion`); continue; }

    // The record for this box: by index when the comment's N matches the list length,
    // otherwise by the text the comment quotes (lists get re-authored mid-flight).
    const rec = records.filter(r => r.of === items.length && r.index === it.index).at(-1)
      || records.filter(r => r.text && it.text.toLowerCase().startsWith(r.text.toLowerCase().slice(0, 40))).at(-1);
    if (!rec) { row.verdict = 'hand-ticked'; issues.push(`checklist item ${it.index} is ticked but has NO --check-item evidence comment: "${it.text.slice(0, 90)}" - ticked by hand`); continue; }
    row.record = true;

    const dupKey = rec.evidence.replace(/\s+/g, ' ').trim();
    if (dupKey.length > 60 && seenEvidence.has(dupKey)) { row.verdict = 'copy-paste'; issues.push(`checklist items ${seenEvidence.get(dupKey)} and ${it.index} carry IDENTICAL evidence - one run pasted under two claims`); continue; }
    seenEvidence.set(dupKey, it.index);

    const a = anchorsIn(rec.evidence);
    // Attachment / static-asset URLs are artifacts the loop minted - neither a route claim
    // nor a value that could reproduce in stdout. Drop them from the anchor set entirely.
    const attached = attachmentUrlsIn(rec.evidence);
    a.strong = a.strong.filter(s => !(s.startsWith('/api/') && isArtifactUrl(s, attached)));
    row.strong = a.strong.length; row.weak = a.weak.length;
    // A path's claim is "this file exists" - it reproduces from disk, not stdout.
    const onDisk = (f) => { try { return fs.statSync(path.resolve(gitRoot, f)).isFile(); } catch { return false; } };
    row.strongMatched = a.strong.filter(s => hasToken(fresh, s) || (s.startsWith('/api/') && hasToken(cmdText, s)) || (/^(?:src|tests|scripts|specs|docs)\//.test(s) && onDisk(s))).length;
    row.weakMatched = a.weak.filter(s => hasToken(fresh, s)).length;

    // Every HTTP path the evidence names must have been touched by a validation run.
    // "Touched" = in the run output, in the command string, or literally in the named guard
    // source (browser-driven specs call routes from app code, so stdout never shows them).
    for (const p of a.strong.filter(s => s.startsWith('/api/'))) {
      // Evidence often quotes a route as a prefix (`.../interrupt-turn/`) while the spec calls
      // it with an id appended - compare on the punctuation-trimmed prefix as well.
      const prefix = p.replace(/[/:.]+$/, '');
      const shape = routeShape(p);
      const touched = (hay) => hasToken(hay, p) || (prefix.length > 8 && hay.includes(prefix));
      const inGuardSource = touched(guardSrc) || [...guardShapes].some(g => g === shape || g.startsWith(shape + '/'));
      if (!touched(fresh) && !touched(cmdText) && !inGuardSource) {
        row.verdict = 'untested-claim';
        issues.push(`checklist item ${it.index} evidence cites ${p} but no validation run touched that path - untested claim. FIX: cite only routes the named spec literally calls (grep the spec source for /api/) or drop the route from the evidence; a route the browser drives through app code is invisible to the gate unless the spec names it`);
      }
    }
    if (row.verdict !== 'ok') continue;

    if (a.strong.length === 0 && a.weak.length === 0 && rec.screenshots === 0) {
      row.verdict = 'no-readback'; issues.push(`checklist item ${it.index} evidence has no concrete value at all (no hash, count, path, "N passed", HTTP status, or attached screenshot): "${it.text.slice(0, 70)}" - prose is not evidence`); continue;
    }
    if (fresh.trim().length === 0) { row.verdict = 'no-fresh-run'; warnings.push(`checklist item ${it.index}: no fresh validation output to reproduce its evidence against`); continue; }
    if (row.strongMatched === 0 && row.weakMatched < 2 && rec.screenshots === 0) {
      row.verdict = 'not-reproduced';
      issues.push(`checklist item ${it.index} evidence does NOT reproduce in the fresh run: none of its ${a.strong.length} concrete value(s) [${a.strong.slice(0, 4).map(s => s.slice(0, 24)).join(', ')}] appear in the validation output the gate just produced - typed, stale, or from a different run`);
      continue;
    }
    if (a.strong.length >= 2 && row.strongMatched / a.strong.length < 0.5) warnings.push(`checklist item ${it.index}: only ${row.strongMatched}/${a.strong.length} concrete values reproduce in the fresh run`);

    // Relevance: the evidence must talk about THIS box, not a neighbour's.
    const words = it.text.toLowerCase().match(/[a-z][a-z_-]{4,}/g) || [];
    const distinct = [...new Set(words)].filter(w => !STOP.has(w));
    if (distinct.length >= 2 && !distinct.some(w => rec.evidence.toLowerCase().includes(w))) warnings.push(`checklist item ${it.index}: its evidence shares no vocabulary with the item text - is it about this criterion?`);
  }
  const orphan = records.filter(r => r.index > items.length);
  if (orphan.length) warnings.push(`${orphan.length} --check-item record(s) point past the end of the current checklist (list re-authored after ticking?)`);
  return { issues, warnings, ledger, itemCount: items.length, recordCount: records.length };
}

function runCmd(cmd, cwd, timeout = 600000) {
  try {
    const out = execSync(cmd, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, out };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, out: `${e.stdout || ''}\n${e.stderr || ''}` };
  }
}

const redLines = (out) => String(out).split('\n').filter(l => /×|✗|FAIL|AssertionError|expected|Error:/.test(l)).slice(0, 6).join('\n');

/**
 * Execute the red proof: snapshot -> (green assumed or verified) -> mutate -> MUST be red ->
 * restore -> green again. Byte-level restore, never git (the Windows CRLF stash trap).
 */
export function runRedProof({ gitRoot, files, command, validationCommands, verifyGreenFirst = false }) {
  const issues = [];
  const log = [];
  if (!command) return { pass: false, issues: ['no red_proof_command declared'], log };
  if (files.length === 0) return { pass: false, issues: ['red_proof_files is empty - the gate cannot restore what it does not know about'], log };
  const snap = new Map();
  for (const f of files) {
    const abs = path.resolve(gitRoot, f);
    if (!fs.existsSync(abs)) { issues.push(`red_proof_files: ${f} does not exist`); continue; }
    snap.set(abs, fs.readFileSync(abs));
  }
  if (issues.length) return { pass: false, issues, log };
  if (verifyGreenFirst) {
    for (const c of validationCommands) {
      const r = runCmd(c.cmd, gitRoot);
      log.push(`pre-mutation ${c.kind || 'general'}: exit ${r.code}`);
      if (r.code !== 0) issues.push(`validation command is already red before the mutation: ${c.cmd}`);
    }
    if (issues.length) return { pass: false, issues, log };
  }
  let restored = false;
  const restore = () => {
    if (restored) return;
    for (const [abs, bytes] of snap) fs.writeFileSync(abs, bytes);
    restored = true;
  };
  try {
    const mut = runCmd(command, gitRoot, 120000);
    log.push(`mutation: exit ${mut.code}`);
    if (mut.code !== 0) { issues.push(`red_proof_command exited ${mut.code}: ${String(mut.out).trim().slice(0, 300)}`); return { pass: false, issues, log }; }
    const changed = [...snap].filter(([abs, bytes]) => !fs.readFileSync(abs).equals(bytes)).map(([abs]) => path.relative(gitRoot, abs).replace(/\\/g, '/'));
    if (changed.length === 0) { issues.push('red_proof_command changed none of red_proof_files - the mutation is a no-op'); return { pass: false, issues, log }; }
    log.push(`mutated: ${changed.join(', ')}`);
    let anyRed = false;
    for (const c of validationCommands) {
      const r = runCmd(c.cmd, gitRoot);
      log.push(`mutated-run ${c.kind || 'general'}: exit ${r.code}${r.code !== 0 ? `\n${redLines(r.out)}` : ''}`);
      if (r.code !== 0) anyRed = true;
    }
    if (!anyRed) issues.push('the guard stayed GREEN under the declared mutation - it does not detect the regression it claims to (vacuous pass)');
  } finally {
    restore();
  }
  for (const c of validationCommands) {
    const r = runCmd(c.cmd, gitRoot);
    log.push(`post-restore ${c.kind || 'general'}: exit ${r.code}`);
    if (r.code !== 0) issues.push(`validation command is red AFTER byte restore - the tree is not what it was: ${c.cmd}`);
  }
  return { pass: issues.length === 0, issues, log };
}

/**
 * The full review of one VC. `validationOutputs` are the outputs the caller already
 * collected by running the validation commands (the --advance path); `run` executes the
 * red proof (expensive: 2-3 extra test runs).
 */
export function reviewVC({ gitRoot, content, evidence = '', validationCommands = [], validationOutputs = [], citedFiles = [], comments = null, run = true, verifyGreenFirst = false }) {
  const issues = [];
  const warnings = [];
  const fm = parseReviewFrontMatter(content);

  // 4. checklist integrity - every box re-derived from its --check-item record and
  // challenged against the fresh run. `comments === null` means the caller could not
  // fetch them (offline unit call); the check is then skipped and reported as such.
  const checklist = comments === null ? null : reviewChecklist({ gitRoot, content, comments, validationCommands, validationOutputs });
  if (checklist) { issues.push(...checklist.issues); warnings.push(...checklist.warnings); }
  const guards = guardFilesFromCommands(validationCommands).map(f => scanGuardFile(gitRoot, f));

  // 3. guard anatomy
  for (const g of guards) {
    if (g.missing) { issues.push(`guard file not on disk: ${g.file}`); continue; }
    if (g.tests.length === 0) warnings.push(`${g.file}: no it()/test() blocks recognised`);
    else if (g.behavioral === 0) issues.push(`${g.file}: every test is contract-only (asserts on readFileSync'd source) - nothing executes the code path`);
    else if (g.contractOnly > 0) warnings.push(`${g.file}: ${g.contractOnly} contract-only test(s) among ${g.tests.length} (source-string assertions prove wiring, not behaviour)`);
    for (const t of g.tests) if (t.expects === 0) warnings.push(`${g.file}: "${t.name.slice(0, 70)}" has no expect()`);
    for (const m of g.mocks) {
      if (!m.resolved || !citedFiles.includes(m.resolved)) continue;
      if (m.partial) warnings.push(`${g.file}: partially mocks ${m.resolved} (spy over importOriginal) - a file this VC's task cites; fine for call counting, not for asserting that file's behaviour`);
      else issues.push(`${g.file}: mocks ${m.resolved}, a file this VC's own task/artifact cites - the unit under test is stubbed`);
    }
  }

  // 2. engagement ratio
  const readbacks = parseEngagement([...validationOutputs, evidence].join('\n'));
  // `over`: the same line read back an input above the cap, so the mechanism engaged
  // whatever ratio it landed at. ratio === 1 is a truncation cap doing its job (20K in
  // -> exactly 500 out). The smells are: never crossed the line (low, no over) and a
  // fixture that merely *fits* just under it (high, no over).
  // The smell is per CAP, not per line: one fixture that crosses the 24K line covers
  // another readback of the same cap that sits at 8% (that is exactly the VC-006 fix -
  // AC1 stays at 2,045/24,000 while AC1d drives 48K through the budget loop).
  const engagedCaps = new Set(readbacks.filter(r => r.over || r.ratio === 1).map(r => r.cap));
  const low = readbacks.filter(r => r.ratio < ENGAGEMENT_LOW && !engagedCaps.has(r.cap));
  const high = readbacks.filter(r => r.ratio > ENGAGEMENT_HIGH && !engagedCaps.has(r.cap));
  for (const r of low) (fm.engagementWaiver ? warnings : issues).push(`cap never engaged: ${r.measured} of ${r.cap} (${(r.ratio * 100).toFixed(1)}%) - "${r.line}"${fm.engagementWaiver ? ` [waived: ${fm.engagementWaiver}]` : ' - the mechanism behind the cap was not exercised; add a fixture that crosses it or declare engagement_waiver: <why>'}`);
  for (const r of high) warnings.push(`no headroom: ${r.measured} of ${r.cap} (${(r.ratio * 100).toFixed(1)}%) - "${r.line}" - holds for this fixture only; is the cap enforced in code?`);

  // 1. red proof
  let redProof = null;
  if (!fm.redProofCommand) {
    issues.push('no red_proof_command: declared - a guard never seen red proves nothing. Declare one: node .claude/skills/all-dai-sdd/loop.mjs --declare-red-proof <id> --red-proof-command "node .claude/skills/all-dai-sdd/mutate.mjs <file> --find ... --replace ..." --red-proof-files <file>');
  } else if (run) {
    redProof = runRedProof({ gitRoot, files: fm.redProofFiles, command: fm.redProofCommand, validationCommands, verifyGreenFirst });
    issues.push(...redProof.issues.map(i => `red proof: ${i}`));
  }

  return {
    pass: issues.length === 0,
    issues, warnings,
    metrics: {
      guards: guards.map(g => ({ file: g.file, tests: g.tests.length, behavioral: g.behavioral, contractOnly: g.contractOnly, mocks: g.mocks.map(m => `${m.resolved || m.spec}${m.partial ? ' (partial)' : ''}`) })),
      engagement: readbacks.map(r => ({ measured: r.measured, cap: r.cap, ratio: Number(r.ratio.toFixed(3)), engaged: r.over || r.ratio === 1 })),
      redProof: redProof ? { pass: redProof.pass, log: redProof.log } : (fm.redProofCommand ? 'declared, not run' : 'missing'),
      waiver: fm.engagementWaiver || null,
      checklist: checklist ? { items: checklist.itemCount, records: checklist.recordCount, ledger: checklist.ledger } : 'not checked (comments not supplied)',
    },
  };
}
