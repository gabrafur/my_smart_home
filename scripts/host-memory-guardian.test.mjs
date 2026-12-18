#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";

import {
  evaluateSnapshot,
  parseMeminfo,
  parseProcStat,
  parseSshConnection,
  readProcessEntries,
  reclaimTemporaryArtifacts,
  runGuardian,
  sshConnectionState,
  formatResult,
  parseDiskStats,
  storageMetrics,
  storageBaseline,
  storageIdentity,
  storagePeriodKey,
  parseRootMount,
  resolveSystemDisk,
  agentSessionKind,
  evaluateIdleAgentSessions,
  readAgentSessionActivity,
  runIdleAgentSessions,
} from "./host-memory-guardian.mjs";

const MiB = 1024;

function ageTree(root, date = new Date(0)) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) ageTree(target, date);
    if (entry.isSymbolicLink()) fs.lutimesSync(target, date, date);
    else fs.utimesSync(target, date, date);
  }
  fs.utimesSync(root, date, date);
}

function extensionHost({
  pid,
  startTicks,
  connectionState,
  rssKiB = 600 * MiB,
  cpuTicks = 100,
  ageSeconds = 7200,
}) {
  return {
    pid,
    ppid: 1,
    uid: 1001,
    startTicks,
    connectionState,
    rssKiB,
    cpuTicks,
    ageSeconds,
    cmdline: "/home/user/.vscode-server/server/node bootstrap-fork --type=extensionHost --transformURIs",
  };
}

function snapshot({ nowMs = 1_000_000, availableMiB = 1024, processes = [] } = {}) {
  return {
    nowMs,
    totalKiB: 8 * 1024 * MiB,
    availableKiB: availableMiB * MiB,
    selfUid: 1001,
    clockTicks: 100,
    processes,
  };
}

test("parsers reject incomplete host telemetry and preserve process counters", () => {
  assert.deepEqual(
    parseMeminfo("MemTotal:        8192000 kB\nMemAvailable:   1024000 kB\n"),
    { totalKiB: 8_192_000, availableKiB: 1_024_000 },
  );
  assert.throws(() => parseMeminfo("MemTotal: 1 kB\n"), /meminfo_missing/);

  const fields = ["S", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0", "12", "8", "0", "0", "0", "0", "0", "1", "4000"];
  assert.deepEqual(parseProcStat(`42 (extension host) ${fields.join(" ")}`), {
    pid: 42,
    ppid: 1,
    cpuTicks: 20,
    startTicks: 4000,
    state: "S",
  });
});

test("SSH activity is proven by the exact four-tuple", () => {
  const connection = parseSshConnection("100.64.0.5 50123 100.64.0.10 22");
  assert.equal(
    sshConnectionState(connection, "0 0 100.64.0.10:22 100.64.0.5:50123\n"),
    "connected",
  );
  assert.equal(
    sshConnectionState(connection, "0 0 1100.64.0.10:22 1100.64.0.5:50123\n"),
    "disconnected",
  );
  assert.equal(
    sshConnectionState(connection, "0 0 100.64.0.10:220 100.64.0.5:501230\n"),
    "disconnected",
  );
  assert.equal(sshConnectionState(connection, ""), "disconnected");
  assert.equal(sshConnectionState(null, ""), "unknown");
});

test("temporary process scan retries transient failures and still fails closed", () => {
  let calls = 0;
  const waits = [];
  const expected = ["123", "self", "meminfo"];
  const recovered = readProcessEntries("/proc", {
    retryDelayMs: 10,
    readDirectory(root, options) {
      calls += 1;
      assert.equal(root, "/proc");
      assert.equal(options, undefined, "enumeration must not stat entries that can disappear");
      if (calls < 3) {
        const error = new Error("temporarily unavailable");
        error.code = "EAGAIN";
        throw error;
      }
      return expected;
    },
    wait(delayMs) { waits.push(delayMs); },
  });
  assert.equal(recovered, expected);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);

  let permanentCalls = 0;
  assert.throws(() => readProcessEntries("/missing-proc", {
    retryDelayMs: 0,
    readDirectory() {
      permanentCalls += 1;
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    wait() {},
  }), /temporary_process_scan_unavailable_ENOENT/);
  assert.equal(permanentCalls, 1);
});

test("healthy memory and a single active session never arm cleanup", () => {
  const active = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  assert.equal(evaluateSnapshot(snapshot({ availableMiB: 4096, processes: [active] })).decision.status, "healthy");
  assert.equal(evaluateSnapshot(snapshot({ processes: [active] })).decision.status, "pressure_no_safe_duplicate");
});

test("a standalone disconnected session is cleaned even with healthy memory", () => {
  const stale = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "disconnected" });
  const first = evaluateSnapshot(snapshot({ availableMiB: 4096, processes: [stale] }));
  assert.equal(first.decision.status, "candidate_observed");
  assert.equal(first.decision.action, "none");

  const second = evaluateSnapshot(
    snapshot({
      nowMs: 1_060_000,
      availableMiB: 4096,
      processes: [{ ...stale, cpuTicks: 105 }],
    }),
    first.state,
  );
  assert.equal(second.decision.status, "terminate");
  assert.equal(second.decision.candidate.pid, 100);
});

test("ambiguous standalone sessions fail closed without memory pressure", () => {
  const unknown = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "unknown" });
  assert.equal(
    evaluateSnapshot(snapshot({ availableMiB: 4096, processes: [unknown] })).decision.status,
    "healthy",
  );
});

test("two connected sessions and ambiguous connectivity fail closed", () => {
  const oldConnected = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "connected" });
  const newest = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  let result = evaluateSnapshot(snapshot({ processes: [oldConnected, newest] }));
  assert.equal(result.decision.status, "pressure_no_safe_candidate");

  const ambiguous = { ...oldConnected, connectionState: "unknown" };
  result = evaluateSnapshot(snapshot({ processes: [ambiguous, newest] }));
  assert.equal(result.decision.status, "pressure_no_safe_candidate");
});

test("a stale duplicate must remain idle for consecutive observations", () => {
  const old = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "disconnected" });
  const newest = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  const first = evaluateSnapshot(snapshot({ processes: [old, newest] }));
  assert.equal(first.decision.status, "candidate_observed");
  assert.equal(first.decision.action, "none");

  const secondSnapshot = snapshot({
    nowMs: 1_060_000,
    processes: [{ ...old, cpuTicks: 105 }, { ...newest, cpuTicks: 120 }],
  });
  const second = evaluateSnapshot(secondSnapshot, first.state);
  assert.equal(second.decision.status, "terminate");
  assert.equal(second.decision.candidate.pid, 100);
  assert.ok(second.decision.candidate.rssKiB >= 600 * MiB);
});

test("CPU activity, small trees, young sessions, and essential descendants block termination", () => {
  const old = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "disconnected" });
  const newest = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  const first = evaluateSnapshot(snapshot({ processes: [old, newest] }));
  let result = evaluateSnapshot(
    snapshot({ nowMs: 1_060_000, processes: [{ ...old, cpuTicks: 1000 }, newest] }),
    first.state,
  );
  assert.equal(result.decision.status, "candidate_active");

  result = evaluateSnapshot(snapshot({ processes: [{ ...old, rssKiB: 10 * MiB }, newest] }));
  assert.equal(result.decision.status, "pressure_no_safe_candidate");

  result = evaluateSnapshot(snapshot({ processes: [{ ...old, ageSeconds: 60 }, newest] }));
  assert.equal(result.decision.status, "pressure_no_safe_candidate");

  const essentialChild = {
    pid: 101,
    ppid: 100,
    uid: 1001,
    startTicks: 10_100,
    cpuTicks: 0,
    rssKiB: 10 * MiB,
    ageSeconds: 7000,
    connectionState: "unknown",
    cmdline: "/usr/bin/dockerd",
  };
  result = evaluateSnapshot(snapshot({ processes: [old, essentialChild, newest] }));
  assert.equal(result.decision.status, "pressure_no_safe_candidate");
});

test("cooldown prevents serial cleanup actions", () => {
  const old = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "disconnected" });
  const newest = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  const first = evaluateSnapshot(snapshot({ processes: [old, newest] }));
  const prior = { ...first.state, lastActionAt: 1_030_000 };
  const result = evaluateSnapshot(
    snapshot({ nowMs: 1_060_000, processes: [{ ...old, cpuTicks: 101 }, newest] }),
    prior,
  );
  assert.equal(result.decision.status, "pressure_cooldown");
});

test("dry-run reaches the action boundary without sending a signal", () => {
  const old = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "disconnected" });
  const newest = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  const first = evaluateSnapshot(snapshot({ processes: [old, newest] }));
  const ready = snapshot({ nowMs: 1_060_000, processes: [{ ...old, cpuTicks: 101 }, newest] });
  let calls = 0;
  const result = runGuardian({
    snapshot: ready,
    previousState: first.state,
    dryRun: true,
    terminate() { calls += 1; return 1; },
  });
  assert.equal(result.decision.status, "would_terminate");
  assert.equal(result.terminated, 0);
  assert.equal(calls, 0);
});

test("production invokes only the prevalidated candidate once", () => {
  const old = extensionHost({ pid: 100, startTicks: 10_000, connectionState: "disconnected" });
  const newest = extensionHost({ pid: 200, startTicks: 20_000, connectionState: "connected" });
  const first = evaluateSnapshot(snapshot({ processes: [old, newest] }));
  const ready = snapshot({ nowMs: 1_060_000, processes: [{ ...old, cpuTicks: 101 }, newest] });
  const seen = [];
  const result = runGuardian({
    snapshot: ready,
    previousState: first.state,
    terminate(candidate) { seen.push(candidate.pid); return candidate.tree.length; },
  });
  assert.deepEqual(seen, [100]);
  assert.equal(result.decision.status, "terminated");
  assert.equal(result.state.lastActionAt, ready.nowMs);
});

test("temporary cleanup removes only old allowlisted and inactive trees", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-memory-cleanup-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const temporaryRoot = path.join(root, "tmp");
  const procRoot = path.join(root, "proc");
  const prefixFile = path.join(root, "prefixes.txt");
  fs.mkdirSync(temporaryRoot);
  fs.mkdirSync(procRoot);
  fs.writeFileSync(prefixFile, "safe-fixture-\n");

  const create = (name, old = true) => {
    const directory = path.join(temporaryRoot, name);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "payload"), Buffer.alloc(8192, 1));
    if (old) ageTree(directory);
    return directory;
  };
  const removable = create("safe-fixture-removable");
  const active = create("safe-fixture-active");
  const recent = create("safe-fixture-recent", false);
  const unknown = create("other-fixture-old");
  const external = path.join(root, "must-survive");
  fs.writeFileSync(external, "preserved");
  fs.symlinkSync(external, path.join(removable, "external-link"));
  ageTree(removable);

  const pidRoot = path.join(procRoot, "123");
  fs.mkdirSync(path.join(pidRoot, "fd"), { recursive: true });
  fs.writeFileSync(path.join(pidRoot, "status"), `Name:\ttest\nUid:\t${process.getuid()}\t${process.getuid()}\t${process.getuid()}\t${process.getuid()}\n`);
  fs.symlinkSync(path.join(active, "payload"), path.join(pidRoot, "fd", "3"));

  const input = {
    snapshot: { ...snapshot({ availableMiB: 1024 }), selfUid: process.getuid() },
    temporaryRoot,
    prefixFile,
    procRoot,
    nowMs: Date.now(),
    config: { temporaryMinimumAgeSeconds: 60, maximumTemporaryReclaimKiB: 1024 },
  };
  const preview = reclaimTemporaryArtifacts({ ...input, dryRun: true });
  assert.equal(preview.selectedCount, 1);
  assert.ok(fs.existsSync(removable));

  const applied = reclaimTemporaryArtifacts(input);
  assert.equal(applied.removedCount, 1);
  assert.ok(applied.reclaimedBytes > 0);
  assert.ok(!fs.existsSync(removable));
  assert.ok(fs.existsSync(active));
  assert.ok(fs.existsSync(recent));
  assert.ok(fs.existsSync(unknown));
  assert.equal(fs.readFileSync(external, "utf8"), "preserved");
});

test("temporary cleanup fails closed for an invalid prefix contract", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-memory-prefix-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const prefixFile = path.join(root, "prefixes.txt");
  fs.writeFileSync(prefixFile, "../\n");
  assert.throws(() => reclaimTemporaryArtifacts({
    snapshot: { ...snapshot(), selfUid: process.getuid() },
    temporaryRoot: root,
    prefixFile,
    procRoot: path.join(root, "missing-proc"),
  }), /temporary_prefix_invalid/);
});

test("records SD latency, busy time and blocked tasks between runs", () => {
  const line = (reads, readMs, writes, writeMs, io) =>
    ` 179       0 mmcblk0 ${reads} 0 0 ${readMs} ${writes} 0 0 ${writeMs} 0 ${io} 0 0 0 0 0`;
  const before = parseDiskStats(`   1 0 ram0 1 2 3 4 5 6 7 8 9 10 11\n${line(100, 500, 10, 1000, 2000)}\n`);
  const after = parseDiskStats(line(150, 600, 20, 31_000, 50_000));
  assert.deepEqual(before, { reads: 100, readMs: 500, writes: 10, writeMs: 1000, inFlight: 0, ioMs: 2000 });
  assert.deepEqual(storageMetrics(after, before, 60_000), { sdReadMs: 2, sdWriteMs: 3000, sdBusyPercent: 80 });
  assert.equal(parseDiskStats("8 0 sda 1 2 3 4 5 6 7 8 9 10 11"), null);
  // A reboot (counters reset) or a long gap yields unknown, never a fake number.
  assert.deepEqual(storageMetrics(before, after, 60_000), { sdReadMs: null, sdWriteMs: null, sdBusyPercent: null });
  assert.equal(storageMetrics(after, before, 3_600_000).sdWriteMs, null);
  const result = formatResult({ status: "healthy" }, { availableKiB: 1024, totalKiB: 2048 }, 0, {},
    { sdReadMs: 2, sdWriteMs: 3000, sdBusyPercent: 80, blockedTasks: 12 });
  assert.match(result, / sd_read_ms=2 sd_write_ms=3000 sd_busy_percent=80 blocked_tasks=12$/);
  assert.match(formatResult({ status: "healthy" }, { availableKiB: 1024, totalKiB: 2048 }),
    / sd_write_ms=unknown sd_busy_percent=unknown blocked_tasks=unknown$/);
  // The SSD counters are read by name; a device the line does not hold stays unknown.
  assert.deepEqual(parseDiskStats("   8       0 sda 7 0 0 70 3 0 0 30 0 90 0 0 0 0 0", "sda"),
    { reads: 7, readMs: 70, writes: 3, writeMs: 30, inFlight: 0, ioMs: 90 });
  assert.equal(parseDiskStats(line(1, 1, 1, 1, 1), "sda"), null);
});

test("storage baseline belongs to one boot and one medium, with a cause", (t) => {
  const counters = (n) => ({ reads: n, readMs: n, writes: n, writeMs: n, inFlight: 0, ioMs: n });
  const id = { media: "sda:SNV3S500G:976773168", boot: "boot-b" };
  const prev = { ...counters(100), device: "sda", ...id };
  assert.equal(storageBaseline(counters(200), prev, 60_000, id), "continuous");
  assert.equal(storageBaseline(null, prev, 60_000, id), "first_sample");
  assert.equal(storageBaseline(counters(200), null, 60_000, id), "first_sample");
  // State saved before 10/12/2026 has no boot or medium: no baseline can be trusted.
  assert.equal(storageBaseline(counters(200), { ...counters(100), device: "sda" }, 60_000, id), "first_sample");
  assert.equal(storageBaseline(counters(200), { ...prev, media: "mmcblk0:SD:124735488" }, 60_000, id), "media_changed");
  // Another medium on the same device name (case swapped) is a media change too.
  assert.equal(storageBaseline(counters(200), { ...prev, media: "sda:OTHER:976773168" }, 60_000, id), "media_changed");
  // A reboot whose new counters already passed the old ones is still a new boot, never a rate.
  assert.equal(storageBaseline(counters(500), { ...prev, boot: "boot-a" }, 60_000, id), "boot_changed");
  assert.equal(storageBaseline(counters(200), prev, 16 * 60_000, id), "gap");
  assert.equal(storageBaseline(counters(200), prev, -5, id), "gap");
  assert.equal(storageBaseline(counters(50), prev, 60_000, id), "counter_reset");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-identity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "proc/sys/kernel/random"), { recursive: true });
  fs.writeFileSync(path.join(root, "proc/sys/kernel/random/boot_id"), "5dc5074b-3ed2\n");
  fs.mkdirSync(path.join(root, "sys/block/sda/device"), { recursive: true });
  fs.writeFileSync(path.join(root, "sys/block/sda/device/model"), "SNV3S500G       \n");
  fs.writeFileSync(path.join(root, "sys/block/sda/size"), "976773168\n");
  assert.deepEqual(storageIdentity("sda", { procRoot: path.join(root, "proc"), sysRoot: path.join(root, "sys") }),
    { media: "sda:SNV3S500G:976773168", boot: "5dc5074b-3ed2" });
  assert.match(formatResult({ status: "healthy" }, { availableKiB: 1024, totalKiB: 2048 }, 0, {},
    { device: "sda", kind: "usb", baseline: "boot_changed" }), / storage_device=sda storage_kind=usb storage_baseline=boot_changed$/);
});

function systemDiskFixture(t, { mountinfo, target, partition = true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-disk-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const procRoot = path.join(root, "proc");
  const sysRoot = path.join(root, "sys");
  fs.mkdirSync(path.join(procRoot, "self"), { recursive: true });
  if (mountinfo != null) fs.writeFileSync(path.join(procRoot, "self", "mountinfo"), mountinfo);
  fs.mkdirSync(path.join(sysRoot, "dev", "block"), { recursive: true });
  if (target) {
    const real = path.join(sysRoot, target);
    fs.mkdirSync(real, { recursive: true });
    if (partition) fs.writeFileSync(path.join(real, "partition"), "2\n");
    fs.symlinkSync(real, path.join(sysRoot, "dev", "block", "8:2"));
  }
  return { procRoot, sysRoot };
}

const ROOT_ON_8_2 = "22 1 8:2 / / rw,noatime shared:1 - ext4 /dev/root rw\n" +
  "23 22 0:21 / /proc rw,nosuid - proc proc rw\n";

test("the system disk is the parent of the partition holding the running root", (t) => {
  const usb = systemDiskFixture(t, { mountinfo: ROOT_ON_8_2,
    target: "devices/platform/axi/1f00200000.usb/xhci-hcd.0/usb2/2-1/2-1:1.0/host0/target0:0:0/0:0:0:0/block/sda/sda2" });
  assert.deepEqual(resolveSystemDisk(usb), { device: "sda", kind: "usb", error: null });
  const sd = systemDiskFixture(t, { mountinfo: ROOT_ON_8_2,
    target: "devices/platform/soc/1000fff000.mmc/mmc_host/mmc0/mmc0:aaaa/block/mmcblk0/mmcblk0p2" });
  assert.deepEqual(resolveSystemDisk(sd), { device: "mmcblk0", kind: "sd_card", error: null });
  const nvme = systemDiskFixture(t, { mountinfo: ROOT_ON_8_2,
    target: "devices/platform/axi/1000110000.pcie/pci0000:00/nvme/nvme0/nvme0n1/nvme0n1p2" });
  assert.equal(resolveSystemDisk(nvme).kind, "nvme");
  // A root that is a whole disk (no partition file) is the disk itself.
  const whole = systemDiskFixture(t, { mountinfo: ROOT_ON_8_2, partition: false,
    target: "devices/platform/axi/usb2/2-1/host0/block/sdb" });
  assert.deepEqual(resolveSystemDisk(whole), { device: "sdb", kind: "usb", error: null });
  // An over-mount of "/" wins over the first entry.
  assert.equal(parseRootMount("1 0 179:2 / / rw - ext4 a rw\n2 1 8:2 / / rw - ext4 b rw\n"), "8:2");
});

test("an unidentified system disk reports its concrete cause instead of a number", (t) => {
  assert.equal(resolveSystemDisk(systemDiskFixture(t, { mountinfo: null })).error, "root_mount_unreadable");
  assert.equal(resolveSystemDisk(systemDiskFixture(t, { mountinfo: "23 22 0:21 / /proc rw - proc proc rw\n" })).error,
    "root_mount_not_found");
  assert.deepEqual(resolveSystemDisk(systemDiskFixture(t, { mountinfo: ROOT_ON_8_2 })),
    { device: null, kind: null, error: "root_block_device_unresolved" });
  const line = formatResult({ status: "healthy" }, { availableKiB: 1024, totalKiB: 2048 }, 0, {},
    { sdReadMs: null, sdWriteMs: null, sdBusyPercent: null, blockedTasks: 0, device: null, kind: null,
      error: "root_block_device_unresolved" });
  assert.match(line, / sd_write_ms=unknown sd_busy_percent=unknown blocked_tasks=0 storage_device=unknown storage_kind=unknown storage_error=root_block_device_unresolved$/);
  const ssd = formatResult({ status: "healthy" }, { availableKiB: 1024, totalKiB: 2048 }, 0, {},
    { sdReadMs: 1, sdWriteMs: 4, sdBusyPercent: 2, blockedTasks: 0, device: "sda", kind: "usb", error: null });
  assert.match(ssd, / sd_write_ms=4 sd_busy_percent=2 blocked_tasks=0 storage_device=sda storage_kind=usb$/);
});

test("a run after the SSD cutover never subtracts SD card counters", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-cutover-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { procRoot } = systemDiskFixture(t, { mountinfo: ROOT_ON_8_2,
    target: "devices/platform/axi/usb2/2-1/host0/block/sda/sda2" });
  fs.writeFileSync(path.join(procRoot, "diskstats"), "   8       2 sda 900 0 0 900 900 0 0 900 0 900 0 0 0 0 0\n" +
    "   8       0 sda 900000 0 0 900 900 0 0 900000 0 900 0 0 0 0 0\n");
  fs.writeFileSync(path.join(procRoot, "meminfo"), "MemTotal: 8000000 kB\nMemAvailable: 6000000 kB\n");
  fs.writeFileSync(path.join(procRoot, "uptime"), "100.0 100.0\n");
  fs.mkdirSync(path.join(procRoot, "sys/kernel/random"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "sys/kernel/random/boot_id"), "boot-fixture\n");
  const stateFile = path.join(root, "state.json");
  // Legacy state: SD card counters without a device name, one minute old.
  fs.mkdirSync(path.join(procRoot, "pressure"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "pressure/io"), "some avg10=0.10 avg60=0.25 avg300=0.50 total=321\n");
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, observations: {},
    disk: { reads: 1, readMs: 1, writes: 1, writeMs: 1, inFlight: 0, ioMs: 1 }, diskAt: Date.now() - 60_000 }));
  const sysRoot = path.join(path.dirname(procRoot), "sys");
  const run = spawnSync(process.execPath, [new URL("./host-memory-guardian.mjs", import.meta.url).pathname,
    "--dry-run", "--state-file", stateFile, "--proc-root", procRoot, "--sys-root", sysRoot, "--temporary-root", root],
    { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, / sd_read_ms=unknown sd_write_ms=unknown sd_busy_percent=unknown .* storage_device=sda storage_kind=usb storage_baseline=first_sample storage_period=[a-f0-9]{16}$/m);
  assert.match(run.stdout, / io_psi_some_60s_pct=0.25 io_psi_full_60s_pct=unknown /);
  const saved = JSON.parse(fs.readFileSync(stateFile, "utf8")).disk;
  assert.equal(saved.device, "sda");
  // The new baseline carries its boot and medium, so the next run can prove continuity.
  assert.match(saved.media, /^sda:/);
  assert.equal(saved.boot, "boot-fixture");
  assert.match(run.stdout, new RegExp(`storage_period=${storagePeriodKey(saved)}`));
  assert.notEqual(storagePeriodKey(saved), storagePeriodKey({ ...saved, boot: "new-boot" }));
  assert.notEqual(storagePeriodKey(saved), storagePeriodKey({ ...saved, media: "another-medium" }));
});

// Idle agent sessions (Claude Code CLI and Codex CLI): synthetic /proc with fd links, cgroup and file mtimes only.
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = 10 * DAY_MS;
const CLAUDE_CMD = "/home/user/.claude/remote/ccd-cli/2.1.334-3f17be2565df --output-format stream-json --verbose";

function agentFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guardian-agents-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = {
    procRoot: path.join(root, "proc"),
    claudeHome: path.join(root, "claude-home"),
    claudeTempRoot: path.join(root, "tmp", "claude-1001"),
    codexHome: path.join(root, "codex-home"),
  };
  const touch = (file, ms) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) fs.writeFileSync(file, "");
    fs.utimesSync(file, new Date(ms), new Date(ms));
  };
  const proc = (pid, { cgroup = "0::/system.slice/dropbear.service\n", fds = [] } = {}) => {
    const base = path.join(dirs.procRoot, String(pid));
    fs.mkdirSync(path.join(base, "fd"), { recursive: true });
    if (cgroup != null) fs.writeFileSync(path.join(base, "cgroup"), cgroup);
    fds.forEach((target, index) => fs.symlinkSync(target, path.join(base, "fd", String(index + 3))));
  };
  const claudeSession = (pid, session, lastMs, options = {}) => {
    const tasks = path.join(dirs.claudeTempRoot, "-mnt-project", session, "tasks");
    fs.mkdirSync(tasks, { recursive: true });
    fs.utimesSync(tasks, new Date(0), new Date(0));
    if (lastMs != null) touch(path.join(dirs.claudeHome, "projects", "-mnt-project", `${session}.jsonl`), lastMs);
    proc(pid, { ...options, fds: [tasks] });
  };
  const activity = (record, tree) => readAgentSessionActivity(record, tree, dirs);
  return { dirs, touch, proc, claudeSession, activity };
}

function agent(pid, cmdline, extra = {}) {
  return { pid, ppid: 1, uid: 1001, startTicks: pid * 10, cpuTicks: 0, rssKiB: 300 * MiB, state: "S",
    ageSeconds: 3 * 24 * 60 * 60, cmdline, ...extra };
}

const agentSnapshot = (processes) => ({ totalKiB: 8 * 1024 * MiB, availableKiB: 6 * 1024 * MiB, nowMs: NOW_MS,
  selfUid: 1001, processes });

test("agent CLI shapes are told apart from daemons and other processes", () => {
  assert.equal(agentSessionKind({ cmdline: CLAUDE_CMD }), "claude");
  assert.equal(agentSessionKind({ cmdline: "node /home/user/.local/bin/claude --resume x" }), "claude");
  assert.equal(agentSessionKind({ cmdline: "node /home/user/.local/bin/codex resume" }), "codex");
  assert.equal(agentSessionKind({ cmdline: "/opt/codex/bin/codex exec task" }), "codex");
  assert.equal(agentSessionKind({ cmdline: "node /home/user/.local/bin/codex -c x=1 app-server --listen unix:///s.sock" }), null);
  assert.equal(agentSessionKind({ cmdline: "/usr/bin/codex mcp-server" }), null);
  assert.equal(agentSessionKind({ cmdline: "node /srv/claude-in-chrome/server.js" }), null);
});

test("a session idle for more than 24 h is ended with its tree and the idle reason", (t) => {
  const fixture = agentFixture(t);
  const session = "11111111-2222-3333-4444-555555555555";
  fixture.claudeSession(100, session, NOW_MS - DAY_MS - 60_000);
  fixture.proc(101);
  const child = { ...agent(101, "node /srv/mcp/server.js"), ppid: 100, rssKiB: 50 * MiB };
  const signaled = [];
  const result = runIdleAgentSessions({
    snapshot: agentSnapshot([agent(100, CLAUDE_CMD), child]),
    state: { lastActionAt: NOW_MS - 60_000, lastIdleSessionActionAt: NOW_MS - DAY_MS },
    activity: fixture.activity,
    protectedPids: [],
    terminate: (candidate) => {
      signaled.push(candidate);
      return candidate.tree.length;
    },
  });
  assert.equal(signaled.length, 1);
  assert.deepEqual(signaled[0].tree.map((item) => item.pid), [100, 101]);
  assert.equal(result.terminated, 2);
  assert.equal(result.decision.status, "terminated");
  assert.equal(result.state.lastIdleSessionActionAt, NOW_MS);
  // The memory-pressure cooldown is untouched in both directions.
  assert.equal(result.state.lastActionAt, NOW_MS - 60_000);
  const line = formatResult(result.decision, agentSnapshot([]), result.terminated);
  assert.match(line, /^memory-guardian status=terminated reason=idle_agent_session_24h available_mib=6144 /);
  assert.match(line, / candidate_pid=100 candidate_mib=350 terminated=2 /);
});

test("a session active within 24 h, background task output included, is kept", (t) => {
  const fixture = agentFixture(t);
  const recent = "aaaaaaaa-2222-3333-4444-555555555555";
  fixture.claudeSession(100, recent, NOW_MS - DAY_MS + 60_000);
  const busy = "bbbbbbbb-2222-3333-4444-555555555555";
  fixture.claudeSession(200, busy, NOW_MS - 3 * DAY_MS);
  fixture.touch(path.join(fixture.dirs.claudeTempRoot, "-mnt-project", busy, "tasks", "job.output"), NOW_MS - 60_000);
  const rollout = path.join(fixture.dirs.codexHome, "sessions", "2026", "12", "03", "rollout-x.jsonl");
  fixture.touch(rollout, NOW_MS - 3_600_000);
  fixture.proc(300, { fds: [rollout] });
  const snapshot = agentSnapshot([agent(100, CLAUDE_CMD), agent(200, CLAUDE_CMD), agent(300, "/opt/codex/bin/codex")]);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, fixture.activity, []), []);
  // The same Codex rollout idle for two days is ended.
  fixture.touch(rollout, NOW_MS - 2 * DAY_MS);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, fixture.activity, []).map((item) => [item.pid, item.kind]),
    [[300, "codex"]]);
});

test("unknown activity keeps the session", (t) => {
  const fixture = agentFixture(t);
  fixture.claudeSession(100, "cccccccc-2222-3333-4444-555555555555", null); // no transcript
  fixture.proc(200); // no session descriptor at all
  fixture.claudeSession(300, "dddddddd-2222-3333-4444-555555555555", NOW_MS - 3 * DAY_MS, { cgroup: null });
  const snapshot = agentSnapshot([agent(100, CLAUDE_CMD), agent(200, CLAUDE_CMD), agent(300, CLAUDE_CMD)]);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, fixture.activity, []), []);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, () => null, []), []);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, () => Number.NaN, []), []);
});

test("Eva's Codex daemon and task-control placements are kept", (t) => {
  const fixture = agentFixture(t);
  const rollout = path.join(fixture.dirs.codexHome, "sessions", "2026", "11", "01", "rollout-y.jsonl");
  fixture.touch(rollout, NOW_MS - 5 * DAY_MS);
  fixture.proc(100, { fds: [rollout] });
  fixture.proc(200, { fds: [rollout], cgroup: "0::/system.slice/raspberry-task-control.service\n" });
  fixture.proc(300, { fds: [rollout], cgroup: "0::/system.slice/docker-abc.scope\n" });
  const snapshot = agentSnapshot([
    agent(100, "node /home/user/.local/bin/codex -c features.code_mode_host=true app-server --listen unix:///s.sock"),
    agent(200, "/opt/codex/bin/codex exec eva-thread"),
    agent(300, "node /usr/local/bin/codex"),
  ]);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, fixture.activity, []), []);
});

test("essential, foreign, running, protected, young and cooling-down sessions are kept", (t) => {
  const fixture = agentFixture(t);
  const ids = [1, 2, 3, 4, 5, 6].map((n) => `${String(n).repeat(8)}-2222-3333-4444-555555555555`);
  ids.forEach((id, index) => fixture.claudeSession(100 * (index + 1), id, NOW_MS - 3 * DAY_MS));
  const processes = [
    agent(100, CLAUDE_CMD), { ...agent(101, "/usr/bin/mosquitto -c x"), ppid: 100 },
    agent(200, CLAUDE_CMD), { ...agent(201, "sh"), ppid: 200, uid: 0 },
    agent(300, CLAUDE_CMD, { state: "R" }),
    agent(400, CLAUDE_CMD),
    agent(500, CLAUDE_CMD, { ageSeconds: 3600 }),
    agent(600, CLAUDE_CMD),
  ];
  const snapshot = agentSnapshot(processes);
  assert.deepEqual(evaluateIdleAgentSessions(snapshot, {}, fixture.activity, [400]).map((item) => item.pid), [600]);
  const cooling = runIdleAgentSessions({ snapshot, state: { lastIdleSessionActionAt: NOW_MS - 60_000 }, activity: fixture.activity,
    protectedPids: [400], terminate: () => assert.fail("cooldown must not signal") });
  assert.equal(cooling.decision, null);
  assert.equal(cooling.terminated, 0);
});

test("idle cleanup is bounded per run and dry-run never signals", (t) => {
  const fixture = agentFixture(t);
  const processes = [1, 2, 3].map((n) => {
    fixture.claudeSession(n * 100, `${String(n).repeat(8)}-2222-3333-4444-555555555555`, NOW_MS - (n + 1) * DAY_MS);
    return agent(n * 100, CLAUDE_CMD);
  });
  const snapshot = agentSnapshot(processes);
  const dry = runIdleAgentSessions({ snapshot, dryRun: true, activity: fixture.activity, protectedPids: [],
    terminate: () => assert.fail("dry-run must not signal") });
  assert.equal(dry.decision.status, "would_terminate");
  assert.deepEqual(dry.sessions.map((item) => item.pid), [300, 200]);
  const live = runIdleAgentSessions({ snapshot, activity: fixture.activity, protectedPids: [], terminate: () => 1 });
  assert.equal(live.terminated, 2);
  // A candidate that no longer qualifies at the signal boundary is skipped without a result.
  const skipped = runIdleAgentSessions({ snapshot, activity: fixture.activity, protectedPids: [], terminate: () => 0 });
  assert.equal(skipped.decision, null);
});
