#!/usr/bin/env node
// Proactive maintenance review: bounded, read-mostly inspection of the host,
// repository and operational files. It produces evidence with identity,
// revision, origin, time, age and collection error, turns it into tracked
// recommendations with deduplication and history, runs only catalogued
// automatic actions, and announces changes through one stable private notice
// that the existing event pipeline carries without showing it in the Home
// Assistant frontend. Only items that need a person reach the owner.
//
// It never reads credentials, never restarts services, and never touches
// household devices. The client assistant is not named here on purpose: any
// MCP client or operator can consume the same ledger and CLI.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveSystemDisk, storageIdentity, storagePeriodKey, STORAGE_BASELINE_MAX_MS } from "./host-memory-guardian.mjs";
import { readGap, summarizeGap } from "./flow-delivery-gap.mjs";
import { measureHeadroom } from "./limits-headroom.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.dirname(scriptDir);
export const DEFAULT_POLICY_PATH = path.join(scriptDir, "proactive-maintenance-review.policy.json");
export const DEFAULT_STATE_DIR = path.join(REPO_ROOT, ".local-state", "proactive-maintenance-review");
export const LEDGER_SCHEMA = "proactive_maintenance_ledger_v1";
const PRIORITIES = ["P1", "P2", "P3"];
const OPEN_STATES = new Set(["open", "acknowledged"]);

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const iso = (date) => new Date(date).toISOString();

// ---------------------------------------------------------------- policy --

export function validatePolicy(policy) {
  const fail = (reason) => { throw new Error(`invalid_policy:${reason}`); };
  if (!policy || typeof policy !== "object" || policy.schema_version !== 1) fail("schema_version");
  if (typeof policy.enabled !== "boolean") fail("enabled");
  const positive = (value, name, max) => {
    if (!Number.isFinite(value) || value <= 0 || value > max) fail(name);
  };
  positive(policy.schedule?.interval_hours, "schedule.interval_hours", 168);
  positive(policy.budget?.max_runtime_seconds, "budget.max_runtime_seconds", 300);
  positive(policy.budget?.command_timeout_ms, "budget.command_timeout_ms", 30000);
  positive(policy.budget?.max_source_bytes, "budget.max_source_bytes", 1048576);
  positive(policy.budget?.max_evidence_output_bytes, "budget.max_evidence_output_bytes", 65536);
  for (const [name, value] of Object.entries(policy.thresholds ?? {})) positive(value, `thresholds.${name}`, 1e12);
  positive(policy.dedupe?.remind_after_hours, "dedupe.remind_after_hours", 8760);
  positive(policy.history?.max_runs, "history.max_runs", 5000);
  positive(policy.history?.max_events, "history.max_events", 5000);
  if (!/^[a-z][a-z0-9_]{2,63}$/.test(policy.notification?.notification_id ?? "")) fail("notification.notification_id");
  if (!["private_spool", "home_assistant"].includes(policy.notification.channel)) fail("notification.channel");
  if (policy.notification.channel === "private_spool") {
    // The reserved prefix is what keeps the notice out of Home Assistant.
    if (!/^eva_private_[a-z0-9_]{1,64}$/.test(policy.notification.notification_id)) fail("notification.notification_id");
    if (typeof policy.notification.spool_dir !== "string" || !path.isAbsolute(policy.notification.spool_dir)) fail("notification.spool_dir");
  }
  const escalation = policy.owner_escalation;
  if (!escalation || typeof escalation.enabled !== "boolean") fail("owner_escalation.enabled");
  if (!/^[a-z][a-z0-9_]{2,63}$/.test(escalation.notification_id ?? "") || escalation.notification_id.startsWith("eva_private_") ||
    escalation.notification_id === policy.notification.notification_id) fail("owner_escalation.notification_id");
  if (!Array.isArray(escalation.priorities) || escalation.priorities.some((item) => !PRIORITIES.includes(item))) fail("owner_escalation.priorities");
  positive(escalation.unresolved_after_hours, "owner_escalation.unresolved_after_hours", 8760);
  positive(escalation.max_items, "owner_escalation.max_items", 20);
  const weekly = policy.weekly_digest;
  if (weekly) {
    if (typeof weekly.enabled !== "boolean") fail("weekly_digest.enabled");
    if (!/^[a-z][a-z0-9_]{2,63}$/.test(weekly.notification_id ?? "") || weekly.notification_id.startsWith("eva_private_") ||
      [policy.notification.notification_id, escalation.notification_id].includes(weekly.notification_id)) fail("weekly_digest.notification_id");
    if (!Number.isInteger(weekly.weekday) || weekly.weekday < 0 || weekly.weekday > 6) fail("weekly_digest.weekday");
    if (!Number.isInteger(weekly.from_hour_local) || weekly.from_hour_local < 0 || weekly.from_hour_local > 23) fail("weekly_digest.from_hour_local");
    try { if (typeof weekly.time_zone !== "string") throw new Error(); new Intl.DateTimeFormat("en-US", { timeZone: weekly.time_zone }); } catch { fail("weekly_digest.time_zone"); }
    positive(weekly.max_items, "weekly_digest.max_items", 30);
  }
  const rotate = policy.auto_actions?.catalog?.rotate_worker_log;
  if (rotate) {
    if (!Array.isArray(rotate.paths) || rotate.paths.some((item) =>
      typeof item !== "string" || path.isAbsolute(item) || item.split("/").includes("..") ||
      !/^\.[a-z0-9-]+\.cron\.log$/.test(item))) fail("auto_actions.rotate_worker_log.paths");
    positive(rotate.min_bytes, "rotate.min_bytes", 1e10);
    positive(rotate.keep_bytes, "rotate.keep_bytes", rotate.min_bytes);
  }
  return policy;
}

export function loadPolicy(file = DEFAULT_POLICY_PATH) {
  return validatePolicy(JSON.parse(fs.readFileSync(file, "utf8")));
}

// ------------------------------------------------------------- redaction --

const REDACTIONS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "<private-key>"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <redacted>"],
  [/\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|authorization|cookie)[A-Za-z0-9_.-]*)(\s*[=:]\s*)("?)[^\s"',;]{3,}/gi, "$1$2$3<redacted>"],
  [/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/g, "<url-credentials>@"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<email>"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>"],
  [/\b(?:[0-9a-f]{2}:){5}[0-9a-f]{2}\b/gi, "<mac>"],
  [/\b[A-Za-z0-9+/_-]{48,}={0,2}/g, "<opaque>"],
];

export function redact(text) {
  let output = String(text ?? "");
  for (const [pattern, replacement] of REDACTIONS) output = output.replace(pattern, replacement);
  return output;
}

// --------------------------------------------------------------- sources --

function boundedTail(file, maxBytes) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("not_a_regular_file");
    const length = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, stat.size - length);
    return { text: buffer.toString("utf8"), size: stat.size, mtimeMs: stat.mtimeMs, truncated: stat.size > length };
  } finally {
    fs.closeSync(fd);
  }
}

function runCommand(ctx, command, args) {
  const result = ctx.run(command, args, {
    cwd: ctx.repoRoot, encoding: "utf8", timeout: ctx.policy.budget.command_timeout_ms,
    maxBuffer: ctx.policy.budget.max_source_bytes, windowsHide: true,
  });
  if (result?.error) throw new Error(`command_failed:${result.error.code ?? "error"}`);
  if (result?.status !== 0) throw new Error(`command_exit_${result?.status ?? "unknown"}`);
  return String(result.stdout ?? "");
}

const parseKeyValue = (text) => Object.fromEntries(text.split("\n").map((line) => line.match(/^([a-z_]+)=(.*)$/))
  .filter(Boolean).map((match) => [match[1], match[2]]));

const STORAGE_MEDIA = { sd_card: "Cartão SD", usb: "Disco USB", nvme: "SSD NVMe" };
const DAY_MS = 86400000;

function storageCounts(rows) {
  return rows.reduce((sum, row) => ({
    slow: sum.slow + row.slow,
    stalls: sum.stalls + row.stalls,
    worst_write_ms: Math.max(sum.worst_write_ms, row.worst_write_ms),
  }), { slow: 0, stalls: 0, worst_write_ms: 0 });
}

function recentStorageSamples(history, disk, period, now, bootAt) {
  const samples = [];
  for (const line of history.trimEnd().split("\n").reverse()) {
    if (!line.startsWith("host-memory-guardian ")) continue;
    const fields = Object.fromEntries(line.split(" ").slice(1).map((field) => field.split("=")));
    const at = Date.parse(fields.checked_at);
    if (!Number.isFinite(at) || at > now || at < bootAt) continue;
    if (fields.storage_device !== disk.device || fields.storage_kind !== disk.kind ||
        fields.storage_error || fields.storage_period !== period) break;
    const numeric = (value) => /^\d+$/.test(value ?? "");
    const write = numeric(fields.sd_write_ms) ? Number(fields.sd_write_ms) : null;
    const blocked = numeric(fields.blocked_tasks) ? Number(fields.blocked_tasks) : null;
    samples.push({ at, write, blocked, baseline: fields.storage_baseline });
    if (["media_changed", "boot_changed", "first_sample"].includes(fields.storage_baseline)) break;
  }
  return samples.reverse();
}

function collectStorageTrend(ctx) {
  const roots = { procRoot: ctx.procPath(""), sysRoot: ctx.sysRoot };
  const disk = resolveSystemDisk(roots);
  const activeDisk = Object.hasOwn(STORAGE_MEDIA, disk.kind) ? { device: disk.device, kind: disk.kind } : null;
  const dir = path.join(ctx.repoRoot, ".local-state", "host-memory-guardian");
  const maximum = ctx.policy.budget.max_source_bytes;
  const end = Date.parse(iso(ctx.now).slice(0, 10)) + DAY_MS;
  const recentWeek = (row) => row.day >= end - 7 * DAY_MS && row.day < end;
  const previousWeek = (row) => row.day >= end - 14 * DAY_MS && row.day < end - 7 * DAY_MS;
  let gap = activeDisk ? null : "root_media_unknown";
  let archive = [];
  try {
    const file = path.join(dir, "daily-storage.log");
    if (fs.existsSync(file)) {
      archive = boundedTail(file, maximum).text.split("\n").flatMap((line) => {
        const m = line.match(/^(\d{4}-\d\d-\d\d) slow=(\d+) stalls=(\d+) worst_write_ms=(\d+) worst_blocked=\d+(?: period=([a-f0-9]{16}) first_at=(\S+) last_at=(\S+))?$/);
        if (!m) return [];
        const day = Date.parse(m[1]);
        const first = Date.parse(m[6]);
        const last = Date.parse(m[7]);
        if (m[5] && !(day <= first && first <= last && last < day + DAY_MS && last <= ctx.now)) return [];
        return [{ day, slow: Number(m[2]), stalls: Number(m[3]), worst_write_ms: Number(m[4]), period: m[5], first, last }];
      });
    }
  } catch {
    gap ??= "storage_history_unavailable";
  }
  let samples = [];
  let attributable = [];
  if (activeDisk) {
    try {
      const period = storagePeriodKey(storageIdentity(disk.device, roots));
      const boot = fs.readFileSync(ctx.procPath("stat"), "utf8").match(/^btime (\d+)$/m);
      if (!period || !boot) throw new Error("storage_period_unconfirmed");
      const bootAt = Number(boot[1]) * 1000;
      attributable = archive.filter((row) => row.period === period && row.first >= bootAt);
      const history = boundedTail(path.join(dir, "result-history.log"), maximum);
      samples = recentStorageSamples(history.text, disk, period, ctx.now, bootAt);
    } catch {
      gap ??= "storage_history_unavailable";
    }
  }
  const dailyByDate = new Map(attributable.map((row) => [row.day, row]));
  const rawSlow = samples.flatMap(({ at, write, blocked, baseline }, index) => {
    if (!(write !== null && blocked !== null && (write > 500 || blocked > 5))) return [];
    const day = at - (at % DAY_MS);
    const daily = dailyByDate.get(day);
    if (daily && daily.first <= at && at <= daily.last) return [];
    const sincePrevious = at - samples[index - 1]?.at;
    return [{ day, slow: 1, stalls: Number(baseline === "continuous" && sincePrevious > 180000), worst_write_ms: write }];
  });
  const last = samples.at(-1);
  if (!gap && (!last || ctx.now - last.at > STORAGE_BASELINE_MAX_MS || last.write === null || last.blocked === null)) {
    gap = "root_disk_samples_unconfirmed";
  }
  const measured = [...attributable, ...rawSlow];
  return {
    active_disk: activeDisk, gap,
    recent_samples: samples.length,
    recent_from: samples.length ? iso(samples[0].at) : null,
    recent_until: last ? iso(last.at) : null,
    last_7d: storageCounts(measured.filter(recentWeek)),
    previous_7d: storageCounts(measured.filter(previousWeek)),
    unattributed_last_7d: storageCounts(archive.filter((row) => !row.period && recentWeek(row))),
    unattributed_previous_7d: storageCounts(archive.filter((row) => !row.period && previousWeek(row))),
  };
}

// Every source is registered here. `origin` states where the fact comes from;
// collectors return plain data and never include file contents beyond the
// bounded, redacted excerpts they declare.
export const SOURCES = [
  {
    id: "host.resources",
    origin: "procfs and df on the repository filesystem",
    collect(ctx) {
      const meminfo = Object.fromEntries(fs.readFileSync(ctx.procPath("meminfo"), "utf8").split("\n")
        .map((line) => line.match(/^(\w+):\s+(\d+)/)).filter(Boolean).map((m) => [m[1], Number(m[2])]));
      const load = fs.readFileSync(ctx.procPath("loadavg"), "utf8").trim().split(/\s+/).slice(0, 3).map(Number);
      const df = runCommand(ctx, "df", ["-P", ctx.repoRoot]).trim().split("\n").pop().split(/\s+/);
      return {
        memory_available_kb: meminfo.MemAvailable ?? null,
        memory_total_kb: meminfo.MemTotal ?? null,
        swap_total_kb: meminfo.SwapTotal ?? null,
        load_1m: load[0], load_5m: load[1], load_15m: load[2],
        cpu_count: os.cpus().length,
        disk_used_percent: Number(String(df[4]).replace("%", "")),
        disk_available_kb: Number(df[3]),
        uptime_seconds: Math.round(Number(fs.readFileSync(ctx.procPath("uptime"), "utf8").split(" ")[0])),
      };
    },
  },
  {
    id: "host.failed_units",
    origin: "systemctl --failed",
    collect(ctx) {
      const text = runCommand(ctx, "systemctl", ["--failed", "--no-legend", "--plain", "--no-pager"]);
      const units = text.split("\n").map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
      // Instance names can embed process and account numbers; group by template.
      const families = {};
      for (const unit of units) {
        const family = unit.replace(/@.*(?=\.[^.]+$)/, "@");
        families[family] = (families[family] ?? 0) + 1;
      }
      return { failed_count: units.length, families };
    },
  },
  {
    id: "containers.state",
    origin: "docker ps -a",
    collect(ctx) {
      const text = runCommand(ctx, "docker", ["ps", "-a", "--format", "{{.Names}}|{{.State}}|{{.Status}}"]);
      const containers = text.split("\n").filter(Boolean).map((line) => {
        const [name, state, status] = line.split("|");
        // A one-shot helper that exited with code 0 completed its job.
        const exitCode = Number(String(status ?? "").match(/^Exited \((\d+)\)/)?.[1] ?? NaN);
        return { name, state, unhealthy: /unhealthy/i.test(status ?? ""), restarting: state === "restarting",
          exit_code: Number.isFinite(exitCode) ? exitCode : null };
      });
      return { total: containers.length, containers };
    },
  },
  {
    id: "backup.git_result",
    origin: "homeassistant/.git-backup-trigger/result",
    collect(ctx) {
      const file = path.join(ctx.repoRoot, "homeassistant/.git-backup-trigger/result");
      const { text, mtimeMs } = boundedTail(file, 4096);
      const row = parseKeyValue(text);
      return {
        status: row.status ?? null, reason: row.reason ?? null, request_id: row.request_id ?? null,
        finished_at: row.finished_at ?? null,
        age_hours: Number(((ctx.now - (Date.parse(row.finished_at ?? "") || mtimeMs)) / 3600000).toFixed(2)),
      };
    },
  },
  {
    id: "backup.git_history",
    origin: ".git-backup.log (bounded tail)",
    collect(ctx) {
      const { text, truncated } = boundedTail(path.join(ctx.repoRoot, ".git-backup.log"), ctx.policy.budget.max_source_bytes);
      const since = ctx.now - 7 * 86400000;
      const failures = [];
      let pendingLive = null;
      let lastSuccessAt = null;
      let liveOnly = null;
      for (const line of text.split("\n")) {
        const match = line.match(/^\[(\d{4}-\d\d-\d\dT[\d:+-]+)\] (.*)$/);
        if (!match) continue;
        // Only the latest run that reached the release check tells what is held now.
        if (/^backup (finished|deferred)/.test(match[2])) liveOnly = pendingLive;
        if (match[2] === "backup started") pendingLive = null;
        const held = match[2].match(/^backup kept (\d+) live file\(s\) only on this disk oldest_days=(\d+)/);
        if (/^backup could not retain /.test(match[2])) pendingLive = { files: 0, oldest_days: 0, retention_failed: true };
        if (held) pendingLive = { ...pendingLive, files: Number(held[1]), oldest_days: Number(held[2]) };
        const at = Date.parse(match[1]);
        if (!Number.isFinite(at)) continue;
        if (/^backup (failed|aborted)/.test(match[2]) && at >= since) {
          const reason = match[2].match(/reason=([a-z0-9_]+)/)?.[1] ??
            (/security scan/.test(match[2]) ? "security_scan_failed" : "unclassified");
          failures.push({ at: iso(at), reason });
        }
        if (/^backup finished|origin=worker .*remote_commit=/.test(match[2])) lastSuccessAt = iso(at);
      }
      const reasons = {};
      for (const failure of failures) reasons[failure.reason] = (reasons[failure.reason] ?? 0) + 1;
      return { window_days: 7, failures_7d: failures.length, reasons, last_failure_at: failures.at(-1)?.at ?? null,
        last_worker_success_at: lastSuccessAt, live_only: liveOnly, tail_truncated: truncated };
    },
  },
  {
    id: "updates.workers",
    origin: "modification time and last status line of the update worker logs",
    collect(ctx) {
      const workers = {};
      for (const [name, file] of Object.entries({
        host_packages: ".dietpi-update-request.cron.log",
        core: ".home-assistant-core-update-request.cron.log",
        containers: ".container-update-request.cron.log",
      })) {
        try {
          const { text, mtimeMs } = boundedTail(path.join(ctx.repoRoot, file), 8192);
          workers[name] = {
            last_activity_at: iso(mtimeMs),
            age_hours: Number(((ctx.now - mtimeMs) / 3600000).toFixed(2)),
            last_run_failed: /Error: Command failed|status=failed|git-backup-reason=|update blocked reason=/.test(text.split("\n").slice(-30).join("\n")),
            // The latest static reason wins: backup push refusal or a safety gate that blocked the update.
            last_reason: [...text.matchAll(/(?:git-backup-reason|update blocked reason)=([a-z0-9_]+)/g)].pop()?.[1] ?? null,
          };
        } catch (error) {
          workers[name] = { collection_error: error.code ?? error.message };
        }
      }
      // Unreadable logs are a collection gap, never evidence of healthy updates.
      const unreadable = Object.values(workers).filter((worker) => worker.collection_error).length;
      if (unreadable === Object.keys(workers).length) throw new Error("update_worker_logs_unreadable");
      return { workers, unreadable };
    },
  },
  {
    id: "repo.state",
    origin: "git status and local refs (no fetch)",
    collect(ctx) {
      const status = runCommand(ctx, "git", ["status", "--porcelain=v1", "--untracked-files=normal"]);
      const lines = status.split("\n").filter(Boolean);
      const head = runCommand(ctx, "git", ["rev-parse", "HEAD"]).trim();
      const branch = runCommand(ctx, "git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
      let ahead = null;
      try { ahead = Number(runCommand(ctx, "git", ["rev-list", "--count", "origin/main..HEAD"]).trim()); } catch { ahead = null; }
      let oldestChangeHours = null;
      for (const line of lines.slice(0, 200)) {
        try {
          const stat = fs.lstatSync(path.join(ctx.repoRoot, line.slice(3).split(" -> ").pop()));
          oldestChangeHours = Math.max(oldestChangeHours ?? 0, (ctx.now - stat.mtimeMs) / 3600000);
        } catch { /* deleted paths have no age */ }
      }
      return {
        head, branch, ahead_of_origin_main: ahead,
        modified: lines.filter((line) => !line.startsWith("??")).length,
        untracked: lines.filter((line) => line.startsWith("??")).length,
        sample_paths: lines.slice(0, 12).map((line) => redact(line.slice(3))),
        oldest_change_hours: oldestChangeHours === null ? null : Number(oldestChangeHours.toFixed(1)),
      };
    },
  },
  {
    id: "logs.sizes",
    origin: "sizes of worker logs in the repository root",
    collect(ctx) {
      const logs = fs.readdirSync(ctx.repoRoot).filter((name) => /^\.[a-z0-9-]+(\.cron)?\.log$/.test(name)).map((name) => {
        const stat = fs.lstatSync(path.join(ctx.repoRoot, name));
        return { name, bytes: stat.size, regular: stat.isFile() };
      }).sort((a, b) => b.bytes - a.bytes);
      return { total_bytes: logs.reduce((sum, log) => sum + log.bytes, 0), largest: logs.slice(0, 8) };
    },
  },
  {
    id: "executor.peer_binding",
    origin: "result of the periodic check of the Codex executable accepted for Eva task requests",
    collect(ctx) {
      // The status is root-only; it holds hashes and a state, never a credential.
      const status = JSON.parse(runCommand(ctx, "/usr/bin/sudo", ["-n", "/usr/bin/cat", ctx.policy.paths.eva_peer_status]));
      const checkedAt = Date.parse(status.at);
      if (!Number.isFinite(checkedAt)) throw new Error("eva_peer_status_invalid");
      return {
        accepted: ["current", "reenrolled"].includes(status.state),
        state: String(status.state).slice(0, 40),
        reason: status.reason ? String(status.reason).slice(0, 80) : null,
        // The check runs every five minutes and may take fifteen to download a release.
        recent: ctx.now - checkedAt <= 3600000,
      };
    },
  },
  {
    id: "ha.unavailable_entities",
    origin: "latest state of every entity in the Home Assistant recorder database, opened read-only",
    collect(ctx) {
      // 19/11/2026: 95 of 737 entities were unavailable and nothing reported how long. Only
      // entity ids and ages leave this source. Age = time since the last usable state
      // (a restart rewrites the unavailable state, so its own timestamp would hide it).
      const out = runCommand(ctx, "sqlite3", ["-readonly", path.join(ctx.repoRoot, "homeassistant", "home-assistant_v2.db"),
        "select m.entity_id||'|'||coalesce((select max(last_updated_ts) from states where metadata_id=m.metadata_id and state not in ('unavailable','unknown')),(select min(last_updated_ts) from states where metadata_id=m.metadata_id)) from states_meta m join states s on s.state_id=(select state_id from states where metadata_id=m.metadata_id order by last_updated_ts desc limit 1) where s.state = 'unavailable';"]);
      const rows = out.split("\n").map((line) => line.match(/^([a-z_]+\.[a-z0-9_]+)\|([0-9.]+)$/)).filter(Boolean)
        .map((match) => ({ entity_id: match[1], days: Math.floor((ctx.now - Number(match[2]) * 1000) / 86400000) }));
      return { total: rows.length, stale_over_7_days: rows.filter((row) => row.days >= 7).sort((a, b) => b.days - a.days).slice(0, 40) };
    },
  },
  {
    id: "nodered.admin_chain_pins",
    origin: "identity and Docker CLI digest pinned by the sealed Node-RED metadata reader versus the live container and binary (read-only)",
    collect(ctx) {
      // 19/11/2026: recreating the container and a Docker CLI package update each broke
      // nodered_admin_read for days (metadata_closed_response_required) with nothing alerting.
      // Only booleans leave here, never the digests themselves.
      const source = fs.readFileSync(ctx.metadataReaderPath, "utf8");
      const pinnedContainer = source.match(/^CONTAINER_ID='([a-f0-9]{64})'/m)?.[1];
      const pinnedDocker = source.match(/^DOCKER_SHA='([a-f0-9]{64})'/m)?.[1];
      if (!pinnedContainer || !pinnedDocker) throw new Error("reader_pins_not_found");
      const live = runCommand(ctx, "docker", ["inspect", "--format", "{{.Id}}", "nodered"]).trim();
      const binary = crypto.createHash("sha256").update(fs.readFileSync(ctx.dockerBinaryPath)).digest("hex");
      // The legacy diagnostics reader only reaches Node-RED from one allowed return peer (19/11/2026:
      // the allowed address was stale for days and project_files kept reporting the runtime unavailable).
      const allow = runCommand(ctx, "systemctl", ["show", "raspberry-nodered-diagnostics.service", "--property=IPAddressAllow", "--value"]);
      const address = runCommand(ctx, "docker", ["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", "nodered"]).trim();
      const peers = allow.trim().split(/\s+/).filter((entry) => /^[0-9.]+\/32$/.test(entry) && !entry.startsWith("127."));
      return { container_matches: live === pinnedContainer, docker_binary_matches: binary === pinnedDocker,
        reader_peer_matches: Boolean(address) && peers.some((entry) => entry === `${address}/32`) };
    },
  },
  {
    id: "zigbee.batteries",
    origin: "latest recorded battery level of each Zigbee2MQTT device (names from its configuration, levels from the recorder, read-only)",
    collect(ctx) {
      // The IR controller died on 18/11 without any warning. Only device names and levels leave here.
      const config = fs.readFileSync(path.join(ctx.repoRoot, "zigbee2mqtt", "configuration.yaml"), "utf8");
      const names = [...config.matchAll(/^\s*friendly_name:\s*([a-z0-9_]+)\s*$/gim)].map((match) => match[1]);
      if (!names.length) return { levels: [] };
      const list = names.map((name) => `'sensor.${name}_battery'`).join(",");
      const out = runCommand(ctx, "sqlite3", ["-readonly", path.join(ctx.repoRoot, "homeassistant", "home-assistant_v2.db"),
        `select m.entity_id||'|'||s.state from states_meta m join states s on s.state_id=(select state_id from states where metadata_id=m.metadata_id order by last_updated_ts desc limit 1) where m.entity_id in (${list});`]);
      const levels = out.split("\n").map((line) => line.match(/^sensor\.([a-z0-9_]+)_battery\|(.*)$/)).filter(Boolean)
        .map((match) => ({ name: match[1], percent: /^[0-9]+(\.[0-9]+)?$/.test(match[2]) ? Number(match[2]) : null }));
      return { levels };
    },
  },
  {
    id: "zigbee.devices_offline",
    origin: "Zigbee2MQTT last contact, friendly names and Node-RED lighting service state, read-only",
    collect(ctx) {
      // 19/11/2026: two mains-powered routers and a battery IR controller went silent and
      // nothing noticed; coordinator recovery only covers the coordinator. Report names,
      // kinds and ages only, never keys or addresses.
      const base = path.join(ctx.repoRoot, "zigbee2mqtt");
      const rows = fs.readFileSync(path.join(base, "database.db"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const names = new Map();
      const config = fs.readFileSync(path.join(base, "configuration.yaml"), "utf8");
      // Only a complete, unambiguous name can identify a lighting episode.
      const counts = new Map();
      for (const match of config.matchAll(/^[ \t]*'?(0x[0-9a-f]{16})'?:[ \t]*\r?\n[ \t]*friendly_name:[ \t]*([^\s#]+(?:[ \t]+[^\s#]+)*)[ \t]*$/gim)) {
        names.set(match[1].toLowerCase(), match[2]);
        counts.set(match[2], (counts.get(match[2]) ?? 0) + 1);
      }
      // The host collector runs outside Node-RED and cannot use flow.get().
      // Project its durable verdict only. Never reconstruct schedules or count failures here.
      let service;
      try {
        const file = path.join(ctx.repoRoot, "nodered/context/ce258dec9814b96b/flow.json");
        const snapshot = boundedTail(file, ctx.policy.budget.max_source_bytes);
        const journal = !snapshot.truncated && JSON.parse(snapshot.text)?.external_service_v1;
        if (journal?.version === 1) service = journal.devices;
      } catch {
        // Unavailable or malformed context cannot suppress any alarm. Never export parser input.
      }
      const devices = rows.filter((row) => row.type !== "Coordinator").map((row) => {
        const name = names.get(String(row.ieeeAddr).toLowerCase());
        const entry = counts.get(name) === 1 ? service?.[name] : undefined;
        // A later radio contact invalidates an old snapshot even before the next context flush.
        const excluded = entry?.state === "out_of_service" && entry.returned_at === null &&
          Number.isSafeInteger(entry.entered_at) && entry.entered_at <= ctx.now &&
          Number.isSafeInteger(row.lastSeen) && row.lastSeen > 0 && row.lastSeen <= entry.entered_at &&
          typeof entry.episode_id === "string" && entry.episode_id.endsWith("_" + name);
        return {
          name: name ?? "dispositivo sem nome",
          mains: /mains/i.test(String(row.powerSource ?? "")),
          silent_minutes: Number.isFinite(row.lastSeen) ? Math.round((ctx.now - row.lastSeen) / 60000) : null,
          ...(excluded ? { out_of_service: true } : {}),
        };
      });
      return { devices };
    },
  },
  {
    id: "nodered_admin.chain_drift",
    origin: "status of the read-only Node-RED administration chain drift check",
    collect(ctx) {
      const tail = boundedTail(ctx.resolvePath(ctx.policy.paths.nodered_admin_drift_status), 16384);
      const status = JSON.parse(tail.text);
      const ledgers = status.checks?.ledger_schemas ?? {};
      const container = status.checks?.container ?? {};
      const drifted = [
        ...Object.entries(ledgers).filter(([, v]) => v.state !== "aligned").map(([name, v]) => `ledger:${name}:${v.state}`),
        ...Object.entries(container).filter(([name, v]) => name !== "collection_error" && v !== "aligned").map(([name, v]) => `container:${name}:${v}`),
        ...(status.checks?.guard_pins === "aligned" ? [] : [`guard_pins:${status.checks?.guard_pins ?? "unknown"}`]),
        // Every other check the drift timer reports (17/11: session_cleanup_pins drifted after
        // the docker-ce upgrade replaced the container's ancestor binaries) must be named too;
        // otherwise the recommendation says "drift" with an empty list.
        ...Object.entries(status.checks ?? {})
          .filter(([name]) => !["ledger_schemas", "container", "guard_pins"].includes(name))
          .map(([name, value]) => [name, typeof value === "string" ? value : value?.state ?? "unknown"])
          .filter(([, state]) => state !== "aligned")
          .map(([name, state]) => `${name}:${state}`),
      ].sort();
      return { state: status.state, drifted, age_hours: Math.round((Date.now() - tail.mtimeMs) / 36e5 * 10) / 10 };
    },
  },
  {
    id: "ai.codex_account",
    origin: "read-only Codex/ChatGPT account usage (account/read, account/rateLimits/read) through the fixed broker",
    collect(ctx) {
      // The installed service selects the operator. Cron may have a different HOME.
      // On a transport failure never retry against the caller's personal daemon.
      const [command, ...args] = ctx.accountServiceInstalled
        ? ["/usr/bin/sudo", "-n", "-u", "raspberry-mcp", "--", "/usr/bin/nc", "-N", "-w", "10", "-U", "/run/raspberry-mcp/codex-account.sock"]
        : [process.execPath, path.join(ctx.repoRoot, "scripts/raspberry-mcp/codex-account-status/broker.cjs")];
      const r = ctx.run(command, args, { input: '{"name":"codex_account_status"}\n', encoding: "utf8", timeout: 15000, maxBuffer: 8192 });
      if (r.status !== 0 || r.error) throw new Error("codex_account_probe_failed");
      const v = JSON.parse(r.stdout);
      if (v?.source !== "fixed_codex_account_status_broker") throw new Error("codex_account_response_invalid");
      if (v.state !== "observed") throw new Error(v.collection_error || "codex_account_unknown");
      return { reason: v.reason, plan: v.plan, usage_allowed: v.usage_allowed, limit_reached_type: v.limit_reached_type,
        paid_credits_available: v.paid_credits_available, resets_at: v.resets_at };
    },
  },
  {
    id: "host.update_protections",
    origin: "docker info and the cgroup v2 root controllers",
    collect(ctx) {
      // Protections that keep the house up and memory bounded during nightly updates.
      const live = runCommand(ctx, "docker", ["info", "--format", "{{.LiveRestoreEnabled}}"]).trim();
      if (live !== "true" && live !== "false") throw new Error("docker_live_restore_unreadable");
      const controllers = fs.readFileSync(ctx.cgroupControllersPath, "utf8").trim().split(/\s+/);
      return { docker_live_restore: live === "true", cgroup_memory_controller: controllers.includes("memory") };
    },
  },
  {
    id: "ai.client_execution_policy",
    origin: "Root-installed client policy of the task terminal observer (read-only, world-readable)",
    collect(ctx) {
      // Eva's standing continuation depends on this sealed policy. Report only its state
      // fields, never the allowed tools, identity recipe or workflows.
      const stat = fs.statSync(ctx.clientPolicyPath);
      const value = JSON.parse(fs.readFileSync(ctx.clientPolicyPath, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("client_policy_unreadable");
      const expires = value.expires_at;
      return {
        enabled: value.enabled === true,
        revoked: value.revoked !== false,
        expires_at: typeof expires === "number" ? new Date(expires * 1000).toISOString() : null,
        expired: typeof expires === "number" && expires * 1000 <= ctx.now,
        approval_recorded: typeof value.approval_sha256 === "string" && /^[a-f0-9]{64}$/.test(value.approval_sha256),
        changed_hours_ago: Math.round((ctx.now - stat.mtimeMs) / 360000) / 10,
      };
    },
  },
  {
    id: "docker.update_recovery",
    origin: "presence and state of the private Docker update recovery record (never its contents)",
    collect(ctx) {
      // 20/11/2026: a failed containers stage left this record pending; after the manual revert
      // the next stage would have aborted ("Unresolved Docker update recovery record") and held
      // every container update with nothing alerting. Only state fields leave this source.
      const dir = path.join(ctx.repoRoot, ".local-secrets");
      fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK); // an unreadable folder is a collection gap, not "no record"
      const file = path.join(dir, "docker-update-recovery.json");
      if (!fs.existsSync(file)) return { pending: false };
      const value = JSON.parse(fs.readFileSync(file, "utf8"));
      const service = typeof value.failed_service === "string" && /^[a-z0-9_-]{1,64}$/.test(value.failed_service) ? value.failed_service : null;
      return { pending: true, status: value.status === "failed" ? "failed" : "other", failed_service: service,
        age_hours: Math.round((ctx.now - fs.statSync(file).mtimeMs) / 360000) / 10 };
    },
  },
  {
    id: "ci.public",
    origin: "gh run list on main (GitHub Actions, read-only)",
    collect(ctx) {
      // Latest completed runs of the public validation on main, newest first.
      const rows = JSON.parse(runCommand(ctx, "gh", ["run", "list", "--branch", "main", "--limit", "20",
        "--json", "conclusion,status,headSha,createdAt,workflowName"]));
      if (!Array.isArray(rows)) throw new Error("ci_runs_unreadable");
      const done = rows.filter((r) => r.status === "completed" && r.workflowName === "public-validation");
      let failures = 0;
      while (failures < done.length && done[failures].conclusion === "failure") failures += 1;
      const first = failures ? done[failures - 1] : null;
      return {
        latest_conclusion: done[0]?.conclusion ?? null,
        latest_commit: done[0]?.headSha?.slice(0, 7) ?? null,
        consecutive_failures: failures,
        failing_since_commit: first?.headSha?.slice(0, 7) ?? null,
        failing_since: first?.createdAt ?? null,
      };
    },
  },
  {
    id: "workers.stale_markers",
    origin: "processing markers under the Home Assistant trigger directories",
    collect(ctx) {
      const base = path.join(ctx.repoRoot, "homeassistant");
      const markers = [];
      for (const dir of fs.readdirSync(base).filter((name) => /^\.[a-z0-9-]+-trigger$/.test(name))) {
        // Every in-flight marker counts, including per-kind ones such as
        // build-cache-processing; an absent marker is the normal state.
        let names = [];
        try { names = fs.readdirSync(path.join(base, dir)).filter((name) => /^(?:[a-z0-9-]+-)?processing$/.test(name)); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
        for (const name of names.sort()) {
          try {
            const stat = fs.lstatSync(path.join(base, dir, name));
            markers.push({ trigger: name === "processing" ? dir : `${dir}/${name}`, age_minutes: Math.round((ctx.now - stat.mtimeMs) / 60000) });
          } catch { /* removed between listing and stat */ }
        }
      }
      return { markers };
    },
  },
  {
    id: "host.hardware",
    origin: "device-tree power data, the rpi_volt under-voltage alarm and kernel messages of the last 24 h (counts only)",
    collect(ctx) {
      // 05/12/2026: the power supply negotiated only 900 mA for weeks and nothing said so.
      // Kernel lines are reduced to counts per category; no device text leaves here.
      const power = (name) => {
        try {
          const bytes = fs.readFileSync(ctx.procPath(path.join("device-tree", "chosen", "power", name)));
          return bytes.length === 4 ? bytes.readUInt32BE(0) : null;
        } catch { return null; }
      };
      let undervoltageAlarm = null;
      const hwmon = path.join(ctx.sysRoot, "class", "hwmon");
      for (const entry of fs.existsSync(hwmon) ? fs.readdirSync(hwmon) : []) {
        try {
          if (fs.readFileSync(path.join(hwmon, entry, "name"), "utf8").trim() !== "rpi_volt") continue;
          undervoltageAlarm = fs.readFileSync(path.join(hwmon, entry, "in0_lcrit_alarm"), "utf8").trim() === "1";
        } catch { /* sensor without the alarm file */ }
      }
      const since = ctx.now - 24 * 3600000;
      const kernel = Object.fromEntries(Object.keys(KERNEL_EVENTS).map((name) => [name, 0]));
      for (const line of runCommand(ctx, "dmesg", ["--time-format", "iso"]).split("\n")) {
        const at = Date.parse(line.split(" ", 1)[0].replace(/,(\d{3})\d*/, ".$1"));
        if (!Number.isFinite(at) || at < since) continue;
        for (const [name, pattern] of Object.entries(KERNEL_EVENTS)) if (pattern.test(line)) kernel[name] += 1;
      }
      return {
        max_current_ma: power("max_current"), usb_max_current_enable: power("usb_max_current_enable"),
        usb_over_current_detected: power("usb_over_current_detected"), sd_overcurrent: power("sd_overcurrent"),
        undervoltage_alarm: undervoltageAlarm, kernel_24h: kernel,
      };
    },
  },
  {
    id: "storage.slowness_trend",
    origin: "mounted root from procfs and sysfs; host memory guardian result-history.log and daily-storage.log",
    collect: collectStorageTrend,
  },
  {
    id: "zigbee.link_quality",
    origin: "Zigbee route map sensors in the Home Assistant recorder (link quality per device over 24 h, read-only)",
    collect(ctx) {
      // Weak links fail first when a router is switched off at the wall; seeing them early
      // gives time to move a router instead of discovering it when a light stops answering.
      const db = path.join(ctx.repoRoot, "homeassistant", "home-assistant_v2.db");
      const since = Math.floor((ctx.now - 24 * 3600000) / 1000);
      const rows = runCommand(ctx, "sqlite3", ["-readonly", db,
        "select substr(m.entity_id,24)||'|'||count(*)||'|'||round(avg(cast(s.state as real)))||'|'||min(cast(s.state as real)) " +
        "from states s join states_meta m on m.metadata_id=s.metadata_id where m.entity_id like 'sensor.zigbee_coverage_%' " +
        `and s.last_updated_ts > ${since} and s.state glob '[0-9]*' group by m.entity_id;`]);
      const devices = rows.split("\n").map((line) => line.match(/^([a-z0-9_]+)\|(\d+)\|([0-9.]+)\|([0-9.]+)$/)).filter(Boolean)
        .map((m) => ({ name: m[1], samples: Number(m[2]), average_lqi: Number(m[3]), minimum_lqi: Number(m[4]) }));
      const latest = runCommand(ctx, "sqlite3", ["-readonly", db,
        "select a.shared_attrs from states_meta m join states s on s.state_id=(select state_id from states where metadata_id=m.metadata_id " +
        "order by last_updated_ts desc limit 1) join state_attributes a on a.attributes_id=s.attributes_id where m.entity_id='sensor.zigbee_coverage';"]).trim();
      let withoutLink = [];
      let scannedAt = null;
      try {
        const attrs = JSON.parse(latest);
        withoutLink = String(attrs.devices_without_link ?? "").split(/[,\s]+/).filter((name) => /^[a-z0-9_]+$/.test(name));
        scannedAt = typeof attrs.scanned_at === "string" ? attrs.scanned_at : null;
      } catch { /* map not published yet */ }
      return { devices, without_link: withoutLink, map_age_hours: scannedAt ? Math.round((ctx.now - Date.parse(scannedAt)) / 360000) / 10 : null };
    },
  },
  {
    id: "nodered.published_gap",
    origin: "published nodered/flows.json (origin/main) compared with the saved local flows",
    collect(ctx) {
      // 22/12/2026: corrected notification texts were on GitHub, green in CI, while production
      // kept sending the old ones. Only tab names and counts leave this source.
      const { commit, gap } = readGap({ repoRoot: ctx.repoRoot, run: ctx.run, timeout: ctx.policy.budget.command_timeout_ms });
      const summary = summarizeGap(gap);
      return { ...summary, commit: commit.slice(0, 8), tabs: summary.tabs.slice(0, 40) };
    },
  },
  {
    id: "repo.limits_headroom",
    origin: "size of the files bounded by publication checks (AGENTS.md, Node-RED functions of size-limited tabs)",
    collect(ctx) {
      const items = measureHeadroom(ctx.repoRoot);
      if (!items.length) throw new Error("limited_files_missing");
      return { items };
    },
  },
];

// Kernel message categories counted by host.hardware. Only the counts are kept.
export const KERNEL_EVENTS = {
  undervoltage: /under-?voltage/i,
  over_current: /over-?current/i,
  storage_io_error: /I\/O error|EXT4-fs error|mmc\d+: (?:timeout|error|card stuck)/i,
  usb_reset: /usb \S+: reset |uas_eh_\w+|USB disconnect/i,
};

export function createContext({ policy, repoRoot = REPO_ROOT, now = Date.now(), run = spawnSync, procRoot = "/proc", sysRoot = "/sys", home = os.homedir(),
  cgroupControllersPath = "/sys/fs/cgroup/cgroup.controllers",
  clientPolicyPath = "/usr/local/lib/raspberry-task-terminal-observer/client-policy.json",
  metadataReaderPath = "/usr/local/lib/raspberry-nodered-runtime-metadata/reader.py",
  accountServiceInstalled = fs.existsSync("/etc/systemd/system/raspberry-codex-account-status.socket"),
  dockerBinaryPath = "/usr/bin/docker" } = {}) {
  return {
    policy, repoRoot, now, run, accountServiceInstalled, sysRoot, cgroupControllersPath, clientPolicyPath, metadataReaderPath, dockerBinaryPath,
    procPath: (name) => path.join(procRoot, name),
    resolvePath: (value) => (value.startsWith("~/") ? path.join(home, value.slice(2)) : value),
  };
}

export function collectEvidence(ctx, sources = SOURCES) {
  const deadline = Date.now() + ctx.policy.budget.max_runtime_seconds * 1000;
  return sources.map((source) => {
    const observedAt = Date.now();
    const base = { id: source.id, origin: source.origin, observed_at: iso(observedAt), age_seconds: 0 };
    if (Date.now() > deadline) return { ...base, revision: null, collection_error: "runtime_budget_exhausted", data: null };
    try {
      const data = source.collect(ctx);
      const serialized = JSON.stringify(data);
      if (Buffer.byteLength(serialized) > ctx.policy.budget.max_source_bytes) throw new Error("source_output_over_budget");
      return { ...base, revision: sha256(serialized).slice(0, 16), collection_error: null, data };
    } catch (error) {
      return { ...base, revision: null, collection_error: redact(error.code ?? error.message).slice(0, 120), data: null };
    }
  });
}

// ------------------------------------------------------------ evaluation --

// Each finding names the evidence it rests on and declares benefit, priority,
// risk of the proposed action and the action itself. `key` is the stable
// identity used for deduplication; `bucket` is the part of the detail whose
// change counts as an aggravation worth announcing again.
export function evaluate(evidence, policy) {
  const by = Object.fromEntries(evidence.map((item) => [item.id, item]));
  const t = policy.thresholds;
  const findings = [];
  const add = (finding) => findings.push({ auto_action: null, bucket: "", ...finding });
  const data = (id) => by[id]?.data ?? null;

  const resources = data("host.resources");
  if (resources) {
    if (resources.disk_used_percent >= t.disk_warn_percent) {
      const high = resources.disk_used_percent >= t.disk_high_percent;
      add({
        key: "host.disk_pressure", priority: high ? "P1" : "P2", risk: "baixo",
        title: `Disco do repositório em ${resources.disk_used_percent}%`,
        benefit: "Evita que validações, backups e atualizações sejam recusados por falta de espaço.",
        proposed_action: "Rodar a manutenção de armazenamento catalogada e revisar imagens e caches antigos.",
        bucket: high ? "high" : "warn", evidence: ["host.resources"],
      });
    }
    if (resources.memory_available_kb !== null && resources.memory_available_kb < t.memory_available_warn_kb) {
      add({
        key: "host.memory_pressure", priority: "P2", risk: "baixo",
        title: `Memória disponível baixa (${Math.round(resources.memory_available_kb / 1024)} MiB)`,
        benefit: "Evita encerramentos por falta de memória e recusas do executor de validação.",
        proposed_action: "Identificar o maior consumidor pelo inventário de processos antes de qualquer reinício.",
        evidence: ["host.resources"],
      });
    }
  }

  const units = data("host.failed_units");
  if (units?.failed_count > 0) {
    const families = Object.entries(units.families).sort(([a], [b]) => a.localeCompare(b));
    const shown = families.slice(0, 3).map(([name, count]) => `${name} (${count})`).join(", ");
    const additional = families.length > 3 ? ` e mais ${families.length - 3} família(s)` : "";
    add({
      key: "host.failed_units", priority: "P3", risk: "baixo",
      title: `${units.failed_count} unidade(s) systemd em estado failed · ${shown}${additional}`,
      benefit: "Remove ruído do diagnóstico e revela falhas reais de serviços por instância.",
      proposed_action: "Ler o journal de cada família, corrigir a causa e só então limpar o estado failed.",
      bucket: `family-summary-v2:${Object.keys(units.families).sort().join(",")}`, evidence: ["host.failed_units"],
      detail: units.families,
    });
  }

  const containers = data("containers.state");
  const bad = containers?.containers.filter((c) => c.unhealthy || c.restarting || c.state === "dead" || (c.state === "exited" && c.exit_code !== 0)) ?? [];
  if (bad.length) {
    add({
      key: "containers.degraded", priority: bad.some((c) => c.unhealthy || c.restarting) ? "P1" : "P2", risk: "médio",
      title: `Contêiner(es) degradado(s): ${bad.map((c) => c.name).sort().join(", ")}`,
      benefit: "Restaura serviços da casa antes que automações dependentes falhem.",
      proposed_action: "Diagnosticar pelo serviço afetado e usar a prévia de reinício existente; não reiniciar a stack.",
      bucket: bad.map((c) => `${c.name}:${c.state}`).sort().join(","), evidence: ["containers.state"],
    });
  }

  const backup = data("backup.git_result");
  if (backup) {
    if (backup.status && backup.status !== "success") {
      add({
        key: "backup.git_last_failed", priority: "P1", risk: "baixo",
        title: `Último backup Git falhou (${backup.reason ?? "motivo não informado"})`,
        benefit: "Sem backup com sucesso as atualizações diárias não são disparadas e a recuperação fica desatualizada.",
        proposed_action: "Consultar a mesma operação e o log, corrigir a causa indicada e pedir novo ciclo pela rota existente.",
        bucket: String(backup.reason), evidence: ["backup.git_result", "backup.git_history"],
        detail: { request_id: backup.request_id, finished_at: backup.finished_at },
      });
    } else if (backup.age_hours > t.backup_max_age_hours) {
      add({
        key: "backup.git_stale", priority: "P2", risk: "baixo",
        title: `Backup Git sem novo resultado há ${Math.round(backup.age_hours)} h`,
        benefit: "Confirma que a agenda noturna continua produzindo ciclos.",
        proposed_action: "Verificar o agendador e o worker de pedidos antes de solicitar um ciclo manual.",
        evidence: ["backup.git_result"],
      });
    }
  }

  const history = data("backup.git_history");
  if (history?.failures_7d >= t.backup_failures_7d_warn) {
    add({
      key: "backup.git_recurring_failures", priority: "P2", risk: "médio",
      title: `${history.failures_7d} falhas de backup Git em 7 dias`,
      benefit: "Elimina a causa recorrente em vez de tratar cada noite isoladamente.",
      proposed_action: "Agrupar as falhas por motivo e corrigir a origem comum; trabalho interativo em andamento no checkout é a causa mais frequente.",
      bucket: Object.keys(history.reasons).sort().join(","), evidence: ["backup.git_history"], detail: history.reasons,
    });
  }

  if (history?.live_only?.oldest_days >= 3 || history?.live_only?.retention_failed) {
    add({
      key: "backup.live_files_unpublished", priority: "P1", risk: "médio",
      title: history.live_only.retention_failed ? "O backup não conseguiu guardar arquivos ativos diferentes da versão publicada"
        : `${history.live_only.files} arquivo(s) ativo(s) diferente(s) da versão publicada há ${history.live_only.oldest_days} dias`,
      benefit: "O conteúdo ativo desses arquivos existe apenas no disco do Raspberry; uma falha do disco o perderia.",
      proposed_action: "Publicar o conteúdo ativo ou concluir a ativação da versão publicada, conforme os caminhos live_differs do log. Não publique um arquivo que a versão publicada tirou do Git.",
      evidence: ["backup.git_history"], detail: history.live_only,
    });
  }

  const workers = data("updates.workers")?.workers;
  if (workers) {
    const stale = Object.entries(workers).filter(([, w]) => w.age_hours > t.update_worker_max_age_hours).map(([name]) => name).sort();
    const failed = Object.entries(workers).filter(([, w]) => w.last_run_failed).map(([name]) => name).sort();
    if (stale.length) {
      add({
        key: "updates.workers_stale", priority: "P2", risk: "baixo",
        title: `Atualizações sem atividade recente: ${stale.join(", ")}`,
        benefit: "Mantém correções de segurança e de estabilidade sendo aplicadas.",
        proposed_action: "Conferir se o backup anterior terminou com sucesso, pois ele libera a etapa de atualizações.",
        bucket: stale.join(","), evidence: ["updates.workers", "backup.git_result"],
      });
    }
    if (failed.length) {
      add({
        key: "updates.workers_failed", priority: "P2", risk: "médio",
        title: `Última execução com falha: ${failed.map((name) => workers[name].last_reason ? `${name} (${workers[name].last_reason})` : name).join(", ")}`,
        benefit: "Evita que uma etapa parcialmente aplicada fique sem verificação.",
        proposed_action: failed.some((name) => /^unsupported_|_unconfirmed$|_blocked$/.test(workers[name].last_reason ?? ""))
          ? "Uma trava de segurança bloqueou a atualização (veja o motivo no título); resolver a compatibilidade antes de liberar a cadeia, que também segura as etapas seguintes."
          : "Ler o recibo da mesma execução e distinguir falha da atualização de falha do backup posterior.",
        bucket: failed.map((name) => `${name}:${workers[name].last_reason ?? "unknown"}`).join(","), evidence: ["updates.workers"],
      });
    }
  }

  const repo = data("repo.state");
  if (repo) {
    if (repo.ahead_of_origin_main > 0) {
      add({
        key: "repo.unpublished_commits", priority: "P2", risk: "baixo",
        title: `${repo.ahead_of_origin_main} commit(s) locais ainda não publicados`,
        benefit: "Mantém o remoto como cópia recuperável do estado atual.",
        proposed_action: "Publicar pelo procedimento canônico depois de confirmar quem é o responsável pelos commits.",
        evidence: ["repo.state"],
      });
    }
    if ((repo.modified + repo.untracked) > 0 && (repo.oldest_change_hours ?? 0) > t.dirty_worktree_warn_hours) {
      add({
        key: "repo.stale_local_changes", priority: "P3", risk: "baixo",
        title: `Alterações locais antigas no checkout (${repo.modified} modificados, ${repo.untracked} novos)`,
        benefit: "Evita que o backup noturno seja reprovado por trabalho inacabado.",
        proposed_action: "Identificar o responsável e concluir, publicar ou mover o trabalho para fora do checkout ativo.",
        evidence: ["repo.state"], detail: { sample_paths: repo.sample_paths },
      });
    }
  }

  const logs = data("logs.sizes");
  const rotate = policy.auto_actions?.catalog?.rotate_worker_log;
  for (const log of logs?.largest ?? []) {
    if (log.bytes < t.log_warn_bytes) continue;
    const eligible = Boolean(rotate?.enabled && rotate.paths.includes(log.name) && log.regular && log.bytes >= rotate.min_bytes);
    add({
      key: `logs.oversized:${log.name}`, priority: "P3", risk: "baixo",
      title: `Log ${log.name} com ${(log.bytes / 1048576).toFixed(1)} MiB`,
      benefit: "Reduz uso de disco e o custo de leitura dos diagnósticos.",
      proposed_action: eligible ? "Rotação automática catalogada, com cópia compactada e reversão." :
        "Fora do catálogo automático: decidir retenção com o responsável pelo log.",
      evidence: ["logs.sizes"], auto_action: eligible ? { id: "rotate_worker_log", params: { path: log.name } } : null,
    });
  }

  const peer = data("executor.peer_binding");
  if (peer && (!peer.accepted || !peer.recent)) {
    add({
      key: "executor.peer_binding_stale", priority: "P1", risk: "médio",
      title: peer.accepted ? "Conferência do executor de tarefas da Eva parou de rodar" : "Executor de tarefas da Eva não foi aceito pela última conferência",
      benefit: "Sem o vínculo, criação e envio de tarefas pela Eva ficam recusados.",
      proposed_action: "Aguardar um ciclo de raspberry-eva-tasks-peer.timer; se persistir, ler o journal do serviço de mesmo nome e seguir a recuperação documentada.",
      bucket: [peer.state, peer.recent].join(","),
      evidence: ["executor.peer_binding"],
    });
  }

  const chain = data("nodered_admin.chain_drift");
  if (chain && (chain.state !== "aligned" || chain.age_hours > t.nodered_admin_drift_max_age_hours)) {
    const drift = chain.state === "drift";
    add({
      key: "nodered_admin.chain_drift", priority: drift ? "P2" : "P3", risk: "baixo",
      title: drift ? `Cadeia administrativa do Node-RED defasada: ${chain.drifted.join(", ") || "item não identificado"}`
        : "Verificação da cadeia administrativa do Node-RED sem resultado atual",
      benefit: "Evita descobrir a recusa do guarda somente na hora de um deploy Node-RED.",
      proposed_action: drift
        ? "Atualizar o guarda ou religar a identidade do contêiner pelo procedimento documentado antes do próximo deploy."
        : "Conferir o timer raspberry-nodered-admin-drift e a leitura do Docker e dos ledgers.",
      bucket: [chain.state, ...chain.drifted].join(","),
      evidence: ["nodered_admin.chain_drift"],
    });
  }

  const ai = data("ai.codex_account");
  if (ai && ai.reason && ai.reason !== "codex_usage_available") {
    const reset = ai.resets_at ? new Date(ai.resets_at) : null;
    const when = reset && Number.isFinite(reset.getTime())
      ? `${reset.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })} (horário de Brasília)` : "horário de reset desconhecido";
    const limit = ai.reason === "codex_usage_limit_reached" || ai.reason === "codex_included_usage_unavailable";
    add({
      key: "ai.codex_usage_unavailable", priority: "P1", risk: "baixo",
      title: limit ? `Créditos do ChatGPT/Codex esgotados até ${when}` : "Conta Codex sem assinatura pessoal aceita",
      benefit: "Explica por que a Eva não consegue criar tarefas, enviar turnos Codex, revisar ou propor reparos, em vez de um erro genérico.",
      proposed_action: limit
        ? `Aguardar o reset (${when}) ou adicionar créditos; até lá tarefas Codex, revisões delegadas e reparos do componente ficam parados.`
        : "Conferir o login do Codex no host; a cota só é aceita com assinatura ChatGPT pessoal.",
      bucket: [ai.reason, ai.resets_at ?? "unknown"].join(","),
      evidence: ["ai.codex_account"],
    });
  }

  const ci = data("ci.public");
  if (ci?.latest_conclusion === "failure") {
    const since = ci.failing_since ? new Date(ci.failing_since) : null;
    const when = since && Number.isFinite(since.getTime())
      ? since.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "horário desconhecido";
    add({
      key: "ci.public_red", priority: "P1", risk: "baixo",
      title: `CI público vermelho em main desde ${ci.failing_since_commit ?? "?"} (${when}, ${ci.consecutive_failures} execução(ões))`,
      benefit: "Publicações seguem direto para main; sem CI verde uma regressão passa despercebida (já ficou 9 dias vermelho sem aviso).",
      proposed_action: "Ler o primeiro teste que falhou com gh run view --log-failed e corrigir antes da próxima publicação.",
      bucket: String(ci.failing_since_commit), evidence: ["ci.public"],
    });
  }

  const protections = data("host.update_protections");
  if (protections && protections.docker_live_restore === false) {
    add({
      key: "host.docker_live_restore_off", priority: "P1", risk: "baixo",
      title: "Docker sem live-restore: reinício ou atualização do motor derruba a casa",
      benefit: "Com live-restore, um upgrade do docker-ce pelo APT ou um reinício do daemon mantém os contêineres rodando (em 17/11 a pilha caiu às 04:03).",
      proposed_action: "Executar sudo scripts/install-docker-live-restore.sh (reload, sem reiniciar contêineres) e conferir docker info.",
      evidence: ["host.update_protections"],
    });
  }
  if (protections && protections.cgroup_memory_controller === false) {
    add({
      key: "host.cgroup_memory_disabled", priority: "P3", risk: "médio",
      title: "Limites de memória dos contêineres são ignorados (controlador de memória do cgroup desligado)",
      benefit: "Com o controlador ativo, testes isolados e contêineres respeitam --memory e uma atualização não consome a RAM do Raspberry.",
      proposed_action: "Decisão do proprietário: acrescentar cgroup_enable=memory ao cmdline.txt e agendar um reboot autorizado.",
      evidence: ["host.update_protections"],
    });
  }

  const pins = data("nodered.admin_chain_pins");
  if (pins && pins.reader_peer_matches === false) {
    add({
      key: "nodered.reader_peer_drift", priority: "P2", risk: "baixo",
      title: "O leitor de diagnóstico do Node-RED não está autorizado a alcançar o endereço atual do contêiner",
      benefit: "Sem isso project_files devolve runtime_observation com runtime_collection_unavailable e a Eva não vê o runtime pelo leitor legado.",
      proposed_action: "Refazer o vínculo pelo catálogo fechado (nodered_plan_reader_binding e nodered_apply_reader_binding, com confirmação); não editar a unidade à mão.",
      evidence: ["nodered.admin_chain_pins"],
    });
  }
  if (pins && (!pins.container_matches || !pins.docker_binary_matches)) {
    const what = [!pins.container_matches && "o contêiner do Node-RED foi recriado", !pins.docker_binary_matches && "o binário do Docker mudou"].filter(Boolean).join(" e ");
    add({
      key: "nodered.admin_chain_pins_drift", priority: "P1", risk: "baixo",
      title: `A leitura do Node-RED pela Eva vai falhar: ${what} desde o vínculo selado`,
      benefit: "A cadeia selada de leitura fixa a identidade do contêiner e o digest do Docker; sem refazer o vínculo, nodered_admin_read responde metadata_closed_response_required.",
      proposed_action: "Refazer o vínculo pelo operador Root revisado (docs/raspberry-mcp/operations.md, seção do vínculo do contêiner e do binário do Docker); não editar a política à mão.",
      evidence: ["nodered.admin_chain_pins"],
    });
  }

  const batteries = data("zigbee.batteries");
  const low = (batteries?.levels ?? []).filter((item) => item.percent !== null && item.percent <= 20);
  if (low.length) {
    add({
      key: "zigbee.batteries_low", priority: "P2", risk: "baixo",
      title: `Bateria baixa em módulo(s) Zigbee: ${low.map((item) => `${item.name} (${item.percent}%)`).join(", ")}`,
      benefit: "Trocar antes de morrer evita perder o botão do portão ou o controlador IR sem aviso (o IR caiu em 18/11 sem alerta).",
      proposed_action: "Trocar a bateria do dispositivo indicado; o nível volta a subir no próximo relato do módulo.",
      evidence: ["zigbee.batteries"],
    });
  }

  const unavailable = data("ha.unavailable_entities");
  if (unavailable?.stale_over_7_days.length) {
    const stale = unavailable.stale_over_7_days;
    const groups = new Map();
    for (const row of stale) {
      const name = row.entity_id.split(".")[1].split("_").slice(0, 2).join("_");
      groups.set(name, (groups.get(name) ?? 0) + 1);
    }
    const top = [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => `${name} (${count})`).join(", ");
    add({
      key: "ha.unavailable_entities_stale", priority: "P3", risk: "baixo",
      title: `${stale.length} entidade(s) indisponível(is) há 7 dias ou mais: ${top}`,
      benefit: "Entidades mortas poluem painéis, mascaram falhas reais (medidor de energia, bateria) e custam estado no recorder.",
      proposed_action: "Separar o que é equipamento fora do ar (religar) do que é órfão (remover do registro de entidades). Mais antiga: " + `${stale[0].entity_id} (${stale[0].days} dias).`,
      evidence: ["ha.unavailable_entities"], detail: { total_unavailable: unavailable.total, sample: stale.slice(0, 12) },
    });
  }

  const zigbee = data("zigbee.devices_offline");
  if (zigbee) {
    // Router on mains: it answers within minutes, so 45 silent minutes is a real loss.
    // Battery device: reports sporadically, so only 36 h of silence counts.
    const lost = zigbee.devices.filter((item) => item.out_of_service !== true &&
      (item.silent_minutes === null || item.silent_minutes > (item.mains ? 45 : 36 * 60)));
    const routers = lost.filter((item) => item.mains);
    if (lost.length) {
      const label = (item) => `${item.name} (${item.mains ? "rede elétrica" : "bateria"}, ${item.silent_minutes === null ? "sem contato registrado" : `${Math.round(item.silent_minutes / 6) / 10} h sem contato`})`;
      add({
        key: "zigbee.devices_offline", priority: routers.length ? "P1" : "P2", risk: "baixo",
        title: `Zigbee sem resposta: ${lost.map(label).join("; ")}`,
        detail: { offline_devices: lost.map(item => item.name).sort() },
        // 19/11/2026: the Node-RED tab monitoramento_zigbee already recovers individual
        // devices (confirmed offline -> route map + bounded configure, 3 attempts / 15 min,
        // alert on exhaustion) and Zigbee2MQTT pings routers every 10 min. Past these
        // thresholds that automatic path has run out, so the action left is physical.
        benefit: "O Node-RED já tenta recuperar cada módulo sozinho (mapa de rotas e reconfiguração, 3 tentativas a cada 15 min) e o Zigbee2MQTT testa os roteadores a cada 10 min; este alerta mostra o que continua sem contato depois disso.",
        proposed_action: "confira a alimentação ou a bateria. Se o módulo continuar sem resposta, verifique a rota Zigbee. Não acione o portão para testar.",
        evidence: ["zigbee.devices_offline"],
      });
    }
  }

  const clientPolicy = data("ai.client_execution_policy");
  if (clientPolicy && (!clientPolicy.enabled || clientPolicy.revoked || clientPolicy.expired || !clientPolicy.approval_recorded)) {
    const why = [!clientPolicy.enabled && "desativada", clientPolicy.revoked && "revogada",
      clientPolicy.expired && "vencida", !clientPolicy.approval_recorded && "sem aprovação registrada"].filter(Boolean).join(", ");
    add({
      key: "ai.client_execution_policy_inactive", priority: "P1", risk: "baixo",
      title: `Política de continuação da Eva ${why}`,
      benefit: "Sem a política aprovada a Eva não continua tarefas nem incidentes sozinha (em 16/11 o desbloqueio dependeu dela).",
      proposed_action: "Conferir com maintenance_capabilities (client_execution_policy) e, se a revogação não foi do proprietário, reinstalar a política pelo operador Root revisado.",
      evidence: ["ai.client_execution_policy"],
    });
  }

  const recovery = data("docker.update_recovery");
  if (recovery?.pending) {
    add({
      key: "docker.update_recovery_pending", priority: "P2", risk: "baixo",
      title: `Registro de recuperação do Docker pendente${recovery.failed_service ? " (" + recovery.failed_service + ")" : ""} há ${recovery.age_hours} h`,
      benefit: "Enquanto existir, a próxima etapa de contêineres aborta e segura todas as atualizações de imagem.",
      proposed_action: "Conferir se as imagens em execução batem com o compose e se tudo está saudável; então arquivar o registro e limpá-lo pelo módulo docker-update-recovery (passo a passo no BACKLOG-GUIA).",
      evidence: ["docker.update_recovery"],
    });
  }

  const markers = data("workers.stale_markers")?.markers.filter((m) => m.age_minutes > t.stale_marker_minutes) ?? [];
  if (markers.length) {
    add({
      key: "workers.stale_processing", priority: "P2", risk: "médio",
      title: `Pedido em processamento há muito tempo: ${markers.map((m) => m.trigger).sort().join(", ")}`,
      benefit: "Destrava a fila do worker sem repetir um efeito de resultado incerto.",
      proposed_action: "Consultar a mesma operação e o recibo antes de qualquer nova tentativa.",
      bucket: markers.map((m) => m.trigger).sort().join(","), evidence: ["workers.stale_markers"],
    });
  }

  const hardware = data("host.hardware");
  if (hardware) {
    const k = hardware.kernel_24h ?? {};
    if (hardware.undervoltage_alarm || k.undervoltage > 0 || k.over_current > 0 || hardware.usb_over_current_detected > 0 || hardware.sd_overcurrent > 0) {
      add({
        key: "host.power_faults", priority: "P1", risk: "baixo",
        title: `Raspberry com falha de alimentação: ${[hardware.undervoltage_alarm && "subtensão agora", k.undervoltage > 0 && `${k.undervoltage} aviso(s) de subtensão em 24 h`,
          (k.over_current > 0 || hardware.usb_over_current_detected > 0 || hardware.sd_overcurrent > 0) && "sobrecorrente em USB ou no cartão"].filter(Boolean).join(", ")}`,
        benefit: "Subtensão corrompe o cartão ou o SSD e trava a casa sem aviso; descobrir antes evita perder o sistema.",
        proposed_action: "Usar a fonte oficial de 27 W direto na tomada, sem extensão, e tirar do USB o que puxa muita corrente; não é preciso reiniciar.",
        bucket: [hardware.undervoltage_alarm, k.undervoltage > 0, k.over_current > 0].join(","), evidence: ["host.hardware"],
      });
    }
    if (Number.isFinite(hardware.max_current_ma) && hardware.max_current_ma < t.power_min_current_ma) {
      add({
        key: "host.power_supply_limited", priority: "P2", risk: "baixo",
        title: `Fonte do Raspberry negocia só ${hardware.max_current_ma} mA (USB limitado a 600 mA)`,
        benefit: "Com a fonte oficial de 27 W (5 A) as portas USB entregam 1,6 A; sem ela, um SSD USB pode desligar no meio de uma escrita.",
        proposed_action: "Trocar pela fonte oficial de 27 W e conferir que max_current passou a 5000; não ligar o SSD antes disso.",
        bucket: String(hardware.max_current_ma), evidence: ["host.hardware"],
      });
    }
    if (k.storage_io_error > 0 || k.usb_reset > 0) {
      add({
        key: "host.storage_kernel_errors", priority: k.storage_io_error > 0 ? "P1" : "P2", risk: "baixo",
        title: `Kernel registrou em 24 h: ${[k.storage_io_error > 0 && `${k.storage_io_error} erro(s) de leitura ou escrita no disco`, k.usb_reset > 0 && `${k.usb_reset} reinício(s) ou desconexão(ões) USB`].filter(Boolean).join(" e ")}`,
        benefit: "Erros de disco e quedas USB costumam aparecer dias antes de uma falha completa do cartão, do SSD ou do adaptador Zigbee.",
        proposed_action: "Conferir o backup mais recente e o dispositivo indicado no log do kernel; se repetir, planejar a troca do disco ou do cabo.",
        bucket: [k.storage_io_error > 0, k.usb_reset > 0].join(","), evidence: ["host.hardware"],
      });
    }
  }

  const trend = data("storage.slowness_trend");
  if (trend?.gap) {
    add({
      key: "storage.observation_gap", priority: "P3", risk: "baixo",
      title: trend.gap === "root_media_unknown" ? "Mídia do disco raiz não identificada" : "Leituras do disco raiz insuficientes na revisão",
      benefit: "A recomendação de armazenamento depende de leituras atribuídas ao disco raiz em uso.",
      proposed_action: "Conferir qual disco sustenta a raiz e se o guardião registra leituras para essa mídia.",
      bucket: trend.gap, evidence: ["storage.slowness_trend"],
    });
  }
  const media = trend?.active_disk?.kind;
  if (media && (trend.last_7d.stalls >= t.storage_stalls_7d_warn || trend.last_7d.slow >= t.storage_slow_7d_warn)) {
    const stalls = trend.last_7d.stalls >= t.storage_stalls_7d_warn;
    add({
      key: media === "sd_card" ? "storage.slowness_trend" : "storage.active_disk_slowness",
      priority: stalls ? "P2" : "P3", risk: "baixo",
      title: `${STORAGE_MEDIA[media]} do sistema lento em ${trend.last_7d.slow} leitura(s) atribuídas nos últimos 7 dias${stalls ? `, com ${trend.last_7d.stalls} trava(s)` : ""}`,
      benefit: "Detectar lentidão no disco raiz permite investigar antes de uma interrupção prolongada.",
      proposed_action: media === "sd_card" ? "Planejar a migração do cartão SD em uso para SSD e evitar carga intensa de disco até a troca."
        : "Verificar a latência, os erros do kernel e a conexão do disco raiz em uso.",
      bucket: `${media}:${trend.active_disk.device}:${stalls ? "stalls" : "slow"}`, evidence: ["storage.slowness_trend"],
      detail: { ...trend.last_7d, previous_slow: trend.previous_7d.slow },
    });
  }

  const links = data("zigbee.link_quality");
  if (links) {
    const offline = new Set((data("zigbee.devices_offline")?.devices ?? [])
      .filter((item) => item.silent_minutes === null || item.silent_minutes > (item.mains ? 45 : 36 * 60)).map((item) => item.name));
    const weak = links.devices.filter((item) => item.average_lqi < t.zigbee_weak_lqi && !offline.has(item.name));
    const noRoute = links.without_link.filter((name) => !offline.has(name));
    if (weak.length || noRoute.length) {
      add({
        key: "zigbee.weak_links", priority: "P3", risk: "baixo",
        title: `Sinal Zigbee fraco: ${[...weak.map((item) => `${item.name} (média ${item.average_lqi})`), ...noRoute.map((name) => `${name} (sem rota no mapa)`)].join(", ")}`,
        benefit: "Módulos com sinal fraco são os primeiros a cair quando um roteador é desligado no interruptor; dá tempo de reforçar a malha antes.",
        proposed_action: "Manter ligados os roteadores próximos (lâmpadas e tomadas Zigbee) ou aproximar um roteador; não acionar portão nem fechaduras para testar.",
        bucket: [...weak.map((item) => item.name), ...noRoute].sort().join(","), evidence: ["zigbee.link_quality", "zigbee.devices_offline"],
      });
    }
    if (links.map_age_hours !== null && links.map_age_hours > t.zigbee_map_max_age_hours) {
      add({
        key: "zigbee.route_map_stale", priority: "P3", risk: "baixo",
        title: `Mapa de rotas Zigbee sem atualização há ${links.map_age_hours} h`,
        benefit: "Sem o mapa, sinal fraco e módulos sem rota deixam de ser vistos.",
        proposed_action: "Conferir a aba monitoramento_zigbee do Node-RED e o Zigbee2MQTT; não reiniciar o coordenador para testar.",
        evidence: ["zigbee.link_quality"],
      });
    }
  }

  const gap = data("nodered.published_gap");
  if (gap?.pending > 0) {
    const names = gap.tabs.slice(0, 5).map((tab) => `${tab.name} (${tab.nodes})`).join(", ");
    const more = gap.tabs.length > 5 ? ` e mais ${gap.tabs.length - 5} aba(s)` : "";
    add({
      key: "nodered.published_not_deployed", priority: "P2", risk: "médio",
      title: `Node-RED: ${gap.pending} nó(s) com diferenças entre GitHub e arquivo local`,
      benefit: `${gap.missing} ausentes no arquivo local, ${gap.changed} com campos diferentes e ${gap.extra} só no arquivo local.`,
      proposed_action: `Conferir grafo carregado e revisar as diferenças antes de implantar: ${names}${more}. ` +
        "Use node scripts/flow-delivery-gap.mjs para conferir a lista por nó.",
      // A new tab in the gap is worth announcing again; a different count is not.
      bucket: `saved-graph-v2:${gap.tabs.map((tab) => tab.name).sort().join("|")}`.slice(0, 400), evidence: ["nodered.published_gap"],
    });
  }

  const headroom = (data("repo.limits_headroom")?.items ?? []).filter((item) => item.percent >= t.headroom_warn_percent);
  if (headroom.length) {
    add({
      key: "repo.limits_headroom", priority: "P3", risk: "baixo",
      title: `Perto do limite de publicação: ${headroom.map((item) => `${item.id} (${item.percent}%)`).join(", ")}`,
      benefit: "Enxugar antes evita que uma correção urgente seja recusada pelos testes de pré-publicação.",
      proposed_action: "Na próxima mudança desses arquivos, mover lógica para nós visuais ou dividir a função; conferir com node scripts/limits-headroom.mjs.",
      bucket: headroom.map((item) => item.id).sort().join(","), evidence: ["repo.limits_headroom"],
    });
  }

  const failedSources = evidence.filter((item) => item.collection_error).map((item) => item.id).sort();
  if (failedSources.length) {
    add({
      key: "review.collection_gaps", priority: "P3", risk: "baixo",
      title: `Fontes sem coleta nesta revisão: ${failedSources.join(", ")}`,
      benefit: "Torna explícito o que a revisão não conseguiu observar.",
      proposed_action: "Verificar permissão e disponibilidade das fontes; ausência de coleta não é confirmação de saúde.",
      bucket: failedSources.join(","), evidence: failedSources,
    });
  }

  return findings.map((finding) => ({
    ...finding,
    id: `rec-${sha256(finding.key).slice(0, 12)}`,
    signature: sha256(`${finding.key}|${finding.priority}|${finding.bucket}`).slice(0, 16),
    evidence: finding.evidence.map((id) => ({ id, revision: by[id]?.revision ?? null, observed_at: by[id]?.observed_at ?? null,
      collection_error: by[id]?.collection_error ?? null })),
  }));
}

// ---------------------------------------------------------------- ledger --

export function emptyLedger() {
  return { schema: LEDGER_SCHEMA, revision: 0, recommendations: {}, events: [], runs: [], actions: [],
    notification: { digest: null, published_at: null, pending: false } };
}

function withLock(stateDir, body) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lock = path.join(stateDir, "lock");
  const acquire = () => {
    try {
      const fd = fs.openSync(lock, "wx", 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return false;
    }
  };
  if (!acquire()) {
    // Reclaim only a lock whose owner is gone; a live owner means "busy".
    let owner = NaN;
    try { owner = Number(fs.readFileSync(lock, "utf8")); } catch { /* raced with release */ }
    let alive = false;
    if (Number.isInteger(owner) && owner > 0) {
      try { process.kill(owner, 0); alive = true; } catch (error) { alive = error.code === "EPERM"; }
    }
    if (alive) throw new Error("review_busy");
    try { fs.unlinkSync(lock); } catch { /* another process reclaimed it */ }
    if (!acquire()) throw new Error("review_busy");
  }
  const release = () => { try { fs.unlinkSync(lock); } catch { /* already gone */ } };
  let result;
  try { result = body(); } catch (error) { release(); throw error; }
  // An asynchronous body keeps the lock until it settles.
  if (result && typeof result.then === "function") return result.finally(release);
  release();
  return result;
}

export function readLedger(stateDir) {
  try {
    const ledger = JSON.parse(fs.readFileSync(path.join(stateDir, "ledger.json"), "utf8"));
    if (ledger.schema !== LEDGER_SCHEMA) throw new Error("ledger_schema_unknown");
    return ledger;
  } catch (error) {
    if (error.code === "ENOENT") return emptyLedger();
    throw error;
  }
}

function writeLedger(stateDir, ledger, expectedRevision) {
  // Compare-and-swap on the revision read at the start of the transaction.
  const current = readLedger(stateDir);
  if (current.revision !== expectedRevision) throw new Error("ledger_revision_changed");
  ledger.revision = expectedRevision + 1;
  const file = path.join(stateDir, "ledger.json");
  const temporary = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(temporary, "w", 0o600);
  try { fs.writeSync(fd, `${JSON.stringify(ledger, null, 1)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, file);
}

const pushEvent = (ledger, policy, at, type, id, extra = {}) => {
  ledger.events.push({ at: iso(at), type, id, ...extra });
  if (ledger.events.length > policy.history.max_events) ledger.events.splice(0, ledger.events.length - policy.history.max_events);
};

// Merge the current findings into the ledger. Returns the announcements that
// justify a notification: new, aggravated, reminder due, or resolved.
export function reconcile(ledger, findings, evidence, policy, now) {
  const announcements = [];
  const present = new Set(findings.map((finding) => finding.id));
  const failedSources = new Set(evidence.filter((item) => item.collection_error).map((item) => item.id));
  for (const finding of findings) {
    const existing = ledger.recommendations[finding.id];
    const snapshot = {
      id: finding.id, key: finding.key, title: finding.title, priority: finding.priority, risk: finding.risk,
      benefit: finding.benefit, proposed_action: finding.proposed_action, evidence: finding.evidence,
      detail: finding.detail ?? null, auto_action: finding.auto_action, signature: finding.signature, last_seen_at: iso(now),
    };
    if (!existing || existing.status === "resolved") {
      ledger.recommendations[finding.id] = { ...snapshot, status: "open", first_seen_at: iso(now), occurrences: 1,
        announced_at: iso(now), task_ref: null, note: null, reopened: Boolean(existing) };
      pushEvent(ledger, policy, now, existing ? "reopened" : "opened", finding.id, { priority: finding.priority });
      announcements.push({ id: finding.id, reason: existing ? "reopened" : "new" });
      continue;
    }
    const aggravated = PRIORITIES.indexOf(finding.priority) < PRIORITIES.indexOf(existing.priority) ||
      (existing.signature !== finding.signature && finding.priority === "P1");
    Object.assign(existing, snapshot, { occurrences: existing.occurrences + 1 });
    if (existing.status === "dismissed") {
      const expired = existing.dismissed_until && Date.parse(existing.dismissed_until) <= now;
      if (!aggravated && !expired) continue;
      existing.status = "open";
      pushEvent(ledger, policy, now, "dismissal_ended", finding.id, { aggravated });
    }
    const reminderDue = now - Date.parse(existing.announced_at) >= policy.dedupe.remind_after_hours * 3600000;
    if (aggravated || reminderDue) {
      existing.announced_at = iso(now);
      pushEvent(ledger, policy, now, aggravated ? "aggravated" : "reminded", finding.id, { priority: finding.priority });
      announcements.push({ id: finding.id, reason: aggravated ? "aggravated" : "reminder" });
    }
  }
  for (const record of Object.values(ledger.recommendations)) {
    if (present.has(record.id) || record.status === "resolved") continue;
    // A finding that vanished only because its source failed is unknown, not resolved.
    if (record.evidence.some((item) => failedSources.has(item.id))) continue;
    record.status = "resolved";
    record.resolved_at = iso(now);
    pushEvent(ledger, policy, now, "resolved", record.id);
    announcements.push({ id: record.id, reason: "resolved" });
  }
  return announcements;
}

// --------------------------------------------------------- auto actions --

const ACTIONS = {
  // Keeps the newest bytes in place and stores the complete previous content
  // compressed, so the action can be undone while the archive is retained.
  rotate_worker_log: {
    precheck(ctx, config, params, evidence) {
      if (!config.paths.includes(params.path)) return "path_not_in_catalog";
      const disk = evidence.find((item) => item.id === "host.resources")?.data?.disk_used_percent;
      if (!Number.isFinite(disk)) return "disk_state_unknown";
      if (disk >= config.blocked_above_disk_percent) return "disk_too_full_for_archive";
      const stat = fs.lstatSync(path.join(ctx.repoRoot, params.path));
      if (!stat.isFile() || stat.nlink !== 1) return "not_a_plain_file";
      if (stat.size < config.min_bytes) return "below_threshold";
      return null;
    },
    apply(ctx, config, params, stateDir, actionId) {
      const file = path.join(ctx.repoRoot, params.path);
      const archiveDir = path.join(stateDir, "rotated");
      fs.mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
      const before = fs.readFileSync(file);
      const archive = path.join(archiveDir, `${params.path.replace(/^\./, "")}.${actionId}.gz`);
      fs.writeFileSync(archive, zlib.gzipSync(before), { mode: 0o600 });
      const tail = before.subarray(Math.max(0, before.length - config.keep_bytes));
      const firstNewline = tail.indexOf(0x0a);
      const kept = firstNewline >= 0 && tail.length < before.length ? tail.subarray(firstNewline + 1) : tail;
      // Writers append with O_APPEND, so truncating in place keeps them valid.
      fs.truncateSync(file, 0);
      fs.appendFileSync(file, kept);
      const after = fs.statSync(file).size;
      const verified = after <= config.keep_bytes + 65536 &&
        sha256(zlib.gunzipSync(fs.readFileSync(archive))) === sha256(before);
      const own = fs.readdirSync(archiveDir).filter((name) => name.startsWith(`${params.path.replace(/^\./, "")}.`)).sort();
      for (const name of own.slice(0, Math.max(0, own.length - config.max_archives))) fs.unlinkSync(path.join(archiveDir, name));
      return { verified, before_bytes: before.length, after_bytes: after, kept_sha256: sha256(kept),
        archive: path.relative(stateDir, archive) };
    },
    rollback(ctx, record, stateDir) {
      const file = path.join(ctx.repoRoot, record.params.path);
      const archive = path.join(stateDir, record.result.archive);
      const current = fs.readFileSync(file);
      // Only undo when the kept bytes are still the prefix: newer lines are preserved after the restored content.
      const keptLength = Math.min(current.length, record.result.after_bytes);
      if (sha256(current.subarray(0, keptLength)) !== record.result.kept_sha256) throw new Error("log_changed_since_rotation");
      const restored = Buffer.concat([zlib.gunzipSync(fs.readFileSync(archive)), current.subarray(keptLength)]);
      fs.truncateSync(file, 0);
      fs.appendFileSync(file, restored);
      return { restored_bytes: restored.length };
    },
  },
};

export function runAutoActions(ctx, ledger, findings, evidence, stateDir, now) {
  const catalog = ctx.policy.auto_actions?.enabled ? ctx.policy.auto_actions.catalog : {};
  const results = [];
  const perRun = {};
  for (const finding of findings) {
    const request = finding.auto_action;
    const config = request && catalog[request.id];
    if (!config?.enabled || !ACTIONS[request.id]) continue;
    const today = ledger.actions.filter((a) => a.action === request.id && now - Date.parse(a.at) < 86400000 && a.state === "applied_verified").length;
    perRun[request.id] = perRun[request.id] ?? 0;
    const unresolved = ledger.actions.some((a) => a.action === request.id && ["intent", "uncertain", "applied_unverified"].includes(a.state) &&
      JSON.stringify(a.params) === JSON.stringify(request.params));
    if (unresolved) continue;
    const record = { at: iso(now), action: request.id, params: request.params, recommendation: finding.id,
      action_id: sha256(`${request.id}|${JSON.stringify(request.params)}|${now}`).slice(0, 16) };
    let refusal = perRun[request.id] >= config.max_per_run ? "run_limit" :
      today + perRun[request.id] >= config.max_per_day ? "daily_limit" : null;
    try {
      refusal = refusal ?? ACTIONS[request.id].precheck(ctx, config, request.params, evidence);
    } catch (error) {
      refusal = redact(error.code ?? error.message).slice(0, 120);
    }
    ledger.actions.push(record);
    results.push(record);
    if (refusal) {
      record.state = "refused";
      record.reason = refusal;
      continue;
    }
    // The intent is recorded before the effect; an interrupted or failed
    // action stays visible as `uncertain` and is never retried blindly.
    record.state = "intent";
    try {
      record.result = ACTIONS[request.id].apply(ctx, config, request.params, stateDir, record.action_id);
      record.state = record.result.verified ? "applied_verified" : "applied_unverified";
      perRun[request.id] += 1;
    } catch (error) {
      record.state = "uncertain";
      record.reason = redact(error.code ?? error.message).slice(0, 120);
    }
  }
  if (ledger.actions.length > 200) ledger.actions.splice(0, ledger.actions.length - 200);
  return results;
}

// ----------------------------------------------------------- notification --

export function openRecommendations(ledger) {
  return Object.values(ledger.recommendations).filter((record) => OPEN_STATES.has(record.status))
    .sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || a.id.localeCompare(b.id));
}

export function notificationDigest(ledger) {
  return sha256(JSON.stringify(openRecommendations(ledger).map((r) => [r.id, r.priority, r.status, r.signature])));
}

export function renderNotification(ledger, policy, now) {
  const open = openRecommendations(ledger);
  const lines = open.slice(0, policy.notification.max_items).map((r) =>
    `- **${r.priority}** \`${r.id}\` ${r.title}${r.status === "acknowledged" ? ` (em acompanhamento${r.task_ref ? `: ${r.task_ref}` : ""})` : ""}\n` +
    `  Benefício: ${r.benefit}\n  Risco da ação: ${r.risk}. Ação proposta: ${r.proposed_action}`);
  const hidden = open.length - lines.length;
  return {
    title: `Revisão proativa de manutenção: ${open.length} recomendação(ões)`,
    message: redact([
      `Revisão técnica do servidor em ${iso(now)}. Registro rev. ${ledger.revision + 1}.`,
      ...lines,
      hidden > 0 ? `… e mais ${hidden}; consulte o registro completo.` : null,
      "Detalhes e evidências: `node scripts/proactive-maintenance-review.mjs status` e `show <id>`.",
    ].filter(Boolean).join("\n")),
  };
}

export function haRequest(servicePath, body, { tokenFile, host = "127.0.0.1", port = 8123, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    const payload = JSON.stringify(body);
    const request = http.request({ host, port, path: servicePath, method: "POST", timeout: timeoutMs, headers: {
      Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload),
    } }, (response) => {
      response.resume();
      response.on("end", () => (response.statusCode >= 200 && response.statusCode < 300 ? resolve(response.statusCode)
        : reject(new Error(`home_assistant_api_${response.statusCode}`))));
    });
    request.on("timeout", () => request.destroy(new Error("home_assistant_api_timeout")));
    request.on("error", reject);
    request.end(payload);
  });
}

// Private channel: one closed JSON file in the fixed spool that the notification
// collector reads. Nothing is created in Home Assistant, so neither its
// frontend nor a phone ever shows it. `created_at` moves on every publication
// because the collector derives the event revision from it.
export function writeSpoolNotice(directory, id, notice, now) {
  const file = path.join(directory, `${id}.json`);
  if (!notice) {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
    return;
  }
  const body = JSON.stringify({ schema_version: 1, notification_id: id, title: notice.title.slice(0, 200),
    message: notice.message.slice(0, 6000), created_at: iso(now) });
  if (Buffer.byteLength(body) > 16384) throw new Error("private_notice_over_budget");
  const temporary = path.join(directory, `.${id}.${process.pid}.tmp`);
  const fd = fs.openSync(temporary, "wx", 0o640);
  try { fs.fchmodSync(fd, 0o640); fs.writeSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(temporary, file); } catch (error) { fs.rmSync(temporary, { force: true }); throw error; }
}

async function publish(ledger, policy, now, send) {
  const digest = notificationDigest(ledger);
  const channel = policy.notification.channel;
  if (digest === ledger.notification.digest && !ledger.notification.pending && (ledger.notification.channel ?? "home_assistant") === channel) {
    return { state: "unchanged", channel };
  }
  const id = policy.notification.notification_id;
  const notice = openRecommendations(ledger).length === 0 ? null : renderNotification(ledger, policy, now);
  try {
    if (channel === "private_spool") writeSpoolNotice(policy.notification.spool_dir, id, notice, now);
    else if (notice) await send("/api/services/persistent_notification/create", { notification_id: id, ...notice });
    else await send("/api/services/persistent_notification/dismiss", { notification_id: id });
    ledger.notification = { digest, published_at: iso(now), pending: false, channel };
    return { state: "published", channel };
  } catch (error) {
    // Keep the old digest so the next run retries the same announcement once.
    ledger.notification.pending = true;
    return { state: "publication_failed", channel, reason: redact(error.code ?? error.message).slice(0, 120) };
  }
}

// ------------------------------------------------------ owner escalation --
// The owner hears about a recommendation only when it needs a person: it was
// explicitly escalated for a decision, or it has a priority listed in the
// policy and stayed unresolved past the allowed time. Everything else stays in
// the private channel. Recovery withdraws the owner notice.

export function escalatedRecommendations(ledger, policy, now) {
  const rule = policy.owner_escalation;
  return openRecommendations(ledger).filter((record) => record.owner_decision_required === true ||
    (rule.priorities.includes(record.priority) && now - Date.parse(record.first_seen_at) >= rule.unresolved_after_hours * 3600000));
}

export function renderEscalation(ledger, policy, now) {
  const items = escalatedRecommendations(ledger, policy, now);
  const lines = items.slice(0, policy.owner_escalation.max_items).map((r) =>
    `- **${r.priority}** ${r.title}\n  ${r.owner_decision_required ? `O que fazer: Decisão necessária: ${r.owner_decision_note ?? r.proposed_action}`
      : `Sem solução há ${Math.floor((now - Date.parse(r.first_seen_at)) / 3600000)} h na última revisão. O que fazer: ${r.proposed_action}`}`);
  return {
    title: items.length === 1 ? "Servidor: 1 item precisa de atenção" : `Servidor: ${items.length} itens precisam de atenção`,
    message: redact([...lines, items.length > lines.length ? `… e mais ${items.length - lines.length}.` : null,
      "Os demais achados técnicos seguem com a assistente e não geram aviso aqui."].filter(Boolean).join("\n")),
  };
}

async function publishEscalation(ledger, policy, now, send) {
  const rule = policy.owner_escalation;
  ledger.escalation ??= { digest: null, published_at: null, pending: false };
  const items = rule.enabled ? escalatedRecommendations(ledger, policy, now) : [];
  // Refresh the existing owner notice after partial recovery, without treating
  // a shorter list as an aggravation or resending it as silence ages.
  const digest = sha256(JSON.stringify(items.map((r) => {
    const identity = [r.id, r.priority, r.signature, r.owner_decision_required === true];
    if (r.key === "zigbee.devices_offline" && r.detail?.offline_devices) identity.push(r.detail.offline_devices);
    return identity;
  })));
  const empty = sha256("[]");
  if ((digest === ledger.escalation.digest || (digest === empty && ledger.escalation.digest === null)) && !ledger.escalation.pending) {
    return { state: "unchanged", items: items.length };
  }
  try {
    if (items.length) await send("/api/services/persistent_notification/create", { notification_id: rule.notification_id, ...renderEscalation(ledger, policy, now) });
    else await send("/api/services/persistent_notification/dismiss", { notification_id: rule.notification_id });
    for (const record of items) if (!record.escalated_at) { record.escalated_at = iso(now); pushEvent(ledger, policy, now, "escalated_to_owner", record.id, { priority: record.priority }); }
    ledger.escalation = { digest, published_at: iso(now), pending: false };
    return { state: items.length ? "published" : "withdrawn", items: items.length };
  } catch (error) {
    ledger.escalation.pending = true;
    return { state: "publication_failed", items: items.length, reason: redact(error.code ?? error.message).slice(0, 120) };
  }
}

// --------------------------------------------------------- weekly digest --
// 05/12/2026: P2 and P3 items (weak Zigbee links, a power supply below spec,
// limits close to refusing a publish, disk slowness) never reach the owner on
// their own. Once a week, on the first run after the configured local hour,
// the owner gets one Home Assistant notice with what is open and what showed
// up and went away during the week (the near misses). The same notification
// id is replaced every week and withdrawn when there is nothing to report.

function localParts(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now)).map((part) => [part.type, part.value]));
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday), hour: Number(parts.hour),
    day: `${parts.year}-${parts.month}-${parts.day}` };
}

export function weeklyDigestKey(ledger, policy, now) {
  const rule = policy.weekly_digest;
  if (!rule?.enabled) return null;
  const local = localParts(now, rule.time_zone);
  if (local.weekday !== rule.weekday || local.hour < rule.from_hour_local) return null;
  return ledger.weekly_digest?.last_key === local.day ? null : local.day;
}

export function renderWeeklyDigest(ledger, policy, now) {
  const since = now - 7 * 86400000;
  const max = policy.weekly_digest.max_items;
  const open = openRecommendations(ledger);
  const resolved = new Set(ledger.events.filter((event) => event.type === "resolved" && Date.parse(event.at) >= since).map((event) => event.id));
  const nearMisses = [...resolved].map((id) => ledger.recommendations[id]).filter((record) => record?.status === "resolved")
    .sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));
  const lines = [
    `Semana do servidor: ${open.length} pendência(s) aberta(s) e ${nearMisses.length} problema(s) que apareceram e já se resolveram.`,
    open.length ? "**Pendências abertas**" : null,
    ...open.slice(0, max).map((r) => `- **${r.priority}** ${r.title}${Date.parse(r.first_seen_at) >= since ? " (nova nesta semana)" : ""}\n  Ação proposta: ${r.proposed_action}`),
    open.length > max ? `… e mais ${open.length - max}.` : null,
    nearMisses.length ? "**Quase problemas da semana (já resolvidos)**" : null,
    ...nearMisses.slice(0, max).map((r) => `- **${r.priority}** ${r.title}`),
    nearMisses.length > max ? `… e mais ${nearMisses.length - max}.` : null,
    "Itens P1 sem solução há mais de 24 h também chegam em aviso próprio; este resumo é substituído no próximo domingo.",
  ];
  return { title: "Manutenção do servidor: resumo da semana", message: redact(lines.filter(Boolean).join("\n")),
    open: open.length, near_misses: nearMisses.length };
}

async function publishWeeklyDigest(ledger, policy, now, send) {
  const key = weeklyDigestKey(ledger, policy, now);
  if (!key) return { state: "not_due" };
  const { title, message, open, near_misses: nearMisses } = renderWeeklyDigest(ledger, policy, now);
  const id = policy.weekly_digest.notification_id;
  try {
    if (open + nearMisses === 0) await send("/api/services/persistent_notification/dismiss", { notification_id: id });
    else await send("/api/services/persistent_notification/create", { notification_id: id, title, message });
    ledger.weekly_digest = { last_key: key, published_at: iso(now), open, near_misses: nearMisses };
    return { state: open + nearMisses === 0 ? "nothing_to_report" : "published", open, near_misses: nearMisses };
  } catch (error) {
    // last_key stays unchanged, so the next run of the same day retries once more.
    return { state: "publication_failed", reason: redact(error.code ?? error.message).slice(0, 120) };
  }
}

// ------------------------------------------------------------------ run --

export async function runReview({ policy = loadPolicy(), stateDir = DEFAULT_STATE_DIR, ctx, now = Date.now(), dryRun = false,
  publishNotification = true, send } = {}) {
  if (!policy.enabled || fs.existsSync(path.join(stateDir, "disabled"))) {
    return { state: "disabled", reason: policy.enabled ? "revocation_marker_present" : "policy_disabled" };
  }
  const context = ctx ?? createContext({ policy, now });
  const started = Date.now();
  const evidence = collectEvidence(context, context.sources ?? SOURCES);
  const findings = evaluate(evidence, policy);
  if (dryRun) return { state: "dry_run", evidence, findings };
  return withLock(stateDir, async () => {
    const ledger = readLedger(stateDir);
    const revision = ledger.revision;
    const last = ledger.runs.at(-1);
    const actions = runAutoActions(context, ledger, findings, evidence, stateDir, now);
    const announcements = reconcile(ledger, findings, evidence, policy, now);
    let publication = { state: "not_requested" };
    let escalation = { state: "not_requested" };
    let weekly = { state: "not_requested" };
    if (publishNotification && policy.notification.enabled) {
      const tokenFile = path.join(context.repoRoot, ".local-secrets/ha-long-lived-token.txt");
      const deliver = send ?? ((servicePath, body) => haRequest(servicePath, body, { tokenFile }));
      publication = await publish(ledger, policy, now, deliver);
      escalation = await publishEscalation(ledger, policy, now, deliver);
      weekly = await publishWeeklyDigest(ledger, policy, now, deliver);
    }
    ledger.runs.push({
      at: iso(now), duration_ms: Date.now() - started, sources: evidence.length,
      collection_errors: evidence.filter((item) => item.collection_error).map((item) => item.id),
      findings: findings.length, announcements: announcements.length, actions: actions.map((a) => `${a.action}:${a.state}`),
      publication: publication.state, channel: publication.channel ?? null, owner_escalation: escalation.state, weekly_digest: weekly.state,
      previous_run_at: last?.at ?? null,
    });
    if (ledger.runs.length > policy.history.max_runs) ledger.runs.splice(0, ledger.runs.length - policy.history.max_runs);
    writeLedger(stateDir, ledger, revision);
    fs.writeFileSync(path.join(stateDir, "latest-evidence.json"), `${JSON.stringify({ observed_at: iso(now), evidence }, null, 1)}\n`, { mode: 0o600 });
    return { state: "completed", ledger_revision: ledger.revision, findings: findings.length, announcements, actions, publication,
      owner_escalation: escalation, weekly_digest: weekly,
      open: openRecommendations(ledger).map((r) => ({ id: r.id, priority: r.priority, status: r.status, title: r.title })) };
  });
}

// Owner- or executor-driven status changes. `expectedRevision` is optional CAS.
export function updateRecommendation({ stateDir = DEFAULT_STATE_DIR, policy = loadPolicy(), id, status, taskRef = null, note = null,
  expectedRevision = null, ownerDecision = null, now = Date.now() }) {
  if (!["acknowledged", "dismissed", "open"].includes(status)) throw new Error("status_not_allowed");
  if (taskRef !== null && !/^[A-Za-z0-9._:-]{1,96}$/.test(taskRef)) throw new Error("task_ref_invalid");
  return withLock(stateDir, () => {
    const ledger = readLedger(stateDir);
    if (expectedRevision !== null && ledger.revision !== expectedRevision) throw new Error("ledger_revision_changed");
    const record = ledger.recommendations[id];
    if (!record) throw new Error("recommendation_not_found");
    if (record.status === "resolved") throw new Error("recommendation_already_resolved");
    const revision = ledger.revision;
    record.status = status;
    if (ownerDecision !== null) {
      // Explicit request for a human decision: the next run tells the owner.
      record.owner_decision_required = ownerDecision;
      record.owner_decision_note = ownerDecision && note ? redact(note).slice(0, 300) : null;
    }
    record.task_ref = taskRef ?? record.task_ref;
    record.note = note ? redact(note).slice(0, 300) : record.note;
    record.dismissed_until = status === "dismissed" ? iso(now + policy.dedupe.dismiss_default_hours * 3600000) : null;
    pushEvent(ledger, policy, now, ownerDecision === true ? "owner_decision_requested" : status, id, { task_ref: record.task_ref });
    writeLedger(stateDir, ledger, revision);
    return { id, status, task_ref: record.task_ref, owner_decision_required: record.owner_decision_required === true,
      ledger_revision: ledger.revision };
  });
}

export function rollbackAction({ stateDir = DEFAULT_STATE_DIR, policy = loadPolicy(), actionId, ctx, now = Date.now() }) {
  const context = ctx ?? createContext({ policy, now });
  return withLock(stateDir, () => {
    const ledger = readLedger(stateDir);
    const revision = ledger.revision;
    const record = ledger.actions.find((a) => a.action_id === actionId);
    if (!record || record.state !== "applied_verified") throw new Error("action_not_reversible");
    record.rollback = ACTIONS[record.action].rollback(context, record, stateDir);
    record.state = "rolled_back";
    pushEvent(ledger, policy, now, "action_rolled_back", record.recommendation, { action_id: actionId });
    writeLedger(stateDir, ledger, revision);
    return { action_id: actionId, state: record.state, ...record.rollback };
  });
}

// ------------------------------------------------------------------ CLI --

function parseArgs(argv) {
  const options = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json" || arg === "--dry-run" || arg === "--no-publish") options[arg.slice(2)] = true;
    else if (arg.startsWith("--")) { options[arg.slice(2)] = argv[index + 1]; index += 1; }
    else options._.push(arg);
  }
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  const [command = "status", target] = options._;
  const policy = loadPolicy(options.policy ?? DEFAULT_POLICY_PATH);
  const stateDir = options["state-dir"] ?? DEFAULT_STATE_DIR;
  const expectedRevision = options["expected-revision"] === undefined ? null : Number(options["expected-revision"]);
  let output;
  if (command === "run") {
    output = await runReview({ policy, stateDir, dryRun: Boolean(options["dry-run"]), publishNotification: !options["no-publish"] });
  } else if (command === "status") {
    const ledger = readLedger(stateDir);
    output = { ledger_revision: ledger.revision, last_run: ledger.runs.at(-1) ?? null, notification: ledger.notification,
      enabled: policy.enabled && !fs.existsSync(path.join(stateDir, "disabled")),
      owner_escalation: { ...(ledger.escalation ?? { digest: null, published_at: null, pending: false }),
        current: escalatedRecommendations(ledger, policy, Date.now()).map((r) => r.id) },
      open: openRecommendations(ledger).map(({ id, priority, risk, status, title, benefit, proposed_action, task_ref, first_seen_at, last_seen_at, occurrences, owner_decision_required }) =>
        ({ id, priority, risk, status, title, benefit, proposed_action, task_ref, first_seen_at, last_seen_at, occurrences,
          owner_decision_required: owner_decision_required === true })),
      recent_events: ledger.events.slice(-10), recent_actions: ledger.actions.slice(-5) };
  } else if (command === "show") {
    const record = readLedger(stateDir).recommendations[target];
    if (!record) throw new Error("recommendation_not_found");
    output = record;
  } else if (command === "ack") {
    output = updateRecommendation({ stateDir, policy, id: target, status: "acknowledged", taskRef: options.task ?? null, note: options.note ?? null, expectedRevision });
  } else if (command === "dismiss") {
    output = updateRecommendation({ stateDir, policy, id: target, status: "dismissed", note: options.note ?? null, expectedRevision });
  } else if (command === "reopen") {
    output = updateRecommendation({ stateDir, policy, id: target, status: "open", note: options.note ?? null, expectedRevision });
  } else if (command === "escalate") {
    // Keeps the current status; only marks that a person has to decide.
    const current = readLedger(stateDir).recommendations[target];
    if (!current) throw new Error("recommendation_not_found");
    if (!options.note) throw new Error("decision_note_required");
    output = updateRecommendation({ stateDir, policy, id: target, status: current.status === "dismissed" ? "open" : current.status,
      note: options.note, ownerDecision: true, expectedRevision });
  } else if (command === "retire-legacy-notice") {
    // One-off removal of the Home Assistant notice used before the private
    // channel. Run it only after the private notice was read through the MCP.
    const legacy = "proactive_maintenance_review";
    if (policy.notification.channel !== "private_spool") throw new Error("private_channel_not_active");
    if (readLedger(stateDir).notification.channel !== "private_spool") throw new Error("private_publication_not_recorded");
    await haRequest("/api/services/persistent_notification/dismiss", { notification_id: legacy },
      { tokenFile: path.join(REPO_ROOT, ".local-secrets/ha-long-lived-token.txt") });
    output = { state: "legacy_notice_dismissed", notification_id: legacy };
  } else if (command === "sources") {
    output = SOURCES.map(({ id, origin }) => ({ id, origin }));
  } else if (command === "evidence") {
    const source = SOURCES.find((item) => item.id === target);
    if (!source) throw new Error("source_not_registered");
    const [item] = collectEvidence(createContext({ policy }), [source]);
    const text = JSON.stringify(item);
    if (Buffer.byteLength(text) > policy.budget.max_evidence_output_bytes) throw new Error("evidence_over_output_budget");
    output = item;
  } else if (command === "rollback-action") {
    output = rollbackAction({ stateDir, policy, actionId: target });
  } else {
    throw new Error("unknown_command");
  }
  process.stdout.write(`${JSON.stringify(output, null, options.json ? 0 : 1)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${JSON.stringify({ state: "error", reason: redact(error.message).slice(0, 160) })}\n`);
    process.exit(error.message === "review_busy" ? 75 : 1);
  });
}
