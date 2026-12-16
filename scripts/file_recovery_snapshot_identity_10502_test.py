"""#10502: a restore proceeds only when the manifest it loaded is the snapshot the operator asked for.

Synthetic store only: no Cloudflare account, no D1, no real object is read.
"""
import importlib.util
import json
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('drill', Path(__file__).with_name('file-recovery-drill.py'))
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)
r = drill.recovery

REGISTRY = {'version': 1, 'classes': [{'prefix': 'synthetic-contracts/', 'locked_copy': 'yes', 'class': 'record',
            'bucket': 'studioos-files', 'retention_basis': 'synthetic-only', 'retention_days': r.RETENTION_DAYS}]}


class RecordingStore(drill.SyntheticStore):
    """Records every archive read, so a refusal can be shown to read no object."""
    def __init__(self):
        super().__init__(written_at=drill.BACKED_UP_AT)
        self.archive_reads = []

    def get(self, key, archive=False, etag=None):
        if archive:
            self.archive_reads.append(key)
        return super().get(key, archive=archive, etag=etag)

    def object_reads(self):
        return [key for key in self.archive_reads if '/objects/' in key]


class CountingLedger:
    """A suppression check that restores everything and counts how often it was asked."""
    def __init__(self):
        self.asked = 0

    def __call__(self, key):
        self.asked += 1
        return 'restore'


def two_snapshots():
    store = RecordingStore()
    a = r.snapshot(store, REGISTRY, run_id=str(uuid.uuid4()))
    b = r.snapshot(store, REGISTRY, run_id=str(uuid.uuid4()))
    store.archive_reads.clear()
    return store, a, b


def manifest_key(run_id):
    return r.ARCHIVE_PREFIX + run_id + '/manifest.json'


class SnapshotIdentity(unittest.TestCase):
    def test_a_valid_manifest_for_another_snapshot_is_refused_before_anything_is_read_or_created(self):
        store, a, b = two_snapshots()
        ledger = CountingLedger()
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'restored'
            with self.assertRaises(ValueError) as refused:
                r.restore(store, b, target, ledger, requested_run_id=a['run_id'])
            message = str(refused.exception)
            self.assertNotIn(a['run_id'], message)
            self.assertNotIn(b['run_id'], message)
            self.assertEqual(store.object_reads(), [])
            self.assertEqual(ledger.asked, 0, 'no suppression lookup on the substituted entries')
            self.assertFalse(target.exists())

    def test_restore_main_refuses_the_substituted_manifest_with_the_store_and_ledger_stubbed(self):
        store, a, b = two_snapshots()
        # Snapshot B's manifest, stored where snapshot A's is read.
        del store.archive[manifest_key(a['run_id'])]
        store.archive[manifest_key(a['run_id'])] = json.dumps(b).encode()
        ledger = CountingLedger()
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'restored'
            argv = ['--run-id', a['run_id'], '--target', str(target), '--d1-database-id', str(uuid.uuid4())]
            with patch.object(r, 'd1_query', return_value=list), \
                    patch.object(r, 'load_ledger', return_value=ledger), \
                    patch.object(r, 'AwsStore', return_value=store), \
                    patch('builtins.print') as printed, self.assertRaises(ValueError):
                r.restore_main(argv)
            self.assertEqual(store.archive_reads, [manifest_key(a['run_id'])], 'only the manifest was read')
            self.assertEqual(ledger.asked, 0)
            self.assertFalse(target.exists())
            printed.assert_not_called()

    def test_the_matching_manifest_still_restores(self):
        store, a, _ = two_snapshots()
        ledger = CountingLedger()
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'restored'
            argv = ['--run-id', a['run_id'], '--target', str(target), '--d1-database-id', str(uuid.uuid4())]
            with patch.object(r, 'd1_query', return_value=list), \
                    patch.object(r, 'load_ledger', return_value=ledger), \
                    patch.object(r, 'AwsStore', return_value=store), \
                    patch('builtins.print') as printed:
                r.restore_main(argv)
            receipt = json.loads(printed.call_args.args[0])
            self.assertEqual(receipt['outcome'], 'restored')
            self.assertEqual(receipt['restored'], len(a['entries']))
            self.assertEqual(len(store.object_reads()), len(a['entries']))
            restored = target / r.sha(b'synthetic-contracts/one')
            self.assertEqual(restored.read_bytes(), b'Synthetic contract v1')

    def test_without_a_requested_id_an_in_memory_manifest_restores_as_before(self):
        store, a, _ = two_snapshots()
        with tempfile.TemporaryDirectory() as tmp:
            result = r.restore(store, a, Path(tmp) / 'restored', CountingLedger())
        self.assertEqual(result, {'restored': len(a['entries']), 'suppressed': 0})


if __name__ == '__main__':
    unittest.main()
