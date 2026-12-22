#!/usr/bin/env node
// System disk stall alert (SD card or USB SSD): two slow guardian readings create, three normal ones dismiss.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowPath = process.env.SD_ALERT_FLOWS ?? path.resolve(here, "..", "flows.json");
const flows = JSON.parse(fs.readFileSync(flowPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const TAB = "sd_card_alert_tab";

assert.equal(byId.get(TAB)?.label, "alerta_cartao_sd");
assert.equal(byId.get("sd_card_alert_tick").repeat, "30");
assert.equal(byId.get("sd_card_alert_read").command, "/opt/read-host-memory-guardian-result.sh");
assert.deepEqual(byId.get("sd_card_alert_read").wires, [["sd_card_alert_evaluate"], [], []]);
assert.deepEqual(byId.get("sd_card_alert_hub_call").links, ["notification_hub_persistent_in"]);
assert.deepEqual(byId.get("sd_card_alert_evaluate").wires, [["sd_card_alert_notification_catalog"]]);
assert.deepEqual(byId.get("sd_card_alert_notification_catalog").wires, [["sd_card_alert_hub_call"]]);
assert.deepEqual(byId.get("sd_card_alert_mode").wires, [["sd_card_alert_dry_run_terminal"], ["sd_card_alert_result"]]);
for (const node of flows.filter((entry) => entry.z === TAB && entry.type !== "group")) {
  assert.ok(node.g, `nó fora de grupo: ${node.id}`);
}

const plain = (value) => value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
const makeFlow = () => {
  const stores = { memory: new Map(), memoryOnly: new Map(), persistent: new Map() };
  return {
    stores,
    get: (key, store = "memory") => stores[store].get(key),
    set: (key, value, store = "memory") => { if (value === undefined) stores[store].delete(key); else stores[store].set(key, value); },
  };
};
const runNode = (code, msg, flow = makeFlow()) => {
  const status = [];
  const warnings = [];
  const result = vm.runInNewContext(`(function(){${code}\n})()`, {
    msg, flow, Math, Number, Date, node: { status: (value) => status.push(value), warn: (value) => warnings.push(value) },
  });
  return { result: plain(result), status: plain(status), warnings: plain(warnings) };
};
const evaluate = byId.get("sd_card_alert_evaluate").func;
const catalog = byId.get("sd_card_alert_notification_catalog").func;
const run = (code, msg, flow) => {
  const outcome = runNode(code, msg, flow);
  if (code === evaluate && outcome.result) outcome.result = runNode(catalog, outcome.result, flow).result;
  return outcome;
};
let minute = 0;
const reading = (writeMs, blocked) => {
  minute += 1;
  return `host-memory-guardian status=healthy available_mib=4000 sd_read_ms=1 sd_write_ms=${writeMs} sd_busy_percent=50 blocked_tasks=${blocked} storage_device=sda storage_kind=usb request_id=r${minute} checked_at=2026-11-23T10:${String(minute).padStart(2, "0")}:00Z`;
};

// Production: isolated spikes (seen several times per hour) never alert.
const flow = makeFlow();
const step = (writeMs, blocked, extra = {}) => run(evaluate, { payload: reading(writeMs, blocked), ...extra }, flow);
for (const [writeMs, blocked] of [[1585, 0], [9, 0], [61, 8], [74, 1], [1245, 0], [10, 0]]) {
  assert.equal(step(writeMs, blocked).result, null, `pico isolado ${writeMs}/${blocked} não avisa`);
}
assert.equal(step(900, 0).result, null);
const created = step(40, 9).result;
assert.equal(created.notification.operation, "create");
assert.deepEqual(created.notification, {
  source: "alerta_cartao_sd", operation: "create", delivery: "queued",
  notification_id: "raspberry_pi_cartao_sd_lento", test_mode: false, title: "Disco do sistema do Raspberry Pi lento",
  severity: "warning", translations: { en: { title: "Raspberry Pi: system disk slow", message: created.notification.translations.en.message } },
});
assert.match(created.notification.translations.en.message, /SSD USB sda.*900 ms, 9 tasks/);
assert.match(created.payload, /^O disco do sistema \(SSD USB sda\) respondeu devagar em 2 leituras seguidas/);
assert.match(created.payload, /até 900 ms, 9 processo\(s\)/);
assert.match(created.payload, /confira o cabo e o case USB do SSD/);
assert.doesNotMatch(created.payload, /cartão SD|migrar/, "aviso do SSD não fala do cartão");
assert.match(created.payload, /some sozinho depois de 3 leituras normais/);
assert.equal(flow.stores.persistent.get("sd_card_alert_state_v1").active, true);
assert.equal(step(2000, 0).result, null, "aviso ativo não se repete");
assert.equal(step(10, 0).result, null);
assert.equal(step(10, 0).result, null);
assert.equal(step(3000, 0).result, null, "pico durante a recuperação zera a contagem normal");
assert.equal(step(10, 0).result, null);
assert.equal(step(10, 0).result, null);
const dismissed = step(10, 0).result;
assert.equal(dismissed.notification.operation, "dismiss");
assert.equal(dismissed.payload, "");
assert.equal(flow.stores.persistent.get("sd_card_alert_state_v1").active, false);

// The same reading is evaluated once; unknown metrics and invalid lines change nothing.
const repeated = reading(2000, 0);
assert.equal(run(evaluate, { payload: repeated }, flow).result, null);
const before = plain(flow.stores.persistent.get("sd_card_alert_state_v1"));
assert.equal(run(evaluate, { payload: repeated }, flow).result, null);
assert.deepEqual(plain(flow.stores.persistent.get("sd_card_alert_state_v1")), before, "leitura repetida não conta duas vezes");
assert.equal(step("unknown", "unknown").result, null);
assert.equal(flow.stores.persistent.get("sd_card_alert_state_v1").slow, 1, "unknown não zera nem soma");
const invalid = run(evaluate, { payload: "lixo sd_write_ms=9000" }, flow);
assert.equal(invalid.result, null);
assert.equal(invalid.status.at(-1).text, "sem leitura do guardião");
assert.equal(run(evaluate, {}, flow).result, null);

// 05/12/2026 replay: the guardian had no reading for 4 min (SD stall) and came back with a 1352 ms write.
// One slow reading right after the gap is the stall itself and alerts at once, with its own wording.
const stallReading = (time, writeMs, blocked) => `host-memory-guardian status=healthy available_mib=4617 sd_read_ms=11 sd_write_ms=${writeMs} sd_busy_percent=13 blocked_tasks=${blocked} request_id=s${time} checked_at=2026-12-05T08:${time}Z`;
const stallFlow = makeFlow();
const stallStep = (time, writeMs, blocked) => run(evaluate, { payload: stallReading(time, writeMs, blocked) }, stallFlow).result;
assert.equal(stallStep("00:01", 157, 0), null);
const stalled = stallStep("04:02", 1352, 0);
assert.equal(stalled?.notification.operation, "create", "leitura lenta depois do buraco avisa na hora");
// Lines without storage_device are from the guardian before 10/12/2026, which measured the SD card.
assert.match(stalled.payload, /^O disco do sistema \(cartão SD mmcblk0\) travou: o guardião ficou 4 minutos sem conseguir medir e voltou com o disco lento \(escrita média de até 1352 ms/);
assert.doesNotMatch(stalled.payload, /memória/i, "aviso do SD não fala de memória");
// A gap followed by a normal reading is not an SD verdict.
const quietFlow = makeFlow();
run(evaluate, { payload: stallReading("00:01", 9, 0) }, quietFlow);
assert.equal(run(evaluate, { payload: stallReading("06:01", 12, 0) }, quietFlow).result, null);
assert.equal(quietFlow.stores.persistent.get("sd_card_alert_state_v1").slow, 0);
// After a Node-RED restart the runtime did not see the previous reading: the gap is the restart, not a stall.
const restarted = makeFlow();
run(evaluate, { payload: stallReading("00:01", 9, 0) }, restarted);
restarted.stores.memoryOnly.clear();
assert.equal(run(evaluate, { payload: stallReading("05:01", 1500, 0) }, restarted).result, null, "restart não vira trava do SD");
assert.equal(restarted.stores.persistent.get("sd_card_alert_state_v1").slow, 1);

// Rollback to the SD card: the same notice names the card and advises going back to the SSD.
const rollbackFlow = makeFlow();
const sdLine = (n, writeMs) => `host-memory-guardian status=healthy sd_write_ms=${writeMs} blocked_tasks=0 storage_device=mmcblk0 storage_kind=sd_card checked_at=2026-12-11T10:0${n}:00Z`;
run(evaluate, { payload: sdLine(1, 900) }, rollbackFlow);
const sdCreated = run(evaluate, { payload: sdLine(2, 950) }, rollbackFlow).result;
assert.equal(sdCreated.notification.notification_id, "raspberry_pi_cartao_sd_lento");
assert.match(sdCreated.payload, /^O disco do sistema \(cartão SD mmcblk0\) respondeu devagar/);
assert.match(sdCreated.payload, /voltar a rodar o sistema pelo SSD/);
// The cutover changes the disk while the notice is active: it keeps one notice and closes after three normal SSD readings.
const cutover = (n, writeMs) => `host-memory-guardian status=healthy sd_write_ms=${writeMs} blocked_tasks=0 storage_device=sda storage_kind=usb checked_at=2026-12-11T10:1${n}:00Z`;
// 10/12/2026: the first reading after the reboot has no write average yet. A missing latency is not
// evidence of health: the partial reading neither counts as normal nor resets anything.
const partial = run(evaluate, { payload: cutover(0, "unknown") }, rollbackFlow);
assert.equal(partial.result, null);
assert.equal(partial.status.at(-1).text, "SSD USB sda · leitura parcial, sem contar como normal");
assert.equal(rollbackFlow.stores.persistent.get("sd_card_alert_state_v1").normal, 0, "leitura parcial não soma recuperação");
assert.equal(rollbackFlow.stores.persistent.get("sd_card_alert_state_v1").previous_disk_id, "sd_card:mmcblk0");
assert.equal(run(evaluate, { payload: cutover(1, 5) }, rollbackFlow).result, null);
assert.equal(run(evaluate, { payload: cutover(2, 4) }, rollbackFlow).result, null);
assert.equal(run(evaluate, { payload: cutover(3, 6) }, rollbackFlow).result.notification.operation, "dismiss",
  "três leituras completas do disco novo removem o aviso");
assert.equal(run(evaluate, { payload: cutover(4, 6) }, rollbackFlow).result, null, "recuperação fecha uma vez só");
assert.equal(rollbackFlow.stores.persistent.get("sd_card_alert_state_v1").disk, undefined, "recuperação limpa o disco do incidente");

// Slow readings of different disks never add up: one slow SD reading plus one slow SSD reading is
// not "two in a row"; a slow partial reading (blocked tasks without latency) still counts as slow.
const crossFlow = makeFlow();
const line = (n, device, kind, writeMs, blocked) => `host-memory-guardian status=healthy sd_write_ms=${writeMs} blocked_tasks=${blocked} storage_device=${device} storage_kind=${kind} checked_at=2026-12-12T10:0${n}:00Z`;
assert.equal(run(evaluate, { payload: line(1, "mmcblk0", "sd_card", 900, 0) }, crossFlow).result, null);
assert.equal(run(evaluate, { payload: line(2, "sda", "usb", 900, 0) }, crossFlow).result, null, "lentidão não cruza mídias");
assert.equal(crossFlow.stores.persistent.get("sd_card_alert_state_v1").slow, 1);
const crossCreated = run(evaluate, { payload: line(3, "sda", "usb", "unknown", 9) }, crossFlow).result;
assert.equal(crossCreated?.notification.operation, "create", "duas leituras lentas do mesmo disco avisam");
assert.match(crossCreated.payload, /SSD USB sda/);

// 10/12/2026: the silence before a disk change belongs to the old disk. The same runtime sees the SD
// card, more than three minutes without readings, then a slow first SSD reading: no stall, one slow reading.
const swapFlow = makeFlow();
const swapLine = (time, device, kind, writeMs, blocked, baseline) => `host-memory-guardian status=healthy sd_write_ms=${writeMs} blocked_tasks=${blocked} storage_device=${device} storage_kind=${kind}` +
  (baseline ? ` storage_baseline=${baseline}` : "") + ` checked_at=2026-12-13T10:${time}Z`;
assert.equal(run(evaluate, { payload: swapLine("00:00", "mmcblk0", "sd_card", 9, 0, "continuous") }, swapFlow).result, null);
assert.equal(run(evaluate, { payload: swapLine("05:00", "sda", "usb", 900, 0, "continuous") }, swapFlow).result, null,
  "intervalo anterior à troca não vira travamento do disco novo");
assert.equal(swapFlow.stores.persistent.get("sd_card_alert_state_v1").slow, 1);
// Same disk, but the guardian's baseline is not continuous (reboot, media change, gap, reset): no stall.
for (const baseline of ["boot_changed", "media_changed", "gap", "counter_reset", "first_sample"]) {
  const quiet = makeFlow();
  run(evaluate, { payload: swapLine("00:00", "sda", "usb", 9, 0, "continuous") }, quiet);
  const outcome = run(evaluate, { payload: swapLine("04:00", "sda", "usb", "unknown", 9, baseline) }, quiet);
  assert.equal(outcome.result, null, `${baseline} depois do buraco não é travamento`);
  assert.equal(quiet.stores.persistent.get("sd_card_alert_state_v1").slow, 1);
}
// A partial reading names the guardian's cause and does not count as normal.
const causeFlow = makeFlow();
const causePartial = run(evaluate, { payload: swapLine("00:00", "sda", "usb", "unknown", 0, "boot_changed") }, causeFlow);
assert.equal(causePartial.status.at(-1).text, "SSD USB sda · leitura parcial (novo boot), sem contar como normal");
const causeEmpty = run(evaluate, { payload: swapLine("01:00", "sda", "usb", "unknown", "unknown", "first_sample") }, causeFlow);
assert.equal(causeEmpty.status.at(-1).text, "métricas do disco indisponíveis: primeira amostra");
// With a continuous baseline the 05/12 stall still alerts at once.
const realStall = makeFlow();
run(evaluate, { payload: swapLine("00:00", "sda", "usb", 9, 0, "continuous") }, realStall);
assert.equal(run(evaluate, { payload: swapLine("04:30", "sda", "usb", 1500, 0, "continuous") }, realStall).result?.notification.operation,
  "create", "travamento real do mesmo disco continua avisando");

// An unidentified disk shows its concrete cause in the node status and never alerts.
const unknownFlow = makeFlow();
const unknownLine = (n) => `host-memory-guardian status=healthy sd_write_ms=unknown blocked_tasks=unknown storage_device=unknown storage_kind=unknown storage_error=root_block_device_unresolved checked_at=2026-12-11T11:0${n}:00Z`;
for (const n of [1, 2, 3]) {
  const outcome = run(evaluate, { payload: unknownLine(n) }, unknownFlow);
  assert.equal(outcome.result, null);
  assert.equal(outcome.status.at(-1).text, "métricas do disco indisponíveis: root_block_device_unresolved");
}

// TESTE uses its own memory-only state and reaches the hub with test_mode.
const testFlow = makeFlow();
testFlow.set("sd_card_alert_state_v1", { version: 1, active: true, slow: 5, normal: 0 }, "persistent");
const test = (writeMs, blocked) => run(evaluate, { payload: reading(writeMs, blocked), test_mode: true }, testFlow);
assert.equal(test(1500, 8).result, null);
const testCreated = test(1500, 8).result;
assert.equal(testCreated.notification.test_mode, true);
assert.equal(testCreated._sd_card_alert.test_mode, true);
assert.equal(testFlow.stores.persistent.get("sd_card_alert_state_v1").slow, 5, "TESTE não toca o estado real");
const reset = run(evaluate, { test_mode: true, sd_card_alert_reset: true }, testFlow);
assert.equal(reset.result, null);
assert.equal(testFlow.get("sd_card_alert_state_v1__test"), undefined);
assert.equal(run(evaluate, { sd_card_alert_reset: true, payload: reading(10, 0) }, testFlow).result, null, "reset só vale em TESTE");
assert.ok(testFlow.stores.persistent.get("sd_card_alert_state_v1"), "produção não é zerada pelo reset");

// The manual test injects are TESTE, and their JSONata lines are slow and normal readings.
for (const id of ["sd_card_alert_test_reset", "sd_card_alert_test_slow", "sd_card_alert_test_normal", "sd_card_alert_test_unidentified"]) {
  assert.ok(byId.get(id).props.some((prop) => prop.p === "test_mode" && prop.v === "true" && prop.vt === "bool"), `${id} sem test_mode`);
}
assert.match(byId.get("sd_card_alert_test_slow").props.find((prop) => prop.p === "payload").v, /sd_write_ms=1500 .*blocked_tasks=8 checked_at=" & \$now\(\)$/);
assert.match(byId.get("sd_card_alert_test_normal").props.find((prop) => prop.p === "payload").v, /sd_write_ms=10 .*blocked_tasks=0 checked_at=" & \$now\(\)$/);
assert.match(byId.get("sd_card_alert_test_slow").props.find((prop) => prop.p === "payload").v, /storage_device=sda storage_kind=usb /);
assert.match(byId.get("sd_card_alert_test_unidentified").props.find((prop) => prop.p === "payload").v, /storage_error=root_block_device_unresolved /);

const result = byId.get("sd_card_alert_result").func;
const ok = run(result, { _sd_card_alert: { operation: "create" }, notification_delivery: { status: "accepted" } });
assert.equal(ok.status[0].fill, "green");
assert.equal(ok.warnings.length, 0);
const failed = run(result, { _sd_card_alert: { operation: "dismiss" }, notification_delivery: { status: "failed" } });
assert.equal(failed.status[0].fill, "red");
assert.equal(failed.warnings.length, 1);
const dryRun = run(byId.get("sd_card_alert_dry_run_terminal").func, { _sd_card_alert: { operation: "create", test_mode: true }, notification_delivery: { status: "simulated" } });
assert.equal(dryRun.result, null);
assert.equal(dryRun.status[0].fill, "blue");

// The generator converges and reproduces the persisted tab.
const temporary = path.join(os.tmpdir(), `node-red-sd-alert-${process.pid}.json`);
const repeatedOutput = path.join(os.tmpdir(), `node-red-sd-alert-repeated-${process.pid}.json`);
for (const [input, output] of [[flowPath, temporary], [temporary, repeatedOutput]]) {
  const generated = spawnSync(process.execPath, [path.join(here, "install-sd-card-alert-flow.mjs"), input, output], { encoding: "utf8" });
  if (generated.status !== 0) throw new Error(generated.stderr || generated.stdout || "gerador falhou");
}
const digest = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
assert.equal(digest(temporary), digest(repeatedOutput), "gerador do alerta do SD não converge");
const tabNodes = (file) => JSON.parse(fs.readFileSync(file, "utf8"))
  .filter((node) => node.id === TAB || node.id.startsWith("sd_card_alert_"))
  .map((node) => { const copy = { ...node }; delete copy.x; delete copy.y; delete copy.w; delete copy.h; return copy; })
  .sort((left, right) => left.id.localeCompare(right.id));
assert.deepEqual(tabNodes(temporary), tabNodes(flowPath), "flows.json difere do gerador do alerta do SD");
fs.unlinkSync(temporary);
fs.unlinkSync(repeatedOutput);

console.log("SD card alert flow tests passed.");
