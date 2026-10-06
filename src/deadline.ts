/**
 * Per-attempt deadline plus an optional parent abort.
 * The parent signal stops leftover work. It does not replace the attempt timeout.
 */

export function attemptSignal(timeoutMs: number, parent?: AbortSignal): AbortSignal {
  const attempt = AbortSignal.timeout(timeoutMs);
  if (!parent) return attempt;
  return AbortSignal.any([attempt, parent]);
}
