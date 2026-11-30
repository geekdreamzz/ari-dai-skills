/**
 * @timestamp 2026-09-02T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/untick-item.mjs
 * @purpose Untick ONE checklist item on a board task so --check-item can re-earn
 *   it with corrected evidence. This is the remediation lane for a review-gate
 *   "untested claim" rejection: the tick itself must come back through
 *   --check-item (the only sanctioned tick path); this tool only clears the box.
 *   Usage: node untick-item.mjs <taskId> <1-based item index>
 * @architecture_role Registry — SDD board maintenance tool.
 * @aria_strategy Not applicable.
 * @tools_meta Not applicable.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const [taskId, itemNo] = process.argv.slice(2);
if (!taskId || !/^\d+$/.test(itemNo || '')) {
  console.error('usage: node untick-item.mjs <taskId> <1-based item index>');
  process.exit(1);
}

const env = {};
for (const src of [path.join(os.homedir(), '.dataspheres.env'), path.resolve('.env')].filter(fs.existsSync)) {
  for (const line of fs.readFileSync(src, 'utf-8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
  }
}
const BASE = process.env.DATASPHERES_BASE_URL || env.DATASPHERES_BASE_URL || 'http://localhost:3000';
const KEY = process.env.DATASPHERES_API_KEY || env.DATASPHERES_API_KEY;
if (!KEY) { console.error('no DATASPHERES_API_KEY'); process.exit(1); }
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

const state = JSON.parse(fs.readFileSync('.sdd-state.json', 'utf-8'));
const iState = state.initiatives[state.currentInitiative];
const dsId = iState.dsId;

const res = await fetch(`${BASE}/api/v2/dataspheres/${dsId}/tasks/${taskId}`, { headers: H });
if (!res.ok) { console.error(`GET task -> ${res.status}`); process.exit(1); }
const body = await res.json();
const task = body.task || body;
const content = task.content || '';

const itemRe = /<li(?=[^>]*data-type="taskItem")[^>]*data-checked="(false|true)"[^>]*>[\s\S]*?<p>[^<]*<\/p>[\s\S]*?<\/li>/g;
const items = [];
let m;
while ((m = itemRe.exec(content)) !== null) items.push({ raw: m[0], checked: m[1] === 'true' });
const target = items[Number(itemNo) - 1];
if (!target) { console.error(`item ${itemNo} not found (${items.length} items)`); process.exit(1); }
if (!target.checked) { console.log(`item ${itemNo} already unticked`); process.exit(0); }

const newContent = content.replace(target.raw, target.raw.replace('data-checked="true"', 'data-checked="false"'));
const patch = await fetch(`${BASE}/api/v2/dataspheres/${dsId}/tasks/${taskId}`, {
  method: 'PATCH', headers: H, body: JSON.stringify({ content: newContent }),
});
console.log(`PATCH untick item ${itemNo} -> ${patch.status}`);
process.exit(patch.ok ? 0 : 1);
