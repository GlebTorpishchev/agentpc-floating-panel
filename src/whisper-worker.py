"""Local multilingual Whisper, following the small CPU runtime installation."""
import json
import os
from pathlib import Path
import socket
import sys

os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")


def offline(*args, **kwargs):
    raise OSError("Local dictation has no network fallback")


socket.create_connection = offline
socket.socket.connect = offline


def run():
    model_path = Path(os.environ["PANEL_WHISPER_ROOT"]) / "model"
    if not (model_path / "model.bin").is_file():
        raise ValueError()
    from faster_whisper import WhisperModel

    if sys.argv[1:] == ["check"]:
        return {"status": "ready"}
    if len(sys.argv) != 5 or sys.argv[1] != "transcribe" or sys.argv[3:] != ["--max-seconds", "600"]:
        raise ValueError()
    recording = Path(sys.argv[2])
    if not recording.is_file() or recording.stat().st_size > 20 * 1024 * 1024:
        raise ValueError()
    model = WhisperModel(str(model_path), device="cpu", compute_type="int8",
                         cpu_threads=min(4, os.cpu_count() or 1), local_files_only=True)
    segments, _ = model.transcribe(str(recording), vad_filter=True, beam_size=3)
    text = " ".join(segment.text.strip() for segment in segments).strip()
    return {"status": "transcribed_locally", "text": text[:50_000]}


if __name__ == "__main__":
    try:
        print(json.dumps(run(), ensure_ascii=True))
    except Exception:
        print(json.dumps({"status": "whisper_unavailable"}))
        raise SystemExit(1) from None
