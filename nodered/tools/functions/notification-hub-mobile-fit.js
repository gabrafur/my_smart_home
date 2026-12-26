// Last resort for the phone, which cuts long text. Producers must already send short text
// (docs/NOTIFICACOES_PADRAO.md). Keeps the first sentence of the reason and of the action,
// then every other sentence that fits. A sentence is cut only when those two do not fit.
const LIMIT = 240;
const size = (text) => [...text].length;
const clip = (text, max) => size(text) <= max ? text
    : [...text].slice(0, max - 1).join("").replace(/\s+\S*$/, "").replace(/[\s,;:.]+$/, "") + "…";
const fit = (text) => {
    if (size(text) <= LIMIT) return text;
    const parts = text.split(/(?<=[.!?…])\s+|\n+|\s+(?=(?:O que fazer|Onde olhar|What to do|Where to look):)/).filter(Boolean);
    const found = parts.findIndex((part) => /(?:O que fazer|Onde olhar|What to do|Where to look):/.test(part));
    const legacy = parts.findIndex((part, i) => i > 0 && /^(?:Verifique|Confira|Consulte|Revise|Veja|Abra|Use|Check|Review|Open)\s/.test(part));
    const action = found >= 0 ? found : legacy;
    const first = action > 0 ? [0, action] : [0];
    const keep = new Set(first);
    const joined = () => parts.filter((_, i) => keep.has(i)).join(" ");
    if (size(joined()) > LIMIT) {
        if (first.length === 1) return clip(parts[0], LIMIT);
        const step = clip(parts[action], Math.max(120, LIMIT - 1 - size(parts[0])));
        return clip(parts[0], LIMIT - 1 - size(step)) + " " + step;
    }
    // Sentences after the action qualify it: they come before the remaining details.
    const order = parts.map((_, i) => i).filter((i) => !keep.has(i))
        .sort((a, b) => (action > 0 ? (a < action) - (b < action) : 0) || a - b);
    for (const i of order) {
        keep.add(i);
        if (size(joined()) > LIMIT) keep.delete(i);
    }
    return joined();
};
const formatted = msg._notification_hub_formatted;
for (const language of formatted ? ["pt-BR", "en"] : []) {
    const text = formatted[language].message;
    const short = fit(text);
    if (short === text) continue;
    formatted[language] = { ...formatted[language], message: short };
    node.warn(`NOTIFICATION_MOBILE_TRIMMED source=${msg.notification?.source} language=${language} length=${size(text)}`);
}
return msg;
