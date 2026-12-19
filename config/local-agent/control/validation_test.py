import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from validation import GrantError, canonical_project


class ValidationTest(unittest.TestCase):
    def test_allows_owned_descendant_and_canonicalizes(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            project = Path(root, "project")
            project.mkdir()
            resolved, _gid = canonical_project(str(project / ".." / "project"), [root], os.getuid())
            self.assertEqual(resolved, str(project.resolve()))

    def test_rejects_escape_non_directory_and_wrong_owner(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as outside:
            with self.assertRaises(GrantError):
                canonical_project(outside, [root], os.getuid())
            file = Path(root, "file")
            file.write_text("x")
            with self.assertRaises(GrantError):
                canonical_project(str(file), [root], os.getuid())
            project = Path(root, "project")
            project.mkdir()
            with patch("validation.os.stat") as stat:
                stat.return_value.st_uid = os.getuid() + 1
                stat.return_value.st_gid = os.getgid()
                with self.assertRaises(GrantError):
                    canonical_project(str(project), [root], os.getuid())

    def test_rejects_symlink_escape(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as outside:
            Path(root, "link").symlink_to(outside)
            with self.assertRaises(GrantError):
                canonical_project(str(Path(root, "link")), [root], os.getuid())


if __name__ == "__main__":
    unittest.main()
