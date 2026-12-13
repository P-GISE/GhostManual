"""Own the worker half of an S1 release. Never import code from a candidate image."""
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import tarfile
import time

WORKER = 'ghostmanual-document-worker'
SERVICE = WORKER + '.service'
PIN = Path('/etc/ghostmanual-document-worker-image.env')
RESERVE = 2 * 1024 ** 3


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def worker_boundary(row):
    return (row['HostConfig'], sorted(row['Mounts'], key=lambda m: m['Destination']),
            sorted(row['Config']['Env']))


class WorkerRelease:
    def __init__(self, entry, legacy, config):
        self.e, self.l, self.cfg = entry, legacy, config
        path = entry.LIB / 'worker-policy.py'
        require(entry.digest(entry.trusted_file(path)) == config['module_hashes']['worker-policy.py'],
                'worker_policy_changed')
        spec = importlib.util.spec_from_file_location('release_policy', path)
        self.policy = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.policy)

    def check_archive(self, path):
        # Account for the full import, even if Docker can reuse some layers.
        with tarfile.open(path, 'r:gz') as archive:
            def blob(descriptor):
                return archive.extractfile('blobs/sha256/' + descriptor['digest'][7:])

            manifest = json.load(blob(json.load(archive.extractfile('index.json'))['manifests'][0]))
            config = json.load(blob(manifest['config']))
            env = dict(item.split('=', 1) for item in config['config']['Env'])
            self.policy.node('v' + env['NODE_VERSION'])
            free = shutil.disk_usage(path.parent).free
            needed = RESERVE + 64 * 1024 ** 2
            for layer in manifest['layers']:
                require(layer['mediaType'] in ('application/vnd.oci.image.layer.v1.tar',
                                                'application/vnd.oci.image.layer.v1.tar+gzip'), 'layer_format')
                needed += layer['size']
                stream = blob(layer)
                if layer['mediaType'].endswith('+gzip'):
                    stream = gzip.GzipFile(fileobj=stream)
                while chunk := stream.read(1024 ** 2):
                    needed += len(chunk)
                    require(needed <= free, 'insufficient_space_for_layers')

    def guards(self):
        self.policy.installed(self.e, self.l, self.cfg['worker_proof'])
        schema = self.l.command(['docker', 'exec', '--env', 'PGOPTIONS=-c statement_timeout=5000 -c lock_timeout=3000',
                                 'ghostmanual-db-1', 'psql', '-U', 'ghostmanual', '-d', 'ghostmanual', '-At',
                                 '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT name FROM schema_migrations ORDER BY name; '
                                 'SELECT count(*) FROM workspaces WHERE lead_user_id IS NOT NULL;'])
        self.policy.schema(schema)
        require(shutil.disk_usage(self.e.EVENT).free >= RESERVE, 'disk_reserve')
        ocr = {}
        for digest in self.policy.OCR_IDS:
            for name in ('rootfs-manifest.json', 'rootfs-manifest.sha256'):
                path = Path('/opt/ghostmanual-extractor') / digest / name
                require(path.is_file() and not path.is_symlink() and path.stat().st_uid == 0, 'ocr_manifest')
                ocr[str(path)] = self.e.digest(path.read_bytes())
        for suffix in ('service', 'socket'):
            unit = 'ghostmanual-extractor@' + self.policy.OCR_IDS[0] + '.' + suffix
            value = self.l.command(['systemctl', 'show', unit,
                                    '--property=ActiveState,SubState,MainPID,ExecMainStartTimestampMonotonic,RootDirectory'])
            require('ActiveState=active' in value.splitlines(), 'ocr_inactive')
            ocr[unit] = self.e.digest(value.encode())
        return ocr

    def worker(self, image, sha):
        row = self.l.inspect(WORKER)
        self.policy.worker_role(row)
        require(row['Image'] == image and row['State']['Running'] and not row['State']['OOMKilled']
                and row['Config']['Labels']['org.opencontainers.image.revision'] == sha, 'worker_runtime')
        require(self.e.trusted_file(PIN).decode().strip() == 'GHOSTMANUAL_WORKER_IMAGE=' + image, 'worker_pin')
        self.policy.node(self.l.command(['docker', 'exec', WORKER, 'node', '--version']).strip())
        return row

    def preflight(self, previous, app):
        self.policy.enabled(app)
        self.policy.node(self.l.command(['docker', 'exec', self.l.APP, 'node', '--version']).strip())
        self.ocr = self.guards()
        self.previous = previous
        row = self.worker(previous['image'], previous['sha'])
        self.worker_id = row['Id']
        self.boundary = worker_boundary(row)

    def recheck(self, previous):
        row = self.worker(previous['image'], previous['sha'])
        require(self.guards() == self.ocr and row['Id'] == self.worker_id
                and worker_boundary(row) == self.boundary, 'worker_or_ocr_changed')

    def backup(self):
        source = self.e.trusted_file(Path('/usr/local/sbin/ghostmanual-backup'), 0o700)
        blob = hashlib.sha1(b'blob ' + str(len(source)).encode() + bytes(1) + source).hexdigest()
        require(blob == self.cfg['protected_tree']['deploy/backup/backup.sh'], 'backup_source_changed')
        service = 'ghostmanual-backup.service'

        def status():
            props = 'ActiveState,InvocationID,Result,ExecMainStatus,ExecMainStartTimestampMonotonic,ExecMainExitTimestampMonotonic'
            values = self.l.command(['systemctl', 'show', service, '--property=' + props])
            return dict(line.split('=', 1) for line in values.splitlines())

        old = status()
        require(old['ActiveState'] == 'inactive', 'backup_busy')
        requested = time.monotonic_ns() // 1000
        self.l.command(['systemctl', 'start', service], timeout=300)
        new = status()
        invocation = new['InvocationID']
        require(new['Result'] == 'success' and new['ExecMainStatus'] == '0'
                and invocation != old['InvocationID'] and re.fullmatch('[0-9a-f]{32}', invocation), 'backup_failed')
        start, end = (int(new['ExecMain' + name + 'TimestampMonotonic']) for name in ('Start', 'Exit'))
        require(requested <= start < end <= time.monotonic_ns() // 1000, 'stale_backup')
        journal = self.l.command(['journalctl', '-u', service, '_SYSTEMD_INVOCATION_ID=' + invocation,
                                  '-o', 'json', '--no-pager'])
        matches = [record for record in map(json.loads, journal.splitlines())
                   if re.fullmatch(r'backup OK key=postgres/[A-Za-z0-9-]+\.dump bytes=[1-9][0-9]* sha256=[0-9a-f]{64}',
                                   record.get('MESSAGE', ''))]
        require(len(matches) == 1 and start <= int(matches[0]['__MONOTONIC_TIMESTAMP']) <= end, 'backup_evidence')
        return invocation

    def switch(self, image):
        require(self.e.DIGEST.fullmatch(image), 'worker_image')
        self.l.command(['systemctl', 'stop', SERVICE], timeout=170)
        require(WORKER not in self.l.command(['docker', 'ps', '-a', '--format', '{{.Names}}']).split()
                and not os.path.lexists('/run/ghostmanual-document-worker-state/container.cid'), 'worker_not_stopped')
        self.l.atomic_write(PIN, 'GHOSTMANUAL_WORKER_IMAGE=' + image + '\n')
        self.e.sync(PIN.parent)
        self.l.command(['systemctl', 'start', SERVICE], timeout=40)
        for _ in range(30):
            if WORKER in self.l.command(['docker', 'ps', '--format', '{{.Names}}']).split():
                return
            time.sleep(1)
        raise RuntimeError('worker_start_timeout')

    def verify(self, image, sha):
        row = self.worker(image, sha)
        self.policy.enabled(self.l.inspect(self.l.APP))
        self.policy.node(self.l.command(['docker', 'exec', self.l.APP, 'node', '--version']).strip())
        require(self.guards() == self.ocr and worker_boundary(row) == self.boundary, 'worker_or_ocr_boundary')
        return row['Id']

    def promote(self, image, sha):
        self.switch(image)
        return self.verify(image, sha)

    def restore(self, image):
        self.switch(image)
        row = self.worker(image, self.previous['sha'])
        require(worker_boundary(row) == self.boundary, 'worker_rollback_boundary')
