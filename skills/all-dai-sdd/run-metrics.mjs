#!/usr/bin/env node
/**
 * run-metrics.mjs — wall-clock accountability for the SDD loop runner.
 *
 * spec: TK-051 | initiative: context-ledger | artifact: VC-051
 *
 * Owner ruling 2026-09-03 (INT-046): a 25-minute task that reports only a total
 * is unaccountable. Supervisor measurement showed validation execution is under
 * 1% of a typical task wall clock — the other 99% is the worker agent's own
 * loop, and ralph-run discarded that transcript after parsing the sigil.
 *
 * This module gives the runner:
 *   - parseStreamTranscript(raw)  — tool-call count + final text from a
 *     `claude --print --output-format stream-json` transcript (plain-text safe)
 *   - persistWorkerRun(...)       — durable .sdd-runs/<initiative>/<KEY>-<ts>.log
 *   - decompositionLine(...)      — wall = worker + validation + gate + overhead
 *   - isSlowTask / slowTaskRecord / appendStructuredFailure — the WALL BUDGET
 *     guardrail: a structured record naming the top time sink instead of a bare
 *     TIMEOUT line
 *   - costWarning / recordCommandCost — per-VC validation-command cost ledger;
 *     a command over 60s must carry a cost_justification: line in front matter
 */

import fs from 'node:fs';
import path from 'node:path';

// Commands that legitimately dominate a worker's wall clock when they appear in
// its Bash tool calls. Matched against tool inputs to name the sink.
const HEAVY_CMD_RE = /(npm run test:core|npx playwright test[^\n"']*|npx? vitest run[^\n"']*|npm run build|docker compose (?:build|up)[^\n"']*|npx tsc[^\n"']*)/;

// spec: TK-051 — tolerant stream-json parser. Non-JSON input (legacy plain
// --print output) falls through untouched so the sigil parser still works.
export function parseStreamTranscript(raw) {
  const text = String(raw || '');
  let finalText = null, toolCalls = 0, numTurns = null, isStream = false;
  const toolUses = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let ev; try { ev = JSON.parse(t); } catch { continue; }
    if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') continue;
    isStream = true;
    if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        if (block?.type === 'tool_use') {
          toolCalls++;
          const cmd = typeof block.input?.command === 'string' ? block.input.command.slice(0, 200) : '';
          toolUses.push({ name: block.name || 'unknown', command: cmd });
        }
      }
    }
    if (ev.type === 'result') {
      if (typeof ev.result === 'string') finalText = ev.result;
      if (typeof ev.num_turns === 'number') numTurns = ev.num_turns;
    }
  }
  if (!isStream) return { isStream: false, finalText: text, toolCalls: null, toolUses: [], numTurns: null };
  return { isStream: true, finalText: finalText ?? '', toolCalls, toolUses, numTurns };
}

export function runsDirFor(gitRoot, initiative) {
  return path.join(gitRoot, '.sdd-runs', initiative || 'current');
}

// spec: TK-051 — persist the worker transcript the runner used to throw away.
// Returns the repo-root-relative path so it can be printed and read back.
export function persistWorkerRun({ gitRoot, initiative, key, raw }) {
  const dir = runsDirFor(gitRoot, initiative);
  fs.mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const abs = path.join(dir, `${key}-${ts}.log`);
  fs.writeFileSync(abs, String(raw || ''), 'utf-8');
  return path.relative(gitRoot, abs).replace(/\\/g, '/');
}

// spec: TK-051 — the one-line decomposition. Four numbers (worker, validation,
// gate, overhead) that sum to the wall clock exactly; overhead is the measured
// remainder, and if it exceeds 1.0m the line flags the unaccounted time instead
// of hiding it.
export function decompositionLine({ key, wallMin, workerMin, validationMin, gateMin, toolCalls, transcriptPath }) {
  const overhead = wallMin - workerMin - validationMin - gateMin;
  const f = (n) => (Math.round(n * 10) / 10).toFixed(1);
  const flag = Math.abs(overhead) > 1.0 ? '  ⚠ unaccounted >1m — timing markers missing or clock skew' : '';
  return `⏱ ${key} decomposition: wall ${f(wallMin)}m = worker ${f(workerMin)}m + validation ${f(validationMin)}m + gate ${f(gateMin)}m + overhead ${f(overhead)}m · ${toolCalls == null ? '?' : toolCalls} tool call(s) · transcript ${transcriptPath || '(none)'}${flag}`;
}

// spec: TK-051 — name the top time sink: the dominating phase, and inside a
// worker-dominated task the longest-looking single command, or 'agent
// exploration' when no command dominates.
export function topTimeSink({ workerMin = 0, validationMin = 0, gateMin = 0, validationCmds = [], toolUses = [], toolCalls = null }) {
  const phases = [
    ['worker', workerMin],
    ['validation', validationMin],
    ['gate', gateMin],
  ].sort((a, b) => b[1] - a[1]);
  const [top] = phases;
  if (top[0] === 'validation') {
    return `validation command: ${validationCmds[0] || '(declared validation_command)'} (${validationMin.toFixed(1)}m)`;
  }
  if (top[0] === 'gate') {
    return `review gate (mutation re-runs of the validation command) (${gateMin.toFixed(1)}m)`;
  }
  const heavy = toolUses.map(u => u.command).filter(Boolean).map(c => c.match(HEAVY_CMD_RE)?.[1]).find(Boolean);
  if (heavy) return `worker command: ${heavy}`;
  const n = toolCalls == null ? toolUses.length : toolCalls;
  return `agent exploration (${n} tool call(s), no single command dominates)`;
}

// spec: TK-051 — the WALL BUDGET: fires only with a meaningful sample and a
// task at 4x the running median (never under 15m, matching the runner's ceiling
// philosophy: investigate outliers, don't raise ceilings).
export function isSlowTask(wallMin, medianMin, samples) {
  return samples >= 3 && wallMin > Math.max(medianMin * 4, 15);
}

export function slowTaskRecord({ key, taskId, wallMin, medianMin, ceilingMin = null, sink, transcriptPath, toolCalls = null, timedOut = false }) {
  return {
    record: 'slow-task',
    at: new Date().toISOString(),
    key,
    taskId: taskId || null,
    wallMin: Math.round(wallMin * 10) / 10,
    medianMin: Math.round(medianMin * 10) / 10,
    factor: medianMin > 0 ? Math.round((wallMin / medianMin) * 10) / 10 : null,
    ceilingMin,
    timedOut,
    sink,
    toolCalls,
    transcriptPath: transcriptPath || null,
  };
}

// spec: TK-051 — structured failure entry (JSON on one line) instead of the
// bare "TIMEOUT after Nm" prose the owner could not act on.
export function appendStructuredFailure(failLogPath, keyOrId, record) {
  const entry = `[${new Date().toISOString()}] ${keyOrId} — SLOW-TASK ${JSON.stringify(record)}\n---\n`;
  fs.appendFileSync(failLogPath, entry, 'utf-8');
  return entry;
}

// spec: TK-051 — a validation command over 60s must justify its cost in the
// VC front matter (cost_justification: <why>) or the advance warns out loud.
export const COST_JUSTIFICATION_THRESHOLD_S = 60;

export function costWarning({ seconds, content }) {
  if (seconds <= COST_JUSTIFICATION_THRESHOLD_S) return null;
  if (/cost_justification:/i.test(String(content || ''))) return null;
  return `validation command measured ${Math.round(seconds)}s (> ${COST_JUSTIFICATION_THRESHOLD_S}s) with no cost_justification: line in front matter — justify the cost or cheapen the command`;
}

export function commandCostsPath(gitRoot) {
  return path.join(gitRoot, '.sdd-runs', 'command-costs.json');
}

export function recordCommandCost(gitRoot, { key, cmd, seconds, exitCode = 0 }) {
  const p = commandCostsPath(gitRoot);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  let data = {};
  try { data = JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { /* first write */ }
  if (!data[key]) data[key] = [];
  data[key] = data[key].filter(e => e.cmd !== cmd);
  data[key].push({ cmd, seconds: Math.round(seconds * 10) / 10, exitCode, at: new Date().toISOString() });
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  return path.relative(gitRoot, p).replace(/\\/g, '/');
}

export function readCommandCosts(gitRoot) {
  try { return JSON.parse(fs.readFileSync(commandCostsPath(gitRoot), 'utf-8')); } catch { return {}; }
}
