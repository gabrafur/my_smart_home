// A night starts at the evening check and retains its identity after midnight.
// Only an observed ignition cycle can rearm the reminder after the initial check.
const test = msg.test_mode === true;
if (!test && msg.test_mode !== false) return null;

const store = test ? "memoryOnly" : "persistent";
const key = "vehicle_lock_reminder_v1";
if (test && msg.reminder_event === "reset") {
    flow.set(key, null, store);
    flow.set("vehicle_lock_reminder_test_reading", null, store);
    flow.set("vehicle_lock_reminder_last_dry_run", null, store);
    return null;
}

const now = test && Number.isFinite(msg.reminder_now) ? msg.reminder_now : Date.now();
const timeZone = env.get("TZ") || "America/Sao_Paulo";
const [day, minute] = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(now).split(" ");
const start = env.get("REMINDER_START_TIME");
const end = env.get("REMINDER_END_TIME");
if (minute < start && minute >= end) return null;

const night = minute >= start ? day
    : new Date(Date.parse(day + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
if (msg.reminder_event === "probe") {
    if (!test && msg.reminder_reading) global.set("vehicle_lock_last_probe", now, "persistent");
    return null;
}
const saved = flow.get(key, store);
const previous = saved?.night === night ? saved : null;

if (msg.reminder_event === "answer") {
    if (!previous?.token) return null;
    const action = test ? `${previous.token}_${msg.reminder_choice}` : msg.reminder_action;
    const confirm = action === `${previous.token}_LOCK`;
    if (!confirm && action !== `${previous.token}_DECLINE`) return null;
    // Consume before rereading to prevent parallel callbacks from dispatching twice.
    flow.set(key, { ...previous, token: null }, store);
    if (!confirm) return null;
    msg.reminder_event = "confirm";
    return [null, msg];
}

const scheduled = msg.reminder_event === "schedule";
if (scheduled && !test && minute !== start) return null;
if (!scheduled && msg.reminder_event !== "observe") return null;

const receipt = () => {
    if (scheduled && !test) global.set("vehicle_lock_schedule_night", night, "persistent");
};
const { engine, lock } = msg.reminder_reading ?? {};
const state = previous ?? { night, phase: scheduled ? "initial" : "idle", token: null };
let next = state;
if (engine === "on") {
    if (state.phase !== "driving") next = { night, phase: "driving", token: null };
} else if (engine === "off") {
    if (state.phase === "driving") next = { ...state, phase: "after_drive" };
    if (next.phase === "initial" && lock === "locked") next = { ...next, phase: "idle" };
    if (["initial", "after_drive"].includes(next.phase) && lock === "unlocked" && msg._msgid) {
        const token = `VEHICLE_LOCK_REMINDER_${msg._msgid}`;
        flow.set(key, { night, phase: "idle", token }, store);
        receipt();
        msg.reminder_token = token;
        return [msg, null];
    }
}
if (next !== previous && (previous || scheduled || next.phase !== "idle")) flow.set(key, next, store);
receipt();
return null;
