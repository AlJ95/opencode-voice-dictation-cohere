# Cohere Transcribe 2 Nano engine

This fork adds **Cohere Transcribe 2 Nano** as an additional dictation engine.
It uses the original Hugging Face Safetensors checkpoint in **BF16**, without
GGUF conversion and without FP32 conversion. The current Cohere integration is
for the OpenCode TUI on Linux; the other engines remain available.

## Requirements

- OpenCode 2.6.1 or newer (tested with 2.6.4)
- Python 3.12 or newer and `uv`
- `ffmpeg` for audio conversion
- PipeWire/`pw-record` preferred for Linux microphone capture; ALSA/`arecord`
  is a fallback
- An NVIDIA GPU is optional. Install a CUDA-enabled PyTorch build for GPU
  inference; CPU inference is the fallback.

## Python environment

```bash
uv venv --python 3.12 "$HOME/.local/share/opencode-voice-dictation/cohere-venv"
uv pip install --python "$HOME/.local/share/opencode-voice-dictation/cohere-venv/bin/python" \
  "transformers[torch,audio]>=5.27.0"
```

The model is downloaded automatically from Hugging Face on first use. No
GGUF file is needed. The default Python path is the directory shown above;
an alternative can be supplied with the plugin option `coherePython` or the
`COHERE_PYTHON` environment variable.

Optional environment settings:

```bash
export COHERE_DEVICE=cuda       # default; use cpu for CPU inference
export COHERE_DTYPE=bfloat16   # native checkpoint precision (default)
```

## OpenCode configuration

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-voice-dictation-cohere",
      "options": {
        "dictation": "cohere",
        "language": "de",
        "locale": "en",
        "maxSeconds": 600
      }
    }
  ]
}
```

`language` is the dictation language; `locale` is the interface language.
The maximum recording duration is 600 seconds. Use `/ajustes-voz` to select
**Cohere Transcribe 2 Nano (BF16)** if an older saved setting is present.

## Dictation

- `/dictado` or `/dictate`
- `F8` or `Ctrl+Space`
- `Ctrl+X`, then `D` (`<leader>d`)

The transcribed text is inserted into the prompt for review; it is not sent
automatically.

## OpenRouter cloud engine

Select **OpenRouter · cohere/transcribe-2-nano (cloud)** in `/ajustes-voz` to
use the OpenRouter Speech-to-Text API instead of local inference.

- Model: `cohere/transcribe-2-nano`
- Endpoint: `https://openrouter.ai/api/v1/audio/transcriptions`
- The plugin uses `OPENROUTER_API_KEY` when set. Otherwise it reads the active
  OpenRouter credential from OpenCode's credential store read-only; the key is
  never written to the plugin configuration or logs.
- Audio is sent to OpenRouter and its selected provider. Usage and cost are
  returned by the API and may be billed per audio second.
- Provider timeouts and file-size limits can be shorter than the local 600-second
  recording limit. Use the local Cohere BF16 engine for long recordings.

To use the cloud engine in `opencode.json`, set `"dictation": "openrouter"`.
The local BF16 engine remains available as `"dictation": "cohere"`.

## Licenses

- Original plugin code: **MIT**, Copyright (c) 2026 Fran Carlos. See
  `LICENSE` and `NOTICE`.
- Cohere Transcribe 2 Nano model: **Apache-2.0**. Model weights are not
  included; they are downloaded from Hugging Face at runtime.
- Third-party dependencies retain their respective licenses. This repository
  does not include `node_modules`, Python virtual environments, model weights,
  audio recordings, or OpenCode credentials.
