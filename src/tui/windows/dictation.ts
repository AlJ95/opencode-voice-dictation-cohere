import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** A live Windows microphone recording. */
export interface WindowsRecording {
  stop(): Promise<{ audio: string; mime: string }>
  cancel(): void
}

const MIN_BYTES = 1024

function workDir(): string {
  const dir = join(tmpdir(), "opencode-voice-dictation")
  mkdirSync(dir, { recursive: true })
  return dir
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clampSeconds(value: number): number {
  if (!Number.isFinite(value)) return 600
  return Math.max(5, Math.min(600, Math.round(value)))
}

interface CaptureResult {
  code: number | null
  stdout: string
  stderr: string
}

function capture(command: string, args: string[], timeout = 8000): Promise<CaptureResult> {
  return new Promise((resolve) => {
    let child: ChildProcess

    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    } catch (cause) {
      resolve({ code: null, stdout: "", stderr: cause instanceof Error ? cause.message : String(cause) })
      return
    }

    let stdout = ""
    let stderr = ""
    let settled = false

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout: stdout.slice(-8000), stderr: stderr.slice(-8000) })
    }

    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, timeout)

    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-8000)
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8000)
    })
    child.once("error", (cause) => {
      stderr = (stderr + (cause instanceof Error ? cause.message : String(cause))).slice(-8000)
      finish(null)
    })
    child.once("close", (code) => finish(code))
  })
}

/** Lists DirectShow audio input devices reported by ffmpeg. */
export async function listWindowsMicrophones(ffmpeg = "ffmpeg"): Promise<string[]> {
  const result = await capture(ffmpeg, ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"])
  const output = `${result.stderr}\n${result.stdout}`
  const devices: string[] = []

  for (const line of output.split(/\r?\n/)) {
    if (/Alternative name/i.test(line)) continue
    const match = line.match(/\[dshow[^\]]*\]\s+"([^"]+)"\s+\(audio\)/i)
    if (match?.[1] && !devices.includes(match[1])) devices.push(match[1])
  }

  return devices
}

function createRecording(child: ChildProcess, file: string): WindowsRecording {
  let closed = child.exitCode !== null
  let resolveClose: () => void = () => {}
  const closePromise = new Promise<void>((resolve) => {
    resolveClose = resolve
  })

  child.once("close", () => {
    closed = true
    resolveClose()
  })

  if (closed) resolveClose()

  const quit = () => {
    try {
      child.stdin?.write("q")
      child.stdin?.end()
    } catch {
      child.kill()
    }
  }

  return {
    async stop() {
      if (!closed) quit()
      await Promise.race([closePromise, delay(5000)])

      if (!closed) {
        child.kill()
        await Promise.race([closePromise, delay(1000)])
      }

      if (!existsSync(file) || statSync(file).size < MIN_BYTES) {
        rmSync(file, { force: true })
        throw new Error("No se grabó audio. Revisa el micrófono y el dispositivo de entrada.")
      }

      const audio = readFileSync(file).toString("base64")
      rmSync(file, { force: true })
      return { audio, mime: "audio/wav" }
    },

    cancel() {
      if (!closed) quit()
      setTimeout(() => {
        if (!closed) child.kill()
      }, 500)
      rmSync(file, { force: true })
    },
  }
}

/**
 * Records 16 kHz mono WAV on Windows through ffmpeg and DirectShow.
 *
 * The device name comes from `listWindowsMicrophones()`. ffmpeg reads "q" from
 * stdin to finish the WAV cleanly; the process is killed if it does not stop.
 */
export async function startWindowsRecording(
  options: { maxSeconds?: number; device?: string; ffmpeg?: string } = {},
): Promise<WindowsRecording> {
  const maxSeconds = clampSeconds(options.maxSeconds ?? 600)
  const ffmpeg = options.ffmpeg || "ffmpeg"
  let device = options.device?.trim() ?? ""

  if (!device) {
    const devices = await listWindowsMicrophones(ffmpeg)
    device = devices[0] ?? ""
  }

  if (!device) {
    throw new Error(
      "No se encontró un micrófono. Instala ffmpeg y revisa Configuración › Privacidad › Micrófono.",
    )
  }

  const file = join(workDir(), `tui-${randomUUID()}.wav`)
  const child = spawn(
    ffmpeg,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "dshow",
      "-i",
      `audio=${device}`,
      "-t",
      String(maxSeconds),
      "-ar",
      "16000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      file,
    ],
    { stdio: ["pipe", "ignore", "pipe"], windowsHide: true },
  )

  let stderr = ""
  let settled = false

  const opened = await new Promise<{ ok: boolean; error: string }>((resolve) => {
    const finish = (ok: boolean, error: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok, error })
    }

    const timer = setTimeout(() => finish(true, ""), 900)

    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2000)
    })
    child.once("error", (cause) => finish(false, cause.message))
    child.once("close", (code) => {
      finish(false, stderr.trim() || `ffmpeg exited with code ${code ?? "unknown"}`)
    })
  })

  if (!opened.ok) {
    rmSync(file, { force: true })
    throw new Error(`No se pudo abrir el micrófono: ${opened.error}`)
  }

  return createRecording(child, file)
}
