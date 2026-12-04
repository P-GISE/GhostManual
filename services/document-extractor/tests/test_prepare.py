"""Offline dependency-download failures; no external requests."""
import contextlib
from email.utils import formatdate
import hashlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

spec = importlib.util.spec_from_file_location("document_prepare", Path(__file__).resolve().parents[1] / "prepare.py")
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


def http_error(code, retry_after=None):
    headers = {} if retry_after is None else {"Retry-After": retry_after}
    return urllib.error.HTTPError("https://invalid.example/private-url", code, "test", headers, None)


class PartialFailure(io.BytesIO):
    def __init__(self):
        super().__init__(b"p")
        self.reads = 0

    def read(self, size=-1):
        self.reads += 1
        if self.reads > 1:
            raise http_error(503)
        return super().read(size)


class PrepareTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.destination = Path(self.directory.name) / "pinned.deb"
        self.temporary = self.destination.with_suffix(".deb.part")
        self.data = b"reviewed bytes"
        self.item = {"file": "debs/pinned.deb", "url": "https://invalid.example/private-url",
                     "bytes": len(self.data), "sha256": hashlib.sha256(self.data).hexdigest()}

    def run_download(self, responses):
        output = io.StringIO()
        with patch.object(prepare.urllib.request, "urlopen", side_effect=responses) as request, \
             patch.object(prepare.time, "sleep") as sleep, contextlib.redirect_stdout(output):
            prepare.download(self.item, self.destination)
        self.assertNotIn("private-url", output.getvalue())
        self.assertFalse(self.temporary.exists())
        return request, sleep

    def test_429_then_success_honors_seconds(self):
        request, sleep = self.run_download([http_error(429, "12"), io.BytesIO(self.data)])
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(12)
        self.assertEqual(self.destination.read_bytes(), self.data)

    def test_three_transient_failures_stop(self):
        with patch.object(prepare.urllib.request, "urlopen", side_effect=[http_error(503)] * 3) as request, \
             patch.object(prepare.time, "sleep") as sleep, contextlib.redirect_stdout(io.StringIO()), \
             self.assertRaises(SystemExit):
            prepare.download(self.item, self.destination)
        self.assertEqual(request.call_count, 3)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [5, 10])
        self.assertFalse(self.destination.exists())
        self.assertFalse(self.temporary.exists())

    def test_404_never_retries(self):
        with patch.object(prepare.urllib.request, "urlopen", side_effect=http_error(404)) as request, \
             patch.object(prepare.time, "sleep") as sleep, self.assertRaises(SystemExit):
            prepare.download(self.item, self.destination)
        self.assertEqual(request.call_count, 1)
        sleep.assert_not_called()

    def test_bad_hash_and_lengths_never_retry(self):
        for body in (b"x" * len(self.data), b"short", self.data + b"x"):
            with self.subTest(body_length=len(body)), \
                 patch.object(prepare.urllib.request, "urlopen", return_value=io.BytesIO(body)) as request, \
                 patch.object(prepare.time, "sleep") as sleep, self.assertRaises(SystemExit):
                prepare.download(self.item, self.destination)
            self.assertEqual(request.call_count, 1)
            sleep.assert_not_called()
            self.assertFalse(self.temporary.exists())
            self.assertFalse(self.destination.exists())

    def test_partial_response_is_replaced_not_appended(self):
        request, sleep = self.run_download([PartialFailure(), io.BytesIO(self.data)])
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(5)
        self.assertEqual(self.destination.read_bytes(), self.data)

    def test_delay_policy(self):
        for code in (429, 502, 503, 504):
            with self.subTest(code=code):
                self.assertEqual(prepare.retry_delay(http_error(code), 0), 5)
                self.assertEqual(prepare.retry_delay(http_error(code, "invalid"), 1), 10)
                self.assertEqual(prepare.retry_delay(http_error(code, "30"), 0), 30)
                self.assertIsNone(prepare.retry_delay(http_error(code, "31"), 0))
                self.assertIsNone(prepare.retry_delay(http_error(code, "9" * 5000), 0))
                self.assertEqual(prepare.retry_delay(http_error(code, "0" * 5000 + "3"), 0), 3)
                self.assertIsNone(prepare.retry_delay(http_error(code, "1"), 2))
        for code in (400, 401, 403, 404, 500):
            self.assertIsNone(prepare.retry_delay(http_error(code), 0))

    def test_long_retry_after_makes_one_request(self):
        with patch.object(prepare.urllib.request, "urlopen", side_effect=http_error(429, "31")) as request, \
             patch.object(prepare.time, "sleep") as sleep, self.assertRaises(SystemExit):
            prepare.download(self.item, self.destination)
        self.assertEqual(request.call_count, 1)
        sleep.assert_not_called()

    def test_http_date_future_past_and_limit(self):
        now = 1796385600
        with patch.object(prepare.time, "time", return_value=now + 0.25):
            self.assertEqual(prepare.retry_delay(http_error(429, formatdate(now + 12, usegmt=True)), 0), 12)
            self.assertEqual(prepare.retry_delay(http_error(429, formatdate(now - 12, usegmt=True)), 0), 0)
            self.assertEqual(prepare.retry_delay(http_error(503, formatdate(now + 30, usegmt=True)), 1), 30)
            self.assertIsNone(prepare.retry_delay(http_error(503, formatdate(now + 31, usegmt=True)), 0))

    def test_invalid_or_unzoned_date_uses_backoff(self):
        for value in ("Wed, not-a-date", "Wed, 04 Dec 2026 12:00:00 -0000", "x" * 129):
            with self.subTest(value=value):
                self.assertEqual(prepare.retry_delay(http_error(429, value), 0), 5)
                self.assertEqual(prepare.retry_delay(http_error(429, value), 1), 10)

    def test_http_date_is_respected_by_download(self):
        now = 1796385600
        with patch.object(prepare.time, "time", return_value=now):
            request, sleep = self.run_download([http_error(429, formatdate(now + 20, usegmt=True)), io.BytesIO(self.data)])
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(20)

    def test_http_date_over_limit_does_not_retry(self):
        now = 1796385600
        with patch.object(prepare.time, "time", return_value=now), \
             patch.object(prepare.urllib.request, "urlopen", side_effect=http_error(429, formatdate(now + 60, usegmt=True))) as request, \
             patch.object(prepare.time, "sleep") as sleep, self.assertRaises(SystemExit):
            prepare.download(self.item, self.destination)
        self.assertEqual(request.call_count, 1)
        sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
