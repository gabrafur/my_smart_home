// Invalidate the entire window, even if the broker reconnects before its deadline.
const status = msg.status;
let state = msg.payload;
if (typeof state === 'string') { try { state = JSON.parse(state); } catch {} }
const down = status ? status.fill !== 'green' : (state?.state ?? state) !== 'online';
const sources = 'external_collection_down' + (msg._external_lighting_test === true ? '__test' : '');
const offline = flow.get(sources, 'memoryOnly') ?? {};
const id = status ? status.source?.id ?? 'mqtt' : 'bridge';
if (down) offline[id] = true;
else delete offline[id];
flow.set(sources, offline, 'memoryOnly');
if (down) {
    const key = 'external_observation_loss' + (msg._external_lighting_test === true ? '__test' : '');
    flow.set(key, (flow.get(key, 'memoryOnly') ?? 0) + 1, 'memoryOnly');
}
return null;
