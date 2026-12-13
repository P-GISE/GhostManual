"""Exercise the installed worker switch and rollback with a disposable pin and service."""
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import Mock, patch


import worker_release as worker

OLD, NEW = ('sha256:' + letter * 64 for letter in ('a', 'b'))
BASE = 'a' * 40


class WorkerRecovery(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.pin = Path(directory.name) / 'worker.env'
        self.pin.write_text('GHOSTMANUAL_WORKER_IMAGE=' + OLD + '\n')
        self.active = OLD
        self.failure = None
        self.release = worker.WorkerRelease.__new__(worker.WorkerRelease)
        self.release.e = Mock(DIGEST=re.compile('sha256:[0-9a-f]{64}'), trusted_file=Path.read_bytes)
        self.release.l = Mock(command=self.command, inspect=self.inspect, atomic_write=self.write)
        self.release.previous = dict(sha=BASE)
        self.release.policy = Mock()
        self.release.boundary = worker.worker_boundary(self.inspect(worker.WORKER))
        for guard in (patch.object(worker, 'PIN', self.pin), patch.object(worker.os.path, 'lexists', return_value=False)):
            guard.start()
            self.addCleanup(guard.stop)

    def write(self, path, text):
        self.assertIsNone(self.active)
        if self.failure == 'write':
            self.failure = None
            raise OSError('write')
        path.write_text(text)

    def command(self, args, **kwargs):
        if args == ['systemctl', 'stop', worker.SERVICE]:
            self.active = None
        elif args == ['systemctl', 'start', worker.SERVICE]:
            if self.failure == 'start':
                self.failure = None
                raise RuntimeError('start')
            self.active = self.pin.read_text().strip().split('=', 1)[1]
        elif args[:2] == ['docker', 'ps']:
            return worker.WORKER if self.active else ''
        elif args == ['docker', 'exec', worker.WORKER, 'node', '--version']:
            return 'v26.13.1'
        else:
            self.fail(f'unexpected command {args}')

    def inspect(self, name):
        self.assertEqual(name, worker.WORKER)
        return dict(Image=self.active, State=dict(Running=bool(self.active), OOMKilled=False),
                    HostConfig={'Memory': 192}, Mounts=[], Config={
                        'Env': ['SYNTHETIC=1'], 'Labels': {'org.opencontainers.image.revision': BASE}})

    def verify_rollback(self, failure, error):
        self.failure = failure
        with self.assertRaisesRegex(error, failure):
            self.release.promote(NEW, 'b' * 40)
        self.assertIsNone(self.active)
        self.release.restore(OLD)
        self.assertEqual(self.active, OLD)
        self.assertEqual(self.pin.read_text(), 'GHOSTMANUAL_WORKER_IMAGE=' + OLD + '\n')

    def test_pin_write_failure_after_stop(self):
        self.verify_rollback('write', OSError)

    def test_start_failure_after_pin_change(self):
        self.verify_rollback('start', RuntimeError)

    def test_ambiguous_container_identity_keeps_existing_pin(self):
        with patch.object(worker.os.path, 'lexists', return_value=True):
            with self.assertRaisesRegex(RuntimeError, 'worker_not_stopped'):
                self.release.switch(NEW)
        self.assertEqual(self.pin.read_text(), 'GHOSTMANUAL_WORKER_IMAGE=' + OLD + '\n')
