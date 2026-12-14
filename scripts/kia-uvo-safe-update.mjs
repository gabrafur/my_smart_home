#!/usr/bin/env node

import {beginWindow,finishWindow} from "./maintenance-evidence.mjs";
import {isolatedLoader, verifyBackup} from "./kia-uvo-preflight.mjs";
import { kiaRepositoryRecordCode } from "./kia-repository-record.mjs";
import { STOP_ARGS, announcePlannedRestart } from "./home-assistant-planned-stop.mjs";
import { snapshotRepository, restoreRepository } from "./integration-repository.mjs";
import { auditFailureCategory } from "./kia-uvo-audit-failure.mjs";
import { inventoryBaseline, readRuntimeManifest } from "./kia-uvo-baseline-reconciliation.mjs";

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyTreeSync } from "./copy-tree.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const statePath = path.join(scriptDir, "kia-uvo-upstream.json");
const componentDir = path.join(
  repoRoot,
  "homeassistant/custom_components/kia_uvo",
);
const statusContainerPath = "/config/.storage/kia_uvo_safe_update";
const backupRoot = path.join(
  repoRoot,
  ".kia-uvo-updater-state/backups",
);
const REQUIRED_MARKERS = [
  ["coordinator.py", "BR_CURRENT_APPLICATION_ID"],
  ["coordinator.py", "_install_br_client_compatibility"],
  ["coordinator.py", "async_refresh_day_trip_info"],
  ["coordinator.py", "_async_update_fuel_efficiency"],
  ["coordinator.py", "REMOTE_LOCATE_MIN_INTERVAL_S = 60"],
  ["coordinator.py", "BR_RATE_LIMIT_BACKOFF_S"],
  ["sensor.py", "RecentTripInfoEntity"],
  ["sensor.py", "RemoteCommandStatusEntity"],
];

function normalizeVersion(value) {
  if (!value) return null;
  return String(value).startsWith("v") ? String(value) : `v${value}`;
}

export function updateMatchesTarget(entity, hacs, targetVersion) {
  const target = normalizeVersion(targetVersion);
  return normalizeVersion(entity?.attributes?.installed_version) === target &&
    normalizeVersion(hacs?.version_installed) === target;
}

export function runtimeUpdateMatchesTarget(entity, targetVersion) {
  return normalizeVersion(entity?.attributes?.installed_version) ===
    normalizeVersion(targetVersion);
}

export function hacsInstallationMatches(
  states,
  entityId,
  hacs,
  targetVersion,
  localVersion = null,
) {
  const entity = states.find((state) => state.entity_id === entityId);
  return runtimeUpdateMatchesTarget(entity, targetVersion) &&
    (updateMatchesTarget(entity, hacs, targetVersion) ||
      normalizeVersion(localVersion) === normalizeVersion(targetVersion));
}

export function preferFullCommit(currentCommit, reportedCommit) {
  if (!currentCommit) return reportedCommit ?? null;
  if (!reportedCommit) return currentCommit;
  if (currentCommit.startsWith(reportedCommit)) return currentCommit;
  if (reportedCommit.startsWith(currentCommit)) return reportedCommit;
  return reportedCommit;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(temporary, filePath);
}

function readHacsRecord() {
  const code = kiaRepositoryRecordCode;
  const output = command(
    "docker",
    ["exec", "homeassistant", "python", "-c", code],
    { capture: true },
  ).trim();
  return output ? JSON.parse(output) : null;
}

function readLocalManifest() {
  return readJson(path.join(componentDir, "manifest.json"));
}

function command(commandName, args, options = {}) {
  return execFileSync(commandName, args, {
    cwd: options.cwd ?? repoRoot,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: { ...process.env, ...(options.env ?? {}) },
  });
}

// Seconds Home Assistant took to stop.
function stopHomeAssistant() {
  const startedAt = Date.now();
  command("docker", [...STOP_ARGS]);
  return (Date.now() - startedAt) / 1000;
}

function readStatus() {
  const code = [
    "import os",
    `path='${statusContainerPath}'`,
    "print(open(path).read() if os.path.exists(path) else '')",
  ].join(";");
  const output = command(
    "docker",
    ["exec", "homeassistant", "python", "-c", code],
    { capture: true },
  ).trim();
  return output ? JSON.parse(output) : null;
}

export function readCandidateRuntimeProof(candidate, status = readStatus()) {
  const tests = status?.tests;
  const initial = tests?.cache_probe_initial_scanned_at;
  const confirmed = tests?.cache_probe_scanned_at;
  if (status?.state !== "applied" || status.candidate_commit !== candidate.commit ||
      normalizeVersion(status.installed_version) !== candidate.target ||
      normalizeVersion(status.hacs_installed_version) !== candidate.target ||
      status.return_proof !== "verified" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(status.operation_id ?? "") ||
      tests?.entities !== "passed" || tests.cache_probe !== "passed" ||
      tests.rollback?.component !== "verified" || tests.rollback?.marketplace !== "verified" ||
      !/^[0-9a-f]{64}$/.test(status.component_inventory_sha256 ?? "") ||
      !/^\d+(?:\.\d+)+(?:[a-z0-9.-]+)?$/i.test(tests.library_version ?? "") ||
      tests.library_version !== status.expected_library_version ||
      !Number.isFinite(Date.parse(initial)) || !(Date.parse(confirmed) > Date.parse(initial))) {
    throw new Error("candidate_runtime_proof_unconfirmed");
  }
  return {
    maintenance_operation_id: status.operation_id,
    installed_version: status.installed_version,
    marketplace_version: status.hacs_installed_version,
    library_version: tests.library_version,
    component_inventory_sha256: status.component_inventory_sha256,
    first_scan_at: initial,
    natural_scan_at: confirmed,
  };
}

function writeStatus(value) {
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const code = [
    "import os,sys",
    `path='${statusContainerPath}'`,
    "tmp=path+'.tmp'",
    "open(tmp,'w').write(sys.stdin.read())",
    "os.chmod(tmp,0o600)",
    "os.replace(tmp,path)",
  ].join(";");
  const result = spawnSync(
    "docker",
    ["exec", "-i", "homeassistant", "python", "-c", code],
    { cwd: repoRoot, input: payload, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`could not persist updater status: ${result.stderr}`);
  }
}

function safeStatusValue(value, fallback = "unknown") {
  const normalized = String(value ?? "").trim();
  return normalized && /^[A-Za-z0-9_.:+-]+$/.test(normalized)
    ? normalized
    : fallback;
}

export function statusLine(status) {
  if (!status) return "kia-uvo-update status=unavailable";
  return [
    "kia-uvo-update",
    `status=${safeStatusValue(status.state, "unknown")}`,
    `installed_version=${safeStatusValue(status.installed_version)}`,
    `latest_version=${safeStatusValue(status.latest_version)}`,
    `patch_state=${safeStatusValue(status.patch_state)}`,
    `conflicts=${Array.isArray(status.conflicts) ? status.conflicts.length : 0}`,
    `checked_at=${safeStatusValue(status.checked_at)}`,
  ].join(" ");
}

async function downloadArchive(version, destination) {
  const normalized = normalizeVersion(version);
  const url = `https://github.com/Hyundai-Kia-Connect/kia_uvo/archive/refs/tags/${normalized}.tar.gz`;
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`download ${normalized} failed: HTTP ${response.status}`);
  }
  const archive = path.join(destination, `${normalized}.tar.gz`);
  fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  const extract = path.join(destination, `extract-${normalized}`);
  fs.mkdirSync(extract, { recursive: true });
  command("tar", ["-xzf", archive, "-C", extract]);
  const root = fs.readdirSync(extract)
    .map((name) => path.join(extract, name))
    .find((candidate) => fs.statSync(candidate).isDirectory());
  if (!root) throw new Error(`archive ${normalized} has no root directory`);
  return path.join(root, "custom_components/kia_uvo");
}

function copyComponent(source, destination) {
  copyTreeSync(source, destination, {
    recursive: true,
    filter: (candidate) =>
      !candidate.includes(`${path.sep}__pycache__`) &&
      !candidate.endsWith(".pyc"),
  });
}

function makeComponentWritable() {
  const image = command(
    "docker",
    ["inspect", "-f", "{{.Image}}", "homeassistant"],
    { capture: true },
  ).trim();
  command("docker", [
    "run",
    "--rm",
    "--entrypoint",
    "chown",
    "-v",
    `${componentDir}:/target`,
    image,
    "-R",
    `${process.getuid?.() ?? 1001}:${process.getgid?.() ?? 1001}`,
    "/target",
  ]);
}

function runDiff(oldDir, localDir, cwd) {
  const result = spawnSync(
    "diff",
    ["-ruN", "--exclude=__pycache__", "old/kia_uvo", "local/kia_uvo"],
    { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (![0, 1].includes(result.status)) {
    throw new Error(`diff failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

export function applyDelta(delta, mergedDir) {
  if (!delta) return { state: "absorbed", conflicts: [] };
  for (const dryRun of [true, false]) {
    const args = ["apply", "-p2", "--whitespace=nowarn"];
    if (dryRun) args.push("--check");
    args.push("-");
    const result = spawnSync("git", args, {
      cwd: mergedDir,
      input: delta,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (result.status !== 0) {
      const output = `${result.error?.message ?? ""}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      let details = output
        .split("\n")
        .filter((line) => /FAILED|malformed|can't find|saving rejects/i.test(line))
        .slice(0, 20);
      if (!details.length) {
        details = output.split("\n").filter(Boolean).slice(0, 20);
      }
      return { state: "conflict", conflicts: details };
    }
  }
  return { state: "applied", conflicts: [] };
}

export function validateLocalRegressions(mergedDir, regressionTest = path.join(
  repoRoot, "homeassistant/tests/test_vehicle_primary_consumption.py",
)) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-regressions-"));
  try {
    const testDir = path.join(workspace, "homeassistant/tests");
    fs.mkdirSync(testDir, { recursive: true });
    copyComponent(mergedDir, path.join(workspace, "homeassistant/custom_components/kia_uvo"));
    fs.copyFileSync(regressionTest, path.join(testDir, "test_vehicle_primary_consumption.py"));
    command("python3", ["-m", "unittest", "discover", "-s", testDir,
      "-p", "test_vehicle_primary_consumption.py"], { capture: true });
    return "passed";
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

function validateMerged(mergedDir, targetVersion) {
  const manifest = readJson(path.join(mergedDir, "manifest.json"));
  if (normalizeVersion(manifest.version) !== normalizeVersion(targetVersion)) {
    throw new Error(
      `merged manifest is ${manifest.version}, expected ${targetVersion}`,
    );
  }
  const missing = REQUIRED_MARKERS.filter(([fileName, marker]) =>
    !fs.readFileSync(path.join(mergedDir, fileName), "utf8").includes(marker));
  if (missing.length) {
    throw new Error(
      `required local features missing: ${missing.map(([file]) => file).join(", ")}`,
    );
  }
  command("python3", ["-m", "compileall", "-q", mergedDir]);
  const localRegressions = validateLocalRegressions(mergedDir);
  return {
    compileall: "passed",
    local_regressions: localRegressions,
    required_markers: `${REQUIRED_MARKERS.length}/${REQUIRED_MARKERS.length}`,
  };
}

export function candidateMetadataMatchesTarget(metadata, targetVersion) {
  return normalizeVersion(metadata?.base_version) === normalizeVersion(targetVersion) &&
    typeof metadata?.base_commit === "string" &&
    /^[0-9a-f]{40}$/.test(metadata.base_commit);
}

export function prepareCandidate(targetVersion, candidateRoot) {
  const target = normalizeVersion(targetVersion);
  const sourceComponent = path.join(
    candidateRoot,
    "homeassistant/custom_components/kia_uvo",
  );
  const sourceMetadata = path.join(candidateRoot, "scripts/kia-uvo-upstream.json");
  const metadata = readJson(sourceMetadata);
  if (!candidateMetadataMatchesTarget(metadata, target)) {
    throw new Error("candidate upstream metadata does not match target");
  }
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-candidate-"));
  const mergedRoot = path.join(workspace, "kia_uvo");
  copyComponent(sourceComponent, mergedRoot);
  const tests = validateMerged(mergedRoot, target);
  return {
    workspace,
    mergedRoot,
    target,
    patch: { state: "resolved_by_codex", conflicts: [] },
    changedFiles: [],
    tests,
    metadata,
  };
}

export async function prepareUpdate(targetVersion) {
  const config = readJson(statePath);
  const target = normalizeVersion(targetVersion);
  const base = normalizeVersion(config.base_version);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-safe-update-"));
  const oldRoot = path.join(workspace, "old/kia_uvo");
  const localRoot = path.join(workspace, "local/kia_uvo");
  const mergedRoot = path.join(workspace, "merged/kia_uvo");
  fs.mkdirSync(path.dirname(oldRoot), { recursive: true });
  fs.mkdirSync(path.dirname(localRoot), { recursive: true });
  fs.mkdirSync(path.dirname(mergedRoot), { recursive: true });

  const baseSource = await downloadArchive(base, workspace);
  const targetSource = base === target
    ? baseSource
    : await downloadArchive(target, workspace);
  copyComponent(baseSource, oldRoot);
  copyComponent(componentDir, localRoot);
  copyComponent(targetSource, mergedRoot);
  const delta = runDiff(oldRoot, localRoot, workspace);
  const patch = applyDelta(delta, mergedRoot);
  const changedFiles = [...new Set(
    [...delta.matchAll(/^diff .*? old\/kia_uvo\/(.+?) local\/kia_uvo\//gm)]
      .map((match) => match[1]),
  )];
  let tests = {};
  if (patch.state !== "conflict") tests = validateMerged(mergedRoot, target);
  return {
    workspace,
    mergedRoot,
    base,
    target,
    patch,
    changedFiles,
    tests,
  };
}

function haRequest(method, requestPath, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : "";
    const request = http.request({
      host: "127.0.0.1",
      port: 8123,
      path: requestPath,
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      },
    }, (response) => {
      let data = "";
      response.on("data", (chunk) => { data += chunk; });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`Home Assistant API ${response.statusCode}: ${data}`));
          return;
        }
        resolve(data ? JSON.parse(data) : {});
      });
    });
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function publishEvent(token, eventType, eventData) {
  if (!token) return;
  await haRequest("POST", `/api/events/${eventType}`, token, eventData);
}

function statusFor(prepared, state, extra = {}) {
  const hacs = readHacsRecord();
  return {
    state,
    installed_version: readLocalManifest().version,
    hacs_installed_version: hacs?.version_installed ?? null,
    latest_version: prepared?.target ?? hacs?.last_version ?? null,
    upstream_commit: hacs?.last_commit ?? null,
    patch_state: prepared?.patch.state ?? null,
    files_changed_locally: prepared?.changedFiles ?? [],
    conflicts: prepared?.patch.conflicts ?? [],
    tests: prepared?.tests ?? {},
    checked_at: new Date().toISOString(),
    message: extra.message ?? null,
    ...extra,
  };
}

async function check(targetVersion, options = {}) {
  const hacs = readHacsRecord();
  const target = normalizeVersion(targetVersion ?? hacs?.last_version);
  if (!target) throw new Error("no target version supplied or reported by HACS");
  if (!options.force) {
    const cached = readStatus();
    if (cached) {
      const age = Date.now() - Date.parse(cached.checked_at ?? 0);
      if (
        normalizeVersion(cached.latest_version) === target &&
        ["compatible", "ready"].includes(cached.state) &&
        age >= 0 && age < 6 * 60 * 60 * 1000
      ) {
        console.log(JSON.stringify(cached, null, 2));
        return cached;
      }
    }
  }

  console.log(
    `VEHICLE_PRIMARY_INTEGRATION_UPDATE_AVAILABLE installed=${hacs?.version_installed ?? "unknown"} latest=${target}`,
  );
  const token = process.env.HA_LONG_LIVED_TOKEN?.trim();
  await publishEvent(token, "vehicle_primary_integration_update_available", {
    installed_version: hacs?.version_installed ?? null,
    latest_version: target,
    detected_at: new Date().toISOString(),
  });
  const prepared = await prepareUpdate(target);
  const state = prepared.patch.state === "conflict" ? "conflict" : "compatible";
  const status = statusFor(prepared, state, {
    ...(state === "conflict" ? {reason_code:"patch_conflict",failure_stage:"candidate_patch"} : {}),
    message: prepared.patch.state === "conflict"
      ? "A instalação atual foi preservada; intervenção manual necessária."
      : "Upstream compatível em staging; nenhuma instalação automática foi feita.",
  });
  writeStatus(status);
  fs.rmSync(prepared.workspace, { recursive: true, force: true });
  console.log(JSON.stringify(status, null, 2));
  return status;
}

const runtimeEntityRoles = [
  ["fuel", "sensor", "_fuel_level"],
  ["scanned", "sensor", "_last_scanned_at"],
  ["force_refresh", "button", "_force_refresh"],
  ["hazard", "button", "_start_hazard_lights_and_horn"],
  ["recent_trip", "sensor", "_recent_trip_info"],
  ["remote_command", "sensor", "_remote_command_status"],
];

export function selectKiaRuntimeEntities(entityIds) {
  const available = [...new Set(entityIds.map((entityId) => String(entityId)))];
  const selected = {};
  const missing = [];
  for (const [role, domain, suffix] of runtimeEntityRoles) {
    const matches = available.filter((entityId) =>
      entityId.startsWith(`${domain}.`) && entityId.endsWith(suffix));
    if (matches.length !== 1) {
      missing.push(role);
      continue;
    }
    selected[role] = matches[0];
  }
  if (missing.length) {
    throw new Error(`Kia UVO runtime entities are missing or ambiguous: ${missing.join(", ")}`);
  }
  return {
    requiredEntities: Object.values(selected),
    fuelEntity: selected.fuel,
    scannedEntity: selected.scanned,
  };
}

function readKiaRuntimeEntities() {
  const code = [
    "import json",
    "entries=json.load(open('/config/.storage/core.config_entries')).get('data',{}).get('entries',[])",
    "entry_ids={item.get('entry_id') for item in entries if item.get('domain')=='kia_uvo'}",
    "registry=json.load(open('/config/.storage/core.entity_registry')).get('data',{}).get('entities',[])",
    "print(json.dumps([item.get('entity_id') for item in registry if item.get('config_entry_id') in entry_ids]))",
  ].join(";");
  const output = command(
    "docker",
    ["exec", "homeassistant", "python", "-c", code],
    { capture: true },
  ).trim();
  return selectKiaRuntimeEntities(JSON.parse(output));
}

const legacyRuntimeContract = {
  requiredEntities: [
    "sensor.vehicle_primary_fuel_level",
    "sensor.vehicle_primary_last_scanned_at",
    "button.vehicle_primary_force_refresh",
    "button.vehicle_primary_start_hazard_lights_and_horn",
    "sensor.garagem_vehicle_primary_recent_trip_info",
    "sensor.garagem_vehicle_primary_remote_command_status",
  ],
  fuelEntity: "sensor.vehicle_primary_fuel_level",
  scannedEntity: "sensor.vehicle_primary_last_scanned_at",
};

export function assessKiaRuntimeStates(
  states,
  scannedAfter = null,
  runtime = legacyRuntimeContract,
) {
  const byId = new Map(states.map((state) => [state.entity_id, state]));
  const missing = runtime.requiredEntities.filter(
    (entityId) => !byId.has(entityId),
  );
  if (missing.length) {
    return { healthy: false, reason: "missing_entities", missing };
  }
  const unavailable = runtime.requiredEntities.filter(
    (entityId) => byId.get(entityId)?.state === "unavailable",
  );
  if (unavailable.length) {
    return { healthy: false, reason: "entities_unavailable", unavailable };
  }

  const fuel = byId.get(runtime.fuelEntity)?.state;
  if (["unknown", "unavailable", undefined].includes(fuel)) {
    return {
      healthy: false,
      reason: "fuel_unavailable",
      fuel_state: fuel ?? null,
    };
  }

  const scanned = byId.get(runtime.scannedEntity)?.state;
  const scannedAt = Date.parse(scanned ?? "");
  if (!Number.isFinite(scannedAt)) {
    return {
      healthy: false,
      reason: "scan_timestamp_invalid",
      scanned_state: scanned ?? null,
    };
  }
  if (scannedAfter !== null && scannedAt <= Date.parse(scannedAfter)) {
    return {
      healthy: false,
      reason: "cache_probe_not_observed",
      scanned_state: scanned,
    };
  }
  return { healthy: true, fuel_state: fuel, scanned_state: scanned };
}

async function waitForHomeAssistant(token, options = {}) {
  const timeoutMs = options.timeoutMs ?? 240_000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const states = await haRequest("GET", "/api/states", token);
      const assessment = assessKiaRuntimeStates(
        states,
        options.scannedAfter ?? null,
        options.runtime ?? legacyRuntimeContract,
      );
      if (assessment.healthy) {
        return assessment;
      }
    } catch {
      // Home Assistant may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  throw new Error("Home Assistant runtime validation timed out");
}

async function validateKiaRuntime(token, scannedAfter) {
  const runtime = readKiaRuntimeEntities();
  const initial = await waitForHomeAssistant(token, { runtime, scannedAfter });
  // Observe the coordinator's own 15-minute cache cadence instead of forcing
  // an extra provider request shortly after startup. This proves the runtime
  // remains healthy across a second real poll without creating a burst.
  const probed = await waitForHomeAssistant(token, {
    timeoutMs: 18 * 60_000,
    scannedAfter: initial.scanned_state,
    runtime,
  });
  return {
    entities: "passed",
    fuel_state: probed.fuel_state,
    cache_probe: "passed",
    cache_probe_initial_scanned_at: initial.scanned_state,
    cache_probe_scanned_at: probed.scanned_state,
  };
}

async function waitForHacsInstallation(token, entityId, targetVersion, options = {}) {
  const timeoutMs = options.timeoutMs ?? 240_000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const states = await haRequest("GET", "/api/states", token);
      if (hacsInstallationMatches(
        states,
        entityId,
        readHacsRecord(),
        targetVersion,
        readLocalManifest().version,
      )) {
        return;
      }
    } catch {
      // HACS may still be downloading and registering the requested release.
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(`HACS did not confirm ${normalizeVersion(targetVersion)} before runtime replacement`);
}

async function applyPrepared(prepared, token, options = {}) {
  if (prepared.patch.state === "conflict") {
    const status = statusFor(prepared, "conflict", {
      reason_code:"patch_conflict", failure_stage:"candidate_patch",
      message: "Conflitos detectados; instalação atual preservada.",
    });
    writeStatus(status);
    throw new Error("local patch conflicts with target; nothing was installed");
  }

  if (prepared.tests?.compileall !== "passed" || prepared.tests?.local_regressions !== "passed")
    throw new Error("candidate_acceptance_missing");
  try {prepared.tests.loader = isolatedLoader(prepared.mergedRoot);}
  catch(error){
    writeStatus(statusFor(prepared,"blocked",{failure_stage:"candidate_load",reason_code:error.reason_code || "candidate_load_failed"}));
    throw error;
  }
  let reviewedRuntime = null;
  if (options.candidateCommit) {
    const { requirements } = readJson(path.join(prepared.mergedRoot, "manifest.json"));
    const apiPin = /^hyundai[-_]kia[-_]connect[-_]api(?:\[[a-z0-9_, -]+\])?\s*==\s*([a-z0-9.+-]+)$/i;
    const pins = requirements.map((requirement) => requirement.match(apiPin)?.[1]).filter(Boolean);
    if (pins.length !== 1) throw new Error("candidate_api_pin_unconfirmed");
    reviewedRuntime = {
      candidate_commit: options.candidateCommit,
      expected_library_version: pins[0],
      component_inventory_sha256: createHash("sha256")
        .update(JSON.stringify(inventoryBaseline(prepared.mergedRoot))).digest("hex"),
    };
  }
  const states = await haRequest("GET", "/api/states", token);
  const updateEntity = states.find((entity) =>
    entity.entity_id.startsWith("update.") &&
    /kia|uvo|hyundai|bluelink/i.test(
      `${entity.entity_id} ${entity.attributes?.friendly_name ?? ""}`,
    ));
  if (!updateEntity) throw new Error("HACS Kia UVO update entity was not found");
  const alreadyInstalled = runtimeUpdateMatchesTarget(updateEntity, prepared.target);

  const stamp = new Date().toISOString().replaceAll(":", "-");
  const backupDir = path.join(backupRoot, stamp);
  const metadataBefore = readJson(statePath);
  fs.mkdirSync(backupDir, { recursive: true });
  copyComponent(componentDir, path.join(backupDir, "kia_uvo"));
  const repositoryBackup = snapshotRepository("Hyundai-Kia-Connect/kia_uvo", backupDir);
  prepared.tests.rollback = verifyBackup(componentDir, backupDir, repositoryBackup);

  writeStatus(statusFor(prepared, "applying", {
    message: `Backup criado em ${path.relative(repoRoot, backupDir)}.`,
  }));
  const window = beginWindow("kia-uvo-update", ["homeassistant"], 1800);
  try {
    if (!alreadyInstalled) {
      await haRequest("POST", "/api/services/update/install", token, {
        entity_id: updateEntity.entity_id,
        version: prepared.target,
      });
      await waitForHacsInstallation(token, updateEntity.entity_id, prepared.target);
    }
    const stopSeconds = stopHomeAssistant();
    makeComponentWritable();
    fs.rmSync(componentDir, { recursive: true, force: true });
    copyComponent(prepared.mergedRoot, componentDir);
    command("python3", ["-m", "compileall", "-q", componentDir]);
    command("docker", ["compose", "start", "homeassistant"]);
    const runtimeTests = await validateKiaRuntime(token, reviewedRuntime ? new Date(window.plan.start).toISOString() : null);
    const libraryVersion = command(
      "docker",
      [
        "exec",
        "homeassistant",
        "python",
        "-c",
        "import importlib.metadata; print(importlib.metadata.version('hyundai-kia-connect-api'))",
      ],
      { capture: true },
    ).trim();
    const statesAfter = await haRequest("GET", "/api/states", token);
    const hacsAfter = readHacsRecord();
    if (!updateMatchesTarget(
      statesAfter.find((entity) => entity.entity_id === updateEntity.entity_id),
      hacsAfter,
      prepared.target,
    )) {
      throw new Error(`HACS update entity and repository did not confirm ${prepared.target}`);
    }
    if (reviewedRuntime) {
      const activeFiles = createHash("sha256")
        .update(JSON.stringify(inventoryBaseline(componentDir))).digest("hex");
      if (activeFiles !== reviewedRuntime.component_inventory_sha256 ||
          libraryVersion !== reviewedRuntime.expected_library_version ||
          normalizeVersion(await readRuntimeManifest(token)) !== prepared.target) {
        throw new Error("candidate_runtime_revision_unconfirmed");
      }
    }
    const config = options.metadata ? structuredClone(options.metadata) : readJson(statePath);
    config.base_version = prepared.target;
    if (!options.metadata) {
      config.base_commit = preferFullCommit(
        config.base_commit,
        hacsAfter?.installed_commit ?? hacsAfter?.last_commit ?? null,
      );
    }
    writeJson(statePath, config);
    let evidence;
    try {evidence = finishWindow(window,{homeassistant:true});}
    catch {
      // Keep the active code. The existing updater failure path owns the
      // incident and blocks retry until reconciliation.
      evidence = null;
      process.exitCode = 70;
      console.error("maintenance_return_unconfirmed");
    }
    if (evidence) await announcePlannedRestart((servicePath, body) => haRequest("POST", servicePath, token, body), {
      reason: `atualização da Kia UVO ${prepared.target}`, stopSeconds,
    });
    const status = statusFor(prepared, "applied", {
      operation_id: window.plan.id, return_proof: evidence ? "verified" : "missing_or_late", applied_at: new Date().toISOString(),
      ...reviewedRuntime,
      tests: { ...prepared.tests, ...runtimeTests, library_version: libraryVersion },
      message: options.metadata
        ? "HACS instalou a versão oficial e a candidata Codex validada foi promovida."
        : "HACS instalou a versão oficial e o delta local foi reaplicado.",
    });
    writeStatus(status);
    await publishEvent(token, "vehicle_primary_integration_update_applied", status);
    fs.rmSync(prepared.workspace, { recursive: true, force: true });
    console.log(JSON.stringify(status, null, 2));
    return status;
  } catch (error) {
    try {finishWindow(window,{});} catch { /* keep the original failure */ }
    let rollbackWindow;
    try {rollbackWindow = beginWindow("kia-uvo-rollback", ["homeassistant"], 1800);}
    catch { /* never withhold recovery if the evidence volume is unavailable */ }
    stopHomeAssistant();
    makeComponentWritable();
    fs.rmSync(componentDir, { recursive: true, force: true });
    copyComponent(path.join(backupDir, "kia_uvo"), componentDir);
    writeJson(statePath, metadataBefore);
    restoreRepository("Hyundai-Kia-Connect/kia_uvo", backupDir, prepared.target);
    command("docker", ["compose", "start", "homeassistant"]);
    let confirmed = false;
    if (rollbackWindow) {
      try {
        await waitForHomeAssistant(token);
        finishWindow(rollbackWindow,{homeassistant:true});
        confirmed = true;
      } catch { /* rollback proof remains open */ }
    }
    const rollback = statusFor(prepared, "rollback", {
      operation_id: rollbackWindow?.plan.id, return_proof:confirmed ? "verified" : "missing_or_late",
      failure_stage:"promotion", reason_code:"promotion_failed",
      rollback_at: new Date().toISOString(),
      message: `Falha: ${error.message}. Backup restaurado.`,
    });
    writeStatus(rollback);
    await publishEvent(token, "vehicle_primary_integration_update_rollback", rollback)
      .catch(() => undefined);
    throw error;
  }
}

async function apply(targetVersion) {
  const token = process.env.HA_LONG_LIVED_TOKEN?.trim();
  if (!token) {
    throw new Error("HA_LONG_LIVED_TOKEN is required for explicit --apply");
  }
  const prepared = await prepareUpdate(targetVersion);
  try {
    return await applyPrepared(prepared, token);
  } finally {
    fs.rmSync(prepared.workspace, { recursive: true, force: true });
  }
}

async function applyCandidate(targetVersion, candidateRoot, candidateCommit) {
  const token = process.env.HA_LONG_LIVED_TOKEN?.trim();
  if (!token) {
    throw new Error("HA_LONG_LIVED_TOKEN is required for explicit --apply-candidate");
  }
  const prepared = prepareCandidate(targetVersion, candidateRoot);
  try {
    return await applyPrepared(prepared, token, { metadata: prepared.metadata, candidateCommit });
  } finally {
    fs.rmSync(prepared.workspace, { recursive: true, force: true });
  }
}

function checkCandidate(targetVersion, candidateRoot) {
  const prepared = prepareCandidate(targetVersion, candidateRoot);
  try {
    prepared.tests.loader = isolatedLoader(prepared.mergedRoot);
    console.log(JSON.stringify({
      state: "candidate_valid",
      target: prepared.target,
      patch_state: prepared.patch.state,
      tests: prepared.tests,
    }, null, 2));
  } finally {
    fs.rmSync(prepared.workspace, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const args = process.argv.slice(2);
  const mode = args[0] ?? "check";
  const targetIndex = args.indexOf("--target");
  const target = targetIndex >= 0 ? args[targetIndex + 1] : null;
  try {
  if (mode === "check") {
    await check(target, { force: args.includes("--force") });
  } else if (mode === "apply") {
    await apply(target);
  } else if (mode === "apply-candidate") {
    const candidateIndex = args.indexOf("--candidate-root");
    const candidateRoot = candidateIndex >= 0 ? args[candidateIndex + 1] : null;
    if (!candidateRoot) throw new Error("--candidate-root is required");
    const commitIndex = args.indexOf("--candidate-commit");
    const candidateCommit = commitIndex >= 0 ? args[commitIndex + 1] : null;
    if (commitIndex >= 0 && !/^[0-9a-f]{40}$/.test(candidateCommit ?? "")) {
      throw new Error("invalid candidate commit");
    }
    await applyCandidate(target, path.resolve(candidateRoot), candidateCommit);
  } else if (mode === "check-candidate") {
    const candidateIndex = args.indexOf("--candidate-root");
    const candidateRoot = candidateIndex >= 0 ? args[candidateIndex + 1] : null;
    if (!candidateRoot) throw new Error("--candidate-root is required");
    checkCandidate(target, path.resolve(candidateRoot));
  } else if (mode === "status") {
    console.log(statusLine(readStatus()));
  } else {
    throw new Error("usage: kia-uvo-safe-update.mjs check|apply|check-candidate|apply-candidate|status [--target vX.Y.Z]");
  }
  } catch (error) {
    // An internal inherited descriptor carries only a closed reason token.
    // No caller-supplied path, exception text, URL or raw stack is exported.
    if (mode === "check" && process.env.KIA_UVO_AUDIT_DIAGNOSTIC_FD === "3") {
      try { fs.writeSync(3, auditFailureCategory(error) + "\n"); } catch {}
    }
    throw error;
  }
}
