import { Plugin } from "@opencode/plugin/tui"
import { homedir } from "node:os"
import { join } from "node:path"
import { VoiceRpc } from "./rpc.js"
import { chunkForSpeech, cleanForSpeech } from "./speech-text.js"
import { speakSapi } from "./sapi-speech.js"
import { playMp3Base64 as playMp3Windows } from "./tui/player.js"
import { insertIntoPrompt } from "./tui/insert.js"
import { openRouterStatus, transcribeOpenRouter } from "./tui/openrouter.js"
import { openAiServerStatus, transcribeOpenAiServer } from "./tui/openai.js"
import { startLinuxRecording, type LinuxRecording } from "./tui/linux/dictation.js"
import { listWindowsMicrophones, startWindowsRecording, type WindowsRecording } from "./tui/windows/dictation.js"
import { playMp3Base64 as playMp3Linux, speakLinux } from "./tui/linux/playback.js"
import { createStatusController, type StatusController } from "./tui/status.js"
import { tuiTranslate } from "./tui/i18n.js"
import { firstVoiceForLanguage, resolveVoiceLanguage, voicesForLanguage } from "./voice-language.js"
import {
  COHERE_LANGUAGES,
  languageLabel,
  NEMOTRON_LANGUAGES,
  SPEECH_LANGUAGES,
  uiLocale,
  UI_LOCALES,
} from "./languages.js"
import { buildWhisperPrompt, mergeTerms, termCount } from "./terms.js"
import { systemLocale } from "./system-locale.js"
import { sendVoiceTypingShortcut } from "./win-h.js"

const DEFAULT_VOICE = ""
const DEFAULT_RATE = 1
const DEFAULT_MODEL = "base-q5_1"
const DEFAULT_LANGUAGE = "auto"
const DEFAULT_MAX_SECONDS = 600
const MAX_EDGE_CHUNK = 4000

type TuiVoice = { id: string; label: string; locale?: string }

const FALLBACK_VOICES: TuiVoice[] = [
  { id: "es-ES-XimenaNeural", label: "es-ES · Ximena", locale: "es-ES" },
  { id: "es-MX-DaliaNeural", label: "es-MX · Dalia", locale: "es-MX" },
  { id: "en-US-AriaNeural", label: "en-US · Aria", locale: "en-US" },
  { id: "en-US-GuyNeural", label: "en-US · Guy", locale: "en-US" },
  { id: "pt-BR-FranciscaNeural", label: "pt-BR · Francisca", locale: "pt-BR" },
  { id: "pt-BR-AntonioNeural", label: "pt-BR · Antonio", locale: "pt-BR" },
  { id: "ru-RU-DmitryNeural", label: "ru-RU · Dmitry", locale: "ru-RU" },
  { id: "ru-RU-SvetlanaNeural", label: "ru-RU · Svetlana", locale: "ru-RU" },
  { id: "zh-CN-XiaoxiaoNeural", label: "zh-CN · Xiaoxiao", locale: "zh-CN" },
  { id: "zh-CN-YunxiNeural", label: "zh-CN · Yunxi", locale: "zh-CN" },
  { id: "fr-FR-DeniseNeural", label: "fr-FR · Denise", locale: "fr-FR" },
  { id: "fr-FR-HenriNeural", label: "fr-FR · Henri", locale: "fr-FR" },
  { id: "id-ID-ArdiNeural", label: "id-ID · Ardi", locale: "id-ID" },
  { id: "id-ID-GadisNeural", label: "id-ID · Gadis", locale: "id-ID" },
]

type TuiSettings = {
  model: string
  language: string
  maxSeconds: number
  insert: string
  engine: string
  voice: string
  rate: number
  skipCode: boolean
  locale: string
  readLanguage: string
  terms: string
  projectTerms: Record<string, string>
  dictation: string
  micDevice: string
  threads: number
  nemotronModel: string
  chunkMs: number
  serverUrl: string
  serverModel: string
}

type Active = {
  stop(): void
  pause?(): void
  resume?(): void
}

type SpeechHandle = {
  stop(): void
  pause?(): void
  resume?(): void
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error

  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>

    for (const key of ["message", "error", "detail", "defect"]) {
      const found = value[key]
      if (typeof found === "string" && found) return found
    }

    const data = value.data
    if (data && typeof data === "object") {
      const message = (data as Record<string, unknown>).message
      if (typeof message === "string" && message) return message
    }
  }

  return "unknown error"
}

export default Plugin.define({
  id: "voice-dictation.tui",
  setup(context) {
    const optionString = (key: string, fallback: string) => {
      const value = context.options[key]
      return typeof value === "string" && value.length > 0 ? value : fallback
    }
    const optionNumber = (key: string, fallback: number) => {
      const value = context.options[key]
      return typeof value === "number" && Number.isFinite(value) ? value : fallback
    }
    const optionBoolean = (key: string, fallback: boolean) => {
      const value = context.options[key]
      return typeof value === "boolean" ? value : fallback
    }

    const initial: TuiSettings = {
      model: optionString("model", DEFAULT_MODEL),
      language: optionString("language", DEFAULT_LANGUAGE),
      maxSeconds: Math.max(5, Math.min(600, Math.round(optionNumber("maxSeconds", DEFAULT_MAX_SECONDS)))),
      insert: optionString("insert", "auto"),
      engine: optionString("engine", "edge"),
      voice: optionString("voice", DEFAULT_VOICE),
      rate: Math.max(0.5, Math.min(2, optionNumber("rate", DEFAULT_RATE))),
      skipCode: optionBoolean("skipCode", true),
      locale: UI_LOCALES.includes(optionString("locale", "auto") as never)
        ? optionString("locale", "auto")
        : "auto",
      readLanguage: optionString("readLanguage", "auto"),
      terms: optionString("terms", ""),
      projectTerms: {},
      dictation: ["winh", "whispercpp", "nemotron", "cohere", "openrouter", "server"].includes(
        optionString("dictation", process.platform === "win32" ? "winh" : "whispercpp"),
      )
        ? optionString("dictation", process.platform === "win32" ? "winh" : "whispercpp")
        : process.platform === "win32"
          ? "winh"
          : "whispercpp",
      micDevice: optionString("micDevice", ""),
      threads: Math.max(0, Math.min(32, Math.round(optionNumber("threads", 0)))),
      nemotronModel: ["q8_0", "q5_k_m", "q4_k_m"].includes(optionString("nemotronModel", "q5_k_m"))
        ? optionString("nemotronModel", "q5_k_m")
        : "q5_k_m",
      chunkMs: Math.max(80, Math.min(2000, Math.round(optionNumber("chunkMs", 240)))),
      serverUrl: optionString("serverUrl", process.env.VOICE_SERVER_URL || ""),
      serverModel: optionString("serverModel", process.env.VOICE_SERVER_MODEL || "cohere-transcribe-2.0-nano"),
    }

    const [settings, updateSettings] = context.storage.store<TuiSettings>("settings", { initial })

    const isWin = process.platform === "win32"
    const isLinux = process.platform === "linux"
    const rpc = context.client.rpc(VoiceRpc)
    const configRoot = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
    const cliPath = join(configRoot, "opencode", "cli.json")
    const configuredLocale = optionString("locale", "auto")
    const baseLocale = uiLocale(configuredLocale) === "auto" ? "en" : uiLocale(configuredLocale)
    const voiceLocale = () => resolveVoiceLanguage(settings.readLanguage, systemLocale() || baseLocale)
    const tr = (source: string, params?: Record<string, string | number>) =>
      tuiTranslate(settings.locale === "auto" ? baseLocale : settings.locale, source, params)

    const projectTermsKey = () => context.location?.directory ?? ""
    const projectTermsValue = () => (settings.projectTerms ?? {})[projectTermsKey()] ?? ""
    const effectiveTerms = () => mergeTerms(projectTermsValue(), settings.terms)

    const chooseVoiceForLanguage = async (language: string) => {
      let list: TuiVoice[] = []

      try {
        list = (await rpc.edgeVoices({})) as TuiVoice[]
      } catch {
        list = []
      }

      if (list.length === 0) list = FALLBACK_VOICES

      const picked = firstVoiceForLanguage(list, language)
      if (!picked || picked.id === settings.voice) return

      await updateSettings((draft) => {
        draft.voice = picked.id
      })
    }

    type DialogInput = {
      title?: string
      message?: string
      label?: { confirm?: string; cancel?: string }
      options?: readonly { title: string; value: string; description?: string; disabled?: boolean; category?: string }[]
    }

    const trDialog = (input: DialogInput): any => ({
      ...input,
      ...(input.title ? { title: tr(input.title) } : {}),
      ...(input.message ? { message: tr(input.message) } : {}),
      ...(input.label
        ? {
            label: {
              ...input.label,
              ...(input.label.confirm ? { confirm: tr(input.label.confirm) } : {}),
              ...(input.label.cancel ? { cancel: tr(input.label.cancel) } : {}),
            },
          }
        : {}),
      ...(input.options
        ? {
            options: input.options.map((option) => ({
              ...option,
              title: tr(option.title),
              ...(option.description ? { description: tr(option.description) } : {}),
            })),
          }
        : {}),
    })

    const ui = {
      ...context.ui,
      toast: {
        show: (options: { title?: string; message: string; variant?: "info" | "success" | "warning" | "error"; duration?: number }) =>
          context.ui.toast.show({
            ...options,
            ...(options.title ? { title: tr(options.title) } : {}),
            message: tr(options.message),
          }),
      },
      dialog: {
        ...context.ui.dialog,
        alert: (options: any) => context.ui.dialog.alert(trDialog(options)),
        confirm: (options: any) => context.ui.dialog.confirm(trDialog(options)),
        select: (options: any) => context.ui.dialog.select(trDialog(options)),
        prompt: (options: any) => context.ui.dialog.prompt(trDialog(options)),
      },
    } as typeof context.ui

    // The server keeps one interface language shared by Desktop and TUI.
    void rpc
      .uiSettings({})
      .then(async (value) => {
        const shared = uiLocale((value as { locale: string }).locale)
        if (shared !== settings.locale) {
          await updateSettings((draft) => {
            draft.locale = shared
          })
          status?.setLocale(shared === "auto" ? baseLocale : shared)
        }
      })
      .catch(() => {})

    let generation = 0
    let busy = false
    let paused = false
    let active: Active | undefined
    let recording: LinuxRecording | WindowsRecording | undefined
    let transcribing = false
    let prepared = false
    let preparedNemotron = false
    let preparedCohere = false
    let preparedOpenRouter = false
    let preparedServer = false
    let ffmpegCommand = "ffmpeg"
    let pasteHintShown = false
    let status: StatusController | undefined

    const toast = (message: string, variant: "info" | "success" | "warning" | "error" = "info") => {
      ui.toast.show({ title: "Voice dictation", message, variant })
    }

    const stop = () => {
      generation++
      active?.stop()
      active = undefined
      busy = false
      paused = false
      status?.setMode("idle")
    }

    const cancelRecording = () => {
      const current = recording
      recording = undefined
      current?.cancel()
      status?.setMode("idle")
    }

    const speakSystem = (text: string, current: number) => {
      return new Promise<void>((resolve) => {
        let settled = false
        let wrapper: Active | undefined

        const finish = () => {
          if (settled) return
          settled = true
          if (active === wrapper) active = undefined
          resolve()
        }

        const onDone = (ok: boolean) => {
          if (!ok && current === generation) {
            toast("The system voice could not play either.", "error")
          }
          finish()
        }

        const handle: SpeechHandle = isWin
          ? speakSapi({ text, rate: settings.rate, voice: "" }, onDone)
          : speakLinux(text, settings.rate, onDone)

        wrapper = {
          stop() {
            handle.stop()
            finish()
          },
          ...(handle.pause ? { pause: () => handle.pause!() } : {}),
          ...(handle.resume ? { resume: () => handle.resume!() } : {}),
        }

        if (!settled) active = wrapper
        if (current !== generation) {
          handle.stop()
          finish()
        }
      })
    }

    const ensureWhisperCpp = async (): Promise<boolean> => {
      if (prepared) return true
      const model = settings.model

      type Status = {
        installed: boolean
        ready: boolean
        model: string
        error: string
        ffmpeg: boolean
        ffmpegVersion: string
        ffmpegPath: string
      }

      try {
        const caps = (await rpc.capabilities({})) as { platform: string; engines: string[] }
        if (!["linux", "win32"].includes(caps.platform) || !caps.engines.includes("whispercpp")) {
          toast("The OpenCode server is not Windows/Linux; whisper.cpp is not available there.", "error")
          return false
        }

        let status = (await rpc.whisperCppStatus({ model })) as Status
        if (status.ffmpegPath) ffmpegCommand = status.ffmpegPath
        if (status.error) {
          toast(tr("whisper.cpp no está listo: {error}", { error: status.error }), "error")
          return false
        }

        if (!status.installed) {
          const accepted = await ui.dialog.confirm({
            title: "whisper.cpp",
            message: tr("Falta el motor o el modelo {model}. ¿Descargarlo ahora?", { model }),
            label: { confirm: "Download", cancel: "Cancel" },
          })

          if (!accepted) {
            toast("Dictation cancelled: whisper.cpp is missing. You can install it from Desktop Settings.", "warning")
            return false
          }

          toast("Downloading whisper.cpp…", "info")
          const install = (await rpc.whisperCppInstall({ model })) as { ok: boolean; model: string; error: string }
          if (!install.ok) {
            toast(tr("No se pudo instalar whisper.cpp: {error}", { error: install.error }), "error")
            return false
          }

          status = (await rpc.whisperCppStatus({ model })) as Status
          if (status.ffmpegPath) ffmpegCommand = status.ffmpegPath
        }

        if (!status.ffmpeg) {
          const accepted = await ui.dialog.confirm({
            title: "ffmpeg",
            message: "ffmpeg is required to convert the audio. Install it now?",
            label: { confirm: "Install", cancel: "Cancel" },
          })

          if (!accepted) {
            toast(
              tr("ffmpeg es necesario. Instálalo con: {command}", {
                command:
                  process.platform === "win32"
                    ? "winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements"
                    : "sudo apt install -y ffmpeg",
              }),
              "warning",
            )
            return false
          }

          const install = (await rpc.whisperCppInstallFfmpeg({})) as {
            ok: boolean
            error: string
            command: string
          }
          if (!install.ok) {
            const command = install.command ? ` ${install.command}` : ""
            toast(tr("No se pudo instalar ffmpeg: {error}.{command}", { error: install.error, command }), "error")
            return false
          }

          status = (await rpc.whisperCppStatus({ model })) as Status
          if (status.ffmpegPath) ffmpegCommand = status.ffmpegPath
        }

        if (!status.installed || !status.ffmpeg) {
          toast("whisper.cpp or ffmpeg are still not ready.", "error")
          return false
        }

        prepared = true
        return true
      } catch (error) {
        toast(tr("No se pudo comprobar whisper.cpp: {error}", { error: tr(errorMessage(error)) }), "error")
        return false
      }
    }

    const ensureNemotron = async (): Promise<boolean> => {
      if (preparedNemotron) return true

      try {
        const caps = (await rpc.capabilities({})) as { platform: string; engines: string[] }
        if (!["linux", "win32"].includes(caps.platform) || !caps.engines.includes("nemotron")) {
          toast("The OpenCode server does not have Nemotron available.", "error")
          return false
        }

        type Status = { installed: boolean; runtime: boolean; model: string; backend: string; error: string }
        let status = (await rpc.nemotronStatus({ model: settings.nemotronModel })) as Status

        if (!status.installed) {
          const accepted = await ui.dialog.confirm({
            title: "Nemotron",
            message: tr("Falta el modelo Nemotron {model}. ¿Descargarlo ahora?", { model: settings.nemotronModel }),
            label: { confirm: "Download", cancel: "Cancel" },
          })
          if (!accepted) {
            toast("Dictation cancelled: Nemotron is missing. You can install it from Desktop Settings.", "warning")
            return false
          }

          toast("Downloading Nemotron…", "info")
          const install = (await rpc.nemotronInstall({ model: settings.nemotronModel })) as {
            ok: boolean
            model: string
            error: string
          }
          if (!install.ok) {
            toast(tr("No se pudo instalar Nemotron: {error}", { error: install.error }), "error")
            return false
          }
          status = (await rpc.nemotronStatus({ model: settings.nemotronModel })) as Status
        }

        if (!status.runtime) {
          toast(tr("Nemotron no está listo: {error}", { error: status.error || "transcribe.cpp" }), "error")
          return false
        }

        const ffmpeg = (await rpc.whisperCppStatus({ model: settings.model })) as {
          ffmpeg: boolean
          ffmpegPath: string
        }
        if (ffmpeg.ffmpegPath) ffmpegCommand = ffmpeg.ffmpegPath

        if (!ffmpeg.ffmpeg) {
          const accepted = await ui.dialog.confirm({
            title: "ffmpeg",
            message: "ffmpeg is required to convert the audio. Install it now?",
            label: { confirm: "Install", cancel: "Cancel" },
          })
          if (!accepted) {
            toast(
              tr("ffmpeg es necesario. Instálalo con: {command}", {
                command:
                  process.platform === "win32"
                    ? "winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements"
                    : "sudo apt install -y ffmpeg",
              }),
              "warning",
            )
            return false
          }

          const install = (await rpc.whisperCppInstallFfmpeg({})) as { ok: boolean; error: string; command: string }
          if (!install.ok) {
            toast(tr("No se pudo instalar ffmpeg: {error}", { error: install.error }), "error")
            return false
          }
        }

        preparedNemotron = true
        return true
      } catch (error) {
        toast(tr("No se pudo comprobar Nemotron: {error}", { error: tr(errorMessage(error)) }), "error")
        return false
      }
    }

    const ensureCohere = async (): Promise<boolean> => {
      if (preparedCohere) return true

      try {
        const caps = (await rpc.capabilities({})) as { platform: string; engines: string[] }
        if (!["linux"].includes(caps.platform) || !caps.engines.includes("cohere")) {
          toast("Cohere BF16 is not available on this server.", "error")
          return false
        }

        toast("Loading Cohere BF16 …", "info")
        const python = optionString("coherePython", "")
        const status = (await rpc.cohereStatus(python ? { python } : {})) as {
          ready: boolean
          device: string
          dtype: string
          error: string
        }
        if (!status.ready || status.error) {
          toast(
            tr("Cohere BF16 is not ready: {error}", {
              error: status.error || "Python environment or model unavailable",
            }),
            "error",
          )
          return false
        }

        const ffmpeg = (await rpc.whisperCppStatus({ model: settings.model })) as {
          ffmpeg: boolean
          ffmpegPath: string
        }
        if (ffmpeg.ffmpegPath) ffmpegCommand = ffmpeg.ffmpegPath
        if (!ffmpeg.ffmpeg) {
          const accepted = await ui.dialog.confirm({
            title: "ffmpeg",
            message: "ffmpeg is required for audio conversion. Install it now?",
            label: { confirm: "Install", cancel: "Cancel" },
          })
          if (!accepted) return false
          const install = (await rpc.whisperCppInstallFfmpeg({})) as {
            ok: boolean
            error: string
            command: string
          }
          if (!install.ok) {
            toast(tr("Could not install ffmpeg: {error}", { error: install.error }), "error")
            return false
          }
        }

        preparedCohere = true
        return true
      } catch (error) {
        toast(tr("Could not check Cohere BF16: {error}", { error: tr(errorMessage(error)) }), "error")
        return false
      }
    }

    const ensureOpenRouter = async (): Promise<boolean> => {
      if (preparedOpenRouter) return true

      try {
        const status = await openRouterStatus(context)
        if (!status.configured) {
          toast(
            "OpenRouter API key is not configured. Connect OpenRouter in OpenCode or set OPENROUTER_API_KEY.",
            "error",
          )
          return false
        }

        if (isWin) {
          const ffmpeg = (await rpc.whisperCppStatus({ model: settings.model })) as {
            ffmpeg: boolean
            ffmpegPath: string
          }
          if (ffmpeg.ffmpegPath) ffmpegCommand = ffmpeg.ffmpegPath
          if (!ffmpeg.ffmpeg) {
            toast("ffmpeg is required for Windows dictation. Install it and try again.", "error")
            return false
          }
        }

        preparedOpenRouter = true
        return true
      } catch (error) {
        toast(tr("Could not check OpenRouter: {error}", { error: tr(errorMessage(error)) }), "error")
        return false
      }
    }

    const ensureServer = async (): Promise<boolean> => {
      if (preparedServer) return true

      const status = openAiServerStatus({ url: settings.serverUrl, model: settings.serverModel })
      if (!status.configured) {
        toast("Configure the OpenAI-compatible server URL and model in Voice settings.", "error")
        return false
      }

      if (isWin) {
        const ffmpeg = (await rpc.whisperCppStatus({ model: settings.model })) as {
          ffmpeg: boolean
          ffmpegPath: string
        }
        if (ffmpeg.ffmpegPath) ffmpegCommand = ffmpeg.ffmpegPath
        if (!ffmpeg.ffmpeg) {
          toast("ffmpeg is required for Windows dictation. Install it and try again.", "error")
          return false
        }
      }

      preparedServer = true
      return true
    }

    const stopLocal = async () => {
      const current = recording
      recording = undefined
      if (!current) return

      transcribing = true
      status?.setMode("transcribing")
      toast("Transcribing…", "info")

      try {
        const captured = await current.stop()
        const result = (settings.dictation === "openrouter"
          ? await transcribeOpenRouter(context, {
              audio: captured.audio,
              mime: captured.mime,
              language: settings.language,
            })
          : settings.dictation === "server"
            ? await transcribeOpenAiServer(
                context,
                { url: settings.serverUrl, model: settings.serverModel },
                { audio: captured.audio, mime: captured.mime, language: settings.language },
              )
            : settings.dictation === "cohere"
            ? await rpc.cohereTranscribe({
                audio: captured.audio,
                mime: captured.mime,
                language: settings.language,
                transcriptMode: "clean",
              })
            : settings.dictation === "nemotron"
            ? await rpc.nemotronTranscribe({
                audio: captured.audio,
                mime: captured.mime,
                language: settings.language,
                model: settings.nemotronModel,
              })
            : await rpc.whisperCppTranscribe({
                audio: captured.audio,
                mime: captured.mime,
                language: settings.language,
                model: settings.model,
                threads: settings.threads,
                prompt: buildWhisperPrompt(effectiveTerms()),
              })) as { text: string; language: string }

        const text = result.text.trim()
        if (!text) {
          toast("No speech was recognized.", "info")
          return
        }

        const inserted = await insertIntoPrompt(context, text, { mode: settings.insert })
        if (!inserted.ok) {
          toast(inserted.message, "error")
          return
        }

        const multiline = text.includes("\n")
        const hint = multiline && !pasteHintShown
        if (hint) pasteHintShown = true
        const extra = hint
          ? ` ${tr("Si la TUI muestra «pegó N líneas», pon \"prompt.paste\": \"full\" en {path} para ver el texto completo.", { path: cliPath })}`
          : ""

        if (inserted.message) toast(inserted.message + extra, "info")
        else if (extra) toast(`${tr("Dictado insertado.")}${extra}`, "info")
        else toast("Dictation inserted.", "success")
      } catch (error) {
        toast(tr("No se pudo transcribir: {error}", { error: tr(errorMessage(error)) }), "error")
      } finally {
        transcribing = false
        status?.setMode("idle")
      }
    }

    const dictateLocal = async () => {
      if (recording) {
        await stopLocal()
        return
      }

      if (transcribing) {
        toast("Wait for the transcription to finish.", "info")
        return
      }

      if (active) stop()

      const route = ui.router.current()
      if (route.type !== "home" && route.type !== "session") {
        toast("Open a session or the home prompt to dictate.", "warning")
        return
      }

      if (settings.dictation === "openrouter") {
        if (!(await ensureOpenRouter())) return
      } else if (settings.dictation === "server") {
        if (!(await ensureServer())) return
      } else if (settings.dictation === "cohere") {
        if (!(await ensureCohere())) return
      } else if (settings.dictation === "nemotron") {
        if (!(await ensureNemotron())) return
      } else if (!(await ensureWhisperCpp())) {
        return
      }
      const maxSeconds = Math.max(5, Math.min(600, Math.round(settings.maxSeconds)))

      try {
        recording = isWin
          ? await startWindowsRecording({ maxSeconds, device: settings.micDevice, ffmpeg: ffmpegCommand })
          : await startLinuxRecording({ maxSeconds })
        status?.setMode("recording")
        toast(tr("Grabando… Pulsa /dictado otra vez para parar (máx. {seconds}s).", { seconds: maxSeconds }), "info")
      } catch (error) {
        status?.setMode("idle")
        toast(tr("No se pudo grabar: {error}", { error: tr(errorMessage(error)) }), "error")
      }
    }

    const dictateWindows = async () => {
      if (active) stop()

      try {
        await sendVoiceTypingShortcut()
        toast("Windows dictation opened. Speak and the text will appear in the prompt.", "info")
      } catch (error) {
        toast(tr("No se pudo abrir el dictado: {error}", { error: tr(errorMessage(error)) }), "error")
      }
    }

    const dictate = async () => {
      if (isWin && settings.dictation === "winh") return dictateWindows()
      if (isWin || isLinux) return dictateLocal()
      toast("TUI dictation is only available on Windows and Linux.", "warning")
    }

    const read = async () => {
      if (busy || active) {
        stop()
        toast("Reading stopped.", "info")
        return
      }

      if (recording) {
        cancelRecording()
        toast("Dictation cancelled so it does not capture the reading.", "warning")
      }

      if (transcribing) {
        toast("Wait for the transcription to finish.", "info")
        return
      }

      const route = ui.router.current()
      if (route.type !== "session") {
        toast("Open a session to read its last response.", "warning")
        return
      }

      const current = ++generation
      busy = true
      paused = false

      try {
        const response = await context.client.message.list({
          sessionID: route.sessionID,
          type: "assistant",
          order: "desc",
          limit: 10,
        })
        if (current !== generation) return

        const message = response.data.find(
          (entry) =>
            entry.type === "assistant" &&
            entry.content.some((part) => part.type === "text" && part.text.trim().length > 0),
        )
        if (!message || message.type !== "assistant") {
          toast("There is no response to read.", "info")
          return
        }

        const text = message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
        const cleaned = cleanForSpeech(text, settings.skipCode)
        if (!cleaned) {
          toast("The last response has no text to read.", "info")
          return
        }

        status?.setMode("reading")

        if (settings.engine === "system") {
          await speakSystem(cleaned, current)
          return
        }

        let edgeFailed = false
        const readVoice =
          settings.voice ||
          firstVoiceForLanguage(FALLBACK_VOICES, voiceLocale())?.id ||
          "en-US-AriaNeural"
        for (const chunk of chunkForSpeech(cleaned, MAX_EDGE_CHUNK)) {
          if (current !== generation) return

          let audio: string
          try {
            const result = (await rpc.edgeSpeak({
              text: chunk,
              voice: readVoice,
              rate: settings.rate,
            })) as string
            if (typeof result !== "string" || result.length === 0) {
              edgeFailed = true
              break
            }
            audio = result
          } catch {
            edgeFailed = true
            break
          }
          if (current !== generation) return

          const playback = await (isWin ? playMp3Windows(audio) : playMp3Linux(audio))
          active = playback
          const ok = await playback.done
          if (active === playback) active = undefined
          if (current !== generation) return

          if (!ok) {
            edgeFailed = true
            break
          }
        }

        if (!edgeFailed || current !== generation) return

        toast("Could not use Edge. Using the system voice.", "warning")
        await speakSystem(cleaned, current)
      } catch (error) {
        if (current === generation) {
          toast(tr("No se pudo leer la respuesta: {error}", { error: tr(errorMessage(error)) }), "error")
        }
      } finally {
        if (current === generation) {
          busy = false
          status?.setMode("idle")
        }
      }
    }

    const togglePause = () => {
      if (!active) {
        toast("There is no active reading.", "info")
        return
      }

      if (!active.pause || !active.resume) {
        toast("This player cannot pause; you can stop with /leer.", "warning")
        return
      }

      if (paused) {
        active.resume()
        paused = false
        status?.setMode("reading")
        toast("Reading resumed.", "info")
      } else {
        active.pause()
        paused = true
        status?.setMode("paused")
        toast("Reading paused.", "info")
      }
    }

    const settingsMenu = async () => {
      // Pick up a language changed from Desktop before showing the menu.
      try {
        const value = await rpc.uiSettings({})
        const shared = uiLocale((value as { locale: string }).locale)
        if (shared !== settings.locale) {
          await updateSettings((draft) => {
            draft.locale = shared
          })
          status?.setLocale(shared === "auto" ? baseLocale : shared)
        }
      } catch {}

      while (true) {
        const options: Array<{ title: string; value: string; description?: string }> = []

        options.push({
          title: "Dictation engine",
          value: "dictation",
          description:
            settings.dictation === "openrouter"
              ? "OpenRouter · cohere/transcribe-2-nano (cloud, private only)"
              : settings.dictation === "server"
                ? "OpenAI-compatible server (internal)"
                : settings.dictation === "cohere"
                ? "Cohere Transcribe 2 Nano (BF16, local)"
                : settings.dictation === "nemotron"
                ? "Nemotron Streaming (local)"
                : settings.dictation === "whispercpp"
                  ? "whisper.cpp (local)"
                  : "Windows Voice Typing (Win+H)",
        })

        const localDictation = isWin ? settings.dictation !== "winh" : true
        const nemotronDictation = isWin || isLinux ? settings.dictation === "nemotron" : false
        const cohereDictation = isLinux && settings.dictation === "cohere"
        const openRouterDictation = (isWin || isLinux) && settings.dictation === "openrouter"
        const serverDictation = (isWin || isLinux) && settings.dictation === "server"

        if (localDictation) {
          if (serverDictation) {
            options.push(
              { title: "Server URL", value: "serverUrl", description: settings.serverUrl || "Not configured" },
              { title: "Server model", value: "serverModel", description: settings.serverModel },
              { title: "Check server configuration", value: "serverStatus", description: "Validate URL and credentials" },
            )
          }
          if (openRouterDictation) {
            options.push({
              title: "Check OpenRouter",
              value: "openRouterStatus",
              description: "cohere/transcribe-2-nano · cloud",
            })
          }
          if (cohereDictation) {
            options.push({
              title: "Check Cohere BF16",
              value: "cohereStatus",
              description: "Original Safetensors · GPU/CPU",
            })
          }
          if (nemotronDictation) {
            options.push(
              { title: "Nemotron model", value: "nemotronModel", description: settings.nemotronModel },
              { title: "Streaming chunk", value: "chunk", description: `${settings.chunkMs} ms` },
              {
                title: "Nemotron languages",
                value: "nemotronLanguages",
                description: tr("32 locales · sin indonesio"),
              },
            )
          } else if (!cohereDictation && !openRouterDictation && !serverDictation) {
            options.push(
              { title: "Model", value: "model", description: settings.model },
              {
                title: "Threads",
                value: "threads",
                description: settings.threads && settings.threads > 0 ? String(settings.threads) : "Automatic",
              },
            )
          }
          options.push(
            { title: "Language", value: "language", description: settings.language === "auto" ? "Automatic" : languageLabel(settings.language) },
            { title: "Maximum duration", value: "maxSeconds", description: `${settings.maxSeconds} s` },
            { title: "Insertion", value: "insert", description: settings.insert },
          )
          if (!nemotronDictation && !cohereDictation && !openRouterDictation && !serverDictation) {
            options.push(
              {
                title: "Global terms",
                value: "termsGlobal",
                description: tr("{count} términos", { count: termCount(settings.terms) }),
              },
              {
                title: "Project terms",
                value: "termsProject",
                description: tr("{count} términos", { count: termCount(projectTermsValue()) }),
              },
            )
          }
          if (isWin) {
            options.push({
              title: "Microphone",
              value: "mic",
              description: settings.micDevice || "Automatic",
            })
          }
        }

        options.push(
          {
            title: "Interface language",
            value: "locale",
            description: settings.locale === "auto" ? "Automatic" : settings.locale,
          },
          { title: "Reading engine", value: "engine", description: settings.engine },
          { title: "Reading language", value: "readLanguage", description: settings.readLanguage === "auto" ? "Automatic" : languageLabel(settings.readLanguage) },
          { title: "Voice", value: "voice", description: settings.voice },
          { title: "Speed", value: "rate", description: `${settings.rate}×` },
          { title: "Skip code", value: "skipCode", description: settings.skipCode ? "yes" : "no" },
          { title: "Show full dictation text", value: "paste", description: "How to show all the lines" },
        )

        if (localDictation) {
          if (nemotronDictation) {
            options.push(
              { title: "Check Nemotron", value: "nemotronStatus", description: "Runtime and model" },
              { title: "Install Nemotron", value: "nemotronInstall", description: "Download the GGUF model" },
            )
          } else if (!cohereDictation && !openRouterDictation && !serverDictation) {
            options.push(
              { title: "Check whisper.cpp", value: "status", description: "Engine, model and ffmpeg" },
              { title: "Install whisper.cpp", value: "install", description: "Download the engine/model" },
            )
          }
          options.push({ title: "Install ffmpeg", value: "ffmpeg", description: "Audio conversion" })
        }

        options.push(
          { title: "Reset", value: "reset", description: "Values from opencode.jsonc" },
          { title: "Exit", value: "done" },
        )

        const choice = await ui.dialog.select({
          title: "Voice dictation settings",
          options,
        })

        if (!choice || choice === "done") return

        if (choice === "dictation") {
          const value = await ui.dialog.select({
            title: "Dictation engine",
            current: settings.dictation,
            options: [
              ...(isWin ? [{ title: "Windows Voice Typing (Win+H)", value: "winh" }] : []),
              { title: "whisper.cpp (local)", value: "whispercpp" },
              { title: "Nemotron Streaming (local)", value: "nemotron" },
              ...(isLinux ? [{ title: "Cohere Transcribe 2 Nano (BF16)", value: "cohere" }] : []),
              ...(isWin || isLinux
                ? [{ title: "OpenAI-compatible server (internal)", value: "server" }]
                : []),
              ...(isWin || isLinux
                ? [{ title: "OpenRouter · cohere/transcribe-2-nano (cloud, private only)", value: "openrouter" }]
                : []),
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.dictation = value
            })
            prepared = false
            preparedNemotron = false
            preparedCohere = false
            preparedOpenRouter = false
            preparedServer = false
          }
          continue
        }

        if (choice === "nemotronModel") {
          const value = await ui.dialog.select({
            title: "Nemotron model",
            current: settings.nemotronModel,
            options: [
              { title: "Q8_0", value: "q8_0", description: "751 MB · highest accuracy" },
              { title: "Q5_K_M", value: "q5_k_m", description: "560 MB · balanced" },
              { title: "Q4_K_M", value: "q4_k_m", description: "496 MB · fastest" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.nemotronModel = value
            })
            preparedNemotron = false
          }
          continue
        }

        if (choice === "chunk") {
          const value = await ui.dialog.select({
            title: "Streaming chunk",
            current: String(settings.chunkMs),
            options: [
              { title: "240 ms", value: "240" },
              { title: "480 ms", value: "480" },
              { title: "1120 ms", value: "1120" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.chunkMs = Number(value) || 240
            })
          }
          continue
        }

        if (choice === "nemotronLanguages") {
          await ui.dialog.alert({
            title: "Nemotron languages",
            message:
              "Nemotron covers 32 locales and does not include Indonesian. For Indonesian, use whisper.cpp or WhisperX.",
          })
          continue
        }

        if (choice === "serverUrl" || choice === "serverModel") {
          const value = await ui.dialog.prompt({
            title: choice === "serverUrl" ? "OpenAI-compatible server URL" : "Server model",
            description:
              choice === "serverUrl"
                ? "Base URL or full /v1/audio/transcriptions endpoint. Credentials use VOICE_SERVER_API_KEY."
                : "Model identifier expected by your server.",
            value: choice === "serverUrl" ? settings.serverUrl : settings.serverModel,
          })
          if (value !== undefined) {
            await updateSettings((draft) => {
              if (choice === "serverUrl") draft.serverUrl = value.trim()
              else draft.serverModel = value.trim()
            })
            preparedServer = false
          }
          continue
        }

        if (choice === "serverStatus") {
          const status = openAiServerStatus({ url: settings.serverUrl, model: settings.serverModel })
          await ui.dialog.alert({
            title: "OpenAI-compatible server",
            message: [
              `Configured: ${status.configured ? "yes" : "no"}`,
              `URL: ${status.url || "—"}`,
              `Model: ${status.model || "—"}`,
              `API key from environment: ${status.apiKeyConfigured ? "yes" : "no (optional)"}`,
            ].join("\n"),
          })
          continue
        }

        if (choice === "openRouterStatus") {
          try {
            const status = await openRouterStatus(context)
            await ui.dialog.alert({
              title: "OpenRouter",
              message: [
                `Model: ${status.model}`,
                `Configured: ${status.configured ? "yes" : "no"}`,
                `Credential source: ${status.source}`,
              ].join("\n"),
            })
          } catch (error) {
            toast(tr("Could not check OpenRouter: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "cohereStatus") {
          try {
            const status = (await rpc.cohereStatus({})) as {
              ready: boolean
              model: string
              device: string
              dtype: string
              error: string
            }
            await ui.dialog.alert({
              title: "Cohere BF16",
              message: [
                `Model: ${status.model}`,
                `Ready: ${status.ready ? "yes" : "no"}`,
                `Device: ${status.device || "—"}`,
                `Precision: ${status.dtype || "—"}`,
                `Error: ${status.error || "—"}`,
              ].join("\n"),
            })
          } catch (error) {
            toast(tr("Could not check Cohere BF16: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "nemotronStatus") {
          try {
            const status = (await rpc.nemotronStatus({ model: settings.nemotronModel })) as {
              installed: boolean
              model: string
              runtime: boolean
              backend: string
              error: string
            }
            await ui.dialog.alert({
              title: "Nemotron",
              message: [
                `Model: ${status.model}`,
                `Installed: ${status.installed ? "yes" : "no"}`,
                `Runtime: ${status.runtime ? "yes" : "no"}`,
                `Backend: ${status.backend || "—"}`,
                `Error: ${status.error || "—"}`,
              ].join("\n"),
            })
          } catch (error) {
            toast(tr("No se pudo comprobar Nemotron: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "nemotronInstall") {
          const accepted = await ui.dialog.confirm({
            title: "Nemotron",
            message: tr("¿Descargar el modelo Nemotron {model}?", { model: settings.nemotronModel }),
            label: { confirm: "Download", cancel: "Cancel" },
          })
          if (!accepted) continue

          toast("Downloading Nemotron…", "info")
          try {
            const result = (await rpc.nemotronInstall({ model: settings.nemotronModel })) as {
              ok: boolean
              model: string
              error: string
            }
            if (result.ok) {
              preparedNemotron = false
              toast(tr("Nemotron instalado: {model}", { model: result.model }), "success")
            } else {
              toast(tr("No se pudo instalar Nemotron: {error}", { error: result.error }), "error")
            }
          } catch (error) {
            toast(tr("No se pudo instalar Nemotron: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "mic") {
          let devices: string[] = []
          try {
            const status = (await rpc.whisperCppStatus({ model: settings.model })) as { ffmpegPath?: string }
            if (status.ffmpegPath) ffmpegCommand = status.ffmpegPath
          } catch {}
          try {
            devices = await listWindowsMicrophones(ffmpegCommand)
          } catch (error) {
            toast(tr("No se pudo listar los micrófonos: {error}", { error: tr(errorMessage(error)) }), "error")
            continue
          }

          if (devices.length === 0) {
            toast("No microphone was found.", "warning")
            continue
          }

          const value = await ui.dialog.select({
            title: "Microphone",
            current: settings.micDevice,
            options: [
              { title: "Automatic", value: "" },
              ...devices.map((device) => ({ title: device, value: device })),
            ],
          })
          if (value !== undefined) {
            await updateSettings((draft) => {
              draft.micDevice = value
            })
          }
          continue
        }

        if (choice === "model") {
          const value = await ui.dialog.select({
            title: "whisper.cpp model",
            current: settings.model,
            options: [
              { title: "base-q5_1", value: "base-q5_1", description: "57 MB · recommended" },
              { title: "small-q5_1", value: "small-q5_1", description: "180 MB · more accurate" },
              { title: "medium-q5_0", value: "medium-q5_0", description: "514 MB · more accurate" },
              {
                title: "large-v3-turbo-q5_0",
                value: "large-v3-turbo-q5_0",
                description: "547 MB · highest accuracy",
              },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.model = value
            })
            prepared = false
          }
          continue
        }

        if (choice === "language") {
          const list = cohereDictation || openRouterDictation || serverDictation
            ? COHERE_LANGUAGES
            : nemotronDictation
              ? NEMOTRON_LANGUAGES
              : SPEECH_LANGUAGES
          const value = await ui.dialog.select({
            title: "Dictation language",
            current: settings.language,
            options: [
              { title: "Automatic", value: "auto" },
              ...list.map((language) => ({
                title: language.native,
                value: language.code,
                description: language.english,
              })),
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.language = value
            })
          }
          continue
        }

        if (choice === "termsGlobal") {
          const value = await ui.dialog.prompt({
            title: "Global terms",
            description: "Function names, flags, paths and product names separated by commas.",
            placeholder: "opencode, whisper.cpp, Nemotron, --max-tokens",
            value: settings.terms,
          })
          if (value !== undefined) {
            await updateSettings((draft) => {
              draft.terms = value
            })
          }
          continue
        }

        if (choice === "termsProject") {
          const key = projectTermsKey()
          if (!key) {
            toast("Open a session to edit the project glossary.", "warning")
            continue
          }
          const value = await ui.dialog.prompt({
            title: "Project terms",
            description: "Function names, flags, paths and product names separated by commas.",
            placeholder: "opencode, whisper.cpp, Nemotron, --max-tokens",
            value: projectTermsValue(),
          })
          if (value !== undefined) {
            await updateSettings((draft) => {
              draft.projectTerms = { ...(draft.projectTerms ?? {}), [key]: value }
            })
          }
          continue
        }

        if (choice === "readLanguage") {
          const value = await ui.dialog.select({
            title: "Reading language",
            current: settings.readLanguage,
            options: [
              { title: "Automatic", value: "auto" },
              ...SPEECH_LANGUAGES.map((language) => ({
                title: language.native,
                value: language.code,
                description: language.english,
              })),
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.readLanguage = value
            })
            await chooseVoiceForLanguage(resolveVoiceLanguage(value, systemLocale() || baseLocale))
          }
          continue
        }

        if (choice === "threads") {
          const value = await ui.dialog.select({
            title: "whisper.cpp threads",
            current: String(settings.threads),
            options: [
              { title: "Automatic", value: "0", description: "80% of CPUs, max 16" },
              { title: "2", value: "2" },
              { title: "4", value: "4" },
              { title: "6", value: "6" },
              { title: "8", value: "8" },
              { title: "10", value: "10" },
              { title: "12", value: "12" },
              { title: "16", value: "16" },
            ],
          })
          if (value !== undefined) {
            await updateSettings((draft) => {
              draft.threads = Number(value) || 0
            })
            prepared = false
          }
          continue
        }

        if (choice === "maxSeconds") {
          const value = await ui.dialog.select({
            title: "Maximum recording duration",
            current: String(settings.maxSeconds),
            options: [
              { title: "30 seconds", value: "30" },
              { title: "60 seconds", value: "60" },
              { title: "120 seconds", value: "120" },
              { title: "300 seconds", value: "300" },
              { title: "600 seconds", value: "600" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.maxSeconds = Number(value)
            })
          }
          continue
        }

        if (choice === "insert") {
          const value = await ui.dialog.select({
            title: "How to insert the text",
            current: settings.insert,
            options: [
              { title: "Automatic", value: "auto", description: "appendPrompt → xdotool/portapapeles" },
              { title: "Type", value: "type", description: "xdotool/wtype" },
              { title: "Clipboard", value: "clipboard", description: "Copies without pasting automatically" },
              { title: "appendPrompt", value: "append", description: "Only if the TUI exposes it" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.insert = value
            })
          }
          continue
        }

        if (choice === "locale") {
          const value = await ui.dialog.select({
            title: "Interface language",
            current: settings.locale,
            options: [
              { title: "Español", value: "es" },
              { title: "English", value: "en" },
              { title: "Português", value: "pt" },
              { title: "Русский", value: "ru" },
              { title: "中文", value: "zh" },
              { title: "Français", value: "fr" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.locale = value
            })
            status?.setLocale(value === "auto" ? baseLocale : value)
            try {
              await rpc.setUiLocale({ locale: value })
            } catch {
              toast("Could not save the shared language.", "warning")
            }
          }
          continue
        }

        if (choice === "engine") {
          const value = await ui.dialog.select({
            title: "Reading engine",
            current: settings.engine,
            options: [
              { title: "Edge (online)", value: "edge" },
              { title: "System (offline)", value: "system" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.engine = value
            })
          }
          continue
        }

        if (choice === "voice") {
          let voices: TuiVoice[] = []

          try {
            const result = (await rpc.edgeVoices({})) as TuiVoice[]
            voices = result.map((voice) => ({ id: voice.id, label: voice.label, locale: voice.locale }))
          } catch {
            voices = []
          }

          if (voices.length === 0) voices = FALLBACK_VOICES

          const language = voiceLocale()
          const current = voices.find((voice) => voice.id === settings.voice)
          voices = voicesForLanguage(voices, language)
          if (current && !voices.some((voice) => voice.id === current.id)) {
            voices.unshift({ ...current, label: `${current.label} ${tr("(actual)")}` })
          }

          const value = await ui.dialog.select({
            title: "Reading voice",
            current: settings.voice,
            options: voices.map((voice) => ({
              title: voice.label,
              value: voice.id,
              description: voice.id,
            })),
          })
          if (value) {
            await updateSettings((draft) => {
              draft.voice = value
            })
          }
          continue
        }

        if (choice === "rate") {
          const value = await ui.dialog.select({
            title: "Reading speed",
            current: String(settings.rate),
            options: [
              { title: "0,8×", value: "0.8" },
              { title: "1×", value: "1" },
              { title: "1,2×", value: "1.2" },
              { title: "1,5×", value: "1.5" },
            ],
          })
          if (value) {
            await updateSettings((draft) => {
              draft.rate = Number(value)
            })
          }
          continue
        }

        if (choice === "skipCode") {
          const value = await ui.dialog.confirm({
            title: "Skip code blocks",
            message: "Skip code when reading aloud?",
            label: { confirm: "Yes", cancel: "No" },
          })
          if (value !== undefined) {
            await updateSettings((draft) => {
              draft.skipCode = value
            })
          }
          continue
        }

        if (choice === "paste") {
          await ui.dialog.alert({
            title: "Show full dictation text",
            message: [
              "The TUI compacts long pastes as “pasted N lines”.",
              "To see and correct the full text, add this to your cli.json:",
              "",
              '{ "prompt": { "paste": "full" } }',
              "",
              tr("Archivo: {path}", { path: cliPath }),
              "",
              "If it does not exist, create it with that content. It reloads live.",
              "The plugin does not modify that file.",
            ].join("\n"),
          })
          continue
        }

        if (choice === "status") {
          try {
            const status = (await rpc.whisperCppStatus({ model: settings.model })) as {
              installed: boolean
              model: string
              error: string
              ffmpeg: boolean
              ffmpegVersion: string
            }

            await ui.dialog.alert({
              title: "whisper.cpp",
              message: [
                tr("Motor/modelo: {state}", { state: status.installed ? tr("instalado") : tr("no instalado") }),
                tr("Modelo: {model}", { model: status.model }),
                tr("ffmpeg: {version}", { version: status.ffmpeg ? status.ffmpegVersion : tr("no instalado") }),
                tr("Error: {error}", { error: status.error || "—" }),
              ].join("\n"),
            })
          } catch (error) {
            toast(tr("No se pudo comprobar whisper.cpp: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "install") {
          const accepted = await ui.dialog.confirm({
            title: "whisper.cpp",
            message: tr("¿Descargar el modelo {model} y el motor?", { model: settings.model }),
            label: { confirm: "Download", cancel: "Cancel" },
          })
          if (!accepted) continue

          toast("Downloading whisper.cpp…", "info")
          try {
            const result = (await rpc.whisperCppInstall({ model: settings.model })) as {
              ok: boolean
              model: string
              error: string
            }
            if (result.ok) {
              prepared = false
              toast(tr("whisper.cpp instalado: {model}", { model: result.model }), "success")
            } else {
              toast(tr("No se pudo instalar whisper.cpp: {error}", { error: result.error }), "error")
            }
          } catch (error) {
            toast(tr("No se pudo instalar whisper.cpp: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "ffmpeg") {
          const accepted = await ui.dialog.confirm({
            title: "ffmpeg",
            message: "ffmpeg is required to convert the audio. Install it now?",
            label: { confirm: "Install", cancel: "Cancel" },
          })
          if (!accepted) continue

          try {
            const result = (await rpc.whisperCppInstallFfmpeg({})) as {
              ok: boolean
              error: string
              command: string
            }
            if (result.ok) {
              toast("ffmpeg installed.", "success")
            } else {
              const command = result.command ? ` ${result.command}` : ""
              toast(tr("No se pudo instalar ffmpeg: {error}.{command}", { error: result.error, command }), "error")
            }
          } catch (error) {
            toast(tr("No se pudo instalar ffmpeg: {error}", { error: tr(errorMessage(error)) }), "error")
          }
          continue
        }

        if (choice === "reset") {
          const accepted = await ui.dialog.confirm({
            title: "Reset settings",
            message: "Return to the opencode.jsonc values?",
            label: { confirm: "Reset", cancel: "Cancel" },
          })
          if (!accepted) continue

          await updateSettings((draft) => {
            Object.assign(draft, initial)
          })
          prepared = false
          preparedNemotron = false
          preparedCohere = false
          preparedOpenRouter = false
          preparedServer = false
          toast("Settings reset.", "success")
        }
      }
    }

    status = createStatusController(context, {
      dictate: () => dictate(),
      read: () => read(),
      pause: togglePause,
    })
    status.setLocale(settings.locale === "auto" ? baseLocale : settings.locale)
    void chooseVoiceForLanguage(voiceLocale()).catch(() => {})

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "voice-dictation.tui.dictate",
          title: tr("Dictar por voz"),
          description: isLinux
            ? tr("Graba con el micrófono y transcribe con whisper.cpp.")
            : tr("Abre el dictado de Windows (Win+H) en el prompt."),
          group: tr("Voz"),
          bind: "<leader>d",
          palette: true,
          slash: { name: "dictado", aliases: ["dictate"] },
          suggested: true,
          run: dictate,
        },
        {
          id: "voice-dictation.tui.dictate-direct",
          title: tr("Dictar por voz"),
          description: tr("Atajo directo para empezar o parar el dictado."),
          group: tr("Voz"),
          bind: "ctrl+space",
          run: dictate,
        },
        {
          id: "voice-dictation.tui.dictate-f8",
          title: tr("Dictar por voz"),
          description: tr("Atajo directo para empezar o parar el dictado."),
          group: tr("Voz"),
          bind: "f8",
          run: dictate,
        },
        {
          id: "voice-dictation.tui.read",
          title: tr("Leer última respuesta"),
          description: tr("Lee en voz alta la última respuesta con voces Edge."),
          group: tr("Voz"),
          bind: "<leader>v",
          palette: true,
          slash: { name: "leer", aliases: ["read"] },
          suggested: true,
          run: read,
        },
        {
          id: "voice-dictation.tui.pause",
          title: tr("Pausar o reanudar la lectura"),
          description: tr("Pausa o reanuda la lectura en voz alta."),
          group: tr("Voz"),
          bind: "<leader>p",
          palette: true,
          slash: { name: "pausar", aliases: ["pause", "pausa"] },
          suggested: false,
          run: togglePause,
        },
        {
          id: "voice-dictation.tui.settings",
          title: tr("Ajustes de dictado por voz"),
          description: tr("Modelo, idioma, inserción, voz y velocidad."),
          group: tr("Voz"),
          palette: true,
          slash: { name: "ajustes-voz", aliases: ["voice-settings"] },
          suggested: false,
          run: settingsMenu,
        },
      ],
      bindings: [
        "voice-dictation.tui.dictate",
        "voice-dictation.tui.dictate-direct",
        "voice-dictation.tui.dictate-f8",
        "voice-dictation.tui.read",
        "voice-dictation.tui.pause",
      ],
    }))

    return () => {
      stop()
      cancelRecording()
      status?.dispose()
    }
  },
})
