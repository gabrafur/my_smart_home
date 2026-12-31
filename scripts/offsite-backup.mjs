#!/usr/bin/env node

import {beginWindow,finishWindow} from "./maintenance-evidence.mjs";
import crypto from "node:crypto";
import {runRollbackCloudContinuation} from "./offsite-rollback-hook.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { probeService } from "./container-readiness.mjs";
import { applyRestore, bundleFingerprint, loadManifest, validateManifest, verifyBundle } from "./restore.mjs";
import { loadBackupMaintenance, captureWithOrderedStops } from "./mqtt-maintenance-backup.mjs";
import { verifyBackupSnapshot } from "./mqtt-backup-snapshot.mjs";
import {beginCapture,completeCapture,readCapture,readBootstrapInput} from './offsite-bootstrap-state.mjs';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const defaultPolicyFile = path.join(repoRoot, ".local-secrets/offsite-backup-policy.json");
export const mqttMetadataComponent = 'mqtt_observation_metadata';
const mqttMetadataItemFile = path.join(repoRoot,'restore/mqtt-observation-private-state.json');
export const mqttMetadataItemSha256 = crypto.createHash('sha256').update(fs.readFileSync(mqttMetadataItemFile)).digest('hex');

function requireMetadataPolicy(config) {
  if(!config||Object.keys(config).sort().join()!==['enabled','schema_version','component_manifest_sha256','restore_authority'].sort().join()||
    config.schema_version!==1||config.enabled!==true||config.component_manifest_sha256!==mqttMetadataItemSha256||config.restore_authority!=='data_only_disabled')
    fail('protected MQTT metadata backup policy is unconfirmed');
}
// The private policy decides when the active flows join the copy. Until then the
// contract stays as it was, so the manifest and the policy never have to change together.
const nodeRedFlowsComponent = 'nodered_flows';
function withApprovedFlows(manifest,policy) {
  const surfaces=[policy?.homeassistant?.coverage,policy?.compose_bundle?.coverage,policy?.separate_approval?.coverage];
  if(surfaces.some(names=>Array.isArray(names)&&names.includes(nodeRedFlowsComponent)))return manifest;
  return {...manifest,items:manifest.items.filter(item=>item.logical_name!==nodeRedFlowsComponent)};
}
export function offsiteManifest(fullManifest,policy) {
  const base=withApprovedFlows(fullManifest,policy);
  const config=policy?.compose_bundle?.mqtt_metadata;
  if(config===undefined)return base;
  requireMetadataPolicy(config);
  if(base.items.some(i=>i.logical_name===mqttMetadataComponent))fail('duplicate protected MQTT component');
  const itemRaw=fs.readFileSync(mqttMetadataItemFile);
  if(crypto.createHash('sha256').update(itemRaw).digest('hex')!==mqttMetadataItemSha256)fail('protected component definition changed');
  return validateManifest({...base,items:[...base.items,JSON.parse(itemRaw.toString('utf8'))]});
}
function configuration(manifestFile,policyFile) {
  const raw=readPolicy(policyFile),manifest=offsiteManifest(loadManifest(manifestFile),raw);
  return {manifest,policy:validateOffsitePolicy(raw,manifest)};
}
// Node 22 cpSync creates copied directories with the process umask instead of
// the source mode; restore each directory's mode so private trees stay private.
function copyTree(source,target){
  fs.cpSync(source,target,{recursive:true,errorOnExist:true,force:false,preserveTimestamps:true});
  const walk=(from,to)=>{
    const stat=fs.lstatSync(from);if(!stat.isDirectory())return;
    for(const name of fs.readdirSync(from))walk(path.join(from,name),path.join(to,name));
    fs.chmodSync(to,stat.mode&0o7777);fs.utimesSync(to,stat.atime,stat.mtime);
  };
  walk(source,target);
}
const bootstrapPlans=new WeakMap();
const canonicalBootstrap=value=>JSON.stringify(value&&typeof value==='object'&&!Array.isArray(value)
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,JSON.parse(canonicalBootstrap(value[key]))]))
  :Array.isArray(value)?value.map(child=>JSON.parse(canonicalBootstrap(child))):value);
const bootstrapDigest=value=>crypto.createHash('sha256').update(canonicalBootstrap(value)).digest('hex');

// A preparation context is not execution authority. The reviewed one-shot
// executor must bind this descriptor to its separate approval and intent.
export function prepareMetadataBootstrap({manifestFile=path.join(repoRoot,'restore/private-state-manifest.yaml'),
  policyFile=defaultPolicyFile,operationId,expectedPolicySha256,stateDirectory}={}) {
  if(typeof operationId!=='string'||!/^[a-f0-9]{32}$/.test(operationId)||
    typeof expectedPolicySha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedPolicySha256))fail('bootstrap identity is unconfirmed');
  const policyRaw=readBootstrapInput(policyFile,{privatePolicy:true}),manifestRaw=readBootstrapInput(manifestFile);
  if(crypto.createHash('sha256').update(policyRaw).digest('hex')!==expectedPolicySha256)fail('bootstrap baseline policy changed');
  const raw=JSON.parse(policyRaw),baseManifest=offsiteManifest(validateManifest(JSON.parse(manifestRaw)),raw);
  const baseline={manifest:baseManifest,policy:validateOffsitePolicy(raw,baseManifest)};
  // 13 before the Node-RED flows joined the bundle, 14 after. A baseline whose
  // receipt does not yet prove every component is not a verified baseline.
  const baselineComponents=baseline.policy.compose_bundle.coverage.length;
  if(![13,14].includes(baselineComponents)||baseline.policy.compose_bundle.last_verified_external_backup.components!==baselineComponents||
    baseline.policy.compose_bundle.mqtt_metadata!==undefined||
    baseline.policy.compose_bundle.coverage.includes(mqttMetadataComponent))fail('bootstrap requires a fully verified Compose baseline');
  const target=structuredClone(baseline.policy);
  target.compose_bundle.coverage.push(mqttMetadataComponent);
  target.compose_bundle.mqtt_metadata={schema_version:1,enabled:true,component_manifest_sha256:mqttMetadataItemSha256,restore_authority:'data_only_disabled'};
  const manifest=offsiteManifest(baseline.manifest,target);
  const baselineDependencies=new Set(composeBundleManifest(baseline.manifest,baseline.policy).items.map(item=>item.logical_name));
  const additionalDependencies=composeBundleManifest(manifest,target).items.filter(item=>!baselineDependencies.has(item.logical_name));
  if(additionalDependencies.length!==1||additionalDependencies[0].logical_name!==mqttMetadataComponent)
    fail('bootstrap target dependencies are outside the reviewed coverage');
  const descriptor={schema_version:1,scope:'mqtt_metadata_first_backup_v1',operation_id:operationId,
    baseline_policy_sha256:expectedPolicySha256,baseline_manifest_sha256:crypto.createHash('sha256').update(manifestRaw).digest('hex'),
    baseline_receipt_sha256:bootstrapDigest(baseline.policy.compose_bundle.last_verified_external_backup),
    metadata_component_manifest_sha256:mqttMetadataItemSha256,baseline_components:baselineComponents,target_components:baselineComponents+1,
    authority_from_artifact:false};
  const plan=Object.freeze({...descriptor,requires_specific_approval:true,live_operations_authorized:false});
  bootstrapPlans.set(plan,{manifest,policy:target,descriptor,manifestFile,policyFile,stateDirectory});return plan;
}
function bootstrapConfiguration(plan,{checkBaseline=false}={}) {
  const config=bootstrapPlans.get(plan);
  if(!config)fail('bootstrap context was not prepared in this process');
  if(checkBaseline&&(crypto.createHash('sha256').update(readBootstrapInput(config.policyFile,{privatePolicy:true})).digest('hex')!==plan.baseline_policy_sha256||
    crypto.createHash('sha256').update(readBootstrapInput(config.manifestFile)).digest('hex')!==plan.baseline_manifest_sha256||sha256File(mqttMetadataItemFile)!==plan.metadata_component_manifest_sha256))
    fail('bootstrap baseline or component definition changed');
  return config;
}
export function captureMetadataBootstrapBundle(outputDir,{plan,...options}={}) {
  const config=bootstrapConfiguration(plan,{checkBaseline:true});
  if(options.mqttSnapshot?.operation_id!==plan.operation_id)fail('bootstrap snapshot operation mismatch');
  const target=assertSafePrivateOutput(outputDir,options.root??repoRoot);
  beginCapture(config.stateDirectory,plan.operation_id,bootstrapDigest(config.descriptor),target);
  const capture=captureConfiguredBundle(target,options,config,{bootstrap:config.descriptor,preserveFailure:true,
    verifyCompletion:directory=>verifyMetadataBootstrapBundle(directory,{plan})});
  bootstrapConfiguration(plan,{checkBaseline:true});
  completeCapture(config.stateDirectory,plan.operation_id,bootstrapDigest(config.descriptor),target);
  return {...capture,operation:'offsite-metadata-bootstrap-capture',operation_id:plan.operation_id,
    baseline_components:plan.baseline_components,policy_promoted:false,remote_dispatch_authorized:false};
}
export function verifyMetadataBootstrapBundle(backupDir,{plan}={}) {
  const config=bootstrapConfiguration(plan);const result=verifyConfiguredBundle(backupDir,config);
  const value=JSON.parse(fs.readFileSync(path.join(backupDir,'bundle.json'),'utf8'));
  if(canonicalBootstrap(value.bootstrap)!==canonicalBootstrap(config.descriptor))fail('bootstrap bundle lineage mismatch');
  verifyBackupSnapshot(path.resolve(backupDir,'components',mqttMetadataComponent,'payload'),{operationId:plan.operation_id});
  return result;
}
export function reconcileMetadataBootstrapCapture({plan}={}) {
  const config=bootstrapConfiguration(plan),record=readCapture(config.stateDirectory,plan.operation_id,bootstrapDigest(config.descriptor));
  verifyMetadataBootstrapBundle(record.target,{plan});
  completeCapture(config.stateDirectory,plan.operation_id,bootstrapDigest(config.descriptor),record.target);
  return {state:'bootstrap_data_capture_complete',operation_id:plan.operation_id,components:plan.target_components,
    automatic_retry:false,remote_dispatch_authorized:false,policy_promoted:false};
}
export function restoreMetadataBootstrapBundle(backupDir,destination,{plan,...options}={}) {
  const config=bootstrapConfiguration(plan);verifyMetadataBootstrapBundle(backupDir,{plan});
  return restoreConfiguredBundle(backupDir,destination,options,config);
}
const require = createRequire(import.meta.url);
const WebSocket = require("../nodered/node_modules/ws");
export const COMPOSE_RETENTION_SERIES = "daily-offsite-compose-v1";
export const COMPOSE_BACKUP_NAME_PREFIX = "Daily off-site Compose v1 ";
// The daily worker runs as the repository owner. .local-state may be root-owned
// by host maintenance, while .local-secrets is already private and writable.
const retentionStateFile = path.join(repoRoot, ".local-secrets", "offsite-backup-retention.json");
const legacyRetentionStateFile = path.join(repoRoot, ".local-state", "offsite-backup-retention.json");
const composeBackupNamePattern = /^Daily off-site Compose v1 \d{4}-\d{2}-\d{2}$/;

function fail(message) {
  throw new Error(message);
}

function writePrivateJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function currentGitValue(args, fallback) {
  const result = spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : fallback;
}

function runChecked(command, args, { timeout = 120_000 } = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) fail(`${path.basename(command)} operation failed`);
  return result.stdout.trim();
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function readHomeAssistantBackupCredentials() {
  const script = [
    "import json",
    "c=json.load(open('/config/.storage/backup'))['data']['config']",
    "agents=[a for a,v in c['agents'].items() if a.startswith('onedrive.') and v.get('protected') is True]",
    "assert len(agents)==1",
    "entries=json.load(open('/config/.storage/core.config_entries'))['data']['entries']",
    "matching=[e for e in entries if e.get('domain')=='onedrive' and e.get('disabled_by') is None]",
    "assert len(matching)==1 and matching[0].get('options',{}).get('delete_permanently',False) is False",
    "p=c['create_backup'].get('password')",
    "assert isinstance(p,str) and p",
    "print(json.dumps({'agent_id':agents[0],'password':p}))",
  ].join(";");
  const output = runChecked("docker", ["exec", "homeassistant", "python", "-c", script]);
  try {
    return JSON.parse(output);
  } catch {
    fail("Home Assistant protected backup configuration is invalid");
  }
}

function readHomeAssistantToken() {
  const tokenFile = process.env.OFFSITE_BACKUP_HA_TOKEN_FILE
    || path.join(repoRoot, ".local-secrets/ha-long-lived-token.txt");
  const token = fs.readFileSync(tokenFile, "utf8").trim();
  if (!token) fail("Home Assistant token is unavailable");
  return token;
}

function homeAssistantWebSocketRequest(token, request, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket("ws://127.0.0.1:8123/api/websocket");
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("Home Assistant WebSocket timed out")), timeout);
    socket.on("message", (raw) => {
      let message;
      try { message = JSON.parse(raw); } catch { finish(new Error("Home Assistant returned invalid JSON")); return; }
      if (message.type === "auth_required") {
        socket.send(JSON.stringify({ type: "auth", access_token: token }));
      } else if (message.type === "auth_invalid") {
        finish(new Error("Home Assistant authentication failed"));
      } else if (message.type === "auth_ok") {
        socket.send(JSON.stringify({ id: 1, ...request }));
      } else if (message.id === 1 && message.type === "result") {
        if (!message.success) finish(new Error(`Home Assistant backup request failed: ${message.error?.code ?? "unknown"}`));
        else finish(null, message.result);
      }
    });
    socket.on("error", () => finish(new Error("Home Assistant WebSocket is unavailable")));
  });
}

const knownBackupManagerBusyStates = new Set([
  "blocked",
  "create_backup",
  "receive_backup",
  "restore_backup",
]);

function backupManagerTimeoutReason(state) {
  if (state === "blocked") return "Home Assistant startup is still blocked";
  if (state === "create_backup") return "another backup is already active";
  if (state === "receive_backup") return "a backup receive operation is already active";
  if (state === "restore_backup") return "a backup restore operation is already active";
  return "the backup manager did not become idle";
}

export async function waitForBackupManagerIdle({
  token,
  timeoutMs,
  pollIntervalMs = 3000,
  request = homeAssistantWebSocketRequest,
  clock = () => Date.now(),
  wait = delay,
}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1
      || !Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1
      || typeof request !== "function" || typeof clock !== "function" || typeof wait !== "function") {
    fail("Home Assistant backup manager readiness inputs are invalid");
  }
  const deadline = clock() + timeoutMs;
  let lastState = "unknown";
  while (true) {
    const queryBudget = deadline - clock();
    if (queryBudget <= 0) break;
    let info;
    try {
      info = await request(token, { type: "backup/info" }, Math.min(30_000, queryBudget));
    } catch {
      fail("Home Assistant backup manager readiness query failed");
    }
    if (!info || typeof info.state !== "string" || !Array.isArray(info.backups)
        || !info.agent_errors || typeof info.agent_errors !== "object"
        || Array.isArray(info.agent_errors)) {
      fail("Home Assistant backup manager readiness response is invalid");
    }
    if (Object.keys(info.agent_errors).length > 0) {
      fail("Home Assistant backup manager readiness reported agent errors");
    }
    if (info.state === "idle") {
      if (clock() <= deadline) return info;
      break;
    }
    if (!knownBackupManagerBusyStates.has(info.state)) {
      fail("Home Assistant backup manager returned an unsupported state");
    }
    lastState = info.state;
    const remaining = deadline - clock();
    if (remaining <= 0) break;
    await wait(Math.min(pollIntervalMs, remaining));
  }
  fail(`Home Assistant backup manager readiness timed out: ${backupManagerTimeoutReason(lastState)}`);
}

export async function requestBackupGenerationWhenIdle({
  token,
  generationRequest,
  timeoutMs,
  pollIntervalMs = 3000,
  request = homeAssistantWebSocketRequest,
  clock = () => Date.now(),
  wait = delay,
}) {
  if (generationRequest?.type !== "backup/generate") {
    fail("Home Assistant backup generation request is invalid");
  }
  await waitForBackupManagerIdle({
    token,
    timeoutMs,
    pollIntervalMs,
    request,
    clock,
    wait,
  });
  return request(token, generationRequest);
}

export async function waitForProtectedBackup({
  token,
  backupId,
  agentId,
  includeDatabase = false,
  backupName,
  timeoutMs = 45 * 60 * 1000,
  request = homeAssistantWebSocketRequest,
  clock = () => Date.now(),
  wait = delay,
}) {
  const deadline = clock() + timeoutMs;
  let missingAfterFailure = false;
  while (true) {
    const queryBudget = deadline - clock();
    if (queryBudget <= 0) break;
    const info = await request(token, { type: "backup/info" }, Math.min(30_000, queryBudget));
    if (Object.keys(info?.agent_errors ?? {}).length > 0) {
      fail("Home Assistant backup inventory is incomplete");
    }
    const backup = info?.backups?.find((candidate) => candidate.backup_id === backupId);
    const agent = backup?.agents?.[agentId];
    if (backup && agent) {
      if (backup.failed_agent_ids?.length || backup.failed_folders?.length || backup.failed_addons?.length) {
        fail("Home Assistant reported an incomplete external backup");
      }
      if (agent.protected !== true || !Number.isSafeInteger(agent.size) || agent.size <= 0
          || backup.homeassistant_included !== true || backup.database_included !== includeDatabase
          || (backupName !== undefined && backup.name !== backupName)) {
        fail("Home Assistant external backup receipt is invalid");
      }
      return { backup, inventory: info.backups };
    }
    if (info?.state === "idle" && backup) fail("Home Assistant external upload did not complete");

    // HA's last action is manager-wide and contains no backup ID. Use it only
    // with a fresh, error-free inventory that lacks our job, then check again.
    const action = info?.last_action_event;
    const idleWithoutReceipt = info?.state === "idle" && Array.isArray(info.backups)
      && info.agent_errors && typeof info.agent_errors === "object" && !Array.isArray(info.agent_errors)
      && action?.manager_state === "create_backup" && action.state === "failed";
    if (idleWithoutReceipt && missingAfterFailure) {
      throw Object.assign(new Error("Home Assistant is idle without the requested backup receipt"), {
        code: "OFFSITE_BACKUP_RECEIPT_MISSING_AFTER_FAILURE",
      });
    }
    missingAfterFailure = idleWithoutReceipt;
    const remaining = deadline - clock();
    if (remaining > 0) await wait(Math.min(5_000, remaining));
  }
  fail("Home Assistant external upload verification timed out");
}

function inspectContainer(service) {
  const output = runChecked("docker", ["inspect", service, "--format", "{{json .State}}"]).trim();
  return JSON.parse(output);
}

function tcpReady(host, port, timeout = 3000) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const finish = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function serviceReady(service) {
  let state;
  try { state = inspectContainer(service); } catch { return false; }
  if (state.Running !== true || state.Restarting === true) return false;
  if (service === "homeassistant") return state.Health?.Status === "healthy";
  if (["nodered", "mosquitto", "zigbee2mqtt"].includes(service)) return probeService(service) === true;
  if (service === "matter_server") return tcpReady("127.0.0.1", 5580);
  if (service === "appdaemon") return tcpReady("127.0.0.1", 5050);
  if (service === "portainer") {
    const address = runChecked("docker", ["inspect", service, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"]);
    return Boolean(address) && tcpReady(address, 9000);
  }
  return false;
}

async function waitForServices(services, deadline) {
  while (Date.now() < deadline) {
    let ready = true;
    for (const service of services) {
      if (!await serviceReady(service)) { ready = false; break; }
    }
    if (ready) return;
    await delay(3000);
  }
  fail("service readiness deadline exceeded");
}

function assertSafePrivateOutput(target, root) {
  const resolved = path.resolve(target);
  const tempRoot = path.resolve(os.tmpdir());
  const stagingRoot = path.resolve(root, "homeassistant/backups");
  const relativeTemp = path.relative(tempRoot, resolved);
  const relativeStaging = path.relative(stagingRoot, resolved);
  const inTemp = relativeTemp && !relativeTemp.startsWith("..") && !path.isAbsolute(relativeTemp)
    && /(?:^|\/)(?:offsite-bundle|restore-test|offsite-staging)[^/]*/.test(relativeTemp.split(path.sep).join("/"));
  const inStaging = relativeStaging && !relativeStaging.startsWith("..") && !path.isAbsolute(relativeStaging)
    && relativeStaging.split(path.sep)[0].startsWith("offsite-staging-");
  if (!inTemp && !inStaging) fail("off-site output must use a private temporary or Home Assistant staging directory");
  if (fs.existsSync(resolved)) fail("off-site output already exists");
  return resolved;
}

function secureTree(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) fail("private source contains a symlink");
  if (stat.isFile()) {
    fs.chmodSync(target, 0o600);
    return [target];
  }
  if (!stat.isDirectory()) fail("private source contains an unsupported filesystem object");
  fs.chmodSync(target, 0o700);
  return fs.readdirSync(target, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => secureTree(path.join(target, entry.name)));
}

const containerSnapshotSources = {
  private_bindings: ["homeassistant", "/run/private-bindings/.", "directory"],
  nodered_credentials: ["nodered", "/data/flows_cred.json", "file"],
  nodered_flows: ["nodered", "/data/flows.json", "file"],
  nodered_context: ["nodered", "/data/context/.", "directory"],
  mosquitto_credentials: ["mosquitto", "/mosquitto/config/password.txt", "file"],
  mosquitto_persistence: ["mosquitto", "/mosquitto/data/.", "directory"],
  zigbee_configuration: ["zigbee2mqtt", "/app/data/configuration.yaml", "file"],
  zigbee_database: ["zigbee2mqtt", "/app/data/database.db", "file"],
  zigbee_coordinator_backup: ["zigbee2mqtt", "/app/data/coordinator_backup.json", "file"],
  zigbee_runtime_state: ["zigbee2mqtt", "/app/data/state.json", "file"],
  matter_fabric: ["matter_server", "/data/.", "directory"],
  portainer_state: ["portainer", "/data/.", "directory"],
  appdaemon_secrets: ["appdaemon", "/conf/secrets.yaml", "file"],
};

function copyFromStoppedContainer(logicalName, destination) {
  const mapping = containerSnapshotSources[logicalName];
  if (!mapping) fail(`no stopped-container snapshot mapping for ${logicalName}`);
  const [container, source, kind] = mapping;
  const archive = spawnSync("docker", ["cp", `${container}:${source}`, "-"], {
    encoding: null,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (archive.status !== 0 || !archive.stdout?.length) fail(`unable to snapshot stopped container for ${logicalName}`);
  const listing = spawnSync("tar", ["-tf", "-"], { input: archive.stdout, encoding: "utf8" });
  if (listing.status !== 0) fail(`container snapshot archive is invalid for ${logicalName}`);
  for (const entry of listing.stdout.split(/\r?\n/).filter(Boolean)) {
    const normalized = path.posix.normalize(entry.replace(/^\.\//, ""));
    if (!normalized || normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) {
      fail(`container snapshot archive contains an unsafe path for ${logicalName}`);
    }
  }
  const extractRoot = fs.mkdtempSync(path.join(path.dirname(destination), ".container-copy-"));
  const extracted = spawnSync("tar", ["--no-same-owner", "--no-same-permissions", "-xf", "-", "-C", extractRoot], {
    input: archive.stdout,
    encoding: "utf8",
  });
  if (extracted.status !== 0) fail(`unable to extract stopped container snapshot for ${logicalName}`);
  if (kind === "directory") {
    fs.renameSync(extractRoot, destination);
    return;
  }
  const extractedFiles = secureTree(extractRoot);
  if (extractedFiles.length !== 1) fail(`stopped container file snapshot is ambiguous for ${logicalName}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  fs.copyFileSync(extractedFiles[0], destination, fs.constants.COPYFILE_EXCL);
  fs.rmSync(extractRoot, { recursive: true, force: true });
}

function defaultRunningServices() {
  const result = spawnSync("docker", ["compose", "ps", "--status", "running", "--services"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.status !== 0) fail("unable to inspect Compose service state");
  return new Set(result.stdout.split(/\r?\n/).filter(Boolean));
}

function readPolicy(file = defaultPolicyFile) {
  let policy;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()
        || process.platform !== "win32" && path.resolve(file) === defaultPolicyFile && (stat.mode & 0o077) !== 0) {
      fail("off-site backup policy path is unsafe");
    }
    policy = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    fail("off-site backup policy is missing or invalid");
  }
  return policy;
}

function emptyRetentionState() {
  return { schema_version: 1, series: COMPOSE_RETENTION_SERIES, entries: [] };
}

function validateRetentionState(state) {
  if (!state || state.schema_version !== 1 || state.series !== COMPOSE_RETENTION_SERIES
      || !Array.isArray(state.entries)) fail("off-site retention registry is invalid");
  const ids = new Set();
  for (const entry of state.entries) {
    if (entry?.series !== COMPOSE_RETENTION_SERIES
        || typeof entry.backup_id !== "string" || !entry.backup_id
        || typeof entry.name !== "string" || !composeBackupNamePattern.test(entry.name)
        || typeof entry.backup_timestamp !== "string"
        || !Number.isSafeInteger(entry.size_bytes) || entry.size_bytes <= 0
        || (Object.hasOwn(entry, "database_included") && typeof entry.database_included !== "boolean")
        || entry.protected !== true || ids.has(entry.backup_id)) {
      fail("off-site retention registry entry is invalid");
    }
    ids.add(entry.backup_id);
  }
  return state;
}

function readRetentionState(file = retentionStateFile, legacyFile = null) {
  // Preserve an existing registry when upgrading an installation that used
  // .local-state. Never fall back if the new registry exists but is invalid.
  const fileStat = (candidate) => {
    try { return fs.lstatSync(candidate); }
    catch (error) {
      if (error?.code === "ENOENT") return null;
      fail("off-site retention registry path is unreadable");
    }
  };
  let source = file;
  let stat = fileStat(source);
  if (!stat && legacyFile) {
    source = legacyFile;
    stat = fileStat(source);
  }
  if (!stat) return emptyRetentionState();
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    fail("off-site retention registry path is unsafe");
  }
  try {
    return validateRetentionState(JSON.parse(fs.readFileSync(source, "utf8")));
  } catch (error) {
    if (error?.message?.startsWith("off-site retention")) throw error;
    fail("off-site retention registry is unreadable");
  }
}

function writeRetentionState(state, file = retentionStateFile) {
  validateRetentionState(state);
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const directoryStat = fs.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    fail("off-site retention registry directory is unsafe");
  }
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function backupMatchesRegistryEntry(backup, entry, agentId) {
  const agents = backup?.agents && typeof backup.agents === "object"
    ? Object.keys(backup.agents) : [];
  const agent = backup?.agents?.[agentId];
  return backup?.backup_id === entry.backup_id
    && backup.name === entry.name
    && composeBackupNamePattern.test(backup.name)
    && backup.date === entry.backup_timestamp
    && backup.homeassistant_included === true
    && backup.database_included === (entry.database_included ?? false)
    && Array.isArray(backup.addons) && backup.addons.length === 0
    && Array.isArray(backup.folders) && backup.folders.length === 0
    && agents.length === 1 && agents[0] === agentId
    && agent?.protected === true
    && agent.size === entry.size_bytes
    && !backup.failed_agent_ids?.length
    && !backup.failed_folders?.length
    && !backup.failed_addons?.length;
}

function retentionRegistryEntry(backup, agentId) {
  const agent = backup?.agents?.[agentId];
  const entry = {
    series: COMPOSE_RETENTION_SERIES,
    backup_id: backup?.backup_id,
    name: backup?.name,
    backup_timestamp: backup?.date,
    size_bytes: agent?.size,
    database_included: backup?.database_included,
    protected: agent?.protected,
  };
  validateRetentionState({ schema_version: 1, series: COMPOSE_RETENTION_SERIES, entries: [entry] });
  if (!backupMatchesRegistryEntry(backup, entry, agentId)) {
    fail("new Compose backup does not satisfy the strict retention signature");
  }
  return entry;
}

export function planComposeRetention({
  backups,
  agentId,
  registry,
  now = new Date(),
  maximumBackups = 90,
  maximumAgeDays = 90,
  newVerifiedBackupId = null,
  requireNewVerifiedBackup = false,
}) {
  if (!Array.isArray(backups) || typeof agentId !== "string" || !agentId
      || !Number.isInteger(maximumBackups) || maximumBackups < 1
      || !Number.isInteger(maximumAgeDays) || maximumAgeDays < 1) {
    fail("off-site retention inputs are invalid");
  }
  const state = validateRetentionState(structuredClone(registry));
  const byId = new Map(backups.map((backup) => [backup.backup_id, backup]));
  const matched = state.entries
    .filter((entry) => backupMatchesRegistryEntry(byId.get(entry.backup_id), entry, agentId))
    .map((entry) => ({ entry, backup: byId.get(entry.backup_id), timestamp: Date.parse(entry.backup_timestamp) }))
    .filter((candidate) => Number.isFinite(candidate.timestamp) && candidate.timestamp <= now.getTime())
    .sort((left, right) => right.timestamp - left.timestamp || left.entry.backup_id.localeCompare(right.entry.backup_id));
  if (requireNewVerifiedBackup && !matched.some((candidate) => candidate.entry.backup_id === newVerifiedBackupId)) {
    fail("retention requires the newly verified Compose backup in the strict registry");
  }
  const preservedId = newVerifiedBackupId ?? matched[0]?.entry.backup_id ?? null;
  const cutoff = now.getTime() - maximumAgeDays * 24 * 60 * 60 * 1000;
  const eligible = matched.filter((candidate, index) => candidate.entry.backup_id !== preservedId
    && (index >= maximumBackups || candidate.timestamp < cutoff));
  return {
    registered: state.entries.length,
    matched: matched.length,
    excluded: backups.length - matched.length,
    preserved_latest_verified: preservedId !== null,
    eligible_backup_ids: eligible.map((candidate) => candidate.entry.backup_id),
    retained_after_prune: matched.length - eligible.length,
  };
}

export async function applyComposeRetention({
  agentId,
  backups,
  newVerifiedBackup,
  policy,
  stateFile = retentionStateFile,
  legacyStateFile = stateFile === retentionStateFile ? legacyRetentionStateFile : null,
  now = new Date(),
}) {
  const entry = retentionRegistryEntry(newVerifiedBackup, agentId);
  const registry = readRetentionState(stateFile, legacyStateFile);
  registry.entries = [
    ...registry.entries.filter((candidate) => candidate.backup_id !== entry.backup_id),
    entry,
  ];
  writeRetentionState(registry, stateFile);

  const retention = policy.compose_bundle.retention_policy;
  const plan = planComposeRetention({
    backups,
    agentId,
    registry,
    now,
    maximumBackups: retention.maximum_daily_compose_backups,
    maximumAgeDays: retention.maximum_age_days,
    newVerifiedBackupId: entry.backup_id,
    requireNewVerifiedBackup: true,
  });
  // Observation only: preserve every registered copy. Re-enabling deletion
  // requires a separately reviewed code change; no CLI/policy flag bypasses this.
  return { eligible: plan.eligible_backup_ids.length, pruned: 0, mode: "observe_only" };
}

export async function retentionDryRun({
  policyFile = defaultPolicyFile,
  stateFile = retentionStateFile,
  legacyStateFile = stateFile === retentionStateFile ? legacyRetentionStateFile : null,
  now = new Date(),
} = {}) {
  const {manifest,policy} = configuration(path.join(repoRoot,"restore/private-state-manifest.yaml"),policyFile);
  const token = readHomeAssistantToken();
  const credentials = readHomeAssistantBackupCredentials();
  const info = await homeAssistantWebSocketRequest(token, { type: "backup/info" });
  if (!Array.isArray(info?.backups) || Object.keys(info.agent_errors ?? {}).length > 0) {
    fail("Home Assistant backup inventory is incomplete");
  }
  const retention = policy.compose_bundle.retention_policy;
  const plan = planComposeRetention({
    backups: info.backups,
    agentId: credentials.agent_id,
    registry: readRetentionState(stateFile, legacyStateFile),
    now,
    maximumBackups: retention.maximum_daily_compose_backups,
    maximumAgeDays: retention.maximum_age_days,
  });
  return {
    operation: "offsite-retention-dry-run",
    series: COMPOSE_RETENTION_SERIES,
    registered: plan.registered,
    matched: plan.matched,
    excluded: plan.excluded,
    eligible: plan.eligible_backup_ids.length,
    retained_after_prune: plan.retained_after_prune,
    deletes_performed: 0,
  };
}

// Components that joined the coverage after the receipt recorded in the policy.
// The receipt keeps the count it really proved. Only reviewed names may wait.
const componentsAwaitingReceipt = new Set([nodeRedFlowsComponent]);

function unprovenComponents(bundle) {
  const names = bundle.added_since_last_verified ?? [];
  if (!Array.isArray(names) || new Set(names).size !== names.length
      || names.some((name) => !componentsAwaitingReceipt.has(name) || !bundle.coverage?.includes(name))) {
    fail("off-site policy declares an unreviewed component without a receipt");
  }
  return names.length;
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry)) {
    fail(`${label} must be a non-empty string array`);
  }
  if (new Set(value).size !== value.length) fail(`${label} contains duplicates`);
}

export function validateOffsitePolicy(policy, manifest) {
  const protectedItem=manifest.items.find(item=>item.logical_name===mqttMetadataComponent);
  if(Boolean(protectedItem)!==Boolean(policy?.compose_bundle?.mqtt_metadata)||protectedItem&&
    JSON.stringify(protectedItem)!==JSON.stringify(JSON.parse(fs.readFileSync(mqttMetadataItemFile,'utf8'))))
    fail('protected MQTT component requires its exact reviewed policy and manifest');
  if(protectedItem)requireMetadataPolicy(policy.compose_bundle.mqtt_metadata);
  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;
  const timestamp = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value)
    && Number.isFinite(Date.parse(value));
  if (!policy || policy.schema_version !== 1 || policy.active !== true) {
    fail("off-site backup policy must be explicitly activated");
  }
  if (policy.homeassistant?.method !== "official-onedrive-integration"
      || policy.homeassistant.account_type !== "personal"
      || policy.homeassistant.local_backup_source !== "homeassistant/backups"
      || policy.homeassistant.app_folder_only !== true
      || policy.homeassistant.encryption_enabled !== true
      || policy.homeassistant.delete_files_permanently !== false
      || policy.homeassistant.retention_status !== "not-covered-compose-only"
      || policy.homeassistant.oauth_status !== "verified-connected") {
    fail("Home Assistant OneDrive policy is not fail-closed");
  }
  const runtimeVerification = policy.homeassistant.runtime_verification;
  if (runtimeVerification?.method !== "authenticated-home-assistant-websocket-api"
      || !timestamp(runtimeVerification.checked_at)
      || runtimeVerification.integration_connected !== true
      || runtimeVerification.backup_location_available !== true
      || runtimeVerification.selected_for_automatic_backups !== false
      || runtimeVerification.completed_external_upload !== true
      || runtimeVerification.encryption_enabled !== true
      || runtimeVerification.delete_files_permanently !== "unknown"
      || runtimeVerification.limitation
        !== "isolated-structural-restore-verified-functional-services-not-tested") {
    fail("Home Assistant runtime verification must preserve the verified encrypted-copy boundary");
  }
  const verifiedBackup = policy.homeassistant.last_verified_external_backup;
  if (verifiedBackup?.destination !== "personal-onedrive-app-folder"
      || !timestamp(verifiedBackup.backup_timestamp)
      || !positive(verifiedBackup.size_bytes)
      || verifiedBackup.protected !== true
      || verifiedBackup.homeassistant_included !== true
      || verifiedBackup.database_included !== true
      || !Array.isArray(verifiedBackup.additional_folders)
      || !positive(verifiedBackup.local_backups_preserved)
      || verifiedBackup.restore_tested !== true
      || verifiedBackup.restore_scope !== "isolated-archive-registries-and-sqlite-integrity"
      || !positive(verifiedBackup.downloaded_decrypted_size_bytes)
      || verifiedBackup.downloaded_decrypted_size_bytes > verifiedBackup.size_bytes
      || verifiedBackup.functional_services_tested !== false) {
    fail("Home Assistant external backup receipt is incomplete");
  }
  if (JSON.stringify(policy.homeassistant.requested_permissions)
      !== JSON.stringify(["Files.ReadWrite.AppFolder", "offline_access", "openid"])) {
    fail("Home Assistant OneDrive permissions changed unexpectedly");
  }
  if (policy.compose_bundle?.transport !== "homeassistant-encrypted-backup-wrapper"
      || policy.compose_bundle.sync_allowed !== false
      || policy.compose_bundle.automatic_delete !== true
      || policy.compose_bundle.homeassistant_wrapper?.protected_required !== true
      || policy.compose_bundle.homeassistant_wrapper?.remote_only !== true
      || typeof policy.compose_bundle.homeassistant_wrapper?.include_database !== "boolean"
      || policy.compose_bundle.homeassistant_wrapper?.schedule_unchanged !== true
      || policy.compose_bundle.homeassistant_wrapper?.retention_unchanged !== true
      || policy.compose_bundle.homeassistant_wrapper?.generic_upload_action_rejected
        !== "no-supported-download-for-roundtrip-verification") {
    fail("Compose off-site transport must use the protected Home Assistant wrapper");
  }
  const retention = policy.compose_bundle.retention_policy;
  if (policy.compose_bundle.retention_status !== "active-compose-only"
      || retention?.status !== "approved-active"
      || !timestamp(retention.approved_at)
      || retention.quota_measurement_metadata_only !== true
      || !timestamp(retention.measured_at)
      || !positive(retention.remote_backup_count)
      || retention.protected_backup_count !== retention.remote_backup_count
      || !positive(retention.current_remote_backup_bytes)
      || !positive(retention.quota_total_bytes)
      || !nonnegative(retention.quota_used_bytes)
      || !positive(retention.quota_remaining_bytes)
      || retention.quota_used_bytes + retention.quota_remaining_bytes !== retention.quota_total_bytes
      || retention.current_remote_backup_bytes > retention.quota_used_bytes
      || retention.quota_deleted_bytes_at_measurement !== 0
      || !positive(retention.maximum_daily_compose_backups) || retention.maximum_daily_compose_backups > 90
      || !positive(retention.maximum_age_days) || retention.maximum_age_days > 90
      || !positive(retention.estimated_daily_compose_backup_bytes)
      || retention.estimated_retained_compose_bytes !== retention.estimated_daily_compose_backup_bytes * retention.maximum_daily_compose_backups
      || retention.estimated_total_with_one_full_homeassistant_backup_bytes !== retention.estimated_retained_compose_bytes + verifiedBackup.size_bytes
      || retention.estimated_recycle_bin_bytes_for_30_days !== retention.estimated_daily_compose_backup_bytes * 30
      || retention.estimated_total_with_recycle_bin_and_one_full_backup_bytes !== retention.estimated_total_with_one_full_homeassistant_backup_bytes + retention.estimated_recycle_bin_bytes_for_30_days
      || retention.estimated_total_with_recycle_bin_and_one_full_backup_bytes > retention.quota_remaining_bytes
      || !Number.isFinite(retention.estimated_percent_of_current_free_space)
      || Math.abs(retention.estimated_percent_of_current_free_space - retention.estimated_total_with_one_full_homeassistant_backup_bytes * 100 / retention.quota_remaining_bytes) > 0.1
      || !Number.isFinite(retention.estimated_percent_with_recycle_bin_of_current_free_space)
      || Math.abs(retention.estimated_percent_with_recycle_bin_of_current_free_space - retention.estimated_total_with_recycle_bin_and_one_full_backup_bytes * 100 / retention.quota_remaining_bytes) > 0.1
      || retention.deletion_enabled !== true
      || retention.delete_permanently !== false
      || retention.move_to_onedrive_recycle_bin !== true
      || retention.empty_recycle_bin !== false
      || retention.scope !== "exact-daily-offsite-compose-backups-only"
      || retention.series !== COMPOSE_RETENTION_SERIES
      || retention.strict_registry_required !== true
      || retention.preserve_latest_verified_backup !== true
      || retention.prune_only_after_new_verified_backup !== true) {
    fail("Compose retention must remain strict, recycle-bin-only, and fail-closed");
  }
  if (policy.daily_orchestration?.status !== "active"
      || policy.daily_orchestration.trigger !== "after-successful-git-backup-before-any-update"
      || policy.daily_orchestration.failure_blocks_updates !== true
      || policy.daily_orchestration.mutual_exclusion_lock !== ".daily-maintenance.lock"
      || policy.daily_orchestration.service_stop_required !== true
      || typeof policy.daily_orchestration.approved_recurring_window !== "string"
      || !policy.daily_orchestration.approved_recurring_window.trim()
      || !positive(policy.daily_orchestration.maximum_service_outage_seconds)
      || policy.daily_orchestration.maximum_service_outage_seconds > 600
      || !positive(policy.daily_orchestration.expected_service_outage_seconds)
      || policy.daily_orchestration.expected_service_outage_seconds > policy.daily_orchestration.maximum_service_outage_seconds
      || !positive(policy.daily_orchestration.maximum_backup_manager_ready_wait_seconds)
      || policy.daily_orchestration.maximum_backup_manager_ready_wait_seconds > 180
      || policy.daily_orchestration.remote_retention_rotation_approved !== true
      || policy.daily_orchestration.manual_backup_deletion_allowed !== false
      || policy.daily_orchestration.quota_failure_behavior
        !== "fail-closed-block-updates-and-preserve-existing-backups"
      || policy.daily_orchestration.estimated_remote_growth_bytes_per_daily_cycle !== retention.estimated_daily_compose_backup_bytes
      || policy.daily_orchestration.estimated_remote_growth_bytes_per_30_days !== retention.estimated_recycle_bin_bytes_for_30_days
      || policy.daily_orchestration.deployed !== true
      || !timestamp(policy.daily_orchestration.activation_evidence?.node_red_reloaded_at)
      || !positive(policy.daily_orchestration.activation_evidence.node_red_reload_seconds)
      || policy.daily_orchestration.activation_evidence.node_red_reload_seconds > policy.daily_orchestration.maximum_service_outage_seconds
      || policy.daily_orchestration.activation_evidence.node_red_health !== "healthy"
      || !/^[a-f0-9]{64}$/.test(policy.daily_orchestration.activation_evidence.loaded_flow_sha256)
      || policy.daily_orchestration.activation_evidence.other_services_restarted !== false
      || policy.daily_orchestration.activation_evidence.startup_cycle_dispatched !== false
      || (policy.daily_orchestration.activation_evidence.first_scheduled_run_retention_pruned === true
        && policy.daily_orchestration.activation_evidence.first_scheduled_run_new_compose_backup !== true)) {
    fail("daily off-site orchestration must preserve the approved retention boundary");
  }
  if (JSON.stringify(policy.compose_bundle.homeassistant_wrapper.requested_permissions)
      !== JSON.stringify(policy.homeassistant.requested_permissions)) {
    fail("Compose wrapper must reuse the existing Home Assistant OneDrive permission surface");
  }
  const composeBackup = policy.compose_bundle.last_verified_external_backup;
  if (composeBackup?.destination !== "personal-onedrive-app-folder"
      || !timestamp(composeBackup.backup_timestamp)
      || composeBackup.size_bytes !== retention.estimated_daily_compose_backup_bytes
      || !positive(composeBackup.downloaded_decrypted_size_bytes)
      || composeBackup.downloaded_decrypted_size_bytes > composeBackup.size_bytes
      || composeBackup.protected !== true
      || composeBackup.homeassistant_included !== true
      || composeBackup.database_included !== false
      || !Array.isArray(policy.compose_bundle.coverage)
      || composeBackup.components !== policy.compose_bundle.coverage.length - unprovenComponents(policy.compose_bundle)
      || !positive(composeBackup.files) || composeBackup.files < composeBackup.components
      || !positive(composeBackup.payload_bytes)
      || composeBackup.checksums_verified !== true
      || composeBackup.restore_tested !== true
      || composeBackup.restore_scope !== "isolated-file-restore"
      || composeBackup.functional_services_tested !== false
      || !positive(composeBackup.local_backups_preserved)
      || !positive(composeBackup.remote_backups_present)) {
    fail("Compose external backup receipt is incomplete");
  }
  for (const scope of ["Files.ReadWrite.All", "Sites.Read.All"]) {
    if (!policy.compose_bundle.rclone_fallback?.rejected_default_scopes?.includes(scope)) {
      fail("broad rclone default scopes must be rejected");
    }
  }
  if (policy.compose_bundle.rclone_fallback?.configured !== false
      || policy.compose_bundle.rclone_fallback?.requires_separate_authorization !== true
      || JSON.stringify(policy.compose_bundle.rclone_fallback?.proposed_scopes)
        !== JSON.stringify(["Files.ReadWrite", "offline_access"])) {
    fail("rclone must remain an unconfigured separately authorized fallback");
  }
  for (const [label, list] of [
    ["homeassistant.coverage", policy.homeassistant.coverage],
    ["compose_bundle.coverage", policy.compose_bundle.coverage],
    ["separate_approval.coverage", policy.separate_approval?.coverage],
    ["required_confirmations", policy.required_confirmations],
    ["completed_confirmations", policy.completed_confirmations],
  ]) assertStringArray(list, label);

  const itemByName = new Map(manifest.items.map((item) => [item.logical_name, item]));
  const classified = [
    ...policy.homeassistant.coverage,
    ...policy.compose_bundle.coverage,
    ...policy.separate_approval.coverage,
  ];
  if (new Set(classified).size !== classified.length) fail("off-site coverage overlaps");
  if (classified.length !== manifest.items.length || classified.some((name) => !itemByName.has(name))) {
    fail("off-site coverage must classify every private-state component exactly once");
  }
  for (const item of manifest.items) {
    if (!classified.includes(item.logical_name)) fail(`unclassified component: ${item.logical_name}`);
  }
  for (const name of policy.homeassistant.coverage) {
    if (itemByName.get(name).component !== "homeassistant") fail("Home Assistant surface contains a non-HA component");
  }
  for (const name of policy.compose_bundle.coverage) {
    if (itemByName.get(name).kind.startsWith("external-")) fail("external identity state cannot enter the default bundle");
  }
  for (const name of policy.separate_approval.coverage) {
    if (!itemByName.get(name).kind.startsWith("external-")) fail("separate approval is reserved for external state");
  }
  return policy;
}

export function composeBundleManifest(manifest, policy) {
  const itemByName = new Map(manifest.items.map((item) => [item.logical_name, item]));
  const coverage = new Set(policy.compose_bundle.coverage);
  const addDependencies = (name) => {
    const item = itemByName.get(name);
    if (!item) fail(`unknown Compose coverage component: ${name}`);
    for (const dependency of item.dependencies) {
      if (!coverage.has(dependency)) {
        coverage.add(dependency);
        addDependencies(dependency);
      }
    }
  };
  for (const name of [...coverage]) addDependencies(name);
  return {
    ...manifest,
    items: manifest.items.filter((item) => coverage.has(item.logical_name)),
  };
}

export function verifyOffsiteBundle(backupDir, {
  manifestFile = path.join(repoRoot, "restore/private-state-manifest.yaml"),
  policyFile = defaultPolicyFile,
} = {}) {
  const {manifest,policy} = configuration(manifestFile,policyFile);
  return verifyConfiguredBundle(backupDir,{manifest,policy});
}
const unpublishedCommitsFile = "unpublished-commits.bundle";

// The Raspberry commits every night but only a PC publishes. Until then these
// commits exist on one disk, so the encrypted copy carries them as a Git bundle.
export function captureUnpublishedCommits(target, head, { repositoryRoot = repoRoot } = {}) {
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: repositoryRoot, encoding: "utf8", timeout: 60_000 });
    if (result.status !== 0) fail("unpublished commits could not be captured");
    return result.stdout.trim();
  };
  const base = git("merge-base", "refs/remotes/origin/main", head);
  const commits = Number(git("rev-list", "--count", `${base}..${head}`));
  if (commits === 0) return null;
  if (git("rev-parse", "HEAD") !== head) fail("repository commit changed during capture");
  const file = path.join(target, unpublishedCommitsFile);
  git("bundle", "create", "--quiet", file, "HEAD", `^${base}`);
  fs.chmodSync(file, 0o600);
  if (!git("bundle", "list-heads", file).split("\n").includes(`${head} HEAD`)) fail("unpublished commits could not be captured");
  return { file: unpublishedCommitsFile, base, commits, sha256: sha256File(file) };
}

function verifyUnpublishedCommits(backupDir, record) {
  const file = path.join(backupDir, unpublishedCommitsFile);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!record && !stat) return;
  if (!record || !stat?.isFile() || sha256File(file) !== record.sha256) fail("unpublished commits do not match the bundle");
}

function verifyConfiguredBundle(backupDir,{manifest,policy}) {
  const expected = composeBundleManifest(manifest, policy);
  const result = verifyBundle(backupDir, {
    canonicalManifest: expected,
    requiredComponentNames: policy.compose_bundle.coverage,
  });
  const actual = result.metadata.components.map((component) => component.logical_name).sort();
  const required = [...policy.compose_bundle.coverage].sort();
  if (JSON.stringify(actual) !== JSON.stringify(required)) {
    fail("off-site bundle must contain the complete approved Compose coverage");
  }
  if(expected.items.some(i=>i.logical_name===mqttMetadataComponent))
    verifyBackupSnapshot(path.resolve(backupDir,'components',mqttMetadataComponent,'payload'));
  verifyUnpublishedCommits(backupDir, result.metadata.unpublished_commits);
  return {
    operation: "offsite-backup-verify",
    valid: true,
    components: result.components,
    files: result.files,
    bytes: result.bytes,
  };
}

export function captureOffsiteBundle(outputDir, {
  root = repoRoot,
  manifestFile = path.join(repoRoot, "restore/private-state-manifest.yaml"),
  policyFile = defaultPolicyFile,
  runningServices = null,
  copyUnreadableSource = copyFromStoppedContainer,
  // Only an injected commit skips the unpublished history of this checkout.
  capturedHead = currentGitValue(["rev-parse", "HEAD"], ""),
  unpublishedCommits = captureUnpublishedCommits,
  repositoryCommit = capturedHead,
  repositoryBranch = currentGitValue(["branch", "--show-current"], "detached"),
  createdAt = new Date().toISOString(),
  architecture = process.arch,
  containerImageDigests = {},
  mqttSnapshot = null,
} = {}) {
  const {manifest,policy} = configuration(manifestFile,policyFile);
  return captureConfiguredBundle(outputDir,{root,runningServices,copyUnreadableSource,capturedHead:repositoryCommit===capturedHead?capturedHead:null,unpublishedCommits,repositoryCommit,repositoryBranch,createdAt,architecture,containerImageDigests,mqttSnapshot},
    {manifest,policy},{verifyCompletion:target=>verifyOffsiteBundle(target,{manifestFile,policyFile})});
}
function captureConfiguredBundle(outputDir,{
  root=repoRoot,runningServices=null,copyUnreadableSource=copyFromStoppedContainer,
  repositoryCommit=currentGitValue(['rev-parse','HEAD'],''),capturedHead=null,unpublishedCommits=captureUnpublishedCommits,repositoryBranch=currentGitValue(['branch','--show-current'],'detached'),
  createdAt=new Date().toISOString(),architecture=process.arch,containerImageDigests={},mqttSnapshot=null,
}={}, {manifest,policy}, {bootstrap=null,preserveFailure=false,verifyCompletion=null}={}) {
  const target = assertSafePrivateOutput(outputDir, root);
  const itemByName = new Map(manifest.items.map((item) => [item.logical_name, item]));
  const items = policy.compose_bundle.coverage.map((name) => itemByName.get(name));
  const includesMetadata=items.some(i=>i.logical_name===mqttMetadataComponent);
  if(includesMetadata) {
    if(!mqttSnapshot||typeof mqttSnapshot.operation_id!=='string')fail('protected MQTT snapshot is required');
    verifyBackupSnapshot(mqttSnapshot.directory,{operationId:mqttSnapshot.operation_id});
  } else if(mqttSnapshot!==null)fail('unapproved protected MQTT snapshot');
  const requiredStops = [...new Set(items.flatMap((item) => item.service_must_be_stopped))].sort();
  const activeServices = runningServices ?? defaultRunningServices();
  const stillRunning = requiredStops.filter((service) => activeServices.has(service));
  if (stillRunning.length) fail(`consistent capture requires stopped services: ${stillRunning.join(",")}`);
  if (!/^[0-9a-f]{40}$/.test(repositoryCommit)) fail("repository commit is unavailable");

  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  try {
    const bundleManifest = composeBundleManifest(manifest, policy);
    const manifestPath = path.join(target, "manifest.yaml");
    writePrivateJson(manifestPath, bundleManifest);
    const components = [];
    const checksumEntries = [];
    for (const item of [...items].sort((left, right) => left.restore_order - right.restore_order)) {
      const source = path.resolve(root, item.source);
      const relativePayload = `components/${item.logical_name}/payload`;
      const payload = path.join(target, ...relativePayload.split("/"));
      let sourceStat;
      if(item.logical_name===mqttMetadataComponent) {
        fs.mkdirSync(path.dirname(payload),{recursive:true,mode:0o700});
        copyTree(mqttSnapshot.directory,payload);
        verifyBackupSnapshot(payload,{operationId:mqttSnapshot.operation_id});sourceStat=null;
      } else try {
        sourceStat = fs.lstatSync(source);
      } catch (error) {
        if (["EACCES", "EPERM"].includes(error?.code) && containerSnapshotSources[item.logical_name]) {
          copyUnreadableSource(item.logical_name, payload);
          sourceStat = null;
        } else {
          fail(`private source is unavailable for ${item.logical_name}`);
        }
      }
      if (sourceStat) {
        if (sourceStat.isSymbolicLink()) fail(`private source symlink rejected for ${item.logical_name}`);
        if (item.kind === "file" && !sourceStat.isFile()) fail(`private source kind mismatch for ${item.logical_name}`);
        if (item.kind === "directory" && !sourceStat.isDirectory()) fail(`private source kind mismatch for ${item.logical_name}`);
        try {
          fs.mkdirSync(path.dirname(payload), { recursive: true, mode: 0o700 });
          if (sourceStat.isFile()) fs.copyFileSync(source, payload, fs.constants.COPYFILE_EXCL);
          else copyTree(source, payload);
        } catch (error) {
          if (["EACCES", "EPERM"].includes(error?.code) && containerSnapshotSources[item.logical_name]) {
            fs.rmSync(payload, { recursive: true, force: true });
            copyUnreadableSource(item.logical_name, payload);
          } else {
            throw error;
          }
        }
      }
      const files = secureTree(payload);
      const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
      components.push({ logical_name: item.logical_name, payload_path: relativePayload, kind: item.kind, bytes });
      for (const file of files) {
        const stat = fs.statSync(file);
        checksumEntries.push({
          path: path.relative(target, file).split(path.sep).join("/"),
          sha256: sha256File(file),
          bytes: stat.size,
          mode: `0${(stat.mode & 0o777).toString(8).padStart(3, "0")}`,
        });
      }
    }
    const checksums = {
      schema_version: 1,
      algorithm: "sha256",
      files: checksumEntries,
    };
    writePrivateJson(path.join(target, "checksums.json"), checksums);
    const unpublished = capturedHead ? unpublishedCommits(target, capturedHead) : null;
    const metadata = {
      schema_version: 1,
      repository_commit: repositoryCommit,
      ...(unpublished ? { unpublished_commits: unpublished } : {}),
      repository_branch_or_release: repositoryBranch || "detached",
      created_at_utc: createdAt,
      host_architecture: architecture,
      component_versions: {},
      container_image_digests: containerImageDigests,
      enabled_modules: ["core", ...[...new Set(items.map((item) => item.module))].filter((name) => name !== "core").sort()],
      components,
      manifest_sha256: sha256File(manifestPath),
      checksums: "checksums.json",
      verification_status: "verified",
      encryption_method: "external-required",
      ...(bootstrap?{bootstrap}:{}),
    };
    writePrivateJson(path.join(target, "bundle.json"), metadata);
    const verification = verifyCompletion?verifyCompletion(target):verifyConfiguredBundle(target, {manifest,policy});
    return {
      operation: "offsite-backup-capture",
      captured: true,
      requires_encrypted_outer_transport: true,
      services_confirmed_stopped: requiredStops,
      recorder_included: policy.compose_bundle.coverage.includes("homeassistant_database"),
      components: verification.components,
      bundle_capture_at: metadata.created_at_utc,
      bundle_sha256: bundleFingerprint({metadata, checksums}),
      repository_commit: metadata.repository_commit,
      files: verification.files,
      bytes: verification.bytes,
      values_printed: false,
    };
  } catch (error) {
    if(!preserveFailure)fs.rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

export function restoreOffsiteBundle(backupDir, destination, {
  manifestFile = path.join(repoRoot, "restore/private-state-manifest.yaml"),
  policyFile = defaultPolicyFile,
  repositoryRoot = repoRoot,
} = {}) {
  const {manifest,policy} = configuration(manifestFile,policyFile);
  return restoreConfiguredBundle(backupDir,destination,{repositoryRoot},{manifest,policy});
}
function restoreConfiguredBundle(backupDir,destination,{repositoryRoot=repoRoot}={}, {manifest,policy}) {
  const expected = composeBundleManifest(manifest, policy);
  if(expected.items.some(i=>i.logical_name===mqttMetadataComponent))
    verifyBackupSnapshot(path.resolve(backupDir,'components',mqttMetadataComponent,'payload'));
  const result = applyRestore(backupDir, destination, {
    confirm: "RESTORE_PRIVATE_STATE",
    canonicalManifest: expected,
    requiredComponentNames: policy.compose_bundle.coverage,
    repositoryRoot,
  });
  return {
    operation: "offsite-backup-restore-test",
    restored: result.applied,
    components: result.restored.length,
    bundle_capture_at: result.bundle_capture_at,
    bundle_sha256: result.bundle_sha256,
    values_printed: false,
    production_untouched: true,
    functional_services_tested: false,
  };
}

function measurePath(target) {
  const visit = (current) => {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) fail("private source contains a symlink");
    if (stat.isFile()) return { bytes: stat.size, files: 1 };
    if (!stat.isDirectory()) fail("private source contains an unsupported filesystem object");
    return fs.readdirSync(current, { withFileTypes: true }).reduce((total, entry) => {
      if (entry.isSymbolicLink()) fail("private source contains a symlink");
      const measured = visit(path.join(current, entry.name));
      return { bytes: total.bytes + measured.bytes, files: total.files + measured.files };
    }, { bytes: 0, files: 0 });
  };
  try {
    if (!fs.existsSync(target)) return { status: "missing", bytes: null, files: null };
    return { status: "measured", ...visit(target) };
  } catch (error) {
    if (["EACCES", "EPERM"].includes(error?.code)) return { status: "unreadable", bytes: null, files: null };
    throw error;
  }
}

function captureGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const services = [...item.service_must_be_stopped].sort();
    const key = services.join(",") || "no-stop";
    if (!groups.has(key)) groups.set(key, { services_to_stop: services, components: [] });
    groups.get(key).components.push(item.logical_name);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    components: group.components.sort(),
    requires_explicit_stop_approval: group.services_to_stop.length > 0,
  }));
}

function executableAvailable(command, envPath = process.env.PATH ?? "") {
  return envPath.split(path.delimiter).filter(Boolean).some((directory) => {
    try {
      fs.accessSync(path.join(directory, command), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

export function buildOffsitePlan({
  root = repoRoot,
  manifestFile,
  policyFile = defaultPolicyFile,
  measure = false,
  envPath = process.env.PATH ?? "",
} = {}) {
  const resolvedManifest = manifestFile ?? path.join(root, "restore/private-state-manifest.yaml");
  const {manifest,policy} = configuration(resolvedManifest,policyFile);
  const itemByName = new Map(manifest.items.map((item) => [item.logical_name, item]));
  const composeItems = policy.compose_bundle.coverage.map((name) => itemByName.get(name));
  const measurements = measure ? Object.fromEntries(composeItems.map((item) => [
    item.logical_name,
    item.logical_name===mqttMetadataComponent?{status:'generated_at_capture',bytes:null}:measurePath(path.join(root, item.source)),
  ])) : null;
  const measured = Object.values(measurements ?? {}).filter((entry) => entry.status === "measured");
  const missing = Object.entries(measurements ?? {}).filter(([, entry]) => !['measured','generated_at_capture'].includes(entry.status)).map(([name]) => name);
  const homeassistantLocalBackups = measure
    ? measurePath(path.join(root, policy.homeassistant.local_backup_source))
    : null;
  return {
    operation: measure ? "offsite-backup-measure" : "offsite-backup-plan",
    status: "encrypted-copies-and-isolated-structural-restores-verified",
    active: true,
    copies_private_data: false,
    configures_credentials: false,
    requests_oauth_consent: false,
    stops_services: false,
    deletes_local_or_remote_data: false,
    surfaces: {
      homeassistant: {
        method: policy.homeassistant.method,
        coverage: policy.homeassistant.coverage,
        requested_permissions: policy.homeassistant.requested_permissions,
        app_folder_only: true,
        encryption_enabled: true,
        delete_files_permanently: false,
        oauth_status: policy.homeassistant.oauth_status,
        runtime_verification: policy.homeassistant.runtime_verification,
        last_verified_external_backup: policy.homeassistant.last_verified_external_backup,
        retention_status: policy.homeassistant.retention_status,
      },
      compose_bundle: {
        method: policy.compose_bundle.method,
        coverage: policy.compose_bundle.coverage,
        capture_groups: captureGroups(composeItems),
        transport: policy.compose_bundle.transport,
        homeassistant_wrapper: policy.compose_bundle.homeassistant_wrapper,
        rclone_fallback: policy.compose_bundle.rclone_fallback,
        sync_allowed: false,
        automatic_delete: policy.compose_bundle.automatic_delete,
        retention_status: policy.compose_bundle.retention_status,
        retention_policy: policy.compose_bundle.retention_policy,
        restic_fallback: policy.compose_bundle.restic_fallback,
        last_verified_external_backup: policy.compose_bundle.last_verified_external_backup,
      },
      separate_approval: policy.separate_approval,
    },
    tools: {
      rclone_available: executableAvailable("rclone", envPath),
      restic_available: executableAvailable("restic", envPath),
      installation_performed: false,
    },
    measurement: measure ? {
      metadata_only: true,
      homeassistant_local_backups: homeassistantLocalBackups,
      components: measurements,
      measured_bytes: measured.reduce((sum, entry) => sum + entry.bytes, 0),
      measured_files: measured.reduce((sum, entry) => sum + entry.files, 0),
      incomplete_components: missing,
    } : null,
    required_confirmations: policy.required_confirmations,
    completed_confirmations: policy.completed_confirmations,
    next_user_action: "observe the first scheduled daily execution and its fail-closed retention receipt",
  };
}

export function dailyCycleReadiness({
  manifestFile = path.join(repoRoot, "restore/private-state-manifest.yaml"),
  policyFile = defaultPolicyFile,
} = {}) {
  const {manifest,policy} = configuration(manifestFile,policyFile);
  const daily = policy.daily_orchestration;
  const ready = policy.active === true
    && daily.status === "active"
    && typeof daily.approved_recurring_window === "string"
    && daily.approved_recurring_window.length > 0
    && daily.deployed === true;
  return {
    ready,
    reason: ready ? "approved" : "daily-offsite-backup-not-active",
    components: ready ? policy.compose_bundle.coverage.length : 0,
    capture_verified: false,
    remote_verified: false,
    protected: false,
  };
}

// Known failure texts -> fixed codes. The message itself never leaves; an
// unknown text becomes `unclassified_error` (the stage still says where).
const ERROR_CODES = new Map([
  ["EACCES", "eacces"], ["EPERM", "eperm"], ["ENOENT", "enoent"],
  ["EEXIST", "existing_operation_requires_reconciliation"], ["ENOSPC", "enospc"], ["EROFS", "erofs"], ["ETIMEDOUT", "timeout"],
  ["ECONNREFUSED", "connection_refused"], ["ECONNRESET", "connection_reset"],
  ["MQTT_METADATA_BACKUP_UNCONFIRMED", "mqtt_metadata_backup_unconfirmed"],
  ["MQTT_METADATA_BACKUP_RESCUED", "mqtt_metadata_backup_rescued"],
  ["OFFSITE_BACKUP_RECEIPT_MISSING_AFTER_FAILURE", "offsite_backup_receipt_missing_after_failure"],
]);
const ERROR_CLASSES = [
  [/recovery capture requires an exact/, "recovery_confirmation_missing"],
  [/recovery capture maintenance lock/, "recovery_maintenance_lock_unavailable"],
  [/recovery capture requires a clean/, "recovery_checkout_dirty"],
  [/recovery staging cleanup/, "recovery_staging_cleanup_unconfirmed"],
  [/all protected services must be running/, "services_not_running_before"],
  [/Zigbee maintenance barrier/, "zigbee_maintenance_unconfirmed"],
  [/installed MQTT observer requires/, "mqtt_metadata_contract"],
  [/consistent off-site capture did not verify/, "capture_unverified"],
  [/maximum service outage exceeded/, "service_outage_exceeded"],
  [/service readiness deadline exceeded/, "service_readiness_timeout"],
  [/off-site staging already exists/, "staging_already_exists"],
  [/Home Assistant backup request failed/, "home_assistant_backup_request_failed"],
  [/backup manager .*(busy|ready)|not idle/i, "backup_manager_not_ready"],
  [/did not return a backup job/, "backup_job_missing"],
  [/backup inventory is incomplete/, "backup_inventory_incomplete"],
  [/reported an incomplete external backup/, "external_backup_incomplete"],
  [/external backup receipt is invalid/, "external_backup_receipt_invalid"],
  [/external upload did not complete/, "external_upload_incomplete"],
  [/upload verification timed out/, "remote_verification_timeout"],
  [/backup agent changed/, "backup_agent_changed"],
  [/retention requires/, "retention_registry_missing"],
  [/timed? ?out|ETIMEDOUT/i, "timeout"],
];

export function errorClass(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (ERROR_CODES.has(code)) return ERROR_CODES.get(code);
  const message = typeof error?.message === "string" ? error.message : "";
  return ERROR_CLASSES.find(([pattern]) => pattern.test(message))?.[1] ?? "unclassified_error";
}

// Receipts contain only fixed fields and values produced by this module.
const receiptDir = path.join(repoRoot, "homeassistant/.daily-update-trigger");
const lastSuccessFile = path.join(receiptDir, "offsite-backup-last-success");
const lastRestoreTestFile = path.join(receiptDir, "offsite-restore-test-last");
const observationDir = path.join(repoRoot, ".local-state/offsite-backup-evidence");

export function writeReceipt(file, fields, mode = 0o660) {
  const line = Object.entries(fields).map(([key, value]) => `${key}=${value}`).join(" ");
  const directory = fs.mkdtempSync(path.join(path.dirname(file), ".offsite-receipt-"));
  try {
    const temporary = path.join(directory, "receipt");
    fs.writeFileSync(temporary, `${line}\n`, { mode, flush: true });
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function recordWithObservation(file, fields, origin = "daily") {
  writeReceipt(file, fields);
  projectObservation(file, fields, origin);
}

// The MCP observes this copy. Only the normal worker owns the release receipt.
export function projectObservation(file, fields, origin, directory = observationDir) {
  if (fields.status !== "success" &&
      !(path.basename(file) === path.basename(lastRestoreTestFile) && fields.status === "failed")) return;
  if (!["daily", "recovery", "manual"].includes(origin)) fail("invalid observation origin");
  const projected = { origin };
  for (const key of ["status", "finished_at", "components", "capture_verified", "remote_verified", "protected",
    "backup_timestamp", "bundle_capture_at", "bundle_sha256", "recorder_included"]) {
    if (fields[key] !== undefined) projected[key] = fields[key];
  }
  try {
    writeReceipt(path.join(directory, path.basename(file)), projected, 0o644);
  } catch {
    process.stderr.write("offsite_backup_observation_receipt_unavailable\n");
  }
}

export function runRestoreTestCommand({
  restore,
  write = text => process.stdout.write(text),
  record = fields => recordWithObservation(lastRestoreTestFile, fields, "manual"),
}) {
  let result;
  try {
    result = restore();
  } catch (error) {
    const error_class = errorClass(error);
    record({ finished_at: new Date().toISOString(), status: "failed", error_class });
    write(`${JSON.stringify({ restored: false, error_class })}\n`);
    return 1;
  }
  const identity = typeof result.bundle_sha256 === "string" && /^[a-f0-9]{64}$/.test(result.bundle_sha256)
    && typeof result.bundle_capture_at === "string" && Number.isFinite(Date.parse(result.bundle_capture_at))
    ? {bundle_sha256: result.bundle_sha256, bundle_capture_at: result.bundle_capture_at} : {};
  record({ finished_at: new Date().toISOString(), status: "success", components: result.components, ...identity });
  write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

// Monthly isolated restore test (owner direction, 11/12/2026). The nightly cycle restores the bundle it has
// just captured and verified remotely into a temporary canary destination, so the tested restoration follows
// a cadence instead of a manual run (homeassistant/tools/backup_results_status.py keeps it fresh for 32 days).
// The bundle and the restored copy live in tmpfs, so the test waits for free memory. It never fails the
// backup: an error becomes the test's own failed receipt, and a failed test is due again the next night.
export const RESTORE_TEST_INTERVAL_DAYS = 28;
export const RESTORE_TEST_MIN_FREE_BYTES = 3 * 1024 ** 3;

export function periodicRestoreTest(options) {
  try {
    return periodicRestoreTestOnce(options);
  } catch {
    // Even a receipt that cannot be written must not fail the backup that was just verified.
    process.stderr.write("offsite_periodic_restore_test_unrecorded\n");
    return { state: "unrecorded" };
  }
}

function periodicRestoreTestOnce({
  bundleDir,
  temporaryRoot,
  requested = false,
  now = new Date(),
  lastFile = lastRestoreTestFile,
  // Linux uses free RAM for reclaimable cache. Use the same available-memory
  // metric as the host safety wrapper, without evicting caches.
  freeMemory = () => process.platform === "linux"
    ? Number(/^MemAvailable:\s+(\d+) kB$/m.exec(fs.readFileSync("/proc/meminfo", "utf8"))?.[1]) * 1024
    : os.freemem(),
  restore = (bundle, destination) => restoreOffsiteBundle(bundle, destination),
  record = fields => recordWithObservation(lastRestoreTestFile, fields),
}) {
  let lastSuccess = null;
  try {
    const fields = {};
    for (const token of fs.readFileSync(lastFile, "utf8").trim().split(/\s+/)) {
      const at = token.indexOf("=");
      if (at > 0 && !(token.slice(0, at) in fields)) fields[token.slice(0, at)] = token.slice(at + 1);
    }
    const finished = Date.parse(fields.finished_at);
    if (fields.status === "success" && Number.isFinite(finished) && finished <= now.getTime()) lastSuccess = finished;
  } catch {
    // No readable receipt: the test is due.
  }
  if (!requested && lastSuccess !== null && now.getTime() - lastSuccess < RESTORE_TEST_INTERVAL_DAYS * 86_400_000) return { state: "not_due" };
  if (!(freeMemory() >= RESTORE_TEST_MIN_FREE_BYTES)) return { state: "deferred", reason: "memory_guard" };
  const destination = path.join(temporaryRoot, "restore-test");
  try {
    const code = runRestoreTestCommand({ restore: () => restore(bundleDir, destination), write: () => {}, record });
    return { state: code === 0 ? "success" : "failed" };
  } finally {
    fs.rmSync(destination, { recursive: true, force: true });
  }
}

// The host stage records stdout in its durable receipt. Keep failure reasons
// there too, without copying exception messages or claiming unobserved progress.
export async function runDailyCycleCommand({
  cycle = runDailyCycle,
  write = (text) => process.stdout.write(text),
  recordSuccess = null,
} = {}) {
  let result;
  let stage = "not_started";
  let receiptError = null;
  try {
    result = await cycle({
      onStage: value => { stage = value; },
      onVerified: fields => {
        if (!recordSuccess) return;
        try {
          recordSuccess(fields);
        } catch (error) {
          receiptError = errorClass(error);
        }
      },
    });
  } catch (error) {
    const reason = new Map([
      ["EACCES", "authentication_or_access"],
      ["EPERM", "authentication_or_access"],
      ["MQTT_METADATA_BACKUP_UNCONFIRMED", "metadata_coordination_unconfirmed"],
      ["MQTT_METADATA_BACKUP_RESCUED", "house_restored_metadata_disabled"],
      ["OFFSITE_BACKUP_RECEIPT_MISSING_AFTER_FAILURE", "backup_receipt_missing_after_failure"],
    ]).get(error?.code) ?? "unknown_failure";
    write(`reason=${reason} failed_stage=${stage} error_class=${errorClass(error)}${receiptError ? ` success_receipt_error=${receiptError}` : ""}\n`);
    return 1;
  }
  const rollback = result.rollback_retention;
  const rollbackDetail = rollback
    ? ` rollback_state=${rollback.state} rollback_retired=${rollback.retired} rollback_reason=${rollback.reason ?? "none"}`
    : "";
  write(`components=${result.components} capture_verified=${result.capture_verified} remote_verified=${result.remote_verified} protected=${result.protected} reason=${result.reason} recorder_included=${result.recorder_included === true} outage_seconds=${result.outage_seconds ?? 0} backup_timestamp=${result.backup_timestamp ?? "none"} retention_eligible=${result.retention_eligible ?? 0} retention_pruned=${result.retention_pruned ?? 0} retention_mode=${result.retention_mode ?? "not_run"} mqtt_coordination=${result.mqtt_coordination ?? "unknown"}${rollbackDetail}${receiptError ? ` success_receipt_error=${receiptError}` : ""}\n`);
  return result.ready ? 0 : 75;
}

// The host holds .daily-maintenance.lock across the stop of Node-RED itself.
// New coordinator operations check that lock, but one already admitted may
// still be waiting for its MQTT reply. Drain that systemd oneshot before
// touching the broker. This barrier never requests or retries a snapshot.
export async function drainZigbeeOperation({
  inspect = () => {
    const result = spawnSync("/usr/bin/systemctl", ["show", "zigbee-coordinator-recovery.service",
      "-p", "Type", "-p", "LoadState", "-p", "ActiveState", "-p", "SubState"],
    {encoding:"utf8",timeout:2000});
    if (result.status !== 0) return {};
    return Object.fromEntries(result.stdout.trim().split("\n").map(line => line.split("=")));
  },
  pause = delay, clock = () => performance.now(),
} = {}) {
  const deadline = clock() + 60_000;
  while (clock() < deadline) {
    const state = inspect();
    if (state.Type !== "oneshot" || state.LoadState !== "loaded") break;
    if (state.ActiveState === "inactive" && state.SubState === "dead") return;
    if (!["activating","deactivating"].includes(state.ActiveState)) break;
    await pause(1000);
  }
  fail("Zigbee maintenance barrier unavailable");
}

export async function runDailyCycle({
  requestFileRestore = false,
  manifestFile = path.join(repoRoot, "restore/private-state-manifest.yaml"),
  policyFile = defaultPolicyFile,
  now = new Date(),
  onStage = () => {},
  onVerified = () => {},
  recovery = null,
} = {}) {
  onStage("readiness");
  const readiness = dailyCycleReadiness({ manifestFile, policyFile });
  if (!readiness.ready) return readiness;
  onStage("preflight_services");
  if (fs.existsSync("/etc/systemd/system/zigbee-coordinator-recovery.service")) {
    const lock = spawnSync("/usr/bin/flock", ["-n", "-E", "199",
      path.join(repoRoot, ".daily-maintenance.lock"), "/usr/bin/true"], {timeout:2000});
    if (lock.status !== 199) fail("Zigbee maintenance barrier requires the daily lock");
    await drainZigbeeOperation();
  }

  const {manifest,policy} = configuration(manifestFile,policyFile);
  if (!recovery && policy.compose_bundle.homeassistant_wrapper.include_database !== true) {
    fail("daily backup requires Recorder coverage");
  }
  const itemByName = new Map(manifest.items.map((item) => [item.logical_name, item]));
  const services = [...new Set(policy.compose_bundle.coverage.flatMap((name) =>
    itemByName.get(name).service_must_be_stopped))].sort();
  const runningBefore = defaultRunningServices();
  const servicesToRestore = services.filter((service) => runningBefore.has(service));
  if (servicesToRestore.length !== services.length) {
    fail("all protected services must be running before the daily snapshot");
  }
  const containerImageDigests = {};
  if (recovery) {
    for (const service of ["homeassistant", "nodered"]) {
      const digest = runChecked("docker", ["inspect", "--format", "{{.Image}}", service]);
      if (!/^sha256:[a-f0-9]{64}$/.test(digest)) fail("recovery service image identity is unavailable");
      containerImageDigests[service] = digest;
    }
  }
  // No installed observer keeps the existing backup path. An installed
  // observer without its reviewed Root coordinator blocks before any stop.
  const metadataMaintenance = loadBackupMaintenance();
  const metadataPolicy=policy.compose_bundle.mqtt_metadata;
  if(Boolean(metadataMaintenance)!==Boolean(metadataPolicy)||metadataPolicy&&
    (typeof metadataMaintenance.snapshot!=='function'||metadataMaintenance.snapshot_component_manifest_sha256!==metadataPolicy.component_manifest_sha256))
    fail('installed MQTT observer requires the reviewed metadata snapshot backup contract');

  const stamp = now.toISOString().replace(/[-:.]/g, "") + (recovery ? `-${recovery.id}` : "");
  const temporaryRoot = path.join(os.tmpdir(), `offsite-bundle-${stamp}`);
  fs.mkdirSync(temporaryRoot,{recursive:true,mode:0o700});
  const bundleDir = path.join(temporaryRoot, "bundle");
  const stagingDir = path.join(repoRoot, "homeassistant/backups", `offsite-staging-${stamp}`);
  const containerStagingDir = `/config/backups/${path.basename(stagingDir)}`;
  onStage("capture_with_services_stopped");
  const outageStartedAt = Date.now();
  const outageDeadline = outageStartedAt + Number(policy.daily_orchestration.maximum_service_outage_seconds) * 1000;
  const window = beginWindow("offsite-backup",servicesToRestore,
    Number(policy.daily_orchestration.maximum_service_outage_seconds),{now:outageStartedAt});
  const returned = {};
  const {capture,captureError,restorationError} = await captureWithOrderedStops({
    services: servicesToRestore,
    maintenance: metadataMaintenance,
    // Zigbee2MQTT writes its radio backup while stopping: ~24 s, more when modules do
    // not answer. The services stop in parallel, so the limit only delays a slow one.
    stop: selected => runChecked("docker", ["compose", "stop", "--timeout", "120", ...selected], { timeout: 180_000 }),
    start: selected => runChecked("docker", ["compose", "start", ...selected], { timeout: 180_000 }),
    wait: async selected => {
      await waitForServices(selected, outageDeadline);
      for (const name of selected) returned[name] = true;
    },
    capture: async () => {
      let mqttSnapshot=null;
      if(metadataMaintenance) {
        const directory=path.join(temporaryRoot,'mqtt-metadata');
        await metadataMaintenance.snapshot(directory);
        mqttSnapshot={directory,operation_id:metadataMaintenance.operation_id};
      }
      return captureOffsiteBundle(bundleDir,{manifestFile,policyFile,runningServices:new Set(),createdAt:now.toISOString(),containerImageDigests,mqttSnapshot});
    },
  });
  try {finishWindow(window,returned);}
  catch (proofError) {
    fs.rmSync(temporaryRoot,{recursive:true,force:true});
    throw restorationError || proofError;
  }
  if (restorationError) {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
    throw restorationError;
  }
  if (captureError) {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
    throw captureError;
  }
  if (!capture?.captured || capture.components !== policy.compose_bundle.coverage.length) {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
    fail("consistent off-site capture did not verify");
  }
  const outageSeconds = Math.ceil((Date.now() - outageStartedAt) / 1000);
  if (outageSeconds > policy.daily_orchestration.maximum_service_outage_seconds) {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
    fail("maximum service outage exceeded");
  }

  onStage("stage_bundle_in_home_assistant");
  let remoteBackup;
  let token;
  let credentials;
  let remoteInventory;
  let stagingOwned = false;
  let generateStarted = false;
  let remoteVerified = false;
  const backupName = recovery ? `Manual off-site recovery v1 ${recovery.id}` : `${COMPOSE_BACKUP_NAME_PREFIX}${now.toISOString().slice(0, 10)}`;
  try {
    if (recovery) recovery.record("capture", {
      bundle_capture_at: capture.bundle_capture_at, bundle_sha256: capture.bundle_sha256,
      repository_commit: capture.repository_commit, components: capture.components, outage_seconds: outageSeconds,
      homeassistant_image: containerImageDigests.homeassistant, nodered_image: containerImageDigests.nodered,
    });
    const stagingCheck = spawnSync("docker", ["exec", "homeassistant", "test", "-e", containerStagingDir], {
      cwd: repoRoot, stdio: "ignore", timeout: 10_000,
    });
    if (stagingCheck.status === 0) fail("Home Assistant off-site staging already exists");
    if (recovery && stagingCheck.status !== 1) fail("recovery staging identity is unavailable");
    stagingOwned = true;
    runChecked("docker", ["cp", bundleDir, `homeassistant:${containerStagingDir}`]);
    runChecked("docker", ["exec", "homeassistant", "chmod", "-R", "go-rwx", containerStagingDir]);
    token = readHomeAssistantToken();
    credentials = readHomeAssistantBackupCredentials();
    onStage("home_assistant_backup_generation");
    const generated = await requestBackupGenerationWhenIdle({
      token,
      timeoutMs: policy.daily_orchestration.maximum_backup_manager_ready_wait_seconds * 1000,
      ...(recovery ? { request: async (credential, message, timeout) => {
        if (message.type === "backup/generate") {
          if (generateStarted) fail("recovery backup has already been requested");
          recovery.record("generate-intent", { backup_label: recovery.id, include_database: true });
          generateStarted = true;
        }
        return homeAssistantWebSocketRequest(credential, message, timeout);
      } } : {}),
      generationRequest: {
        type: "backup/generate",
        agent_ids: [credentials.agent_id],
        include_all_addons: false,
        include_database: true,
        include_homeassistant: true,
        include_folders: [],
        name: backupName,
        password: credentials.password,
      },
    });
    const backupId = generated?.backup_job_id;
    if (typeof backupId !== "string" || !backupId) fail("Home Assistant did not return a backup job");
    if (recovery) recovery.record("generated", { backup_id_sha256: crypto.createHash("sha256").update(backupId).digest("hex") });
    onStage("remote_verification");
    ({ backup: remoteBackup, inventory: remoteInventory } = await waitForProtectedBackup({
      token,
      backupId,
      agentId: credentials.agent_id,
      includeDatabase: true,
      backupName,
    }));
    const verifiedAt = new Date();
    const backupTime = new Date(remoteBackup.date);
    if (Number.isFinite(backupTime.getTime()) && backupTime <= verifiedAt) {
      remoteVerified = true;
      const proof = {
        finished_at: verifiedAt.toISOString(), backup_timestamp: backupTime.toISOString(),
        bundle_capture_at: capture.bundle_capture_at, bundle_sha256: capture.bundle_sha256,
        status: "success", components: capture.components, recorder_included: remoteBackup.database_included, capture_verified: true,
        remote_verified: true, protected: true,
      };
      if (recovery) recovery.record("copy", {
        ...proof, backup_id_sha256: crypto.createHash("sha256").update(backupId).digest("hex"),
        encrypted_bytes: remoteBackup.agents[credentials.agent_id].size,
        repository_commit: capture.repository_commit, outage_seconds: outageSeconds,
        homeassistant_image: containerImageDigests.homeassistant, nodered_image: containerImageDigests.nodered,
      });
      else {
        onVerified(proof);
        const test = periodicRestoreTest({ bundleDir, temporaryRoot, now: verifiedAt, requested: requestFileRestore,
          restore: (bundle, destination) => restoreOffsiteBundle(bundle, destination, { manifestFile, policyFile }) });
        if (requestFileRestore) process.stderr.write("isolated_file_restore=" + test.state + "\n");
      }
    } else if (recovery) {
      fail("recovery backup receipt has an invalid timestamp");
    }
  } finally {
    const cleanupScript = [
      "import os,shutil,sys",
      `p=${JSON.stringify(containerStagingDir)}`,
      "root='/config/backups'",
      "ok=os.path.dirname(p)==root and os.path.basename(p).startswith('offsite-staging-') and not os.path.islink(p)",
      "sys.exit(64) if not ok else None",
      "shutil.rmtree(p) if os.path.isdir(p) else None",
      "sys.exit(65) if os.path.lexists(p) else None",
    ].join(";");
    const holdStaging = recovery && generateStarted && !remoteVerified;
    try {
      if (stagingOwned && !holdStaging) {
        const cleanup = spawnSync("docker", ["exec", "homeassistant", "python", "-c", cleanupScript], {
          cwd: repoRoot, stdio: "ignore", timeout: 30_000,
        });
        if (recovery && cleanup.status !== 0) fail("recovery staging cleanup is unconfirmed");
      }
      if (recovery && holdStaging) recovery.record("reconciliation", { automatic_retry: false, staging: path.basename(stagingDir) });
    } finally {
      fs.rmSync(temporaryRoot, { recursive: true, force: true });
    }
  }

  if (recovery) {
    onStage("completed");
    return { ready: remoteVerified, reason: "completed", status: "success", recorder_included: remoteVerified,
      remote_verified: remoteVerified, retention_mode: "not_run", services_started_in_test: false };
  }

  onStage("retention");
  const retentionCredentials = readHomeAssistantBackupCredentials();
  if (retentionCredentials.agent_id !== credentials.agent_id) {
    fail("OneDrive backup agent changed before retention");
  }
  const retention = await applyComposeRetention({
    agentId: retentionCredentials.agent_id,
    backups: remoteInventory,
    newVerifiedBackup: remoteBackup,
    policy,
    // The new backup is created after cycle start; assess retention at this point.
    now: new Date(),
  });

  onStage("rollback_continuation");
  // A manually requested file test does not authorize Docker image retirement.
  const rollbackRetention = requestFileRestore ? null : runRollbackCloudContinuation({root: repoRoot});
  onStage("completed");
  return {
    ready: true,
    reason: "completed",
    rollback_retention: rollbackRetention,
    components: capture.components,
    capture_verified: true,
    remote_verified: true,
    protected: true,
    outage_seconds: outageSeconds,
    mqtt_coordination: metadataMaintenance
      ? metadataMaintenance.mode === "closed" ? "unknown" : "verified"
      : "not_installed",
    backup_timestamp: new Date(remoteBackup.date).toISOString(),
    recorder_included: remoteBackup.database_included,
    retention_eligible: retention.eligible,
    retention_pruned: retention.pruned,
    retention_mode: retention.mode,
  };
}

// Each stage must stand on evidence from the same bundle. No transfer, keys,
// restore or service execution is performed by this read-only projection.
export function recoveryCoverage(copy, files, services, now = Date.now()) {
  const identity = r => /^[a-f0-9]{64}$/.test(r?.bundle_sha256) ? r.bundle_sha256 : null;
  const age = r => {
    const ms = now - Date.parse(r?.finished_at);
    return Number.isFinite(ms) && ms >= 0 ? Math.floor(ms / 1000) : null;
  };
  const ok = r => !!identity(r) && r.status === "success" && age(r) !== null;
  const yes = v => v === true || v === "true";
  const bundle = identity(copy);
  const external = ok(copy) && yes(copy.remote_verified) && yes(copy.capture_verified);
  const current = ok(files) && identity(files) === bundle;
  const recorder = yes(copy?.recorder_included);
  const eligible = external && current && recorder;
  const started = eligible && ok(services) && identity(services) === bundle &&
    services.recorder_bundle_sha256 === bundle && yes(services.recorder_verified) &&
    yes(services.services_healthy) && yes(services.isolated);
  return {
    copy: {bundle_sha256:bundle, external_verified:external},
    files: {bundle_sha256:identity(files), restored:ok(files), covers_current:current, age_seconds:age(files),
      reason:current ? "covers_current" : ok(files) && bundle ? "different_bundle_not_covered" : "current_restore_unproven"},
    services: {bundle_sha256:identity(services), started, age_seconds:age(services), eligible,
      reason:!recorder ? (["false",false].includes(copy?.recorder_included) ? "recorder_missing" : "recorder_unverified") :
        !eligible ? "current_copy_or_restore_unverified" : started ? "healthy" : "service_start_unverified"},
  };
}

function readRecoveryReceipt(name) {
  const file = path.join(observationDir, name);
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > 2048) return null;
    return Object.fromEntries(fs.readFileSync(file,"utf8").trim().split(/\s+/).map(field=>field.split("=")));
  } catch {return null;}
}

async function runRecoveryCaptureCommand(id, confirm) {
  if (!/^[a-f0-9]{32}$/.test(id ?? "") || confirm !== "CAPTURE_OFFSITE_WITH_RECORDER") {
    fail("recovery capture requires an exact operation ID and confirmation");
  }
  const lockDescriptors = [];
  try {
    for (const name of [".daily-maintenance.lock", ".offsite-backup-request-worker.lock"]) {
      const fd = fs.openSync(path.join(repoRoot, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      lockDescriptors.push(fd);
      const lock = spawnSync("/usr/bin/flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
      if (!fs.fstatSync(fd).isFile() || lock.status !== 0) fail("recovery capture maintenance lock is unavailable");
    }
    const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: repoRoot, encoding: "utf8" });
    if (status.status !== 0 || status.stdout.trim() !== "") {
      fail("recovery capture requires a clean tracked checkout");
    }
    const directory = path.join(observationDir, `recovery-${id}`);
    fs.mkdirSync(directory, { mode: 0o700 });
    const record = (name, fields) => writeReceipt(path.join(directory, name), {
      operation_id: id, observed_at: new Date().toISOString(), ...fields,
    }, 0o600);
    const recovery = { id, record(name, fields) {
      record(name, fields);
      if (name === "copy") projectObservation(lastSuccessFile, fields, "recovery");
    } };
    record("intent", { recorder_requested: true, automatic_retry: false });
    let stage = "preflight";
    try {
      const result = await runDailyCycle({ recovery, onStage: value => { stage = value; } });
      record("result", { status: result.ready ? "success" : "blocked", stage, reason: result.reason ?? "none" });
      process.stdout.write(`${JSON.stringify({ operation_id: id, ...result })}\n`);
      return result.ready ? 0 : 75;
    } catch (error) {
      const result = { status: "requires_reconciliation", stage, error_class: errorClass(error), automatic_retry: false };
      record("result", result);
      process.stdout.write(`${JSON.stringify({ operation_id: id, ...result })}\n`);
      return 1;
    }
  } finally {
    for (const descriptor of lockDescriptors.reverse()) fs.closeSync(descriptor);
  }
}

async function main() {
  const command = process.argv[2];
  if (command === "restore-status" && process.argv.length === 3) {
    const result = recoveryCoverage(readRecoveryReceipt("offsite-backup-last-success"),
      readRecoveryReceipt("offsite-restore-test-last"), readRecoveryReceipt("offsite-service-test-last"));
    console.log(JSON.stringify(result));
    return;
  }
  if (["plan", "measure"].includes(command) && process.argv.length === 3) {
    process.stdout.write(`${JSON.stringify(buildOffsitePlan({ measure: command === "measure" }), null, 2)}\n`);
    return;
  }
  if (command === "verify" && process.argv.length === 4 && process.argv[2] === "verify") {
    process.stdout.write(`${JSON.stringify(verifyOffsiteBundle(process.argv[3]), null, 2)}\n`);
    return;
  }
  if (command === "capture" && process.argv.length === 4) {
    process.stdout.write(`${JSON.stringify(captureOffsiteBundle(process.argv[3]), null, 2)}\n`);
    return;
  }
  if (command === "restore-test" && process.argv.length === 5) {
    process.exitCode = runRestoreTestCommand({
      restore: () => restoreOffsiteBundle(process.argv[3], process.argv[4]),
    });
    return;
  }
  if (command === "daily-cycle" && (process.argv.length === 3 ||
      (process.argv.length === 4 && process.argv[3] === "--test-files"))) {
    process.exitCode = await runDailyCycleCommand({
      cycle: options => runDailyCycle({ ...options, requestFileRestore: process.argv[3] === "--test-files" }),
      recordSuccess: fields => recordWithObservation(lastSuccessFile, fields) });
    return;
  }
  if (command === "recovery-capture" && process.argv.length === 5) {
    process.exitCode = await runRecoveryCaptureCommand(process.argv[3], process.argv[4]);
    return;
  }
  if (command === "retention-dry-run" && process.argv.length === 3) {
    process.stdout.write(`${JSON.stringify(await retentionDryRun(), null, 2)}\n`);
    return;
  }
  fail("usage: offsite-backup.mjs <plan|measure|daily-cycle|recovery-capture OPERATION_ID CAPTURE_OFFSITE_WITH_RECORDER|retention-dry-run|verify BUNDLE_DIR|capture OUTPUT_DIR|restore-test BUNDLE_DIR DESTINATION>");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`offsite-backup: ${["restore-test", "recovery-capture"].includes(process.argv[2]) ? errorClass(error) : error.message}`);
    process.exit(1);
  });
}
