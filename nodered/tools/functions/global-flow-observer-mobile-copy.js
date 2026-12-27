// Short phone text (pt-BR and en) for notices whose full copy passes the phone limit.
// Home Assistant keeps the full copy, plus why a held push came late.
const LIMIT = 238;
const alert = msg.alert;
if (!alert?.message) return msg;
const payload = msg.payload ?? {};
const kind = payload.observer_kind;
const f = alert.copy_facts ?? {};
const domain = payload.integration_domain;
const name = { hacs: "HACS", homekit: "HomeKit", icloud: "iCloud", mqtt: "MQTT", ipp: "IPP", hp_printer: "HP Printer", tuya: "Tuya" }[domain] ??
    String(domain).split("_").filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
const minutes = f.minutes ?? Math.max(1, Math.round((Date.parse(payload.policy_decided_at) - Date.parse(payload.first_detected_at)) / 60000));
const elapsed = (locale) => new Intl.ListFormat(locale, { type: "conjunction" }).format(
    [["day", Math.floor(minutes / 1440)], ["hour", Math.floor(minutes / 60) % 24], ["minute", minutes % 60]]
        .filter(([, value]) => value > 0)
        .map(([unit, value]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value)));
const since = alert.audience_escalated_since;
const resultPt = " O que fazer: confira o resultado na aba atualizacoes_diarias do Node-RED.";
const resultEn = " What to do: check the result in the atualizacoes_diarias tab in Node-RED.";
const reasonPt = " Motivo: " + (f.reason ?? "não informado") + ".";
const reasonEn = " Reason: " + (f.reason ?? "not reported") + ".";
const rollback = { verified: [" A versão anterior voltou.", " The previous version was restored."],
    unconfirmed: [" A volta à versão anterior não foi confirmada.", " The rollback could not be confirmed."] }[f.rollback] ?? ["", ""];
const software = (pt, en) => () => [pt + " não terminou." + reasonPt + rollback[0] + resultPt, en + " did not finish." + reasonEn + rollback[1] + resultEn];
const stage = () => {
    const label = { dietpi: "DietPi", "home-assistant-core": "Core", containers: "Containers", "codex-cli": "Codex CLI" }[f.stage] ?? f.stage;
    const failed = f.status !== "unavailable";
    const step = f.failureStage ? [` no passo “${f.failureStage}”`, ` at step “${f.failureStage}”`] : ["", ""];
    const services = f.readiness?.startsWith("degraded:") ? [" Há serviço principal fora do ar.", " A core service is down."]
        : f.readiness === "unknown" ? [" Serviços principais não conferidos.", " Core services not checked."] : ["", ""];
    return [`A etapa ${label} ${failed ? "falhou" : "não rodou"}${step[0]}.${reasonPt}${services[0]}${resultPt}`,
        `The ${label} stage ${failed ? "failed" : "did not run"}${step[1]}.${reasonEn}${services[1]}${resultEn}`];
};
const classes = { "autenticação": "authentication error", timeout: "timeout", "interrupção": "interruption",
    "indisponibilidade": "unavailable dependency", "erro de execução": "execution error" };
const texts = {
    node_error: () => f.node && [`O nó “${f.node}” falhou: ${f.classification}.${since ? " A Eva já foi avisada." : ""} Onde olhar: aba “${f.flow}” do Node-RED.`,
        `The “${f.node}” node failed: ${classes[f.classification] ?? "error"}.${since ? " Eva already knows." : ""} Where to look: the “${f.flow}” tab in Node-RED.`],
    node_unavailable: () => f.kind === "home_assistant" ? ["Os fluxos ficaram sem conexão com o Home Assistant, e as automações podem ter parado. Este aviso só sai quando a conexão volta. O que fazer: confira se está tudo normal.",
        "The flows lost Home Assistant, and automations may have stopped. This push is sent only when the connection returns. What to do: check that everything is normal."] : null,
    integration_failure: () => domain === "smlight" && payload.integration_state === "setup_retry"
        ? [`O Home Assistant tenta conectar ao SMLIGHT há ${elapsed("pt-BR")}. O que fazer: se o coordenador foi desligado, religue. Se já está ligado, confira a rede e a integração SMLIGHT.`,
            `Home Assistant has been retrying SMLIGHT for ${elapsed("en")}. What to do: if the coordinator was switched off, turn it on. If it is on, check the network and the SMLIGHT integration.`]
        : ["ipp", "hp_printer"].includes(domain) && payload.integration_state === "setup_retry"
            ? [`O Home Assistant tenta conectar à impressora há ${elapsed("pt-BR")}. O que fazer: confira se ela está ligada e na rede.`,
                `Home Assistant has been trying to reach the printer for ${elapsed("en")}. What to do: check that it is on and connected to the network.`]
            : [`A integração ${name} está em ${payload.integration_state} há ${elapsed("pt-BR")}. O que fazer: abra Configurações → Dispositivos e serviços no Home Assistant e confira a integração.`,
                `The ${name} integration has been in ${payload.integration_state} for ${elapsed("en")}. What to do: open Settings → Devices & services in Home Assistant and check it.`],
    notification_hub_failure: () => payload.notification_channel === "mobile" && [`Um aviso de ${payload.notification_source} pode não ter chegado ao celular. O que fazer: veja os avisos no Home Assistant. Se repetir com internet estável, confira o aplicativo.`,
        `A notice from ${payload.notification_source} may not have reached the phone. What to do: check the notices in Home Assistant. If it repeats with stable internet, check the app.`],
    host_update_stage: stage,
    codex_models_update: software("A consulta noturna dos modelos do Codex", "The nightly Codex model lookup"),
    eva_exposure_update: software("A revisão noturna do que a Eva pode ler", "The nightly review of what Eva can read"),
    tailscale_update: software("A atualização noturna do Tailscale", "The nightly Tailscale update"),
    vault_update: software("A atualização noturna do cofre", "The nightly vault update")
};
const key = alert.copy_kind ?? kind;
const recovery = payload.persistent_notification_operation === "dismiss";
let short = !recovery && Object.hasOwn(texts, key) ? texts[key]() : null;
if (payload.owner_escalation === true) short = [
    `A Eva recebeu um incidente do servidor (${payload.host_role ?? "sem papel"}) e ele segue sem solução. O que fazer: peça à Eva para revisar os incidentes pendentes.`,
    `Eva received a server incident (${payload.host_role ?? "no role"}) and it is still open. What to do: ask Eva to review the pending incidents.`];
const { "pt-BR": pt, en } = alert.translations ?? {};
const note = !msg._maintenance_released ? null : msg._maintenance_morning
    ? [" Aviso retido durante a madrugada; a notificação no Home Assistant foi criada na hora da falha.",
        " The push was held overnight. The Home Assistant notice was created when the failure occurred."]
    : [" Aviso retido durante a manutenção noturna; a condição continuava ativa ao fim da janela.",
        " The push was held during overnight maintenance. The condition was still active when the window ended."];
const phone = (copy, full, text) => [...full].length <= LIMIT ? full : copy?.mobile_message ?? text ?? full;
const translations = { ...alert.translations, "pt-BR": { ...pt, mobile_message: phone(pt, alert.message, short?.[0]) } };
if (en?.message) translations.en = { ...en, message: en.message + (note?.[1] ?? ""), mobile_message: phone(en, en.message, short?.[1]) };
msg.alert = { ...alert, message: alert.message + (note?.[0] ?? ""), translations };
return msg;
