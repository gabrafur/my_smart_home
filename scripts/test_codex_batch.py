"""Regression tests for both local launcher entry points, without a server."""

import unittest
from unittest.mock import Mock

from codex_batch import BatchLauncher, ProfileError


def row(model, levels=("low", "medium", "high"), **flags):
    return {"model": model, "hidden": False, "supportedReasoningEfforts": [
        {"reasoningEffort": value} for value in levels
    ], **flags}


class BatchTest(unittest.TestCase):
    def setUp(self):
        self.rows = [row("gpt-9-astra"), row("gpt-8.2-terra"), row("gpt-7-luna"),
                     row("gpt-8-sol"), row("gpt-8.10-terra"), row("gpt-9-terra", ("high",)),
                     row("gpt-10-terra", hidden=True), row("gpt-11-terra", discontinued=True)]
        self.thread = dict(id="a", cwd="/project", modelProvider="openai",
                           model="gpt-9-astra", reasoningEffort="medium")
        self.drift = {}
        self.rpc = Mock(side_effect=self.call)
        self.launcher = BatchLauncher(self.rpc, "/project")

    def call(self, method, args):
        if method == "model/list":
            if "cursor" not in args:
                return {"data": self.rows[:2], "nextCursor": "more"}
            self.assertEqual(args["cursor"], "more")
            return {"data": self.rows[2:]}
        if method == "thread/read":
            return {"thread": self.thread.copy()}
        if method in ("thread/start", "thread/resume"):
            self.thread.update(model=args["model"], reasoningEffort=args["config"]["model_reasoning_effort"])
            return {**self.thread, "thread": self.thread.copy(), **self.drift}
        if method == "thread/name/set":
            return {}
        if method == "turn/start":
            return {"turn": {"id": "turn"}}
        self.fail(method)

    def test_role_resolves_before_creation_and_turn(self):
        for options, model, effort in [
            ([], "gpt-8.10-terra", "medium"), (["batch"], "gpt-8.10-terra", "medium"),
            (["review"], "gpt-8.10-terra", "medium"), (["simple"], "gpt-7-luna", "low"),
            (["verify"], "gpt-7-luna", "low"), (["complex"], "gpt-8-sol", "high"),
        ]:
            with self.subTest(options=options):
                self.assertEqual(self.launcher.start("use Astra", options), ("a", None, model, effort))
                self.assertEqual(self.launcher.turn("a", "use Astra"), "turn")
                self.rpc.assert_called_with("turn/start", {
                    "threadId": "a", "model": model, "effort": effort,
                    "input": [{"type": "text", "text": "use Astra"}]})

    def test_protected_profile_is_exact_and_requires_explicit_continuation(self):
        self.assertEqual(self.launcher.select(["--match", "a"]), ("gpt-9-astra", "medium"))
        with self.assertRaises(ProfileError):
            self.launcher.turn("a", "continue")
        self.assertEqual(self.launcher.turn("a", "continue", keep_protected=True), "turn")
        self.thread["model"] = "gpt-8.2-terra"
        self.assertEqual(self.launcher.select(["--match", "a"]), ("gpt-8.2-terra", "medium"))

    def test_mismatch_stops_before_inference(self):
        self.thread["model"] = "gpt-8-sol"
        for drift in ({"model": "gpt-9-astra"}, {"reasoningEffort": "low"},
                      {"modelProvider": "other"}, {"thread": dict(self.thread, id="other")}):
            self.drift = drift
            with self.assertRaises(ProfileError):
                self.launcher.turn("a", "test")
        self.assertNotIn("turn/start", [c.args[0] for c in self.rpc.call_args_list])

    def test_invalid_binding_or_catalog(self):
        for key, value in (("cwd", "/elsewhere"), ("id", "b"), ("modelProvider", "other"),
                           ("reasoningEffort", None), ("model", "gpt-1-terra")):
            with self.subTest(key=key):
                original = self.thread[key]
                self.thread[key] = value
                with self.assertRaises(ProfileError):
                    self.launcher.select(["--match", "a"])
                self.thread[key] = original
        for options in (["astra"], ["--match"], ["review", "extra"]):
            with self.assertRaises(ProfileError):
                self.launcher.select(options)
        for rows in ([], [row("gpt-7-luna", ("high",))], [row("gpt-7-luna")]*2):
            self.rows = rows
            with self.assertRaises(ProfileError):
                self.launcher.select(["simple"])
        self.rpc.side_effect = lambda *_: {"data": [], "nextCursor": "again"}
        with self.assertRaises(ProfileError):
            self.launcher.select(["simple"])

    def test_flow_preflight_needs_exact_catalog_entry_and_positive_pair_probe(self):
        probe = Mock(return_value=True)
        with self.assertRaisesRegex(ProfileError, "flow_profile_unavailable"):
            self.launcher.start_flow("flow", probe)
        probe.assert_not_called()
        self.rows.append(row("gpt-6.2-sol"))
        for answer in [None, False, 1]:
            probe.return_value = answer
            with self.assertRaisesRegex(ProfileError, "review_pair_unconfirmed"):
                self.launcher.start_flow("flow", probe)
        self.assertNotIn("thread/start", [c.args[0] for c in self.rpc.call_args_list])
        probe.return_value = True
        self.assertEqual(self.launcher.start_flow("flow", probe)[2:], ("gpt-6.2-sol", "high"))
        probe.assert_called_with("gpt-6.2-sol", "high")
        self.drift = {"reasoningEffort": "medium"}
        with self.assertRaises(ProfileError):
            self.launcher.start_flow("flow", probe)

    def test_failed_creation_is_not_replayed(self):
        self.drift = {"model": "gpt-9-astra"}
        with self.assertRaises(ProfileError):
            self.launcher.start("batch", [])
        methods = [c.args[0] for c in self.rpc.call_args_list]
        self.assertEqual(methods.count("thread/start"), 1)
        self.assertNotIn("thread/name/set", methods)
