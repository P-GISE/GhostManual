import hashlib
import json
import unittest
from unittest.mock import Mock, patch

from worker_release import WorkerRelease, worker_boundary


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.release = WorkerRelease.__new__(WorkerRelease)
        self.release.e = Mock()
        self.release.e.trusted_file.return_value = b'test'
        digest = hashlib.sha1(b'blob 4' + bytes(1) + b'test').hexdigest()
        self.release.cfg = {'protected_tree': {'deploy/backup/backup.sh': digest}}
        self.release.l = Mock()

    def backup(self, message, invocation='b' * 32):
        old = 'ActiveState=inactive\nInvocationID=' + 'a' * 32
        new = ('Result=success\nExecMainStatus=0\nExecMainStartTimestampMonotonic=150\n'
               'ExecMainExitTimestampMonotonic=170\nInvocationID=' + invocation)
        journal = json.dumps(dict(MESSAGE=message, __MONOTONIC_TIMESTAMP='160'))
        self.release.l.command.side_effect = [old, '', new, journal]
        with patch('worker_release.time.monotonic_ns', side_effect=[100000, 180000]):
            return self.release.backup()

    def test_fresh_backup_with_checksum(self):
        self.assertEqual(self.backup('backup OK key=postgres/unit.dump bytes=12 sha256=' + 'd' * 64), 'b' * 32)

    def test_stale_or_unverified_backup_stops_promotion(self):
        with self.assertRaisesRegex(RuntimeError, 'backup_failed'):
            self.backup('', 'a' * 32)
        with self.assertRaisesRegex(RuntimeError, 'backup_evidence'):
            self.backup('upload started')

    def test_preserve_mount_and_environment_values(self):
        row = dict(HostConfig={'Memory': 123}, Mounts=[dict(Destination='/data', RW=False)],
                   Config={'Env': ['B=y', 'A=x']})
        self.assertEqual(worker_boundary(row), worker_boundary(row | {'Config': {'Env': ['A=x', 'B=y']}}))
        self.assertNotEqual(worker_boundary(row), worker_boundary(row | {'Mounts': []}))
        self.assertNotEqual(worker_boundary(row), worker_boundary(row | {'Config': {'Env': ['B=z', 'A=x']}}))
