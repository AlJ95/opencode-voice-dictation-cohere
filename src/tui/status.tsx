/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { tuiTranslate } from "./i18n.js"

export type TuiMode = "idle" | "recording" | "transcribing" | "reading" | "paused"

export interface StatusActions {
  dictate(): void | Promise<void>
  read(): void | Promise<void>
  pause(): void
}

export interface StatusController {
  setMode(mode: TuiMode): void
  setLocale(locale: string): void
  dispose(): void
}

/**
 * Adds a small clickable row above the composer:
 *
 *   🎤 Dictar │ 🔊 Leer │ ⏸ Pausar
 *
 * The commands and keybinds remain available. Mouse clicks depend on the
 * terminal forwarding mouse events, which most modern terminals do.
 *
 * State lives in the host's memory store instead of a plugin-local signal:
 * the TUI may render with a different copy of Solid than the plugin, and a
 * local createSignal would not update the host-rendered slot.
 */
export function createStatusController(context: Plugin.Context, actions: StatusActions): StatusController {
  const [state, setState] = context.storage.memory<{ mode: TuiMode; locale: string }>("status", {
    initial: { mode: "idle", locale: "es" },
  })

  const setMode = (mode: TuiMode) => {
    setState((draft) => {
      draft.mode = mode
    })
  }

  const setLocale = (locale: string) => {
    setState((draft) => {
      draft.locale = locale
    })
  }

  // The memory store survives plugin hot reloads; do not keep a stale
  // "recording" state from a previous instance.
  setMode("idle")

  const Status = () => {
    const current = state.mode
    const busy = current === "transcribing"
    const reading = current === "reading" || current === "paused"
    const t = (source: string) => tuiTranslate(state.locale, source)

    const dictateLabel =
      current === "recording" ? t("⏺ Parar") : current === "transcribing" ? t("⏳ Transcribiendo…") : t("🎤 Dictar")

    return (
      <box flexDirection="row" gap={1}>
        <box
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={context.theme.background.raised.base}
          onMouseDown={() => {
            if (!busy) void actions.dictate()
          }}
        >
          <text fg={context.theme.text.base}>{dictateLabel}</text>
        </box>
        <text fg={context.theme.text.faint}>│</text>
        <box
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={context.theme.background.raised.base}
          onMouseDown={() => {
            if (!busy) void actions.read()
          }}
        >
          <text fg={context.theme.text.base}>{reading ? t("⏹ Detener") : t("🔊 Leer")}</text>
        </box>
        {reading ? (
          <>
            <text fg={context.theme.text.faint}>│</text>
            <box
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={context.theme.background.raised.base}
              onMouseDown={() => actions.pause()}
            >
              <text fg={context.theme.text.base}>{current === "paused" ? t("▶ Reanudar") : t("⏸ Pausar")}</text>
            </box>
          </>
        ) : null}
      </box>
    )
  }

  const dispose = context.ui.slot({
    append: "session.composer.top",
    render: () => <Status />,
  })

  return { setMode, setLocale, dispose }
}
