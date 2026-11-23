#!/usr/bin/env node
// compute/queue.mjs - stage and manage Dataspheres AI compute jobs (the Media Studio queue the GPU runners claim from).
// Node 18+, no dependencies. Key and host come from ~/.dataspheres.env (DAI_BASE + DAI_API_KEY) or the environment.
//
//   node queue.mjs stage <jobType> <params.json> <datasphereId> [--key <idempotency key>] [--wait] [--wait-min 40]
//   node queue.mjs list [--status active|SUCCEEDED|FAILED|CANCELLED] [--type <jobType>] [--ds <datasphereId>] [--page 1]
//   node queue.mjs get <jobId>
//   node queue.mjs events <jobId>
//   node queue.mjs wait <jobId> [--wait-min 40]
//   node queue.mjs cancel <jobId>
//   node queue.mjs workflows                                   (the Media Studio workflows you can stage, with each params schema)
//   node queue.mjs graph-stage <graph.json> <datasphereId> [--key <k>] [--watch]   (a DAG: nodes run in parallel, $from wires them)
//   node queue.mjs graph <graphId> | graph-events <graphId> [--after <cursor>] | graph-watch <graphId> | graph-cancel <graphId> | graph-retry <graphId>
//
// Prints JSON. Exit 0 on success (stage/wait: the job SUCCEEDED), 1 on a failed/refused job, 2 on bad usage or no key.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const env = { ...process.env };
const f = path.join(os.homedir(), '.dataspheres.env');
if (fs.existsSync(f)) for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
  const m = /^(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m && !(m[1] in process.env)) env[m[1]] = m[2].replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
}
const base = (env.DAI_BASE || 'https://dataspheres.ai').replace(/\/$/, '');
const key = env.DAI_API_KEY;
const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const has = (n) => args.includes(n);
const out = (o) => console.log(JSON.stringify(o, null, 1));
const usage = () => { console.error(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(3, 11).join('\n')); process.exit(2); };
if (!key) { console.error('No API key: set DAI_API_KEY (and DAI_BASE) in ~/.dataspheres.env'); process.exit(2); }
const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };

// a network blip is retried with a backoff (an idempotency key keeps a retried stage from making two jobs)
async function api(method, p, body) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${base}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
      return { status: r.status, ...j };
    } catch (e) {
      if (i >= 5) throw e;
      await new Promise((w) => setTimeout(w, 2000 * 2 ** i));
    }
  }
}
const done = (s) => ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(s);
async function wait(id) {
  const until = Date.now() + Math.max(1, Number(flag('--wait-min') ?? 40)) * 60_000;
  let last = '';
  for (;;) {
    const r = await api('GET', `/api/v2/compute/jobs/${id}`);
    const j = r.data ?? {};
    const line = `${j.status}${j.placeInLine ? ` #${j.placeInLine} in line` : ""} ${j.progress ?? ""}% ${j.progressMessage ?? ""}`.trim();
    if (line !== last) { console.error(`${id} ${line}`); last = line; }
    if (done(j.status)) return j;
    if (Date.now() > until) return { ...j, waited: 'timeout' };
    await new Promise((w) => setTimeout(w, 10_000));
  }
}

const [cmd, a1, a2, a3] = args;
if (cmd === 'stage') {
  if (!a1 || !a2 || !a3) usage();
  const body = { jobType: a1, params: JSON.parse(fs.readFileSync(a2, 'utf8')), datasphereId: a3, ...(flag('--key') ? { idempotencyKey: flag('--key').slice(0, 120) } : {}) };
  const r = await api('POST', '/api/v2/compute/jobs', body);
  if (!r.ok) { out({ jobId: null, status: 'REFUSED', reason: r.error ?? `HTTP ${r.status}` }); process.exit(1); }
  if (!has('--wait')) { out({ jobId: r.data.id, status: r.data.status }); process.exit(0); }
  const j = await wait(r.data.id);
  out({ jobId: j.id, status: j.status, mediaId: j.mediaId ?? null, outputs: j.outputs ?? [], reason: j.reason ?? j.error ?? null });
  process.exit(j.status === 'SUCCEEDED' ? 0 : 1);
} else if (cmd === 'list') {
  const q = new URLSearchParams();
  for (const [k, n] of [['status', '--status'], ['jobType', '--type'], ['datasphereId', '--ds'], ['page', '--page']]) if (flag(n)) q.set(k, flag(n));
  const r = await api('GET', `/api/v2/compute/jobs?${q}`);
  out(r.ok ? r.data : r); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'get' || cmd === 'events') {
  if (!a1) usage();
  const r = await api('GET', `/api/v2/compute/jobs/${a1}${cmd === 'events' ? '/events' : ''}`);
  out(r.ok ? r.data : r); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'wait') {
  if (!a1) usage();
  const j = await wait(a1);
  out({ jobId: j.id, status: j.status, mediaId: j.mediaId ?? null, outputs: j.outputs ?? [], reason: j.reason ?? j.error ?? null });
  process.exit(j.status === 'SUCCEEDED' ? 0 : 1);
} else if (cmd === 'cancel') {
  if (!a1) usage();
  const r = await api('POST', `/api/v2/compute/jobs/${a1}/cancel`);
  out(r.ok ? r.data : r); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'workflows') {
  const r = await api('GET', '/api/v2/compute/workflows');
  out(r.ok ? r.data : r); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'graph-stage') {
  if (!a1 || !a2) usage();
  const g = JSON.parse(fs.readFileSync(a1, 'utf8'));
  const r = await api('POST', '/api/v2/compute/graphs', { ...g, datasphereId: a2, ...(flag('--key') ? { idempotencyKey: flag('--key').slice(0, 120) } : {}) });
  if (!r.ok) { out({ graphId: null, status: 'REFUSED', reason: r.error ?? `HTTP ${r.status}`, problems: r.problems ?? [] }); process.exit(1); }
  if (!has('--watch')) { out(r.data); process.exit(0); }
  process.exit(await watchGraph(r.data.id));
} else if (cmd === 'graph' || cmd === 'graph-cancel' || cmd === 'graph-retry') {
  if (!a1) usage();
  const r = cmd === 'graph' ? await api('GET', `/api/v2/compute/graphs/${a1}`) : await api('POST', `/api/v2/compute/graphs/${a1}/${cmd.slice(6)}`);
  out(r.ok ? r.data : r); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'graph-events') {
  if (!a1) usage();
  const r = await api('GET', `/api/v2/compute/graphs/${a1}/events${flag('--after') ? `?after=${encodeURIComponent(flag('--after'))}` : ''}`);
  out(r.ok ? r.data : r); process.exit(r.ok ? 0 : 1);
} else if (cmd === 'graph-watch') {
  if (!a1) usage();
  process.exit(await watchGraph(a1));
} else usage();

// follow a graph with its event cursor until it ends; prints each event line to stderr and the final graph to stdout
async function watchGraph(id) {
  let after = '';
  const until = Date.now() + Math.max(1, Number(flag('--wait-min') ?? 120)) * 60_000;
  for (;;) {
    const e = await api('GET', `/api/v2/compute/graphs/${id}/events${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    for (const ev of e.data?.events ?? []) console.error(`${ev.at} ${ev.nodeKey ?? 'graph'} ${ev.type}${ev.progress != null ? ` ${ev.progress}%` : ''} ${ev.message ?? ''}`);
    if (e.data?.next) after = e.data.next;
    const g = (await api('GET', `/api/v2/compute/graphs/${id}`)).data ?? {};
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(g.status) || Date.now() > until) { out(g); return g.status === 'SUCCEEDED' ? 0 : 1; }
    await new Promise((w) => setTimeout(w, 10_000));
  }
}
