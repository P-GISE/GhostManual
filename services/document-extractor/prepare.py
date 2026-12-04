"""Download the reviewed bytes only. Run before docker build, never in the gateway."""
import hashlib
import json
import math
from email.utils import parsedate_to_datetime
from pathlib import Path
import shutil
import time
import urllib.error
import urllib.request


def retry_delay(error, attempt):
    if error.code not in (429, 502, 503, 504) or attempt == 2:
        return None
    retry_after = error.headers.get("Retry-After", "").strip() if error.headers else ""
    if retry_after.isascii() and retry_after.isdecimal():
        seconds = retry_after.lstrip("0") or "0"
        # Do not retry earlier than a server delay that exceeds our bounded wait.
        if len(seconds) > 2 or int(seconds) > 30:
            return None
        return int(seconds)
    if retry_after and len(retry_after) <= 128:
        try:
            deadline = parsedate_to_datetime(retry_after)
            if deadline.utcoffset() is not None:
                seconds = max(0, math.ceil(deadline.timestamp() - time.time()))
                return seconds if seconds <= 30 else None
        except (ValueError, TypeError, OverflowError):
            pass
    return 5 * (attempt + 1)


def download(item, destination):
    temporary = destination.with_suffix(destination.suffix + ".part")
    for attempt in range(3):
        try:
            with urllib.request.urlopen(item["url"], timeout=30) as response, temporary.open("wb") as output:
                remaining = item["bytes"]
                while remaining:
                    chunk = response.read(min(65536, remaining))
                    if not chunk:
                        raise SystemExit("Truncated dependency")
                    output.write(chunk)
                    remaining -= len(chunk)
                if response.read(1):
                    raise SystemExit("Oversize dependency")
            if hashlib.sha256(temporary.read_bytes()).hexdigest() != item["sha256"]:
                raise SystemExit("Dependency checksum mismatch")
            temporary.replace(destination)
            return
        except urllib.error.HTTPError as error:
            delay = retry_delay(error, attempt)
            error.close()
            temporary.unlink(missing_ok=True)
            if delay is None:
                raise SystemExit(f"Dependency download failed: {Path(item['file']).name} HTTP {error.code}") from None
            print(f"Retry dependency: {Path(item['file']).name} HTTP {error.code}", flush=True)
            time.sleep(delay)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    root = Path(__file__).resolve().parent
    for item in json.loads((root / "dependencies.lock.json").read_text()):
        destination = root / ".vendor" / item["file"]
        if destination.exists() and hashlib.sha256(destination.read_bytes()).hexdigest() == item["sha256"]:
            continue
        if shutil.disk_usage(root).free < 2 * 1024**3 + 256 * 1024**2:
            raise SystemExit("Insufficient free disk: preserve 2 GiB")
        destination.parent.mkdir(parents=True, exist_ok=True)
        download(item, destination)
    print("All pinned dependencies verified")


if __name__ == "__main__":
    main()
