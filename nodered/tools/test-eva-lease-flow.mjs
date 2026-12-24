#!/usr/bin/env node
// Regression for the Eva notice subscription check in atualizacoes_diarias.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowsPath = path.resolve(process.argv[2] ?? path.join(here, "..", "flows.json"));
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const P = "daily_update_eva_exposure_lease_";
const DAY = 86400000;
const HOUR = 3600000;

function runner(id) {
  const run = new Function("msg", "flow", "node", byId.get(id).func);
  return (msg, store) => {
    const status = [];
    const errors = [];
    const flow = {
      get: (key, scope) => store.get(`${scope ?? "memory"}:${key}`),
      set: (key, value, scope) => (value === undefined ? store.delete(`${scope ?? "memory"}:${key}`) : store.set(`${scope ?? "memory"}:${key}`, value)),
    };
    const result = run(structuredClone(msg), flow, { status: (s) => status.push(s), error: (e) => errors.push(e), warn() {} });
    return { result, status: status.at(-1), errors };
  };
}

// Wiring: existing schedule in, existing TESTE gate and exits out; no new trigger or side effect.
assert.deepEqual(byId.get("daily_update_vpn_key_daily").wires, [["daily_update_vpn_key_policy"]]);
assert.deepEqual(byId.get("daily_update_vpn_key_policy").wires, [["daily_update_vpn_key_evaluate", P + "run_out"]]);
const chain = [[P + "run_out", P + "run_in"], [P + "notice_out", P + "notice_in"]];
for (const [from, to] of chain) {
  assert.deepEqual(byId.get(from).links, [to]);
  assert.deepEqual(byId.get(to).links, [from]);
}
assert.deepEqual(byId.get(P + "run_in").wires, [[P + "policy"]]);
assert.deepEqual(byId.get(P + "policy").wires, [[P + "evaluate"]]);
assert.deepEqual(byId.get(P + "evaluate").wires, [[P + "notice_out"]]);
assert.deepEqual(byId.get(P + "notice_in").wires, [["daily_update_vpn_key_gate"]]);
for (const node of flows.filter((n) => n.id.startsWith(P))) {
  assert.ok(["group", "comment", "link in", "link out", "change", "function", "inject"].includes(node.type), node.id);
  if (node.type === "inject") assert.ok(!node.once && !node.crontab && !node.repeat, `${node.id} só pode ser manual`);
}
const policy = JSON.parse(byId.get(P + "policy").rules[0].to);
assert.deepEqual(policy.notify_days, [30, 14, 7, 3, 1, 0]);

// The nightly result feeds the reading; TESTE results and old hosts never write it.
const parse = runner("daily_update_eva_exposure_parse_result");
const line = (id, tail, status = "success") => `host-update stage=eva-exposure status=${status} request_id=${id} started_at=2026-12-01T09:50:00Z ` +
  `finished_at=2026-12-01T09:50:05Z stage=eva-exposure stage_exit=0 exposed=240 added=0 removed=0 excluded=510 changed=false rules=0123456789ab ${tail}excluded_by_reason=presence:150 mode=production`;
const LEASE = "persistent:eva_subscription_lease_v1";
const fed = new Map();
parse({ payload: line("r1", "") }, fed);
assert.ok(!fed.has(LEASE));
parse({ payload: line("r2", "subscriptions_active=1 subscription_expires=1829618300 ") }, fed);
assert.deepEqual(fed.get(LEASE), { observed_at: Date.UTC(2026, 11, 1, 9, 50, 5), active: 1, expires_at: 1829618300000 });
parse({ payload: line("r3", "subscriptions_active=0 subscription_expires=none ") }, fed);
assert.deepEqual([fed.get(LEASE).active, fed.get(LEASE).expires_at], [0, null]);
const failed = parse({ payload: line("r4", "reason=home_assistant_unreachable subscriptions_active=unknown subscription_expires=unknown ", "failed") }, fed);
assert.equal(failed.errors.length, 1, "a falha da revisão continua avisando");
assert.equal(fed.get(LEASE).active, null);
const testFed = new Map();
parse({ payload: line("t1", "subscriptions_active=1 subscription_expires=1829618300 "), _daily_update_test: true }, testFed);
assert.ok(![...testFed.keys()].some((key) => key.startsWith("persistent:")));

// Decision: every band once, dedupe, renewal, invalid counts and stale data.
const evaluate = runner(P + "evaluate");
const now = Date.UTC(2026, 11, 1, 12);
const store = new Map();
const decide = (report, when = now) => {
  if (report) store.set(LEASE, { observed_at: when - 2 * HOUR, active: 1, expires_at: null, ...report });
  else store.delete(LEASE);
  return evaluate({ monitor_now: when, eva_lease_policy: policy }, store).result;
};
const expires = now + 40 * DAY;
assert.equal(decide({ expires_at: expires }), null, "fora da janela não avisa");
const noticed = [];
for (let day = 0; day < 40; day += 1) {
  const when = now + day * DAY + HOUR;
  const out = decide({ expires_at: expires }, when);
  if (out) noticed.push([Math.floor((expires - when) / DAY), out.payload.reason]);
}
assert.deepEqual(noticed, [[30, "band_30"], [14, "band_14"], [7, "band_7"], [3, "band_3"], [1, "band_1"], [0, "band_0"]]);
let out = decide({ active: 0 }, expires + HOUR);
assert.equal(out.payload.reason, "inactive");
assert.equal(out.alert.severity, "critical");
assert.equal(decide({ active: 0 }, expires + 2 * HOUR), null, "mesma situação não repete");
out = decide({ expires_at: expires + 365 * DAY }, expires + 3 * HOUR);
assert.equal(out.payload.persistent_notification_operation, "dismiss");
assert.equal(out.payload.mobile_notification, false);
assert.equal(out.alert.severity, "resolved");
assert.equal(out.payload.incident_key, "eva_notice_subscription");

store.clear();
out = decide({ expires_at: now + 7 * DAY + HOUR });
assert.equal(out.payload.persistent_notification_operation, "create");
assert.equal(out.payload.mobile_notification, true);
assert.equal(out.payload.test_mode, false);
assert.equal(out.observer_alert.audience, "owner");
assert.equal(out.alert.title, "Eva: inscrição vence em 7 dias");
assert.match(out.alert.message, /08\/12\/2026.+O que fazer: peça à Eva/);
assert.match(out.alert.translations.en.message, /expires in 7 days \(08\/12\/2026\).+What to do:/);
assert.match(decide({ expires_at: now + DAY + HOUR }).alert.title, /vence em 1 dia$/);
assert.match(decide({ active: 2, expires_at: expires }).alert.message, /Há 2 inscrições ativas/);
assert.equal(decide({ active: null }).payload.reason, "unverified");
store.clear();
assert.equal(decide({ expires_at: expires, observed_at: now - 36 * HOUR }), null);
assert.equal(decide({ expires_at: expires, observed_at: now - 37 * HOUR }).payload.reason, "unverified");
assert.equal(decide({ expires_at: now - HOUR }).payload.reason, "inactive", "venceu depois da leitura noturna");

// Returning to an announced band restores the notice without a second push.
const pushes = (steps) => steps.map(([report, when]) => {
  const result = decide(report, when);
  return result && [result.payload.reason, result.payload.persistent_notification_operation, result.payload.mobile_notification];
});
store.clear();
const lapse = now + 25 * DAY + HOUR;
assert.deepEqual(pushes([
  [{ expires_at: lapse }, now],
  [{ expires_at: lapse, observed_at: now }, now + 3 * DAY],
  [{ expires_at: lapse }, now + 4 * DAY],
  [{ expires_at: lapse }, now + 5 * DAY],
  [{ expires_at: lapse }, now + 11 * DAY + 2 * HOUR],
]), [["band_30", "create", true], ["unverified", "create", true], ["band_30", "create", false], null, ["band_14", "create", true]]);
for (const [active, reason] of [[2, "multiple"], [0, "inactive"]]) {
  store.clear();
  assert.deepEqual(pushes([[{ expires_at: lapse }, now], [{ active, expires_at: lapse }, now + DAY], [{ expires_at: lapse }, now + 2 * DAY]]),
    [["band_30", "create", true], [reason, "create", true], ["band_30", "create", false]]);
}
// A renewed subscription that reaches the same band is a new expiry and pushes again.
assert.deepEqual(pushes([[{ expires_at: lapse + 365 * DAY }, now + 3 * DAY], [{ expires_at: lapse + 365 * DAY }, now + 366 * DAY]]),
  [["valid", "dismiss", false], ["band_30", "create", true]]);

// No first reading: wait one window, then warn once.
store.clear();
assert.equal(decide(null), null);
assert.equal(decide(null, now + 36 * HOUR), null);
assert.equal(decide(null, now + 37 * HOUR).payload.reason, "unverified");
assert.equal(decide(null, now + 60 * HOUR), null);
assert.equal(evaluate({ monitor_now: now, eva_lease_policy: { notify_days: [] } }, store).result, null);

// TESTE buttons: same path, own memory, marked titles. A VPN TESTE decides nothing here.
const testStore = new Map();
const press = (id) => {
  const props = Object.fromEntries(byId.get(P + id).props.map((p) => [p.p, JSON.parse(p.v)]));
  assert.equal(props._ha_updates_test, true, id);
  assert.deepEqual(byId.get(P + id + "_out").links, [P + "test_in"]);
  return evaluate({ ...props, eva_lease_policy: policy }, testStore).result;
};
assert.equal(press("test_valid"), null);
for (const [id, reason] of [["test_band", "band_7"], ["test_none", "inactive"], ["test_two", "multiple"], ["test_unknown", "unverified"], ["test_valid", "valid"]]) {
  const result = press(id);
  assert.equal(result.payload.reason, reason);
  assert.equal(result.payload.test_mode, true);
  assert.match(result.alert.title, /^TESTE — /);
  assert.match(result.alert.translations.en.title, /^TESTE — /);
}
assert.ok(![...testStore.keys()].some((key) => key.startsWith("persistent:")));
assert.equal(evaluate({ _ha_updates_test: true, monitor_now: now, eva_lease_policy: policy }, testStore).result, null);

console.log("Eva notice subscription flow contracts are valid");
