#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import test from "node:test";

const scriptsDir = path.dirname(new URL(import.meta.url).pathname);
const requestScript = path.join(scriptsDir, "request-host-memory-guardian.sh");
const readScript = path.join(scriptsDir, "read-host-memory-guardian-result.sh");
const processScript = path.join(scriptsDir, "process-host-memory-guardian-request.sh");
const installScript = path.join(scriptsDir, "install-host-memory-guardian-bridge.sh");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-memory-guardian-request-"));
  const trigger = path.join(root, "trigger");
  fs.mkdirSync(trigger);
  return { root, trigger };
}

test("request bridge accepts one request and coalesces overlap", () => {
  const { root, trigger } = fixture();
  const env = { ...process.env, HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger };
  const first = spawnSync(requestScript, [], { encoding: "utf8", env });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /status=accepted/);
  assert.ok(fs.existsSync(path.join(trigger, "requested")));

  const second = spawnSync(requestScript, [], { encoding: "utf8", env });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /status=coalesced/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("request bridge recovers an orphaned lock but preserves a recent lock", () => {
  const { root, trigger } = fixture();
  const lock = path.join(trigger, "request.lock");
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const env = {
    ...process.env,
    HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger,
    HOST_MEMORY_GUARDIAN_STALE_LOCK_SECONDS: "120",
  };
  const recovered = spawnSync(requestScript, [], { encoding: "utf8", env });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.match(recovered.stdout, /status=accepted/);
  assert.match(recovered.stdout, /lock_recovered=true/);
  assert.ok(fs.existsSync(path.join(trigger, "requested")));
  assert.ok(!fs.existsSync(lock));

  fs.rmSync(path.join(trigger, "requested"));
  fs.mkdirSync(lock);
  const coalesced = spawnSync(requestScript, [], { encoding: "utf8", env });
  assert.equal(coalesced.status, 0, coalesced.stderr);
  assert.match(coalesced.stdout, /status=coalesced/);
  assert.ok(fs.existsSync(lock));
  fs.rmSync(root, { recursive: true, force: true });
});

test("host worker publishes only the guardian's sanitized result", () => {
  const { root, trigger } = fixture();
  const guardian = path.join(root, "guardian.mjs");
  fs.writeFileSync(
    guardian,
    "console.log('memory-guardian status=healthy available_mib=4096 available_percent=50.0 candidate_pid=none candidate_mib=0 terminated=0');\n",
  );
  fs.writeFileSync(path.join(trigger, "requested"), "request-1\n");
  const env = {
    ...process.env,
    HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger,
    HOST_MEMORY_GUARDIAN_SCRIPT: guardian,
    HOST_MEMORY_GUARDIAN_STATE_FILE: path.join(trigger, "state.json"),
  };
  const processed = spawnSync(processScript, [], { encoding: "utf8", env });
  assert.equal(processed.status, 0, processed.stderr);
  assert.match(processed.stdout, /^guardian checked_at=\S+Z status=healthy .*exit_code=0\n$/);
  assert.ok(!fs.existsSync(path.join(trigger, "processing")));
  const result = fs.readFileSync(path.join(trigger, "result"), "utf8");
  assert.match(result, /^host-memory-guardian status=healthy /);
  assert.match(result, /request_id=request-1/);

  const read = spawnSync(readScript, [], { encoding: "utf8", env });
  assert.equal(read.status, 0, read.stderr);
  assert.equal(read.stdout, result);
  fs.rmSync(root, { recursive: true, force: true });
});

test("host worker reports failure without retaining a processing marker", () => {
  const { root, trigger } = fixture();
  const guardian = path.join(root, "guardian.mjs");
  fs.writeFileSync(guardian, "console.error('unsafe failure detail'); process.exit(1);\n");
  fs.writeFileSync(path.join(trigger, "requested"), "request-2\n");
  const env = {
    ...process.env,
    HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger,
    HOST_MEMORY_GUARDIAN_SCRIPT: guardian,
  };
  const processed = spawnSync(processScript, [], { encoding: "utf8", env });
  assert.equal(processed.status, 1);
  assert.ok(!fs.existsSync(path.join(trigger, "processing")));
  assert.match(fs.readFileSync(path.join(trigger, "result"), "utf8"), /status=failed/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("host worker rejects a non-absolute Node.js runtime", () => {
  const { root, trigger } = fixture();
  const guardian = path.join(root, "guardian.mjs");
  fs.writeFileSync(guardian, "console.log('memory-guardian status=healthy');\n");
  fs.writeFileSync(path.join(trigger, "requested"), "request-3\n");
  const env = {
    ...process.env,
    HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger,
    HOST_MEMORY_GUARDIAN_SCRIPT: guardian,
    HOST_MEMORY_GUARDIAN_NODE_BIN: "node",
  };

  const processed = spawnSync(processScript, [], { encoding: "utf8", env });
  assert.equal(processed.status, 69);
  assert.match(processed.stderr, /runtime is unavailable/);
  assert.ok(fs.existsSync(path.join(trigger, "requested")));
  fs.rmSync(root, { recursive: true, force: true });
});

test("cron installer is idempotent and keeps the worker unprivileged", () => {
  const { root, trigger } = fixture();
  const bin = path.join(root, "bin");
  const crontabState = path.join(root, "crontab");
  fs.mkdirSync(bin);
  fs.writeFileSync(crontabState, "15 3 * * * /existing/job\n");
  fs.writeFileSync(
    path.join(bin, "crontab"),
    "#!/bin/sh\nif [ \"${1:-}\" = \"-l\" ]; then cat \"$FAKE_CRONTAB_STATE\"; else cp \"$1\" \"$FAKE_CRONTAB_STATE\"; fi\n",
  );
  fs.chmodSync(path.join(bin, "crontab"), 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_CRONTAB_STATE: crontabState,
    HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const installed = spawnSync(installScript, [], { encoding: "utf8", env });
    assert.equal(installed.status, 0, installed.stderr);
  }
  const contents = fs.readFileSync(crontabState, "utf8");
  assert.equal((contents.match(/BEGIN Smart home Node-RED host memory guardian/g) ?? []).length, 1);
  assert.match(contents, /process-host-memory-guardian-request\.sh/);
  assert.match(contents, /flock -n/);
  assert.doesNotMatch(contents, /sudo|root/);
  fs.rmSync(root, { recursive: true, force: true });
});


test("interrupted request exits without acknowledgement or pending marker and releases its lock", async () => {
  const { root, trigger } = fixture();
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  // Hold the helper inside date after acquiring the lock; no production state.
  fs.writeFileSync(path.join(bin, "date"), '#!/bin/sh\nprintf ready > "$HOST_MEMORY_GUARDIAN_TRIGGER_DIR/ready"\nsleep 0.3\nexec /bin/date "$@"\n', { mode: 0o755 });
  let child;
  try {
    child = spawn("/bin/bash", ["-c", 'exec "$1"', "guardian-test", requestScript], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    const completed = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal }));
    });
    const deadline = Date.now() + 2000;
    while (!fs.existsSync(path.join(trigger, "ready")) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fs.existsSync(path.join(trigger, "ready")), "helper reached locked phase");
    assert.equal(child.kill("SIGTERM"), true);
    const result = await completed;
    assert.equal(result.code, 143);
    assert.equal(output, "", "interrupted request cannot publish accepted");
    assert.equal(fs.existsSync(path.join(trigger, "requested")), false);
    assert.equal(fs.existsSync(path.join(trigger, "request.lock")), false);
  } finally {
    if (child?.exitCode === null) child.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("terminal results are retained in a bounded history that a later run cannot erase", () => {
  const { root, trigger } = fixture();
  const guardian = path.join(root, "guardian.mjs");
  const env = {
    ...process.env,
    HOST_MEMORY_GUARDIAN_TRIGGER_DIR: trigger,
    HOST_MEMORY_GUARDIAN_SCRIPT: guardian,
    HOST_MEMORY_GUARDIAN_STATE_FILE: path.join(trigger, "state.json"),
    HOST_MEMORY_GUARDIAN_HISTORY_LIMIT: "3",
  };
  const run = (id, body) => {
    fs.writeFileSync(guardian, body);
    fs.writeFileSync(path.join(trigger, "requested"), `${id}\n`);
    return spawnSync(processScript, [], { encoding: "utf8", env }).status;
  };
  const healthy = "console.log('memory-guardian status=healthy available_mib=4096 terminated=0');\n";
  assert.equal(run("request-a", "console.error('private failure detail'); process.exit(143);\n"), 1);
  assert.equal(run("request-b", healthy), 0);
  // The single slot now shows only the success; the failure survives in history.
  assert.match(fs.readFileSync(path.join(trigger, "result"), "utf8"), /status=healthy .*request_id=request-b/);
  let history = fs.readFileSync(path.join(trigger, "result-history.log"), "utf8").trim().split("\n");
  assert.equal(history.length, 2);
  assert.match(history[0], /^host-memory-guardian status=failed request_id=request-a checked_at=\S+ reason=\S+ exit_code=143$/);
  assert.match(history[1], /^host-memory-guardian status=healthy .*request_id=request-b checked_at=\S+ exit_code=0$/);
  assert.ok(history.every((line) => !line.includes("status=running")), "only terminal results are retained");

  assert.equal(run("request-c", healthy), 0);
  assert.equal(run("request-d", healthy), 0);
  history = fs.readFileSync(path.join(trigger, "result-history.log"), "utf8").trim().split("\n");
  assert.deepEqual(history.map((line) => line.match(/request_id=(\S+)/)[1]), ["request-b", "request-c", "request-d"]);
  assert.equal(fs.readdirSync(trigger).filter((name) => name.startsWith("result-history.") && name !== "result-history.log").length, 0);

  // The lowest point of each day survives the bounded rolling history.
  const minimum = () => fs.readFileSync(path.join(trigger, "daily-minimum.log"), "utf8").trim().split("\n");
  assert.equal(minimum().length, 1);
  assert.match(minimum()[0], /^\d{4}-\d\d-\d\d 4096 host-memory-guardian status=healthy .*request_id=request-b /);
  assert.equal(run("request-low", "console.log('memory-guardian status=healthy available_mib=1500 terminated=0');\n"), 0);
  assert.equal(run("request-high", "console.log('memory-guardian status=healthy available_mib=5000 terminated=0');\n"), 0);
  assert.equal(minimum().length, 1);
  assert.match(minimum()[0], / 1500 .*request_id=request-low /);

  // Slow readings are counted per day; healthy readings never write the trend file.
  const storage = path.join(trigger, "daily-storage.log");
  assert.ok(!fs.existsSync(storage), "healthy readings add no writes");
  const sd = "aaaaaaaaaaaaaaaa";
  const usb = "bbbbbbbbbbbbbbbb";
  const reading = (writeMs, blocked, period = sd) => `console.log('memory-guardian status=healthy available_mib=4096 terminated=0 sd_write_ms=${writeMs} blocked_tasks=${blocked} storage_baseline=continuous storage_period=${period}');\n`;
  const old = `${new Date().toISOString().slice(0, 10)} slow=20 stalls=8 worst_write_ms=9000 worst_blocked=20`;
  fs.writeFileSync(storage, `${old}\n`);
  assert.equal(run("request-slow-1", reading(1500, 2)), 0);
  assert.equal(run("request-fast", reading(20, 0)), 0);
  assert.equal(run("request-slow-2", reading(300, 9)), 0);
  let days = fs.readFileSync(storage, "utf8").trim().split("\n");
  assert.equal(days.length, 2);
  assert.equal(days[0], old, "historic total is preserved even on the same UTC day");
  assert.match(days[1], /^\d{4}-\d\d-\d\d slow=2 stalls=0 worst_write_ms=1500 worst_blocked=9 period=aaaaaaaaaaaaaaaa first_at=\S+ last_at=\S+$/);
  // A slow reading after a gap of more than 180 s counts as a stall.
  const lines = fs.readFileSync(path.join(trigger, "result-history.log"), "utf8").trim().split("\n");
  const last = lines.at(-1).replace(/checked_at=\S+/, `checked_at=${new Date(Date.now() - 600000).toISOString().replace(/\.\d+Z$/, "Z")}`);
  fs.writeFileSync(path.join(trigger, "result-history.log"), `${[...lines.slice(0, -1), last].join("\n")}\n`);
  assert.equal(run("request-stall", reading(2500, 1)), 0);
  days = fs.readFileSync(storage, "utf8").trim().split("\n");
  assert.match(days[1], / slow=3 stalls=1 worst_write_ms=2500 worst_blocked=9 period=aaaaaaaaaaaaaaaa /);
  const beforeSwap = fs.readFileSync(path.join(trigger, "result-history.log"), "utf8").trim().split("\n");
  beforeSwap[beforeSwap.length - 1] = beforeSwap.at(-1).replace(/checked_at=\S+/, `checked_at=${new Date(Date.now() - 600000).toISOString().replace(/\.\d+Z$/, "Z")}`);
  fs.writeFileSync(path.join(trigger, "result-history.log"), `${beforeSwap.join("\n")}\n`);
  assert.equal(run("request-new-root", reading(800, 1, usb)), 0);
  days = fs.readFileSync(storage, "utf8").trim().split("\n");
  assert.equal(days.length, 3);
  assert.match(days[2], / slow=1 stalls=0 worst_write_ms=800 worst_blocked=1 period=bbbbbbbbbbbbbbbb /);

  // A history that cannot be written never changes the reported outcome.
  fs.rmSync(path.join(trigger, "result-history.log"));
  fs.mkdirSync(path.join(trigger, "result-history.log"));
  assert.equal(run("request-e", healthy), 0);
  assert.match(fs.readFileSync(path.join(trigger, "result"), "utf8"), /request_id=request-e/);
  fs.rmSync(root, { recursive: true, force: true });
});
