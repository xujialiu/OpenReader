"""The real shell entry with fake Apple tools. Never contacts a device."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / 'test/manual-test/kit/run-probe.sh'
DEVICE = '11111111-1111-1111-1111-111111111111'


class ProbeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)
        self.output = self.path / 'probe'
        (self.output / 'ManualTests.xcodeproj').mkdir(parents=True)
        (self.output / 'probe.txt').write_text(f'SettingsVersionProbe from {ROOT}\n')
        audio = self.path / f'Library/Developer/CoreSimulator/Devices/{DEVICE}/data/var/run/simulatoraudio/audiosettings.plist'
        audio.parent.mkdir(parents=True)
        audio.touch()
        tools = self.path / 'bin'
        tools.mkdir()
        fake = f'''#!{sys.executable}
import json,os,sys,time
from pathlib import Path
a=sys.argv[1:]; name=Path(sys.argv[0]).name
root=Path(os.environ['FAKE_ROOT'])
with (root/'calls').open('a') as f: f.write(json.dumps([name,*a])+'\\n')
if name=='plutil':
 if '-extract' in a: print(0)
elif name=='xcrun':
 if a[:3]==['simctl','list','devices']:
  if '--json' in a: print(json.dumps({{'devices':{{'runtime':[{{'udid':{DEVICE!r},'name':'Fixture','state':'Booted','isAvailable':True}}]}}}}))
  else: print('Fixture ({DEVICE}) (Booted)')
 elif a[:2]==['simctl','bootstatus']:
  if os.environ.get('FAKE_NOT_READY')=='1': raise SystemExit(1)
 elif a[:2]==['simctl','io']: Path(a[-1]).write_bytes(b'\\x89PNG\\r\\n\\x1a\\nfixture')
 elif a[:2]==['simctl','terminate']: pass
 elif a[:3]==['xcresulttool','export','attachments']: pass
 elif a[:3]==['xcresulttool','get','test-results']:
  failed=int(os.environ.get('FAKE_BAD_SUMMARY','0'))
  summary={{'result':'Failed' if failed else 'Passed','failedTests':failed,'passedTests':1,'totalTestCount':1+failed}}
  print(os.environ.get('FAKE_SUMMARY',json.dumps(summary)))
 else: raise SystemExit(2)
elif name=='xcodebuild':
 if a[-1]=='build-for-testing':
  if os.environ.get('FAKE_BUILD_ERROR')=='1': raise SystemExit(65)
  print('** BUILD SUCCEEDED **'); raise SystemExit(0)
 if os.environ.get('FAKE_TEST_ERROR')=='1': raise SystemExit(1)
 if os.environ.get('FAKE_HANG')=='1': time.sleep(60)
 result=Path(a[a.index('-resultBundlePath')+1]); result.mkdir()
 if os.environ.get('FAKE_PARTIAL')!='1': (result/'Info.plist').write_text('complete')
 print(os.environ.get('FAKE_LOG','Executed 1 test, with 0 failures'))
 print('** TEST SUCCEEDED **')
'''
        for name in ('xcrun', 'xcodebuild', 'plutil'):
            (tools / name).write_text(fake)
            (tools / name).chmod(0o755)
        self.env = dict(os.environ, HOME=str(self.path), FAKE_ROOT=str(self.path), PATH=str(tools)+os.pathsep+os.environ['PATH'], OPENREADER_PROBE_BUILD_SECONDS='10', OPENREADER_PROBE_TEST_SECONDS='1')
        self.env.pop('OPENREADER_IOS_SLOT', None)

    def tearDown(self):
        self.temp.cleanup()

    def run_probe(self):
        # This is the whole harness, including readiness, both guarded phases
        # and result export. Its watchdog must outlive the phases it tests.
        phases = sum(int(self.env[key]) for key in ('OPENREADER_PROBE_BUILD_SECONDS', 'OPENREADER_PROBE_TEST_SECONDS'))
        process = subprocess.Popen(['bash', str(RUNNER), 'SettingsVersionProbe', DEVICE, str(self.output)], env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
        try:
            out, err = process.communicate(timeout=phases + 8)
            return process.returncode, out, err
        except subprocess.TimeoutExpired:
            self.fail('host watchdog expired before run-probe returned')
        finally:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            process.stdout.close()
            process.stderr.close()

    def calls(self):
        return [json.loads(line) for line in (self.path / 'calls').read_text().splitlines()]

    def test_build_and_test_have_separate_phases(self):
        status, _, err = self.run_probe()
        self.assertEqual(status, 0, err)
        self.assertEqual([call[-1] for call in self.calls() if call[0]=='xcodebuild'], ['build-for-testing','test-without-building'])
        self.assertEqual(len(list(self.output.glob('build-*.json'))), 1)
        self.assertEqual(len(list(self.output.glob('test-*.json'))), 1)
        self.assertFalse(self.stopped())

    def stopped(self):
        return any(call[1:3] == ['simctl', 'terminate'] for call in self.calls())

    def test_readiness_refusal_keeps_staged_app(self):
        self.env['FAKE_NOT_READY'] = '1'
        status, _, err = self.run_probe()
        self.assertEqual(status, 69, err)
        self.assertFalse(any(call[0] == 'xcodebuild' for call in self.calls()))
        self.assertFalse(self.stopped())

    def test_build_failure_keeps_staged_app(self):
        self.env['FAKE_BUILD_ERROR'] = '1'
        status, _, err = self.run_probe()
        self.assertEqual(status, 65, err)
        self.assertEqual([call[-1] for call in self.calls() if call[0] == 'xcodebuild'], ['build-for-testing'])
        self.assertFalse(self.stopped())

    def test_small_nonzero_test_exit_also_stops_target(self):
        self.env['FAKE_TEST_ERROR'] = '1'
        status, _, err = self.run_probe()
        self.assertEqual(status, 1, err)
        self.assertTrue(self.stopped())

    def test_timeout_preserves_record_and_stops_target_app(self):
        self.env['FAKE_HANG'] = '1'
        status, _, err = self.run_probe()
        self.assertEqual(status, 124, err)
        record = json.loads(next(self.output.glob('test-*.json')).read_text())
        self.assertEqual(record['outcome'], 'timeout')
        self.assertEqual(record['exitCode'], 124)
        self.assertTrue(any(call[1:3]==['simctl','terminate'] for call in self.calls()))
        self.assertFalse(any(call[1:3]==['xcresulttool','export'] for call in self.calls()))

    def test_zero_exit_and_one_passing_log_line_cannot_hide_a_failed_result(self):
        self.env['FAKE_BAD_SUMMARY'] = '1'
        status, _, _ = self.run_probe()
        self.assertEqual(status, 69)
        self.assertTrue(self.stopped())
        self.assertTrue(self.exported())

    def exported(self):
        return any(call[1:3] == ['xcresulttool', 'export'] for call in self.calls())

    def test_passing_retry_cannot_hide_a_failure(self):
        for failure in ('1 failure', '2 failures', '1 test skipped and 1 failure'):
            with self.subTest(failure=failure):
                self.env['FAKE_LOG'] = f'  Executed 2 tests, with {failure} (0 unexpected)\n  Executed 1 test, with 0 failures'
                status, _, err = self.run_probe()
                self.assertEqual(status, 69, err)
                self.assertTrue(self.stopped())

    def test_partial_or_contradictory_counts_never_pass(self):
        for log in ('Executed 2 tests, with 0 failures', 'message: Executed 1 test, with 0 failures',
                    'Executed 1 test, with 0 failures\nExecuted 2 tests, with 1 test skipped and 0 failures'):
            with self.subTest(log=log):
                self.env['FAKE_LOG'] = log
                status, _, err = self.run_probe()
                self.assertEqual(status, 69, err)

    def test_invalid_summary_is_not_exported(self):
        for summary in ('{', '{"result":"Passed","passedTests":true,"failedTests":0,"totalTestCount":1}',
                        '{"result":"Passed","passedTests":1,"failedTests":0,"totalTestCount":2}'):
            with self.subTest(summary=summary):
                self.env['FAKE_SUMMARY'] = summary
                status, _, err = self.run_probe()
                self.assertEqual(status, 69, err)
                self.assertFalse(self.exported())

    def test_repeated_matching_suite_totals_pass(self):
        self.env['FAKE_SUMMARY'] = json.dumps(dict(result='Passed', passedTests=2, failedTests=0, totalTestCount=2))
        self.env['FAKE_LOG'] = '  Executed 2 tests, with 0 failures (0 unexpected) in 1.0 seconds\n' * 3
        status, _, err = self.run_probe()
        self.assertEqual(status, 0, err)
        self.assertTrue(self.exported())
        self.assertFalse(self.stopped())

    def test_partial_result_is_not_a_pass_and_is_not_exported(self):
        self.env['FAKE_PARTIAL'] = '1'
        status, _, _ = self.run_probe()
        self.assertNotEqual(status, 0)
        self.assertFalse(any(call[1:3]==['xcresulttool','export'] for call in self.calls()))


if __name__ == '__main__':
    unittest.main()
