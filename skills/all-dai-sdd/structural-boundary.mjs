/**
 * @timestamp 2026-09-04T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/structural-boundary.mjs
 * @purpose STRUCTURAL vs ACCURACY LANE BOUNDARY (INT-081 / TK-014 / VC-014,
 *   initiative ari-runtime-hardening).
 *
 *   Owner ruling 2026-09-03. Of 34 VCs on the context-ledger board carrying a
 *   validation command, 15 were deterministic probes, 13 vitest, 5 playwright,
 *   1 other - and ZERO supervisor probes called a model. The cassette pattern
 *   was already proven twice (vc908-worker-exit-probe cassettes a synthetic
 *   worker; vc914-max-turns-boost-probe replays real .sdd-runs transcripts) and
 *   golden-traces/ was on disk but nearly unused. What was missing: enforcement.
 *   17.53 USD (39% of a single day) burned in the model-dependent lane on two
 *   re-served error_max_turns runs because nothing said "this VC must be free".
 *
 *   The rule.
 *   - Every VC declares validation_tier: structural | accuracy in its front
 *     matter. Undeclared -> defaults to structural (the cheap lane is the
 *     default; the model lane is opt-in).
 *   - STRUCTURAL means contracts, shapes, state machines, DB/schema, routing
 *     decisions given fixed inputs. Cassette-backed, no network to a live
 *     model, blocking. Static scan of every referenced probe/spec file refuses
 *     any of: `@anthropic-ai/sdk`, `import ... anthropic`, `openai`, `ollama`,
 *     `@google/generative-ai`, host tokens `api.anthropic.com`,
 *     `api.openai.com`, `generativelanguage.googleapis.com`, or env reads for
 *     ANTHROPIC_API_KEY / OPENAI_API_KEY. A structural probe that reaches for
 *     a live model is not structural.
 *   - ACCURACY means intent / fulfillment / answer quality. Live model,
 *     budgeted, non-blocking, compared against a recorded baseline. The gate
 *     the other direction: an accuracy VC with no baseline artifact (a
 *     tests/fixtures/golden-traces/* file or an .sdd-runs cassette) cannot
 *     advance - accuracy asserted in prose is not accuracy tested.
 *
 *   Comment lines (// ...) are ignored so a probe can talk about the tokens
 *   it forbids without being flagged. Only executable references count.
 *
 *   This module is import-safe (no top-level side effects). loop.mjs imports
 *   its two functions and applies them inside --advance for VC/VA items,
 *   between the "typed validation_command gate" and the "anti-rubber-stamp
 *   review gate", so the boundary fires whether or not the command already
 *   passed exit-code 0.
 *
 * @architecture_role Gate - all-dai-sdd protocol enforcement.
 * @aria_strategy Not applicable - tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-014 | initiative: ari-runtime-hardening | artifact: VC-014
 */
import fs from 'node:fs';
import path from 'node:path';

const stripTags = (s) => String(s || '')
  .replace(/\s*(?:<\/?[a-z][^>]*>\s*)+$/gi, '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

/** Read validation_tier from front matter. Default: 'structural'. */
export function parseValidationTier(content) {
  const m = String(content || '').match(/validation_tier:\s*([a-z_-]+)/i);
  const raw = m ? stripTags(m[1]).toLowerCase() : '';
  if (raw === 'accuracy' || raw === 'live' || raw === 'model') return 'accuracy';
  return 'structural';
}

/**
 * Extract file tokens from a shell command that plausibly reference a probe/spec on disk.
 * We accept: any path ending in .js/.mjs/.cjs/.ts/.tsx/.cts/.mts (relative, absolute, or
 * with drive letter). The caller must still guard with fs.existsSync - a token that does
 * not resolve to a real file is silently dropped. This permissive matcher covers both
 * repo-relative probes (`node scripts/sdd/vc014-...mjs`) and OS temp paths used in tests.
 */
export function referencedFiles(cmd) {
  const out = new Set();
  const re = /(?:^|[\s'"`])((?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|(?:[\w.-]+[\\/]))[^\s'"`;|&<>]+?\.(?:[cm]?[jt]sx?))/g;
  for (const m of String(cmd || '').matchAll(re)) out.add(m[1].replace(/\\/g, '/'));
  return [...out];
}

/**
 * Strip line/block comments so we can scan for LIVE-MODEL tokens without
 * flagging a probe that discusses (in a comment) the very tokens it forbids.
 * This is intentionally simple - we only need "no false positives on comments";
 * we do NOT need a real parser.
 */
export function stripComments(src) {
  let out = '';
  let i = 0;
  const s = String(src || '');
  const n = s.length;
  let inStr = null; // '"' | "'" | '`'
  while (i < n) {
    const c = s[i];
    const c2 = s[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\' && i + 1 < n) { out += s[i + 1]; i += 2; continue; }
      if (c === inStr) inStr = null;
      i++;
      continue;
    }
    if (c === '/' && c2 === '/') {
      // consume to end of line
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n - 1 && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; out += c; i++; continue; }
    out += c;
    i++;
  }
  return out;
}

/**
 * TK-055 / VC-055 (gate-contradiction fix): strip comments AND the *bodies* of
 * template literals + regex literals, while preserving line numbers and keeping
 * single- and double-quoted string bodies intact.
 *
 * WHY. The pre-fix scanner walked source with only comments stripped, then hit
 * every literal `@anthropic-ai/sdk` / `api.anthropic.com` / `ANTHROPIC_API_KEY`
 * character sequence it found. Fixture code inside `fs.writeFileSync(x, \`...\`)`
 * template literals therefore tripped the gate, and the VC-014 probe (whose
 * whole job is DETECT those tokens) flagged itself with 7 phantom hits at
 * lines 44/45/50/52/87/95 - the same "used vs witnessed" contradiction that
 * killed the dead-engine guard. INT-055 offered three fixes; this file
 * combines options 1 + 3: strip literals that hold pattern data (template
 * bodies + regex bodies), then require syntactic context (import/require/
 * fetch/env-read) around a match. Single- and double-quoted strings stay
 * because real imports and URL calls need their specifier characters visible
 * to the pattern.
 *
 * Line-preserving: newline characters INSIDE a stripped body are retained so
 * `hit.line` still points at the source line. Only the non-newline body chars
 * are dropped.
 *
 * spec: TK-055 | initiative: ari-runtime-hardening | artifact: VC-055
 */
export function stripCommentsAndFixtures(src) {
  const s = String(src || '');
  const n = s.length;
  let out = '';
  let i = 0;
  // Track the previous non-whitespace char in the OUTPUT stream so we can
  // decide whether a `/` starts a regex literal or is a division operator.
  let prevNonWs = '';
  const REGEX_START_PREDECESSORS = new Set([
    '', '(', ',', '=', '!', '&', '|', '?', ':', ';', '{', '}', '[',
    '+', '-', '*', '%', '^', '~', '<', '>', '\n',
  ]);
  const REGEX_START_KEYWORDS = /(?:^|[^\w$])(?:return|typeof|void|delete|throw|new|in|instanceof|yield|await|case|do|else)$/;
  const canStartRegex = () => {
    if (REGEX_START_PREDECESSORS.has(prevNonWs)) return true;
    return REGEX_START_KEYWORDS.test(out.slice(-16));
  };
  const push = (ch) => {
    out += ch;
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') prevNonWs = ch;
  };
  while (i < n) {
    const c = s[i];
    const c2 = s[i + 1];
    // Line comment
    if (c === '/' && c2 === '/') {
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    // Block comment - preserve newlines so line numbers survive
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n - 1 && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') out += '\n'; // do not touch prevNonWs
        i++;
      }
      i += 2;
      continue;
    }
    // Regex literal - body dropped, delimiters kept. Only when a regex can
    // legally start here (heuristic on previous non-ws char / keyword).
    if (c === '/' && canStartRegex()) {
      // Scan to the closing unescaped `/` on the same line. If we never find
      // one, treat this `/` as division and fall through.
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const cj = s[j];
        if (cj === '\n') { j = -1; break; } // unterminated - not a regex
        if (cj === '\\' && j + 1 < n) { j += 2; continue; }
        if (cj === '[') { inClass = true; j++; continue; }
        if (cj === ']') { inClass = false; j++; continue; }
        if (cj === '/' && !inClass) break;
        j++;
      }
      if (j > 0 && j < n && s[j] === '/') {
        push('/');
        push('/'); // body erased, delimiters kept adjacent
        i = j + 1;
        // consume flag chars
        while (i < n && /[gimsuy]/.test(s[i])) { push(s[i]); i++; }
        continue;
      }
      // fall through - not a regex, treat `/` as division
    }
    // Template literal - body dropped, backticks kept. Newlines preserved.
    if (c === '`') {
      push('`');
      i++;
      while (i < n) {
        const cc = s[i];
        if (cc === '\\' && i + 1 < n) { i += 2; continue; }
        if (cc === '`') break;
        // template ${...} interpolation - skip the JS inside too (we drop
        // the code because the surrounding string is fixture data anyway).
        if (cc === '$' && s[i + 1] === '{') {
          i += 2;
          let depth = 1;
          while (i < n && depth > 0) {
            const cd = s[i];
            if (cd === '{') depth++;
            else if (cd === '}') depth--;
            if (cd === '\n') out += '\n';
            if (depth > 0) i++;
          }
          i++; // consume closing `}`
          continue;
        }
        if (cc === '\n') out += '\n';
        i++;
      }
      if (i < n) { push('`'); i++; }
      continue;
    }
    // Single / double quoted string - PRESERVE the body (needed for import
    // specifiers, require() specifiers, and URL string arguments to fetch).
    if (c === '"' || c === "'") {
      const quote = c;
      push(quote);
      i++;
      while (i < n) {
        const cc = s[i];
        if (cc === '\\' && i + 1 < n) { push(cc); push(s[i + 1]); i += 2; continue; }
        if (cc === '\n') { out += '\n'; i++; continue; } // unterminated single-line string
        push(cc);
        i++;
        if (cc === quote) break;
      }
      continue;
    }
    if (c === '\n') { out += '\n'; i++; continue; }
    push(c);
    i++;
  }
  return out;
}

/**
 * Tokens that indicate a LIVE MODEL CALL. Every pattern requires syntactic
 * context around the SDK name / URL / env var so that:
 *   - a description string like `check('imports @anthropic-ai/sdk', ...)`
 *     is NOT flagged (there's no import/from/require/fetch around the name);
 *   - a regex literal body `/@anthropic-ai\/sdk/g` in the scanner or a probe
 *     is NOT flagged (stripCommentsAndFixtures already dropped the body);
 *   - a template literal fixture holding source code that gets written to
 *     disk is NOT flagged (template body stripped too).
 * Real usage still fires: `import ... from '<sdk>'`, `require('<sdk>')`,
 * `fetch('https://api.anthropic.com/...')`, `process.env.<KEY>_API_KEY`.
 *
 * spec: TK-055 | initiative: ari-runtime-hardening | artifact: VC-055
 */
const LIVE_MODEL_PATTERNS = [
  // Negative lookbehind (?<!['"]) rejects matches whose leading keyword sits
  // inside a preserved single- or double-quoted string body (e.g. the label
  // "require('@anthropic-ai/sdk')" in this file's own pattern table, or a
  // check() title like 'import from anthropic'). Real imports/requires are
  // always preceded by whitespace, `{`, `(`, `=`, `;`, `.`, or a newline.
  { rx: /(?<!['"])\bimport\b[^;\n]{0,200}\bfrom\s+['"]@anthropic-ai\/sdk['"]/g, label: '@anthropic-ai/sdk import' },
  { rx: /(?<!['"])\brequire\s*\(\s*['"]@anthropic-ai\/sdk['"]\s*\)/g,           label: "require @anthropic-ai/sdk" },
  { rx: /(?<!['"])\bimport\b[^;\n]{0,200}\bfrom\s+['"]anthropic['"]/g,          label: 'import from anthropic' },
  { rx: /(?<!['"])\brequire\s*\(\s*['"]anthropic['"]\s*\)/g,                    label: 'require anthropic' },
  { rx: /(?<!['"])\bimport\b[^;\n]{0,200}\bfrom\s+['"]openai['"]/g,             label: 'import from openai' },
  { rx: /(?<!['"])\brequire\s*\(\s*['"]openai['"]\s*\)/g,                       label: 'require openai' },
  { rx: /(?<!['"])\bimport\b[^;\n]{0,200}\bfrom\s+['"]@google\/generative-ai['"]/g, label: '@google/generative-ai import' },
  { rx: /(?<!['"])\brequire\s*\(\s*['"]@google\/generative-ai['"]\s*\)/g,       label: 'require @google/generative-ai' },
  { rx: /(?<!['"])\bimport\b[^;\n]{0,200}\bfrom\s+['"]ollama['"]/g,             label: 'import from ollama' },
  { rx: /(?<!['"])\brequire\s*\(\s*['"]ollama['"]\s*\)/g,                       label: 'require ollama' },
  // URL calls: require the URL to sit inside a fetch / http-client argument
  // or a request-style string literal (must include a protocol or `//` so a
  // description string mentioning the host bare cannot match).
  { rx: /\b(?:fetch|axios|got|ky|request|http\.(?:get|post|request)|https\.(?:get|post|request))\s*\(\s*['"`][^'"`]{0,120}api\.anthropic\.com/g, label: 'live call to api.anthropic.com' },
  { rx: /['"`](?:https?:)?\/\/[^'"`\s]*api\.anthropic\.com/g,          label: 'api.anthropic.com URL literal' },
  { rx: /\b(?:fetch|axios|got|ky|request|http\.(?:get|post|request)|https\.(?:get|post|request))\s*\(\s*['"`][^'"`]{0,120}api\.openai\.com/g, label: 'live call to api.openai.com' },
  { rx: /['"`](?:https?:)?\/\/[^'"`\s]*api\.openai\.com/g,             label: 'api.openai.com URL literal' },
  { rx: /\b(?:fetch|axios|got|ky|request|http\.(?:get|post|request)|https\.(?:get|post|request))\s*\(\s*['"`][^'"`]{0,120}generativelanguage\.googleapis\.com/g, label: 'live call to generativelanguage.googleapis.com' },
  { rx: /['"`](?:https?:)?\/\/[^'"`\s]*generativelanguage\.googleapis\.com/g, label: 'generativelanguage.googleapis.com URL literal' },
  { rx: /\b(?:fetch|axios|got|ky|request|http\.(?:get|post|request)|https\.(?:get|post|request))\s*\(\s*['"`][^'"`]{0,120}api\.elevenlabs\.io/g, label: 'live call to api.elevenlabs.io' },
  { rx: /['"`](?:https?:)?\/\/[^'"`\s]*api\.elevenlabs\.io/g,          label: 'api.elevenlabs.io URL literal' },
  // Env reads: `process.env.X_API_KEY` is a JS member-expression; it cannot
  // legitimately appear inside a preserved '/"' string (those are description
  // strings, not code) - the token requires code context to execute.
  { rx: /\bprocess\.env\.ANTHROPIC_API_KEY\b/g,                        label: 'ANTHROPIC_API_KEY env read' },
  { rx: /\bprocess\.env\.OPENAI_API_KEY\b/g,                           label: 'OPENAI_API_KEY env read' },
];

/**
 * Scan the executable body of one file for live-model references.
 * Returns [{ token, label, line }] - empty means clean.
 *
 * TK-055 / VC-055: uses stripCommentsAndFixtures so fixture code inside
 * template literals and pattern bodies inside regex literals are NOT scanned
 * for live-model tokens. The scanner's own pattern table and any probe that
 * ASSERTS about the forbidden tokens can coexist with the boundary without
 * flagging themselves.
 *
 * spec: TK-055 | initiative: ari-runtime-hardening | artifact: VC-055
 */
export function scanFileForLiveModel(absPath) {
  if (!fs.existsSync(absPath)) return [];
  const raw = fs.readFileSync(absPath, 'utf-8');
  const stripped = stripCommentsAndFixtures(raw);
  // Env-read pattern needs code context - additionally strip preserved single/
  // double string bodies for THAT pass so a description string like
  // `check('reads process.env.OPENAI_API_KEY', ...)` does not phantom-hit.
  const strippedForEnv = stripSingleDoubleStrings(stripped);
  const ENV_LABELS = new Set(['ANTHROPIC_API_KEY env read', 'OPENAI_API_KEY env read']);
  const hits = [];
  for (const { rx, label } of LIVE_MODEL_PATTERNS) {
    const source = ENV_LABELS.has(label) ? strippedForEnv : stripped;
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(source)) !== null) {
      const before = source.slice(0, m.index);
      const line = before.split('\n').length;
      hits.push({ token: m[0], label, line });
    }
  }
  return hits;
}

/**
 * Second-stage stripper used only for env-read scanning: erase the bodies of
 * '..' and ".." strings while keeping the delimiters and newlines. Import and
 * URL patterns run against the fixture-stripped source (which preserves these
 * strings) so their specifiers stay visible; env-reads run against the
 * doubly-stripped source so a description string cannot phantom-hit.
 *
 * spec: TK-055 | initiative: ari-runtime-hardening | artifact: VC-055
 */
export function stripSingleDoubleStrings(src) {
  const s = String(src || '');
  const n = s.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === '"' || c === "'") {
      const q = c;
      out += q;
      i++;
      while (i < n) {
        const cc = s[i];
        if (cc === '\\' && i + 1 < n) { i += 2; continue; }
        if (cc === '\n') { out += '\n'; i++; continue; }
        if (cc === q) { out += q; i++; break; }
        i++; // body char dropped
      }
      continue;
    }
    if (c === '`') {
      // template already had body erased upstream; just copy through
      out += c;
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * ENFORCE the boundary for a VC. Given:
 *   { gitRoot, content, validationCommands: [{ kind, cmd }], validationOutputs: [string] }
 * Returns { tier, pass, issues: [], notes: [] }.
 *
 * - STRUCTURAL: every file referenced by any command must scan clean (no live-
 *   model tokens outside comments). Empty file references are permitted -
 *   npm/vitest gate commands (`npm run test:core`) do not name a file.
 * - ACCURACY: at least one command output OR the content must reference a
 *   recorded baseline artifact - tests/fixtures/golden-traces/ or an
 *   .sdd-runs/ cassette path.
 */
export function enforceStructuralBoundary({ gitRoot, content, validationCommands = [], validationOutputs = [] }) {
  const tier = parseValidationTier(content);
  const issues = [];
  const notes = [];

  if (tier === 'structural') {
    const files = new Set();
    for (const c of validationCommands) for (const f of referencedFiles(c.cmd)) files.add(f);
    let scanned = 0;
    for (const rel of files) {
      const abs = path.resolve(gitRoot, rel);
      if (!fs.existsSync(abs)) continue;
      scanned++;
      const hits = scanFileForLiveModel(abs);
      if (hits.length) {
        for (const h of hits) {
          issues.push(`structural tier: ${rel}:${h.line} references ${h.label} (${h.token}) - live-model references are forbidden in the structural lane`);
        }
      }
    }
    notes.push(`structural tier: scanned ${scanned} referenced file(s) for live-model tokens`);
  } else {
    const combined = (validationOutputs || []).join('\n') + '\n' + String(content || '');
    const hasBaseline = /tests\/fixtures\/golden-traces\//.test(combined) || /\.sdd-runs\//.test(combined);
    if (!hasBaseline) {
      issues.push('accuracy tier: no recorded baseline artifact referenced. An accuracy VC must diff its output against a golden trace (tests/fixtures/golden-traces/) or an .sdd-runs cassette - prose comparison is not accuracy.');
    } else {
      notes.push('accuracy tier: baseline artifact reference found');
    }
  }

  return { tier, pass: issues.length === 0, issues, notes };
}
