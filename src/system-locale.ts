/**
 * Best-effort locale of the machine running the TUI.
 *
 * The TUI has no access to OpenCode's own locale, so it reads the shell
 * environment (`LC_ALL`, `LC_MESSAGES`, `LANG`, `LANGUAGE`) and falls back to
 * `Intl`. This keeps read-aloud on the system language instead of hardcoding
 * the TUI's interface default.
 */
export function systemLocale(): string {
  const env = typeof process !== "undefined" ? process.env : {}
  const raw = env.LC_ALL || env.LC_MESSAGES || env.LANG || env.LANGUAGE || ""
  const first = raw.split(":")[0]?.trim() ?? ""

  if (first) {
    const clean = first.replace(/\.(UTF-8|utf8)$/i, "").replace(/_/g, "-")
    if (clean && clean !== "C" && clean !== "POSIX") return clean
  }

  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || ""
  } catch {
    return ""
  }
}
