// Staged MQTT credential rotation. A second broker user coexists with the old one
// while each consumer moves, so every stage can be undone before the old access ends.
// Procedure: docs/MQTT_CREDENTIAL_ROTATION.en.md
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const USER = /^[a-z][a-z0-9_]{2,31}$/;
const SETTLE_MS = 180_000;
const STEADY_MS = 10_000; // Probes and the Home Assistant connection test end sooner than this.
export const STAGES = ["home-assistant", "zigbee2mqtt", "node-red"];

const fail = (code) => { throw new Error(code); };
const need = (ok, code) => ok || fail(code);
const read = (file) => fs.readFileSync(file, "utf8");

// Owner and mode are kept: each container reads its own file with its own uid.
function replaceFile(file, content) {
  const info = fs.statSync(file), temporary = `${file}.rotation-tmp`;
  fs.rmSync(temporary, { force: true }); // Left by an interrupted run; the maintenance lock keeps one run at a time.
  fs.writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
  try {
    fs.chownSync(temporary, info.uid, info.gid);
    fs.chmodSync(temporary, info.mode & 0o777);
    fs.renameSync(temporary, file);
  } catch (error) { fs.rmSync(temporary, { force: true }); throw error; }
}

export function passwordLine(user, password, salt = crypto.randomBytes(12), iterations = 1000) {
  const hash = crypto.pbkdf2Sync(password, salt, iterations, 64, "sha512");
  return `${user}:$7$${iterations}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

const lines = (text) => text.split("\n").filter((line) => line.trim());
const userOf = (line) => line.slice(0, line.indexOf(":"));
export const brokerUsers = (text) => lines(text).map(userOf);
export const withoutUser = (text, user) => `${lines(text).filter((line) => userOf(line) !== user).join("\n")}\n`;

// An ACL block runs from its "user" line to the next one.
function aclBlocks(text) {
  const blocks = [{ user: null, rules: [] }];
  for (const line of text.split("\n")) {
    const match = /^user\s+(\S+)\s*$/.exec(line);
    if (match) blocks.push({ user: match[1], rules: [] });
    else blocks.at(-1).rules.push(line);
  }
  return blocks;
}

// Adds "to" with the rules "from" has in "source", which may be an earlier copy of the file.
export function aclCopy(text, from, to, source = text) {
  const blocks = aclBlocks(source).filter((block) => block.user === from);
  need(blocks.length === 1, "acl_source_user_not_unique");
  need(!aclBlocks(text).some((block) => block.user === to), "acl_user_already_exists");
  const rules = blocks[0].rules.filter((line) => line.trim() && !line.trim().startsWith("#"));
  return `${text.trimEnd()}\n\nuser ${to}\n${rules.join("\n")}\n`;
}

export function aclWithout(text, user) {
  return `${aclBlocks(text).filter((block) => block.user !== user)
    .map((block) => [...(block.user ? [`user ${block.user}`] : []), ...block.rules].join("\n")).join("\n").trimEnd()}\n`;
}

// Edits one scalar of one top-level block; comments, order and other keys stay as they are.
export function yamlScalar(text, block, key, value) {
  const rows = text.split("\n"), start = rows.findIndex((row) => row.trimEnd() === `${block}:`);
  need(start >= 0, `yaml_block_missing_${block}`);
  let end = rows.findIndex((row, index) => index > start && /^[^\s#]/.test(row));
  if (end < 0) end = rows.length;
  const found = [];
  for (let index = start + 1; index < end; index += 1) if (new RegExp(`^\\s+${key}:`).test(rows[index])) found.push(index);
  need(found.length === 1, `yaml_key_not_unique_${block}_${key}`);
  const [, indent, current] = /^(\s+)[^:]+:\s*(.*?)\s*$/.exec(rows[found[0]]);
  if (value === undefined) {
    if (current.startsWith("\"")) return JSON.parse(current);
    return /^'.*'$/.test(current) ? current.slice(1, -1).replaceAll("''", "'") : current;
  }
  rows[found[0]] = `${indent}${key}: ${JSON.stringify(value)}`;
  return rows.join("\n");
}

const cipherKey = (secret) => crypto.createHash("sha256").update(secret).digest();
export function decryptCredentials(secret, text) {
  const { $: value } = JSON.parse(text);
  need(typeof value === "string", "node_red_credentials_not_encrypted");
  const decipher = crypto.createDecipheriv("aes-256-ctr", cipherKey(secret), Buffer.from(value.slice(0, 32), "hex"));
  try { return JSON.parse(decipher.update(value.slice(32), "base64", "utf8") + decipher.final("utf8")); }
  catch { return fail("node_red_credentials_unreadable"); }
}
export function encryptCredentials(secret, credentials) {
  const iv = crypto.randomBytes(16), cipher = crypto.createCipheriv("aes-256-ctr", cipherKey(secret), iv);
  const body = cipher.update(JSON.stringify(credentials), "utf8", "base64") + cipher.final("base64");
  return `${JSON.stringify({ $: iv.toString("hex") + body }, null, 4)}\n`;
}

// Home Assistant returns the current settings as suggested values; only the access changes.
export function formValues(schema) {
  const values = {};
  for (const field of schema) {
    if (Array.isArray(field.schema)) { values[field.name] = formValues(field.schema); continue; }
    const value = field.description?.suggested_value ?? field.default;
    if (value !== undefined && value !== null) values[field.name] = value;
  }
  return values;
}

// Every session still open since the broker started. Without its first line the log was
// rotated and an old session could be missing, so the answer is a refusal, never zero.
// "partial" is only for finding a session that is there, never for proving one is absent.
export function brokerSessions(log, { partial = false } = {}) {
  const rows = log.split("\n"), start = rows.findLastIndex((row) => /^\d+: mosquitto version \S+ starting/.test(row));
  need(partial || start >= 0, "broker_log_incomplete");
  const open = new Map(), all = [];
  for (const row of rows.slice(Math.max(start, 0))) {
    const joined = /^(\d+): New client connected from (\S+) as (.+) \(p\d+, .*u'([^']*)'\)\.?\s*$/.exec(row);
    if (joined) {
      const session = { at: Number(joined[1]) * 1000, address: joined[2], client: joined[3], user: joined[4] };
      open.set(session.address, session); all.push(session); continue;
    }
    const left = /^\d+: Client .+ \[([^\]]+)\]:? .*(disconnect|clos)/.exec(row);
    if (left) open.delete(left[1]);
  }
  return { open: [...open.values()], all };
}

const connectScript = String.raw`
let raw = ""; process.stdin.on("data", d => raw += d).on("end", () => {
  const { user, password } = JSON.parse(raw);
  const client = require("mqtt").connect({ host: "mosquitto", port: 1883, username: user, password, reconnectPeriod: 0, connectTimeout: 5000 });
  const done = (word) => { console.log(word); process.exit(0); };
  setTimeout(() => done("unknown"), 8000);
  client.once("connect", () => client.end(false, {}, () => done("accepted")));
  client.on("error", (e) => done([4, 5, 134, 135].includes(e.code) ? "refused" : "unknown"));
});`;

export function createRotation({ root, run, request = fetch, now = Date.now, wait = (ms) => new Promise((ok) => setTimeout(ok, ms)),
  homeAssistant = "http://127.0.0.1:8123", interrupted = () => false }) {
  const at = (...parts) => path.join(root, ...parts);
  const files = { passwords: at("mosquitto/config/password.txt"), acl: at("mosquitto/config/acl.txt"),
    zigbee: at("zigbee2mqtt/configuration.yaml"), flows: at("nodered/flows.json"), credentials: at("nodered/flows_cred.json") };
  const secrets = at(".local-secrets"), directory = path.join(secrets, "mqtt-rotation"), draft = `${directory}.new`, stateFile = path.join(directory, "state.json");
  const secretFile = (user) => path.join(secrets, `mqtt-${user}-password.txt`);
  const tokenFile = path.join(secrets, "zigbee2mqtt-frontend-token.txt");
  const load = () => (fs.existsSync(stateFile) ? JSON.parse(read(stateFile)) : fail("rotation_not_prepared"));
  const save = (state) => {
    fs.writeFileSync(`${stateFile}.tmp`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  const reloadBroker = () => run("docker", ["kill", "--signal", "HUP", "mosquitto"]);
  const connection = (user, password) =>
    run("docker", ["exec", "-i", "nodered", "node", "-e", connectScript], JSON.stringify({ user, password })).trim();

  function nodeRedSecret() {
    const env = fs.existsSync(at(".env")) ? /^NODE_RED_CREDENTIAL_SECRET=(.*)$/m.exec(read(at(".env")))?.[1] : null;
    if (env) return env.trim().replace(/^(["'])(.*)\1$/, "$2").replaceAll("$$", "$");
    return JSON.parse(read(at("nodered/.config.runtime.json")))._credentialSecret || fail("node_red_secret_missing");
  }
  function nodeRedAccess() {
    const brokers = JSON.parse(read(files.flows)).filter((node) => node.type === "mqtt-broker");
    need(brokers.length === 1, "node_red_broker_not_unique");
    const credentials = decryptCredentials(nodeRedSecret(), read(files.credentials));
    return { credentials, id: brokers[0].id, access: credentials[brokers[0].id] || {} };
  }

  const running = (name) => {
    const state = JSON.parse(run("docker", ["inspect", name, "--format", "{{json .State}}"]));
    return { up: state.Running === true, ready: state.Running === true && (state.Health?.Status ?? "healthy") === "healthy" };
  };
  async function until(ready, code) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await wait(10); // Lets a signal received during a docker command arrive.
      need(!interrupted(), "interrupted_run_the_same_command_again");
      if (ready()) return;
      await wait(3000);
    }
    fail(code);
  }
  const untilRunning = (name) => until(() => running(name).ready, `${name}_not_ready`);
  // Stopped first: both services can rewrite these files while they run. Nothing between
  // stop and start yields, so a signal is only seen once the service is back.
  async function whileStopped(name, edit) {
    try { run("docker", ["stop", "-t", "30", name]); edit(); }
    finally {
      try { run("docker", ["start", name]); } catch { run("docker", ["start", name]); }
    }
    await untilRunning(name);
  }
  // A killed run can leave a service stopped. Only services this rotation touched are started.
  async function revive(state) {
    for (const [stage, name] of [["node-red", "nodered"], ["zigbee2mqtt", "zigbee2mqtt"]]) {
      if (state.started.includes(stage) && !running(name).up) run("docker", ["start", name]);
    }
    await untilRunning("nodered"); // The access test runs inside it.
    if (state.started.includes("zigbee2mqtt")) await untilRunning("zigbee2mqtt");
  }

  function sessions(options) {
    const started = JSON.parse(run("docker", ["inspect", "mosquitto", "--format", "{{json .State}}"])).StartedAt;
    return brokerSessions(run("docker", ["logs", "--since", started, "mosquitto"]), options);
  }
  const addresses = (name) => run("docker", ["inspect", name, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}"])
    .split(/\s+/).filter(Boolean);
  function reconnected(stage, user) {
    const red = addresses("nodered"), zigbee = addresses("zigbee2mqtt");
    return sessions({ partial: true }).open.some((session) => {
      const ip = session.address.slice(0, session.address.lastIndexOf(":"));
      if (session.user !== user || now() - session.at < STEADY_MS) return false;
      if (stage === "zigbee2mqtt") return zigbee.includes(ip);
      // Publishers share the Node-RED address; only its broker node uses this client prefix.
      if (stage === "node-red") return red.includes(ip) && session.client.startsWith("nodered");
      return !red.includes(ip) && !zigbee.includes(ip);
    });
  }
  const untilReconnected = (stage, user) => until(() => reconnected(stage, user), `${stage}_did_not_reconnect`);

  async function api(method, route, body) {
    const token = read(path.join(secrets, "ha-long-lived-token.txt")).trim();
    const response = await request(`${homeAssistant}/api/config/config_entries/${route}`, { method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    need(response.ok, `home_assistant_http_${response.status}`);
    return response.json();
  }
  async function homeAssistantForm(use) {
    const entries = (await api("GET", "entry?domain=mqtt")).filter((entry) => entry.domain === "mqtt");
    need(entries.length === 1, "home_assistant_mqtt_entry_not_unique");
    const form = await api("POST", "flow", { handler: "mqtt", entry_id: entries[0].entry_id });
    let result;
    try {
      need(form.type === "form" && form.step_id === "broker", "home_assistant_form_changed");
      return result = await use(form);
    } finally { if (result?.type !== "abort") await api("DELETE", `flow/${form.flow_id}`).catch(() => {}); }
  }
  // Opens the form, reads the current user and cancels it.
  const homeAssistantUser = async () => (await homeAssistantForm((form) => formValues(form.data_schema))).username;
  async function moveHomeAssistant({ user, password }) {
    const result = await homeAssistantForm((form) =>
      api("POST", `flow/${form.flow_id}`, { ...formValues(form.data_schema), username: user, password }));
    // Home Assistant tests the new access itself and saves only when the broker accepts it.
    need(result.type === "abort" && result.reason === "reconfigure_successful", "home_assistant_refused_access");
  }
  const moveZigbee = ({ user, password, token }) => whileStopped("zigbee2mqtt", () => {
    replaceFile(tokenFile, `${token}\n`);
    let text = yamlScalar(read(files.zigbee), "mqtt", "user", user);
    text = yamlScalar(text, "mqtt", "password", password);
    replaceFile(files.zigbee, yamlScalar(text, "frontend", "auth_token", token));
  });
  const moveNodeRed = ({ user, password }) => whileStopped("nodered", () => {
    const { credentials, id } = nodeRedAccess();
    credentials[id] = { ...credentials[id], user, password };
    replaceFile(files.credentials, encryptCredentials(nodeRedSecret(), credentials));
  });
  // Mosquitto stops delivering a retained message once its publisher's user is gone. Zigbee2MQTT
  // publishes again, a few seconds after starting, every device announcement it does not receive.
  async function announceDevices(user) {
    await whileStopped("zigbee2mqtt", () => {});
    await untilReconnected("zigbee2mqtt", user);
  }
  const move = { "home-assistant": moveHomeAssistant, zigbee2mqtt: moveZigbee, "node-red": moveNodeRed };

  function access(state, side) {
    const zigbee = read(path.join(directory, "configuration.yaml"));
    return side === "old"
      ? { user: state.old, password: yamlScalar(zigbee, "mqtt", "password"), token: yamlScalar(zigbee, "frontend", "auth_token") }
      : { user: state.new, password: read(path.join(directory, "new-password.txt")).trim(), token: read(path.join(directory, "frontend-token.txt")).trim() };
  }

  // Read-only: names and yes/no facts, never a value.
  function check(oldUser, newUser) {
    need(USER.test(oldUser) && USER.test(newUser) && oldUser !== newUser, "invalid_user_names");
    const users = brokerUsers(read(files.passwords));
    need(users.includes(oldUser), "old_user_not_in_broker");
    need(!users.includes(newUser) && !fs.existsSync(secretFile(newUser)), "new_user_already_exists");
    aclCopy(read(files.acl), oldUser, newUser);
    const zigbee = read(files.zigbee), red = nodeRedAccess();
    need(yamlScalar(zigbee, "mqtt", "user") === oldUser, "zigbee2mqtt_uses_another_user");
    need(red.access.user === oldUser, "node_red_uses_another_user");
    need(yamlScalar(zigbee, "mqtt", "password") === red.access.password, "consumers_have_different_passwords");
    yamlScalar(zigbee, "frontend", "auth_token");
    need(fs.existsSync(tokenFile), "frontend_token_file_missing");
    need(!fs.existsSync(directory), "rotation_already_open");
    return { ready: true, broker_users_kept: users.filter((user) => user !== oldUser).length };
  }

  function prepare(oldUser, newUser) {
    check(oldUser, newUser);
    need(running("nodered").ready, "nodered_not_ready");
    // Everything needed to undo is built aside and appears at once, before the broker changes.
    fs.rmSync(draft, { recursive: true, force: true });
    fs.mkdirSync(draft, { mode: 0o700 });
    const keep = (name, content) => fs.writeFileSync(path.join(draft, name), content, { mode: 0o600, flag: "wx" });
    for (const file of [files.passwords, files.acl, files.zigbee, files.credentials]) keep(path.basename(file), read(file));
    const password = crypto.randomBytes(32).toString("base64url");
    keep("new-password.txt", `${password}\n`);
    keep("frontend-token.txt", `${crypto.randomBytes(32).toString("base64url")}\n`);
    keep("state.json", `${JSON.stringify({ old: oldUser, new: newUser, started: [], done: [], changed_at: now(), finished: false }, null, 2)}\n`);
    fs.renameSync(draft, directory);
    fs.writeFileSync(secretFile(newUser), `${password}\n`, { mode: 0o600 });
    replaceFile(files.acl, aclCopy(read(files.acl), oldUser, newUser));
    replaceFile(files.passwords, `${read(files.passwords).trimEnd()}\n${passwordLine(newUser, password)}\n`);
    reloadBroker();
    need(connection(newUser, password) === "accepted", "new_access_not_accepted");
    return { prepared: true };
  }

  async function apply(stage) {
    const state = load();
    need(STAGES.includes(stage), "unknown_stage");
    need(!state.finished && !state.done.includes(stage), "stage_already_done");
    await revive(state);
    const target = access(state, "new");
    need(connection(target.user, target.password) === "accepted", "new_access_not_accepted");
    if (!state.started.includes(stage)) state.started.push(stage);
    save(state); // Intent for rollback; "done" is written only after the service is back on the new access.
    await move[stage](target);
    await untilReconnected(stage, target.user);
    state.done.push(stage);
    save({ ...state, changed_at: now() });
    return { stage, applied: true };
  }

  // Sessions opened before the change count too: a client can stay connected for weeks.
  function oldUse(state) {
    const { open, all } = sessions();
    return { open: open.filter((session) => session.user === state.old).length,
      recent: all.filter((session) => session.user === state.old && session.at >= Math.floor(state.changed_at / 1000) * 1000).length };
  }
  // The services themselves, not the recorded stages, prove who already moved.
  async function verifyConsumers(target) {
    const zigbee = read(files.zigbee), red = nodeRedAccess().access;
    need(yamlScalar(zigbee, "mqtt", "user") === target.user && yamlScalar(zigbee, "mqtt", "password") === target.password
      && yamlScalar(zigbee, "frontend", "auth_token") === target.token, "zigbee2mqtt_not_on_new_access");
    need(red.user === target.user && red.password === target.password, "node_red_not_on_new_access");
    need(await homeAssistantUser() === target.user, "home_assistant_not_on_new_access");
    for (const stage of STAGES) need(reconnected(stage, target.user), `${stage}_not_connected_with_new_access`);
  }
  async function finish() {
    const state = load(), old = access(state, "old"), target = access(state, "new");
    need(!state.finished, "already_finished");
    need(STAGES.every((stage) => state.done.includes(stage)), "stages_pending");
    need(now() - state.changed_at >= SETTLE_MS, "wait_three_minutes_after_last_stage");
    await revive(state); // A finish cut by a power loss may have left Zigbee2MQTT stopped.
    await verifyConsumers(target);
    const use = oldUse(state);
    need(use.open === 0 && use.recent === 0, "old_access_still_in_use");
    need(connection(target.user, target.password) === "accepted", "new_access_not_accepted");
    replaceFile(files.passwords, withoutUser(read(files.passwords), state.old));
    replaceFile(files.acl, aclWithout(read(files.acl), state.old));
    reloadBroker();
    need(connection(target.user, target.password) === "accepted", "new_access_not_accepted");
    need(connection(old.user, old.password) === "refused", "old_access_not_refused");
    await announceDevices(state.new); // Repeating finish repeats this if it stops here.
    save({ ...state, finished: true });
    return { finished: true, old_access: "refused" };
  }

  // Every step can run again: the old entry is rebuilt from the saved copies each time.
  async function rollback() {
    const state = load(), old = access(state, "old"), kept = (name) => read(path.join(directory, name));
    const saved = lines(kept("password.txt")).find((line) => userOf(line) === state.old);
    replaceFile(files.acl, aclCopy(aclWithout(read(files.acl), state.old), state.old, state.old, kept("acl.txt")));
    replaceFile(files.passwords, `${withoutUser(read(files.passwords), state.old)}${saved}\n`);
    reloadBroker();
    state.finished = false;
    save(state);
    await revive(state);
    need(connection(old.user, old.password) === "accepted", "old_access_not_accepted");
    for (const stage of [...state.started].reverse()) {
      state.done = state.done.filter((item) => item !== stage);
      save(state);
      await move[stage](old);
      await untilReconnected(stage, old.user);
      state.started = state.started.filter((item) => item !== stage);
      save(state);
    }
    replaceFile(files.passwords, withoutUser(read(files.passwords), state.new));
    replaceFile(files.acl, aclWithout(read(files.acl), state.new));
    reloadBroker();
    await announceDevices(state.old);
    fs.rmSync(secretFile(state.new), { force: true });
    fs.renameSync(directory, `${directory}-undone-${now()}`);
    return { rolled_back: true };
  }

  function status() {
    if (!fs.existsSync(directory)) return { open: false };
    const state = load();
    let use;
    try { use = oldUse(state); } catch (error) { use = { unknown: error.message }; }
    return { open: true, done: state.done, unfinished: state.started.filter((stage) => !state.done.includes(stage)),
      pending: STAGES.filter((stage) => !state.started.includes(stage)), finished: state.finished,
      old_sessions_open: use.open ?? use.unknown, old_connections_since_last_change: use.recent ?? use.unknown };
  }
  return { check, prepare, apply, finish, rollback, status };
}

function execute(command, args, input) {
  const result = spawnSync(command, args, { encoding: "utf8", input, timeout: 60_000, detached: true, // Ctrl-C must not reach a docker command midway.
     maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) fail(`${args[0]}_failed`); // Output stays private.
  return result.stdout + (args[0] === "logs" ? result.stderr : "");
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...args] = process.argv.slice(2);
  let signalled = false;
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, () => { signalled = true; });
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {}); // The terminal may be gone.
  try {
    need(["check", "prepare", "apply", "finish", "rollback", "status"].includes(action), "usage_check_prepare_apply_finish_rollback_status");
    need(process.getuid() === 0, "root_required");
    const root = process.env.ROTATION_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    console.log(JSON.stringify(await createRotation({ root, run: execute, interrupted: () => signalled })[action](...args)));
  } catch (error) {
    console.error(/^[a-z0-9_-]+$/i.test(error.message) ? error.message : `rotation_failed_${error.code || "internal"}`);
    process.exitCode = 1;
  }
}
