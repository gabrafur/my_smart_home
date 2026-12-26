// Translate the facts without changing the incident or delivery policy.
const alert = msg.alert;
if (!alert?.copy_kind || alert.translations?.en?.title) return msg;
const payload = msg.payload ?? {};
const reasonText = (reason) => reason ?? "not reported";
const where = " What to do: check the result in the atualizacoes_diarias tab.";
const hostStage = (f) => {
    const stage = { dietpi: "DietPi", "home-assistant-core": "Home Assistant Core", containers: "containers", "codex-cli": "Codex CLI" }[f.stage] ?? f.stage;
    const readiness = f.readiness?.startsWith("degraded:") ? `degraded (${f.readiness.slice(9)})` :
        ({ ok: "ready", unknown: "not confirmed" }[f.readiness] ?? "not reported");
    const outcome = f.status === "unavailable" ? "could not run" : "failed";
    const step = f.failureStage ? ` at “${f.failureStage}”` : "";
    const docker = f.stage === "containers" ?
        " A Docker recovery record can block the next update until the issue is resolved." : "";
    return ["critical", `Nightly updates: ${stage} failed`,
        `The ${stage} stage ${outcome}${step}. Reason: ${reasonText(f.reason)}. Core service readiness: ${readiness}.` + where + docker];
};
const softwareUpdate = (f, product, component, restored, effect) => {
    const uncertain = f.rollback === "unconfirmed";
    const recovery = uncertain ? ` The rollback could not be confirmed. ${effect}` :
        f.rollback === "verified" ? ` The previous version was restored and ${restored}.` : " No changes were made.";
    return [uncertain ? "critical" : "warning", uncertain ? `${product}: rollback unconfirmed` : `${product}: update failed`,
        `The nightly ${component} update did not finish. Reason: ${reasonText(f.reason)}.` + recovery + where];
};
const vpnExpiry = (f) => {
    const platform = { ios: "the iPhone or iPad", android: "the Android device", windows: "the Windows PC",
        macos: "the Mac", linux: "the Linux device", other: "a device" };
    const host = f.scope === "host";
    const device = host ? "the Raspberry Pi (home server)" :
        f.shared ? "a shared device owned by another account" : platform[f.platform] ?? platform.other;
    const left = f.expiresAt - f.now;
    const days = Math.floor(left / 86400000);
    const when = left <= 0 ? "expired" : days === 0 ? "expires today" :
        days === 1 ? "expires tomorrow" : `expires in ${days} days`;
    const date = new Date(f.expiresAt).toLocaleDateString("en-GB", { timeZone: "America/Sao_Paulo" });
    const effect = host ? "Expiry stops all remote access to the home, including the Home Assistant app, Eva and Claude." :
        "Expiry signs this device out of the VPN, so its Home Assistant app cannot connect away from home.";
    const fix = f.shared ? "The device owner must sign in again in Tailscale or disable key expiry in their account." :
        "In the Tailscale admin console, open Machines → ⋯ → Disable key expiry, or sign in again in the Tailscale app.";
    return [left <= 0 ? "critical" : "warning", `VPN: Tailscale key ${when}`,
        `The Tailscale key for ${device} ${when} (${date}). ${effect} What to do: ${fix}`];
};
const workerState = { aguardando: "waiting", executando: "running", sucesso: "successful",
    falha: "failing", ignorado: "skipped", parado: "stopped", "indisponível": "unavailable" };
const reviewReasons = {
    codex_auth_stale: "the scheduler's Codex sign-in expired",
    provider_usage_limit: "Codex credits ran out",
    agent_incomplete: "the agent returned without a completion receipt",
    timeout: "the run exceeded its time limit",
    process_failed: "the agent failed",
    process_start_failed: "the agent did not start",
    unapproved_paths: "the agent changed files outside the documentation",
    validation_failed: "validation rejected the changes",
    motivo_nao_informado: "no reason was reported"
};
const kiaReasons = {
    connect_timeout: "The audit source did not respond in time.",
    transport_timeout: "The audit communication timed out.",
    dns_resolution_failed: "The audit could not resolve a network name.",
    connection_failed: "The audit network connection failed.",
    tls_verification_failed: "TLS verification failed during the audit.",
    audit_failed_unclassified: "The worker reported no safe diagnostic reason.",
    invalid_request: "The request failed the worker's validation."
};
const templates = {
    host_update_stage: hostStage,
    codex_models_update: (f) => ["warning", "Codex: model lookup failed",
        `The nightly lookup of the newest Codex model in each category did not finish. Reason: ${reasonText(f.reason)}. The models in use are unchanged.` + where],
    eva_exposure_update: (f) => ["warning", "Eva: nightly access review failed",
        `The nightly review of which entities Eva can read did not finish. Reason: ${reasonText(f.reason)}. Eva's existing read access remains in place.` + where],
    tailscale_update: (f) => softwareUpdate(f, "Tailscale", f.version ? `Tailscale ${f.version}` : "Tailscale",
        "Tailscale is working again", "Remote access may be unavailable."),
    vault_update: (f) => softwareUpdate(f, "Raspberry Pi vault", "Bitwarden CLI and vault Node.js",
        "the vault returned to its previous state", "The vault may be unavailable to Eva and ChatGPT."),
    vpn_key_expiry: vpnExpiry,
    vpn_key_renewed: () => ["resolved", "VPN: Tailscale key renewed",
        "The key due to expire was renewed or its expiry was disabled."],
    weekly_docs_worker_unavailable: () => ["warning", "Documentation review: unavailable",
        `The weekly documentation review worker is ${workerState[payload.worker_state] ?? "in an unknown state"}.` +
        " This notice will clear automatically when the worker recovers."],
    weekly_docs_worker_recovery: () => ["resolved", "Documentation review: recovered",
        payload.resolution === "legacy_notification_migrated" ? "The legacy worker notice was closed." :
            `The weekly documentation review worker is back in the ${workerState[payload.worker_state] ?? "reported"} state.`],
    weekly_docs_review_run_failed: () => {
        const reason = payload.run_reason ?? "motivo_nao_informado";
        return ["warning", "Documentation review: run failed",
            `The weekly documentation review failed: ${reviewReasons[reason] ?? reason} (${reason}).` +
            " This notice will clear after a successful review."];
    },
    weekly_docs_review_run_recovery: () => ["resolved", "Documentation review: recovered",
        "A documentation review completed successfully."],
    kia_audit_failed: (f) => ["warning", "Vehicle integration: audit incomplete",
        `${kiaReasons[f.reason] ?? kiaReasons.audit_failed_unclassified} Worker result: ${f.status}.` +
        " The request will not be retried automatically. What to do: check the audit result before requesting another attempt."],
    kia_audit_completed: () => ["resolved", "Vehicle integration: audit completed",
        "A later audit completed. This closes the audit incident only."],
    coordinator_maintenance_unconfirmed: () => ["warning", "Coordinator: update unconfirmed",
        "The coordinator update could not be confirmed. The backup was preserved and the install requires new evidence for a retry." +
        " Where to look: the atualizacoes_diarias tab in Node-RED."],
    coordinator_maintenance_recovered: () => ["resolved", "Coordinator: maintenance resolved",
        "A later maintenance receipt closed the incident."]
};
if (!Object.hasOwn(templates, alert.copy_kind)) return msg;
const [severity, title, message] = templates[alert.copy_kind](alert.copy_facts ?? {});
const prefix = typeof alert.title === "string" && alert.title.startsWith("TESTE — ") ? "TESTE — " : "";
msg.alert = { ...alert, severity, translations: { ...alert.translations, en: { ...alert.translations?.en, title: prefix + title, message } } };
return msg;
