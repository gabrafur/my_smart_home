import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { aclCopy, aclWithout, brokerSessions, brokerUsers, createRotation, decryptCredentials, encryptCredentials, formValues,
  passwordLine, STAGES, yamlScalar } from "./rotate-mqtt-password.mjs";

const OLD = { user: "old_user", password: "synthetic-old" }, SECRET = "synthetic-secret";
const PASSWORDS = "mosquitto/config/password.txt", ACL = "mosquitto/config/acl.txt", YAML = "zigbee2mqtt/configuration.yaml";
const ORIGIN = { nodered: ["192.0.2.6", "nodered0a1b"], zigbee2mqtt: ["192.0.2.7", "mqttjs_1"], ha: ["192.0.2.1", "randomid"] };
const CRASH = new Error("synthetic_crash");

// A small house: a broker that logs like Mosquitto and three clients that reconnect like the real ones.
function house(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mqtt-rotation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  const get = (name) => fs.readFileSync(path.join(root, name), "utf8");
  const has = (name) => fs.existsSync(path.join(root, name));
  put(PASSWORDS, `${passwordLine(OLD.user, OLD.password)}\n${passwordLine("probe_user", "synthetic-probe")}\n`);
  put(ACL, "user old_user\ntopic readwrite #\ntopic read $SYS/#\n\nuser probe_user\ntopic readwrite probe/#\n");
  put(YAML, "version: 5\nmqtt:\n  server: mqtt://mosquitto:1883\n  user: old_user\n  password: synthetic-old\nadvanced:\n  network_key: GENERATE\nfrontend:\n  enabled: true\n  auth_token: synthetic-token\ndevices:\n  '0x1':\n    friendly_name: lamp\n");
  put("nodered/flows.json", JSON.stringify([{ id: "b1", type: "mqtt-broker" }, { id: "f1", type: "function" }]));
  put("nodered/flows_cred.json", encryptCredentials(SECRET, { b1: { ...OLD }, other: { token: "keep" } }));
  put(".env", `NODE_RED_CREDENTIAL_SECRET=${SECRET}\n`);
  put(".local-secrets/ha-long-lived-token.txt", "synthetic\n");
  put(".local-secrets/zigbee2mqtt-frontend-token.txt", "synthetic-token\n");

  const ha = { ...OLD }, clock = { now: 1_800_000_000_000 }, up = { nodered: true, zigbee2mqtt: true, mosquitto: true };
  const box = { calls: [], refuseHa: false, broker: "", crash: null, deaf: null, posts: 0, cancelled: 0, signal: false, onCall: null };
  const seconds = () => Math.floor(clock.now / 1000), live = new Map(); let port = 40000;
  const log = [`${seconds()}: mosquitto version 2.1.4 starting`];
  const reload = () => { box.broker = get(PASSWORDS); };
  const accepted = ({ user, password }) => box.broker.split("\n").some((line) => {
    const [, , iterations, salt] = line.split("$");
    return line.startsWith(`${user}:`) && line === passwordLine(user, password, Buffer.from(salt, "base64"), Number(iterations));
  });
  const leave = (name) => { if (live.has(name)) log.push(`${seconds()}: Client ${live.get(name)} disconnected.`); live.delete(name); };
  const join = (name, credentials, [ip, client] = ORIGIN[name]) => {
    leave(name);
    if (!accepted(credentials)) return;
    const address = `${ip}:${port += 1}`;
    log.push(`${seconds()}: New client connected from ${address} as ${client} (p4, c1, k60, u'${credentials.user}').`);
    live.set(name, `${client} [${address}]`);
  };
  const red = () => decryptCredentials(SECRET, get("nodered/flows_cred.json"));
  const zigbee = () => ({ user: yamlScalar(get(YAML), "mqtt", "user"), password: yamlScalar(get(YAML), "mqtt", "password") });
  const start = (name) => { up[name] = true; if (box.deaf !== name) join(name, name === "nodered" ? red().b1 : zigbee()); };
  reload(); start("nodered"); start("zigbee2mqtt"); join("ha", ha);
  clock.now += 60_000;

  const run = (command, args, input) => {
    const [verb] = args, target = args.at(-1), call = args.join(" ").slice(0, 60);
    box.calls.push(call);
    box.onCall?.(call);
    if (box.crash && call.startsWith(box.crash)) { box.crash = null; throw CRASH; }
    if (verb === "kill") { reload(); return ""; }
    if (verb === "stop") { up[target] = false; leave(target); return ""; }
    if (verb === "start") { start(target); return ""; }
    if (verb === "exec") { assert.ok(up.nodered, "the access test needs Node-RED running"); return accepted(JSON.parse(input)) ? "accepted\n" : "refused\n"; }
    if (verb === "inspect" && args[3].includes("Networks")) return `${ORIGIN[args[1]][0]} \n`;
    if (verb === "inspect") return JSON.stringify({ Running: up[args[1]], StartedAt: `2026-12-24T04:01:25.${"464735477"}Z` });
    if (verb === "logs") return `${log.join("\n")}\n`;
    return assert.fail(call);
  };
  const request = async (url, { method, body }) => {
    const data = body && JSON.parse(body), reply = (value) => ({ ok: true, status: 200, json: async () => value });
    if (method === "GET") return reply([{ domain: "mqtt", entry_id: "e1" }]);
    if (method === "DELETE") { box.cancelled += 1; return reply({}); }
    if (url.endsWith("/flow")) return reply({ type: "form", step_id: "broker", flow_id: "f", data_schema: [
      { name: "broker", description: { suggested_value: "127.0.0.1" } }, { name: "port", default: 1883 },
      { name: "username", description: { suggested_value: ha.user } }, { name: "password", description: { suggested_value: "__hidden__" } },
      { name: "other_settings", type: "expandable", schema: [{ name: "keepalive", default: 60, description: { suggested_value: 30 } }, { name: "client_id" }] }] });
    box.posts += 1;
    assert.deepEqual(data.other_settings, { keepalive: 30 });
    assert.equal(data.broker, "127.0.0.1");
    if (box.refuseHa || !accepted({ user: data.username, password: data.password })) return reply({ type: "form", errors: { base: "cannot_connect" } });
    Object.assign(ha, { user: data.username, password: data.password });
    if (box.deaf !== "ha") join("ha", ha);
    return reply({ type: "abort", reason: "reconfigure_successful" });
  };
  const rotation = createRotation({ root, run, request, now: () => clock.now, wait: async (ms) => { clock.now += ms; }, interrupted: () => box.signal });
  const state = () => JSON.parse(get(".local-secrets/mqtt-rotation/state.json"));
  const all = async () => { rotation.prepare("old_user", "new_user"); for (const stage of STAGES) await rotation.apply(stage); clock.now += 180_000; };
  const sorted = (name) => get(name).split("\n").filter(Boolean).sort(), before = [PASSWORDS, ACL].map(sorted);
  const restored = () => {
    assert.deepEqual(ha, OLD); assert.deepEqual(red().b1, OLD); assert.deepEqual(zigbee(), OLD);
    assert.equal(yamlScalar(get(YAML), "frontend", "auth_token"), "synthetic-token");
    assert.equal(get(".local-secrets/zigbee2mqtt-frontend-token.txt").trim(), "synthetic-token");
    assert.deepEqual([PASSWORDS, ACL].map(sorted), before);
    assert.deepEqual(up, { nodered: true, zigbee2mqtt: true, mosquitto: true });
    assert.deepEqual(rotation.status(), { open: false });
    assert.ok(!has(".local-secrets/mqtt-new_user-password.txt"));
  };
  return { root, rotation, get, put, has, ha, red, zigbee, clock, box, accepted, state, all, restored, up, log, join };
}

test("moves every consumer, keeps the other broker user and ends the old access", async (t) => {
  const h = house(t), flows = h.get("nodered/flows.json");
  assert.deepEqual(h.rotation.check("old_user", "new_user"), { ready: true, broker_users_kept: 1 });
  h.rotation.prepare("old_user", "new_user");
  assert.ok(h.accepted(OLD), "old access still works during the change");
  assert.equal(h.rotation.status().old_sessions_open, 3);
  for (const stage of STAGES) await h.rotation.apply(stage);
  const password = h.get(".local-secrets/mqtt-new_user-password.txt").trim(), access = { user: "new_user", password };
  assert.deepEqual(h.ha, access);
  assert.deepEqual(h.red(), { b1: access, other: { token: "keep" } });
  assert.deepEqual(h.zigbee(), access);
  assert.equal(yamlScalar(h.get(YAML), "frontend", "auth_token"), h.get(".local-secrets/zigbee2mqtt-frontend-token.txt").trim());
  assert.notEqual(yamlScalar(h.get(YAML), "frontend", "auth_token"), "synthetic-token");
  assert.match(h.get(YAML), /network_key: GENERATE/);
  await assert.rejects(h.rotation.finish(), /wait_three_minutes/);
  h.clock.now += 180_000;
  assert.deepEqual(await h.rotation.finish(), { finished: true, old_access: "refused" });
  assert.deepEqual(brokerUsers(h.get(PASSWORDS)), ["probe_user", "new_user"]);
  assert.equal(h.get(ACL).includes("old_user"), false);
  assert.equal(h.get("nodered/flows.json"), flows);
  assert.equal(h.box.calls.some((call) => call.includes(password)), false, "no secret in process arguments");
});

test("B1: a failed stage is not done, blocks finish and can be repeated", async (t) => {
  const h = house(t);
  h.rotation.prepare("old_user", "new_user");
  h.box.refuseHa = true;
  await assert.rejects(h.rotation.apply("home-assistant"), /home_assistant_refused_access/);
  assert.deepEqual([h.state().started, h.state().done, h.ha], [["home-assistant"], [], OLD]);
  for (const stage of STAGES.slice(1)) await h.rotation.apply(stage);
  h.clock.now += 180_000;
  await assert.rejects(h.rotation.finish(), /stages_pending/);
  h.box.refuseHa = false;
  await h.rotation.apply("home-assistant");
  await assert.rejects(h.rotation.apply("home-assistant"), /stage_already_done/);
  h.clock.now += 180_000;
  await h.rotation.finish();
});

for (const side of ["finish", "rollback"]) {
  test(`${side} restarts Zigbee2MQTT after the unused access is gone, and can repeat it`, async (t) => {
    const h = house(t);
    await h.all();
    if (side === "rollback") await h.rotation.finish();
    h.box.calls.length = 0;
    h.box.deaf = "zigbee2mqtt";
    await assert.rejects(h.rotation[side](), /zigbee2mqtt_did_not_reconnect/);
    if (side === "finish") assert.equal(h.state().finished, false);
    h.box.deaf = null;
    h.join("zigbee2mqtt", h.zigbee()); // It connects later, without the pending announcements proven.
    h.clock.now += 60_000;
    h.box.calls.length = 0;
    await h.rotation[side]();
    const last = (word) => h.box.calls.findLastIndex((call) => call.includes(word));
    assert.ok(last("start zigbee2mqtt") > last("kill --signal HUP"), h.box.calls.join("\n"));
    if (side === "finish") assert.equal(h.state().finished, true);
    else h.restored();
  });
}

test("B1: finish reads the real consumers, not only the recorded stages", async (t) => {
  const h = house(t);
  await h.all();
  const access = { ...h.ha }, yaml = h.get(YAML), credentials = h.get("nodered/flows_cred.json");
  h.put(YAML, yamlScalar(yaml, "mqtt", "user", "old_user"));
  await assert.rejects(h.rotation.finish(), /zigbee2mqtt_not_on_new_access/);
  h.put(YAML, yamlScalar(yaml, "frontend", "auth_token", "synthetic-token"));
  await assert.rejects(h.rotation.finish(), /zigbee2mqtt_not_on_new_access/);
  h.put(YAML, yaml);
  h.put("nodered/flows_cred.json", encryptCredentials(SECRET, { b1: { ...OLD } }));
  await assert.rejects(h.rotation.finish(), /node_red_not_on_new_access/);
  h.put("nodered/flows_cred.json", credentials);
  const { posts, cancelled } = h.box;
  h.ha.user = "old_user";
  await assert.rejects(h.rotation.finish(), /home_assistant_not_on_new_access/);
  assert.deepEqual([h.box.posts, h.box.cancelled], [posts, cancelled + 1], "the form is opened and cancelled, never submitted");
  assert.ok(h.accepted(OLD));
  Object.assign(h.ha, access);
  await h.rotation.finish();
});

test("B2: a session opened before the change keeps the old access", async (t) => {
  const h = house(t);
  h.join("silent", OLD, ["192.0.2.90", "silent client"]);
  h.clock.now += 86_400_000;
  await h.all();
  assert.equal(h.rotation.status().old_sessions_open, 1);
  assert.equal(h.rotation.status().old_connections_since_last_change, 0);
  await assert.rejects(h.rotation.finish(), /old_access_still_in_use/);
  assert.ok(h.accepted(OLD));
});

test("B2: a short recent connection also keeps the old access", async (t) => {
  const h = house(t);
  await h.all();
  h.log.push(`${Math.floor(h.clock.now / 1000)}: New client connected from 192.0.2.4:1 as x (p4, c1, k60, u'old_user').`,
    `${Math.floor(h.clock.now / 1000)}: Client x [192.0.2.4:1] disconnected.`);
  await assert.rejects(h.rotation.finish(), /old_access_still_in_use/);
});

test("B2: a rotated broker log is a refusal, never zero", async (t) => {
  const h = house(t);
  await h.all();
  const [first] = h.log.splice(0, 1);
  await assert.rejects(h.rotation.finish(), /broker_log_incomplete/);
  assert.equal(h.rotation.status().old_sessions_open, "broker_log_incomplete");
  h.log.unshift(first);
  await h.rotation.finish();
});

test("B2: sessions pair by address across every Mosquitto closing line", () => {
  const joined = (port, user) => `10: New client connected from ::1:${port} as id ${port} (p4, c1, k60, u'${user}').`;
  const log = [joined(1, "gone"), "11: mosquitto version 2.1.4 starting", ...[2, 3, 4, 5].map((port) => joined(port, "u")),
    "12: Client id 2 [::1:2] disconnected.", "12: Client id 3 [::1:3] disconnected: not authorised.",
    "12: Client id 4 [::1:4] disconnected: connection closed by client.", ""].join("\n");
  assert.deepEqual(brokerSessions(log).open.map((session) => session.address), ["::1:5"]);
  assert.throws(() => brokerSessions(joined(1, "u")), /broker_log_incomplete/);
  assert.equal(brokerSessions(joined(1, "u"), { partial: true }).open.length, 1);
});

for (const finished of [false, true]) {
  test(`rollback ${finished ? "after" : "before"} the end restores every consumer`, async (t) => {
    const h = house(t);
    if (finished) { await h.all(); await h.rotation.finish(); }
    else { h.rotation.prepare("old_user", "new_user"); for (const stage of STAGES.slice(0, 2)) await h.rotation.apply(stage); }
    await h.rotation.rollback();
    h.restored();
  });
}

test("B3: rollback repeats after a stop at any file replacement or command", async (t) => {
  const real = fs.renameSync;
  t.after(() => { fs.renameSync = real; });
  let stops = 0;
  for (let point = 1; ; point += 1) {
    const h = house(t);
    await h.all(); await h.rotation.finish();
    let count = 0, stopped = false;
    const step = () => { count += 1; if (count === point) { stopped = true; throw CRASH; } };
    fs.renameSync = (...args) => { step(); return real(...args); };
    h.box.onCall = step;
    await h.rotation.rollback().catch((error) => assert.equal(error, CRASH));
    fs.renameSync = real; h.box.onCall = null;
    if (!stopped) break;
    stops += 1;
    // A failed "docker start" is retried on the spot, so that run already ends by itself.
    if (h.has(".local-secrets/mqtt-rotation")) await h.rotation.rollback();
    h.restored();
  }
  assert.ok(stops > 30, `covered ${stops} points`);
});

test("B3: a leftover temporary file does not block and is ignored by Git", async (t) => {
  const h = house(t);
  for (const file of [PASSWORDS, ACL, YAML, "nodered/flows_cred.json"]) h.put(`${file}.rotation-tmp`, "stale");
  await h.all();
  await h.rotation.finish();
  assert.ok(!h.has(`${PASSWORDS}.rotation-tmp`) && !h.has(`${YAML}.rotation-tmp`));
  assert.match(fs.readFileSync(new URL("../.gitignore", import.meta.url), "utf8"), /^\*\.rotation-tmp$/m);
});

for (const [stage, name] of [["zigbee2mqtt", "zigbee2mqtt"], ["node-red", "nodered"]]) {
  for (const action of ["apply", "rollback"]) {
    test(`B4: ${action} starts ${name} again after a killed run`, async (t) => {
      const h = house(t);
      h.rotation.prepare("old_user", "new_user");
      // What SIGKILL or a power cut leaves: intent saved and the service stopped.
      h.put(".local-secrets/mqtt-rotation/state.json", JSON.stringify({ ...h.state(), started: [stage] }));
      h.up[name] = false;
      h.box.calls.length = 0;
      await h.rotation[action](...(action === "apply" ? [stage] : []));
      const calls = h.box.calls;
      assert.ok(calls.indexOf(`start ${name}`) >= 0 && calls.indexOf(`start ${name}`) < calls.findIndex((call) => call.startsWith("exec")));
      if (action === "apply") assert.deepEqual([h.up[name], h.state().done], [true, [stage]]); else h.restored();
    });
  }
}

test("B4: finish starts Zigbee2MQTT again after a killed run", async (t) => {
  const h = house(t);
  await h.all();
  h.up.zigbee2mqtt = false;
  // The connection must be steady for ten seconds, so the command is repeated.
  await assert.rejects(h.rotation.finish(), /zigbee2mqtt_not_connected_with_new_access/);
  assert.equal(h.up.zigbee2mqtt, true);
  h.clock.now += 10_000;
  await h.rotation.finish();
  assert.deepEqual([h.up.zigbee2mqtt, h.state().finished], [true, true]);
});

test("B4: a failed stop or start still leaves the service running", async (t) => {
  for (const crash of ["stop", "start"]) {
    const h = house(t);
    h.rotation.prepare("old_user", "new_user");
    h.box.crash = crash;
    await h.rotation.apply("node-red").catch((error) => assert.equal(error, CRASH));
    assert.equal(h.up.nodered, true);
  }
});

test("B4: a signal during a stage is only honoured with the service back", async (t) => {
  const h = house(t);
  h.rotation.prepare("old_user", "new_user");
  h.box.onCall = (call) => { if (call.startsWith("stop")) h.box.signal = true; };
  await assert.rejects(h.rotation.apply("node-red"), /interrupted_run_the_same_command_again/);
  assert.deepEqual([h.up.nodered, h.state().started, h.state().done], [true, ["node-red"], []]);
  h.box.signal = false; h.box.onCall = null;
  await h.rotation.apply("node-red");
});

for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  test(`B4: a real ${signal} between stop and start does not leave Node-RED stopped`, { timeout: 30_000 }, async (t) => {
    const h = house(t), bin = path.join(h.root, "bin"), trace = path.join(h.root, "trace");
    h.rotation.prepare("old_user", "new_user");
    h.put("trace", "");
    // The stand-in "docker" stays in "stop" long enough for the signal to reach the whole group.
    h.put("bin/docker", `#!/bin/sh\necho "$1" >> "${trace}"\ncase "$1" in\nexec) cat >/dev/null; echo accepted;;\ninspect) echo '{"Running":true}';;\nstop) sleep 1; echo stopped >> "${trace}";;\nesac\n`);
    fs.chmodSync(path.join(bin, "docker"), 0o755);
    const child = spawn(process.execPath, ["--input-type=module", "-e",
      `process.getuid = () => 0; process.argv = [process.argv[0], ${JSON.stringify(fileURLToPath(new URL("./rotate-mqtt-password.mjs", import.meta.url)))}, "apply", "node-red"]; await import(process.argv[1]);`],
    { detached: true, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ROTATION_ROOT: h.root }, stdio: ["ignore", "ignore", "pipe"] });
    let errors = ""; child.stderr.on("data", (data) => { errors += data; });
    const ended = new Promise((resolve) => child.on("close", resolve));
    while (!h.get("trace").includes("stop\n") && child.exitCode === null) await new Promise((resolve) => setTimeout(resolve, 20));
    process.kill(-child.pid, signal);
    assert.equal(await ended, 1, errors);
    const calls = h.get("trace").split("\n");
    assert.ok(calls.indexOf("start") > calls.indexOf("stopped") && calls.includes("stopped"), h.get("trace"));
    assert.match(errors, /interrupted_run_the_same_command_again/);
    assert.deepEqual([h.state().started, h.state().done], [["node-red"], []]);
  });
}

test("B5: both guides hold the maintenance lock in every changing command", () => {
  for (const name of ["MQTT_CREDENTIAL_ROTATION.md", "MQTT_CREDENTIAL_ROTATION.en.md"]) {
    const rows = fs.readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8").split("\n")
      .filter((row) => /rotate-mqtt-password\.mjs (prepare|apply|finish|rollback)/.test(row));
    assert.equal(rows.length, 6);
    for (const row of rows) assert.ok(row.startsWith("flock -n .daily-maintenance.lock node "), row);
  }
});

test("6: prepare stopped at any point can be repeated or rolled back", async (t) => {
  const real = fs.renameSync, seen = new Set();
  t.after(() => { fs.renameSync = real; });
  for (let point = 1; ; point += 1) {
    const h = house(t);
    let count = 0, stopped = false;
    const step = () => { count += 1; if (count === point) { stopped = true; throw CRASH; } };
    fs.renameSync = (...args) => { step(); return real(...args); };
    h.box.onCall = step;
    try { h.rotation.prepare("old_user", "new_user"); } catch (error) { assert.equal(error, CRASH); }
    fs.renameSync = real; h.box.onCall = null;
    if (!stopped) break;
    if (h.has(".local-secrets/mqtt-rotation")) { seen.add("rollback"); await h.rotation.rollback(); h.restored(); }
    else { seen.add("repeat"); h.rotation.prepare("old_user", "new_user"); }
  }
  assert.deepEqual([...seen].sort(), ["repeat", "rollback"]);
});

test("7: check refuses unknown or divergent consumers and a missing panel token file", (t) => {
  const h = house(t);
  assert.throws(() => h.rotation.check("old_user", "probe_user"), /new_user_already_exists/);
  assert.throws(() => h.rotation.check("absent_user", "new_user"), /old_user_not_in_broker/);
  fs.renameSync(path.join(h.root, ".local-secrets/zigbee2mqtt-frontend-token.txt"), path.join(h.root, "moved"));
  assert.throws(() => h.rotation.check("old_user", "new_user"), /frontend_token_file_missing/);
  h.put("nodered/flows_cred.json", encryptCredentials(SECRET, { b1: { user: "old_user", password: "different" } }));
  assert.throws(() => h.rotation.check("old_user", "new_user"), /different_passwords/);
});

for (const [stage, name] of [["home-assistant", "ha"], ["zigbee2mqtt", "zigbee2mqtt"], ["node-red", "nodered"]]) {
  test(`8: ${stage} is done only after it reconnects with the new user`, async (t) => {
    const h = house(t);
    h.rotation.prepare("old_user", "new_user");
    h.box.deaf = name;
    if (name === "nodered") h.join("publisher", { user: "new_user", password: h.get(".local-secrets/mqtt-new_user-password.txt").trim() }, ["192.0.2.6", "mqttjs_9"]);
    await assert.rejects(h.rotation.apply(stage), new RegExp(`${stage}_did_not_reconnect`));
    assert.deepEqual([h.state().started, h.state().done], [[stage], []]);
    h.box.deaf = null;
    await h.rotation.apply(stage);
    assert.deepEqual(h.state().done, [stage]);
  });
}

test("text helpers change only their target", () => {
  const acl = "# top\nuser a\ntopic read x\n\nuser b\ntopic read y\n";
  assert.equal(aclWithout(aclCopy(acl, "a", "c"), "c"), acl);
  assert.throws(() => yamlScalar("mqtt:\n  user: a\n  user: b\n", "mqtt", "user", "c"), /not_unique/);
  assert.equal(yamlScalar("mqtt:\n  password: 'a''b'\n", "mqtt", "password"), "a'b");
  assert.deepEqual(formValues([{ name: "a" }, { name: "b", default: false }]), { b: false });
  assert.match(passwordLine("u", "p", crypto.randomBytes(12)), /^u:\$7\$1000\$/);
});
