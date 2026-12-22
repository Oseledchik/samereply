import hashlib
import io
import json
import os
from pathlib import Path
import sys


MODEL = Path(os.environ.get("DIALOG_VOICE_MODEL_DIR") or Path(__file__).resolve().parent / "data" / "voice-model")
CATALOG = json.loads((Path(__file__).resolve().parent / "public" / "voice-models.json").read_text())
MODEL_ID = os.environ.get("DIALOG_VOICE_MODEL_ID", "base")
ENTRY = next(item for item in CATALOG if item["id"] == MODEL_ID)
MODEL_FILES = ["config.json", "model.bin", "tokenizer.json", *ENTRY["files"]]
SECONDS = 120
RATE = 16000


def load_model():
    from faster_whisper import WhisperModel

    return WhisperModel(str(MODEL), device="cpu", compute_type="int8",
                        cpu_threads=4, local_files_only=True)


def transcribe(container, language):
    import av
    import numpy as np

    samples = []
    count = 0
    resampler = av.AudioResampler(format="flt", layout="mono", rate=RATE)
    options = {"protocol_whitelist": "pipe"}
    if container == "mp4":
        options["enable_drefs"] = "0"
    with av.open(io.BytesIO(sys.stdin.buffer.read()), format=container, options=options) as media:
        if len(media.streams) != 1 or len(media.streams.audio) != 1:
            raise ValueError("invalid")
        stream = media.streams.audio[0]
        if stream.codec_context.name not in {"opus", "aac"}:
            raise ValueError("invalid")
        if media.duration and media.duration > SECONDS * av.time_base:
            raise ValueError("too_long")
        for frame in media.decode(stream):
            for part in resampler.resample(frame):
                count += part.samples
                if count > SECONDS * RATE:
                    raise ValueError("too_long")
                samples.append(part.to_ndarray().ravel())
    if not samples:
        raise ValueError("empty")
    model = load_model()
    segments, info = model.transcribe(
        np.concatenate(samples), language=language or None,
        vad_filter=True, condition_on_previous_text=os.environ.get("DIALOG_VOICE_CONTEXT") == "1",
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()
    if not text:
        raise ValueError("empty")
    return {"text": text, "language": info.language}


def decode_wav():
    import av
    import wave

    chunks = []
    count = 0
    resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
    options = {"protocol_whitelist": "pipe"}
    with av.open(io.BytesIO(sys.stdin.buffer.read()), format="ogg", options=options) as media:
        if len(media.streams) != 1 or len(media.streams.audio) != 1:
            raise ValueError("invalid")
        stream = media.streams.audio[0]
        if stream.codec_context.name not in {"opus", "aac"}:
            raise ValueError("invalid")
        if media.duration and media.duration > SECONDS * av.time_base:
            raise ValueError("too_long")
        for frame in media.decode(stream):
            for part in resampler.resample(frame):
                count += part.samples
                if count > SECONDS * RATE:
                    raise ValueError("too_long")
                chunks.append(part.to_ndarray().tobytes())
    if not chunks:
        raise ValueError("empty")
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(b"".join(chunks))
    sys.stdout.buffer.write(out.getvalue())


if __name__ == "__main__":
    if sys.argv[1:] == ["--wav"]:
        try:
            decode_wav()
        except Exception:
            sys.exit(1)
    elif sys.argv[1:] == ["--setup"]:
        from huggingface_hub import snapshot_download

        snapshot_download(
            f"Systran/faster-whisper-{MODEL_ID}",
            revision=ENTRY["revision"],
            allow_patterns=MODEL_FILES,
            local_dir=MODEL,
        )
    elif sys.argv[1:] == ["--verify"]:
        if not all((MODEL / name).is_file() for name in MODEL_FILES):
            raise ValueError("Incomplete voice model")
        with (MODEL / "model.bin").open("rb") as weights:
            if hashlib.file_digest(weights, "sha256").hexdigest() != ENTRY["sha256"]:
                raise ValueError("Invalid voice model checksum")
        load_model()
    else:
        try:
            result = transcribe(*sys.argv[1:])
        except ValueError as error:
            code = str(error)
            result = {"error": code if code in {"empty", "invalid", "too_long"} else "failed"}
        except Exception:
            result = {"error": "failed"}
        print(json.dumps(result))
