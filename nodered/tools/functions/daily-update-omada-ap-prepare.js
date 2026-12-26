// One request per hardware generation: each has its own firmware line on the official site.
const now = Number(msg.monitor_now ?? Date.now());
const id = `omada-ap-${now}-${msg._msgid ?? ""}`;
const test = msg._daily_update_test === true;
const generations = ["v1", "v2", "v3"];
return [generations.map((generation, index) => ({
    _daily_update_test: test, omada_now: now, omada_generation: generation,
    method: "GET", url: `https://support.omadanetworks.com/us/product/eap650/${generation}/`,
    ...(test ? { responseUrl: `https://support.omadanetworks.com/us/product/eap650/${generation}/`, statusCode: msg.omada_test_status ?? 200, payload: msg.omada_test_pages?.[generation] ?? "" } : {}),
    parts: { id, type: "array", count: generations.length, index }
}))];
