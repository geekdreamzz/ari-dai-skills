// TK-028 — spec_id front-matter injector (artifact: VC-028, initiative: context-ledger)
// Derives a task's spec_id from its title key and injects it into the
// language-yaml front-matter block of the task content. Idempotent by design:
// content that already carries a spec_id: line is never touched.

export function deriveSpecIdFromTitle(title) {
  const m = (title || '').match(/^([A-Z]+-\d+)/);
  return m ? m[1] : null;
}

// True only when a spec_id: line sits INSIDE the language-yaml front-matter
// block. A "spec_id:" substring in prose (e.g. an intake body describing this
// very violation class) is a decoy, not front matter — three board tasks
// (TK-028, IN-040, IN-044) masked themselves from the audit this way.
export function hasFrontMatterSpecId(content) {
  const c = content || '';
  const m = c.match(/<pre[^>]*><code[^>]*class="language-yaml"[^>]*>([\s\S]*?)<\/code><\/pre>/);
  if (m) return /(^|\n)\s*spec_id:/.test(m[1]);
  return false;
}

// Returns the patched content string, or null when nothing should change
// (already has spec_id in front matter, or no key to inject).
export function injectSpecId(content, specId) {
  if (!specId) return null;
  const c = content || '';
  if (hasFrontMatterSpecId(c)) return null;
  const openTag = /<pre[^>]*><code[^>]*class="language-yaml"[^>]*>\n?/;
  if (openTag.test(c)) {
    return c.replace(openTag, (m) => `${m}spec_id: ${specId}\n`);
  }
  return `<pre><code class="language-yaml">spec_id: ${specId}\n</code></pre>${c}`;
}
