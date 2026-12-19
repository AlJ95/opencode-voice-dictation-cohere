import { spawn, type ChildProcess } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin/tui"

export interface InsertOptions {
  /** auto (default), type, clipboard or append. */
  mode?: string
}

export interface InsertResult {
  ok: boolean
  method: "append" | "type" | "clipboard" | "none"
  message: string
}

interface RunResult {
  code: number | null
  stderr: string
}

function commandExists(command: string): boolean {
  const path = process.env.PATH ?? ""
  const delimiter = process.platform === "win32" ? ";" : ":"
  const extensions =
    process.platform === "win32" && !/\.[a-z0-9]+$/i.test(command)
      ? [".exe", ".cmd", ".bat", ".com", ""]
      : [""]

  return path.split(delimiter).some((directory) => {
    return extensions.some((extension) => {
      try {
        accessSync(join(directory || ".", `${command}${extension}`), process.platform === "win32" ? constants.F_OK : constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  })
}

function isWsl(): boolean {
  if (process.env.WSL_DISTRO_NAME) return true

  try {
    return readFileSync("/proc/version", "utf8").toLowerCase().includes("microsoft")
  } catch {
    return false
  }
}

function isWayland(): boolean {
  return Boolean(process.env.WAYLAND_DISPLAY) || process.env.XDG_SESSION_TYPE === "wayland"
}

function isX11(): boolean {
  return Boolean(process.env.DISPLAY) && !isWayland()
}

function run(command: string, args: string[], input?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess

    try {
      child = spawn(command, args, {
        stdio: ["pipe", "ignore", "pipe"],
        windowsHide: true,
      })
    } catch (cause) {
      resolve({ code: null, stderr: cause instanceof Error ? cause.message : String(cause) })
      return
    }

    let stderr = ""
    let settled = false

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stderr: stderr.slice(-2000) })
    }

    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      finish(null)
    }, 20000)

    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000)
    })

    child.once("error", (cause) => {
      stderr = (stderr + (cause instanceof Error ? cause.message : String(cause))).slice(-2000)
      finish(null)
    })
    // Clipboard helpers can fork into the background and keep stdio open.
    // Waiting for close would block until the timeout even after copying.
    child.once("exit", (code) => finish(code))

    if (input !== undefined) child.stdin?.end(input)
    else child.stdin?.end()
  })
}

/** Copies text without waiting for a clipboard helper's background process. */
function runClipboard(command: string, args: string[], input: string): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess

    try {
      child = spawn(command, args, {
        stdio: ["pipe", "ignore", "ignore"],
        detached: true,
        windowsHide: true,
      })
    } catch (cause) {
      resolve({ code: null, stderr: cause instanceof Error ? cause.message : String(cause) })
      return
    }

    let stderr = ""
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.unref()
      resolve({ code, stderr: stderr.slice(-2000) })
    }
    const timer = setTimeout(() => finish(null), 2000)

    child.once("error", (cause) => {
      stderr = cause instanceof Error ? cause.message : String(cause)
      finish(null)
    })
    child.once("exit", (code) => finish(code))
    child.stdin?.once("error", () => finish(null))
    child.stdin?.end(input, () => {
      // The helper may stay alive to own the X selection. Input is flushed;
      // don't wait for that background process to terminate.
      setTimeout(() => finish(0), 50)
    })
  })
}

function powershell(): string | undefined {
  const candidates = [
    process.env.POWERSHELL,
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    "powershell.exe",
  ]

  for (const candidate of candidates) {
    if (!candidate) continue
    if (candidate.includes("/") ? existsSync(candidate) : commandExists(candidate)) return candidate
  }

  return undefined
}

async function copyX11(text: string): Promise<boolean> {
  if (commandExists("xclip")) {
    const result = await runClipboard("xclip", ["-selection", "clipboard"], text)
    if (result.code === 0) return true
  }

  if (commandExists("xsel")) {
    const result = await runClipboard("xsel", ["--clipboard", "--input"], text)
    if (result.code === 0) return true
  }

  return false
}

async function typeX11(text: string): Promise<boolean> {
  if (!commandExists("xdotool")) return false
  const result = await run("xdotool", ["type", "--clearmodifiers", "--delay", "0", "--", text])
  return result.code === 0
}

async function pasteX11(): Promise<boolean> {
  if (!commandExists("xdotool")) return false
  const result = await run("xdotool", ["key", "--clearmodifiers", "ctrl+shift+v"])
  return result.code === 0
}

async function copyWayland(text: string): Promise<boolean> {
  if (!commandExists("wl-copy")) return false
  const result = await runClipboard("wl-copy", [], text)
  return result.code === 0
}

async function typeWayland(text: string): Promise<boolean> {
  if (!commandExists("wtype")) return false
  const result = await run("wtype", ["--", text])
  return result.code === 0
}

async function pasteWayland(): Promise<boolean> {
  if (!commandExists("wtype")) return false
  const result = await run("wtype", ["-M", "ctrl", "-M", "shift", "-k", "v", "-m", "shift", "-m", "ctrl"])
  return result.code === 0
}

export function wslClipboardCommand(text: string): string {
  const encoded = Buffer.from(text, "utf8").toString("base64")
  return `Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))`
}

async function copyWsl(ps: string, text: string): Promise<boolean> {
  const result = await run(ps, ["-NoProfile", "-NonInteractive", "-Command", wslClipboardCommand(text)])
  return result.code === 0
}

async function pasteWsl(ps: string): Promise<boolean> {
  const result = await run(ps, [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^+v')",
  ])

  return result.code === 0
}

function none(message: string): InsertResult {
  return { ok: false, method: "none", message }
}

/**
 * OpenCode V2 has no public prompt-append method. When a prompt is focused,
 * OpenTUI can still deliver a paste to it. This is a compatibility fallback,
 * not a stable public API; feature detection keeps older/newer hosts safe.
 */
function appendThroughRenderer(context: Plugin.Context, text: string): boolean {
  const renderer = context.renderer as unknown as {
    currentFocusedRenderable?: { handlePaste?: unknown } | null
    keyInput?: { processPaste?: (bytes: Uint8Array) => void }
  } | undefined
  const focused = renderer?.currentFocusedRenderable
  const keyInput = renderer?.keyInput
  if (!focused || typeof focused.handlePaste !== "function" || typeof keyInput?.processPaste !== "function") {
    return false
  }

  try {
    keyInput.processPaste(new TextEncoder().encode(text))
    return true
  } catch {
    return false
  }
}

/**
 * Inserts dictated text into the TUI prompt.
 *
 * V2 does not expose a documented prompt-append API, so it first tries the V1
 * compatible `client.tui.appendPrompt` when present, then the focused prompt's
 * OpenTUI paste handler. On Windows it falls back to the clipboard and SendKeys;
 * on Linux to xdotool/X11, wtype/Wayland, or the Windows clipboard inside WSL.
 */
export async function insertIntoPrompt(
  context: Plugin.Context,
  text: string,
  options: InsertOptions = {},
): Promise<InsertResult> {
  const mode = options.mode ?? "auto"
  const client = context.client as unknown as {
    tui?: {
      appendPrompt?: (input: { body: { text: string } }) => Promise<unknown>
    }
  }

  if ((mode === "auto" || mode === "append") && client.tui?.appendPrompt) {
    try {
      const result = await client.tui.appendPrompt({ body: { text } })
      if (result !== false) return { ok: true, method: "append", message: "" }
    } catch {
      // Fall through to the renderer and platform-specific paths.
    }
  }

  if ((mode === "auto" || mode === "append") && appendThroughRenderer(context, text)) {
    return { ok: true, method: "append", message: "" }
  }

  if (mode === "append") return none("The TUI prompt cannot accept text directly.")

  if (process.platform === "win32") {
    const ps = powershell()
    if (!ps) return none("Could not find powershell.exe to copy to the Windows clipboard.")

    if (!(await copyWsl(ps, text))) {
      return none("Could not copy the text to the Windows clipboard.")
    }

    if (mode === "clipboard") {
      return { ok: true, method: "clipboard", message: "Text copied. Paste it with Ctrl+Shift+V." }
    }

    if (await pasteWsl(ps)) {
      return {
        ok: true,
        method: "clipboard",
        message: "If it does not appear in the prompt, paste it with Ctrl+Shift+V.",
      }
    }
    return { ok: true, method: "clipboard", message: "Text copied. Paste it with Ctrl+Shift+V." }
  }

  if (process.platform !== "linux") {
    return none("Automatic insertion is only implemented on Windows, Linux, and WSL.")
  }

  if (isWsl()) {
    const ps = powershell()
    if (!ps) return none("Could not find powershell.exe to copy to the Windows clipboard.")

    if (!(await copyWsl(ps, text))) {
      return none("Could not copy the text to the Windows clipboard.")
    }

    if (mode === "clipboard") {
      return { ok: true, method: "clipboard", message: "Text copied. Paste it with Ctrl+Shift+V." }
    }

    if (await pasteWsl(ps)) {
      return {
        ok: true,
        method: "clipboard",
        message: "If it does not appear in the prompt, paste it with Ctrl+Shift+V.",
      }
    }
    return { ok: true, method: "clipboard", message: "Text copied. Paste it with Ctrl+Shift+V." }
  }

  if (isWayland()) {
    if (mode === "type") {
      if (await typeWayland(text)) return { ok: true, method: "type", message: "" }
      return none("Install wtype to insert text in Wayland.")
    }

    if (await copyWayland(text)) {
      if (mode !== "clipboard" && (await pasteWayland())) {
        return { ok: true, method: "clipboard", message: "" }
      }
      return { ok: true, method: "clipboard", message: "Text copied. Paste it with Ctrl+Shift+V." }
    }

    if (mode === "auto" && (await typeWayland(text))) return { ok: true, method: "type", message: "" }
    return none("Install wl-clipboard or wtype to insert text in Wayland.")
  }

  if (isX11()) {
    if (mode === "type") {
      if (await typeX11(text)) return { ok: true, method: "type", message: "" }
      return none("Install xdotool to insert text automatically in X11.")
    }

    const hasClipboard = commandExists("xclip") || commandExists("xsel")
    const hasXdotool = commandExists("xdotool")

    if (hasClipboard && (await copyX11(text))) {
      if (mode !== "clipboard" && hasXdotool && (await pasteX11())) {
        return { ok: true, method: "clipboard", message: "" }
      }
      return { ok: true, method: "clipboard", message: "Text copied. Paste it with Ctrl+Shift+V." }
    }

    if (mode === "auto" && hasXdotool && (await typeX11(text))) {
      return { ok: true, method: "type", message: "" }
    }

    return none("Install xdotool, xclip, or xsel to insert text in X11.")
  }

  return none("No graphical environment (DISPLAY/WAYLAND_DISPLAY) is available to insert text.")
}
