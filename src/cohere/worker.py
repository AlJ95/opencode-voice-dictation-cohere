import json
import os
import sys


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


try:
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
except Exception as exc:  # noqa: BLE001
    emit({"type": "error", "code": "DEPENDENCIES", "detail": str(exc)})
    sys.exit(1)

MODEL_ID = os.environ.get("COHERE_MODEL", "CohereLabs/cohere-transcribe-2.0-nano")
REQUESTED_DEVICE = os.environ.get("COHERE_DEVICE", "cuda")
REQUESTED_DTYPE = os.environ.get("COHERE_DTYPE", "bfloat16")
DTYPES = {
    "float32": torch.float32,
    "bfloat16": torch.bfloat16,
    "float16": torch.float16,
}
DTYPE = DTYPES.get(REQUESTED_DTYPE, torch.bfloat16)
USE_CUDA = REQUESTED_DEVICE != "cpu" and torch.cuda.is_available()


def base_language(value):
    if not value or value == "auto":
        return None
    return value.replace("_", "-").split("-")[0].lower()


try:
    processor = AutoProcessor.from_pretrained(MODEL_ID)
    # Load the original Safetensors weights without GGUF or integer
    # quantization. BF16 is the checkpoint's native precision; no FP32
    # conversion is performed.
    model = AutoModelForSpeechSeq2Seq.from_pretrained(
        MODEL_ID,
        device_map="auto" if USE_CUDA else None,
        dtype=DTYPE,
    )
    if not USE_CUDA:
        model = model.to("cpu")
    model.eval()
except Exception as exc:  # noqa: BLE001
    emit({"type": "error", "code": "MODEL_LOAD", "detail": str(exc)})
    sys.exit(1)

emit(
    {
        "type": "ready",
        "model": MODEL_ID,
        "device": str(model.device),
        "dtype": str(model.dtype),
        "cuda": bool(torch.cuda.is_available()),
    }
)

for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue

    request_id = None
    try:
        request = json.loads(line)
        request_id = request.get("id")
        language = base_language(request.get("language"))
        transcript_mode = request.get("transcriptMode") or "clean"
        if transcript_mode not in {"verbatim", "clean"}:
            transcript_mode = "clean"

        inputs = processor.apply_transcription_request(
            request["path"],
            language=language,
            transcript_mode=transcript_mode,
        )
        inputs = inputs.to(model.device, dtype=model.dtype)
        with torch.inference_mode():
            outputs = model.generate(**inputs)
        text = processor.decode(
            outputs,
            skip_special_tokens=True,
            audio_chunk_index=inputs["audio_chunk_index"],
        )[0].strip()
        emit(
            {
                "id": request_id,
                "type": "result",
                "text": text,
                "language": language or "",
            }
        )
    except Exception as exc:  # noqa: BLE001
        emit({"id": request_id, "type": "error", "detail": str(exc)})
