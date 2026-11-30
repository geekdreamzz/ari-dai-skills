/**
 * wall-selection.mjs — which validation commands the regression wall runs.
 *
 * A wall re-runs SHIPPED validations. Until 2026-08-19 it ran EVERY VC's command,
 * including ones for work deliberately specced for later, whose scripts do not exist
 * yet. That made the wall permanently red the moment any future work landed on the
 * board — exactly when a wall stops functioning as a gate, because a red that is always
 * red carries no information.
 *
 * Deferred items are RETURNED and printed, never silently dropped. A skip you cannot
 * see is indistinguishable from coverage you do not have.
 *
 * spec: TK-053 / VC-053 | initiative: page-official-chat
 */

/**
 * @param {Array<{key: string, isDone: boolean, commands: Array<{kind?: string, cmd: string}>, kinds?: string[]}>} vaTasks
 * @returns {{entries: Array<{key: string, kind: string, cmd: string}>, unique: Array<{key: string, kind: string, cmd: string}>, deferred: string[], missingCmd: string[]}}
 */
export function selectWallCommands(vaTasks) {
  const entries = [];
  const deferred = [];
  const missingCmd = [];

  for (const va of vaTasks) {
    const cmds = va.commands || [];
    if (cmds.length > 0 && !va.isDone) {
      deferred.push(va.key);
      continue;
    }
    if (cmds.length > 0) {
      const fallbackKind = (va.kinds || []).join('+') || 'general';
      cmds.forEach(c => entries.push({ key: va.key, kind: c.kind || fallbackKind, cmd: c.cmd }));
    } else {
      // A VC with no command is a spec gap, not a deferral — it stays loud whatever
      // its status, because "nothing to run" must never read as "nothing to check".
      missingCmd.push(va.key);
    }
  }

  const seen = new Set();
  const unique = entries.filter(e => !seen.has(e.cmd) && seen.add(e.cmd));
  return { entries, unique, deferred, missingCmd };
}
