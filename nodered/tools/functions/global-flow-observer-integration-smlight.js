// Follow the SMLIGHT coordinator and decide if this outage of the Zigbee bridge already covers its failure.
const TEST_MODE = msg._global_observer_integration_test === true;
const HISTORY_KEY = "smlight_history_v1" + (TEST_MODE ? "__test" : "");
const memory = TEST_MODE ? flow : global;
const store = TEST_MODE ? [] : ["memoryOnly"];
if (msg._global_observer_integration_reset === true) {
    if (TEST_MODE) flow.set(HISTORY_KEY, undefined);
    return msg;
}
try {
    const snapshot = msg._integration_monitor_snapshot;
    const entries = snapshot.entries;

    // The answer to the timer decides every notice, at the same moment as always. It does not say when it was asked, so
    // it also sends a second request, only to follow the coordinator. That one carries its own number, the bridge
    // outage known then and the count of 10 s beats. The order comes from them, not from the clock.
    const ASK_KEY = "smlight_request_v1", TIMER_KEY = "smlight_timer_v1";
    const outage = TEST_MODE ? msg._test_bridge?.outage ?? "test" : global.get("zigbee_bridge_outage_v1", "memoryOnly") ?? "-";
    const beat = TEST_MODE ? null : global.get("zigbee_beat_v1", "memoryOnly");
    const ask = msg._smlight_request;
    // Versions without this history write last_scan_at in every scan; this one removes it.
    let sure = flow.get("global_flow_observer_integrations_v1" + (TEST_MODE ? "__test" : ""),
        ...(TEST_MODE ? [] : ["persistent"]))?.last_scan_at === undefined;
    let again = null;
    delete msg._smlight_request;
    if (!TEST_MODE && ask) {
        // Only the answer to the latest request counts.
        if (ask.id !== global.get(ASK_KEY, "memoryOnly")) return null;
        global.set(ASK_KEY, undefined, "memoryOnly");
    } else if (!TEST_MODE) {
        // A request without an answer, or a slow answer now or in the previous scan, leaves no history. The beats
        // between two answers show a slow one even if the clock changed.
        const before = global.get(TIMER_KEY, "memoryOnly");
        const age = Date.now() - snapshot.requested, gap = beat?.count - before?.beat;
        const slow = !(age >= 0 && age <= 5000 && gap >= 5 && gap <= 7);
        global.set(TIMER_KEY, { beat: beat?.count, slow }, "memoryOnly");
        if (slow || before.slow || global.get(ASK_KEY, "memoryOnly")) sure = false;
        if (!sure) memory.set(HISTORY_KEY, undefined, ...store);
        const id = String(Math.random());
        global.set(ASK_KEY, id, "memoryOnly");
        again = { payload: snapshot.requested, _smlight_request: { id, outage, beat: beat?.count } };
    }
    const suppliedNow = Number(msg.observer_now);
    const now = TEST_MODE && Number.isFinite(suppliedNow) && suppliedNow > 0
        ? suppliedNow
        : Date.now();
    // A service acceptance covers only the matching outage. Keep the HA record in all cases.
    const bridge = TEST_MODE ? msg._test_bridge : global.get("zigbee_bridge_coverage_v1", "memoryOnly");
    const receipt = TEST_MODE ? msg._test_receipt : global.get("zigbee_mobile_receipt_v1", "memoryOnly");
    const singleCoordinator = entries.filter(e => !e.disabled && e.domain === "smlight").length === 1;
    const binding = TEST_MODE ? bridge?.entry : global.get("publicBindings")?.roles?.zigbee_bridge?.smlight_entry_id;
    const covered = binding === bridge?.entry &&
        singleCoordinator && typeof bridge?.entry === "string" && bridge.entry && bridge.entry === receipt?.entry &&
        bridge.id && bridge.id === receipt?.id &&
        Number.isFinite(bridge.since) && bridge.since === receipt.since &&
        Number.isFinite(receipt.accepted) && bridge.issued === receipt.issued && bridge.since <= bridge.issued && bridge.issued <= receipt.accepted && receipt.accepted <= now &&
        bridge.checked <= now && now < bridge.expires && now < bridge.reminder;
    // Silence needs proof that this failure began during this bridge outage ("-" is none). If the outage changed between
    // the request and its answer, nobody knows on which side the state was read. That, a missed read, or a coordinator
    // that was absent, disabled or not alone starts a new history. An outage that is not newer than it goes to the phone.
    const asked = TEST_MODE ? ("_test_asked" in msg ? msg._test_asked : outage) : ask ? ask.outage : outage;
    const at = TEST_MODE ? now / 10000 : ask ? ask.beat : beat?.count;
    const coordinators = entries.filter(e => !e.disabled && e.domain === "smlight");
    const only = coordinators.length === 1 ? coordinators[0] : null;
    const last = memory.get(HISTORY_KEY, ...store);
    // Requests are 6 beats apart. More than 8 is a missed read.
    const followed = only && sure && asked === outage && last?.id === only.entry_id &&
        [last.born, last.began, last.spent].every(mark => typeof mark === "string") &&
        last.at <= at && at - last.at <= (TEST_MODE ? 9 : 8) && (TEST_MODE || beat.count - last.at <= 9);
    // Outage known when this history, its latest failure and its latest recovery began.
    const track = followed ? { ...last, at: again ? last.at : at } : {
        id: only?.entry_id ?? null, at, open: false, born: asked === "test" ? "-" : outage, began: "-", spent: "-"
    };
    // Any other state, such as a connection attempt in progress, can belong to a failure that is already open.
    if (only && only.state !== "loaded") {
        // The answer to the timer can be older than an outage seen less than 3 beats ago: the failure may be older too.
        const older = again && outage !== "-" && !(beat?.outage === outage && beat.count - beat.since >= 3);
        if (!track.open) track.began = older ? "-" : outage;
        track.open = true;
    } else if (only?.state === "loaded" && track.open) {
        track.open = false;
        track.spent = outage;
    }
    if (!again || followed) memory.set(HISTORY_KEY, track, ...store);
    if (ask && !TEST_MODE) return null;
    const uninterrupted = outage !== "-" && track.born !== outage;
    const sameEpisode = uninterrupted && track.began === outage && track.spent !== outage;
    for (const entry of entries) {
        if (covered && uninterrupted && !entry.disabled && entry.entry_id === bridge.entry && entry.domain === "smlight" &&
            ((entry.unreachable && sameEpisode) || entry.state === "loaded")) {
            entry.coverage = {
                until: Math.min(bridge.expires, bridge.reminder),
                proof: JSON.stringify([bridge.id, bridge.since, bridge.issued, receipt.accepted, outage])
            };
        }
    }
    delete snapshot.requested;
    snapshot.observed = now;
    return again ? [msg, again] : msg;
} catch {
    // The next node refuses this answer with an error that is already watched, as when both steps were one node.
    msg._integration_monitor_snapshot = null;
    return msg;
}
