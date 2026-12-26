"""Build a single exact main child from a closed set of image metadata on CI."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

RENDER = Path(__file__).resolve().with_name("render.mjs")
REAL = "docker-compose.yml"
DEMO = "demo/stack/compose.yml"
VERSION = "homeassistant/.HA_VERSION"
MAIN = "refs/heads/main"
MESSAGE = "chore: create automated smart home backup"


def require(valid):
    if not valid:
        raise ValueError("invalid evidence")


def fields(value, names):
    require(type(value) is dict and set(value) == set(names.split()))


def decode(raw):
    def unique(items):
        result = dict(items)
        require(len(result) == len(items))
        return result
    return json.loads(raw.decode("utf8"), object_pairs_hook=unique)


def validate(q):
    fields(q, "v id scope base sha tree time version images")
    require(type(q["v"]) is int and q["v"] == 1)
    require(re.fullmatch("[0-9]{8}T[0-9]{6}Z-[0-9]{1,20}", q["id"]))
    time.strptime(q["id"].split("-")[0], "%Y%m%dT%H%M%SZ")
    for key in ("base", "tree", "sha"):
        require(re.fullmatch("[a-f0-9]{40}", q[key]))
    require(q["base"] != q["sha"] and type(q["time"]) is int and 0 < q["time"] < 10**10)
    require(q["scope"] in ("home-assistant-core", "containers"))
    if q["scope"] == "home-assistant-core":
        require(re.fullmatch(r"20[0-9]{2}\.(?:[1-9]|1[0-2])\.(?:0|[1-9][0-9]*)", q["version"]))
    else:
        require(q["version"] is None)
    require(type(q["images"]) is list and 1 <= len(q["images"]) <= 6)
    for item in q["images"]:
        fields(item, "service digest")
        require(re.fullmatch("[a-z_0-9]{1,32}", item["service"]))
        require(re.fullmatch("[a-f0-9]{64}", item["digest"]))


def run(args, data=b"", env=None):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          check=True, timeout=60, env=env).stdout


def git(*args, **options):
    return run(["git", *args], **options).decode().strip()


def verify_checkout(expected):
    require(git("symbolic-ref", "HEAD") == MAIN)
    require(git("rev-parse", "HEAD") == expected)
    require(not git("status", "--porcelain", "--untracked-files=all"))
    require(git("config", "--get", "core.hooksPath") == ".githooks")
    for hook in ("pre-push", "commit-msg"):
        require(os.access(Path(".githooks") / hook, os.X_OK))


def verify_remote(base, repository):
    url = "https://github.com/" + repository
    for args in ([], ["--push"]):
        require(git("remote", "get-url", *args, "--all", "origin") in (url, url + ".git"))
    require(git("ls-remote", "--exit-code", "origin", MAIN) == base + "\t" + MAIN)


def rebuild(q, name, email):
    # Neither the Git identity nor any path or executable comes from the dispatch.
    require(re.fullmatch(r"[^<>\x00-\x1f]{1,128}", name))
    require(re.fullmatch(r"[^<>\s@]+@[^<>\s@]+", email))

    def read(path):
        require(git("ls-tree", q["base"], "--", path).startswith("100644 blob "))
        require(not Path(path).is_symlink() and Path(path).is_file())
        return Path(path).read_bytes().decode()

    payload = dict(scope=q["scope"], images=q["images"], real=read(REAL), demo=read(DEMO))
    real, demo = decode(run(["node", str(RENDER)], json.dumps(payload).encode()))
    updates = {REAL: real, DEMO: demo}
    if q["version"] is not None:
        read(VERSION)
        updates[VERSION] = q["version"]
    for path, content in updates.items():
        Path(path).write_bytes(content.encode())
    git("add", "--", *updates)
    require(git("write-tree") == q["tree"])
    env = dict(os.environ)
    for role in ("AUTHOR", "COMMITTER"):
        env["GIT_" + role + "_NAME"] = name
        env["GIT_" + role + "_EMAIL"] = email
        env["GIT_" + role + "_DATE"] = str(q["time"]) + " +0000"
    git("commit", "-m", MESSAGE, env=env)
    verify_checkout(q["sha"])
    require(git("show", "-s", "--format=%P %T", "HEAD") == q["base"] + " " + q["tree"])


def prepare():
    raw = os.environ.pop("IMAGE_PROPOSAL").encode()
    name = os.environ.pop("IMAGE_NAME")
    email = os.environ.pop("IMAGE_EMAIL")
    require(len(raw) <= 4096)
    q = decode(raw)
    validate(q)
    require(os.environ["GITHUB_REF"] == MAIN and os.environ["GITHUB_SHA"] == q["base"])
    verify_checkout(q["base"])
    verify_remote(q["base"], os.environ["GITHUB_REPOSITORY"])
    rebuild(q, name, email)
    verify_remote(q["base"], os.environ["GITHUB_REPOSITORY"])
    print("Verified image commit " + q["sha"])


if __name__ == "__main__":
    try:
        prepare()
    except Exception:
        sys.exit("Image reconstruction refused. Check enrollment, base, metadata and image scope.")
