// After an abrupt stop the context may not know an incident whose private notice is already
// in Eva's durable queue. This path reads the current report only, never the cursor, and
// carries the moment of each healthy state. The queue compares it with its open notice, so
// a report from before the start cannot close a newer notice.
if (msg._host_observer_test === true) return null;
const report = msg._host_report;
const now = msg._host_now;
// Readings may overlap. A report older than one already read is history: a later failure
// may be known by now, so its recovery proves nothing. A clock set back starts over.
const observed = Date.parse(report.observed_at);
const runtime = flow.get("host_observer_lost_window_v1") ?? { newest: null, sources: {} };
if (runtime.newest !== null && runtime.newest > observed && runtime.newest <= now + 1000) return null;
runtime.newest = observed;
for (const source of ["docker", "systemd"]) {
    const connected = report.sources[source]?.state === "connected" && report.sources[source]?.collection_error === null;
    const faults = report.timing_v1?.source_fault_counts?.[source] ?? null;
    const seen = runtime.sources[source];
    // An interrupted stream loses events that never got a number, so a recovery before the
    // interruption may be outdated. Only what arrives after it counts. An interruption older
    // than this process has no known moment, and without the count none can be ruled out.
    if (!seen || !connected || faults === null || seen.instance !== report.instance_id || seen.faults !== faults)
        runtime.sources[source] = { instance: report.instance_id, faults,
            after: connected && faults === 0 ? 0 : report.sequence };
}
flow.set("host_observer_lost_window_v1", runtime);
const mirrored = { docker: ["ai-bridge"], systemd: ["procmon", "mcp_collection", "external_heartbeat"] };
const events = report.events;
// The producer numbers its events without holes; with one, the last state is unknown.
const whole = events.length > 0 && events.at(-1).sequence === report.sequence &&
    events.at(-1).sequence - events[0].sequence === events.length - 1;
const latest = {};
if (whole) for (const event of events)
    if (mirrored[event.source]?.includes(event.service)) latest[`${event.source}:${event.service}`] = event;
const states = Object.values(latest).filter(event => event.sequence > runtime.sources[event.source].after).map(event =>
    ({ source: event.source, name: event.service, action: event.action, evidence_at: Date.parse(event.occurred_at) }));
states.push({ source: "host", name: "report", action: "connected", evidence_at: observed });
return [states.filter(state => state.evidence_at <= now + 1000).map(state => ({ _host_now: now, _host_window: state }))];
