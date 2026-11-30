/**
 * @timestamp 2026-09-02T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/mutate.mjs
 * @purpose Portable literal find/replace for `red_proof_command:` lines (review-gate.mjs).
 *   sed is not guaranteed on the Windows execSync shell, and a red proof that silently
 *   changes nothing is worse than none - this exits 1 when the needle is absent, and
 *   reports how many occurrences it replaced. Bytes are written back verbatim (no
 *   newline normalisation) so the gate's byte-level restore is exact.
 *
 *   node .claude/skills/all-dai-sdd/mutate.mjs <file> --find "<literal>" --replace "<literal>" [--all]
 *   node .claude/skills/all-dai-sdd/mutate.mjs <file> --find "<literal>" --delete-line
 * @architecture_role Tooling.
 * @aria_strategy Not applicable - tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-016 | initiative: context-ledger | artifact: VC-016
 */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const file = argv[0];
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const find = opt('--find');
const replace = opt('--replace');
const all = argv.includes('--all');
const deleteLine = argv.includes('--delete-line');

if (!file || find === undefined || (replace === undefined && !deleteLine)) {
  console.error('usage: mutate.mjs <file> --find "<literal>" (--replace "<literal>" [--all] | --delete-line)');
  process.exit(2);
}
if (!fs.existsSync(file)) { console.error(`mutate: ${file} not found`); process.exit(1); }
const src = fs.readFileSync(file, 'latin1'); // byte-preserving round trip
const count = src.split(find).length - 1;
if (count === 0) { console.error(`mutate: needle not found in ${file}: ${find}`); process.exit(1); }
let out;
if (deleteLine) {
  out = src.split(/(?<=\n)/).filter(l => !l.includes(find)).join('');
} else if (all) {
  out = src.split(find).join(replace);
} else {
  out = src.replace(find, () => replace);
}
fs.writeFileSync(file, out, 'latin1');
console.log(`mutate: ${deleteLine ? 'deleted' : 'replaced'} ${all || deleteLine ? count : 1} occurrence(s) in ${file}`);
