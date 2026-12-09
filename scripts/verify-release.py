"""Verify exactly the Git index or a commit of the standalone panel."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
LIMIT = 16 * 1024 * 1024
SAFE_PATH = re.compile(r"[A-Za-z0-9._/-]{1,160}\Z")
BLOCKED_PATH = re.compile(
    r"(?i)(?:^|/)(?:\.env[^/]*|\.codex|\.claude|\.local|node_modules|dist|auth\.json|credentials?\.json|sessions?|logs?)(?:/|$)"
    r"|\.(?:log|key|pem|pfx|enc|sqlite3?|db|pt|pth|safetensors|gguf|vsix|zip)\Z"
)
PRIVATE = re.compile(
    rb"(?i)(?:[A-Z]:[\\/]+Users[\\/]+|/(?:Users|home)/)[A-Za-z0-9._-]{2,}|"
    rb"AgentPC/(?:Pilot/)?(?:AccountsLocal|VSCodeBridge|LocalCacheKey|TelegramBotToken|TelegramOwnerId)/v1|"
    rb"\b[0-9]{8,14}:[A-Za-z0-9_-]{33,}|\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{32,}|\bgsk_[A-Za-z0-9_-]{24,}|"
    rb"\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}|\bAIza[A-Za-z0-9_-]{35}|"
    rb"\bxox[baprs]-[A-Za-z0-9-]{15,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}|"
    rb"eyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}|"
    rb"-----BEGIN (?:OPENSSH |RSA |EC |ENCRYPTED )?PRIVATE KEY-----"
)


def git(*args):
    env = {key: value for key, value in os.environ.items()
           if key not in {"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"}}
    return subprocess.run(["git", *args], cwd=ROOT, env=env, capture_output=True, check=True, timeout=30).stdout


def source_index(commit):
    raw = git("ls-tree", "-r", "-z", commit) if commit else git("ls-files", "--stage", "-z")
    entries = {}
    for row in filter(None, raw.split(b"\0")):
        metadata, raw_path = row.split(b"\t", 1)
        name = raw_path.decode("utf-8")
        mode, value, kind = metadata.decode("ascii").split()
        if commit:
            value, kind = kind, value
        if (mode not in {"100644", "100755"} or kind != ("blob" if commit else "0")
                or not SAFE_PATH.fullmatch(name) or BLOCKED_PATH.search(name)
                or any(part in {"", ".", ".."} for part in name.split("/")) or name in entries):
            raise ValueError("Unexpected path, link, submodule or unresolved Git entry")
        entries[name] = value
    return entries


def blob(oid):
    if not re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", oid):
        raise ValueError("Invalid Git object ID")
    if int(git("cat-file", "-s", oid)) > LIMIT:
        raise ValueError("Oversized file in the release")
    return git("cat-file", "blob", oid)


def review(commit):
    if Path(git("rev-parse", "--show-toplevel").decode().strip()).resolve() != ROOT:
        raise ValueError("Use the standalone repository root")
    if commit and not re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", commit):
        raise ValueError("Pass the full commit hash, not a branch or tag name")
    entries = source_index(commit)
    if "release-files.json" not in entries:
        raise ValueError("Missing release allowlist")
    manifest = json.loads(blob(entries["release-files.json"]))
    expected = manifest["paths"]
    if len(expected) != len(set(expected)) or set(entries) != set(expected):
        raise ValueError("File list differs from the reviewed release allowlist")
    for name, oid in entries.items():
        data = blob(oid)
        suffix = Path(name).suffix.lower()
        if suffix in {".png", ".gz", ".svg", ".mp3", ".wav", ".pdf", ".woff2"}:
            if hashlib.sha256(data).hexdigest() != manifest["assets"].get(name):
                raise ValueError("Asset or dictionary requires review: " + name)
            if suffix not in {".gz", ".svg"}:
                continue
            if suffix == ".gz":
                with gzip.GzipFile(fileobj=io.BytesIO(data)) as archive:
                    data = archive.read(LIMIT + 1)
                if len(data) > LIMIT:
                    raise ValueError("Oversized compressed dictionary")
        data.decode("utf-8")
        if PRIVATE.search(data) or b"\0" in data:
            raise ValueError("Potential private information in: " + name)
        if name == "src/edition.js" and b"privatePcHelper: false" not in data:
            raise ValueError("Private PC integration must be disabled")
    if "src/account-client.py" in entries:
        raise ValueError("Private PC client must not be released")
    if commit:
        metadata = git("show", "-s", "--format=%ae%n%ce%n%B", commit).splitlines()
        if (len(metadata) < 2 or not all(email.endswith(b"@users.noreply.github.com") or email == b"noreply@github.com"
                                       for email in metadata[:2])
                or PRIVATE.search(b"\n".join(metadata[2:]))):
            raise ValueError("Use a GitHub noreply address and keep commit messages free of private data")
    print(f"Release verified: {len(entries)} files ({'commit' if commit else 'index'})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    input_source = parser.add_mutually_exclusive_group(required=True)
    input_source.add_argument("--index", action="store_true")
    input_source.add_argument("--commit")
    try:
        review(parser.parse_args().commit)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        if isinstance(error, (ValueError, KeyError)) and not isinstance(error, UnicodeError):
            parser.exit(1, str(error) + "\n")
        parser.exit(1, "Release verification failed\n")
