// The page lists release notes titled "EAP650(US)_V3_1.5.6 Build 20260629". The closing quote
// right after the build leaves out beta and pre-release titles. A redirect or another product is no reading.
const wanted = msg.omada_generation.slice(1);
const pattern = /"EAP650\(US\)_V(\d)(?:\.\d+)?_(\d+)\.(\d+)\.(\d+) Build (\d{8})"/g;
let best = null;
const asked = `https://support.omadanetworks.com/us/product/eap650/${msg.omada_generation}`;
if (msg.statusCode === 200 && typeof msg.payload === "string" &&
    String(msg.responseUrl).replace(/\/$/, "") === asked && /<title>\s*EAP650 \|/.test(msg.payload)) {
    for (const [, generation, a, b, c, build] of msg.payload.matchAll(pattern)) {
        if (generation !== wanted) continue;
        const rank = [a, b, c, build].map(Number);
        const step = best ? rank.map((part, i) => part - best.rank[i]).find((part) => part !== 0) ?? 0 : 1;
        if (step > 0) best = { rank, version: `${a}.${b}.${c} Build ${build}` };
    }
}
msg.payload = { generation: msg.omada_generation, version: best?.version ?? null };
delete msg.headers;
delete msg.responseUrl;
delete msg.url;
return msg;
