import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Creates a private per-operation directory for sensitive temporary files. */
export function createPrivateTempDir(prefix = "opencode-voice-dictation-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  try {
    // mkdtemp uses a random name; chmod makes the intended mode explicit on
    // platforms where the process umask would otherwise be inherited.
    chmodSync(dir, 0o700)
    return dir
  } catch (cause) {
    rmSync(dir, { recursive: true, force: true })
    throw cause
  }
}

/** Writes a new file without following an existing symlink or overwriting it. */
export function writePrivateFile(path: string, data: string | Buffer): void {
  writeFileSync(path, data, { mode: 0o600, flag: "wx" })
}

export function removePrivateTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}
