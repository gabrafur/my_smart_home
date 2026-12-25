"""Profile selection for local Codex development batches.

The caller owns the authenticated RPC transport and the trusted project path.
This module neither grants access nor replaces protected review or admission.
"""

import re
from typing import NamedTuple


class ProfileError(RuntimeError):
    """Stop before inference if the requested profile cannot be verified."""


class Profile(NamedTuple):
    model: str
    effort: str

    def settings(self):
        return {"model": self.model, "config": {"model_reasoning_effort": self.effort}}


# Advisory compatibility with the documented workstation read test. This
# neither sets its policy nor attests reviewer identity or grant validity.
FLOW_PROFILES = (Profile("gpt-6.2-sol", "high"), Profile("gpt-6.3-astra", "medium"))

PROFILES = {
    "simple": ("luna", "low"),
    "verify": ("luna", "low"),
    "batch": ("terra", "medium"),
    "review": ("terra", "medium"),
    "complex": ("sol", "high"),
}
MODEL = re.compile(r"gpt-(\d+(?:\.\d+)?)-(luna|terra|sol|astra)")


class BatchLauncher:
    def __init__(self, call, cwd):
        self.call = call
        self.cwd = cwd

    def _catalog(self):
        models = {}
        cursors = set()
        params = {"limit": 100, "includeHidden": False}
        while True:
            page = self.call("model/list", params)
            for row in page["data"]:
                name = row.get("model", "")
                match = MODEL.fullmatch(name)
                if (not match or row.get("hidden") is not False
                        or row.get("deprecated") or row.get("discontinued")):
                    continue
                if name in models:
                    raise ProfileError("duplicate_model")
                version = tuple(map(int, match[1].split(".")))
                levels = {item["reasoningEffort"] for item in row["supportedReasoningEfforts"]}
                models[name] = (match[2], version, levels)
            cursor = page.get("nextCursor")
            if cursor is None:
                return models
            if not isinstance(cursor, str) or not cursor or cursor in cursors or len(cursors) >= 10:
                raise ProfileError("invalid_model_page")
            cursors.add(cursor)
            params = {**params, "cursor": cursor}

    def bound(self, thread_id):
        thread = self.call("thread/read", {"threadId": thread_id, "includeTurns": False})["thread"]
        if (thread.get("id") != thread_id or thread.get("cwd") != self.cwd
                or thread.get("modelProvider") != "openai"):
            raise ProfileError("wrong_thread_or_project")
        profile = Profile(thread.get("model"), thread.get("reasoningEffort"))
        if not all(profile):
            raise ProfileError("missing_bound_profile")
        return profile

    def _available(self, thread_id):
        profile = self.bound(thread_id)
        models = self._catalog()
        if profile.model not in models or profile.effort not in models[profile.model][2]:
            raise ProfileError("bound_profile_unavailable")
        return profile

    def select(self, options):
        if len(options) == 2 and options[0] == "--match" and options[1]:
            return self._available(options[1])
        role = options[0] if options else "batch"
        if len(options) > 1 or role not in PROFILES:
            raise ProfileError("use simple, verify, batch, review, complex or --match AUTHOR_ID")
        family, effort = PROFILES[role]
        choices = [(version, name) for name, (tier, version, levels) in self._catalog().items()
                   if tier == family and effort in levels]
        if not choices:
            raise ProfileError("profile_unavailable")
        return Profile(max(choices)[1], effort)

    def _verified(self, reply, profile, thread_id=None):
        thread = reply["thread"]
        if (not thread.get("id") or (thread_id is not None and thread["id"] != thread_id)
                or thread.get("cwd") != self.cwd or reply.get("modelProvider") != "openai"
                or reply.get("model") != profile.model or reply.get("reasoningEffort") != profile.effort
                or thread.get("model", profile.model) != profile.model
                or thread.get("reasoningEffort", profile.effort) != profile.effort):
            raise ProfileError("profile_mismatch_before_inference", thread.get("id"))
        return thread

    def start_flow(self, name, check_pair):
        """Opt-in development path. Caller owns the actual protected pair probe."""
        profile = FLOW_PROFILES[0]
        models = self._catalog()
        if profile.model not in models or profile.effort not in models[profile.model][2]:
            raise ProfileError("flow_profile_unavailable")
        if not callable(check_pair) or check_pair(profile.model, profile.effort) is not True:
            raise ProfileError("review_pair_unconfirmed")
        return self._start(name, profile)

    def start(self, name, options):
        return self._start(name, self.select(options))

    def _start(self, name, profile):
        reply = self.call("thread/start", {"cwd": self.cwd, "ephemeral": False, **profile.settings()})
        thread = self._verified(reply, profile)
        thread_id = thread["id"]
        self.call("thread/name/set", {"threadId": thread_id, "name": name})
        if self.bound(thread_id) != profile:
            raise ProfileError("profile_changed_after_naming", thread_id)
        return thread_id, thread.get("path"), profile.model, profile.effort

    def resume(self, thread_id, *, keep_protected=False):
        profile = self._available(thread_id)
        if profile.model.endswith("-astra") and not keep_protected:
            raise ProfileError("Astra requires explicit continuation of an existing protected review")
        reply = self.call("thread/resume", {"threadId": thread_id, **profile.settings()})
        self._verified(reply, profile, thread_id)
        return profile

    def turn(self, thread_id, text, *, keep_protected=False):
        profile = self.resume(thread_id, keep_protected=keep_protected)
        result = self.call("turn/start", {
            "threadId": thread_id, "model": profile.model, "effort": profile.effort,
            "input": [{"type": "text", "text": text}],
        })
        return result["turn"]["id"]
