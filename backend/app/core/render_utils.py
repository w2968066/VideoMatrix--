"""Shared file and seed helpers for VideoMatrix's rendering paths."""
import hashlib
import os
import time
from pathlib import Path


def derive_variant_seed(base_seed: int, task_name: str, output_index: int) -> int:
    # Keep the original namespace for existing cover and benchmark seeds.
    value = f"creative-variant-v1:{base_seed}:{task_name}:{output_index}".encode("utf-8")
    return int.from_bytes(hashlib.sha256(value).digest()[:8], "big")


def replace_with_retry(temp_path: Path, destination: Path, attempts: int = 24, delay: float = 0.25):
    """Replace a completed host output after transient Windows file locks clear."""
    last_error: OSError | None = None
    for attempt in range(attempts):
        try:
            os.replace(temp_path, destination)
            return
        except OSError as exc:
            last_error = exc
            if attempt + 1 < attempts:
                time.sleep(delay)
    if last_error:
        raise last_error


def unlink_with_retry(path: Path, attempts: int = 12, delay: float = 0.25):
    for attempt in range(attempts):
        try:
            path.unlink(missing_ok=True)
            return
        except OSError:
            if attempt + 1 < attempts:
                time.sleep(delay)
