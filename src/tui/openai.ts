import type { Plugin } from "@opencode/plugin/tui"

export interface OpenAiServerSettings {
  url: string
  model: string
}

export interface OpenAiServerStatus {
  configured: boolean
  url: string
  model: string
  apiKeyConfigured: boolean
}

export interface OpenAiServerTranscription {
  text: string
  language: string
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function endpoint(value: string): string {
  const base = nonEmpty(value)
  if (!base) throw new Error("Configure the OpenAI-compatible server URL in Voice settings.")

  let parsed: URL
  try {
    parsed = new URL(base)
  } catch {
    throw new Error("The OpenAI-compatible server URL is invalid.")
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("The server URL must use HTTP or HTTPS.")
  }
  if (parsed.username || parsed.password) {
    throw new Error("Do not include credentials in the server URL; use VOICE_SERVER_API_KEY.")
  }
  if (parsed.search || parsed.hash) {
    throw new Error("The server URL must not contain a query or fragment.")
  }

  const path = parsed.pathname.replace(/\/+$/, "")
  if (path.endsWith("/v1/audio/transcriptions")) return parsed.toString()
  if (path.endsWith("/v1")) return `${parsed.toString().replace(/\/+$/, "")}/audio/transcriptions`
  return `${parsed.toString().replace(/\/+$/, "")}/v1/audio/transcriptions`
}

function audioFormat(mime: string): string {
  if (mime.includes("webm")) return "webm"
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3"
  if (mime.includes("flac")) return "flac"
  if (mime.includes("ogg")) return "ogg"
  if (mime.includes("mp4") || mime.includes("m4a")) return "m4a"
  if (mime.includes("aac")) return "aac"
  return "wav"
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function openAiServerStatus(settings: OpenAiServerSettings): OpenAiServerStatus {
  let valid = false
  try {
    endpoint(settings.url)
    valid = true
  } catch {}

  return {
    configured: valid && Boolean(nonEmpty(settings.model)),
    url: settings.url,
    model: settings.model,
    apiKeyConfigured: Boolean(nonEmpty(process.env.VOICE_SERVER_API_KEY)),
  }
}

/** Transcribes audio through an explicitly configured OpenAI-compatible server. */
export async function transcribeOpenAiServer(
  _context: Plugin.Context,
  settings: OpenAiServerSettings,
  input: { audio: string; mime: string; language: string },
): Promise<OpenAiServerTranscription> {
  const url = endpoint(settings.url)
  const model = nonEmpty(settings.model)
  if (!model) throw new Error("Configure the model for the OpenAI-compatible server.")

  const form = new FormData()
  const bytes = Buffer.from(input.audio, "base64")
  form.append("file", new Blob([new Uint8Array(bytes)], { type: input.mime }), `audio.${audioFormat(input.mime)}`)
  form.append("model", model)
  form.append("response_format", "json")
  const language = nonEmpty(input.language)
  if (language && language !== "auto") form.append("language", language)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 180000)
  const headers: Record<string, string> = {}
  const apiKey = nonEmpty(process.env.VOICE_SERVER_API_KEY)
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: form,
      signal: controller.signal,
      redirect: "error",
    })
    const raw = await response.text()
    if (!response.ok) throw new Error(`OpenAI-compatible server returned HTTP ${response.status}.`)

    let parsed: { text?: unknown; language?: unknown }
    try {
      parsed = JSON.parse(raw) as { text?: unknown; language?: unknown }
    } catch {
      throw new Error("OpenAI-compatible server returned an invalid JSON response.")
    }

    return {
      text: typeof parsed.text === "string" ? parsed.text.trim() : "",
      language: typeof parsed.language === "string" ? parsed.language : language || "",
    }
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") {
      throw new Error("OpenAI-compatible server transcription timed out.")
    }
    if (cause instanceof Error && cause.message.startsWith("OpenAI-compatible server")) throw cause
    throw new Error(`OpenAI-compatible server transcription failed: ${errorText(cause)}`)
  } finally {
    clearTimeout(timeout)
  }
}
