// Owner policy (23/11/2026): the SD card stalls of 22/11 froze the house for
// minutes. Alert when the guardian sees slow writes or tasks blocked on disk in
// two consecutive readings, and remove the alert after three normal readings.
const WRITE_MS_LIMIT = 500;
const BLOCKED_LIMIT = 5;
const RAISE_AFTER = 2;
const CLEAR_AFTER = 3;
// 05/12/2026: the guardian measures the SD card, so a stall first shows as missing readings. A slow reading
// right after a gap longer than this, seen by the same Node-RED runtime, is the stall itself: alert at once.
const STALL_GAP_SECONDS = 180;
// 10/12/2026: the system moved to a USB SSD and a rollback boots the SD card again. The guardian
// measures the disk of the running root and names it (storage_device, storage_kind); the sd_* field
// names, this notification id, the state key and the source stay as they were for dedupe and history.
const NOTIFICATION_ID = "raspberry_pi_cartao_sd_lento";
const MEDIA = { sd_card: "cartão SD", usb: "SSD USB", nvme: "SSD NVMe", other: "disco" };
const ADVICE = {
    sd_card: "Se isso se repetir, é sinal para voltar a rodar o sistema pelo SSD.",
    usb: "Se isso se repetir, confira o cabo e o case USB do SSD, a fonte e os erros de disco no diagnóstico do servidor.",
};
const testMode = msg.test_mode === true;
const key = testMode ? "sd_card_alert_state_v1__test" : "sd_card_alert_state_v1";
const load = () => (testMode ? flow.get(key) : flow.get(key, "persistent"));
const save = (value) => (testMode ? flow.set(key, value) : flow.set(key, value, "persistent"));

if (testMode && msg.sd_card_alert_reset === true) {
    save(undefined);
    node.status({ fill: "blue", shape: "dot", text: "TESTE: estado zerado" });
    return null;
}
const raw = typeof msg.payload === "string" ? msg.payload.replace(/[\r\n]+/g, " ").trim().slice(0, 800) : "";
const field = (name) => raw.match(new RegExp("(?:^| )" + name + "=([^ ]+)"))?.[1];
const metric = (name) => {
    const value = field(name);
    return /^[0-9]+(\.[0-9]+)?$/.test(value ?? "") ? Number(value) : null;
};
const checkedAt = field("checked_at");
// Lines without storage_device come from the guardian before 10/12/2026, which measured the SD card.
const device = field("storage_device") ?? "mmcblk0";
const kind = field("storage_kind") ?? (field("storage_device") ? "unknown" : "sd_card");
const storageError = field("storage_error");
// 10/12/2026: why the guardian has no latency for this reading (first sample, media or boot change,
// gap, counter reset). Only a continuous baseline, or a line from before the field, may be a stall.
const baseline = field("storage_baseline") ?? null;
const BASELINE_TEXT = { first_sample: "primeira amostra", media_changed: "troca de mídia", boot_changed: "novo boot",
    gap: "lacuna entre leituras", counter_reset: "contadores zerados" };
const media = MEDIA[kind] ?? "disco do sistema";
const diskName = media + (/^[A-Za-z0-9_-]{1,32}$/.test(device) && device !== "unknown" ? " " + device : "");
if (!raw.startsWith("host-memory-guardian ") || !checkedAt) {
    node.status({ fill: "grey", shape: "ring", text: "sem leitura do guardião" });
    return null;
}
const state = load() ?? { version: 1, active: false, slow: 0, normal: 0, last_checked_at: null };
const prefix = testMode ? "TESTE: " : "";
if (state.last_checked_at === checkedAt) return null;
// A gap only counts when this runtime saw the previous reading: a Node-RED restart also stops the readings.
const seenKey = "sd_card_alert_seen_v1" + (testMode ? "__test" : "");
const seen = flow.get(seenKey, "memoryOnly");
const gapMs = seen && seen === state.last_checked_at ? Date.parse(checkedAt) - Date.parse(seen) : NaN;
const gapSeconds = Number.isFinite(gapMs) ? Math.round(gapMs / 1000) : null;
flow.set(seenKey, checkedAt, "memoryOnly");
state.last_checked_at = checkedAt;

const writeMs = metric("sd_write_ms");
const blocked = metric("blocked_tasks");
if (writeMs === null && blocked === null) {
    save(state);
    node.status({ fill: "grey", shape: "ring", text: prefix + "métricas do disco indisponíveis" +
        (storageError ? ": " + storageError : BASELINE_TEXT[baseline] ? ": " + BASELINE_TEXT[baseline] : "") });
    return null;
}
// 10/12/2026: readings of different disks never add up. A disk change restarts both counts; an
// active notice stays one notice and clears after CLEAR_AFTER normal readings of the new disk.
const diskId = kind + ":" + device;
const diskChanged = Boolean(state.disk_id && state.disk_id !== diskId);
if (diskChanged) {
    state.slow = 0;
    state.normal = 0;
    state.previous_disk_id = state.disk_id;
}
state.disk_id = diskId;
const slow = (writeMs ?? 0) > WRITE_MS_LIMIT || (blocked ?? 0) > BLOCKED_LIMIT;
// A reading is normal only with both metrics present: a missing latency is not evidence of health.
const partial = !slow && (writeMs === null || blocked === null);
// The silence before a disk change belongs to the old disk: it never counts as a stall of the new one.
const stall = slow && !diskChanged && (baseline === null || baseline === "continuous") &&
    gapSeconds !== null && gapSeconds > STALL_GAP_SECONDS;
if (partial) {
    save(state);
    node.status({ fill: "grey", shape: "ring", text: prefix + diskName + " · leitura parcial" +
        (BASELINE_TEXT[baseline] ? " (" + BASELINE_TEXT[baseline] + ")" : "") + ", sem contar como normal" });
    return null;
}
if (slow) {
    state.slow = stall ? Math.max(state.slow + 1, RAISE_AFTER) : state.slow + 1;
    if (stall) state.stall_gap_seconds = Math.max(state.stall_gap_seconds ?? 0, gapSeconds);
    state.normal = 0;
    state.worst_write_ms = Math.max(state.worst_write_ms ?? 0, writeMs ?? 0);
    state.worst_blocked = Math.max(state.worst_blocked ?? 0, blocked ?? 0);
    state.disk = diskName;
    state.kind = kind;
} else {
    state.normal += 1;
    state.slow = 0;
}

let operation = null;
if (!state.active && state.slow >= RAISE_AFTER) {
    state.active = true;
    state.since = checkedAt;
    operation = "create";
} else if (state.active && state.normal >= CLEAR_AFTER) {
    state.active = false;
    operation = "dismiss";
}
if (!state.active && !slow) {
    delete state.worst_write_ms;
    delete state.worst_blocked;
    delete state.stall_gap_seconds;
    delete state.disk;
    delete state.kind;
}
save(state);

const reading = "escrita " + (writeMs ?? "?") + " ms · " + (blocked ?? "?") + " em espera";
node.status({
    fill: state.active ? "red" : slow ? "yellow" : "green",
    shape: state.active ? "ring" : "dot",
    text: prefix + diskName + (state.active ? " lento" : slow ? " · pico isolado" : " normal") + " · " + reading
});
if (!operation) return null;

const notification = { source: "alerta_cartao_sd", operation, delivery: "queued", notification_id: NOTIFICATION_ID, test_mode: testMode };
if (operation === "create") {
    notification.title = "Disco do sistema do Raspberry Pi lento";
    const disk = "O disco do sistema (" + (state.disk ?? diskName) + ")";
    msg.payload = (state.stall_gap_seconds
        ? disk + " travou: o guardião ficou " + Math.round(state.stall_gap_seconds / 60) +
            " min sem conseguir medir e voltou com o disco lento (escrita média de até "
        : disk + " respondeu devagar em " + RAISE_AFTER + " leituras seguidas (escrita média de até ") +
        state.worst_write_ms + " ms, " + state.worst_blocked + " processo(s) esperando o disco; desde " +
        checkedAt.replace("T", " ").replace("Z", "") + " UTC). A casa pode ficar lenta ou travar por alguns minutos. " +
        "Evite builds e validações pesadas agora. " + (ADVICE[state.kind ?? kind] ?? "") +
        (ADVICE[state.kind ?? kind] ? " " : "") +
        "Este aviso some sozinho depois de " + CLEAR_AFTER + " leituras normais.";
} else {
    msg.payload = "";
}
msg.topic = NOTIFICATION_ID;
msg.notification = notification;
msg._sd_card_alert = { operation, test_mode: testMode, checked_at: checkedAt };
return msg;
