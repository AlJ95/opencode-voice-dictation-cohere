import type { Plugin } from "@opencode/plugin/tui"

export const OPENROUTER_MODEL = "cohere/transcribe-2-nano"
const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/audio/transcriptions"

export interface OpenRouterStatus {
  configured: boolean
  model: string
  source: "environment" | "opencode" | "none"
}

export interface OpenRouterTranscription {
  text: string
  language: string
  cost?: number
  seconds?: number
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

async function apiKey(context: Plugin.Context): Promise<{ key?: string; source: OpenRouterStatus["source"] }> {
  const fromEnvironment = nonEmpty(process.env.OPENROUTER_API_KEY)
  if (fromEnvironment) return { key: fromEnvironment, source: "environment" }

  try {
    const credentials = await context.client.credential.list()
    const entry = credentials.find(
      (candidate) => candidate.integrationID === "openrouter" && candidate.active === true,
    )
    const value = entry?.value as unknown
    if (value && typeof value === "object" && "type" in value && value.type === "key") {
      const key = nonEmpty((value as { key?: unknown }).key)
      if (key) return { key, source: "opencode" }
    }
    // Accept the legacy string representation as well, without persisting it.
    const legacyKey = nonEmpty(value)
    if (legacyKey) return { key: legacyKey, source: "opencode" }
  } catch {
    // The status function reports a missing credential without exposing details.
  }

  return { source: "none" }
}

export async function openRouterStatus(context: Plugin.Context): Promise<OpenRouterStatus> {
  const { source } = await apiKey(context)
  return { configured: source !== "none", model: OPENROUTER_MODEL, source }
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

export async function transcribeOpenRouter(
  context: Plugin.Context,
  input: { audio: string; mime: string; language: string },
): Promise<OpenRouterTranscription> {
  const { key, source } = await apiKey(context)
  if (!key) {
    throw new Error(
      "OpenRouter API key is not configured. Connect OpenRouter in OpenCode or set OPENROUTER_API_KEY.",
    )
  }

  const language = nonEmpty(input.language)
  const body: Record<string, unknown> = {
    model: OPENROUTER_MODEL,
    input_audio: { data: input.audio, format: audioFormat(input.mime) },
  }
  if (language && language !== "auto") body.language = language

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 180000)
  try {
    const response = await fetch(OPENROUTER_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const raw = await response.text()
    if (!response.ok) {
      const detail = raw.length > 500 ? `${raw.slice(0, 500)}…` : raw
      throw new Error(`OpenRouter returned HTTP ${response.status}: ${detail}`)
    }

    let parsed: {
      text?: unknown
      language?: unknown
      usage?: { cost?: unknown; seconds?: unknown }
    }
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error("OpenRouter returned an invalid JSON response.")
    }

    return {
      text: typeof parsed.text === "string" ? parsed.text.trim() : "",
      language: typeof parsed.language === "string" ? parsed.language : language || "",
      cost: typeof parsed.usage?.cost === "number" ? parsed.usage.cost : undefined,
      seconds: typeof parsed.usage?.seconds === "number" ? parsed.usage.seconds : undefined,
    }
  } catch (cause) {
    if (cause instanceof Error && cause.name === "AbortError") {
      throw new Error("OpenRouter transcription timed out.")
    }
    if (cause instanceof Error && cause.message.startsWith("OpenRouter returned")) throw cause
    throw new Error(`OpenRouter transcription failed: ${errorText(cause)}`)
  } finally {
    clearTimeout(timeout)
  }
}
