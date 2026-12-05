#!/usr/bin/env node
// Home Assistant lock/unlock buttons for the vault (owner request of 05/12/2026).
// HA buttons publish "lock" or "unlock" (not retained) on nodered/infrastructure/vault/command; this
// bridge, running as the owner uid allowed on admin.sock, pauses or resumes the broker and republishes
// the sanitized health at once. Resume needs no master password: it reopens the session the broker
// keeps since the last `raspberry-vault unlock`; after a full lock only that command opens the vault.
import { spawn } from "node:child_process";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { adminRequest, collectVaultHealth, publishVaultHealth, MQTT_CONNECT_JS } from "./health-publisher.mjs";

export const COMMAND_TOPIC = "nodered/infrastructure/vault/command";
const MIN_INTERVAL_MS = 5000;
const VERBS = { lock: "pause", unlock: "resume" };

const SUBSCRIBE_SCRIPT = MQTT_CONNECT_JS + String.raw`
const client = connect({ clean: true });
client.on("connect", () => client.subscribe(process.env.VAULT_COMMAND_TOPIC, { qos: 1 }, (error) => {
  if (error) { console.error("VAULT_BRIDGE_SUBSCRIBE_FAILED"); process.exit(1); }
  console.log(JSON.stringify({ ready: true }));
}));
client.on("message", (topic, payload, packet) => {
  if (packet.retain) return; // a stale retained command must never replay after a restart
  const command = String(payload).trim().toLowerCase().slice(0, 16);
  console.log(JSON.stringify({ command }));
});
for (const event of ["error", "close"]) client.on(event, () => process.exit(1));
`;

export function parseLine(line) {
  try {
    const value = JSON.parse(line);
    if (value?.ready === true) return { ready: true };
    return Object.hasOwn(VERBS, value?.command) ? { command: value.command } : { ignored: true };
  } catch {
    return { ignored: true };
  }
}

export function createHandler({ request = adminRequest, refresh, now = Date.now, log = console.log } = {}) {
  let last = -Infinity;
  return async (command) => {
    if (!Object.hasOwn(VERBS, command)) return { ok: false, error: "unknown_command" };
    if (now() - last < MIN_INTERVAL_MS) {
      log(`VAULT_BRIDGE_RATE_LIMITED command=${command}`);
      return { ok: false, error: "rate_limited" };
    }
    last = now();
    const reply = await request({ verb: VERBS[command], by: "home_assistant" });
    const ok = reply?.ok === true;
    log(`VAULT_BRIDGE_COMMAND command=${command} ok=${ok}${ok ? "" : ` error=${String(reply?.error ?? "broker_unreachable").slice(0, 40)}`}`);
    try { await refresh?.(); } catch { log("VAULT_BRIDGE_REFRESH_FAILED"); }
    return ok ? { ok: true } : { ok: false, error: reply?.error ?? "broker_unreachable" };
  };
}

export async function refreshHealth() {
  publishVaultHealth(await collectVaultHealth());
}

export function main() {
  const handle = createHandler({ refresh: refreshHealth });
  const child = spawn("docker", ["exec", "-i", "-e", `VAULT_COMMAND_TOPIC=${COMMAND_TOPIC}`, "nodered", "node", "-e",
    SUBSCRIBE_SCRIPT], { stdio: ["ignore", "pipe", "inherit"] });
  let queue = Promise.resolve();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const parsed = parseLine(line);
    if (parsed.ready) console.log("VAULT_BRIDGE_READY");
    if (parsed.command) queue = queue.then(() => handle(parsed.command));
  });
  // systemd restarts the bridge; a lost MQTT or container connection must not leave it half alive.
  child.on("exit", (code) => { console.error(`VAULT_BRIDGE_SUBSCRIBER_EXIT code=${code}`); process.exit(1); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
