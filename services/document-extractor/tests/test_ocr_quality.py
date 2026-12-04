"""Check real Korean OCR against the synthetic scanned PDF originals."""
import hashlib
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from sandbox import normalize


PARSER = [
    "java", "-Xmx256m", "-XX:ActiveProcessorCount=1", "-XX:+UseSerialGC",
    "-cp", "/tmp/ocr-parser:/opt/parser:/opt/tika/lib/*:/opt/tika/*",
]


def extract(path):
    parsed = subprocess.run(
        PARSER + ["Parser", "pdf"], input=path.read_bytes(), stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, cwd="/tmp", timeout=120, check=True,
    )
    return normalize("pdf", parsed.returncode, parsed.stdout)


def make_layouts(directory):
    classpath = "/opt/parser:" + ":".join(str(jar) for folder in ("/opt/tika/lib", "/opt/tika")
                         for jar in sorted(Path(folder).glob("*.jar")))
    subprocess.run(
        PARSER[:4] + ["-jar", "/opt/compiler/ecj.jar", "-17", "-encoding", "UTF-8", "-cp", classpath,
                      "-d", directory, str(Path(__file__).with_name("Layout.java")),
                      str(Path(__file__).with_name("TestLayout.java"))],
        timeout=120, check=True,
    )
    subprocess.run(PARSER[:-1] + [directory + ":" + PARSER[-1], "TestLayout"],
                   timeout=30, check=True)
    subprocess.run(PARSER[:-1] + [directory + ":" + PARSER[-1], "Layout", directory],
                   timeout=120, check=True)


class OcrQualityTests(unittest.TestCase):
    def test_scanned_and_native_pdfs(self):
        for name in ("scan-ko-v1", "scan-ko-v2", "text-v1"):
            with self.subTest(name=name):
                fixture = Path("/fixtures") / name
                result = extract(fixture.with_suffix(".pdf"))
                expected = json.loads(fixture.with_suffix(".json").read_text(encoding="utf-8"))
                self.assertEqual(result, expected)


    def test_ruled_table_and_two_column_originals(self):
        expected = {
            "table": "구분\t내용\n신청\t서류 제출\n검토\t결과 안내 문서 보관",
            "columns": (
                "왼쪽 첫 번째 문장\n왼쪽 두 번째 문장\n\n"
                "오른쪽 첫 번째 문장\n오른쪽 두 번째 문장"
            ),
        }
        with tempfile.TemporaryDirectory() as tmp:
            make_layouts(tmp)
            for name, original in expected.items():
                with self.subTest(name=name):
                    result = extract(Path(tmp) / f"{name}.pdf")
                    self.assertEqual((result["status"], result["reason"]), ("limited", "ocr_uncertain"))
                    self.assertEqual(result["snapshot"]["extractionMode"], "ocr")
                    self.assertEqual(result["snapshot"]["blocks"][0]["text"].strip(), original)


    def test_borderless_merged_and_three_column_originals(self):
        """Require the repaired layouts to match their synthetic originals."""
        originals = {
            "borderless": "구분\t내용\n신청\t서류 제출\n검토\t결과 안내 문서 보관",
            "merged": "통합 신청 안내\n신청\t서류 제출\n검토\t결과 안내",
            "three-columns": (
                "첫째 문단 시작\n첫째 문단 끝\n\n"
                "둘째 문단 시작\n둘째 문단 끝\n\n"
                "셋째 문단 시작\n셋째 문단 끝"
            ),
        }
        evidence = Path("/evidence")
        evidence.mkdir(exist_ok=True)
        rows = []
        try:
            with tempfile.TemporaryDirectory() as tmp:
                make_layouts(tmp)
                for name, original in originals.items():
                    with self.subTest(name=name):
                        fixture = Path(tmp) / f"{name}.pdf"
                        shutil.copyfile(fixture, evidence / f"{name}.pdf")
                        result = extract(fixture)
                        snapshot = result.get("snapshot") or {}
                        actual = "\n\n".join(
                            block["text"] for block in snapshot.get("blocks", [])
                        ).strip()
                        rows.append({
                            "fixture": name,
                            "sha256": hashlib.sha256(fixture.read_bytes()).hexdigest(),
                            "original": original,
                            "actual": actual,
                            "exactMatch": actual == original,
                            "status": result.get("status"),
                            "reason": result.get("reason"),
                            "extractionMode": snapshot.get("extractionMode"),
                            "accuracyGate": True,
                        })
                        self.assertEqual(
                            (result["status"], result["reason"]), ("limited", "ocr_uncertain")
                        )
                        self.assertEqual(snapshot.get("extractionMode"), "ocr")
                        self.assertEqual(actual, original)
        finally:
            (evidence / "unsupported-layout-comparison.json").write_text(
                json.dumps({
                    "scope": "Synthetic strict regression; all original text and layout separators must match.",
                    "rows": rows,
                }, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
