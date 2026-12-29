"""The kit's Debug Note scripts (#305) against a copied Debug Log written in the app's format.
Never contacts a device."""
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
NOTES = ROOT / 'test/manual-test/kit/debug-notes.py'
TIMELINE = ROOT / 'test/manual-test/kit/debug-log-timeline.py'

OLDER = '\n'.join([
    '2026-10-20 13:50:00.001 +08:00 [launch] OpenReader 1.0.0 (9)-beta12, native 1.0.0 (9), Debug Mode on',
    '2026-10-20 13:51:00.000 +08:00 [app] app active',
    '2026-10-20 13:52:10.500 +08:00 [reading] note: The reading is waiting for more of it',
    '2026-10-20 13:54:00.000 +08:00 [reading] play at utterance 40 with fish',
]) + '\n'
NEWER = '\n'.join([
    '2026-10-20 14:03:32.345 +08:00 [debug-note] 2026-10-20 14:03:12.345 +08:00 "The Count of Monte Cristo" (5f1c9a2b): the highlight fell behind',
    '2026-10-20 14:03:32.350 +08:00 [hx] playing=true app=active utterance=41 known=120 section=7 rendered=8/40 level=word seeking=false resume=null note=null',
    '2026-10-20 14:05:20.000 +08:00 [reading] pause at utterance 52',
    '2026-10-20 14:09:00.000 +08:00 [debug-note] 2026-10-20 14:08:40.002 +08:00 "The Count of Monte Cristo" (5f1c9a2b): (no comment)',
]) + '\n'


def run(*args):
    return subprocess.run([sys.executable, *map(str, args)], capture_output=True, text=True, timeout=20)


class DebugLogCopy(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.out = Path(temp.name)
        self.log = self.out / 'debug-log'
        spec = importlib.util.spec_from_file_location('pull', NOTES.with_name('debug-log.py'))
        self.pull = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pull)
        self.files = {'debug-log-000011.txt': OLDER, 'debug-log-000012.txt': NEWER, 'version.txt': 'fixture'}
        self.failures = set()
        self.short = None

    def device(self, action, _, *args):
        if action == 'info':
            name = 'listing'
            files = [{'name': key, 'size': len(text.encode())} for key, text in self.files.items()]
            Path(args[args.index('-j') + 1]).write_text(json.dumps({'result': {'files': files}}))
        else:
            name = Path(args[args.index('--source') + 1]).name
            target = Path(args[args.index('--destination') + 1])
            if name == 'debug-log':
                target.mkdir(exist_ok=True)
                for key, text in self.files.items():
                    (target / key).write_text(text)
                    if name in self.failures:
                        break  # A failed directory copy can leave a stamped file.
            elif name not in self.failures:
                text = self.files[name]
                target.write_text(text[:100] if name == self.short else text)
        return subprocess.CompletedProcess([], int(name in self.failures), '', '')

    def copy(self, *failures, syslog=False):
        self.failures = set(failures)
        argv = ['pull', 'fixture', str(self.out)] + (['--syslog'] if syslog else [])
        with patch.object(self.pull, 'devicectl', self.device), patch.object(sys, 'argv', argv):
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                return self.pull.main()

    def test_failed_system_export_keeps_the_debug_log_but_does_not_publish_partial_lines(self):
        def run_tool(command, stdout=None):
            if stdout:
                stdout.write('partial')
                return subprocess.CompletedProcess(command, 1)
            return subprocess.CompletedProcess(command, 0)

        with patch.object(self.pull.subprocess, 'run', run_tool):
            self.assertEqual(self.copy(syslog=True), 2)
        self.assertTrue((self.out / 'span.txt').exists())
        self.assertFalse((self.out / 'system-openreader.txt').exists())

    def test_unavailable_system_log_tool_is_a_collection_error(self):
        with patch.object(self.pull.subprocess, 'run', side_effect=FileNotFoundError('fixture')):
            self.assertEqual(self.copy(syslog=True), 2)

    def test_successful_empty_system_log_is_valid(self):
        with patch.object(self.pull.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0)):
            self.assertEqual(self.copy(syslog=True), 0)
        self.assertEqual((self.out / 'system-openreader.txt').read_text(), '')

    def test_failed_folder_and_listing_do_not_produce_a_span(self):
        self.assertEqual(self.copy('debug-log', 'listing'), 2)
        self.assertFalse((self.out / 'span.txt').exists())

    def test_empty_listing_is_distinct_from_a_failed_transfer(self):
        self.files.clear()
        self.assertEqual(self.copy(), 1)
        self.assertFalse((self.out / 'span.txt').exists())

    def test_missing_listed_version_marker_invalidates_fallback(self):
        self.assertEqual(self.copy('debug-log', 'version.txt'), 2)
        self.assertFalse(self.log.exists())

    def test_missing_file_invalidates_fallback(self):
        self.assertEqual(self.copy('debug-log', 'debug-log-000012.txt'), 2)
        self.assertFalse((self.out / 'span.txt').exists())

    def test_successful_exit_with_a_short_file_invalidates_fallback(self):
        self.short = 'debug-log-000012.txt'
        self.assertEqual(self.copy('debug-log'), 2)
        self.assertFalse((self.out / 'span.txt').exists())

    def test_fallback_after_partial_transfer_includes_version_and_every_file(self):
        self.assertEqual(self.copy('debug-log'), 0)
        self.assertEqual({file.name: file.read_text() for file in self.log.iterdir()}, self.files)
        self.assertIn('14:09:00.000', (self.out / 'span.txt').read_text())

    def test_complete_folder_needs_no_listing_and_is_never_reused_as_a_new_copy(self):
        self.assertEqual(self.copy('listing'), 0)
        self.assertEqual(self.copy('debug-log', 'listing'), 2)
        self.assertEqual((self.log / 'debug-log-000012.txt').read_text(), NEWER)


class DebugNoteScripts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.log = Path(self.temp.name) / 'debug-log'
        self.log.mkdir()
        # Written out of order, as a listing may return them: the scripts read oldest first.
        (self.log / 'debug-log-000012.txt').write_text(NEWER)
        (self.log / 'debug-log-000011.txt').write_text(OLDER)
        (self.log / 'version.txt').write_text('1.0.0 (9)-beta12')

    def tearDown(self):
        self.temp.cleanup()

    def test_lists_every_debug_note_with_its_own_time_and_not_the_players_notes(self):
        result = run(NOTES, self.log)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [
            'Debug Log written by 1.0.0 (9)-beta12',
            '2026-10-20 14:03:12.345 +08:00  "The Count of Monte Cristo" (5f1c9a2b): the highlight fell behind',
            '2026-10-20 14:08:40.002 +08:00  "The Count of Monte Cristo" (5f1c9a2b): (no comment)',
        ])
        self.assertIn('2 Debug Notes', result.stderr)

    def test_reads_only_numbered_files_under_the_literal_directory(self):
        selected = self.log.with_name('run[1]')
        self.log.rename(selected)
        sibling = selected.with_name('run1')
        sibling.mkdir()
        other = NEWER.replace('the highlight fell behind', 'other event')
        (sibling / 'debug-log-000012.txt').write_text(other)
        for script in (NOTES, TIMELINE):
            with self.subTest(script=script):
                result = run(script, selected)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn('the highlight fell behind', result.stdout)
                self.assertNotIn('other event', result.stdout)

    def test_an_export_is_read_only_when_named_directly(self):
        export = self.log / 'debug-log-summary.txt'
        export.write_text(NEWER.replace('the highlight fell behind', 'exported event'))
        for script in (NOTES, TIMELINE):
            with self.subTest(script=script):
                result = run(script, self.log)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertNotIn('exported event', result.stdout)
                self.assertIn('exported event', run(script, export).stdout)

    def test_says_so_when_there_is_none(self):
        (self.log / 'debug-log-000012.txt').unlink()
        result = run(NOTES, self.log)
        self.assertEqual(result.returncode, 1)
        self.assertIn('no Debug Note', result.stderr)

    def test_timeline_around_a_copied_time_takes_ten_minutes_before_and_two_after(self):
        # What the author copied: the time, then his comment.
        result = run(TIMELINE, self.log, '--around', '2026-10-20 14:03:12.345 +08:00 the highlight fell behind')
        self.assertEqual(result.returncode, 0, result.stderr)
        shown = [line.split(' [')[1].split(']')[0] for line in result.stdout.splitlines()]
        # 13:53:12.345 to 14:05:12.345: the play at 13:54, the note and its status line; not the
        # player's note at 13:52 nor the pause at 14:05:20.
        self.assertEqual(shown, ['reading', 'debug-note', 'hx'])

    def test_timeline_around_takes_other_windows_in_minutes(self):
        result = run(TIMELINE, self.log, '--around', '2026-10-20 14:03:12', '--before', '1', '--after', '6')
        self.assertEqual(result.returncode, 0, result.stderr)
        shown = [line.split(' [')[1].split(']')[0] for line in result.stdout.splitlines()]
        self.assertEqual(shown, ['debug-note', 'hx', 'reading', 'debug-note'])

    def test_timeline_includes_the_ending_prefix_at_the_requested_precision(self):
        for time, categories in [('14:03', ['debug-note', 'hx']), ('14:03:32', ['debug-note', 'hx']),
                                 ('14:03:32.34', ['debug-note']), ('14:03:32.350', ['hx'])]:
            with self.subTest(time=time):
                stamp = '2026-10-20 ' + time
                result = run(TIMELINE, self.log, '--from', stamp, '--to', stamp)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual([line.split(' [')[1].split(']')[0] for line in result.stdout.splitlines()], categories)

    def test_timeline_refuses_invalid_dates_as_bad_input(self):
        result = run(TIMELINE, self.log, '--around', '2026-10-32 15:53')
        self.assertEqual(result.returncode, 2)
        self.assertIn('YYYY-MM-DD HH:MM', result.stderr)
        self.assertNotIn('Traceback', result.stderr)

    def test_timeline_refuses_an_around_that_is_not_a_time(self):
        result = run(TIMELINE, self.log, '--around', 'yesterday afternoon')
        self.assertEqual(result.returncode, 2)
        self.assertIn('YYYY-MM-DD HH:MM', result.stderr)


if __name__ == '__main__':
    unittest.main()
