import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { Session, Stream, TranscribeModel } from "transcribe-cpp"
import { baseLanguage, NEMOTRON_LOCALES, preferredLocale } from "../languages.js"
import { detectFfmpeg } from "../whispercpp/server.js"

const MODEL_BASE = "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/main"

const MODELS = {
  q8_0: { file: "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf", size: 751 * 1024 * 1024 },
  q5_k_m: { file: "nemotron-3.5-asr-streaming-0.6b-Q5_K_M.gguf", size: 560 * 1024 * 1024 },
  q4_k_m: { file: "nemotron-3.5-asr-streaming-0.6b-Q4_K_M.gguf", size: 496 * 1024 * 1024 },
} as const

type ModelKey = keyof typeof MODELS

export interface NemotronStatus {
  installed: boolean
  model: string
  size: number
  runtime: boolean
  backend: string
  error: string
}

export interface NemotronResult {
  text: string
  language: string
}

export interface NemotronStreamUpdate {
  committed: string
  tentative: string
  isFinal: boolean
}

interface ActiveStream {
  id: string
  session: Session
  stream: Stream
}

function dataRoot(): string {
  if (process.platform === "win32") {
    return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
  }

  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support")
  }

  return join(homedir(), ".local", "share")
}

function rootDir(): string {
  return join(dataRoot(), "opencode-voice-dictation", "nemotron")
}

function modelKey(model: string | undefined): ModelKey {
  return model && model in MODELS ? (model as ModelKey) : "q5_k_m"
}

function modelPath(model: string | undefined): string {
  return join(rootDir(), MODELS[modelKey(model)].file)
}

export interface NemotronModelInfo {
  model: string
  file: string
  installed: boolean
  size: number
}

export function listNemotronModels(): NemotronModelInfo[] {
  return (Object.keys(MODELS) as ModelKey[]).map((key) => {
    const file = modelPath(key)
    const installed = existsSync(file)
    let size = 0
    if (installed) {
      try {
        size = statSync(file).size
      } catch {
        size = 0
      }
    }
    return { model: key, file: MODELS[key].file, installed, size }
  })
}

/**
 * Nemotron takes a locale (`ru-RU`) instead of a base code (`ru`). The exact
 * list comes from the loaded model, so a language the model does not ship is
 * reported instead of being silently transcribed with the wrong language.
 *
 * `auto` omits the hint: the runtime rejects the literal string "auto".
 */
export function resolveNemotronLanguage(
  value: string | undefined,
  supported: readonly string[] = NEMOTRON_LOCALES,
): string | undefined {
  if (!value || value === "auto") return undefined

  const pool = supported.length > 0 ? supported : NEMOTRON_LOCALES
  const exact = pool.find((code) => code.toLowerCase() === value.toLowerCase())
  if (exact) return exact

  const base = baseLanguage(value)
  const preferred = preferredLocale(base)
  if (preferred) {
    const match = pool.find((code) => code.toLowerCase() === preferred.toLowerCase())
    if (match) return match
  }

  const match = pool.find((code) => baseLanguage(code) === base)
  if (match) return match

  throw new Error(`Nemotron does not support the language "${value}".`)
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function runtimeHint(cause: unknown): string {
  const detail = errorText(cause)
  if (detail.includes("Cannot find package 'transcribe-cpp'") || detail.includes("ERR_MODULE_NOT_FOUND")) {
    return `The local Nemotron runtime is not installed. Run "npm install" in the plugin folder and reload OpenCode. (${detail})`
  }
  return detail
}

export interface NemotronDownloadProgress {
  active: boolean
  received: number
  total: number
  file: string
  error: string
}

let progress: NemotronDownloadProgress = {
  active: false,
  received: 0,
  total: 0,
  file: "",
  error: "",
}
let controller: AbortController | undefined

export function nemotronInstallProgress(): NemotronDownloadProgress {
  return { ...progress }
}

export function cancelNemotronInstall(): { ok: boolean } {
  controller?.abort()
  return { ok: true }
}

async function download(url: string, destination: string, signal: AbortSignal, file: string): Promise<{ sha256: string }> {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${response.status}): ${url}`)
  }

  const expected = (response.headers.get("x-linked-etag") || "").replace(/"/g, "").toLowerCase()
  const total = Number(response.headers.get("x-linked-size") || response.headers.get("content-length") || 0)
  progress.total = Number.isFinite(total) ? total : 0
  progress.received = 0
  progress.file = file

  mkdirSync(rootDir(), { recursive: true })
  const partial = `${destination}.part`
  const hash = createHash("sha256")
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      progress.received += chunk.length
      callback(null, chunk)
    },
  })

  try {
    await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(partial))
    const sha256 = hash.digest("hex")
    if (expected.length === 64 && expected !== sha256) {
      throw new Error(`Checksum mismatch for ${file}`)
    }
    renameSync(partial, destination)
    writeFileSync(`${destination}.sha256`, `${sha256}\n`)
    return { sha256 }
  } catch (cause) {
    rmSync(partial, { force: true })
    throw cause
  }
}

function pcmFromBuffer(buffer: Buffer): Float32Array {
  const samples = new Float32Array(Math.floor(buffer.length / 4))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = buffer.readFloatLE(index * 4)
  }
  return samples
}

function pcmFromBase64(audio: string): Float32Array {
  return pcmFromBuffer(Buffer.from(audio, "base64"))
}

async function toPcm(audio: string, mime: string): Promise<Float32Array> {
  const ffmpeg = await detectFfmpeg()
  if (!ffmpeg.available) {
    const install = process.platform === "win32" ? "winget install --id Gyan.FFmpeg -e" : "sudo apt install -y ffmpeg"
    throw new Error(`FFMPEG_MISSING: ffmpeg is required to decode the audio. Install it with: ${install}`)
  }

  const dir = join(tmpdir(), "opencode-voice-dictation")
  mkdirSync(dir, { recursive: true })
  const extension = mime.includes("webm") ? "webm" : mime.includes("wav") ? "wav" : "audio"
  const source = join(dir, `nemotron-${randomUUID()}.${extension}`)
  writeFileSync(source, Buffer.from(audio, "base64"))

  try {
    return await new Promise<Float32Array>((resolve, reject) => {
      const child = spawn(
        ffmpeg.path,
        ["-y", "-loglevel", "error", "-i", source, "-ar", "16000", "-ac", "1", "-f", "f32le", "pipe:1"],
        { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
      )
      const chunks: Buffer[] = []
      let stderr = ""

      child.stdout?.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
      child.stderr?.setEncoding("utf8")
      child.stderr?.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-2000)
      })
      child.once("error", reject)
      child.once("close", (code) => {
        if (code !== 0) {
          reject(new Error(stderr.trim() || `ffmpeg exited with code ${code ?? "unknown"}`))
          return
        }
        resolve(pcmFromBuffer(Buffer.concat(chunks)))
      })
    })
  } finally {
    rmSync(source, { force: true })
  }
}

export class NemotronEngine {
  private loaded: { key: ModelKey; model: TranscribeModel } | undefined
  private active: ActiveStream | undefined
  private error = ""

  private async runtime() {
    return await import("transcribe-cpp")
  }

  private async model(model: string | undefined): Promise<TranscribeModel> {
    const key = modelKey(model)
    if (this.loaded?.key === key) return this.loaded.model

    this.loaded?.model.dispose()
    this.loaded = undefined

    const file = modelPath(key)
    if (!existsSync(file)) {
      throw new Error("Nemotron is not installed. Open Settings and download the model first.")
    }

    try {
      const { TranscribeModel } = await this.runtime()
      const loaded = await TranscribeModel.load(file, { backend: "auto" })
      this.loaded = { key, model: loaded }
      return loaded
    } catch (cause) {
      throw new Error(runtimeHint(cause))
    }
  }

  async status(model: string): Promise<NemotronStatus> {
    const key = modelKey(model)
    let runtime = false
    try {
      await this.runtime()
      runtime = true
    } catch (cause) {
      this.error = runtimeHint(cause)
    }

    return {
      installed: existsSync(modelPath(key)),
      model: MODELS[key].file,
      size: MODELS[key].size,
      runtime,
      backend: this.loaded?.model.backend ?? "",
      error: this.error,
    }
  }

  /** Locales reported by the model already loaded in this process. */
  loadedLanguages(): string[] {
    return this.loaded?.model.capabilities.languages ?? []
  }

  async install(model: string): Promise<{ ok: boolean; model: string; error: string }> {
    const key = modelKey(model)
    if (progress.active) {
      return { ok: false, model: MODELS[key].file, error: "Another download is already in progress" }
    }

    const abort = new AbortController()
    controller = abort
    progress = { active: true, received: 0, total: 0, file: MODELS[key].file, error: "" }

    try {
      if (!existsSync(modelPath(key))) {
        await download(`${MODEL_BASE}/${MODELS[key].file}`, modelPath(key), abort.signal, MODELS[key].file)
      }
      return { ok: true, model: MODELS[key].file, error: "" }
    } catch (cause) {
      const message = abort.signal.aborted ? "Download cancelled" : errorText(cause)
      progress.error = message
      return { ok: false, model: MODELS[key].file, error: message }
    } finally {
      progress.active = false
      controller = undefined
    }
  }

  async transcribe(input: {
    audio: string
    mime: string
    language: string
    model: string
  }): Promise<NemotronResult> {
    if (this.active) this.cancel(this.active.id)
    const model = await this.model(input.model)
    const pcm = await toPcm(input.audio, input.mime)
    const result = await model.transcribe(pcm, {
      language: resolveNemotronLanguage(input.language, model.capabilities.languages),
      timestamps: "none",
    })

    return { text: result.text.trim(), language: result.language || input.language }
  }

  async start(input: { language: string; model: string }): Promise<string> {
    if (this.active) this.cancel(this.active.id)
    const model = await this.model(input.model)
    const session = model.createSession()
    try {
      const stream = await session.stream({
        language: resolveNemotronLanguage(input.language, model.capabilities.languages),
        commitPolicy: "stable_prefix",
      })
      const id = randomUUID()
      this.active = { id, session, stream }
      return id
    } catch (cause) {
      session.dispose()
      throw cause
    }
  }

  async feed(id: string, pcm: string): Promise<NemotronStreamUpdate> {
    const active = this.active
    if (!active || active.id !== id) throw new Error("The Nemotron stream is no longer active.")

    const update = await active.stream.feed(pcmFromBase64(pcm))
    const text = active.stream.text
    return { committed: text.committed, tentative: text.tentative, isFinal: update.isFinal }
  }

  async stop(id: string): Promise<{ text: string }> {
    const active = this.active
    if (!active || active.id !== id) throw new Error("The Nemotron stream is no longer active.")

    try {
      await active.stream.finalize()
      return { text: active.stream.text.full.trim() }
    } finally {
      active.stream.reset()
      active.session.dispose()
      if (this.active === active) this.active = undefined
    }
  }

  cancel(id: string): void {
    const active = this.active
    if (!active || active.id !== id) return
    this.active = undefined
    active.stream.reset()
    active.session.dispose()
  }

  delete(model: string): { ok: boolean; error: string } {
    const key = modelKey(model)
    if (this.loaded?.key === key) {
      if (this.active) this.cancel(this.active.id)
      this.loaded.model.dispose()
      this.loaded = undefined
    }
    try {
      rmSync(modelPath(key), { force: true })
      return { ok: true, error: "" }
    } catch (cause) {
      return { ok: false, error: errorText(cause) }
    }
  }

  dispose(): void {
    if (this.active) this.cancel(this.active.id)
    this.loaded?.model.dispose()
    this.loaded = undefined
  }
}
