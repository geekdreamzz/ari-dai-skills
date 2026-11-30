/**
 * @timestamp 2026-09-03T11:20:00.000Z
 * @filepath .claude/skills/all-dai-sdd/front-matter.mjs
 * @purpose ONE builder for the YAML front matter of every task the loop creates.
 *   `spec_id: <the item's own key>` is what the conductor's session-start audit and
 *   .claude/skills/sdd-conductor/spec-id-guard.mjs key off, and the three v2 creation
 *   sites (TK + VC on --triage, AR on --advance) each hand-rolled their own block and
 *   each omitted it. The loop therefore minted items its own guard immediately flagged;
 *   on 2026-09-03 the supervisor hand-backfilled that field four separate times, and
 *   the missing field even turned another VC's live probe red. Centralising it means a
 *   new creation site cannot forget the field independently - and the builder THROWS
 *   rather than emitting a block without it, so the failure is loud at creation time
 *   instead of quiet until the next audit.
 * @architecture_role Tooling (SDD board authoring).
 * @aria_strategy Not applicable - tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-061 / VC-061 | initiative: context-ledger
 */

/** Canonical field order, so every created item reads the same way on the board. */
export const FRONT_MATTER_ORDER = [
  'spec_id', 'type', 'uuid', 'parent_uuid', 'parent_key', 'intake_ref', 'intake_type',
  'intake_priority', 'validation_kind', 'artifact_type', 'plan_mode_id', 'status', 'auto_generated',
];

export const SPEC_ID_PATTERN = /^[A-Z]{2}-\d{3}$/;

/**
 * Build the `<pre><code class="language-yaml">` block for a v2 board item.
 * Throws when spec_id is missing or is not the item's own key - a task without it is
 * invisible to the spec-id guard and shows up as a violation the moment it is created.
 */
export function v2FrontMatter(fields) {
  const key = fields && fields.spec_id;
  if (!key || !SPEC_ID_PATTERN.test(String(key))) {
    throw new Error(`v2FrontMatter requires spec_id to be the item's own key (e.g. TK-061), got ${JSON.stringify(key)}`);
  }
  const emitted = new Set();
  const lines = ['<pre><code class="language-yaml">'];
  const push = (k, v) => {
    if (v === undefined || v === null || v === '' || emitted.has(k)) return;
    emitted.add(k);
    lines.push(`${k}: ${v}`);
  };
  for (const k of FRONT_MATTER_ORDER) push(k, fields[k]);
  for (const [k, v] of Object.entries(fields)) push(k, v);
  lines.push('</code></pre>');
  return lines.join('\n');
}

/** True when a task body carries a front-matter spec_id (the guard's own rule). */
export function hasFrontMatterSpecId(content) {
  const block = String(content || '').match(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/);
  return Boolean(block && /^\s*spec_id:\s*\S+/m.test(block[1]));
}
