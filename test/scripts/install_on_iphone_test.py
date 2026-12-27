"""Host-only installer fixtures. Only the Debug Note reader runs as a subprocess."""
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
INSTALL = runpy.run_path(str(ROOT / 'scripts/install-on-iphone'))['install']
LOG = 'debug-log-000001.txt'
NEXT = 'debug-log-000002.txt'
STAMP = '2026-10-20 14:03:32.345 +08:00'
NOTE = f'{STAMP} [debug-note] {STAMP} synthetic note\n'


class InstallTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / 'ios').mkdir()
        self.calls = []
        self.installed = True
        self.remote = {LOG: NOTE, 'version.txt': 'previous'}
        self.copied = self.remote.copy()
        self.during_copy = {}
        self.output = StringIO()

    def device(self, args):
        name = args[args.index('--json-output') + 1].stem
        self.calls.append(name)
        if name == 'devices':
            return {'devices': [{'hardwareProperties': {'reality': 'physical', 'deviceType': 'iPhone', 'udid': 'IPHONE_UDID'},
                                 'connectionProperties': {'pairingState': 'paired'}, 'deviceProperties': {'name': 'Fixture'}}]}
        if name in ('before', 'installed'):
            return {'apps': [{'bundleIdentifier': INSTALL.__globals__['BUNDLE'], 'version': '1.0.0', 'bundleVersion': '3'}]
                    if self.installed or name == 'installed' else []}
        if '--subdirectory' in args:
            folder = args[args.index('--subdirectory') + 1]
            if folder == 'Library':
                return {'files': [{'name': 'Application Support'}]}
            if folder == 'Library/Application Support':
                return {'files': [{'name': 'debug-log'}]}
            self.assertEqual(folder, 'Library/Application Support/debug-log')
            return {'files': [{'name': key, 'size': len(value.encode())} for key, value in self.remote.items()]}
        return {}

    def fake_run(self, args, **kwargs):
        if args[1] == ROOT / 'test/manual-test/kit/debug-notes.py':
            self.assertEqual(args[2], self.root / 'debug-log')
            return subprocess.run(args, **kwargs)
        if '--json-output' in args:
            path = args[args.index('--json-output') + 1]
            path.write_text(json.dumps({'result': self.device(args)}))
        if 'copy' in args:
            backup = args[args.index('--destination') + 1]
            if self.copied is not None:
                backup.mkdir()
                for key, text in self.copied.items():
                    (backup / key).write_text(text)
            self.remote.update(self.during_copy)
        return types.SimpleNamespace(returncode=0)

    def attempt(self):
        identity = {'version': '1.0.0', 'buildNumber': '3', 'shownVersion': '1.0.0 (3)-debug'}
        commands = Mock(run=self.fake_run, check_output=Mock(side_effect=['Apple Development: fixture', b'', json.dumps(identity)]))
        with patch.dict(INSTALL.__globals__, ROOT=self.root, subprocess=commands, os=Mock(environ={}, fsencode=os.fsencode)), redirect_stdout(self.output):
            INSTALL(self.root)

    def expect_refusal(self):
        with self.assertRaisesRegex(RuntimeError, 'Debug Log'):
            self.attempt()
        self.assertNotIn('install', self.calls)
        self.assertNotIn('launch', self.calls)

    def test_missing_folder_is_not_zero_notes(self):
        self.copied = None
        self.expect_refusal()

    def test_partial_copy_with_an_older_note_is_not_enough(self):
        self.remote[NEXT] = NOTE
        self.expect_refusal()

    def test_short_file_is_not_a_complete_copy(self):
        self.copied[LOG] = NOTE[:10]
        self.expect_refusal()

    def test_version_marker_cannot_go_missing(self):
        del self.copied['version.txt']
        self.expect_refusal()

    def test_file_created_during_copy(self):
        self.during_copy[NEXT] = NOTE
        self.expect_refusal()

    def test_file_grows_during_copy(self):
        self.during_copy[LOG] = NOTE + NOTE
        self.expect_refusal()

    def test_complete_copy_counts_the_note(self):
        self.attempt()
        self.assertIn('1 Debug Note', self.output.getvalue())
        self.assertEqual(self.calls[-3:], ['install', 'installed', 'launch'])

    def test_complete_legacy_log_has_no_notes(self):
        self.remote = self.copied = {LOG: 'ordinary line'}
        self.attempt()
        self.assertIn('0 Debug Notes', self.output.getvalue())
        self.assertIn('launch', self.calls)

    def test_empty_directory(self):
        self.remote = self.copied = {}
        self.attempt()
        self.assertIn('launch', self.calls)

    def test_first_install(self):
        self.installed = False
        self.attempt()
        self.assertIn('No previous Debug Log', self.output.getvalue())
        self.assertIn('launch', self.calls)


if __name__ == '__main__':
    unittest.main()
