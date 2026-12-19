import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('exec_helper', Path(__file__).with_name('exec.py'))
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class ExecTest(unittest.TestCase):
    def test_cli_boundary(self):
        self.assertEqual(helper.parse_args(['--project', '/a b', '--', '-c', '$(touch /host)']),
                         ('/a b', ['-c', '$(touch /host)']))
        with self.assertRaises(SystemExit):
            helper.parse_args(['--unknown'])

    def test_exec_arguments_cannot_be_host_shell_commands(self):
        workspace = helper.control.workspace_id('/a')
        grant = {'hostPath': '/a', 'workspaceId': workspace, 'containerPath': f'/work/projects/{workspace}'}
        with patch.dict(os.environ, {'TERM': 'xterm', 'COLORTERM': 'truecolor', 'EVIL': 'secret'}, clear=True):
            argv = helper.exec_argv('a'*64, grant, 'b'*32, ['--', '; touch /host'])
        self.assertEqual(argv[-2:], ['--', '; touch /host'])
        self.assertIn('65532:977', argv)
        self.assertIn(f'/work/projects/{workspace}', argv)
        self.assertNotIn('EVIL', ' '.join(argv))
        self.assertNotIn('sh', argv)
        with self.assertRaises(helper.GrantError):
            helper.exec_argv('a'*64, dict(grant, containerPath='/etc'), 'b'*32, [])

    def test_malformed_container_id(self):
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / 'id'
            file.write_text('bad --privileged')
            with patch.object(helper, 'CIDFILE', file), patch.object(helper, 'command') as command:
                with self.assertRaises(helper.GrantError):
                    helper.container_id()
                command.assert_not_called()

    def test_wrong_container_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            file = Path(temporary) / 'id'
            file.write_text('a'*64)
            with patch.object(helper, 'CIDFILE', file), patch.object(helper, 'command') as command:
                command.return_value.stdout = '[{"Id":"' + 'a'*64 + '","Name":"other","State":{"Running":true}}]'
                with self.assertRaises(helper.GrantError):
                    helper.container_id()

    def test_readiness_timeout_and_stopped_container(self):
        with patch.object(helper.lifecycle, 'running_ids', return_value={'a'*64}), \
             patch.object(helper, 'command') as command, patch.object(helper.time, 'sleep'):
            command.return_value.returncode = 1
            with self.assertRaisesRegex(helper.GrantError, 'timed out'):
                helper.ready('a'*64)
        with patch.object(helper.lifecycle, 'running_ids', return_value=set()):
            with self.assertRaisesRegex(helper.GrantError, 'stopped'):
                helper.ready('a'*64)


if __name__ == '__main__':
    unittest.main()
