#!/usr/bin/env node
// Regression for the nightly Tailscale stage in atualizacoes_diarias (docs/VPN_HEALTH_NOTIFICATIONS.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const flowsPath = path.resolve(process.argv[2] ?? path.join(here, "..", "flows.json"));
const flows = JSON.parse(fs.readFileSync(flowsPath, "utf8"));
const byId = new Map(flows.map((node) => [node.id, node]));
const P = "daily_update_tailscale_";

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

// Wiring: own schedule, test/production gate, host bridge commands and both dry-run exits.
assert.equal(byId.get(P + "daily").crontab, "30 05 * * *");
assert.equal(byId.get(P + "request_host").command, "/opt/request-host-update-stage.sh tailscale");
assert.equal(byId.get(P + "read_result").command, "/opt/read-host-update-stage-result.sh tailscale");
assert.deepEqual(byId.get(P + "route_test").wires, [[P + "request_test_out"], [P + "request_host"]]);
for (const id of ["request_test_out", "result_test_out"]) {
  assert.deepEqual(byId.get(P + id).links, ["daily_update_dry_run_in"]);
  assert.ok(byId.get("daily_update_dry_run_in").links.includes(P + id), `${id} fora do dry-run`);
}
for (const id of ["test_request", "test_success", "test_failure"]) {
  assert.equal(byId.get(P + id).props.find((p) => p.p === "_daily_update_test")?.v, "true", `${id} precisa ser TESTE`);
}
// The stage is not chained: a Tailscale failure never holds backups or the other stages.
for (const node of flows.filter((n) => n.z === "daily_host_updates_tab" && !n.id.startsWith(P))) {
  for (const target of (node.wires ?? []).flat()) assert.ok(!target.startsWith(P), `${node.id} alimenta o Tailscale`);
}
// No node in this routine calls a service, MQTT, HTTP or notification directly.
for (const node of flows.filter((n) => n.id.startsWith(P))) {
  assert.ok(!["api-call-service", "mqtt out", "http request", "ha-api"].includes(node.type), node.id);
  if (node.type === "exec") assert.match(node.command, /^\/opt\/(request|read)-host-update-stage(-result)?\.sh tailscale$/);
}
assert.ok(flows.some((n) => n.z === "daily_host_updates_tab" && n.type === "catch"));

// Prepare keeps test and production apart.
const prepare = runner(P + "prepare");
assert.equal(prepare({ payload: { source: "schedule" } }, new Map()).result._daily_update_test, false);
assert.equal(prepare({ payload: { test_mode: true } }, new Map()).result._daily_update_test, true);
assert.equal(prepare({ payload: { source: "schedule" } }, new Map()).result.payload.stage, "tailscale");

// Parse: update, already current, dedupe, deferral, failure with verified or unconfirmed rollback.
const parse = runner(P + "parse_result");
const store = new Map();
const updated = "host-update stage=tailscale status=success request_id=r1 started_at=2026-12-04T08:30:00Z finished_at=2026-12-04T08:31:10Z " +
  "stage=tailscale stage_exit=0 tailscale=updated from=1.104.7 to=1.106.3 backend=running serve=preserved rollback=not_required reason=none mode=production";
let out = parse({ payload: updated }, store);
assert.equal(out.result, null);
assert.equal(out.errors.length, 0);
assert.equal(out.status.text, "Tailscale 1.104.7 → 1.106.3");
const saved = store.get("persistent:host_update_tailscale_last_result_v1");
assert.deepEqual([saved.outcome, saved.from, saved.to, saved.backend, saved.serve, saved.rollback], ["updated", "1.104.7", "1.106.3", "running", "preserved", "not_required"]);
out = parse({ payload: updated }, store);
assert.equal(out.status, undefined, "mesmo resultado não é reprocessado");

const current = updated.replace("r1", "r4").replace("tailscale=updated from=1.104.7 to=1.106.3", "tailscale=current from=1.106.3 to=1.106.3").replace("serve=preserved", "serve=unchanged");
out = parse({ payload: current }, store);
assert.equal(out.errors.length, 0, "versão atual é silenciosa");
assert.equal(out.status.text, "Tailscale 1.106.3 atual");

out = parse({ payload: "host-update stage=tailscale status=deferred request_id=r5 started_at=x finished_at=y" }, store);
assert.equal(out.errors.length, 0, "adiamento é esperado");
assert.equal(out.status.fill, "yellow");

const failure = "host-update stage=tailscale status=failed request_id=r2 exit_code=70 stage=tailscale stage_exit=70 tailscale=failed from=1.104.7 to=1.106.3 backend=running serve=preserved rollback=verified reason=backend_stopped mode=production";
out = parse({ payload: failure }, store);
assert.equal(out.errors.length, 1);
assert.match(out.errors[0], /stage=tailscale .* reason=backend_stopped rollback=verified/);
assert.equal(out.status.fill, "red");
const alert = parse({ payload: failure.replace("r2", "r3").replace("rollback=verified", "rollback=unconfirmed").replace("stage_exit=70", "stage_exit=71") }, store);
assert.match(alert.errors[0], /rollback=unconfirmed/);

const testStore = new Map();
out = parse({ payload: updated.replace("r1", "t1"), _daily_update_test: true }, testStore);
assert.equal(out.result.payload.test_mode, true, "TESTE segue para o dry-run");
assert.equal(out.errors.length, 0);
assert.ok(testStore.has("memory:host_update_tailscale_last_result_v1__test"));
assert.ok(![...testStore.keys()].some((k) => k.startsWith("persistent:")), "TESTE não grava estado de produção");
out = parse({ payload: failure.replace("r2", "t2"), _daily_update_test: true }, testStore);
assert.equal(out.errors.length, 0, "falha de TESTE não alerta");

// A peer address or host name in the line never reaches the stored result.
out = parse({ payload: updated.replace("r1", "r9").replace("reason=none", "reason=none 100.64.0.1 private-host") }, new Map([["x", 1]]));
assert.doesNotMatch(JSON.stringify(out.result ?? {}), /100\.64|private-host/);
// An unrelated stage line is refused, never parsed as this stage.
out = parse({ payload: "host-update stage=codex-cli status=success request_id=x" }, new Map());
assert.equal(out.errors.length, 1);

console.log("Tailscale update flow contracts are valid");
