// The page lists release notes titled "EAP650(US)_V3_1.5.6 Build 20260629". The closing quote
// right after the build leaves out beta and pre-release titles.
const wanted = msg.omada_generation.slice(1);
const pattern = /"EAP650\(US\)_V(\d)(?:\.\d+)?_(\d+)\.(\d+)\.(\d+) Build (\d{8})"/g;
let best = null;
if (msg.statusCode === 200 && typeof msg.payload === "string") {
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
