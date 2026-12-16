// The generator supplies the enabled solar triggers. Never infer cadence from traffic.
const schedule = scheduledTriggers.filter(name => ['sunrise', 'sunset'].includes(name));
const limit = [null, 3, 4][schedule.length] ?? null;
flow.set('external_schedule', schedule, 'memoryOnly');
const book = flow.get('external_service_v1', 'persistent') ?? { version: 1, devices: {}, events: [] };
for (const id of ['lampada_varanda', 'lampadas_garagem', 'refletores_jardim', 'abajour_sala_de_estar']) {
    const row = book.devices[id] ??= { state: 'active', count: 0, episode_id: null, last_execution: null,
        first_failure_at: null, last_failure_at: null, entered_at: null, returned_at: null, source: null };
    if (row.state !== 'out_of_service') row.limit = limit;
}
flow.set('external_service_v1', book, 'persistent');
// Only a read-only suppression index crosses tabs. Rebuild without emitting any notification.
global.set('external_lighting_mutes', Object.fromEntries(Object.entries(book.devices)
    .filter(([, row]) => row.entered_at).map(([id, row]) => [id, { since: row.entered_at, until: row.returned_at }])), 'memoryOnly');
