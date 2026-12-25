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
const line = (id, tail, status = "success", at = "10:00:0" + id.slice(1)) => `host-update stage=eva-exposure status=${status} request_id=${id} started_at=2026-12-01T09:50:00Z ` +
  `finished_at=2026-12-01T${at}Z stage=eva-exposure stage_exit=0 exposed=240 added=0 removed=0 excluded=510 changed=false rules=0123456789ab ${tail}excluded_by_reason=presence:150 mode=production`;
const LEASE = "persistent:eva_subscription_lease_v1";
const fed = new Map();
parse({ payload: line("r1", "") }, fed);
assert.ok(!fed.has(LEASE));
parse({ payload: line("r2", "subscriptions_active=1 subscription_expires=1829618300 ") }, fed);
assert.deepEqual(fed.get(LEASE), { observed_at: Date.UTC(2026, 11, 1, 10, 0, 2), active: 1, expires_at: 1829618300000 });
parse({ payload: line("r3", "subscriptions_active=0 subscription_expires=none ") }, fed);
assert.deepEqual([fed.get(LEASE).active, fed.get(LEASE).expires_at], [0, null]);
const failed = parse({ payload: line("r4", "reason=home_assistant_unreachable subscriptions_active=unknown subscription_expires=unknown ", "failed") }, fed);
assert.equal(failed.errors.length, 1, "a falha da revisão continua avisando");
assert.equal(fed.get(LEASE).active, null);
// An older result read again keeps the newer reading; a stored time ahead of the clock gives way.
const newer = { observed_at: Date.UTC(2026, 11, 1, 11), active: 1, expires_at: 1829618300000 };
fed.set(LEASE, newer);
parse({ payload: line("r5", "subscriptions_active=0 subscription_expires=none ") }, fed);
assert.deepEqual(fed.get(LEASE), newer);
fed.set(LEASE, { ...newer, observed_at: Date.now() + 40 * DAY });
parse({ payload: line("r6", "subscriptions_active=0 subscription_expires=none ") }, fed);
assert.deepEqual([fed.get(LEASE).active, fed.get(LEASE).observed_at], [0, Date.UTC(2026, 11, 1, 10, 0, 6)]);
parse({ payload: line("r7", "subscriptions_active=1 subscription_expires=1829618300 ").replace("finished_at=2026", "finished_at=2126") }, fed);
assert.ok(fed.get(LEASE).observed_at <= Date.now(), "um horário futuro do host não vira leitura eterna");
assert.equal(fed.get(LEASE).active, null, "horário futuro não comprova a situação");
// Only a sound time, count and expiry can prove a valid subscription.
const once = (text) => { const seen = new Map(); parse({ payload: text }, seen); return seen; };
const good = "subscriptions_active=1 subscription_expires=1829618300 ";
for (const bad of [line("b1", good).replace(/finished_at=[^ ]+ /, ""), line("b2", good, "success", "x"), line("b7", good).replace("finished_at=2026-12-01", "finished_at=2026-11-31"), line("b3", good.replace("active=1 ", "active=-1 ")), line("b4", good.replace("active=1 ", "active=1.5 "))])
  assert.equal(once(bad).get(LEASE).active, null, bad);
assert.equal(once(line("b5", "subscriptions_active=1 subscription_expires=99999999999999 ")).get(LEASE).expires_at, null);
for (const bad of ["1829618300.broken", "1829618300-broken", "-1829618300", "0x10", ""])
  assert.equal(once(line("b6", `subscriptions_active=1 subscription_expires=${bad} `)).get(LEASE).expires_at, null, bad);
// A result refused for its time stays refused when read again later, and a result slightly
// ahead of the clock never renews its own reading: only another result can.
const realNow = Date.now;
const at = (when, text, seen) => { Date.now = () => when; try { parse({ payload: text }, seen); } finally { Date.now = realNow; } };
const finish = Date.UTC(2026, 11, 1, 10, 0, 1);
for (const [lead, active] of [[61, null], [59, 1]]) {
  const seen = new Map();
  const first = finish - lead * 60000;
  for (const minutes of [0, 1, 2, 30, 61, 90]) {
    at(first + minutes * 60000, line("g1", good, "success", "10:00:01"), seen);
    assert.deepEqual([seen.get(LEASE).active, seen.get(LEASE).observed_at], [active, first], `${lead} min à frente, +${minutes}`);
  }
  at(finish + HOUR, line("g2", "subscriptions_active=0 subscription_expires=none ", "success", "10:30:00"), seen);
  assert.deepEqual([seen.get(LEASE).active, seen.get(LEASE).observed_at], [0, Date.UTC(2026, 11, 1, 10, 30)]);
}
for (const [stamp, active] of [["10:00:05.000", 1], ["10:00:05.123", 1], ["10:00:05.1", null], ["24:00:00", null]])
  assert.equal(once(line("b8", good, "success", stamp)).get(LEASE).active, active, stamp);
// Same finish time: the stored reading stays. An undated result seen again renews nothing.
const tie = once(line("c1", good, "success", "10:00:01"));
parse({ payload: line("c2", "subscriptions_active=0 subscription_expires=none ", "success", "10:00:01") }, tie);
assert.equal(tie.get(LEASE).active, 1);
const undated = once(line("d1", good, "success", "x"));
undated.delete(LEASE);
parse({ payload: line("d1", good, "success", "x") }, undated);
assert.ok(!undated.has(LEASE));
// A result seen before the flow knew the subscription gives the first reading, with its own time.
const early = once(line("e1", "subscriptions_active=0 subscription_expires=none "));
early.delete(LEASE);
assert.deepEqual([parse({ payload: line("e1", "subscriptions_active=0 subscription_expires=none ") }, early).result, early.get(LEASE)],
  [null, { observed_at: Date.UTC(2026, 11, 1, 10, 0, 1), active: 0, expires_at: null }]);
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
const settled = decide({ expires_at: expires });
assert.deepEqual([settled.payload.reason, settled.payload.persistent_notification_operation, settled.payload.mobile_notification],
  ["valid", "dismiss", false], "sem situação anterior, só limpa um aviso que tenha ficado aberto");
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
decide({ expires_at: expires });
assert.equal(decide({ expires_at: expires, observed_at: now - 36 * HOUR }), null);
assert.equal(decide({ expires_at: expires, observed_at: now - 37 * HOUR }).payload.reason, "unverified");
assert.equal(decide({ expires_at: now - HOUR }).payload.reason, "inactive", "venceu depois da leitura noturna");
store.clear();
assert.equal(decide({ expires_at: 9e15 }).payload.reason, "unverified", "vencimento que não é data não vale");
store.clear();
assert.equal(decide({ active: -1, expires_at: expires }).payload.reason, "unverified", "contagem negativa não vale");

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

// Losing the stored reading never resolves an open warning: it stays, silently, until a
// valid reading arrives, and turns into "unverified" after one window without any reading.
const near = now + 7 * DAY + HOUR;
for (const [report, reason] of [[{ expires_at: near }, "band_7"], [{ active: 0 }, "inactive"], [{ active: 2, expires_at: expires }, "multiple"], [{ active: null }, "unverified"]]) {
  store.clear();
  assert.equal(decide(report).payload.reason, reason);
  assert.equal(decide(null, now + HOUR), null, `${reason}: a perda da leitura não encerra o aviso`);
  assert.equal(decide(report, now + 2 * HOUR), null, `${reason}: a mesma situação não repete`);
  assert.equal(decide(null, now + 3 * HOUR), null);
  const later = decide(null, now + 40 * HOUR);
  if (reason === "unverified") assert.equal(later, null);
  else assert.deepEqual([later.payload.reason, later.payload.persistent_notification_operation], ["unverified", "create"]);
  const closed = decide({ expires_at: now + 90 * DAY }, now + 41 * HOUR);
  assert.deepEqual([closed.payload.reason, closed.payload.persistent_notification_operation], ["valid", "dismiss"]);
}
// A clock that goes back leaves the reading ahead of it: nothing is resolved, and the same
// situation is not pushed again once the clock is right.
for (const [report, reason] of [[{ expires_at: near }, "band_7"], [{ active: 0 }, "inactive"]]) {
  store.clear();
  const fixed = { observed_at: now - HOUR, ...report };
  assert.equal(decide(fixed).payload.reason, reason);
  assert.equal(decide(fixed, now - 60 * DAY), null, `${reason}: relógio atrasado não encerra`);
  assert.equal(decide(fixed, now + HOUR), null, `${reason}: relógio corrigido não repete`);
}
store.clear();
decide({ expires_at: expires });
const ahead = { expires_at: expires, observed_at: now + 30 * DAY };
assert.equal(decide(ahead, now + HOUR), null);
assert.equal(decide(ahead, now + 40 * HOUR).payload.reason, "unverified", "leitura à frente do relógio não vale para sempre");
// A broken waiting start is replaced instead of silencing the check.
const NOTICE = "persistent:eva_subscription_notice_v1";
for (const waiting of [now + 30 * DAY, "x", null, -1, 0]) {
  store.clear();
  store.set(NOTICE, { key: null, waiting_since: waiting, band: null });
  assert.equal(decide(null), null);
  assert.equal(decide(null, now + 37 * HOUR).payload.reason, "unverified");
}
// A new expiry inside the open band is announced again, once.
store.clear();
decide({ expires_at: near });
const redated = decide({ expires_at: near - 2 * DAY }, now + HOUR);
assert.deepEqual([redated.payload.reason, redated.payload.persistent_notification_operation, redated.payload.mobile_notification], ["band_7", "create", true]);
assert.match(redated.alert.title, /vence em 5 dias$/);
assert.equal(decide({ expires_at: near - 2 * DAY }, now + 2 * HOUR), null);
// Losing the last situation: silence while the reading is missing, then one dismiss without push.
for (const lost of [undefined, "x", { key: 7 }]) {
  store.clear();
  if (lost !== undefined) store.set(NOTICE, lost);
  assert.equal(decide(null), null);
  const cleared = decide({ expires_at: expires }, now + HOUR);
  assert.deepEqual([cleared.payload.persistent_notification_operation, cleared.payload.mobile_notification], ["dismiss", false]);
  assert.equal(decide({ expires_at: expires }, now + 2 * HOUR), null);
}

// TESTE buttons: same path, own memory, marked titles. A VPN TESTE decides nothing here.
const testStore = new Map();
const press = (id) => {
  const props = Object.fromEntries(byId.get(P + id).props.map((p) => [p.p, JSON.parse(p.v)]));
  assert.equal(props._ha_updates_test, true, id);
  assert.deepEqual(byId.get(P + id + "_out").links, [P + "test_in"]);
  return evaluate({ ...props, eva_lease_policy: policy }, testStore).result;
};
assert.equal(press("test_valid").payload.persistent_notification_operation, "dismiss");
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
