"""Exercise the exact commit proof and dispatch guards without any network or push."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import hosted as h

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/nightly-image-publication.yml"


class Hosted(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        env = patch.dict(os.environ, {"PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1",
                                      "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_ALLOW_PROTOCOL": ""}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        h.git("init", "--initial-branch=main", "--template=")
        h.git("config", "user.name", "Test")
        h.git("config", "user.email", "test@example.invalid")
        h.git("config", "core.hooksPath", ".githooks")
        Path(".githooks").mkdir()
        for name in ("pre-push", "commit-msg"):
            hook = Path(".githooks") / name
            hook.write_text("#!/bin/sh\nexit 0\n")
            hook.chmod(0o755)
        Path(h.DEMO).parent.mkdir(parents=True)
        Path(h.VERSION).parent.mkdir()
        self.compose = ("services:\n  homeassistant:\n    image: ghcr.io/home-assistant/home-assistant@sha256:"
                        + "1"*64 + "\n  mosquitto:\n    image: eclipse-mosquitto@sha256:" + "2"*64 + "\n")
        for name in (h.REAL, h.DEMO):
            Path(name).write_text(self.compose)
        Path(h.VERSION).write_text("2026.1.1")
        h.git("add", ".githooks", h.REAL, h.DEMO, h.VERSION)
        h.git("commit", "-m", "base")
        base = h.git("rev-parse", "HEAD")
        self.q = dict(v=1, id="20260101T040000Z-42", base=base, time=1767240000,
                      scope="home-assistant-core", version="2026.1.2",
                      images=[dict(service="homeassistant", digest="3"*64)])
        self.candidate()

    def candidate(self, containers=False, extra=False):
        text = self.compose.replace(("2" if containers else "1")*64, "3"*64)
        for name in (h.REAL, h.DEMO):
            Path(name).write_text(text)
        if not containers:
            Path(h.VERSION).write_text(self.q["version"])
        if extra:
            Path("extra").write_text("out of scope")
            h.git("add", "extra")
        h.git("add", h.REAL, h.DEMO, h.VERSION)
        self.q["tree"] = h.git("write-tree")
        env = dict(os.environ, GIT_AUTHOR_DATE="1767240000 +0000", GIT_COMMITTER_DATE="1767240000 +0000")
        self.q["sha"] = h.git("commit-tree", self.q["tree"], "-p", self.q["base"],
                              "-m", h.MESSAGE, env=env)
        h.git("restore", "--source=HEAD", "--staged", "--worktree", ".")

    def prepare(self, **overrides):
        env = dict(IMAGE_PROPOSAL=json.dumps(self.q), IMAGE_NAME="Test", IMAGE_EMAIL="test@example.invalid",
                   GITHUB_REF=h.MAIN, GITHUB_SHA=self.q["base"], GITHUB_REPOSITORY="example/project")
        env.update(overrides)
        with patch.dict(os.environ, env), patch.object(h, "verify_remote") as verify:
            h.prepare()
            self.assertEqual(verify.call_count, 2)
        self.assertEqual(h.git("rev-parse", "HEAD"), self.q["sha"])

    def test_core(self):
        self.prepare()

    def test_container(self):
        self.q.update(scope="containers", version=None, images=[dict(service="mosquitto", digest="3"*64)])
        self.candidate(containers=True)
        self.prepare()

    def test_extra_path(self):
        self.candidate(extra=True)
        with self.assertRaises(ValueError):
            self.prepare()

    def test_wrong_identity(self):
        with self.assertRaises(ValueError):
            self.prepare(IMAGE_NAME="Other")

    def test_wrong_dispatch(self):
        for change in (dict(GITHUB_REF="refs/heads/other"), dict(GITHUB_SHA="a"*40),
                       dict(IMAGE_PROPOSAL="x"*4097), dict(IMAGE_PROPOSAL='{"v":1,"v":2}'),
                       dict(IMAGE_NAME="")):
            with self.assertRaises(ValueError):
                self.prepare(**change)

    def test_wrong_tree(self):
        with self.assertRaises(ValueError):
            self.prepare(IMAGE_PROPOSAL=json.dumps(dict(self.q, tree="b"*40)))

    def test_unapproved_source(self):
        for change in (dict(path="other"), dict(scope="daily"), dict(v=True),
                       dict(images=[dict(service="unknown", digest="1"*64)]),
                       dict(scope="containers", version=None, images=[dict(service="nodered", digest="1"*64)]),
                       dict(images=self.q["images"]*2), dict(version="not-a-version")):
            with self.subTest(change=change), self.assertRaises((ValueError, subprocess.CalledProcessError)):
                self.prepare(IMAGE_PROPOSAL=json.dumps(dict(self.q, **change)))

    def test_remote_checks(self):
        url = "https://github.com/example/project"
        for fetch, push, sha in ((url+"2", url, "a"), (url, url+"2", "a"), (url, url, "b")):
            with patch.object(h, "git", side_effect=[fetch, push, sha+"\t"+h.MAIN]), self.assertRaises(ValueError):
                h.verify_remote("a", "example/project")

    def test_enrollment(self):
        text = WORKFLOW.read_text()
        gate = text.split("        run: |\n", 1)[1].split("\n\n", 1)[0]
        env = dict(GITHUB_REF=h.MAIN, GITHUB_ACTOR="operator", INITIATOR="operator",
                   GITHUB_RUN_ATTEMPT="1", ACTOR="operator", MODE="check")
        for change, ok in [({}, True), (dict(MODE="publish"), False),
                           (dict(GITHUB_RUN_ATTEMPT="2"), False), (dict(GITHUB_REF="other"), False),
                           (dict(INITIATOR="other"), False), (dict(ACTOR=""), False)]:
            result = subprocess.run(["/bin/bash", "-c", gate], env=dict(env, **change))
            self.assertEqual(result.returncode == 0, ok)
        self.assertIn("options: [check]", text)
        self.assertNotIn("contents: write", text)
        self.assertNotIn("git-publication-evidence.py publish", text)
        self.assertIn("persist-credentials: false", text)


if __name__ == "__main__":
    unittest.main()
