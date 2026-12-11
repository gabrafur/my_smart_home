import assert from "node:assert/strict";
import fs from "node:fs";

const code = fs.readFileSync(new URL("./functions/operational-notification-copy.js", import.meta.url), "utf8");
const translate = new Function("msg", code);
const now = Date.UTC(2026, 11, 11, 12);
const day = 86_400_000;
const cases = [
    ["host_update_stage", { stage: "containers", status: "unavailable", failureStage: "validation",
        reason: "unsupported_release", readiness: "degraded:mosquitto" }, {},
    "critical", /containers failed/, /could not run.+validation.+unsupported_release.+degraded \(mosquitto\).+Docker recovery/],
    ["codex_models_update", { reason: "catalog_unavailable" }, {},
        "warning", /Codex: model lookup failed/, /catalog_unavailable.+models in use are unchanged/],
    ["eva_exposure_update", { reason: "result_stale" }, {},
        "warning", /Eva: nightly access review failed/, /result_stale.+existing read access/],
    ["tailscale_update", { version: "1.30.0", reason: "backend_unreachable", rollback: "unconfirmed" }, {},
        "critical", /Tailscale: rollback unconfirmed/, /1\.30\.0.+backend_unreachable.+Remote access may be unavailable/],
    ["vault_update", { reason: "verification_failed", rollback: "verified" }, {},
        "warning", /Raspberry Pi vault: update failed/, /verification_failed.+previous version was restored/],
    ["vpn_key_expiry", { now, expiresAt: now + 14 * day, scope: "device", platform: "ios" }, {},
        "warning", /expires in 14 days/, /iPhone or iPad.+25\/12\/2026.+Disable key expiry/],
    ["vpn_key_expiry", { now, expiresAt: now - 1, scope: "host" }, {},
        "critical", /key expired/, /Raspberry Pi.+all remote access/],
    ["vpn_key_expiry", { now, expiresAt: now + day, scope: "device", platform: "other", shared: true }, {},
        "warning", /expires tomorrow/, /shared device owned by another account.+device owner must sign in/],
    ["vpn_key_renewed", {}, {}, "resolved", /key renewed/, /renewed or its expiry was disabled/],
    ["weekly_docs_worker_unavailable", {}, { worker_state: "indisponível" },
        "warning", /Documentation review: unavailable/, /worker is unavailable.+automatically/],
    ["weekly_docs_worker_recovery", {}, { worker_state: "aguardando" },
        "resolved", /Documentation review: recovered/, /back in the waiting state/],
    ["weekly_docs_worker_recovery", {}, { resolution: "legacy_notification_migrated" },
        "resolved", /Documentation review: recovered/, /legacy worker notice was closed/],
    ["weekly_docs_review_run_failed", {}, { run_reason: "codex_auth_stale" },
        "warning", /Documentation review: run failed/, /Codex sign-in expired \(codex_auth_stale\)/],
    ["weekly_docs_review_run_recovery", {}, {}, "resolved", /Documentation review: recovered/, /completed successfully/],
    ["kia_audit_failed", { reason: "connect_timeout", status: "failed" }, {},
        "warning", /Vehicle integration: audit incomplete/, /did not respond in time.+Worker result: failed/],
    ["kia_audit_completed", {}, {}, "resolved", /Vehicle integration: audit completed/, /closes the audit incident/],
    ["coordinator_maintenance_unconfirmed", {}, {}, "warning", /Coordinator: update unconfirmed/, /backup was preserved/],
    ["coordinator_maintenance_recovered", {}, {}, "resolved", /Coordinator: maintenance resolved/, /closed the incident/]
];
for (const [copy_kind, copy_facts, details, severity, title, message] of cases) {
    const payload = { ...details, incident_key: "stable-id", test_mode: true };
    const output = translate({ payload, alert: { title: "TESTE — Título original", message: "Corpo original", copy_kind, copy_facts } });
    assert.strictEqual(output.payload, payload, copy_kind);
    assert.equal(output.alert.title, "TESTE — Título original", copy_kind);
    assert.equal(output.alert.message, "Corpo original", copy_kind);
    assert.equal(output.alert.severity, severity, copy_kind);
    assert.match(output.alert.translations.en.title, /^TESTE — /, copy_kind);
    assert.match(output.alert.translations.en.title, title, copy_kind);
    assert.match(output.alert.translations.en.message, message, copy_kind);
}
const passthrough = { alert: { copy_kind: "vpn_key_renewed", translations: { en: { title: "Existing English" } } } };
assert.strictEqual(translate(passthrough), passthrough);
assert.equal(passthrough.alert.translations.en.title, "Existing English");
const foreign = { alert: { copy_kind: "foreign" } };
assert.deepEqual(translate(foreign), foreign);
console.log("Operational notices: all English catalog variants preserve Portuguese, TESTE and incident routing.");
