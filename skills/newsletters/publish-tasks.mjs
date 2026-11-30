#!/usr/bin/env node
/**
 * publish-tasks.mjs
 * Reads skills/newsletters/tasks.yaml → bulk-creates 24 SDD tasks on dataspheres-ai → moves each to its correct column.
 * Run once. Idempotent: re-run skips tasks that already exist (same title prefix).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.DATASPHERES_BASE_URL || 'https://dataspheres.ai';
const DS_ID = 'ds_default';
const DS_URI = 'dataspheres-ai';
const PLAN_MODE_ID = 'cmq6nhdqd00c1qq4wvpw26yka';

const STATUS_GROUPS = {
  'research':     'cmq6nhdqh00c3qq4wd260c27y',
  'north stars':  'cmq6nhdqq00c5qq4whht7oj3d',
  'epics':        'cmq6nhdqs00c7qq4w0pw6b3ab',
  'execution':    'cmq6nhdqu00c9qq4wjrphifqh',
  'validation':   'cmq6nhdqw00cbqq4w8mm3mly9',
  'artifacts':    'cmq6nhdqy00cdqq4wxghb9sya',
  'done':         'cmq6nhdr100cfqq4wkbh5p82s',
};

// ── Load API key ──────────────────────────────────────────────────────────────
function loadKey() {
  if (process.env.DATASPHERES_API_KEY) return process.env.DATASPHERES_API_KEY;
  const envFile = path.join(os.homedir(), '.dataspheres.env');
  if (!fs.existsSync(envFile)) throw new Error('No ~/.dataspheres.env found');
  for (const line of fs.readFileSync(envFile, 'utf-8').split('\n')) {
    const t = line.trim();
    const m = t.match(/^DAI_PROD_KEY=([^\s#]+)/);
    if (m) return m[1];
  }
  throw new Error('DAI_PROD_KEY not found in ~/.dataspheres.env');
}

// ── API helpers ───────────────────────────────────────────────────────────────
async function api(method, endpoint, body, key) {
  const res = await fetch(`${BASE}${endpoint}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${method} ${endpoint} → ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json().catch(() => ({}));
}

// ── Parse tasks.yaml ──────────────────────────────────────────────────────────
function parseTasks(yamlStr) {
  const tasks = [];
  // Split on task boundaries: lines that start with "  - id:"
  const blocks = yamlStr.split(/\n(?=  - id:)/);
  for (const block of blocks) {
    const idM = block.match(/^\s+- id:\s+(\S+)/m);
    if (!idM) continue;

    const get = (field) => {
      const m = block.match(new RegExp(`^\\s+${field}:\\s+(.+)$`, 'm'));
      return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
    };

    const id = idM[1];
    const title = get('title');
    const statusGroup = get('statusGroup');
    const priority = get('priority') || 'MEDIUM';
    const tagsM = block.match(/^\s+tags:\s*\[([^\]]+)\]/m);
    const tags = tagsM ? tagsM[1].split(',').map(t => t.trim()) : [];

    // Extract content block: everything after "  content: |" until next unindented field
    // The content is deeply indented (6+ spaces). We grab the raw block and strip the leading 6 spaces.
    const contentStart = block.indexOf('  content: |\n');
    let content = '';
    if (contentStart !== -1) {
      const after = block.slice(contentStart + '  content: |\n'.length);
      const lines = after.split('\n');
      const contentLines = [];
      for (const line of lines) {
        // Content lines are indented 6 spaces; a line with <6 spaces or empty terminates the block
        if (line.startsWith('      ')) {
          contentLines.push(line.slice(6));
        } else if (line.trim() === '') {
          contentLines.push('');
        } else {
          break;
        }
      }
      content = contentLines.join('\n').trim();
    }

    if (title) {
      tasks.push({ id, title, statusGroup: statusGroup?.toLowerCase(), priority, tags, content });
    }
  }
  return tasks;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const key = loadKey();
  console.log(`\n🚀 Newsletter-Skill SDD Publish`);
  console.log(`   Base: ${BASE} | DS: ${DS_ID} | Plan: ${PLAN_MODE_ID}\n`);

  // Read tasks.yaml
  const yamlPath = path.join(__dirname, 'tasks.yaml');
  const yaml = fs.readFileSync(yamlPath, 'utf-8');
  const tasks = parseTasks(yaml);
  console.log(`📋 Parsed ${tasks.length} tasks from tasks.yaml`);

  // Check existing tasks on the board to avoid duplicates
  const existing = await api('GET', `/api/v2/dataspheres/${DS_ID}/tasks/search?q=&planModeId=${PLAN_MODE_ID}&limit=200`, null, key);
  const existingTitles = new Set((existing.tasks || []).map(t => t.title?.slice(0, 20)));
  const toCreate = tasks.filter(t => !existingTitles.has(t.title?.slice(0, 20)));
  console.log(`   Existing: ${(existing.tasks || []).length} | To create: ${toCreate.length}\n`);

  if (toCreate.length === 0) {
    console.log('✅ All tasks already exist. Skipping bulk create.\n');
  } else {
    // Step 1: Bulk create all tasks
    console.log(`📦 Step 1: Bulk-creating ${toCreate.length} tasks...`);
    const bulkPayload = {
      datasphereId: DS_ID,
      planModeId: PLAN_MODE_ID,
      tasks: toCreate.map(t => ({
        title: t.title,
        priority: t.priority,
        tags: t.tags,
        status: 'TODO',
      })),
    };
    const bulkResult = await api('POST', `/api/v2/dataspheres/${DS_ID}/tasks/bulk`, bulkPayload, key);
    const created = bulkResult.tasks || bulkResult.created || [];
    console.log(`   Created ${created.length} tasks ✅\n`);

    // Build title → taskId map
    const idMap = {};
    for (const ct of created) {
      // Match by title prefix
      const match = toCreate.find(t => ct.title === t.title || ct.title?.startsWith(t.title?.slice(0, 30)));
      if (match) idMap[match.id] = ct.id;
    }

    // Step 2: Update content + move to correct column
    console.log(`📌 Step 2: Setting content + column for each task...`);
    for (const task of toCreate) {
      const taskId = idMap[task.id];
      if (!taskId) {
        console.log(`   ⚠️  Could not find created ID for ${task.id} — skipping`);
        continue;
      }
      const statusGroupId = STATUS_GROUPS[task.statusGroup];
      if (!statusGroupId) {
        console.log(`   ⚠️  Unknown statusGroup "${task.statusGroup}" for ${task.id}`);
        continue;
      }

      // Update content
      if (task.content) {
        await api('PATCH', `/api/v1/dataspheres/${DS_URI}/tasks/${taskId}`, { content: task.content }, key);
      }

      // Move to correct column
      await api('PATCH', `/api/v2/dataspheres/${DS_ID}/tasks/${taskId}`, { statusGroupId }, key);

      console.log(`   ✅ ${task.id} → ${task.statusGroup} (${taskId})`);
    }
  }

  console.log('\n🎉 Publish complete!');
  console.log(`   Board: https://dataspheres.ai/app/${DS_URI}/planner?planModeId=${PLAN_MODE_ID}`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
