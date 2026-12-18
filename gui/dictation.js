const { encodeUtf16Le } = require("./base64")

const POWERSHELL = "powershell.exe"

/**
 * Windows voice typing shortcut. `SendKeys` cannot press the Windows key, so
 * this uses `keybd_event` from user32.dll through an inline C# type compiled by
 * `Add-Type`. Keep the script ASCII-only: Windows PowerShell 5.1 reads a
 * BOM-less script as ANSI.
 */
const WIN_H_SCRIPT = String.raw`$ErrorActionPreference = "Stop"

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class WinH {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  private const byte VK_LWIN = 0x5B;
  private const byte VK_H = 0x48;
  private const uint KEYUP = 0x0002;

  public static void Send() {
    keybd_event(VK_LWIN, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    keybd_event(VK_H, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    keybd_event(VK_H, 0, KEYUP, UIntPtr.Zero);
    System.Threading.Thread.Sleep(60);
    keybd_event(VK_LWIN, 0, KEYUP, UIntPtr.Zero);
  }
}
"@

[WinH]::Send()
`

/**
 * System.Speech dictation engine body. The original script declared a `param`
 * block; the host runs it through `-EncodedCommand`, so the values are
 * assigned before this body instead.
 *
 * Protocol: one JSON object per line on stdout, flushed after every event.
 *
 *   {"type":"ready","locale":"es-ES","requested":"es-ES"}
 *   {"type":"final","text":"hola","confidence":0.82,"locale":"es-ES"}
 *   {"type":"error","code":"...","detail":"...","available":["en-US"]}
 *   {"type":"diagnose","locales":[...],"microphone":true,"selected":"es-ES","error":""}
 */
const DICTATION_BODY = String.raw`$ErrorActionPreference = "Stop"

try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = $utf8
} catch { }

function Emit {
  param([hashtable]$Payload)
  [Console]::Out.WriteLine(($Payload | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

try {
  Add-Type -AssemblyName System.Speech
} catch {
  Emit @{ type = "error"; code = "SYSTEM_SPEECH_UNAVAILABLE"; detail = "$($_.Exception.Message)"; available = @() }
  exit 2
}

$installed = @()
try {
  foreach ($entry in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) {
    $installed += $entry.Culture.Name
  }
} catch { }

$selected = ""
foreach ($name in $installed) {
  if ($name -eq $Culture) { $selected = $name; break }
}
if ($selected -eq "") {
  $base = ($Culture -split "-")[0]
  foreach ($name in $installed) {
    if (($name -split "-")[0] -eq $base) { $selected = $name; break }
  }
}

# Automatic uses the OpenCode language as a hint, then any installed recognizer.
if ($selected -eq "" -and $Auto -and $installed.Count -gt 0) {
  $selected = $installed[0]
}

if ($Diagnose) {
  $microphone = $false
  $problem = ""
  if ($installed.Count -gt 0) {
    try {
      $probeCulture = New-Object System.Globalization.CultureInfo($installed[0])
      $probe = New-Object System.Speech.Recognition.SpeechRecognitionEngine($probeCulture)
      $probe.SetInputToDefaultAudioDevice()
      $microphone = $true
      $probe.Dispose()
    } catch {
      $problem = "$($_.Exception.Message)"
    }
  } else {
    $problem = "NO_RECOGNIZERS"
  }
  Emit @{ type = "diagnose"; locales = @($installed); microphone = $microphone; selected = $selected; error = $problem }
  exit 0
}

if ($installed.Count -eq 0) {
  Emit @{ type = "error"; code = "NO_RECOGNIZERS"; detail = ""; available = @() }
  exit 3
}

if ($selected -eq "") {
  Emit @{ type = "error"; code = "LANGUAGE_NOT_AVAILABLE"; detail = $Culture; available = @($installed) }
  exit 4
}

try {
  $cultureInfo = New-Object System.Globalization.CultureInfo($selected)
  $recognizer = New-Object System.Speech.Recognition.SpeechRecognitionEngine($cultureInfo)
  $recognizer.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $recognizer.InitialSilenceTimeout = [TimeSpan]::FromSeconds(10)
  $recognizer.BabbleTimeout = [TimeSpan]::FromSeconds(5)
  $recognizer.EndSilenceTimeout = [TimeSpan]::FromSeconds(0.6)
  $recognizer.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromSeconds(1.2)
  $recognizer.SetInputToDefaultAudioDevice()
} catch {
  Emit @{ type = "error"; code = "MICROPHONE_UNAVAILABLE"; detail = "$($_.Exception.Message)"; available = @($installed) }
  exit 5
}

Emit @{ type = "ready"; locale = $selected; requested = $Culture }

$failures = 0
while ($true) {
  try {
    $result = $recognizer.Recognize([TimeSpan]::FromSeconds(5))
    $failures = 0
    if ($result -ne $null -and $result.Text -ne "" -and $result.Confidence -ge $MinConfidence) {
      Emit @{ type = "final"; text = $result.Text; confidence = [math]::Round($result.Confidence, 3); locale = $selected }
    }
  } catch {
    $failures++
    if ($failures -ge 5) {
      Emit @{ type = "error"; code = "RECOGNITION_FAILED"; detail = "$($_.Exception.Message)"; available = @() }
      exit 6
    }
    Start-Sleep -Milliseconds 250
  }
}
`

function dictationScript(options) {
  const culture = String(options.locale || "es-ES").replace(/[^A-Za-z0-9-]/g, "") || "es-ES"
  const minConfidence = Number.isFinite(Number(options.minConfidence)) ? Number(options.minConfidence) : 0.4
  const auto = options.auto ? "$true" : "$false"
  const diagnose = options.diagnose ? "$true" : "$false"
  return [
    `$Culture = "${culture}"`,
    `$MinConfidence = ${minConfidence}`,
    `$Auto = ${auto}`,
    `$Diagnose = ${diagnose}`,
    DICTATION_BODY,
  ].join("\n")
}

function powershellArgs(script) {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodeUtf16Le(script)]
}

async function sendVoiceTypingShortcut(processService) {
  const output = await processService.RunAsync({
    program: POWERSHELL,
    args: powershellArgs(WIN_H_SCRIPT),
    timeout: 15,
  })
  if (!output.ok) {
    throw new Error(output.error || output.stderr.trim() || `Win+H helper exited with code ${output.code ?? "unknown"}`)
  }
}

/**
 * Starts the Windows System.Speech recognizer. The host supervises the child
 * process and kills it when the plugin half goes away.
 */
function startSystemSpeech(processService, options, callbacks) {
  const handle = processService.Spawn({
    program: POWERSHELL,
    args: powershellArgs(
      dictationScript({
        locale: options.locale,
        minConfidence: options.minConfidence,
        auto: options.auto,
      }),
    ),
  })

  let stopped = false
  let stderr = ""
  let buffer = ""

  const emit = (event) => {
    switch (event.type) {
      case "ready":
        callbacks.onReady(event.locale || options.locale)
        break
      case "final":
        if (event.text) callbacks.onFinal(event.text, event.confidence || 0)
        break
      case "error":
        callbacks.onError(event.code || "UNKNOWN", event.detail || "", event.available || [])
        break
    }
  }

  const drain = (final) => {
    const parts = buffer.split(/\r?\n/)
    buffer = final ? "" : (parts.pop() ?? "")
    for (const part of parts) {
      const line = part.trim()
      if (!line.startsWith("{")) continue
      try {
        emit(JSON.parse(line))
      } catch {
        // A partial or unexpected line: ignore it and keep the stream alive.
      }
    }
  }

  handle.Output.Connect((stream, chunk) => {
    if (stream === "stderr") {
      stderr = (stderr + chunk).slice(-2000)
      return
    }
    buffer += chunk
    drain(false)
  })

  handle.Exited.Connect((exit) => {
    if (stopped) return
    drain(true)
    if (exit.error) {
      callbacks.onError("ENGINE_START_FAILED", exit.error, [])
      return
    }
    callbacks.onExit(exit.code ?? null, stderr.trim().slice(-500))
  })

  return {
    stop() {
      stopped = true
      try {
        handle.Kill()
      } catch {
        // Already gone.
      }
    },
  }
}

/** Runs the PowerShell probe and returns installed recognizers and mic status. */
async function diagnoseSystemSpeech(processService) {
  const output = await processService.RunAsync({
    program: POWERSHELL,
    args: powershellArgs(dictationScript({ locale: "es-ES", minConfidence: 0.4, diagnose: true })),
    timeout: 20,
  })

  if (output.error && !output.stdout) throw new Error(output.error)

  const line = output.stdout
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("{"))
    .at(-1)

  if (!line) throw new Error(output.stderr.trim() || "no output from PowerShell")

  const parsed = JSON.parse(line)
  return {
    locales: Array.isArray(parsed.locales) ? parsed.locales : [],
    microphone: parsed.microphone === true,
    selected: typeof parsed.selected === "string" ? parsed.selected : "",
    error: typeof parsed.error === "string" ? parsed.error : "",
  }
}

module.exports = { sendVoiceTypingShortcut, startSystemSpeech, diagnoseSystemSpeech }
