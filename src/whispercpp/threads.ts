/**
 * Resolves the whisper.cpp thread count.
 *
 * `0` (or an invalid value) means automatic: use about 80% of the available
 * CPUs, never more than 16. Using every logical core is usually slower because
 * of oversubscription.
 */
export function resolveWhisperThreads(value: number | undefined, available: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.max(1, Math.min(32, Math.round(value)))
  }

  const cpus = Number.isFinite(available) && available > 0 ? Math.floor(available) : 1
  if (cpus <= 1) return 1

  return Math.max(2, Math.min(16, Math.floor(cpus * 0.8)))
}
