#!/usr/bin/env node
// Publishes a sanitized vault health report (retained MQTT) for the Node-RED
// tab `monitoramento_cofre`. Facts only: unit states, lock state and rotation
// counts. No item, account, URL or secret ever leaves the broker.
import { spawnSync } from "node:child_process";
import net from "node:net";
import { pathToFileURL } from "node:url";

export const VAULT_HEALTH_TOPIC = "nodered/infrastructure/vault/host-health";
const ADMIN_SOCKET = "/run/raspberry-vault/admin.sock";
const UNITS = { broker: "raspberry-vault-broker.service", tunnel: "raspberry-vault-tunnel.service",
  edge: "raspberry-vault-edge.service" };
const UNIT_STATES = new Set(["active", "inactive", "failed", "activating", "deactivating", "reloading"]);
const LOCKERS = ["home_assistant", "chatgpt", "claude", "owner"];
const ROTATION_STATES = ["pending_saved", "service_changed_unverified", "commit_failed_pending_preserved"];

export function unitState(run, unit) {
  const active = run("systemctl", ["is-active", unit], { encoding: "utf8", timeout: 5000 });
  const enabled = run("systemctl", ["is-enabled", unit], { encoding: "utf8", timeout: 5000 });
  const state = String(active?.stdout ?? "").trim();
  return {
    unit: UNIT_STATES.has(state) ? state : "unknown",
    enabled: String(enabled?.stdout ?? "").trim() === "enabled",
  };
}

export function vaultState(reply) {
  const result = reply?.ok === true && reply.result && typeof reply.result === "object" ? reply.result : null;
  if (!result) return { reachable: false, state: "unknown", reason: "broker_unreachable", locked_by: null, rotations: null };
  let state = "locked";
  if (result.unlocked === true) state = "unlocked";
  else if (result.bw === "unauthenticated") state = "unauthenticated";
  else if (["idle_timeout", "max_age", "session_expired"].includes(result.expired_reason)) state = "session_expired";
  const reason = typeof result.expired_reason === "string" ? result.expired_reason : null;
  const lockedBy = state === "locked" && LOCKERS.includes(result.locked_by) ? result.locked_by : null;
  const counts = result.rotations && typeof result.rotations === "object" ? result.rotations : {};
  const rotations = Object.fromEntries(ROTATION_STATES.map((key) => [key, Number.isInteger(counts[key]) ? counts[key] : 0]));
  return { reachable: true, state, reason, locked_by: lockedBy, rotations };
}

export function queryBroker(path = ADMIN_SOCKET, timeoutMs = 20000) {
  return adminRequest({ verb: "status" }, path, timeoutMs);
}

export function adminRequest(request, path = ADMIN_SOCKET, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const socket = net.connect(path);
    let data = "";
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(timeoutMs, () => done(null));
    socket.on("error", () => done(null));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.length > 65536) return done(null);
      if (data.includes("\n")) {
        try { done(JSON.parse(data)); } catch { done(null); }
      }
    });
    socket.on("end", () => done(null));
  });
}

export async function collectVaultHealth({ run = spawnSync, query = queryBroker, now = () => new Date() } = {}) {
  const broker = unitState(run, UNITS.broker);
  const tunnel = unitState(run, UNITS.tunnel);
  const edge = unitState(run, UNITS.edge);  // Claude connector
  const vault = broker.unit === "active" ? vaultState(await query()) : vaultState(null);
  return {
    schema_version: 1,
    checked_at: now().toISOString(),
    broker: { unit: broker.unit, enabled: broker.enabled },
    tunnel: { unit: tunnel.unit, enabled: tunnel.enabled },
    edge: { unit: edge.unit, enabled: edge.enabled },
    vault: { reachable: vault.reachable, state: vault.state, reason: vault.reason, locked_by: vault.locked_by },
    rotations: vault.rotations,
  };
}

// Runs inside the nodered container and reuses its MQTT broker credentials; nothing is copied out.
export const MQTT_CONNECT_JS = String.raw`
const fs = require("fs");
const crypto = require("crypto");
const mqtt = require("mqtt");
function credentials() {
  const encrypted = JSON.parse(fs.readFileSync("/data/flows_cred.json", "utf8")).$;
  const iv = Buffer.from(encrypted.slice(0, 32), "hex");
  const key = crypto.createHash("sha256").update(process.env.NODE_RED_CREDENTIAL_SECRET).digest();
  const decipher = crypto.createDecipheriv("aes-256-ctr", key, iv);
  const values = JSON.parse(decipher.update(encrypted.slice(32), "base64", "utf8") + decipher.final("utf8"));
  const flows = JSON.parse(fs.readFileSync("/data/flows.json", "utf8"));
  const broker = flows.find((node) => node.type === "mqtt-broker" && values[node.id]);
  if (!broker) throw new Error("MQTT credential unavailable");
  return { broker, auth: values[broker.id] };
}
function connect(extra = {}) {
  const { broker, auth } = credentials();
  return mqtt.connect({ protocol: "mqtt", host: broker.broker, port: Number(broker.port || 1883),
    username: auth.user, password: auth.password, connectTimeout: 5000, reconnectPeriod: 0, ...extra });
}
`;

const PUBLISH_SCRIPT = MQTT_CONNECT_JS + String.raw`
(async () => {
  const payload = Buffer.from(process.argv[1], "base64url").toString("utf8");
  JSON.parse(payload);
  const client = connect();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("MQTT connect timeout")), 6000);
    client.once("connect", () => { clearTimeout(timer); resolve(); });
    client.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
  await new Promise((resolve, reject) => client.publish(process.env.VAULT_HEALTH_TOPIC, payload, { qos: 1, retain: true },
    (error) => error ? reject(error) : resolve()));
  await new Promise((resolve) => client.end(false, {}, resolve));
})().catch((error) => { console.error("VAULT_HEALTH_PUBLISH_FAILED " + error.message); process.exit(1); });
`;

export function publishVaultHealth(report, { run = spawnSync } = {}) {
  const encoded = Buffer.from(JSON.stringify(report)).toString("base64url");
  const result = run("docker", ["exec", "-i", "-e", `VAULT_HEALTH_TOPIC=${VAULT_HEALTH_TOPIC}`, "nodered", "node", "-e",
    PUBLISH_SCRIPT, encoded], { encoding: "utf8", timeout: 15_000 });
  if (result?.error || result?.status !== 0) throw new Error("vault health MQTT publish failed");
}

export async function main(argv = process.argv.slice(2)) {
  const mode = argv[0];
  if (!["--dry-run", "--publish"].includes(mode) || argv.length !== 1) throw new Error("Use --dry-run ou --publish");
  const report = await collectVaultHealth();
  if (mode === "--dry-run") {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  publishVaultHealth(report);
  process.stdout.write(`VAULT_HEALTH_PUBLISHED checked_at=${report.checked_at} vault=${report.vault.state}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`VAULT_HEALTH_FAILED ${error.message}`);
    process.exitCode = 1;
  });
}
