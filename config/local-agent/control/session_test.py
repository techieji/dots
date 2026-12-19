"""Linux process tests exercise cleanup without invoking Pi or production storage."""
import importlib.util
from pathlib import Path
import subprocess
import sys
import unittest

source = Path(__file__).parent / 'session.py'
if not source.exists():
    source = Path(__file__).parent.parent / 'session.py'
spec = importlib.util.spec_from_file_location('session_supervisor', source)
session = importlib.util.module_from_spec(spec)
spec.loader.exec_module(session)


class SessionTest(unittest.TestCase):
    def test_token_validation(self):
        for token in ('../bad', '', 'a'*31, 'G'*32):
            with self.assertRaises(ValueError):
                session.session_path(token)

    def test_expired_lease_cleans_process_and_persists_project_settings(self):
        code = '''
import json, pathlib, subprocess, sys, tempfile
sys.path.insert(0, sys.argv[1])
import session
real_popen = subprocess.Popen
real_time = session.time.time
with tempfile.TemporaryDirectory() as temporary:
    session.RUNTIME = pathlib.Path(temporary) / 'run'
    session.STATE_ROOT = pathlib.Path(temporary) / 'state'
    session.STATE_ROOT.mkdir()
    def fake_pi(argv, **kwargs):
        assert argv[:3] == ['/bin/pi', '--provider', 'llamacpp']
        assert kwargs['env']['PI_OFFLINE'] == '1'
        return real_popen([sys.executable, '-c', 'import time; time.sleep(60)'], **kwargs)
    session.subprocess.Popen = fake_pi
    session.time.time = lambda: real_time() + 20
    assert session.run_pi('b'*32, 'a'*64, []) == 129
    assert session.session_path('b'*32).with_suffix('.done').exists()
    settings = json.loads((session.STATE_ROOT / ('a'*64) / 'settings.json').read_text())
    assert settings['compaction']['reserveTokens'] == 2048
    assert not session.children(__import__('os').getpid())
'''
        result = subprocess.run([sys.executable, '-c', code, str(source.parent)],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reaps_detached_descendants(self):
        # Run the subreaper in a child so tests do not adopt each other's children.
        code = '''
import ctypes, os, subprocess, sys, time
sys.path.insert(0, sys.argv[1])
import session
assert ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) == 0
child = subprocess.Popen([sys.executable, '-c',
    'import subprocess,sys; subprocess.Popen([sys.executable,"-c","import time; time.sleep(60)"], start_new_session=True)'])
child.wait()
time.sleep(0.1)
assert session.children(os.getpid())
session.cleanup()
assert not session.children(os.getpid())
'''
        result = subprocess.run([sys.executable, '-c', code, str(source.parent)],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
