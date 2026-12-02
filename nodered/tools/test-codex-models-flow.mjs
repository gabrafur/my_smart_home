#!/usr/bin/env node
// Regression for the nightly Codex models stage in atualizacoes_diarias.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowsPath = path.resolve(process.argv[2] ?? path.join(here, "..", "flows.json"));
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const P = "daily_update_codex_models_";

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
assert.equal(byId.get(P + "daily").crontab, "55 06 * * *");
assert.equal(byId.get(P + "request_host").command, "/opt/request-host-update-stage.sh codex-models");
assert.equal(byId.get(P + "read_result").command, "/opt/read-host-update-stage-result.sh codex-models");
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
  if (node.type === "exec") assert.match(node.command, /^\/opt\/(request|read)-host-update-stage(-result)?\.sh codex-models$/);
}
// The tab catch routes failures to the global observer.
assert.ok(flows.some((n) => n.z === "daily_host_updates_tab" && n.type === "catch"));

// Prepare keeps test and production apart.
const prepare = runner(P + "prepare");
assert.equal(prepare({ payload: { source: "schedule" } }, new Map()).result._daily_update_test, false);
assert.equal(prepare({ payload: { test_mode: true } }, new Map()).result._daily_update_test, true);

// Parse: success, dedupe, expected busy wait, failure alert, test isolation.
const parse = runner(P + "parse_result");
const store = new Map();
const success = "host-update stage=codex-models status=success request_id=r1 started_at=2026-12-03T09:55:00Z finished_at=2026-12-03T09:55:02Z " +
  "stage=codex-models stage_exit=0 astra=gpt-6.2-astra luna=gpt-6-luna sol=gpt-6.2-sol terra=gpt-6.1-terra config=config_current maintenance=updated maintenance_model=gpt-6.2-sol reason=none mode=production";
let out = parse({ payload: success }, store);
assert.equal(out.result, null);
assert.equal(out.status.text, "Sol gpt-6.2-sol · manutenção → gpt-6.2-sol");
const saved = store.get("persistent:host_update_codex-models_last_result_v1");
assert.deepEqual(saved.newest, { luna: "gpt-6-luna", terra: "gpt-6.1-terra", sol: "gpt-6.2-sol", astra: "gpt-6.2-astra" });
assert.deepEqual([saved.config, saved.maintenance, saved.maintenance_model], ["config_current", "updated", "gpt-6.2-sol"]);
out = parse({ payload: success }, store);
assert.equal(out.status, undefined, "mesmo resultado não é reprocessado");

const busy = success.replace("r1", "r3").replace("maintenance=updated maintenance_model=gpt-6.2-sol reason=none", "maintenance=refused maintenance_model=unknown reason=coordinator_busy");
out = parse({ payload: busy }, store);
assert.equal(out.errors.length, 0, "manutenção ocupada é estado esperado");
assert.equal(out.status.fill, "yellow");

const failure = "host-update stage=codex-models status=failed request_id=r2 exit_code=69 stage=codex-models stage_exit=69 reason=catalog_unavailable mode=production";
out = parse({ payload: failure }, store);
assert.equal(out.errors.length, 1);
assert.match(out.errors[0], /stage=codex-models .* reason=catalog_unavailable/);
assert.equal(out.status.fill, "red");

const testStore = new Map();
out = parse({ payload: success.replace("r1", "t1"), _daily_update_test: true }, testStore);
assert.equal(out.result.payload.test_mode, true, "TESTE segue para o dry-run");
assert.equal(out.errors.length, 0);
assert.ok(testStore.has("memory:host_update_codex-models_last_result_v1__test"));
assert.ok(![...testStore.keys()].some((k) => k.startsWith("persistent:")), "TESTE não grava estado de produção");
out = parse({ payload: failure.replace("r2", "t2"), _daily_update_test: true }, testStore);
assert.equal(out.errors.length, 0, "falha de TESTE não alerta");

// An unrelated stage line is refused, never parsed as this stage.
out = parse({ payload: "host-update stage=codex-cli status=success request_id=x" }, new Map());
assert.equal(out.errors.length, 1);

console.log("Codex models flow contracts are valid");
