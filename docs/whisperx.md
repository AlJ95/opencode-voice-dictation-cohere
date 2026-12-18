# Dictation with local WhisperX (Windows + WSL)

Guide to configuring the plugin's **local WhisperX** engine on a machine with
Windows and WSL2. WhisperX transcribes **audio to text** (dictation); it is not a
read-aloud engine.

> This engine is **advanced**. If you do not have WSL, Python, and an NVIDIA GPU,
> use `Windows Voice Typing (Win+H)` or a cloud engine. Native `whisper.cpp`
> integration (without WSL) is available for Windows and Linux; see
> [the whisper.cpp guide](whispercpp.md).

## Requirements

- Windows 10/11 with **WSL2** and an **Ubuntu-22.04** distro.
- An **NVIDIA GPU** with a Windows driver compatible with WSL CUDA.
  - Do not install a Linux driver inside WSL: use the Windows driver.
  - Check with `nvidia-smi` inside WSL.
- **Python 3.10** and `python3-venv`.
- **ffmpeg** (WhisperX uses it to decode the audio).
- A **venv** with `whisperx`, `torch` with CUDA, and `pyannote`.
- The `large-v3-turbo` model (downloaded the first time, ~1.5 GB).
- ~8 GB of VRAM recommended for `large-v3-turbo` in `float16`.

## 1. Install WSL and Ubuntu

In PowerShell as administrator:

```powershell
wsl --install -d Ubuntu-22.04
```

Restart if needed and check inside WSL:

```bash
uname -a
nvidia-smi
```

`nvidia-smi` must list your GPU. If it does not appear, update the Windows
NVIDIA driver to a version with WSL/CUDA support.

## 2. Create the WhisperX environment

Inside WSL:

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip ffmpeg

mkdir -p ~/whisperx
cd ~/whisperx
python3 -m venv whisperx-env
source whisperx-env/bin/activate

pip install --upgrade pip
# The CUDA index must match your driver and torch version.
# cu128 works for torch 2.8; use cu121/cu124 if your driver is older.
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
pip install whisperx
```

Verify:

```bash
python3 - <<'PY'
import torch, whisperx
print("torch", torch.__version__)
print("cuda", torch.cuda.is_available())
print("whisperx", whisperx.__file__)
PY
```

It must print `cuda True`. If `torch.cuda.is_available()` is `False`, the problem
is the NVIDIA/WSL driver or the torch version, not the plugin.

### Hugging Face token (if needed)

WhisperX downloads VAD models from `pyannote`. If it asks for authentication:

1. Create a token at <https://huggingface.co/settings/tokens>.
2. Accept the terms of the VAD model used by your whisperx version.
3. Log in:

```bash
huggingface-cli login
# or export HF_TOKEN=...
```

## 3. Configure the plugin

In **Settings → Voice dictation**:

| Setting | Value |
|---|---|
| Dictation engine | `Local WhisperX (WSL)` |
| Environment Python | Path to the venv Python, for example `~/whisperx/whisperx-env/bin/python` |
| Model | `large-v3-turbo` |
| Language | `Automatic` | Auto-detect or any of Whisper's 99 languages (`es`, `en`, `ru`, `zh`, `fr`, …) |
| Check WhisperX | Starts the worker and confirms that the model loads |

The plugin's default value points to:

```
~/peopleby/voice_to_text/api_voice/demo/whisperx-env/bin/python
```

Change it to your path if you installed the venv somewhere else.

Press **Check**. The first time it takes 10–30 s because it loads the model into
the GPU. After that, each short-phrase dictation takes ~1–2 s.

## 4. Use dictation

- Click the microphone pill → `Recording…`.
- Click it again → `Transcribing…`.
- The text is inserted into the composer with `composer.insert()`.

Recording happens in the window (`getUserMedia` + `MediaRecorder`, WebM/Opus)
and is sent over RPC to the plugin server.

## Custom vocabulary

WhisperX supports two mechanisms, and the plugin uses both:

- `hotwords` for the comma-separated term list (function names, flags, paths,
  product names).
- `initial_prompt` with a short `Glossary: …` sentence.

The **Terms** pill next to Dictate/Read and **Settings → Voice dictation →
Global vocabulary / Project vocabulary** edit the list. Global terms apply
everywhere; project terms are stored per workspace directory and are added after
the global terms.

The worker updates the pipeline options before each transcription, so the
vocabulary applies per request without reloading the model. It is a hint, not a
guarantee, and the plugin caps it at 60 terms / 900 characters.

## How it works internally

```
Window (Windows)                    OpenCode server
  getUserMedia + MediaRecorder         RPC whisperTranscribe
  WebM audio base64        ───────►    writes %TEMP%\opencode-voice-dictation\whisper-*.webm
                                       runs: wsl.exe -d Ubuntu-22.04 -e bash -lc
                                         '"$HOME/.../python" "/mnt/c/.../src/whisper/worker.py"'
  inserted text            ◄───────    worker: whisperx large-v3-turbo on CUDA
```

- The worker is `src/whisper/worker.py` and stays alive: it loads the model only
  once.
- The Windows audio path (`C:\Users\...\Temp\...`) is converted to
  `/mnt/c/Users/...` so WSL can read it.
- The venv Python is passed with `$HOME`, because a quoted `~` is not expanded
  in `bash -lc`.
- If the worker dies, the RPC returns the real `stderr`; it no longer stays on
  “Transcribing…”.

## Troubleshooting

| Symptom | Cause / solution |
|---|---|
| `No such file or directory` when starting | The venv Python path does not exist or does not start with `$HOME`. Use the absolute path or `~/...`. |
| `torch.cuda.is_available()` is `False` | Outdated Windows NVIDIA driver or missing WSL support. `nvidia-smi` must work in WSL. |
| It asks for a Hugging Face token | Log in with `huggingface-cli login` and accept the VAD model terms. |
| It stays on `Transcribing…` | Check the error toast and the server log; the worker returns `stderr`. |
| The RPC returns 400 | The server plugin did not load. Settings → Extensions → Plugins → **Reload**, or restart the service. |
| The first transcription is very slow | That is the model load. Later ones are fast. |
| `Cannot find package 'msedge-tts'` | That belongs to the Edge read-aloud engine, not Whisper. Edge loads lazily and does not block Whisper. |

## Privacy

The audio stays on your machine: it is written to `%TEMP%`, passed to WSL, and
transcribed locally. WhisperX does not send the audio to any service. Only the
models are downloaded the first time.

## Engine roadmap

The goal is to add more dictation engines behind the same interface:

| Engine | Status | Notes |
|---|---|---|
| Windows Voice Typing (Win+H) | Available | Zero setup, online |
| System.Speech | Available | Offline, older quality |
| Local WhisperX (WSL) | Available | Advanced, NVIDIA + WSL |
| Native `whisper.cpp` | Available | Windows/Linux, no WSL or Python; see [the guide](whispercpp.md) |
| Google Cloud Speech-to-Text | Planned | API key, online |
| OpenAI (`gpt-4o-transcribe` / `whisper-1`) | Planned | API key, online |
| Deepgram / AssemblyAI | Planned | API key, online |

To add a cloud engine, the window already records audio and sends it over RPC.
You only need:

1. One RPC method per engine (or a generic `transcribe({ engine, audio, ... })`).
2. The provider call on the server.
3. The API key and language settings.
4. Show the text with `composer.insert()` or, if you want to dictate into another
   app, copy it with `ctx.system.copy()`.

API keys must not travel to the renderer: store them in the plugin's store or,
better, in server environment variables.
