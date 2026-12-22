const TEST_MODE =
  msg._global_observer_test === true ||
  msg._global_observer_integration_test === true ||
  msg.payload?.test_mode === true;
const STATE_KEY = "global_flow_observer_integrations_v1" + (TEST_MODE ? "__test" : "");
const store = TEST_MODE ? [] : ["persistent"];
const proofKey = STATE_KEY + "_proof";
const setState = value => flow.set(STATE_KEY, value, ...store);

if (msg._global_observer_integration_reset === true) {
  if (!TEST_MODE) {
    node.error("INTEGRATION_MONITOR_RESET_REFUSED production_state", msg);
    return null;
  }
  setState({ version: 1, incidents: {}, last_scan_at: null });
  node.status({ fill: "blue", shape: "dot", text: "TESTE integrações resetado" });
  return null;
}

const policy = flow.get("global_observer_policy_v1", "persistent");
if (policy?.version !== 1 || policy?.complete !== true) {
  node.status({ fill: "yellow", shape: "ring", text: "aguardando política visual" });
  return null;
}

const snapshot = msg._integration_monitor_snapshot;
if (snapshot?.version !== 2 || !Array.isArray(snapshot.entries)) {
  node.error("INTEGRATION_MONITOR_INVALID_NORMALIZED_SNAPSHOT", msg);
  return null;
}

const clock = Number(msg.observer_now);
const now = TEST_MODE && Number.isFinite(clock) && clock > 0 ? clock : Date.now();
const confirmMs = Number(policy.status_confirm_seconds) * 1000;
const reminderMs = Number(policy.reminder_hours) * 60 * 60 * 1000;
if (
  !Number.isFinite(confirmMs) || confirmMs < 10000 ||
  !Number.isFinite(reminderMs) || reminderMs < 60 * 60 * 1000
) {
  node.error("INTEGRATION_MONITOR_INVALID_POLICY", msg);
  return null;
}

const current = new Set(snapshot.entries.map(entry => entry.entry_id));
const previous = flow.get(STATE_KEY, ...store);
const state = previous?.version === 1
  ? previous
  : { version: 1, incidents: {}, last_scan_at: null };
if (!state.incidents || typeof state.incidents !== "object") {
  state.incidents = {};
}

const minutes = new Intl.NumberFormat("pt-BR");
const safeIncident = (entryId) =>
  `config_entry_${entryId}`.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 120);
const knownDomainLabels = {
  hacs: "HACS",
  homekit: "HomeKit",
  icloud: "iCloud",
  mqtt: "MQTT",
  ipp: "IPP",
  tuya: "Tuya"
};
const domainLabel = (domain) => knownDomainLabels[domain] ?? domain
  .split("_")
  .filter(Boolean)
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join(" ");
const prefix = TEST_MODE ? "TESTE — " : "";
const output = [];
const testFlags = { _global_observer_test: TEST_MODE, _global_observer_integration_test: TEST_MODE };
const iso = time => new Date(time).toISOString();
const decidedAt = iso(now);
const recoveryMessage = (incident, resolution, mobileNotification) => ({
  ...testFlags,
  payload: {
    test_mode: TEST_MODE,
    observer_kind: "integration_recovery",
    first_detected_at: decidedAt, policy_decided_at: decidedAt,
    incident_key: safeIncident(incident.entry_id),
    integration_domain: incident.domain,
    persistent_incident_kind: "integration_failure",
    persistent_notification_operation: "dismiss",
    mobile_notification: mobileNotification,
    resolution
  },
  alert: {
    title: `${prefix}Integração ${domainLabel(incident.domain)} recuperada`,
    message:
      `A integração ${domainLabel(incident.domain)} voltou ao estado loaded. ` +
      "O incidente anterior foi encerrado."
  }
});

// Evidence may change while the snapshot travels between nodes.
function liveProof(entry) {
  const c = entry.coverage;
  if (!c) return;
  const b = TEST_MODE ? msg._test_bridge : global.get("zigbee_bridge_coverage_v1", "memoryOnly");
  const r = TEST_MODE ? msg._test_receipt : global.get("zigbee_mobile_receipt_v1", "memoryOnly");
  const id = TEST_MODE ? b?.entry : global.get("publicBindings")?.roles?.zigbee_bridge?.smlight_entry_id;
  const t = TEST_MODE ? now : Date.now();
  if (id === entry.entry_id && b?.entry === id && r?.entry === id &&
      b.id === r.id && b.since === r.since && b.issued === r.issued &&
      b.checked <= t && r.accepted <= t && snapshot.observed <= t &&
      t < Math.min(c.until, b.expires, b.reminder) &&
      c.proof === JSON.stringify([b.id, b.since, b.issued, r.accepted])) return c.proof;
}

for (const entry of snapshot.entries) {
  const incident = state.incidents[entry.entry_id];


  if (entry.disabled) {
    if (incident?.notified_at) {
      output.push(recoveryMessage(incident, "disabled", false));
    }
    delete state.incidents[entry.entry_id];
    continue;
  }

  if (entry.failing) {
    const optional = entry.optional;

    const active = incident ?? {
      entry_id: entry.entry_id,
      domain: entry.domain,
      first_seen_at: now,
      notified_at: null
    };
    const classificationChanged = active.notified_at !== null &&
      (active.availability_reason ?? null) !== entry.availability_reason;
    active.availability_reason = entry.availability_reason;
    active.domain = entry.domain;
    active.state = entry.state;
    active.last_seen_at = now;
    state.incidents[entry.entry_id] = active;

    const proof = liveProof(entry);
  const covered = Boolean(proof && entry.coverage.since <= active.first_seen_at);
    const uncovered = active.mobile_deferred === true && !covered;
    const confirmed = now - active.first_seen_at >= confirmMs;
    const reminderDue =
      uncovered || classificationChanged || active.notified_at === null ||
      now - active.notified_at >= reminderMs;
    if (!confirmed || !reminderDue) continue;

    const durationMinutes = Math.max(1, Math.round((now - active.first_seen_at) / 60000));
    const reminder = active.notified_at !== null && !uncovered;
    // Before mobile deferral existed, every notified SMLIGHT retry requested a push.
    if (entry.domain === "smlight" && active.notified_at != null &&
      active.mobile_deferred === undefined && active.mobile_requested === undefined) {
      active.mobile_requested = true;
    }
    active.mobile_deferred = covered;
    if (covered) flow.set(proofKey, proof, "memoryOnly");
    if (!covered && !optional) active.mobile_requested = true;
    active.notified_at = now;
    const label = domainLabel(entry.domain);
    const failureTitle = optional
      ? "Impressora IPP indisponível"
      : reminder
      ? `Falha persiste na integração ${label}`
      : `Falha na integração ${label}`;
    const coordinatorRetry = entry.domain === "smlight" && entry.state === "setup_retry";
    output.push({
      observer_alert: { audience: "owner" },
      ...testFlags,
      payload: {
        test_mode: TEST_MODE,
        observer_kind: optional ? "integration_optional_unavailable" : "integration_failure",
        persistent_incident_kind: "integration_failure",
        first_detected_at: iso(active.first_seen_at),
        policy_decided_at: decidedAt,
        incident_key: safeIncident(entry.entry_id),
        integration_domain: entry.domain,
        integration_state: entry.state,
        integration_reminder: reminder,
        availability_classification: optional
          ? "unknown" : "integration_failure",
        availability_reason: entry.availability_reason,
        persistent_notification_operation: "create",
        mobile_notification: !optional && !covered
      },
      alert: coordinatorRetry ? {
        title: prefix + "Zigbee: SMLIGHT aguardando conexão",
        message: `O Home Assistant tenta conectar ao SMLIGHT há ${minutes.format(durationMinutes)} min. Se este for o coordenador desligado, aguarde a religação. Se a falha persistir depois, confira a rede local e a integração SMLIGHT.`,
        severity: "critical",
        translations: { en: {
          title: prefix + "Zigbee: waiting for SMLIGHT",
          message: `Home Assistant has been retrying SMLIGHT for ${durationMinutes} min. If this is the coordinator that was switched off, wait until it is back on. If the issue persists, check the local network and the SMLIGHT integration.`
        } }
      } : {
        title: prefix + failureTitle,
        message: optional
          ? "Não foi possível comunicar com a impressora IPP. " +
           "Ela pode estar desligada; o Home Assistant continuará tentando conectar. " +
           "Se estiver ligada e você precisar usá-la, verifique a conexão de rede. " +
           `Estado de diagnóstico: ${entry.state}.`
          : `A integração ${label} permanece em ` +
          `${entry.state} há ${minutes.format(durationMinutes)} min. ` +
          "Abra Configurações → Dispositivos e serviços no Home Assistant " +
          "para consultar ou reautenticar a entrada."
      }
    });
    const detail = `domain=${entry.domain} state=${entry.state} reminder=${reminder}`;
    if (optional) node.log("HOME_ASSISTANT_OPTIONAL_DEVICE_UNAVAILABLE " + detail);
    else node.warn("HOME_ASSISTANT_INTEGRATION_FAILURE " + detail);
    continue;
  }

  if (entry.state === "loaded") {
    if (incident?.notified_at) {
      const proof = liveProof(entry);
      output.push(recoveryMessage(incident, "loaded", incident.availability_reason !== "optional_printer_unreachable" &&
        (!incident.mobile_deferred || incident.mobile_requested || !proof ||
        proof !== flow.get(proofKey, "memoryOnly"))));
      node.log("HOME_ASSISTANT_INTEGRATION_RECOVERED domain=" + incident.domain);
    }
    delete state.incidents[entry.entry_id];
  } else if (incident) {
    incident.last_seen_at = now;
    incident.transition_state = entry.state;
  }
}

for (const [entryId, incident] of Object.entries(state.incidents)) {
  if (current.has(entryId)) continue;
  if (incident.notified_at) {
    output.push(recoveryMessage(incident, "removed", false));
  }
  delete state.incidents[entryId];
}

state.optional_unavailable_entries = snapshot.optionalUnavailable;
state.last_scan_at = now;
state.active_entries = snapshot.activeEntries;
state.failing_entries = snapshot.failingEntries;
setState(state);
node.status(snapshot.status);

return output.length ? [output] : null;
