"""Install exactly one optional voice runtime on explicit request."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import urllib.request
import venv

SILERO_URL = "https://models.silero.ai/models/tts/ru/v5_6_ru.pt"
SILERO_SHA256 = "04cc9b1d08ce38bcaa9d02c488d80d3e6806d17f7eaa7c95982f36a3cbf50b2e"
SILERO_BYTES = 147664410


def data_home():
    home = Path.home()
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
    if sys.platform == "darwin":
        return home / "Library" / "Application Support"
    return Path(os.environ.get("XDG_DATA_HOME", home / ".local" / "share"))


@contextmanager
def install_lock(root):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if root.is_symlink() or getattr(root.lstat(), "st_file_attributes", 0) & 0x400:
        raise ValueError("Unexpected runtime directory")
    lock = root / ".installing"
    with lock.open("x", encoding="ascii") as stream:
        stream.write(str(os.getpid()))
    try:
        yield
    finally:
        lock.unlink(missing_ok=True)


def install_python(root, *packages, index="https://pypi.org/simple"):
    environment = root / "venv"
    python = environment / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    if not python.is_file():
        venv.EnvBuilder(with_pip=True).create(environment)
    pip_env = {key: value for key, value in os.environ.items() if not key.startswith(("PIP_", "PYTHON"))}
    pip_env["PIP_CONFIG_FILE"] = os.devnull
    subprocess.run([str(python), "-I", "-m", "pip", "install", "--no-input", "--disable-pip-version-check",
                    "--index-url", index, *packages], env=pip_env, check=True, timeout=600)
    return python


def silero(root):
    if sys.platform == "darwin":
        # Apple Silicon and Intel use different wheels.
        package = "torch==2.2.2" if platform.machine() == "x86_64" else "torch==2.15.0"
        install_python(root, package)
    else:
        install_python(root, "torch==2.15.0+cpu", index="https://download.pytorch.org/whl/cpu")
    model = root / "v5_6_ru.pt"
    if model.is_file():
        with model.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != SILERO_SHA256:
                raise ValueError("Existing model has unexpected content; no files were replaced")
    else:
        digest, total = hashlib.sha256(), 0
        with tempfile.NamedTemporaryFile(dir=root, suffix=".part", delete=False) as output:
            temporary = Path(output.name)
        try:
            with urllib.request.urlopen(SILERO_URL, timeout=90) as response, temporary.open("wb") as output:
                while chunk := response.read(1024 * 1024):
                    total += len(chunk)
                    if total > SILERO_BYTES:
                        raise ValueError("Unexpected model size")
                    digest.update(chunk)
                    output.write(chunk)
            if total != SILERO_BYTES or digest.hexdigest() != SILERO_SHA256:
                raise ValueError("Model did not match the reviewed release")
            temporary.replace(model)
        finally:
            temporary.unlink(missing_ok=True)
    return {"model": "v5_6_ru", "sha256": SILERO_SHA256, "bytes": SILERO_BYTES,
            "device": "cpu", "license": "CC-BY-NC-SA-4.0"}


def whisper(root):
    python = install_python(root, "faster-whisper==1.2.1")
    download = (
        "import sys; from huggingface_hub import snapshot_download; "
        "snapshot_download('Systran/faster-whisper-small', local_dir=sys.argv[1], "
        "allow_patterns=['config.json','model.bin','tokenizer.json','vocabulary.txt','preprocessor_config.json'])"
    )
    subprocess.run([str(python), "-I", "-c", download, str(root / "model")],
                   env={**os.environ, "HF_HUB_DISABLE_TELEMETRY": "1"}, check=True, timeout=600)
    return {"model": "faster-whisper-small", "device": "cpu", "compute": "int8"}


def main(default=None):
    parser = argparse.ArgumentParser(description=__doc__)
    if default is None:
        parser.add_argument("runtime", choices=["silero", "whisper"])
    parser.add_argument("--root", type=Path)
    args = parser.parse_args()
    runtime = default or args.runtime
    root = args.root or data_home() / "AgentPC" / (runtime + "-v1")
    if not root.is_absolute():
        parser.error("Use an absolute runtime path")
    with install_lock(root):
        manifest = {"silero": silero, "whisper": whisper}[runtime](root)
        (root / "installation.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps({"installed": True, **manifest}), flush=True)


if __name__ == "__main__":
    main()
