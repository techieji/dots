import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import index
import lifecycle
from validation import GrantError


class MountProjectTest(unittest.TestCase):
    def test_maps_host_ids_without_chown(self):
        calls = []
        def record(argv, check=True, pass_fds=()):
            calls.append((argv, pass_fds))
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'source'
            source.mkdir()
            with patch.object(index, 'TARGET', Path(temporary) / 'targets'), \
                 patch.object(index, 'EXPECTED_UID', os.getuid()), \
                 patch.object(index, 'ALLOWED_ROOTS', [temporary]), \
                 patch.object(index, 'run', side_effect=record):
                target = index.target_for(str(source))
                index.mount_project(str(source), os.getgid())
            argv, fds = calls[0]
            self.assertEqual(argv[:7], ['mount', '--bind', '--no-canonicalize', '--map-users', f'{os.getuid()}:65532:1',
                                        '--map-groups', f'{os.getgid()}:977:1'])
            self.assertEqual(argv[7], f'/proc/self/fd/{fds[0]}')
            self.assertEqual(argv[8], str(target))
            self.assertEqual(calls[1][0], ['mount', '-o', 'remount,bind,rw,nodev,nosuid', str(target)])

    def test_workspace_ids_are_stable_and_distinct(self):
        self.assertEqual(index.workspace_id('/a'), index.workspace_id('/a'))
        self.assertNotEqual(index.workspace_id('/a'), index.workspace_id('/b'))
        self.assertRegex(index.workspace_id('/a'), r'^[a-f0-9]{64}$')

    def test_legacy_grant_fails_closed(self):
        with patch.object(index, 'canonical_project', return_value=('/a', 100)), \
             patch.object(index, 'read_state', return_value={'hostPath': '/a'}):
            with self.assertRaisesRegex(GrantError, 'legacy'):
                index.grant('/a', reserved=True)


class ReservationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.lock = patch.object(lifecycle, 'LOCK_PATH', Path(self.temp.name) / 'lock')
        self.marker = patch.object(lifecycle, 'MARKER_PATH', Path(self.temp.name) / 'marker')
        self.lock.start()
        self.marker.start()
        self.addCleanup(self.lock.stop)
        self.addCleanup(self.marker.stop)

    def test_exclusive_and_released_after_error(self):
        with self.assertRaises(RuntimeError):
            with lifecycle.reservation():
                with self.assertRaisesRegex(GrantError, 'active'):
                    with lifecycle.reservation():
                        self.fail('second reservation acquired')
                raise RuntimeError()
        with lifecycle.reservation():
            pass

    def test_uncertain_live_session_blocks_grant_switch(self):
        lifecycle.MARKER_PATH.write_text('{"containerId":"' + 'a'*64 + '","token":"' + 'b'*32 + '"}')
        with patch.object(lifecycle, 'running_ids', return_value={'a'*64}), \
             patch.object(lifecycle.subprocess, 'run') as run:
            run.return_value.returncode = 1
            with self.assertRaises(GrantError):
                with lifecycle.reservation():
                    pass
        self.assertTrue(lifecycle.MARKER_PATH.exists())

    def test_stopped_container_releases_stale_marker(self):
        lifecycle.MARKER_PATH.write_text('{"containerId":"' + 'a'*64 + '"}')
        with patch.object(lifecycle, 'running_ids', return_value=set()):
            with lifecycle.reservation():
                pass
        self.assertFalse(lifecycle.MARKER_PATH.exists())

    def test_confirmed_cleanup_releases_marker(self):
        lifecycle.MARKER_PATH.write_text('{"containerId":"' + 'a'*64 + '","token":"' + 'b'*32 + '"}')
        with patch.object(lifecycle, 'running_ids', return_value={'a'*64}), \
             patch.object(lifecycle.subprocess, 'run') as run:
            run.return_value.returncode = 0
            with lifecycle.reservation():
                pass
        self.assertFalse(lifecycle.MARKER_PATH.exists())

    def test_unsafe_control_directory_rejected(self):
        Path(self.temp.name).chmod(0o770)
        with self.assertRaisesRegex(GrantError, 'unsafe'):
            with lifecycle.reservation():
                pass

    def test_bad_marker_fails_closed(self):
        lifecycle.MARKER_PATH.write_text('{}')
        with self.assertRaises(GrantError):
            with lifecycle.reservation():
                pass


if __name__ == '__main__':
    unittest.main()
