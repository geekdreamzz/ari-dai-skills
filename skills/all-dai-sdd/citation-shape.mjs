// spec: TK-060 · VC-060 | initiative: ari-runtime-hardening | artifact: VC-060
//
// The AR citation gate harvests every <code> span in an artifact and tries to
// resolve each as a file on disk. But an AR that EXPLAINS its own implementation
// quotes identifiers, expressions and regex literals in <code> spans too. On
// 2026-09-04 (INT-060) AR-018's spans included: codePaths, implSection, rawPaths,
// checkImplFilesFilled(implSection, rawPaths), loop.mjs:1557, process.exit(1),
// and the regex literal /PATCH this list with the real files/i — and it was that
// regex literal the gate reported as 'cited file missing on disk', because the
// filter accepted anything starting with "/" as an absolute Unix path.
//
// This is the THIRD instance of the same used-versus-mentioned bug in one night
// (peers: INT-055 structural-boundary detector, TK-069/TK-088 decorator gate).
//
// Fix per intake: skip <code> spans that are NOT path-shaped — regex literals,
// call expressions, bare identifiers, tokens with whitespace, and file:LINE
// refs normalised to their file portion. Do NOT drop the existence check.

export function isRegexLiteral(p) {
  return /^\/.+\/[gimsuy]+$/.test(p);
}

export function isCallExpression(p) {
  return /[()]/.test(p);
}

export function hasWhitespace(p) {
  return /\s/.test(p);
}

export function hasPathSeparator(p) {
  return /[\\/]/.test(p);
}

export function stripLineRef(p) {
  return p.replace(/:\d+(?::\d+)?$/, '');
}

export function isPathShapedCitation(p) {
  if (isRegexLiteral(p)) return false;
  if (isCallExpression(p)) return false;
  if (hasWhitespace(p)) return false;
  const stripped = stripLineRef(p);
  if (!hasPathSeparator(stripped)) return false;
  return /^[A-Z]:\\|^\/|^(src|tests|prisma|scripts|packages|apps)[\\/]|^\.[\w.-]+[\\/]/.test(stripped);
}
