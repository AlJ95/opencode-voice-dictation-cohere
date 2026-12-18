import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export const COHERE_MODEL = "CohereLabs/cohere-transcribe-2.0-nano"

export interface CohereResult {
  text: string
  language: string
}

export interface CohereStatus {
  ready: boolean
  model: string
  device: string
  dtype: string
  error: string
  python: string
}

interface Waiter {
  resolve(result: CohereResult): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

function workerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "worker.py")
}

function defaultPython(): string {
  if (process.env.COHERE_PYTHON) return process.env.COHERE_PYTHON
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
    return join(local, "opencode-voice-dictation", "cohere-venv", "Scripts", "python.exe")
  }
  return join(homedir(), ".local", "share", "opencode-voice-dictation", "cohere-venv", "bin", "python")
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Runs the original Cohere checkpoint through a persistent Python worker. */
export class CohereEngine {
  private child: ChildProcess | undefined
  private readyPromise: Promise<void> | undefined
  private readyResolve: (() => void) | undefined
  private readyReject: ((error: Error) => void) | undefined
  private readyTimer: NodeJS.Timeout | undefined
  private buffer = ""
  private stderr = ""
  private waiters = new Map<string, Waiter>()
  private python = ""
  private status: CohereStatus = {
    ready: false,
    model: COHERE_MODEL,
    device: "",
    dtype: "",
    error: "",
    python: "",
  }

  private failWaiters(error: Error): void {
    for (const waiter of this.waiters.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this.waiters.clear()
  }

  private fail(cause: unknown): void {
    const error = cause instanceof Error ? cause : new Error(errorText(cause))
    this.status = { ...this.status, ready: false, error: error.message }
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.readyTimer = undefined
    this.readyReject?.(error)
    this.readyResolve = undefined
    this.readyReject = undefined
    this.failWaiters(error)
  }

  private onStdout(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8")
    let index = this.buffer.indexOf("\n")
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line) {
        try {
          const event = JSON.parse(line) as {
            type?: string
            id?: string
            text?: string
            language?: string
            model?: string
            device?: string
            dtype?: string
            detail?: string
          }
          if (event.type === "ready") {
            if (this.readyTimer) clearTimeout(this.readyTimer)
            this.readyTimer = undefined
            this.status = {
              ready: true,
              model: event.model || COHERE_MODEL,
              device: event.device || "",
              dtype: event.dtype || "",
              error: "",
              python: this.python,
            }
            this.readyResolve?.()
            this.readyResolve = undefined
            this.readyReject = undefined
          } else if (event.type === "result" && event.id) {
            const waiter = this.waiters.get(event.id)
            if (waiter) {
              clearTimeout(waiter.timer)
              this.waiters.delete(event.id)
              waiter.resolve({ text: event.text || "", language: event.language || "" })
            }
          } else if (event.type === "error") {
            const error = new Error(event.detail || "Cohere worker failed")
            if (event.id) {
              const waiter = this.waiters.get(event.id)
              if (waiter) {
                clearTimeout(waiter.timer)
                this.waiters.delete(event.id)
                waiter.reject(error)
              }
            } else {
              this.fail(error)
            }
          }
        } catch {
          // Ignore non-JSON output from Python libraries.
        }
      }
      index = this.buffer.indexOf("\n")
    }
  }

  private start(python: string): Promise<void> {
    const executable = python || defaultPython()
    if (this.child && this.readyPromise && this.python === executable) return this.readyPromise
    this.stop()

    this.python = executable
    this.status = {
      ready: false,
      model: COHERE_MODEL,
      device: "",
      dtype: "",
      error: "",
      python: executable,
    }
    this.stderr = ""

    const child = spawn(executable, [workerPath()], {
      env: {
        ...process.env,
        COHERE_MODEL,
        COHERE_DEVICE: process.env.COHERE_DEVICE || "cuda",
        COHERE_DTYPE: process.env.COHERE_DTYPE || "bfloat16",
        PYTHONUNBUFFERED: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    this.child = child

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    // A failed worker can reject before the caller awaits the promise.
    this.readyPromise.catch(() => {})

    this.readyTimer = setTimeout(() => {
      this.fail(new Error("Cohere model took too long to load"))
      child.kill()
    }, 600000)

    child.stdout?.on("data", (chunk: Buffer) => this.onStdout(chunk))
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000)
    })
    child.once("error", (cause) => this.fail(cause))
    child.once("close", (code) => {
      if (this.child !== child) return
      this.child = undefined
      this.readyPromise = undefined
      if (this.readyTimer) clearTimeout(this.readyTimer)
      this.readyTimer = undefined
      const detail = this.stderr.trim() || `Cohere worker exited with code ${code ?? "unknown"}`
      this.fail(new Error(detail))
    })

    return this.readyPromise
  }

  async warm(python?: string): Promise<CohereStatus> {
    const executable = python || this.python || defaultPython()
    if (!this.child || !this.readyPromise || this.python !== executable || !this.status.ready) {
      await this.start(executable)
    } else {
      await this.readyPromise
    }
    return this.statusOf()
  }

  async transcribe(input: {
    audio: string
    mime: string
    language: string
    python?: string
    transcriptMode?: string
  }): Promise<CohereResult> {
    const executable = input.python || this.python || defaultPython()
    if (!this.child || !this.readyPromise || this.python !== executable || !this.status.ready) {
      await this.start(executable)
    } else {
      await this.readyPromise
    }

    const dir = join(tmpdir(), "opencode-voice-dictation")
    mkdirSync(dir, { recursive: true })
    const extension = input.mime.includes("webm") ? "webm" : "wav"
    const source = join(dir, `cohere-${randomUUID()}.${extension}`)
    writeFileSync(source, Buffer.from(input.audio, "base64"))
    const id = randomUUID()

    try {
      return await new Promise<CohereResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiters.delete(id)
          reject(new Error("Cohere transcription timed out"))
        }, 600000)
        this.waiters.set(id, { resolve, reject, timer })
        this.child?.stdin?.write(
          `${JSON.stringify({
            id,
            path: source,
            language: input.language || "auto",
            transcriptMode: input.transcriptMode || "clean",
          })}\n`,
        )
      })
    } finally {
      rmSync(source, { force: true })
    }
  }

  statusOf(): CohereStatus {
    return { ...this.status }
  }

  stop(): void {
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.readyTimer = undefined
    this.failWaiters(new Error("Cohere worker stopped"))
    this.readyReject?.(new Error("Cohere worker stopped"))
    this.readyResolve = undefined
    this.readyReject = undefined
    this.readyPromise = undefined
    if (this.child) {
      this.child.kill()
      this.child = undefined
    }
    this.status = { ...this.status, ready: false }
  }

  dispose(): void {
    this.stop()
  }
}
