#!/usr/bin/env node
// Regression for the nightly Eva exposure stage in atualizacoes_diarias.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowsPath = path.resolve(process.argv[2] ?? path.join(here, "..", "flows.json"));
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const P = "daily_update_eva_exposure_";

function runner(id) {
  const node = byId.get(id);
  assert.ok(node, `${id} ausente`);
  const run = new Function("msg", "flow", "node", node.func);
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

// Wiring: schedule, test/production gate, host bridge commands and both dry-run exits.
assert.equal(byId.get(P + "daily").crontab, "50 06 * * *");
assert.equal(byId.get(P + "request_host").command, "/opt/request-host-update-stage.sh eva-exposure");
assert.equal(byId.get(P + "read_result").command, "/opt/read-host-update-stage-result.sh eva-exposure");
assert.deepEqual(byId.get(P + "route_test").wires, [[P + "request_test_out"], [P + "request_host"]]);
for (const id of ["request_test_out", "result_test_out"]) {
  assert.deepEqual(byId.get(P + id).links, ["daily_update_dry_run_in"]);
  assert.ok(byId.get("daily_update_dry_run_in").links.includes(P + id), `${id} fora do dry-run`);
}
for (const id of ["test_request", "test_success", "test_failure"]) {
  assert.equal(byId.get(P + id).props.find((p) => p.p === "_daily_update_test")?.v, "true", `${id} precisa ser TESTE`);
}
// No node in this routine calls a service, MQTT, HTTP or notification directly.
for (const node of flows.filter((n) => n.id.startsWith(P))) {
  assert.ok(!["api-call-service", "mqtt out", "http request", "ha-api"].includes(node.type), node.id);
  if (node.type === "exec") assert.match(node.command, /^\/opt\/(request|read)-host-update-stage(-result)?\.sh eva-exposure$/);
}
// The tab catch routes failures to the global observer.
assert.ok(flows.some((n) => n.z === "daily_host_updates_tab" && n.type === "catch"));

// Prepare keeps test and production apart.
const prepare = runner(P + "prepare");
assert.equal(prepare({ payload: { source: "schedule" } }, new Map()).result._daily_update_test, false);
assert.equal(prepare({ payload: { test_mode: true } }, new Map()).result._daily_update_test, true);

// Parse: success, dedupe, failure alert, test isolation.
const parse = runner(P + "parse_result");
const store = new Map();
const success = "host-update stage=eva-exposure status=success request_id=r1 started_at=2026-12-01T09:50:00Z finished_at=2026-12-01T09:50:05Z " +
  "stage=eva-exposure stage_exit=0 exposed=240 added=3 removed=1 excluded=510 changed=true rules=0123456789ab excluded_by_reason=presence:150 mode=production";
let out = parse({ payload: success }, store);
assert.equal(out.result, null);
assert.equal(out.status.text, "240 expostas (+3/-1)");
const saved = store.get("persistent:host_update_eva-exposure_last_result_v1");
assert.deepEqual([saved.exposed, saved.added, saved.removed, saved.changed], [240, 3, 1, true]);
out = parse({ payload: success }, store);
assert.equal(out.status, undefined, "mesmo resultado não é reprocessado");

const failure = "host-update stage=eva-exposure status=failed request_id=r2 exit_code=69 stage=eva-exposure stage_exit=69 exposed=unknown changed=false reason=home_assistant_unreachable mode=production";
out = parse({ payload: failure }, store);
assert.equal(out.errors.length, 1);
assert.match(out.errors[0], /stage=eva-exposure .* reason=home_assistant_unreachable/);
assert.equal(out.status.fill, "red");

const testStore = new Map();
out = parse({ payload: success.replace("r1", "t1"), _daily_update_test: true }, testStore);
assert.equal(out.result.payload.test_mode, true, "TESTE segue para o dry-run");
assert.equal(out.errors.length, 0);
assert.ok(testStore.has("memory:host_update_eva-exposure_last_result_v1__test"));
assert.ok(![...testStore.keys()].some((k) => k.startsWith("persistent:")), "TESTE não grava estado de produção");
out = parse({ payload: failure.replace("r2", "t2"), _daily_update_test: true }, testStore);
assert.equal(out.errors.length, 0, "falha de TESTE não alerta");

// An unrelated stage line is refused, never parsed as this stage.
out = parse({ payload: "host-update stage=codex-cli status=success request_id=x" }, new Map());
assert.equal(out.errors.length, 1);

console.log("Eva exposure flow contracts are valid");
