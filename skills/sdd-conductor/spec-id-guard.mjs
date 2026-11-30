// TK-028 — guard for title-derived spec_id injection (artifact: VC-028, initiative: context-ledger)
// Executes the injector code path against fixtures (derivation, injection,
// idempotency), then runs the live board audit and requires zero
// "Missing front matter (no spec_id:)" violations. Exits 1 on any failure.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveSpecIdFromTitle, injectSpecId, hasFrontMatterSpecId } from './spec-id-inject.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
const fail = (msg) => { console.error(`GUARD FAIL: ${msg}`); process.exit(1); };

if (deriveSpecIdFromTitle('VC-028 - Validate: Board-wide audit') !== 'VC-028') fail('derivation: VC-028 title');
passed++;
if (deriveSpecIdFromTitle('RS-002 How coding agents render elapsed time') !== 'RS-002') fail('derivation: RS-002 title');
passed++;
if (deriveSpecIdFromTitle('untitled scratch task') !== null) fail('derivation: keyless title must yield null');
passed++;

const fixture = '<pre><code class="language-yaml">type: TK\nuuid: abc123</code></pre><h2>Context</h2><p>body</p>';
const injected = injectSpecId(fixture, 'TK-999');
if (!injected || !/language-yaml">spec_id: TK-999\n/.test(injected)) fail('injection: spec_id not first line of yaml block');
if (!/type: TK\nuuid: abc123/.test(injected)) fail('injection: original front matter mangled');
passed++;

if (injectSpecId(injected, 'TK-999') !== null) fail('idempotency: re-injection must be a no-op');
passed++;

const noBlock = injectSpecId('<h2>Context</h2>', 'DO-777');
if (!noBlock || !noBlock.startsWith('<pre><code class="language-yaml">spec_id: DO-777\n')) fail('injection: missing yaml block must be created');
passed++;

// prose decoy: "spec_id:" in body text must NOT count as front matter
const decoy = '<pre><code class="language-yaml">type: IN\nuuid: xyz</code></pre><p>each task needs a spec_id: line added</p>';
if (hasFrontMatterSpecId(decoy)) fail('decoy: prose spec_id mention counted as front matter');
const decoyFixed = injectSpecId(decoy, 'IN-888');
if (!decoyFixed || !/language-yaml">spec_id: IN-888\n/.test(decoyFixed)) fail('decoy: injection must still target the yaml block');
if (!hasFrontMatterSpecId(decoyFixed) || injectSpecId(decoyFixed, 'IN-888') !== null) fail('decoy: post-injection must be idempotent');
passed++;

const out = execFileSync(process.execPath, [path.join(here, 'sdd-conductor.mjs'), 'audit'], {
  encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024,
});
const specIdViolations = (out.match(/Missing front matter \(no spec_id:\)/g) || []).length;
if (specIdViolations !== 0) fail(`live audit: ${specIdViolations} task(s) missing spec_id front matter`);
passed++;

const summary = out.split('\n').find(l => /AUDIT CLEAN|Auto-fixable/.test(l)) || '(no summary line)';
console.log(`audit summary: ${summary.trim()}`);
console.log(`${passed} passed`);
