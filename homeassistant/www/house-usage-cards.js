// Presentation: only the feeder, vacuum, alarm, work computer and guest network cards and the garage camera's gate button send a command, always the device's own or Node-RED's. The trips card can save a place name as a Home Assistant zone. Every number comes from Home Assistant. Node-RED compares the
// months (medidor_energia, quilometragem_carro); the recorder gives the 24 h curve.
const valid = (v) => v != null && String(v).trim() !== "" && Number.isFinite(Number(v));
const fmt = (v, digits = 0) => valid(v) ? Number(v).toLocaleString("pt-BR",
  {minimumFractionDigits: digits, maximumFractionDigits: digits}) : "—";
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c]);
const PHASES = ["#2a78d6", "#c98500", "#d0457f"];
// One colour per subject, the same in every chart (owner, 31/12/2026): not everything blue. Checked for colour
// blindness and contrast in light and dark. Green, red and the warning amber stay for states.
const TONES = {blue: "#2a78d6", amber: "#c98500", pink: "#d0457f", violet: "#7a6bd8", teal: "#1596a6", orange: "#d9622b"};
const STYLE = `
  :host{display:block;container-type:inline-size}
  ha-card{display:block;padding:20px 22px;color:var(--primary-text-color)}
  button{all:unset;box-sizing:border-box;cursor:pointer;border-radius:10px}
  button:focus-visible{outline:2px solid var(--primary-color);outline-offset:3px}
  small,.muted{color:var(--secondary-text-color)}
  .plot{position:relative;touch-action:pan-y}
  svg{display:block;width:100%;overflow:visible}
  svg text{fill:var(--secondary-text-color);font:12px var(--ha-font-family-body,Roboto,sans-serif);font-variant-numeric:tabular-nums}
  .grid{stroke:var(--divider-color);stroke-width:1}
  .cross{stroke:var(--secondary-text-color);stroke-width:1;visibility:hidden}
  .tip{position:absolute;top:0;display:none;pointer-events:none;z-index:1;padding:8px 11px;border-radius:10px;font-size:13px;
    line-height:1.55;white-space:nowrap;background:var(--card-background-color);color:var(--primary-text-color);
    box-shadow:0 3px 14px rgba(0,0,0,.22);font-variant-numeric:tabular-nums}
  .key{display:inline-block;width:16px;height:0;border-top:3px solid;border-radius:2px;margin-right:7px;vertical-align:middle}
  .key.dash{border-top-style:dashed;border-top-width:2px;border-radius:0}
  .empty{padding:44px 12px;text-align:center;color:var(--secondary-text-color);font-size:14px}`;

class UsageCard extends HTMLElement {
  setConfig(config) {
    if (!config.entity && !config.devices) throw new Error("entity is required");
    this.config = config;
    this.style.display = "block"; // measured before the first drawing
    if (!this.shadowRoot) this.attachShadow({mode: "open"});
    this.seen = null;
    if (this._hass) this.hass = this._hass;
  }
  connectedCallback() {
    this.watch = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (width && width !== this.width) { this.width = width; this.draw(); }
    });
    this.watch.observe(this);
  }
  disconnectedCallback() { this.watch?.disconnect(); }
  set hass(hass) {
    this._hass = hass;
    if (!this.config) return;
    this.refresh?.();
    // The registry counts too: a sensor that joins without a state changes no state at all.
    const seen = [...this.entities().map((id) => hass.states[id]), hass.entities, hass.devices];
    if (this.seen?.length === seen.length && seen.every((state, i) => state === this.seen[i])) return;
    this.seen = seen;
    this.draw();
  }
  draw() { if (this._hass && this.width && this.config) this.render(); }
  value(id) { return this._hass.states[id]?.state; }
  more(id) {
    this.dispatchEvent(new CustomEvent("hass-more-info", {bubbles: true, composed: true, detail: {entityId: id}}));
  }
  // Crosshair and tooltip over a plot: "at" turns a position into the nearest point.
  hover(svg, tip, at, width = this.width - 44) {
    const cross = svg.querySelector(".cross");
    const hide = () => { tip.style.display = "none"; cross.style.visibility = "hidden"; };
    svg.addEventListener("pointermove", (event) => {
      const box = svg.getBoundingClientRect();
      const point = at((event.clientX - box.left) * svg.viewBox.baseVal.width / box.width);
      if (!point) return hide();
      cross.setAttribute("x1", point.x); cross.setAttribute("x2", point.x);
      cross.style.visibility = "visible";
      tip.innerHTML = point.html;
      tip.style.display = "block";
      const left = point.x + 14 + tip.offsetWidth > width ? point.x - 14 - tip.offsetWidth : point.x + 14;
      tip.style.left = Math.max(0, left) + "px";
    });
    svg.addEventListener("pointerleave", hide);
  }
}

// Three to five round marks from zero up to the largest value.
const scale = (top) => {
  const raw = Math.max(top, 0.001) / 4, unit = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * unit).find((n) => n >= raw);
  const count = Math.ceil(top / step - 1e-9) || 1;
  return {max: step * count, digits: step < 1 ? (step * 10 % 1 ? 2 : 1) : step % 1 ? 1 : 0,
    marks: Array.from({length: count + 1}, (_, i) => step * i)};
};
// One path per unbroken run of points; a missing point leaves a gap.
const path = (points) => {
  let pen = false;
  return points.map(([x, y]) => {
    if (y === null) { pen = false; return ""; }
    const move = pen ? "L" : "M"; pen = true;
    return `${move}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join("");
};

class HousePowerCard extends UsageCard {
  getCardSize() { return 7; }
  entities() {
    const c = this.config;
    return [c.entity, c.average, ...(c.phases ?? []).map((p) => p.power)];
  }
  // The recorder closes a 5-minute record at a time; no need to ask more often.
  async refresh() {
    if (this.busy || Date.now() - (this.readAt ?? 0) < 300_000) return;
    this.busy = true;
    this.readAt = Date.now();
    const {entity, energy} = this.config;
    try {
      const [power, today] = await Promise.all([
        this._hass.callWS({type: "recorder/statistics_during_period", period: "5minute", statistic_ids: [entity],
          types: ["mean", "min", "max"], start_time: new Date(Date.now() - 86_400_000).toISOString()}),
        this._hass.callWS({type: "recorder/statistic_during_period", statistic_id: energy, types: ["change"],
          calendar: {period: "day"}})]);
      this.rows = (power[entity] ?? []).filter((row) => valid(row.mean));
      this.today = today?.change;
    } catch { this.rows ??= []; }
    this.busy = false;
    this.draw();
  }
  render() {
    const c = this.config, en = c.title === "Now";
    const t = (pt, eng) => en ? eng : pt;
    const rows = this.rows ?? [], now = this.value(c.entity);
    const clock = (time) => new Date(time).toLocaleTimeString("pt-BR",
      {hour: "2-digit", minute: "2-digit", timeZone: this._hass.config.time_zone});
    const peak = rows.length ? rows.reduce((a, b) => (b.max > a.max ? b : a)) : null;
    const low = rows.length ? rows.reduce((a, b) => (b.min < a.min ? b : a)) : null;

    // Dial: 270° from zero to the round mark above the 24 h peak, split by phase.
    const dial = scale(Math.max(peak?.max ?? 0, valid(now) ? Number(now) : 0, 0.1));
    const R = 104, spot = (share, r = R) => {
      const angle = (135 + 270 * share) * Math.PI / 180;
      return `${(130 + r * Math.cos(angle)).toFixed(2)} ${(130 + r * Math.sin(angle)).toFixed(2)}`;
    };
    const arc = (from, to) => `M${spot(from)}A${R} ${R} 0 ${to - from > 2 / 3 ? 1 : 0} 1 ${spot(to)}`;
    const phases = (c.phases ?? []).map((p, i) => ({...p, color: PHASES[i], kw: this.value(p.power)}));
    let from = 0;
    const segments = phases.map((p) => {
      const size = valid(p.kw) ? Math.max(0, Number(p.kw)) / dial.max : 0, start = from;
      from = Math.min(1, from + size);
      return from - start > 0.012 ? `<path d="${arc(start, from - 0.006)}" stroke="${p.color}"/>` : "";
    }).join("");
    const mark = peak ? Math.min(1, peak.max / dial.max) : null;

    // Curve: 24 h average line with a wash, peak named on the mark.
    const wide = this.width >= 780, W = Math.max(240, wide ? this.width - 44 - 300 : this.width - 44), H = wide ? 236 : 190;
    const L = 34, B = 24, T = 22, end = Date.now(), start = end - 86_400_000;
    const x = (time) => L + (W - L - 6) * (time - start) / 86_400_000;
    const axis = scale(Math.max(...rows.map((r) => r.max), 0.1)), y = (v) => T + (H - T - B) * (1 - v / axis.max);
    const points = [];
    rows.forEach((row, i) => {
      if (i && row.start - rows[i - 1].start > 900_000) points.push([x(row.start), null]);
      points.push([x(row.start), y(row.mean)]);
    });
    const line = path(points);
    const wash = line.split("M").filter(Boolean).map((run) => {
      const xs = run.split("L").map((p) => p.split(" ")[0]);
      return `M${run}L${xs.at(-1)} ${H - B}L${xs[0]} ${H - B}Z`;
    }).join("");
    const hours = [];
    const first = new Date(start); first.setMinutes(0, 0, 0);
    for (let time = +first; time <= end; time += 3_600_000) {
      const hour = Number(clock(time).slice(0, 2));
      if (time >= start && hour % (W < 460 ? 6 : 3) === 0) hours.push(`<text x="${x(time)}" y="${H - 5}" text-anchor="middle">${hour}h</text>`);
    }
    const peakX = peak ? x(peak.start) : 0;
    const fact = (label, value, unit, note, id) => `<button data-more="${id}"><small>${label}</small>
      <strong>${value} <em>${unit}</em></strong><small>${note || "&nbsp;"}</small></button>`;

    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{--glow:color-mix(in srgb,#c98500 13%,transparent);
        background:radial-gradient(90% 130% at 0% 0%,var(--glow),transparent 62%),var(--ha-card-background,var(--card-background-color))}
      .top{display:grid;gap:22px}
      .dial{position:relative;width:min(260px,100%);margin:0 auto}
      .dial path{fill:none;stroke-width:17;stroke-linecap:butt}
      .dial .track{stroke:color-mix(in srgb,var(--primary-text-color) 9%,transparent)}
      .now{position:absolute;inset:0;display:grid;place-content:center;text-align:center}
      .now b{font-size:56px;line-height:1;font-weight:600;letter-spacing:-2px}
      .now span{font-size:15px;color:var(--secondary-text-color);margin-top:5px}
      .phases{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:2px}
      .phases button{text-align:center;padding:4px 0}
      .phases i{display:block;height:4px;border-radius:4px;margin:0 18% 6px}
      .phases strong{display:block;font-size:17px;font-weight:600}
      .phases small{display:block;font-size:12px;line-height:1.45}
      h3{margin:0 0 6px;font-size:14px;font-weight:500;color:var(--secondary-text-color)}
      .facts{display:grid;grid-template-columns:repeat(2,1fr);gap:14px 18px;margin-top:18px;padding-top:16px;border-top:1px solid var(--divider-color)}
      .facts small{display:block;font-size:13px}
      .facts strong{font-size:25px;font-weight:600;line-height:1.35;letter-spacing:-.4px}
      em{font-style:normal;font-size:14px;font-weight:400;color:var(--secondary-text-color);letter-spacing:0}
      svg .name{fill:var(--primary-text-color);font-weight:600}
      @container(min-width:780px){.top{grid-template-columns:270px 1fr;gap:30px;align-items:center}.facts{grid-template-columns:repeat(4,1fr)}}
    </style>
    <ha-card><div class="top">
      <div>
        <button class="dial" data-more="${c.entity}" aria-label="${t("Potência agora", "Power now")}: ${fmt(now, 2)} kW" style="display:block">
          <svg viewBox="0 0 260 226" aria-hidden="true"><path class="track" d="${arc(0, 0.9999)}"/>${segments}
            ${mark === null ? "" : `<path d="M${spot(mark, 90)}L${spot(mark, 118)}" style="stroke:var(--primary-text-color);stroke-width:2"/>`}
            <text x="52" y="224" text-anchor="middle">0</text><text x="208" y="224" text-anchor="middle">${fmt(dial.max, dial.digits)}</text></svg>
          <div class="now"><b>${fmt(now, 2)}</b><span>kW ${t("agora", "now")}</span></div>
        </button>
        <div class="phases">${phases.map((p) => `<button data-more="${p.power}"><i style="background:${p.color}"></i>
          <small>${esc(p.name)}</small><strong>${fmt(p.kw, 2)} <em>kW</em></strong>
          </button>`).join("")}</div>
      </div>
      <div>
        <h3>${t("Últimas 24 horas · kW", "Last 24 hours · kW")}</h3>
        ${rows.length ? `<div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t("Potência nas últimas 24 horas", "Power in the last 24 hours")}: ${t("pico", "peak")} ${fmt(peak.max, 2)} kW ${clock(peak.start)}">
          <defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#c98500" stop-opacity=".3"/><stop offset="1" stop-color="#c98500" stop-opacity=".02"/></linearGradient></defs>
          ${axis.marks.map((v) => `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${fmt(v, axis.digits)}</text>`).join("")}
          ${hours.join("")}
          <path d="${wash}" fill="url(#wash)"/><path d="${line}" fill="none" stroke="#c98500" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
          <line class="cross" y1="${T}" y2="${H - B}"/>
          <circle cx="${peakX}" cy="${y(peak.max)}" r="4.5" fill="#c98500" stroke="var(--card-background-color)" stroke-width="2"/>
          <text class="name" x="${Math.min(W - 58, Math.max(L + 58, peakX))}" y="${y(peak.max) - 10}" text-anchor="middle">${t("pico", "peak")} ${fmt(peak.max, 2)} · ${clock(peak.start)}</text>
        </svg><div class="tip"></div></div>` : `<div class="empty">${this.busy ? t("Carregando…", "Loading…") : t("Sem histórico das últimas 24 horas", "No history for the last 24 hours")}</div>`}
      </div></div>
      <div class="facts">
        ${fact(t("Hoje", "Today"), fmt(this.today, 1), "kWh", t("desde a meia-noite", "since midnight"), c.energy)}
        ${fact(t("Média da última hora", "Last hour average"), fmt(this.value(c.average), 2), "kW", "", c.average)}
        ${fact(t("Maior potência", "Highest power"), fmt(peak?.max, 2), "kW", peak ? clock(peak.start) + " · 24 h" : "", c.entity)}
        ${fact(t("Menor potência", "Lowest power"), fmt(low?.min, 2), "kW", low ? clock(low.start) + " · 24 h" : "", c.entity)}
      </div>
    </ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => node.addEventListener("click", () => this.more(node.dataset.more)));
    if (!rows.length) return;
    this.hover(this.shadowRoot.querySelector(".plot svg"), this.shadowRoot.querySelector(".tip"), (px) => {
      const time = start + (px - L) / (W - L - 6) * 86_400_000;
      const row = rows.reduce((a, b) => (Math.abs(b.start - time) < Math.abs(a.start - time) ? b : a));
      return {x: x(row.start), html: `<b>${fmt(row.mean, 2)} kW</b> · ${clock(row.start)}<br><small>${t("de", "from")} ${fmt(row.min, 2)} ${t("a", "to")} ${fmt(row.max, 2)}</small>`};
    });
  }
}
if (!customElements.get("house-power-card")) customElements.define("house-power-card", HousePowerCard);

class MonthComparisonCard extends UsageCard {
  getCardSize() { return 8; }
  entities() { return [this.config.entity, this.config.forecast].filter(Boolean); }
  render() {
    const c = this.config, en = c.title === "Month by month";
    const t = (pt, eng) => en ? eng : pt;
    const state = this._hass.states[c.entity];
    const a = ["unknown", "unavailable"].includes(state?.state) ? {} : state?.attributes ?? {};
    const color = TONES[c.color] ?? TONES.blue;
    const unit = esc(a.unit ?? ""), forecast = c.forecast ? this.value(c.forecast) : null;
    const month = (key, style = "long") => {
      if (!/^\d{4}-\d{2}$/.test(key ?? "")) return "";
      const [y, m] = key.split("-").map(Number);
      return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(en ? "en-GB" : "pt-BR", {month: style, timeZone: "UTC"}).replace(".", "");
    };
    const months = Array.isArray(a.months) ? a.months : [], before = months.at(-1)?.key;
    const current = a.current ?? [], previous = a.previous ?? [], average = a.average ?? [];
    const days = a.days ?? 31, all = [...current, ...previous, ...average].filter(valid).map(Number);
    const averageName = t(`Média de ${a.average_months} meses`, `${a.average_months}-month average`);
    // "level" is the reading of that day (tank, range); "ratio" is km per litre so far. The rest are running totals.
    const level = a.kind === "level", digits = a.digits ?? 0, num = (v) => fmt(v, digits);
    const change = (pct) => valid(pct) ? `<span class="pct">${Number(pct) > 0 ? "▲" : Number(pct) < 0 ? "▼" : "="} ${fmt(Math.abs(pct))}${a.points ? t(" pontos", " points") : "%"}</span>` : "";
    const against = (name, value, pct, dash) => `<div class="against"><small><span class="key ${dash ? "dash" : ""}" style="border-color:${dash ? "var(--primary-text-color)" : "var(--secondary-text-color)"}"></span>${name}</small>
      <strong>${num(value)} <em>${unit}</em> ${change(pct)}</strong></div>`;
    const upTo = level ? t("no dia", "on day") : t("até o dia", "up to day");

    const wide = this.width >= 780, W = Math.max(240, wide ? this.width - 44 - 250 : this.width - 44), H = wide ? 270 : 220;
    const L = 40, R = 10, T = 14, B = 24;
    const x = (day) => L + (W - L - R) * (day - 1) / Math.max(1, days - 1);
    const axis = scale(Math.max(...all, 1)), y = (v) => T + (H - T - B) * (1 - v / axis.max);
    const curve = (list) => path(list.map((v, i) => [x(i + 1), valid(v) ? y(Number(v)) : null]));
    const line = curve(current), lastDay = current.length, lastValue = current.at(-1);
    const runs = line.split("M").filter(Boolean);
    const wash = runs.map((run) => {
      const xs = run.split("L").map((p) => p.split(" ")[0]);
      return `M${run}L${xs.at(-1)} ${H - B}L${xs[0]} ${H - B}Z`;
    }).join("");
    const ticks = [1, 5, 10, 15, 20, 25, days].filter((day, i, list) => day === days || days - day > 2 || i === list.length - 1);

    const bars = [...months.map((entry) => ({...entry, past: true})), {key: a.month, value: a.month_value ?? a.value}];
    const top = Math.max(...bars.map((b) => Number(b.value) || 0), 1);
    const missing = months.filter((entry) => !valid(entry.value)).length;
    const note = !a.month ? "" : !previous.length && !average.length
      ? t(`Ainda falta um mês inteiro medido. As linhas de comparação aparecem quando houver.`, "No whole month measured yet. The comparison lines appear once there is one.")
      : !average.length ? t("A média aparece com dois meses inteiros medidos.", "The average appears with two whole measured months.")
      : missing || a.average_months < 6 ? level ? t(`A média usa os ${a.average_months} meses já medidos.`, `The average uses the ${a.average_months} months measured so far.`)
        : t(`A média usa os ${a.average_months} meses inteiros já medidos.`, `The average uses the ${a.average_months} whole months measured so far.`) : "";

    const open = this.shadowRoot.querySelector("details")?.open;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      h2{margin:0 0 12px;font-size:17px;font-weight:600}
      .head{display:flex;flex-wrap:wrap;gap:14px 34px;align-items:flex-end;margin-bottom:16px}
      .hero small{display:block;font-size:14px}
      .hero b{font-size:46px;line-height:1.08;font-weight:600;letter-spacing:-1.5px}
      em{font-style:normal;font-size:14px;font-weight:400;color:var(--secondary-text-color);letter-spacing:0}
      .hero em{font-size:18px}
      .against small{display:block;font-size:13px}
      .against strong{font-size:21px;font-weight:600;line-height:1.45}
      .pct{font-size:13px;font-weight:500;margin-left:5px;padding:2px 8px;border-radius:20px;vertical-align:2px;
        background:color-mix(in srgb,var(--primary-text-color) 8%,transparent)}
      .body{display:grid;gap:20px}
      h3{margin:0 0 10px;font-size:13px;font-weight:500;color:var(--secondary-text-color)}
      .bars{display:grid;gap:7px;font-size:13px}
      .bar{display:grid;grid-template-columns:34px 1fr 52px;gap:9px;align-items:center;font-variant-numeric:tabular-nums}
      .bar i{display:block;height:14px;border-radius:0 4px 4px 0;background:color-mix(in srgb,${color} 38%,transparent)}
      .bar.now i{background:${color}}
      .bar span:last-child{text-align:right}
      .bar.now{font-weight:600}
      .note{margin:14px 0 0;font-size:13px;color:var(--secondary-text-color)}
      details{margin-top:12px;font-size:13px}
      summary{cursor:pointer;color:var(--primary-color);font-weight:500;width:max-content}
      .scroll{max-height:260px;overflow:auto;margin-top:8px}
      table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
      th,td{padding:4px 8px;text-align:right;border-bottom:1px solid var(--divider-color);font-weight:400}
      th{color:var(--secondary-text-color);position:sticky;top:0;background:var(--card-background-color)}
      @container(min-width:780px){.body{grid-template-columns:1fr 220px;gap:30px}}
    </style>
    <ha-card>
      ${c.name ? `<h2>${esc(c.name)}</h2>` : ""}
      <div class="head">
        <div class="hero"><small><span class="key" style="border-color:${color}"></span>${month(a.month) || t("Este mês", "This month")} ${level ? t("agora", "now") : t("até agora", "so far")}</small><b>${num(a.value)}</b> <em>${unit}</em></div>
        ${previous.length || valid(a.previous_same_point) ? against(`${month(before)} ${upTo} ${a.today}`, a.previous_same_point, a.previous_pct) : ""}
        ${average.length ? against(`${averageName} ${upTo} ${a.today}`, a.average_same_point, a.average_pct, true) : ""}
        ${valid(forecast) ? `<div class="against"><small>${t("Previsão do mês", "Month forecast")}</small><strong>${fmt(forecast)} <em>${unit}</em></strong></div>` : ""}
      </div>
      <div class="body"><div>
        ${all.length ? `<div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${level ? t("Leitura por dia do mês", "Reading by day of the month") : t("Acumulado por dia do mês", "Running total by day of the month")}: ${num(a.value)} ${unit}">
          ${axis.marks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${fmt(v, axis.digits)}</text>`).join("")}
          ${ticks.map((day) => `<text x="${x(day)}" y="${H - 5}" text-anchor="middle">${day}</text>`).join("")}
          <path d="${wash}" fill="${color}" opacity=".11"/>
          <path d="${curve(previous)}" fill="none" stroke="var(--secondary-text-color)" stroke-width="2" stroke-linejoin="round" opacity=".75"/>
          <path d="${curve(average)}" fill="none" stroke="var(--primary-text-color)" stroke-width="1.5" stroke-dasharray="6 4"/>
          <path d="${line}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>
          <line class="cross" y1="${T}" y2="${H - B}"/>
          ${valid(lastValue) ? `<circle cx="${x(lastDay)}" cy="${y(lastValue)}" r="5.5" fill="${color}" stroke="var(--card-background-color)" stroke-width="2"/>` : ""}
        </svg><div class="tip"></div></div>` : `<div class="empty">${t("Ainda sem dias medidos neste mês", "No measured days this month yet")}</div>`}
        </div><div><h3>${level ? t("Média de cada mês", "Average of each month") : a.kind === "ratio" ? t("Cada mês", "Each month") : t("Total de cada mês", "Total of each month")} · ${unit}</h3><div class="bars">${bars.filter((b) => b.key).map((b) => `<div class="bar ${b.past ? "" : "now"}">
          <span>${month(b.key, "short")}</span><i style="width:${valid(b.value) ? Math.max(1.5, 100 * b.value / top) : 0}%"></i><span>${num(b.value)}</span></div>`).join("")}</div></div>
      </div>
      ${note ? `<p class="note">${note}</p>` : ""}
      ${all.length ? `<details ${open ? "open" : ""}><summary>${t("Ver os números", "Show the numbers")}</summary><div class="scroll"><table>
        <tr><th>${t("Dia", "Day")}</th><th>${month(a.month)}</th><th>${month(before)}</th><th>${t("Média", "Average")}</th></tr>
        ${Array.from({length: days}, (_, i) => `<tr><td>${i + 1}</td>${[current, previous, average].map((list) => `<td>${num(list[i])}</td>`).join("")}</tr>`).join("")}</table></div></details>` : ""}
    </ha-card>`;
    if (!all.length) return;
    this.hover(this.shadowRoot.querySelector(".plot svg"), this.shadowRoot.querySelector(".tip"), (px) => {
      const day = Math.min(days, Math.max(1, Math.round((px - L) / (W - L - R) * (days - 1)) + 1));
      const row = (list, name, css, dash) => valid(list[day - 1])
        ? `<br><span class="key ${dash ? "dash" : ""}" style="border-color:${css}"></span>${name} <b>${num(list[day - 1])}</b>` : "";
      return {x: x(day), html: `<b>${t("Dia", "Day")} ${day}</b>${row(current, month(a.month), color)}${row(previous, month(before), "var(--secondary-text-color)")}${row(average, averageName, "var(--primary-text-color)", true)}`};
    });
  }
}
if (!customElements.get("month-comparison-card")) customElements.define("month-comparison-card", MonthComparisonCard);

// The opening of the car page, drawn like the opening of Energy: the tank on a dial, its
// last 30 days with every fill, and the four numbers that matter. Node-RED does the sums.
class FuelOverviewCard extends UsageCard {
  getCardSize() { return 7; }
  entities() {
    const c = this.config;
    return [c.entity, c.range, c.tank, c.efficiency, c.mileage];
  }
  render() {
    const c = this.config, en = c.title === "Tank now";
    const t = (pt, eng) => en ? eng : pt;
    const read = (id) => { const s = this._hass.states[id]; return ["unknown", "unavailable"].includes(s?.state) ? {} : s?.attributes ?? {}; };
    const tank = read(c.tank), use = read(c.efficiency), km = read(c.mileage);
    const now = valid(this.value(c.entity)) ? Math.min(100, Math.max(0, Number(this.value(c.entity)))) : null;
    const zone = this._hass.config.time_zone, color = TONES.amber;
    const date = (time, options = {day: "2-digit", month: "2-digit"}) => new Date(time).toLocaleDateString("pt-BR", {...options, timeZone: zone});
    const litres = now !== null && valid(tank.tank_litres) ? now * tank.tank_litres / 100 : null;

    const R = 104, spot = (share, r = R) => {
      const angle = (135 + 270 * share) * Math.PI / 180;
      return `${(130 + r * Math.cos(angle)).toFixed(2)} ${(130 + r * Math.sin(angle)).toFixed(2)}`;
    };
    const arc = (from, to) => `M${spot(from)}A${R} ${R} 0 ${to - from > 2 / 3 ? 1 : 0} 1 ${spot(to)}`;

    const recent = tank.recent ?? {}, values = recent.values ?? [], end = Date.parse(recent.to);
    const step = (recent.step_hours ?? 6) * 3_600_000, start = end - (values.length - 1) * step;
    const wide = this.width >= 780, W = Math.max(240, wide ? this.width - 44 - 300 : this.width - 44), H = wide ? 236 : 190;
    const L = 40, B = 24, T = 26, x = (time) => L + (W - L - 10) * (time - start) / (end - start), y = (v) => T + (H - T - B) * (1 - v / 100);
    const known = values.some(valid) && Number.isFinite(end);
    const line = known ? path(values.map((v, i) => [x(start + i * step), valid(v) ? y(v) : null])) : "";
    const wash = line.split("M").filter(Boolean).map((run) => {
      const xs = run.split("L").map((p) => p.split(" ")[0]);
      return `M${run}L${xs.at(-1)} ${H - B}L${xs[0]} ${H - B}Z`;
    }).join("");
    const refills = (tank.refills ?? []).filter((r) => valid(r.to)), shown = refills.filter((r) => Date.parse(r.at) >= start);
    const last = refills.at(-1);
    const marks = W < 460 ? 4 : 7, ticks = known ? Array.from({length: marks}, (_, i) => start + (end - start) * i / (marks - 1)) : [];
    const versus = (value, name) => valid(value) ? `${Number(value) > 0 ? "▲" : Number(value) < 0 ? "▼" : "="} ${fmt(Math.abs(value))}% ${name}` : "";
    const average = (a) => versus(a.average_pct, t("ante a média", "vs the average")) || versus(a.previous_pct, t("ante o mês anterior", "vs last month"));
    const fact = (label, value, unit, note, id) => `<button data-more="${id}"><small>${label}</small>
      <strong>${value} <em>${unit}</em></strong><small>${note || "&nbsp;"}</small></button>`;

    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{--glow:color-mix(in srgb,${color} 14%,transparent);
        background:radial-gradient(90% 130% at 0% 0%,var(--glow),transparent 62%),var(--ha-card-background,var(--card-background-color))}
      .top{display:grid;gap:22px}
      .dial{position:relative;width:min(260px,100%);margin:0 auto}
      .dial path{fill:none;stroke-width:17;stroke-linecap:butt}
      .dial .track{stroke:color-mix(in srgb,var(--primary-text-color) 9%,transparent)}
      .now{position:absolute;inset:0;display:grid;place-content:center;text-align:center}
      .now b{font-size:56px;line-height:1;font-weight:600;letter-spacing:-2px}
      .now b i{font-style:normal;font-size:28px;letter-spacing:0}
      .now span{font-size:15px;color:var(--secondary-text-color);margin-top:5px}
      h3{margin:0 0 6px;font-size:14px;font-weight:500;color:var(--secondary-text-color)}
      .facts{display:grid;grid-template-columns:repeat(2,1fr);gap:14px 18px;margin-top:18px;padding-top:16px;border-top:1px solid var(--divider-color)}
      .facts small{display:block;font-size:13px}
      .facts strong{font-size:25px;font-weight:600;line-height:1.35;letter-spacing:-.4px}
      em{font-style:normal;font-size:14px;font-weight:400;color:var(--secondary-text-color);letter-spacing:0}
      svg .name{fill:var(--primary-text-color);font-weight:600}
      @container(min-width:780px){.top{grid-template-columns:270px 1fr;gap:30px;align-items:center}.facts{grid-template-columns:repeat(4,1fr)}}
    </style>
    <ha-card><div class="top">
      <button class="dial" data-more="${c.entity}" aria-label="${t("Tanque agora", "Tank now")}: ${fmt(now)}%" style="display:block">
        <svg viewBox="0 0 260 226" aria-hidden="true"><path class="track" d="${arc(0, 0.9999)}"/>${now > 1 ? `<path d="${arc(0, Math.min(0.9999, now / 100))}" stroke="${color}"/>` : ""}
          <text x="52" y="224" text-anchor="middle">${t("vazio", "empty")}</text><text x="208" y="224" text-anchor="middle">${t("cheio", "full")}</text></svg>
        <div class="now"><b>${fmt(now)}<i>%</i></b><span>${litres === null ? t("no tanque", "in the tank") : `${t("cerca de", "about")} ${fmt(litres)} L`}</span></div>
      </button>
      <div>
        <h3>${t("Tanque nos últimos 30 dias · %", "Tank over the last 30 days · %")}</h3>
        ${known ? `<div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t("Tanque nos últimos 30 dias", "Tank over the last 30 days")}: ${shown.length} ${t("abastecimentos", "fills")}">
          <defs><linearGradient id="fuel" x1="0" x2="0" y1="0" y2="1"><stop stop-color="${color}" stop-opacity=".3"/><stop offset="1" stop-color="${color}" stop-opacity=".02"/></linearGradient></defs>
          ${[0, 25, 50, 75, 100].map((v) => `<line class="grid" x1="${L}" x2="${W - 10}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
          ${ticks.map((time, i) => `<text x="${x(time)}" y="${H - 5}" text-anchor="${i === ticks.length - 1 ? "end" : "middle"}">${date(time)}</text>`).join("")}
          <path d="${wash}" fill="url(#fuel)"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
          <line class="cross" y1="${T}" y2="${H - B}"/>
          ${shown.map((r) => { const at = Math.min(W - 10, x(Date.parse(r.at) + step)); return `<circle cx="${at}" cy="${y(r.to)}" r="4.5" fill="${color}" stroke="var(--card-background-color)" stroke-width="2"/>
          <text class="name" x="${Math.min(W - 44, Math.max(L + 36, at))}" y="${y(r.to) - 10}" text-anchor="middle">+${fmt(r.to - r.from)}%</text>`; }).join("")}
        </svg><div class="tip"></div></div>` : `<div class="empty">${t("O histórico do tanque aparece depois do primeiro cálculo", "The tank history appears after the first calculation")}</div>`}
      </div></div>
      <div class="facts">
        ${fact(t("Autonomia", "Range"), fmt(this.value(c.range)), "km", t("informada pelo carro", "reported by the car"), c.range)}
        ${fact(t("Consumo do mês", "Use this month"), fmt(use.value, 1), "km/L", average(use), c.efficiency)}
        ${fact(t("Rodados no mês", "Driven this month"), fmt(km.value), "km", average(km), c.mileage)}
        ${fact(t("Último abastecimento", "Last fill"), last ? date(last.at) : "—", "", last ? `${t("de", "from")} ${fmt(last.from)}% ${t("para", "to")} ${fmt(last.to)}%` : "", c.tank)}
      </div>
    </ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => node.addEventListener("click", () => this.more(node.dataset.more)));
    if (!known) return;
    this.hover(this.shadowRoot.querySelector(".plot svg"), this.shadowRoot.querySelector(".tip"), (px) => {
      const i = Math.min(values.length - 1, Math.max(0, Math.round((px - L) / (W - L - 10) * (values.length - 1)))), time = start + i * step;
      return valid(values[i]) ? {x: x(time), html: `<b>${fmt(values[i])}%</b> · ${date(time)} ${new Date(time).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit", timeZone: zone})}`} : null;
    });
  }
}
if (!customElements.get("fuel-overview-card")) customElements.define("fuel-overview-card", FuelOverviewCard);

// Kilometres of each of the last 30 days, drawn like the charts of Energy. Node-RED measures the days and the means.
class DailyDistanceCard extends UsageCard {
  getCardSize() { return 6; }
  entities() { return [this.config.entity]; }
  render() {
    const c = this.config, en = c.title === "Kilometres per day", t = (pt, eng) => en ? eng : pt, color = "#2a78d6";
    const s = this._hass.states[c.entity], a = s && !["unknown", "unavailable"].includes(s.state) ? s.attributes.recent ?? {} : {};
    const values = a.values ?? [], first = Date.parse(a.first), known = values.some(valid) && Number.isFinite(first), zone = this._hass.config.time_zone;
    const date = (i, options = {day: "2-digit", month: "2-digit"}) => new Date(first + i * 86_400_000 + 43_200_000).toLocaleDateString(en ? "en-GB" : "pt-BR", {...options, timeZone: zone});
    const axis = scale(Math.max(...values.map((v) => Number(v) || 0), a.mean ?? 0, 1)), W = Math.max(240, this.width - 44), H = this.width >= 780 ? 230 : 190;
    const L = 36, B = 24, T = 14, slot = (W - L - 4) / Math.max(1, values.length), y = (v) => T + (H - T - B) * (1 - v / axis.max);
    const best = values.reduce((at, v, i) => valid(v) && (at < 0 || v > values[at]) ? i : at, -1), gap = Math.min(3, slot * .25);
    const every = Math.ceil(values.length / (W < 460 ? 4 : 8)), pct = a.mean_pct;
    const bar = (v, i) => {
      if (!valid(v) || v <= 0) return "";
      const h = Math.max(2, H - B - y(v)), x = L + i * slot + gap / 2, w = slot - gap, r = Math.min(4, w / 2, h);
      return `<path d="M${x} ${H - B}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z" fill="${color}" opacity="${i === values.length - 1 ? 1 : .62}"/>`;
    };
    const fact = (value, unit, label, note = "") => `<div><small>${label}</small><b>${value} <em>${unit}</em></b><small>${note}</small></div>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      h2{margin:0 0 14px;font-size:17px;font-weight:600}
      .facts{display:grid;grid-template-columns:repeat(2,1fr);gap:14px 18px;margin-bottom:14px}
      .facts small{display:block;font-size:13px}.facts b{font-size:24px;font-weight:600;line-height:1.4}
      em{font-style:normal;font-size:14px;font-weight:400;color:var(--secondary-text-color)}
      @container(min-width:640px){.facts{grid-template-columns:repeat(4,1fr)}}
    </style><ha-card><h2>${t("Quilômetros por dia · 30 dias", "Kilometres per day · 30 days")}</h2>
    ${known ? `<div class="facts">
      ${fact(fmt(values.at(-1), 0), "km", t("Hoje", "Today"), t("até agora", "so far"))}
      ${fact(fmt(a.mean, 0), "km", t("Média por dia", "Average per day"), valid(pct) ? `${pct > 0 ? "▲" : pct < 0 ? "▼" : "="} ${fmt(Math.abs(pct))}% ${t("ante os 30 dias anteriores", "vs the 30 days before")}` : "")}
      ${fact(best < 0 ? "—" : fmt(values[best], 0), "km", t("Maior dia", "Longest day"), best < 0 ? "" : date(best, {weekday: "short", day: "2-digit", month: "2-digit"}))}
      ${fact(fmt(a.stopped), Number(a.stopped) === 1 ? t("dia", "day") : t("dias", "days"), t("Sem sair", "Not driven"), t("nos 29 dias inteiros", "of the 29 whole days"))}</div>
      <div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t("Quilômetros por dia", "Kilometres per day")}: ${t("média", "average")} ${fmt(a.mean)} km">
        ${axis.marks.map((v) => `<line class="grid" x1="${L}" x2="${W - 4}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${fmt(v, axis.digits)}</text>`).join("")}
        ${values.map(bar).join("")}
        ${values.map((_, i) => (values.length - 1 - i) % every ? "" : `<text x="${L + (i + .5) * slot}" y="${H - 5}" text-anchor="${i === values.length - 1 ? "end" : "middle"}" ${i === values.length - 1 ? `dx="${slot / 2}"` : ""}>${date(i)}</text>`).join("")}
        ${valid(a.mean) ? `<line x1="${L}" x2="${W - 4}" y1="${y(a.mean)}" y2="${y(a.mean)}" stroke="var(--primary-text-color)" stroke-width="1.5" stroke-dasharray="5 4"/>` : ""}
        <line class="cross" y1="${T}" y2="${H - B}"/></svg><div class="tip"></div></div>
      ${valid(a.mean) ? `<small><span class="key dash" style="border-color:var(--primary-text-color)"></span>${t("média dos dias inteiros", "average of the whole days")}</small>` : ""}`
      : `<div class="empty">${t("Os dias aparecem depois do primeiro cálculo", "The days appear after the first calculation")}</div>`}</ha-card>`;
    if (!known) return;
    this.hover(this.shadowRoot.querySelector(".plot svg"), this.shadowRoot.querySelector(".tip"), (px) => {
      const i = Math.min(values.length - 1, Math.max(0, Math.floor((px - L) / slot)));
      return {x: L + (i + .5) * slot, html: `<b>${valid(values[i]) ? `${fmt(values[i], 1)} km` : t("sem leitura", "no reading")}</b> · ${date(i, {weekday: "short", day: "2-digit", month: "2-digit"})}`};
    });
  }
}
if (!customElements.get("daily-distance-card")) customElements.define("daily-distance-card", DailyDistanceCard);

// Every trip of the car, by day: where it began and ended on the map, and the numbers beside it. Node-RED
// (viagens_carro) keeps the trips, matches the places and does the sums; choosing a day is only a view.
const TRIP_START = "#c98500", TRIP_END = "#2a78d6";
class VehicleTripsCard extends UsageCard {
  getCardSize() { return 12; }
  ids() { return Array.from({length: 13}, (_, i) => `${this.config.entity}${String(i).padStart(2, "0")}`); }
  zones() { return Object.keys(this._hass.states).filter((id) => id.startsWith("zone.")); }
  entities() { return [...this.ids(), ...this.zones()]; }
  months() {
    return this.ids().map((id) => this._hass.states[id]).filter((s) => s && !["unknown", "unavailable"].includes(s.state) && s.attributes.month).map((s) => s.attributes);
  }
  // A place takes the name of the Home Assistant zone it is in, passive or not. The smallest zone wins.
  place(point) {
    if (!point) return null;
    const [lat, lon] = point, rad = Math.PI / 180;
    return this.zones().map((id) => this._hass.states[id].attributes).filter((z) => valid(z.latitude)
      && 6371000 * Math.hypot((z.latitude - lat) * rad, (z.longitude - lon) * rad * Math.cos(lat * rad)) <= (z.radius ?? 0))
      .sort((a, b) => a.radius - b.radius)[0]?.friendly_name ?? null;
  }
  // Name a place: a passive zone of Home Assistant, created at the owner's request (31/12/2026). Passive because a
  // normal zone would change where each person and the car are said to be, and the arrival routines read that.
  naming(point, t) {
    const box = this.shadowRoot.querySelector(".naming"), $ = (selector) => box.querySelector(selector);
    const field = (name, label, value, extra) => `<label><small>${label}</small><input name="${name}" value="${value}" ${extra}></label>`;
    box.innerHTML = `<form><h3>${t("Dar nome a este lugar", "Name this place")}</h3><div class="fields">
      ${field("name", t("Nome", "Name"), "", `maxlength="40" required placeholder="${t("Ex.: Trabalho", "E.g. Work")}"`)}
      ${field("latitude", "Latitude", point[0], 'type="number" step="any" min="-90" max="90" required')}
      ${field("longitude", "Longitude", point[1], 'type="number" step="any" min="-180" max="180" required')}
      ${field("radius", t("Raio em metros", "Radius in metres"), 150, 'type="number" step="10" min="50" max="5000" required')}</div>
      <p class="reach"></p><div class="acts"><button type="submit" class="save">${t("Salvar", "Save")}</button><button type="button" class="cancel">${t("Cancelar", "Cancel")}</button></div></form>`;
    const read = () => Object.fromEntries(["latitude", "longitude", "radius"].map((name) => [name, Number($(`[name=${name}]`).value)]));
    const reach = () => {
      const z = read(), rad = Math.PI / 180;
      const near = (p) => p && 6371000 * Math.hypot((z.latitude - p[0]) * rad, (z.longitude - p[1]) * rad * Math.cos(p[0] * rad)) <= z.radius;
      const stops = this.months().reduce((sum, m) => sum + (m.trips ?? []).filter((trip) => trip.b !== null && near(m.places[trip.b])).length, 0);
      $(".reach").textContent = t(`Vale para ${fmt(stops)} ${stops === 1 ? "chegada já registrada" : "chegadas já registradas"} e para as próximas.`,
        `Applies to ${fmt(stops)} recorded ${stops === 1 ? "arrival" : "arrivals"} and to the next ones.`);
    };
    const close = () => { box.hidden = true; box.innerHTML = ""; };
    box.hidden = false;
    reach();
    $("form").oninput = reach;
    $(".cancel").onclick = close;
    $("form").onsubmit = async (event) => {
      event.preventDefault();
      const name = $("[name=name]").value.trim();
      if (!name) return;
      $(".save").disabled = true;
      try {
        await this._hass.callWS({type: "zone/create", name, ...read(), icon: "mdi:map-marker", passive: true});
        close();
      } catch (error) {
        $(".save").disabled = false;
        $(".reach").textContent = t("O Home Assistant não salvou. Confira os campos e tente de novo.", "Home Assistant did not save it. Check the fields and try again.");
      }
    };
    $("[name=name]").focus();
    box.scrollIntoView({block: "nearest", behavior: "smooth"});
  }
  // The map is Home Assistant's own. Its code loads with the first map card.
  async map() {
    if (this.ready || this.loading) return;
    this.loading = true;
    if (!customElements.get("ha-map")) {
      try { (await window.loadCardHelpers?.())?.createCardElement({type: "map", entities: []}); } catch (error) { /* the numbers stay without the map */ }
      await Promise.race([customElements.whenDefined("ha-map"), new Promise((done) => setTimeout(done, 15_000))]);
    }
    this.loading = false;
    this.ready = customElements.get("ha-map") ? "map" : "none";
    this.draw();
  }
  render() {
    const en = this.config.title === "Trips", t = (pt, eng) => en ? eng : pt, zone = this._hass.config.time_zone;
    const months = this.months(), days = months.flatMap((m) => Object.keys(m.days ?? {})).sort();
    if (!this.shadowRoot.querySelector(".map")) this.skeleton(t);
    const $ = (selector) => this.shadowRoot.querySelector(selector);
    $(".none").hidden = days.length > 0; $(".all").hidden = !days.length;
    if (!days.length) return;
    this.map();
    const today = new Date().toLocaleDateString("en-CA", {timeZone: zone});
    const day = this.day ?? days.at(-1), month = months.find((m) => m.month === day.slice(0, 7));
    const trips = (month?.trips ?? []).filter((trip) => trip.d === day), places = month?.places ?? [];
    if (!trips.some((trip) => trip.s === this.trip)) this.trip = trips.length === 1 ? trips[0].s : null;
    const chosen = trips.find((trip) => trip.s === this.trip), sums = chosen ?? month?.days?.[day];
    const locale = en ? "en-GB" : "pt-BR", noon = (d) => new Date(d + "T12:00:00Z");
    const long = (d) => noon(d).toLocaleDateString(locale, {weekday: "long", day: "2-digit", month: "long", timeZone: "UTC"});
    const clock = (time) => valid(time) ? new Date(time).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit", timeZone: zone}) : "—";
    const span = (minutes) => !valid(minutes) ? "—" : minutes < 60 ? `${fmt(minutes)} min` : minutes < 1440
      ? `${fmt(Math.floor(minutes / 60))} h${minutes % 60 ? ` ${fmt(Math.round(minutes % 60))} min` : ""}` : `${fmt(Math.floor(minutes / 1440))} d ${fmt(Math.floor(minutes % 1440 / 60))} h`;
    const name = (index) => index === null || index === undefined ? t("Posição não confirmada", "Position not confirmed")
      : this.place(places[index]) ?? t("Lugar sem nome", "Unnamed place");
    const go = (d) => { this.day = d; this.trip = null; this.draw(); };
    const admin = this._hass.user?.is_admin;
    const pen = (index) => admin && index !== null && index !== undefined && !this.place(places[index])
      ? ` <button class="pen" data-place="${index}">${t("Dar nome", "Name it")}</button>` : "";

    // Day picker.
    const at = days.indexOf(day), back = days.filter((d) => d < day).at(-1), next = days.find((d) => d > day);
    const input = $("input");
    input.min = days[0]; input.max = today;
    if (this.shadowRoot.activeElement !== input) input.value = day;
    input.onchange = () => { if (/^\d{4}-\d\d-\d\d$/.test(input.value)) go(input.value); };
    for (const [selector, target] of [[".back", back], [".next", next]]) { $(selector).disabled = !target; $(selector).onclick = () => target && go(target); }
    $(".last").hidden = at === days.length - 1; $(".last").onclick = () => go(null);
    $("h2").textContent = day === today ? t("Hoje", "Today") : long(day);
    $(".when").textContent = trips.length ? `${fmt(trips.length)} ${trips.length === 1 ? t("viagem", "trip") : t("viagens", "trips")}` : t("Nenhuma viagem neste dia", "No trips on this day");

    // Kilometres of each day of the month: a tap opens the day.
    const [y, mo] = day.split("-").map(Number), count = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const km = Array.from({length: count}, (_, i) => month?.days?.[`${day.slice(0, 8)}${String(i + 1).padStart(2, "0")}`]?.km ?? 0), top = Math.max(...km, 1);
    const all = month?.total;
    $(".month").innerHTML = `<small>${noon(day).toLocaleDateString(locale, {month: "long", year: "numeric", timeZone: "UTC"})}${all ? ` · ${fmt(all.n)} ${t("viagens", "trips")} · ${fmt(all.km)} km · ${fmt((all.m + all.p) / 60)} h` : ""}</small>
      <div class="days">${km.map((value, i) => { const d = `${day.slice(0, 8)}${String(i + 1).padStart(2, "0")}`, on = d === day;
        return `<button data-day="${d}" ${value || on ? "" : "disabled"} ${on ? 'aria-current="date"' : ""} aria-label="${long(d)}: ${fmt(value)} km" title="${i + 1} · ${fmt(value)} km">
          <i style="height:${value ? Math.max(4, 44 * value / top) : 2}px"></i><span>${(i % 5 === 0 && i < count - 2) || on ? i + 1 : ""}</span></button>`; }).join("")}</div>`;
    $(".month").querySelectorAll("[data-day]").forEach((node) => { node.onclick = () => go(node.dataset.day); });

    // The numbers over the map: the chosen trip, or the whole day.
    const fact = (label, value, unit = "", note = "") => `<div><small>${label}</small><b>${value}${unit ? ` <em>${unit}</em>` : ""}</b>${note ? `<small>${note}</small>` : ""}</div>`;
    const total = sums ? sums.m === null ? null : sums.m + (sums.p ?? 0) : null, part = total && sums.p !== null ? Math.round(100 * sums.p / total) : null;
    const partial = !chosen && sums?.l && sums.ln < sums.n ? t(`em ${fmt(sums.ln)} de ${fmt(sums.n)} viagens`, `in ${fmt(sums.ln)} of ${fmt(sums.n)} trips`) : t("estimado", "estimated");
    $(".facts").hidden = !sums;
    $(".facts").innerHTML = !sums ? "" : `${chosen ? `<div class="route"><span class="from"></span><b>${esc(name(chosen.a))}${pen(chosen.a)}</b><time>${clock(chosen.s)}</time>
        <span class="to"></span><b>${esc(name(chosen.b))}${pen(chosen.b)}</b><time>${clock(chosen.e)}</time></div>` : `<div class="whole">${t("O dia inteiro", "The whole day")}</div>`}
      <div class="grid2">
      ${fact(t("Distância", "Distance"), fmt(sums.km, 1), "km")}
      ${fact(t("Tempo de viagem", "Travel time"), span(total))}
      ${fact(t("Dirigindo", "Driving"), span(sums.m))}
      ${fact(t("Parado no trânsito", "Stopped in traffic"), span(sums.p), "", part === null ? "" : `${fmt(part)}% ${t("do tempo", "of the time")}`)}
      ${fact(t("Velocidade média", "Average speed"), fmt(sums.v), "km/h")}
      ${fact(t("Velocidade máxima", "Top speed"), fmt(sums.x), "km/h")}
      ${fact(t("Consumo", "Fuel used"), sums.l ? `≈ ${fmt(sums.l, 2)}` : "—", sums.l ? "L" : "", sums.l ? partial : t("sem estimativa", "no estimate"))}
      ${fact(t("Média", "Economy"), sums.k ? `≈ ${fmt(sums.k, 1)}` : "—", sums.k ? "km/L" : "", sums.k ? t("estimado", "estimated") : "")}</div>
      ${chosen?.u ? `<p>${t("Neste trajeto costuma levar", "This route usually takes")} ${span(chosen.u.min)} · ${fmt(chosen.u.n)} ${t("outras vezes", "other times")}</p>` : ""}
      ${chosen && valid(chosen.w) ? `<p>${t("Depois ficou estacionado", "Then stayed parked for")} ${span(chosen.w)}</p>` : ""}`;

    $(".facts").querySelectorAll("[data-place]").forEach((node) => { node.onclick = () => this.naming(places[node.dataset.place], t); });

    // The list: the whole day first, then each trip.
    const row = (trip) => `<button class="row" data-trip="${trip.s}" aria-pressed="${trip === chosen}"><time>${clock(trip.s)}<br>${clock(trip.e)}</time>
      <span><b>${esc(name(trip.a))} → ${esc(name(trip.b))}</b><small>${fmt(trip.km, 1)} km · ${span(trip.m === null ? null : trip.m + (trip.p ?? 0))} · ${fmt(trip.v)} km/h${trip.k ? ` · ≈ ${fmt(trip.k, 1)} km/L` : ""}</small></span></button>`;
    $(".list").innerHTML = (trips.length > 1 ? `<button class="row" data-trip="" aria-pressed="${!chosen}"><ha-icon icon="mdi:map-marker-path"></ha-icon>
      <span><b>${t("O dia inteiro", "The whole day")}</b><small>${t("Todas as viagens no mapa", "Every trip on the map")}</small></span></button>` : "") + trips.map(row).join("");
    $(".list").querySelectorAll("[data-trip]").forEach((node) => { node.onclick = () => { this.trip = Number(node.dataset.trip) || null; this.draw(); }; });

    const shown = (chosen ? [chosen] : trips).filter((trip) => trip.a !== null && trip.b !== null), box = $(".map");
    const loose = (chosen ? [chosen] : trips).length - shown.length;
    const unnamed = trips.some((trip) => [trip.a, trip.b].some((p) => p !== null && !this.place(places[p])));
    $(".note").textContent = [shown.length ? t("Linha reta entre os estacionamentos: o Bluelink não informa o caminho.", "Straight line between parking places: Bluelink does not report the route.") : "",
      loose ? t(`${fmt(loose)} ${loose === 1 ? "viagem" : "viagens"} sem as duas posições confirmadas.`, `${fmt(loose)} ${loose === 1 ? "trip" : "trips"} without both positions confirmed.`) : "",
      unnamed && admin ? t("Para dar nome a um lugar, escolha a viagem e toque em Dar nome.", "To name a place, choose the trip and tap Name it.") : "",
      months[0]?.failing_since ? t("O histórico não é lido desde ", "The history has not been read since ") + new Date(months[0].failing_since).toLocaleString("pt-BR", {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: zone}) + "." : ""].filter(Boolean).join(" ");
    $(".places").hidden = !admin;
    $(".body").hidden = !trips.length;
    box.classList.toggle("off", !shown.length);
    if (!this.ready) return;
    if (this.ready === "none") { box.classList.add("off"); $(".blank").textContent = t("O mapa não carregou", "The map did not load"); return; }
    $(".blank").textContent = t("Sem posição confirmada para mostrar", "No confirmed position to show");
    const key = JSON.stringify([day, this.trip, shown.map((trip) => [trip.s, trip.a, trip.b]), this.width >= 900]);
    if (key === this.drawn) return;
    this.drawn = key;
    let map = box.querySelector("ha-map");
    if (!map) {
      map = document.createElement("ha-map");
      Object.assign(map, {entities: [], autoFit: true, zoom: 16, themeMode: "auto"});
      box.append(map);
    }
    // Each trip: its line, then the ends on top. In the whole day one stop is both an end and a start, so all are alike.
    map.paths = [...shown.map((trip) => ({color: "#7f9fc4", name: `${name(trip.a)} → ${name(trip.b)}`, points: [
      {point: places[trip.a].slice(0, 2), timestamp: new Date(trip.s)}, {point: places[trip.b].slice(0, 2), timestamp: new Date(trip.e ?? trip.s)}]})),
      ...shown.flatMap((trip) => [
        {color: chosen ? TRIP_START : TRIP_END, name: `${t("Origem", "Start")}: ${name(trip.a)}`, points: [{point: places[trip.a].slice(0, 2), timestamp: new Date(trip.s)}]},
        {color: TRIP_END, name: `${t("Destino", "End")}: ${name(trip.b)}`, points: [{point: places[trip.b].slice(0, 2), timestamp: new Date(trip.e ?? trip.s)}]}])];
    const points = shown.flatMap((trip) => [places[trip.a].slice(0, 2), places[trip.b].slice(0, 2)]);
    this.fit = points;
    Promise.resolve(map.updateComplete).then(() => { if (this.fit === points && points.length) map.fitBounds?.(points, {zoom: 16, pad: .3, padding: this.width >= 900 ? {right: 324} : undefined}); });
  }
  skeleton(t) {
    this.shadowRoot.innerHTML = `<style>${STYLE}
      [hidden]{display:none!important}
      .bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px}
      .bar>div{flex:1 1 240px;min-width:0}.bar nav{display:flex;gap:8px;min-width:0}.bar input{flex:1 1 130px;min-width:0}
      h2{margin:0;font-size:20px;font-weight:600;line-height:1.3}h2::first-letter{text-transform:uppercase}
      .bar button,input{height:44px;border-radius:12px;background:color-mix(in srgb,var(--primary-text-color) 7%,transparent)}
      .bar .arrow{flex:none;width:44px;display:grid;place-items:center}
      .bar button:disabled{opacity:.35;cursor:default}
      input{box-sizing:border-box;border:0;padding:0 12px;font:inherit;font-size:15px;color:inherit;color-scheme:light dark}
      input:focus-visible{outline:2px solid var(--primary-color);outline-offset:3px}
      .month small::first-letter{text-transform:uppercase}.month small{display:block;font-size:13px}
      .days{display:flex;align-items:flex-end;margin:4px 0 16px}
      .days button{flex:1;min-width:0;height:72px;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px;border-radius:6px}
      .days i{display:block;width:calc(100% - 3px);max-width:18px;border-radius:4px 4px 0 0;background:${TRIP_END};opacity:.5}
      .days button:disabled{cursor:default}.days button:disabled i{background:var(--divider-color);opacity:1}
      .days [aria-current] i{opacity:1}.days span{height:16px;font-size:12px;color:var(--secondary-text-color);white-space:nowrap}
      .days [aria-current] span{color:var(--primary-text-color);font-weight:600}
      .stage{position:relative}
      .map{position:relative;height:300px;border-radius:14px;overflow:hidden;background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .map ha-map{position:absolute;inset:0;width:100%;height:100%;z-index:0}
      .blank{position:absolute;inset:0;display:none;place-content:center;text-align:center;color:var(--secondary-text-color)}
      .map.off ha-map{visibility:hidden}.map.off .blank{display:grid}
      .facts{padding:14px 0 4px}
      .route{display:grid;grid-template-columns:12px 1fr auto;gap:6px 10px;align-items:center;font-size:15px;margin-bottom:12px}
      .route b{font-weight:600;overflow-wrap:anywhere}.route time{color:var(--secondary-text-color);font-variant-numeric:tabular-nums}
      .route span{width:12px;height:12px;border-radius:50%}.from{background:${TRIP_START}}.to{background:${TRIP_END}}
      .whole{font-size:16px;font-weight:600;margin-bottom:12px}
      .grid2{display:grid;grid-template-columns:repeat(2,1fr);gap:10px 16px}
      .grid2 small{display:block;font-size:12.5px;line-height:1.35}.grid2 b{font-size:20px;font-weight:600;line-height:1.35;white-space:nowrap}
      em{font-style:normal;font-size:13px;font-weight:400;color:var(--secondary-text-color)}
      .facts p{margin:10px 0 0;font-size:13px;color:var(--secondary-text-color)}
      .list{display:grid;gap:6px;margin-top:14px}
      .row{display:grid;grid-template-columns:48px 1fr;gap:10px;align-items:center;padding:10px 12px;border-radius:12px}
      .row:hover{background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .row[aria-pressed=true]{background:color-mix(in srgb,${TRIP_END} 18%,transparent)}
      .row time{font-size:13px;line-height:1.5;color:var(--secondary-text-color);font-variant-numeric:tabular-nums}
      .row b{display:block;font-size:15px;font-weight:500;overflow-wrap:anywhere}.row small{font-size:13px}
      .row ha-icon{color:${TRIP_END};justify-self:center}
      .note{display:block;margin-top:10px;font-size:12.5px}
      .places{display:inline-block;padding:8px 0;font-size:13px;color:var(--primary-color);text-decoration:none}
      .route .pen{padding:3px 10px;border-radius:20px;font-size:12.5px;font-weight:500;color:var(--primary-color);background:color-mix(in srgb,var(--primary-color) 15%,transparent);white-space:nowrap}
      .naming{margin-top:14px;padding:16px 18px;border-radius:14px;background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .naming h3{margin:0 0 12px;font-size:16px;font-weight:600}.naming p{margin:12px 0;font-size:13px;color:var(--secondary-text-color)}
      .fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:12px}
      .fields small{display:block;margin-bottom:4px;font-size:13px}.fields input{width:100%}
      .acts{display:flex;gap:8px}.acts button{height:44px;padding:0 20px;border-radius:12px;font-weight:500;background:color-mix(in srgb,var(--primary-text-color) 7%,transparent)}
      .acts .save{color:var(--text-primary-color,#fff);background:var(--primary-color)}.acts button:disabled{opacity:.5}
      @container(min-width:900px){
        .body{display:grid;grid-template-columns:330px 1fr;gap:18px}.stage{grid-column:2;grid-row:1}
        .map{height:520px}.list{grid-column:1;grid-row:1;margin:0;align-content:start;max-height:520px;overflow:auto;scrollbar-width:thin}
        .facts{position:absolute;top:14px;right:14px;width:296px;box-sizing:border-box;padding:16px 18px;border-radius:14px;z-index:1;
          background:color-mix(in srgb,var(--card-background-color) 93%,transparent);box-shadow:0 3px 16px rgba(0,0,0,.28)}
        .days button{height:64px}}
    </style><ha-card>
      <div class="none empty" hidden>${t("As viagens aparecem depois da primeira leitura do histórico", "Trips appear after the first reading of the history")}</div>
      <div class="all"><div class="bar"><div><h2></h2><small class="when"></small></div>
        <nav><button class="arrow back" aria-label="${t("Dia anterior com viagem", "Previous day with trips")}"><ha-icon icon="mdi:chevron-left"></ha-icon></button>
        <input type="date" aria-label="${t("Escolher o dia", "Choose the day")}">
        <button class="arrow next" aria-label="${t("Próximo dia com viagem", "Next day with trips")}"><ha-icon icon="mdi:chevron-right"></ha-icon></button>
        <button class="arrow last" aria-label="${t("Última viagem", "Latest trip")}" title="${t("Última viagem", "Latest trip")}"><ha-icon icon="mdi:chevron-double-right"></ha-icon></button></nav></div>
      <div class="month"></div>
      <div class="body"><div class="stage"><div class="map"><div class="blank"></div></div><div class="facts"></div></div><div class="list"></div></div>
      <div class="naming" hidden></div>
      <small class="note"></small> <a class="places" href="/config/zone" hidden>${t("Mudar ou apagar nomes", "Change or delete names")}</a></div></ha-card>`;
  }
}
if (!customElements.get("vehicle-trips-card")) customElements.define("vehicle-trips-card", VehicleTripsCard);

// The recorder and each camera on the network, in plain words: does it answer, and how fast.
// Node-RED gives the verdict (sensor.security_overview); the milliseconds are the Ping sensors of Home Assistant.
class CameraPingCard extends UsageCard {
  getCardSize() { return 6; }
  ids() { return Object.keys(this._hass.states[this.config.entity]?.attributes?.recorder?.channels ?? {}).sort(); }
  entities() { return [this.config.entity, ...["nvr", ...this.ids()].map((id) => `sensor.cftv_${id}_round_trip_time_average`)]; }
  render() {
    const en = this.config.title === "Recorder and cameras", t = (pt, eng) => en ? eng : pt;
    const state = this._hass.states[this.config.entity], live = state && !["unknown", "unavailable"].includes(state.state);
    const recorder = live ? state.attributes.recorder ?? {} : {}, speeds = recorder.speeds ?? {}, ids = this.ids();
    const words = {
      fast: [t("Resposta rápida", "Fast answer"), "good"], slow: [t("Resposta lenta", "Slow answer"), "warn"],
      loss: [t("Rede falhando", "Network dropping"), "warn"], offline: [t("Não responde", "No answer"), "bad"],
      unmeasured: [t("Responde", "Answers"), "good"], unknown: [t("Ainda sem medição", "Not measured yet"), "none"]};
    const verdict = (id) => words[speeds[id] ?? (id === "nvr" ? {online: "unmeasured", offline: "offline"}[recorder.ping] : null)] ?? words.unknown;
    const row = (id, name) => {
      const [text, tone] = verdict(id), sensor = `sensor.cftv_${id}_round_trip_time_average`, ms = this.value(sensor);
      return `<button class="row" data-more="${valid(ms) ? sensor : `binary_sensor.cftv_${id}_online`}"><i class="${tone}"></i><span>${esc(name)}</span>
        <small>${text}</small><b>${valid(ms) ? `${fmt(ms, Number(ms) < 10 ? 1 : 0)} ms` : ""}</b></button>`;
    };
    const tones = ids.map((id) => verdict(id)[1]), count = (tone) => tones.filter((v) => v === tone).length;
    const nvr = verdict("nvr")[1], plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const headline = !live ? t("Sem leitura do monitor das câmeras", "No reading from the camera monitor")
      : nvr === "bad" ? t("O gravador não responde", "The recorder does not answer")
      : count("bad") ? plural(count("bad"), t("câmera não responde", "camera does not answer"), t("câmeras não respondem", "cameras do not answer"))
      : count("warn") ? plural(count("warn"), t("câmera com rede ruim", "camera with a poor network"), t("câmeras com rede ruim", "cameras with a poor network"))
      : nvr === "none" ? t("Gravador ainda sem medição", "Recorder not measured yet")
      : count("none") === ids.length ? t("O gravador responde; falta medir as câmeras", "The recorder answers; cameras still to be measured")
      : count("none") ? t("Tudo que é medido responde", "Everything measured answers") : t("Gravador e câmeras respondendo", "Recorder and cameras answering");
    this.shadowRoot.innerHTML = `<style>${STYLE}
      h2{margin:0 0 4px;font-size:18px;font-weight:600}
      p{margin:0 0 12px;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
      .row{display:grid;grid-template-columns:10px minmax(0,1fr) auto 58px;gap:10px;align-items:center;width:100%;padding:9px 0;border-top:1px solid var(--divider-color);text-align:left}
      .row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
      .row b{font-size:14px;font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
      .row small{font-size:13px}
      i{width:10px;height:10px;border-radius:50%;background:var(--disabled-text-color)}
      i.good{background:var(--success-color,#43a047)}i.warn{background:var(--warning-color,#ffa600)}i.bad{background:var(--error-color,#db4437)}
      .foot{margin:12px 0 0}
    </style><ha-card><h2>${headline}</h2>
      <p>${t("O gravador recebe e guarda as imagens de todas as câmeras. A cada 30 segundos a casa chama cada aparelho pela rede e mede quanto ele demora a responder.",
        "The recorder receives and keeps the pictures of every camera. Every 30 seconds the house calls each device on the network and times the answer.")}</p>
      ${row("nvr", t("Gravador", "Recorder"))}
      ${ids.map((id) => row(id, this._hass.states[`camera.cftv_${id}`]?.attributes?.friendly_name ?? `${t("Câmera", "Camera")} ${id}`)).join("")}
      <p class="foot">${t("Resposta rápida quer dizer rede boa. Não confirma que a câmera está gravando.",
        "A fast answer means a good network. It does not confirm that the camera is recording.")}</p></ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => node.addEventListener("click", () => this.more(node.dataset.more)));
  }
}
if (!customElements.get("camera-ping-card")) customElements.define("camera-ping-card", CameraPingCard);

// What nobody uses on the disk, by group, with where it is and what to do. It only shows: nothing here deletes.
class UnusedFilesCard extends UsageCard {
  getCardSize() { return 6; }
  entities() { return [this.config.entity, this.config.build_cache, this.config.images, this.config.untagged].filter(Boolean); }
  render() {
    const c = this.config, en = c.title === "Unused files", t = (pt, eng) => en ? eng : pt;
    const state = this._hass.states[c.entity], a = state?.attributes ?? {}, groups = a.groups ?? {}, GB = 1073741824;
    const size = (bytes) => bytes >= GB / 10 ? `${fmt(bytes / GB, 1)} GB` : `${fmt(bytes / 1048576)} MB`;
    const rows = [
      ["work_folders", t("Pastas de trabalhos encerrados", "Folders of finished work"), t("Pastas pessoais · sem mudança há 7 dias ou mais", "Home folders · unchanged for 7 days or more"), t("Conferir e apagar", "Check, then delete")],
      ["install_leftovers", t("Sobras de instalações antigas", "Leftovers of old installations"), t("Pastas com data, paradas há 30 dias ou mais", "Dated folders, unchanged for 30 days or more"), t("Podem servir para desfazer: revisar uma a uma", "May serve to undo a change: review one by one")],
      ["download_cache", t("Cache de downloads (npm)", "Download cache (npm)"), t("O computador baixa de novo se precisar", "Downloaded again when needed"), t("Pode apagar", "Safe to delete")],
      ["trash", t("Lixeira", "Trash"), t("Arquivos já descartados", "Files already thrown away"), t("Pode esvaziar", "Safe to empty")],
    ].map(([id, name, where, advice]) => ({name, where, advice, bytes: groups[id]?.bytes, count: groups[id]?.count}));
    const docker = [[c.images, t("Imagens Docker sem contêiner", "Docker images with no container"), t("Versões antigas guardadas para voltar atrás", "Old versions kept to roll back"), t("Manter a última de cada serviço", "Keep the latest of each service")],
      [c.untagged, t("Imagens Docker sem nome", "Unnamed Docker images"), t("Sobras de atualizações", "Left by updates"), t("Pode apagar", "Safe to delete")],
      [c.build_cache, t("Cache de montagem do Docker", "Docker build cache"), t("Parte que nenhum serviço usa", "The part no service uses"), t("Pode apagar", "Safe to delete")]]
      .filter(([id]) => id).map(([id, name, where, advice]) => ({name, where, advice, id, bytes: valid(this.value(id)) ? Number(this.value(id)) * GB : null}));
    const known = [...rows, ...docker].filter((row) => valid(row.bytes)), list = known.filter((row) => row.bytes >= 1048576).sort((x, y) => y.bytes - x.bytes);
    const total = known.reduce((sum, row) => sum + row.bytes, 0), top = list[0]?.bytes ?? 1;
    const scanned = rows.some((row) => valid(row.bytes));
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .head b{font-size:40px;line-height:1.1;font-weight:600;letter-spacing:-1px}
      .head small{display:block;font-size:14px;margin-bottom:12px}
      .row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 14px;padding:10px 0;border-top:1px solid var(--divider-color)}
      .row span{font-size:15px;font-weight:500}.row b{font-size:15px;font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
      .row small{grid-column:1/-1;font-size:13px;line-height:1.4}
      .row i{grid-column:1/-1;height:5px;border-radius:4px;background:${TONES.teal};margin:3px 0 2px}
      p{margin:12px 0 0;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
    </style><ha-card>
      <div class="head"><b>${known.length ? size(total) : "—"}</b><small>${t("que nenhum sistema está usando", "that no system is using")}</small></div>
      ${list.map((row) => `<div class="row"><span>${row.name}</span><b>${size(row.bytes)}</b><i style="width:${Math.max(1.5, 100 * row.bytes / top)}%"></i>
        <small>${row.count ? `${fmt(row.count)} ${row.count === 1 ? t("item", "item") : t("itens", "items")} · ` : ""}${row.where} · <strong>${row.advice}</strong></small></div>`).join("")}
      <p>${!scanned ? t("As pastas do computador ainda não foram medidas; aparecem depois da primeira leitura diária.", "The folders of the computer have not been measured yet; they appear after the first daily reading.")
        : a.status === "partial" ? t("Leitura incompleta: pode haver mais.", "Incomplete reading: there may be more.") : ""}
        ${t("Nada é apagado por aqui.", "Nothing is deleted from here.")}</p></ha-card>`;
  }
}
if (!customElements.get("unused-files-card")) customElements.define("unused-files-card", UnusedFilesCard);

// The weekly review of the project: did it run, what it found, what it changed and why it stopped.
class WeeklyReviewCard extends UsageCard {
  getCardSize() { return 6; }
  render() {
    const c = this.config, en = c.title === "Weekly review", t = (pt, eng) => en ? eng : pt;
    const a = this._hass.states[c.entity]?.attributes ?? {}, review = a.last_review ?? {}, zone = this._hass.config.time_zone;
    const day = (time) => Number.isFinite(Date.parse(time)) ? new Date(time).toLocaleString("pt-BR", {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: zone}).replace(",", t(" às", " at")) : "—";
    const running = this._hass.states[c.running]?.state === "on";
    const results = {
      success: [t("Rodou e corrigiu", "Ran and fixed things"), "good"], no_changes: [t("Rodou, nada a mudar", "Ran, nothing to change"), "good"],
      deferred: [t("Rodou, falta publicar", "Ran, still to be published"), "warn"], skipped: [t("Não rodou", "Did not run"), "warn"],
      stopped: [t("Parou no meio", "Stopped halfway"), "warn"], failed: [t("Falhou", "Failed"), "bad"]};
    const [text, tone] = running ? [t("Rodando agora", "Running now"), "good"] : results[a.last_result] ?? [t("Sem leitura", "No reading"), "none"];
    const reasons = {
      remote_not_synchronized: t("o projeto aqui e no GitHub estavam diferentes", "the project here and on GitHub were different"),
      remote_authentication_failed: t("o GitHub não aceitou o acesso", "GitHub refused access"),
      unexpected_branch: t("o projeto estava em outro ramo", "the project was on another branch"),
      provider_usage_limit: t("o limite de uso da IA acabou", "the AI usage limit was reached"),
      codex_auth_stale: t("o acesso da IA venceu", "the AI sign-in expired"), model_incompatible: t("o modelo de IA não é aceito", "the AI model is not accepted"),
      maintenance_busy: t("a casa estava em manutenção", "the house was under maintenance"),
      delivery_pending: t("há alterações abertas no projeto", "there are open changes in the project"),
      agent_incomplete: t("a IA não terminou o trabalho", "the AI did not finish"), unapproved_paths: t("a IA tentou mudar algo fora da documentação", "the AI tried to change something outside the documentation"),
      implementation_change_required: t("precisa de mudança no código", "a code change is needed"), privacy_blocker: t("encontrou um dado privado", "it found private data"),
      validation_or_delivery_failed: t("as conferências não passaram", "the checks did not pass"), remote_advanced: t("o projeto mudou durante a revisão", "the project changed during the review"),
      main_changed_during_review: t("o projeto mudou durante a revisão", "the project changed during the review")};
    const reason = ["skipped", "stopped", "failed", "deferred"].includes(a.last_result) && a.last_reason ? reasons[a.last_reason] ?? String(a.last_reason).replaceAll("_", " ") : "";
    const fact = (value, label) => `<div><b>${fmt(value)}</b><small>${label}</small></div>`;
    const measured = valid(review.files) || valid(review.found), lines = (review.highlights ?? []).map((item) => item?.[en ? "en" : "pt"]).filter(Boolean);
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .state{display:flex;gap:10px;align-items:center;font-size:20px;font-weight:600}
      .state i{width:12px;height:12px;border-radius:50%;background:var(--disabled-text-color)}
      i.good{background:var(--success-color,#43a047)}i.warn{background:var(--warning-color,#ffa600)}i.bad{background:var(--error-color,#db4437)}
      p{margin:4px 0 0;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
      h3{margin:16px 0 8px;padding-top:14px;border-top:1px solid var(--divider-color);font-size:13px;font-weight:500;color:var(--secondary-text-color)}
      .facts{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
      .facts b{display:block;font-size:26px;font-weight:600;line-height:1.2}.facts small{font-size:13px}
      @container(min-width:520px){.facts{grid-template-columns:repeat(4,1fr)}}
      ul{margin:12px 0 0;padding-left:18px;font-size:14px;line-height:1.5}
    </style><ha-card>
      <div class="state"><i class="${tone}"></i>${text}</div>
      <p>${t("Última tentativa", "Last attempt")}: ${day(a.last_finished)}${reason ? ` · ${esc(reason)}` : ""}<br>${t("Próxima", "Next")}: ${day(a.next_run)}</p>
      <h3>${t("Última revisão completa", "Last complete review")}${review.at ? ` · ${day(review.at)}` : ""}</h3>
      ${measured ? `<div class="facts">${fact(review.found, t("oportunidades", "opportunities"))}${fact(review.fixed, t("corrigidas", "fixed"))}${fact(review.pending, t("a fazer no código", "left for the code"))}${fact(review.files, t("arquivos mudados", "files changed"))}</div>
        ${lines.length ? `<ul>${lines.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>` : ""}
        ${review.commit ? `<p>${t("Registro", "Record")} ${esc(review.commit.slice(0, 7))} · ${fmt(review.added)} ${t("linhas a mais", "lines added")}, ${fmt(review.removed)} ${t("a menos", "removed")}</p>` : ""}`
        : `<p>${t("O que ela achou e mudou passa a ser contado na próxima revisão completa.", "What it finds and changes is counted from the next complete review on.")}</p>`}
      ${valid(a.run_count) ? `<h3>${t("Desde o início", "Since the start")}</h3><p style="margin:0">${fmt(a.success_count)} ${t("concluídas", "completed")} · ${fmt(a.failure_count)} ${t("com falha", "failed")} · ${fmt(a.skipped_count)} ${t("não rodaram", "did not run")}</p>` : ""}
    </ha-card>`;
  }
  entities() { return [this.config.entity, this.config.running]; }
}
if (!customElements.get("weekly-review-card")) customElements.define("weekly-review-card", WeeklyReviewCard);

// The router at a glance: internet, who is connected and by which path, the Wi-Fi channels and the cable ports.
// Reading only: the router's commands stay off the dashboards.
class RouterCard extends UsageCard {
  getCardSize() { return 7; }
  entities() { const c = this.config; return [c.entity, c.internet, c.wifi_2g, c.wifi_5g, c.ports]; }
  render() {
    const c = this.config, en = c.title === "Router", t = (pt, eng) => en ? eng : pt, open = this.shadowRoot.querySelector("details")?.open;
    const read = (id) => { const s = this._hass.states[id]; return !s || ["unknown", "unavailable"].includes(s.state) ? null : s; };
    const people = read(c.entity), a = people?.attributes ?? {}, bands = a.by_band ?? {}, net = read(c.internet), ports = read(c.ports)?.attributes;
    const up = net?.state === "conectada", dials = Number(net?.attributes?.pppoe_failed_dials) || 0;
    const groups = [["wired", t("Cabo", "Cable"), "mdi:ethernet", ""], ["2g", "Wi-Fi 2,4 GHz", "mdi:wifi", c.wifi_2g], ["5g", "Wi-Fi 5 GHz", "mdi:wifi", c.wifi_5g]]
      .map(([id, name, icon, radio], i) => ({id, name: en ? name.replace("2,4", "2.4") : name, icon, radio, color: PHASES[i], count: Number(bands[id]) || 0, channel: radio ? read(radio)?.state : null}));
    const speed = (raw) => { const m = /^(\d+) Mbps/.exec(raw ?? ""); return m ? Number(m[1]) >= 1000 ? `${fmt(m[1] / 1000, m[1] % 1000 ? 1 : 0)} Gb/s` : `${m[1]} Mb/s` : raw === "link" ? t("Em uso", "In use") : raw === "sem link" ? t("Livre", "Free") : "—"; };
    const slots = ports ? [["wan", "Internet"], ["lan1", "1"], ["lan2", "2"], ["lan3", "3"], ["lan4", "4"]].filter(([id]) => id in ports) : [];
    const chip = (count, none, one, many, warn) => valid(count) ? `<span class="chip ${Number(count) && warn ? "warn" : ""}">${Number(count) ? `${fmt(count)} ${Number(count) === 1 ? one : many}` : none}</span>` : "";
    const list = Array.isArray(a.clients) ? a.clients : [];
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .net{display:flex;align-items:center;gap:9px;width:100%;font-size:15px;font-weight:600}
      .net i{width:11px;height:11px;border-radius:50%;background:var(--disabled-text-color)}
      .net .good{background:var(--success-color,#43a047)}.net .bad{background:var(--error-color,#db4437)}
      .net small{margin-left:auto;font-weight:400;font-size:13px}
      .hero{display:flex;align-items:flex-end;flex-wrap:wrap;gap:6px 12px;margin:16px 0 14px}
      .hero b{font-size:46px;font-weight:600;line-height:1;letter-spacing:-1px}.hero small{font-size:14px;padding-bottom:4px}
      .chips{display:flex;flex-wrap:wrap;gap:6px;margin-left:auto}
      .chip{font-size:12px;padding:3px 9px;border-radius:20px;background:color-mix(in srgb,var(--primary-text-color) 8%,transparent)}
      .chip.warn{background:color-mix(in srgb,var(--warning-color,#ffa600) 24%,transparent)}
      .share{display:flex;gap:2px;height:12px}.share i{border-radius:4px;min-width:6px}
      .bands{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}
      .bands button{padding:2px 0}.bands b{display:block;font-size:22px;font-weight:600;line-height:1.3}
      .bands span{display:flex;align-items:center;gap:6px;font-size:13px}.bands span i{width:9px;height:9px;border-radius:3px;flex:none}
      .bands small{font-size:12px}
      h3{margin:18px 0 9px;padding-top:15px;border-top:1px solid var(--divider-color);font-size:13px;font-weight:500;color:var(--secondary-text-color)}
      .ports{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px}
      .port{display:grid;justify-items:center;gap:3px;padding:9px 2px 8px;border-radius:12px;background:color-mix(in srgb,#2a78d6 17%,transparent);text-align:center}
      .port.free{background:none;outline:1px dashed var(--divider-color);outline-offset:-1px}
      .port ha-icon{--mdc-icon-size:21px;color:#5b9be6}.port.free ha-icon{color:var(--disabled-text-color)}
      .port b{font-size:12px;font-weight:600}.port small{font-size:11px;white-space:nowrap}
      .weak{display:flex;align-items:center;gap:9px;margin:14px 0 0;font-size:13px;color:var(--secondary-text-color)}
      .weak ha-icon{--mdc-icon-size:19px;flex:none}.weak strong{color:var(--primary-text-color);font-weight:500;overflow-wrap:anywhere}
      details{margin-top:12px;font-size:13px}summary{cursor:pointer;color:var(--primary-color)}
      details ul{margin:8px 0 0;padding:0;list-style:none;columns:2;column-gap:18px}
      li{display:flex;align-items:center;gap:7px;padding:3px 0;break-inside:avoid;overflow-wrap:anywhere}li i{width:8px;height:8px;border-radius:3px;flex:none}
    </style><ha-card>
      <button class="net" data-more="${esc(c.internet)}"><i class="${net ? up ? "good" : "bad" : ""}"></i>${net ? up ? t("Internet conectada", "Internet connected") : t("Sem internet", "No internet") : t("Sem leitura da internet", "No internet reading")}
        ${dials ? `<small>${fmt(dials)} ${t("falhas ao conectar", "failed connections")}</small>` : ""}</button>
      ${people ? `<div class="hero"><b>${fmt(people.state)}</b><small>${t("aparelhos na rede", "devices on the network")}</small>
        <div class="chips">${chip(a.new_24h, t("Nenhum novo hoje", "None new today"), t("novo em 24 h", "new in 24 h"), t("novos em 24 h", "new in 24 h"), true)}${Number(a.blocked) ? chip(a.blocked, "", t("bloqueado", "blocked"), t("bloqueados", "blocked")) : ""}</div></div>
      <div class="share" role="img" aria-label="${groups.map((g) => `${g.name}: ${g.count}`).join(", ")}">${groups.filter((g) => g.count).map((g) => `<i style="flex:${g.count};background:${g.color}"></i>`).join("")}</div>
      <div class="bands">${groups.map((g) => `<button data-more="${esc(g.radio || c.entity)}"><b>${fmt(g.count)}</b><span><i style="background:${g.color}"></i>${g.name}</span>
        <small>${g.radio ? valid(g.channel) ? `${t("canal", "channel")} ${fmt(g.channel)}` : t("sem leitura", "no reading") : t("sem Wi-Fi", "no Wi-Fi")}</small></button>`).join("")}</div>`
      : `<div class="empty">${t("Sem leitura do roteador", "No reading from the router")}</div>`}
      ${slots.length ? `<h3>${t("Portas de cabo do roteador", "Cable ports of the router")}</h3><div class="ports">${slots.map(([id, name]) => `<div class="port ${ports[id] === "sem link" ? "free" : ""}"><ha-icon icon="mdi:${id === "wan" ? "web" : "ethernet"}"></ha-icon><b>${name}</b><small>${speed(ports[id])}</small></div>`).join("")}</div>` : ""}
      ${people && a.weakest_name ? `<p class="weak"><ha-icon icon="mdi:wifi-strength-1"></ha-icon><span>${t("Wi-Fi mais fraco", "Weakest Wi-Fi")}: <strong>${esc(a.weakest_name)}</strong></span></p>` : ""}
      ${people && list.length ? `<details ${open ? "open" : ""}><summary>${t("Ver os aparelhos", "Show the devices")}</summary><ul>${list.map((d) => `<li><i style="background:${groups.find((g) => g.id === d.band)?.color ?? "var(--disabled-text-color)"}"></i>${d.name ? esc(d.name) : t("Sem nome", "No name")}${d.status === "new" ? ` · ${t("novo", "new")}` : ""}</li>`).join("")}</ul></details>` : ""}
    </ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => node.addEventListener("click", () => this.more(node.dataset.more)));
  }
}
if (!customElements.get("router-card")) customElements.define("router-card", RouterCard);

// Zigbee page. Node-RED (painel_zigbee) listens to Zigbee2MQTT and publishes the devices every 5 minutes, the map after
// each hourly scan and the log in batches. Gate relays count in the totals and never appear by name.
const ago = (at, en) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60000));
  if (!Number.isFinite(m)) return "—";
  if (m < 2) return en ? "just now" : "agora";
  const [n, unit] = m < 90 ? [m, "min"] : m < 2880 ? [Math.round(m / 60), "h"] : [Math.round(m / 1440), en ? "days" : "dias"];
  return en ? `${n} ${unit} ago` : `há ${n} ${unit}`;
};
class ZigbeeCard extends UsageCard {
  getCardSize() { return {summary: 2, map: 8, log: 6}[this.config.view] ?? 6; }
  entities() { return [this.config.entity, this.config.devices].filter(Boolean); }
  read(id) { const s = this._hass.states[id]; return !s || ["unknown", "unavailable"].includes(s.state) ? null : s; }
  t(pt, eng) { return ["Network in numbers", "Network devices", "Network map", "Zigbee2MQTT log"].includes(this.config.title) ? eng : pt; }
  name(id) {
    if (!id) return this.t("Repetidor", "Repeater");
    const known = this.config.names?.find((item) => item.id === id)?.name;
    return known ?? (/^0x/.test(id) ? this.t("Aparelho sem nome", "Device without a name") : id.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
  }
  render() {
    const state = this.read(this.config.entity), more = this.shadowRoot.querySelector("details")?.open;
    const body = state ? this[this.config.view](state.attributes, state) : `<div class="empty">${this.t("Ainda sem leitura do Zigbee2MQTT", "No reading from Zigbee2MQTT yet")}</div>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .numbers{display:grid;grid-template-columns:repeat(5,minmax(0,1fr))}.numbers div{padding:2px 18px;border-left:1px dashed var(--divider-color);display:grid;grid-template-columns:1fr auto;align-items:center;gap:0 8px}
      .numbers div:first-child{border-left:0;padding-left:0}.numbers span{font-size:14px;color:var(--secondary-text-color);grid-column:1/-1}.numbers b{font-size:30px;font-weight:600;line-height:1.25;font-variant-numeric:tabular-nums}
      .numbers ha-icon{--mdc-icon-size:26px;color:#5b9be6}.numbers small{grid-column:1/-1;font-size:12px;min-height:16px}.numbers .bad b,.numbers .bad ha-icon{color:var(--error-color,#db4437)}.numbers .warn b,.numbers .warn ha-icon{color:var(--warning-color,#ffa600)}
      @container(max-width:640px){.numbers{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 0}.numbers div:nth-child(odd){border-left:0;padding-left:0}}
      i{display:inline-block;flex:none;width:10px;height:10px;border-radius:50%;background:var(--disabled-text-color)}i.good{background:var(--success-color,#43a047)}i.warn{background:var(--warning-color,#ffa600)}i.bad{background:var(--error-color,#db4437)}
      .list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr));column-gap:28px}
      .row{display:flex;align-items:center;gap:11px;padding:9px 0;border-bottom:1px solid var(--divider-color);font-size:14px;min-width:0}.row span{min-width:0;overflow-wrap:anywhere}.row small{display:block;font-size:12px}.row b{margin-left:auto;flex:none;font-weight:500;font-size:13px;text-align:right}.row b.off{color:var(--error-color,#db4437)}
      p{margin:12px 0 0;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
      .keys{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;margin-top:10px;color:var(--secondary-text-color)}
      .tree{font-size:14px}.tree div{display:flex;align-items:center;gap:9px;padding:6px 0;border-bottom:1px solid var(--divider-color)}.tree b{margin-left:auto;font-weight:500;font-variant-numeric:tabular-nums}
      .map text{fill:var(--primary-text-color);font-size:13px;paint-order:stroke;stroke:var(--card-background-color);stroke-width:4px;stroke-linejoin:round}.map .lqi{fill:var(--secondary-text-color);font-size:11.5px}
      .line{display:grid;grid-template-columns:96px 12px 1fr;gap:10px;align-items:baseline;padding:7px 0;border-bottom:1px solid var(--divider-color);font-size:13.5px;line-height:1.4}.line time{color:var(--secondary-text-color);font-size:12.5px;font-variant-numeric:tabular-nums}.line span{overflow-wrap:anywhere}.line em{font-style:normal;color:var(--secondary-text-color)}
      details{margin-top:10px}summary{cursor:pointer;color:var(--primary-color);font-size:13.5px}
    </style><ha-card>${body}</ha-card>`;
    if (more) this.shadowRoot.querySelector("details")?.setAttribute("open", "");
  }
  summary(a) {
    const t = this.t.bind(this), up = a.total - a.offline;
    const item = (name, value, icon, tone = "", hint = "") => `<div class="${tone}"><span>${name}</span><b>${fmt(value)}</b><ha-icon icon="${icon}"></ha-icon><small>${hint}</small></div>`;
    return `<div class="numbers">${item(t("Aparelhos", "Devices"), a.total, "mdi:zigbee")}
      ${item(t("No ar", "Online"), up, a.offline ? "mdi:signal-off" : "mdi:signal", a.offline ? "bad" : "", a.offline ? `${fmt(a.offline)} ${t("fora do ar", "offline")}` : t("todos", "all of them"))}
      ${item(t("Repetidores", "Repeaters"), a.routers, "mdi:power-plug", "", t("levam o sinal adiante", "pass the signal on"))}
      ${item(t("Finais", "End devices"), a.total - a.routers, "mdi:battery", "", t("só falam por si", "speak only for themselves"))}
      ${item(t("Sinal fraco", "Weak signal"), a.weak, "mdi:signal-cellular-1", a.weak ? "warn" : "", t("abaixo de 50", "below 50"))}</div>`;
  }
  list(a) {
    const t = this.t.bind(this), en = t(0, 1), rank = (d) => (d.on === false ? 0 : d.p ? 1 : 2);
    return `<div class="list">${[...a.devices].sort((x, y) => rank(x) - rank(y) || this.name(x.n).localeCompare(this.name(y.n))).map((d) => {
      const off = d.on === false, note = [d.p ? t("pareamento incompleto", "pairing not finished") : "", d.r ? t("repete o sinal", "repeats the signal") : "", esc(d.m)].filter(Boolean).join(" · ");
      return `<div class="row"><i class="${off ? "bad" : d.p ? "warn" : d.on ? "good" : ""}"></i><span>${esc(this.name(d.n))}<small>${note}</small></span><b class="${off ? "off" : ""}">${off ? t("Fora do ar", "Offline") : ""}<small>${d.s ? ago(d.s, en) : t("sem mensagem ainda", "no message yet")}</small></b></div>`;
    }).join("")}</div>${a.hidden_offline ? `<p>${t("Há aparelho fora do ar que não aparece nesta lista. O aviso dele chega pelo celular.", "A device that is not in this list is offline. Its notice comes to the phone.")}</p>` : ""}`;
  }
  // Every node hangs from the strongest reading that leads to the coordinator. A final device never leads anywhere.
  branches({nodes, links}) {
    const root = Math.max(0, nodes.findIndex((n) => n.t === "C")), parent = new Map([[root, null]]), signal = new Map();
    for (;;) {
      let best = null;
      for (const [a, b, lqi, child] of links) for (const [from, to] of [[a, b], [b, a]])
        if (parent.has(from) && !parent.has(to) && nodes[from]?.t !== "E" && nodes[to]) { const weight = lqi + (child ? 1000 : 0); if (!best || weight > best.weight) best = {from, to, lqi, weight}; }
      if (!best) break;
      parent.set(best.to, best.from); signal.set(best.to, best.lqi);
    }
    const kids = (i) => [...parent].filter(([, p]) => p === i).map(([k]) => k).sort((a, b) => kids(b).length - kids(a).length);
    return {root, signal, kids, lost: nodes.map((_, i) => i).filter((i) => !parent.has(i))};
  }
  map(a) {
    const t = this.t.bind(this), {nodes, links} = a, {root, signal, kids, lost} = this.branches(a);
    const down = new Set((this.read(this.config.devices)?.attributes.devices ?? []).filter((d) => d.on === false).map((d) => d.n));
    const label = (i) => esc(i === root ? t("Coordenador", "Coordinator") : this.name(nodes[i].n)), tone = (lqi) => lqi < 50 ? "var(--warning-color,#ffa600)" : TONES.teal;
    const foot = `${lost.length ? `<p>${t("Sem ligação medida", "No link measured")}: ${lost.map(label).join(", ")}.</p>` : ""}
      <div class="keys"><span><span class="key" style="border-color:${TONES.teal}"></span>${t("sinal bom", "good signal")}</span><span><span class="key" style="border-color:var(--warning-color,#ffa600)"></span>${t("abaixo de 50", "below 50")}</span><span>${t("Cada um ligado pelo sinal mais forte medido, de hora em hora; a rota do momento pode ser outra.", "Each one joined by its strongest measured signal, hourly; the route in use may differ.")}</span></div>`;
    if (this.width < 620) {
      const walk = (i, depth) => `<div style="padding-left:${depth * 20}px"><i class="${down.has(nodes[i].n) ? "bad" : i !== root && signal.get(i) < 50 ? "warn" : "good"}"></i>${label(i)}<b>${i === root ? "" : fmt(signal.get(i))}</b></div>${kids(i).map((k) => walk(k, depth + 1)).join("")}`;
      return `<div class="tree">${walk(root, 0)}</div>${foot}`;
    }
    // Columns by distance from the coordinator, one lane per final branch: names never meet.
    const place = new Map(), W = this.width - 44; let lane = 0, deep = 0;
    const put = (i, depth) => { deep = Math.max(deep, depth); const below = kids(i).map((k) => put(k, depth + 1)); const y = below.length ? (below[0] + below.at(-1)) / 2 : lane++; place.set(i, {depth, y}); return y; };
    put(root, 0);
    const H = Math.max(lane, 1) * 40 + 16, step = (W - 250) / Math.max(1, deep), x = (i) => 14 + place.get(i).depth * step, y = (i) => 26 + place.get(i).y * 40;
    const lines = [...place.keys()].filter((i) => i !== root).map((i) => { const p = [...place.keys()].find((k) => kids(k).includes(i)), mid = (x(p) + x(i)) / 2;
      return `<path d="M${x(p)} ${y(p)}C${mid} ${y(p)} ${mid} ${y(i)} ${x(i)} ${y(i)}" fill="none" stroke="${tone(signal.get(i))}" stroke-width="${signal.get(i) < 50 ? 2 : 3}" opacity=".85"/>`; }).join("");
    const dots = [...place.keys()].map((i) => { const n = nodes[i], X = x(i), Y = y(i), off = down.has(n.n), leaf = !kids(i).length;
      return `<g><title>${label(i)}${i === root ? "" : ` · ${t("sinal", "signal")} ${fmt(signal.get(i))}`}</title><circle cx="${X}" cy="${Y}" r="${i === root ? 11 : n.t === "R" ? 8 : 6}" fill="${off ? "var(--error-color,#db4437)" : i === root ? TONES.violet : n.t === "R" ? TONES.blue : "var(--card-background-color)"}" stroke="${off ? "var(--error-color,#db4437)" : i === root ? TONES.violet : TONES.blue}" stroke-width="2.5"/>
        <text x="${X + (leaf ? 14 : 0)}" y="${Y + (leaf ? 4.5 : -14)}" text-anchor="${leaf || place.get(i).depth === 0 ? "start" : "middle"}" ${!leaf && place.get(i).depth === 0 ? `dx="-12"` : ""}>${label(i)}${i === root ? "" : `<tspan class="lqi" dx="6">${fmt(signal.get(i))}</tspan>`}</text></g>`; }).join("");
    return `<div class="map"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t("Mapa da rede Zigbee", "Zigbee network map")}, ${nodes.length} ${t("pontos", "points")}, ${links.length} ${t("ligações medidas", "measured links")}">${lines}${dots}</svg></div>${foot}`;
  }
  log(a) {
    const t = this.t.bind(this), zone = this._hass.config.time_zone, lines = a.lines ?? [], urgent = lines.filter((line) => line.l !== "info").length;
    const row = (line) => `<div class="line"><time>${new Date(line.t).toLocaleString("pt-BR", {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: zone}).replace(", ", " · ")}</time><i class="${{error: "bad", warning: "warn"}[line.l] ?? ""}"></i><span>${esc(this.t(line.m, line.m.replaceAll("aparelho fora da lista", "device outside the list")))}${line.c > 1 ? ` <em>· ${fmt(line.c)} ${t("vezes", "times")}</em>` : ""}</span></div>`;
    return `<div class="keys" style="margin:0 0 8px"><span>${urgent ? `${fmt(urgent)} ${urgent === 1 ? t("aviso ou erro", "warning or error") : t("avisos ou erros", "warnings or errors")}` : t("Nenhum aviso ou erro", "No warning or error")}</span><span><i class="warn"></i> ${t("aviso", "warning")}</span><span><i class="bad"></i> ${t("erro", "error")}</span></div>
      ${lines.slice(0, 8).map(row).join("")}${lines.length > 8 ? `<details><summary>${t("Ver mais", "Show more")} ${lines.length - 8}</summary>${lines.slice(8).map(row).join("")}</details>` : ""}`;
  }
}
if (!customElements.get("zigbee-card")) customElements.define("zigbee-card", ZigbeeCard);

// Alexa: the house speaks through one connection and listens through another; the Amazon login holds the first.
// Node-RED (saude_alexa) decides the two states. Nothing here makes Alexa speak.
class AlexaCard extends UsageCard {
  getCardSize() { return 6; }
  own(kind) { return Object.values(this._hass.entities ?? {}).filter((e) => e.platform === "alexa_media" && e.entity_id.startsWith(kind) && !e.hidden).map((e) => e.entity_id); }
  login() { return this.own("sensor.").find((id) => id.endsWith("_authentication")); }
  entities() { return [this.config.entity, this.login(), ...this.own("media_player.")].filter(Boolean); }
  render() {
    const en = this.config.label === "Alexa connections", t = (pt, eng) => en ? eng : pt, state = this._hass.states[this.config.entity];
    const a = state && state.state !== "unavailable" && state.attributes.speak ? state.attributes : null, login = this.value(this.login());
    const speakers = this.own("media_player.").map((id) => this._hass.states[id]).filter(Boolean), dead = speakers.filter((s) => s.state === "unavailable");
    const why = {binding_missing: t("vínculo de voz ausente", "voice binding missing"), notify_service_missing: t("serviço de voz sumiu", "voice service is gone"), speaker_unavailable: t("alto-falante fora do ar", "speaker offline"), cloud: t("nuvem do DuloNode sem contato", "no contact with the DuloNode cloud")};
    const step = (icon, name, [text, tone]) => `<div class="step ${tone}"><span><ha-icon icon="${icon}"></ha-icon></span><b>${name}</b><small>${text}</small></div>`;
    const way = (item) => ({online: [t("funcionando", "working"), "good"], offline: [why[item?.reason] ?? t("fora do ar", "down"), "bad"], connecting: [t("reconectando", "reconnecting"), "warn"]})[item?.state] ?? [t("sem confirmação", "not confirmed"), "none"];
    const account = login === "authenticated" ? [t("conectada", "signed in"), "good"] : !login || ["unknown", "unavailable"].includes(login) ? [t("sem leitura", "no reading"), "none"] : [t("precisa entrar de novo", "sign in again"), "bad"];
    const steps = [way(a?.speak), way(a?.listen), account], tones = steps.map(([, tone]) => tone);
    const [title, tone] = tones.includes("bad") ? [t("Com problema", "Has a problem"), "bad"] : tones.every((x) => x === "good") ? [t("Tudo funcionando", "Everything working"), "good"] : [t("Falta confirmar", "Not confirmed"), "warn"];
    const row = (name, small, value) => `<div class="row"><span>${name}${small ? `<small>${small}</small>` : ""}</span><b>${value}</b></div>`;
    const drops = a?.drops ?? [], lasted = (d) => { const m = Math.max(1, Math.round((Date.parse(d.end) - Date.parse(d.at)) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
    const failed = a?.failed_at && !(Date.parse(a.announced_at) > Date.parse(a.failed_at));
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .top{display:flex;align-items:center;gap:10px}.top h2{margin:0;font-size:22px;font-weight:600}
      i{flex:none;width:11px;height:11px;border-radius:50%;background:var(--tone)}
      .good{--tone:var(--success-color,#43a047)}.warn{--tone:var(--warning-color,#ffa600)}.bad{--tone:var(--error-color,#db4437)}.none{--tone:var(--secondary-text-color)}
      .steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:18px 0 16px}.step{display:grid;justify-items:center;align-content:start;gap:3px;text-align:center}
      .step span{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;margin-bottom:5px;color:var(--tone);background:color-mix(in srgb,var(--tone) 18%,transparent)}
      .step b{font-size:14px;font-weight:600}.step small{font-size:12px;line-height:1.35}
      .row{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--divider-color);font-size:14px}.row span{min-width:0;overflow-wrap:anywhere}.row b{margin-left:auto;font-weight:600;text-align:right;flex:none}.row small{display:block;font-size:12px;font-weight:400}
    </style><ha-card><div class="top ${tone}"><i></i><h2>${title}</h2></div>
      <div class="steps">${step("mdi:bullhorn-outline", t("A casa fala", "House speaks"), steps[0])}${step("mdi:microphone-outline", t("A casa ouve", "House listens"), steps[1])}${step("mdi:account-key-outline", t("Conta Amazon", "Amazon account"), steps[2])}</div>
      ${row(t("Último aviso", "Last announcement"), failed ? t("o mais recente falhou", "the latest one failed") : t("aceito pela Alexa", "accepted by Alexa"), a?.announced_at ? ago(a.announced_at, en) : t("nenhum registrado", "none recorded"))}
      ${row(t("Alto-falantes", "Speakers"), dead.length ? `${t("fora do ar", "offline")}: ${dead.map((s) => esc(s.attributes.friendly_name ?? s.entity_id)).join(", ")}` : "", speakers.length ? `${speakers.length - dead.length} ${t("de", "of")} ${speakers.length}` : "—")}
      ${drops.length ? drops.slice(0, 3).map((d) => row(d.way === "speak" ? t("Queda da fala", "Speaking went down") : t("Queda da escuta", "Listening went down"), `${why[d.reason] ?? ""}${why[d.reason] ? " · " : ""}${ago(d.at, en)}`, d.end ? lasted(d) : t("agora", "now"))).join("") : row(t("Quedas", "Drops"), "", t("nenhuma registrada", "none recorded"))}</ha-card>`;
  }
}
if (!customElements.get("alexa-card")) customElements.define("alexa-card", AlexaCard);

// How Claude and ChatGPT reach the house. Node-RED (monitoramento_conexoes_ia) decides every state; a tool that acts is never called by the test.
const AI_EN = ["Claude and Claude Duet", "ChatGPT and Dots", "Functions", "Recent drops", "Connectors", "What Eva reads", "Eva: ChatGPT Dots and Claude Duet"];
const AI_GROUPS = [
  ["house", "Casa", "House", "mdi:home-outline", /^(ha_|household_)/],
  ["server", "Servidor", "Server", "mdi:server-outline", /^(service_(health|versions|diagnostics)|disk_|host_|log_|infrastructure_|backup_|events_)/],
  ["network", "Rede e Zigbee", "Network and Zigbee", "mdi:lan", /^(router_|zigbee_)/],
  ["nodered", "Node-RED", "Node-RED", "mdi:sitemap-outline", /^nodered_/],
  ["codex", "Tarefas do Codex", "Codex tasks", "mdi:robot-outline", /^codex_/],
  ["work", "Projeto e manutenção", "Project and maintenance", "mdi:wrench-outline", /./]];
class AiConnectionsCard extends UsageCard {
  getCardSize() { return this.config.view === "functions" ? 8 : 6; }
  entities() { return [this.config.entity, this.config.functions, this.config.list, this.config.connectors].filter(Boolean); }
  read(id) { const s = this._hass.states[id]; return !s || ["unknown", "unavailable"].includes(s.state) ? null : s; }
  t(pt, eng) { return AI_EN.includes(this.config.title) ? eng : pt; }
  when(at) {
    const ms = Date.now() - Date.parse(at), m = Math.max(0, Math.round(ms / 60000));
    if (!Number.isFinite(ms)) return this.t("sem registro", "no record");
    if (m < 6) return this.t("agora há pouco", "just now");
    const [n, pt, eng] = m < 60 ? [m, "min", "min"] : m < 2880 ? [Math.round(m / 60), "h", "h"] : [Math.round(m / 1440), "dias", "days"];
    return this.t(`há ${n} ${pt}`, `${n} ${eng} ago`);
  }
  render() {
    const state = this.read(this.config.entity), tools = this.read(this.config.functions)?.attributes, t = this.t.bind(this);
    const open = [...this.shadowRoot.querySelectorAll("details[open]")].map((node) => node.dataset.group);
    const body = !state ? `<div class="empty">${t("Ainda sem leitura do teste das conexões", "No reading from the connection test yet")}</div>`
      : {functions: () => this.functions(tools?.tools ?? [], tools?.tested_at, open), incidents: () => this.incidents(state.attributes.incidents ?? []), connectors: () => this.connectors(), list: () => this.list(state.attributes, open), access: () => this.access(state.attributes, tools?.tested_at, open)}[this.config.view]?.()
        ?? this.service(state.attributes, tools?.tools ?? []);
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .top{display:flex;align-items:center;gap:10px}.top h2{margin:0;font-size:22px;font-weight:600;letter-spacing:-.2px}
      i{display:inline-block;flex:none;width:11px;height:11px;border-radius:50%;background:var(--disabled-text-color)}
      i.good{background:var(--success-color,#43a047)}i.warn{background:var(--warning-color,#ffa600)}i.bad{background:var(--error-color,#db4437)}
      i.list{background:none;outline:2px solid var(--disabled-text-color);outline-offset:-2px}
      p{margin:6px 0 0;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
      .steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:20px 0 6px}
      .step{position:relative;display:grid;justify-items:center;align-content:start;gap:3px;text-align:center;padding:0 3px}
      .step:not(:last-child)::after{content:"";position:absolute;top:22px;left:calc(50% + 27px);right:calc(-50% + 27px);border-top:2px solid var(--line)}
      .step span{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;margin-bottom:5px;color:var(--tone);background:color-mix(in srgb,var(--tone) 18%,transparent)}
      .step b{font-size:14px;font-weight:600}.step small{font-size:12px;line-height:1.35}
      .good{--tone:var(--success-color,#43a047);--line:var(--success-color,#43a047)}.warn{--tone:var(--warning-color,#ffa600);--line:var(--divider-color)}
      .bad{--tone:var(--error-color,#db4437);--line:var(--divider-color)}.none{--tone:var(--secondary-text-color);--line:var(--divider-color)}
      .row{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--divider-color);font-size:14px}
      .steps + .row{margin-top:16px}.row span{min-width:0}.row b{margin-left:auto;font-weight:600;text-align:right;flex:none;max-width:55%}.row small{display:block;font-size:12px;font-weight:400;overflow-wrap:anywhere}
      .big{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px}.big b{font-size:42px;font-weight:600;line-height:1;letter-spacing:-1px}
      .keys{display:flex;flex-wrap:wrap;gap:6px 18px;margin:12px 0 10px;font-size:13px}.keys span{display:flex;align-items:center;gap:7px}
      .groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));column-gap:28px}
      details{border-top:1px solid var(--divider-color)}summary{display:flex;align-items:center;gap:10px;padding:11px 0;cursor:pointer;font-size:14px;list-style:none}
      summary::-webkit-details-marker{display:none}summary ha-icon{--mdc-icon-size:20px;color:var(--secondary-text-color)}summary b{font-weight:500}
      summary small{margin-left:auto;font-size:13px;text-align:right}
      .matrix{display:grid;grid-template-columns:minmax(0,1.15fr) repeat(2,minmax(0,1fr));font-size:14px}.matrix>*{padding:13px 0 13px 10px;border-top:1px solid var(--divider-color)}
      .matrix .head{padding:0 0 8px 10px;border-top:0;font-size:13px;font-weight:600;color:var(--secondary-text-color)}.who{display:flex;align-items:center;gap:10px;padding-left:0!important;min-width:0}.who b{font-weight:600;min-width:0}
      .who ha-icon{flex:none;--mdc-icon-size:22px;color:var(--secondary-text-color)}.cell b{display:flex;align-items:center;gap:8px;font-weight:600}.cell small{display:block;margin-top:3px;font-size:12px}
      .pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:22px 40px}.pair h2{margin:0 0 8px;font-size:22px;font-weight:600;letter-spacing:-.2px}
      .pair .row b{font-size:16px}.pair .row{min-height:42px}
      .asks{display:grid;grid-template-columns:minmax(0,1fr) auto auto;margin-top:22px;font-size:14px}.asks>*{padding:9px 0;border-top:1px solid var(--divider-color)}
      .asks b{font-weight:600}.asks{align-content:start}.asks b:not(:first-child),.asks em{min-width:62px;padding-left:12px;text-align:center;font-style:normal}.asks .head{border-top:0;font-size:12px;color:var(--secondary-text-color)}
      .asks ha-icon{--mdc-icon-size:22px;color:var(--tone)}.legend{display:flex;flex-wrap:wrap;gap:4px 18px;margin-top:10px;font-size:12px;color:var(--secondary-text-color)}
      .legend span{display:flex;align-items:center;gap:6px}.legend ha-icon{--mdc-icon-size:16px;color:var(--tone)}
      ul{margin:0 0 12px;padding:0;list-style:none;font-size:13px}li{display:flex;align-items:center;gap:9px;padding:3px 0;overflow-wrap:anywhere}li i{width:9px;height:9px}li small{margin-left:auto;font-size:12px;white-space:nowrap}
    </style><ha-card>${body}</ha-card>`;
  }
  service(a, tools) {
    const t = this.t.bind(this), id = this.config.service, claude = id === "claude", status = a.services?.[id] ?? "unknown", own = a[id] ?? {};
    const [word, tone] = {ok: [t("Funcionando", "Working"), "good"], checking: [t("Conferindo uma falha", "Checking a failure"), "warn"], failing: [t("Fora do ar", "Down"), "bad"],
      no_internet: [t("Casa sem internet", "House without internet"), "warn"], no_vpn: [t("Sem Tailscale", "No Tailscale"), "warn"]}[status] ?? [t("Sem leitura recente", "No recent reading"), "none"];
    const stale = status === "unknown", mine = tools.filter((tool) => tool[id] || tool.result === "missing"), wrong = mine.filter((tool) => ["failing", "missing"].includes(tool.result)).length;
    const on = own.service === "active", age = Date.now() - Date.parse(own.contact_at), reached = claude ? own.public : age < 10 * 60000, measured = claude || Number.isFinite(age);
    const step = (icon, name, text, kind) => `<div class="step ${stale ? "none" : kind}"><span><ha-icon icon="${icon}"></ha-icon></span><b>${name}</b><small>${stale ? "—" : text}</small></div>`;
    const row = (name, small, value, dot = "") => `<div class="row">${dot}<span>${name}${small ? `<small>${small}</small>` : ""}</span><b>${value}</b></div>`;
    const last = claude ? own.last_call : own.call_at ? {at: own.call_at} : null, share = a.availability_24h?.[id], list = own.list ?? {};
    const added = list.added?.length ? `${t("novas", "new")}: ${list.added.slice(0, 2).map(esc).join(", ")}${list.added.length > 2 ? " …" : ""}` : "";
    // ChatGPT needs a press on Refresh; Claude reads the list by itself.
    const [listed, hint, mark] = {ok: [t("Em dia", "Up to date"), list.read_at ? `${t("lida", "read")} ${this.when(list.read_at)}` : t("sem mudança desde que o teste começou", "no change since the test began"), "good"],
      refresh: claude ? [t("Mudou", "Changed"), t("abra uma conversa nova no Claude", "open a new Claude conversation"), "warn"] : [t("Atualizar", "Refresh"), t("no ChatGPT, toque em Refresh no plugin Raspberry", "in ChatGPT, press Refresh in the Raspberry plugin"), "warn"],
      restart: [t("Antiga", "Old"), t("reinicie o túnel e toque em Refresh no plugin", "restart the tunnel and press Refresh in the plugin"), "warn"]}[list.state]
      ?? [t("Sem registro", "No record"), list.changed_at ? `${t("a lista mudou", "the list changed")} ${this.when(list.changed_at)}` : t("ainda não dá para saber quando foi lida", "when it was read is not known yet"), ""];
    const partly = status === "ok" && (wrong || mark === "warn");
    return `<div class="top"><i class="${partly ? "warn" : tone}"></i><h2>${partly ? t("Precisa de atenção", "Needs attention") : word}</h2></div>
      <div class="steps">
        ${step("mdi:raspberry-pi", "Raspberry", on ? t("serviço ligado", "service on") : t("serviço parado", "service stopped"), on ? "good" : "bad")}
        ${step("mdi:web", "Internet", !measured ? t("sem medição", "not measured") : reached ? claude ? valid(own.seconds) ? `${t("responde em", "answers in")} ${fmt(own.seconds, 1)} s` : t("responde", "answers") : t("OpenAI em contato", "OpenAI in contact") : t("não responde", "no answer"), !measured ? "none" : reached ? "good" : "bad")}
        ${step("mdi:function-variant", t("Funções", "Functions"), !mine.length ? t("sem lista", "no list") : wrong ? `${fmt(wrong)} ${t("com problema", "with a problem")}` : `${fmt(mine.length)} ${t("disponíveis", "available")}`, !mine.length ? "bad" : wrong ? "warn" : "good")}
      </div>
      ${row(t("No ar nas últimas 24 h", "Up in the last 24 h"), a.availability_24h?.hours < 24 ? t("ainda juntando as 24 horas", "still collecting 24 hours") : "", valid(share) ? `${fmt(share, share === 100 ? 0 : 1)}%` : "—")}
      ${row(t("Último uso de uma função", "Last use of a function"), last?.tool ? esc(last.tool) : "", last ? this.when(last.at) : t("nenhum registrado", "none recorded"))}
      ${row(t("Lista de ferramentas", "Tool list"), `${hint}${added ? ` · ${added}` : ""}`, listed, `<i class="${mark}"></i>`)}`;
  }
  // Three connectors by two applications. The door that answers and the last real use are different facts, so both show.
  connectors() {
    const t = this.t.bind(this), a = this.read(this.config.connectors)?.attributes;
    if (!a) return `<div class="empty">${t("Ainda sem leitura dos conectores", "No reading of the connectors yet")}</div>`;
    const words = {ok: [t("Disponível", "Available"), "good"], checking: [t("Conferindo", "Checking"), "warn"], failing: [t("Fora do ar", "Down"), "bad"], off: [t("Desligado", "Off"), ""],
      no_internet: [t("Sem internet", "No internet"), "warn"], no_vpn: [t("Sem Tailscale", "No Tailscale"), "warn"], not_applicable: [t("Não existe", "Does not exist"), "list"]};
    const cell = (key, app) => { const state = a[key], [word, tone] = words[state] ?? [t("Sem leitura", "No reading"), ""], at = a[`${key}_used_at`];
      const use = ["not_applicable", "off"].includes(state) ? "" : at ? `${t("usado", "used")} ${this.when(at)}` : t("uso sem registro", "no use on record");
      return `<div class="cell" aria-label="${app}"><b><i class="${tone}"></i>${word}</b>${use ? `<small>${use}</small>` : ""}</div>`; };
    const line = (icon, name, id) => `<div class="who"><ha-icon icon="${icon}"></ha-icon><b>${name}</b></div>${cell(`${id}_chatgpt`, "ChatGPT")}${cell(`${id}_claude`, "Claude")}`;
    return `<div class="matrix"><span class="head"></span><b class="head">ChatGPT</b><b class="head">Claude</b>
      ${line("mdi:raspberry-pi", t("Projetos e serviços", "Projects and services"), "house")}${line("mdi:robot-happy-outline", "Duet", "duet")}${line("mdi:shield-lock-outline", t("Cofre", "Vault"), "vault")}</div>
      <p>${t("Disponível quer dizer que a casa responde. O último uso mostra que o aplicativo entrou mesmo.", "Available means the house answers. The last use shows that the application really got in.")}</p>`;
  }
  // The three questions of the owner for each assistant: does it work, does it reach all it should, does it do what was asked.
  access(a, tested, open) {
    const t = this.t.bind(this), eng = AI_EN.includes(this.config.title), asks = a.asks ?? [], yes = t("Sim", "Yes"), no = t("Não", "No");
    const row = (question, small, answer, tone) => `<div class="row"><i class="${tone}"></i><span>${question}${small ? `<small>${small}</small>` : ""}</span><b>${answer}</b></div>`;
    const one = (id, name) => {
      const status = a.services?.[id], own = a.access?.[id] ?? {}, off = status === "off", blind = !own.state || own.state === "unknown" || !valid(own.have), can = a[`${id}_can`], total = a.asks_total;
      const works = {ok: [yes, "good"], checking: [t("Conferindo", "Checking"), "warn"], failing: [no, "bad"], off: [t("Desligado", "Off"), ""], no_internet: [t("Sem internet", "No internet"), "warn"], no_vpn: [t("Sem Tailscale", "No Tailscale"), "warn"]}[status] ?? ["—", ""];
      const last = id === "duet" ? a.duet?.last_call?.at : a.chatgpt?.call_at;
      const why = off ? t("falta você ligar e autorizar", "you still have to turn it on and authorize it") : last ? `${t("último uso", "last use")} ${this.when(last)}` : t("nenhum uso registrado", "no use recorded");
      const got = blind ? t("sem leitura do teste", "no reading from the test") : `${fmt(own.have)} ${t("de", "of")} ${fmt(own.should)} ${t("funções", "functions")} · ${fmt(own.entities)} ${t("de", "of")} ${valid(own.total) ? fmt(own.total) : "—"} ${t("entidades", "entities")}`;
      const names = [...(own.lacking ?? []).map((tool) => [tool, t("falta", "missing")]), ...(own.wrong ?? []).map((tool) => [tool, t("com erro", "failing")])];
      const refresh = id === "chatgpt" && ["refresh", "restart"].includes(a.chatgpt?.list?.state) ? ` · ${t("falta tocar em Refresh", "Refresh is pending")}` : "";
      return `<div><h2>${name}</h2>
        ${row(t("Está funcionando?", "Is it working?"), why, ...works)}
        ${row(t("Acessa tudo que deveria?", "Does it reach all it should?"), got + refresh, blind ? "—" : own.state === "full" ? yes : no, blind ? "" : own.state === "full" ? "good" : "bad")}
        ${row(t("Faz tudo que você já pediu?", "Does it do all you asked?"), off && valid(can) ? t("com o acesso de hoje, se for ligado", "with today's access, once turned on") : "", valid(can) && total ? can === total ? yes : `${fmt(can)} ${t("de", "of")} ${fmt(total)}` : "—", !valid(can) || !total ? "" : can === total ? "good" : "bad")}
        ${names.length ? `<details data-group="${id}" ${open.includes(id) ? "open" : ""}><summary><ha-icon icon="mdi:alert-circle-outline"></ha-icon><b>${t("O que falta", "What is missing")}</b><small>${fmt(names.length)}</small></summary>
          <ul>${names.map(([tool, text]) => `<li><i class="bad"></i>${esc(tool)}<small>${text}</small></li>`).join("")}</ul></details>` : ""}</div>`;
    };
    const marks = {ok: ["mdi:check-circle", "good", t("respondeu no teste", "answered the test")], listed: ["mdi:check-circle-outline", "good", t("liberado, sem acionar no teste", "available, never triggered by the test")],
      failing: ["mdi:alert-circle", "warn", t("com erro", "failing")], missing: ["mdi:close-circle", "bad", t("sem acesso", "no access")], unknown: ["mdi:help-circle-outline", "none", t("sem leitura", "no reading")]};
    const icon = (id) => { const [name, tone, text] = marks[id] ?? marks.unknown; return `<ha-icon class="${tone}" icon="${name}" title="${text}" role="img" aria-label="${text}"></ha-icon>`; };
    const used = Object.keys(marks).filter((id) => asks.some((ask) => ask.chatgpt === id || ask.duet === id));
    return `<div class="pair">${one("chatgpt", "ChatGPT Dots")}${one("duet", "Claude Duet")}</div>
      ${asks.length ? `<div class="pair">${(this.width >= 640 ? [asks.slice(0, Math.ceil(asks.length / 2)), asks.slice(Math.ceil(asks.length / 2))] : [asks]).map((part, i) => `<div class="asks"><b class="head">${i ? "" : t("O que você já pediu", "What you asked for")}</b><b class="head">Dots</b><b class="head">Duet</b>
        ${part.map((ask) => `<span>${esc(eng ? ask.en : ask.pt)}</span><em>${icon(ask.chatgpt)}</em><em>${icon(ask.duet)}</em>`).join("")}</div>`).join("")}</div>
        <div class="legend">${used.map((id) => `<span>${icon(id)}${marks[id][2]}</span>`).join("")}</div>` : ""}
      <p>${t("Agenda, e-mail, PC e rotinas pessoais ficam fora da casa e este teste não alcança.", "Calendar, e-mail, PC and personal routines are outside the house and this test cannot reach them.")} ${tested ? `${t("Último teste", "Last test")}: ${this.when(tested)}.` : ""}</p>`;
  }
  // The way of the entities: house, MCP, assistants. The number is what the MCP announced and really delivered.
  list(a, open) {
    const t = this.t.bind(this), raw = this._hass.states[this.config.list], e = raw && raw.state !== "unavailable" ? raw.attributes : {}, total = Number(this.read(this.config.list)?.state);
    if (!valid(total) || e.delivery === "stale") return `<div class="top"><i class="${e.delivery === "no_reading" && e.reason ? "bad" : ""}"></i><h2>${t("Sem leitura da lista", "No reading of the list")}</h2></div>
      <p>${e.delivery === "stale" ? t("O teste das conexões parou de gravar.", "The connection test stopped writing.") : e.reason === "home_assistant_unreachable" ? t("O MCP respondeu, mas não alcançou o Home Assistant.", "The MCP answered but did not reach Home Assistant.") : t("O teste ainda não recebeu a lista de entidades pelo MCP.", "The test has not received the entity list through the MCP yet.")}</p>`;
    const kinds = [["online", t("com leitura", "with a reading"), "good"], ["offline", t("fora do ar", "offline"), "bad"], ["gone", t("sumiram da casa", "gone from the house"), "bad"], ["error", t("com erro na leitura", "failed to read"), "bad"],
      ["late", t("com leitura atrasada", "with a late reading"), "warn"], ["empty", t("sem valor ainda", "without a value yet"), ""]].filter(([id]) => e[id] > 0);
    const wrong = ["offline", "gone", "error", "late"].reduce((sum, id) => sum + (e[id] ?? 0), 0), whole = e.delivery === "ok", s = a.services ?? {};
    const reach = [["ChatGPT", s.chatgpt, whole], ["Claude Duet", s.duet, e.duet_complete]], on = reach.filter(([, state, all]) => state === "ok" && all).map(([name]) => name);
    const step = (icon, name, text, kind) => `<div class="step ${kind}"><span><ha-icon icon="${icon}"></ha-icon></span><b>${name}</b><small>${text}</small></div>`;
    const row = (name, small, value, dot) => `<div class="row"><i class="${dot}"></i><span>${name}${small ? `<small>${small}</small>` : ""}</span><b>${value}</b></div>`;
    const problems = Array.isArray(e.problems) ? e.problems : [], label = Object.fromEntries(kinds.map(([id, text]) => [id, text]));
    const order = ["error", "gone", "offline", "late"].map((id) => [id, problems.filter((p) => p.kind === id)]).filter(([, own]) => own.length);
    return `<div class="big"><b>${fmt(total)}</b><span>${t("entidades da casa que a Eva lê pelo MCP", "house entities Eva reads through the MCP")}</span></div>
      <div class="steps">
        ${step("mdi:home-outline", t("Casa", "House"), wrong ? `${fmt(wrong)} ${t("com problema", "with a problem")}` : t("todas em dia", "all up to date"), wrong ? "warn" : "good")}
        ${step("mdi:connection", "MCP", whole ? t("todas entregues", "all delivered") : t(`${fmt(e.read)} de ${fmt(total)} entregues`, `${fmt(e.read)} of ${fmt(total)} delivered`), whole ? "good" : "bad")}
        ${step("mdi:robot-outline", "Eva", on.length ? on.join(t(" e ", " and ")) : t("nenhuma IA recebe agora", "no assistant receives it now"), on.length ? "good" : "bad")}
      </div>
      <div class="keys">${kinds.map(([id, text, tone]) => `<span><i class="${tone}"></i>${fmt(e[id])} ${text}</span>`).join("")}</div>
      ${order.map(([id, own]) => `<details data-group="${id}" ${open.includes(id) ? "open" : ""}><summary><ha-icon icon="mdi:alert-circle-outline"></ha-icon><b>${label[id][0].toUpperCase()}${label[id].slice(1)}</b><small>${fmt(e[id])}</small></summary>
        <ul>${own.map((p) => `<li><i class="${id === "late" ? "warn" : "bad"}"></i>${esc(this._hass.states[p.id]?.attributes.friendly_name ?? p.id)}</li>`).join("")}${e[id] > own.length ? `<li>${t(`e mais ${fmt(e[id] - own.length)}`, `and ${fmt(e[id] - own.length)} more`)}</li>` : ""}</ul></details>`).join("")}
      ${valid(e.waiting) ? row(t("Novas na casa, fora da lista", "New in the house, not in the list"), t("entram na revisão das 06:50", "added by the 06:50 review"), fmt(e.waiting), e.waiting ? "warn" : "good") : ""}
      <p>${e.tested_at ? `${whole ? t("Lista lida inteira", "Whole list read") : t("Lista incompleta, lida", "Incomplete list, read")} ${this.when(e.tested_at)}. ` : ""}${t("O teste repete a cada 15 minutos.", "The test repeats every 15 minutes.")}</p>`;
  }
  functions(tools, tested, open) {
    const t = this.t.bind(this), count = (...results) => tools.filter((tool) => results.includes(tool.result)).length, left = new Set(tools);
    const kinds = {ok: [t("com resposta no teste", "answered the test"), "good"], refused: [t("sem resposta até hoje", "never answered the test"), "warn"], failing: [t("sem resposta agora", "stopped answering"), "bad"],
      missing: [t("fora da lista", "gone from the list"), "bad"], listed: [t("só na lista, sem acionar", "only checked in the list"), "list"]};
    const groups = AI_GROUPS.map(([id, pt, eng, icon, rule]) => { const own = [...left].filter((tool) => rule.test(tool.name)); own.forEach((tool) => left.delete(tool)); return {id, name: t(pt, eng), icon, own}; }).filter((g) => g.own.length);
    return `<div class="big"><b>${fmt(tools.length - count("missing"))}</b><span>${t("funções da casa ao alcance do Claude ou do ChatGPT", "house functions within reach of Claude or ChatGPT")}</span></div>
      <div class="keys">${Object.entries(kinds).filter(([id]) => count(id)).map(([id, [text, tone]]) => `<span><i class="${tone}"></i>${fmt(count(id))} ${text}</span>`).join("")}</div>
      <div class="groups">${groups.map((g) => { const bad = g.own.filter((tool) => ["failing", "missing"].includes(tool.result)).length;
        return `<details data-group="${g.id}" ${open.includes(g.id) || bad ? "open" : ""}><summary><ha-icon icon="${g.icon}"></ha-icon><b>${g.name}</b><small>${bad ? `${fmt(bad)} ${t("com problema", "with a problem")}` : fmt(g.own.length)}</small><i class="${bad ? "bad" : "good"}"></i></summary>
          <ul>${g.own.map((tool) => `<li><i class="${kinds[tool.result]?.[1] ?? ""}"></i>${esc(tool.name)}<small>${tool.claude && tool.chatgpt ? t("os dois", "both") : tool.claude ? "Claude" : tool.chatgpt ? "ChatGPT" : ""}</small></li>`).join("")}</ul></details>`; }).join("")}</div>
      <p>${t("As funções que só leem são chamadas de verdade a cada 15 minutos. As que mexem na casa, como luzes, portão e roteador, nunca são acionadas pelo teste.",
        "Functions that only read are really called every 15 minutes. The ones that act on the house, such as lights, gate and router, are never triggered by the test.")} ${tested ? `${t("Último teste", "Last test")}: ${this.when(tested)}.` : ""}</p>`;
  }
  incidents(list) {
    const t = this.t.bind(this), names = {vault_chatgpt: t("Cofre no ChatGPT", "Vault in ChatGPT"), vault_claude: t("Cofre no Claude", "Vault in Claude"), access: t("Acesso do Claude Duet", "Claude Duet access"), base: t("Claude e ChatGPT", "Claude and ChatGPT"), chatgpt: "ChatGPT e Dots", claude: "Claude", duet: "Claude Duet", tools: t("Função com erro", "Function failing"),
      catalog: t("Função fora da lista", "Function missing"), refresh: t("Ferramentas do ChatGPT", "ChatGPT tools"), report: t("Teste parado", "Test stopped")};
    if (AI_EN.includes(this.config.title)) names.chatgpt = "ChatGPT and Dots";
    const why = {service: t("serviço parado no Raspberry", "service stopped on the Raspberry"), no_contact: t("sem contato pela internet", "no contact through the internet"), no_tools: t("a casa não entregou as funções", "the house did not deliver the functions"),
      disabled: t("entrada desligada", "entry turned off"), incomplete: t("faltavam ferramentas", "tools were missing"), refresh: t("lista antiga, faltava o Refresh", "old list, Refresh was pending"), restart: t("lista antiga no túnel", "old list in the tunnel")};
    const lasted = (item) => { const m = Math.max(1, Math.round((Date.parse(item.end) - Date.parse(item.at)) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
    const now = list.filter((item) => !item.end).length;
    return `<div class="top"><i class="${now ? "bad" : "good"}"></i><h2>${now ? `${now} ${now === 1 ? t("problema aberto", "open problem") : t("problemas abertos", "open problems")}` : t("Nada fora do ar", "Nothing is down")}</h2></div>
      <p>${t("Uma falha confirmada por 2 minutos avisa no celular e na central do Home Assistant. Quando volta, o aviso some da central.", "A failure confirmed for 2 minutes notifies the phone and the Home Assistant notification centre. When it returns, the notice leaves the centre.")}</p>
      <div style="margin-top:14px">${list.slice(0, 6).map((item) => `<div class="row"><i class="${item.end ? "" : "bad"}"></i><span>${names[item.key] ?? esc(item.key)}<small>${why[item.reason] ?? ""}</small></span>
        <b>${item.end ? lasted(item) : t("agora", "now")}<small>${this.when(item.at)}</small></b></div>`).join("") || `<div class="row"><span class="muted">${t("Nenhuma queda registrada", "No drop recorded")}</span></div>`}</div>`;
  }
}
if (!customElements.get("ai-connections-card")) customElements.define("ai-connections-card", AiConnectionsCard);

// The plan of Claude, as in the Codex tab: the official limit, the pace of the week and the tokens of this host.
// Node-RED (uso_claude) reads, decides the level and projects; nothing is calculated here.
const CLAUDE_EN = ["Official plan limit", "Weekly window trend", "Usage recorded on this computer"];
class ClaudeUsageCard extends UsageCard {
  getCardSize() { return this.config.view === "local" ? 8 : 5; }
  entities() { return [this.config.entity]; }
  t(pt, eng) { return CLAUDE_EN.includes(this.config.title) ? eng : pt; }
  date(at, options = {weekday: "short", hour: "2-digit", minute: "2-digit"}) {
    return Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString(this.t("pt-BR", "en-GB"), {...options, timeZone: this._hass.config?.time_zone}) : "—";
  }
  left(at) {
    const m = Math.max(0, Math.round((Date.parse(at) - Date.now()) / 60000));
    return !Number.isFinite(m) ? "" : m < 60 ? `${m} min` : m < 2880 ? `${Math.floor(m / 60)} h${m % 60 && m < 600 ? ` ${m % 60} min` : ""}` : `${Math.round(m / 1440)} ${this.t("dias", "days")}`;
  }
  count(v) {
    if (!valid(v)) return "—";
    const [unit, name] = v >= 1e9 ? [1e9, this.t("bi", "bn")] : v >= 1e6 ? [1e6, this.t("mi", "M")] : v >= 1e3 ? [1e3, this.t("mil", "k")] : [1, ""];
    const n = v / unit;
    return `${fmt(n, unit > 1 && n < 100 ? 1 : 0)}${name ? ` <em>${name}</em>` : ""}`;
  }
  render() {
    const s = this._hass.states[this.config.entity], a = s && !["unknown", "unavailable"].includes(s.state) ? s.attributes : null, t = this.t.bind(this);
    const body = !a ? `<div class="empty">${t("Ainda sem leitura do uso do Claude", "No reading of the Claude usage yet")}</div>` : {trend: () => this.trend(a), local: () => this.local(a)}[this.config.view]?.() ?? this.limit(a);
    this.shadowRoot.innerHTML = `<style>${STYLE}
      em{font-style:normal;font-size:.6em;font-weight:400;color:var(--secondary-text-color)}
      .good{--tone:var(--success-color,#43a047)}.warn{--tone:var(--warning-color,#ffa600)}.bad{--tone:var(--error-color,#db4437)}.none{--tone:var(--disabled-text-color)}
      .window+.window{margin-top:20px;padding-top:18px;border-top:1px solid var(--divider-color)}
      .line{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.line b{font-weight:600;font-size:15px}.line>small{font-size:13px;text-align:right}
      .big{font-size:38px;font-weight:600;line-height:1.25;letter-spacing:-1px}.big em{font-size:15px;letter-spacing:0}
      .meter{position:relative;height:10px;margin:6px 0 8px;border-radius:5px;background:color-mix(in srgb,var(--secondary-text-color) 22%,transparent)}
      .meter i{position:absolute;inset:0 auto 0 0;border-radius:5px;background:var(--tone)}.meter u{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--card-background-color)}
      .word{display:inline-flex;align-items:center;gap:7px;font-size:13px}.word::before{content:"";width:9px;height:9px;border-radius:50%;background:var(--tone)}
      p{margin:14px 0 0;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
      .answer{display:flex;align-items:center;gap:12px}.answer span{display:grid;place-items:center;flex:none;width:44px;height:44px;border-radius:50%;color:var(--tone);background:color-mix(in srgb,var(--tone) 18%,transparent)}
      .answer b{display:block;font-size:22px;font-weight:600;letter-spacing:-.2px}.answer small{font-size:13px}
      .facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 18px;margin-top:18px}.facts small{display:block;font-size:13px}.facts b{font-size:24px;font-weight:600;line-height:1.4;white-space:nowrap}
      .plot{margin-top:18px}
      .local .facts{margin-top:0}@container(min-width:640px){.local .facts{grid-template-columns:repeat(4,minmax(0,1fr))}}
    </style><ha-card class="${this.config.view ?? "limit"}">${body}</ha-card>`;
    this.after?.(); this.after = null;
  }
  why(a) {
    return {login_or_service: this.t("O Claude Code deste servidor pediu login ou o serviço não respondeu.", "Claude Code on this server asked for a login or the service did not answer."),
      answer_changed: this.t("O Claude Code respondeu num formato novo, que a casa ainda não lê.", "Claude Code answered in a new format the house cannot read yet."),
      program_failed: this.t("O Claude Code não abriu neste servidor.", "Claude Code did not open on this server."), no_answer: this.t("O Claude Code não respondeu.", "Claude Code did not answer."),
      no_file: this.t("O coletor ainda não gravou nenhuma leitura.", "The collector has not written a reading yet."), old_reading: this.t("O coletor parou de gravar.", "The collector stopped writing.")}[a.reason] ?? "";
  }
  limit(a) {
    const t = this.t.bind(this), known = a.last_known ?? {};
    const one = (name, used, level, reset, last) => {
      const [word, tone] = {normal: ["Normal", "good"], warning: [t("Atenção", "Attention"), "warn"], critical: [t("Quase no fim", "Almost over"), "bad"]}[level] ?? [t("Sem leitura atual", "No current reading"), "none"];
      return `<div class="window ${tone}"><div class="line"><b>${name}</b><span class="word">${word}</span></div>
        <div class="big">${valid(used) ? `${fmt(100 - used)}% <em>${t("disponível", "available")}</em>` : "—"}</div>
        <div class="meter" role="img" aria-label="${valid(used) ? `${fmt(used)}% ${t("usado", "used")}` : word}"><i style="width:${valid(used) ? used : 0}%"></i>${[a.warning_percent, a.critical_percent].map((v) => `<u style="left:${v}%"></u>`).join("")}</div>
        <div class="line"><small>${valid(used) ? `${fmt(used)}% ${t("usado", "used")}` : valid(last) ? `${t("último valor conhecido", "last known value")}: ${fmt(last)}% ${t("usado", "used")}` : ""}</small>
          <small>${reset ? `${t("renova em", "renews in")} ${this.left(reset)} · ${this.date(reset)}` : ""}</small></div></div>`;
    };
    return `${one(t("Semana", "Week"), a.week_used, a.week_level, a.week_resets_at, known.week)}${one(t("Sessão de 5 horas", "5-hour session"), a.session_used, a.session_level, a.session_resets_at, known.session)}
      ${(a.models ?? []).map((m) => `<p>${esc(m.name)}: ${fmt(m.used)}% ${t("usado na semana", "used this week")}</p>`).join("")}
      <p>${a.reason ? `${this.why(a)} ` : ""}${a.read_at ? `${t("Lido", "Read")} ${this.date(a.read_at)}. ` : ""}${t("Vale para a conta toda: celular, computador, casa e Claude Duet.", "Covers the whole account: phone, computer, house and Claude Duet.")}</p>`;
  }
  trend(a) {
    const t = this.t.bind(this), ready = valid(a.projected), ends = a.runs_out_at;
    const [title, text, icon, tone] = !valid(a.week_used) ? [t("Sem leitura atual", "No current reading"), t("a conta volta com a próxima leitura", "the forecast returns with the next reading"), "mdi:help-circle-outline", "none"]
      : !ready ? [t("Cedo para projetar", "Too early to project"), t("faltam algumas horas de semana", "a few more hours of the week are needed"), "mdi:timer-sand", "none"]
      : ends ? [t("Não aguenta até renovar", "Will not last until it renews"), `${t("neste ritmo, acaba", "at this pace, it runs out")} ${this.date(ends)}`, "mdi:alert-outline", "bad"]
      : [t("Aguenta até renovar", "Lasts until it renews"), `${t("devem sobrar", "about")} ${fmt(100 - a.projected)}%${t("", " should be left")}`, "mdi:check", "good"];
    const fact = (label, value, note) => `<div><small>${label}</small><b>${value}</b><small>${note}</small></div>`;
    return `<div class="answer ${tone}"><span><ha-icon icon="${icon}"></ha-icon></span><div><b>${title}</b><small>${text}</small></div></div>
      <div class="facts">${fact(t("Semana decorrida", "Week elapsed"), valid(a.week_elapsed) ? `${fmt(a.week_elapsed)}%` : "—", a.week_resets_at ? `${t("faltam", "")} ${this.left(a.week_resets_at)}${t("", " left")}`.trim() : "")}
        ${fact(t("Ritmo", "Pace"), valid(a.pace_per_day) ? `${fmt(a.pace_per_day, 1)}%` : "—", t("por dia", "per day"))}
        ${fact(t("Ritmo que cabe", "Pace that fits"), valid(a.fits_per_day) ? `${fmt(a.fits_per_day, 1)}%` : "—", t("por dia, até renovar", "per day, until renewal"))}
        ${fact(t("Projeção ao renovar", "Projected at renewal"), ready ? `${fmt(a.projected)}%` : "—", ready ? a.projected > 100 ? t("passa do limite", "goes over the limit") : t("do limite", "of the limit") : "")}</div>`;
  }
  local(a) {
    const t = this.t.bind(this), values = a.days?.values ?? [], first = Date.parse(a.days?.first), color = TONES.violet, W = Math.max(240, this.width - 44), H = this.width >= 780 ? 220 : 180;
    const fact = (label, value, note) => `<div><small>${label}</small><b>${value}</b><small>${note}</small></div>`;
    const facts = `<div class="facts">${fact(t("Hoje", "Today"), this.count(a.tokens_today), "tokens")}${fact(t("Média por hora", "Average per hour"), this.count(a.tokens_per_hour_7d), t("últimos 7 dias", "last 7 days"))}
      ${fact(t("Total guardado", "Total kept"), this.count(a.tokens_total), valid(a.tokens_cached) && a.tokens_total > 0 ? `${fmt(a.tokens_cached / a.tokens_total * 100)}% ${t("vindos do cache", "from the cache")}` : "")}
      ${fact(t("Escritos pelo Claude", "Written by Claude"), this.count(a.tokens_output), valid(a.sessions) ? `${fmt(a.sessions)} ${t("conversas guardadas", "conversations kept")}` : "")}</div>`;
    const note = `<p>${a.last_local_at ? `${t("Última conversa aqui", "Last conversation here")}: ${this.date(a.last_local_at, {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"})}. ` : ""}${t("Conta só as conversas do Claude Code neste Raspberry; o limite oficial conta tudo.", "Counts only the Claude Code conversations on this Raspberry; the official limit counts everything.")}</p>`;
    if (!values.some((v) => v > 0) || !Number.isFinite(first)) return `${facts}<div class="empty">${t("Ainda sem conversa registrada nos últimos 30 dias", "No conversation recorded in the last 30 days yet")}</div>${note}`;
    const date = (i, options = {day: "2-digit", month: "2-digit"}) => new Date(first + i * 86_400_000 + 43_200_000).toLocaleDateString(t("pt-BR", "en-GB"), {...options, timeZone: "UTC"});
    const axis = scale(Math.max(...values) / 1e6), L = 40, B = 24, T = 14, slot = (W - L - 4) / values.length, y = (v) => T + (H - T - B) * (1 - v / 1e6 / axis.max), gap = Math.min(3, slot * .25), every = Math.ceil(values.length / (W < 460 ? 4 : 8)), last = values.length - 1;
    const bar = (v, i) => { if (!(v > 0)) return ""; const h = Math.max(2, H - B - y(v)), w = slot - gap, r = Math.min(4, w / 2, h);
      return `<path d="M${L + i * slot + gap / 2} ${H - B}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z" fill="${color}" opacity="${i === last ? 1 : .62}"/>`; };
    this.after = () => this.hover(this.shadowRoot.querySelector(".plot svg"), this.shadowRoot.querySelector(".tip"), (px) => {
      const i = Math.min(last, Math.max(0, Math.floor((px - L) / slot)));
      return {x: L + (i + .5) * slot, html: `<b>${this.count(values[i])} tokens</b> · ${date(i, {weekday: "short", day: "2-digit", month: "2-digit"})}`};
    });
    return `${facts}<div class="plot"><small>${t("Milhões de tokens por dia · 30 dias", "Millions of tokens per day · 30 days")}</small><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t("Tokens por dia nos últimos 30 dias", "Tokens per day over the last 30 days")}">
      ${axis.marks.map((v) => `<line class="grid" x1="${L}" x2="${W - 4}" y1="${y(v * 1e6)}" y2="${y(v * 1e6)}"/><text x="${L - 7}" y="${y(v * 1e6) + 4}" text-anchor="end">${fmt(v, axis.digits)}</text>`).join("")}
      ${values.map(bar).join("")}${values.map((_, i) => (last - i) % every ? "" : `<text x="${L + (i + .5) * slot + (i === last ? slot / 2 : 0)}" y="${H - 5}" text-anchor="${i === last ? "end" : "middle"}">${date(i)}</text>`).join("")}
      <line class="cross" y1="${T}" y2="${H - B}"/></svg><div class="tip"></div></div>${note}`;
  }
}
if (!customElements.get("claude-usage-card")) customElements.define("claude-usage-card", ClaudeUsageCard);

// One line per device over seven days, on one scale. Devices without a reading come first,
// then the ones furthest below their own average; nothing is called good or bad here.
class SignalHistoryCard extends UsageCard {
  getCardSize() { return 9; }
  entities() { return this.config.devices.map((device) => device.entity); }
  // Hourly records, so a new reading of the history every 15 minutes is enough.
  async refresh() {
    if (this.busy || Date.now() - (this.readAt ?? 0) < 900_000) return;
    this.busy = true;
    this.readAt = Date.now();
    try {
      this.rows = await this._hass.callWS({type: "recorder/statistics_during_period", period: "hour",
        statistic_ids: this.entities(), types: ["mean", "min"], start_time: new Date(Date.now() - 7 * 86_400_000).toISOString()});
    } catch { this.rows ??= {}; }
    this.busy = false;
    this.draw();
  }
  render() {
    const en = this.config.title === "Signal by device", t = (pt, eng) => en ? eng : pt;
    const end = Date.now(), start = end - 7 * 86_400_000, zone = this._hass.config.time_zone;
    const when = (time) => new Date(time).toLocaleString("pt-BR", {day: "2-digit", month: "2-digit", hour: "2-digit", timeZone: zone}).replace(", ", " · ") + "h";
    const list = this.config.devices.map((device) => {
      const rows = (this.rows?.[device.entity] ?? []).filter((row) => valid(row.mean)), now = this.value(device.entity);
      const average = rows.length ? rows.reduce((sum, row) => sum + row.mean, 0) / rows.length : null;
      return {...device, rows, now, average, change: valid(now) && average !== null ? Math.round(Number(now) - average) : null,
        low: rows.length ? rows.reduce((a, b) => (b.min < a.min ? b : a)) : null};
    }).sort((a, b) => (valid(a.now) - valid(b.now)) || ((a.change ?? 0) - (b.change ?? 0)));
    const top = scale(Math.max(60, ...list.flatMap((d) => d.rows.map((r) => r.mean)))).max;
    const wide = this.width >= 640, W = Math.max(180, wide ? this.width - 44 - 484 : this.width - 44), H = 42;
    const x = (time) => 5 + (W - 10) * (time - start) / (end - start), y = (v) => 4 + (H - 8) * (1 - v / top);
    const chart = (d) => {
      const points = [];
      d.rows.forEach((row, i) => {
        if (i && row.start - d.rows[i - 1].start > 3 * 3_600_000) points.push([x(row.start), null]);
        points.push([x(row.start), y(row.mean)]);
      });
      return `<div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(d.name)}, ${t("7 dias", "7 days")}">
        <line class="grid" x1="0" x2="${W}" y1="${H - 4}" y2="${H - 4}"/>
        ${d.average === null ? "" : `<line x1="0" x2="${W}" y1="${y(d.average)}" y2="${y(d.average)}" stroke="var(--secondary-text-color)" stroke-width="1.5" stroke-dasharray="6 4" opacity=".7"/>`}
        <path d="${path(points)}" fill="none" stroke="${TONES.teal}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <line class="cross" y1="0" y2="${H}"/>
        ${d.low ? `<circle cx="${x(d.low.start)}" cy="${y(d.low.mean)}" r="4" fill="${TONES.teal}" stroke="var(--card-background-color)" stroke-width="2"/>` : ""}</svg><div class="tip"></div></div>`;
    };
    const change = (d) => d.change === null ? "—" : d.change === 0 ? t("na média", "at average")
      : `${d.change < 0 ? "▼" : "▲"} ${fmt(Math.abs(d.change))} <small>${d.change < 0 ? t("abaixo", "below") : t("acima", "above")}</small>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{padding:12px 22px}
      .device{display:grid;grid-template-columns:1fr auto auto;gap:4px 14px;align-items:center;width:100%;padding:12px 0;border-radius:0;
        border-top:1px solid var(--divider-color);font-variant-numeric:tabular-nums}
      .device:first-of-type{border-top:0}
      .device .plot{grid-column:1/-1}
      .device>small{grid-column:1/-1}
      .name{font-weight:500;font-size:14px}
      .now{font-size:21px;font-weight:600;text-align:right;min-width:44px}
      .now.none{font-size:13px;font-weight:500;color:var(--warning-color)}
      .change{font-size:14px;min-width:92px;text-align:right}
      small{font-size:12px}
      .head{display:none}
      @container(min-width:640px){
        .device,.head{display:grid;grid-template-columns:170px 1fr 80px 104px 82px;gap:16px;padding:7px 0;align-items:center}
        .device .plot,.device>small{grid-column:auto}
        .plot{order:1}.now{order:2}.change{order:3}.device>small{order:4;text-align:right}
        .device>small span{display:none}
        .head{font-size:12px;color:var(--secondary-text-color);text-align:right;padding-bottom:4px}
        .head>:first-child,.head>:nth-child(2){text-align:left}
        .device:nth-of-type(2){border-top:0}}
    </style><ha-card><div class="head"><span>${t("Aparelho", "Device")}</span><span><span class="key dash" style="border-color:var(--secondary-text-color)"></span>${t("7 dias, com a média de cada um", "7 days, with each one's average")}</span>
      <span>${t("Agora", "Now")}</span><span>${t("Contra a média", "Against average")}</span><span>${t("Menor", "Lowest")}</span></div>
      ${list.map((d, i) => `<div class="device"><button class="name" data-i="${i}">${esc(d.name)}</button>
        ${valid(d.now) ? `<span class="now">${fmt(d.now)}</span>` : `<span class="now none">${t("Sem sinal medido", "No signal read")}</span>`}
        <span class="change">${change(d)}</span>${chart(d)}
        <small>${d.low ? `<span>${t("Menor", "Lowest")}: </span>${fmt(d.low.min)}<br>${when(d.low.start)}` : "—"}</small></div>`).join("")}</ha-card>`;
    this.shadowRoot.querySelectorAll(".device").forEach((node, i) => {
      const d = list[i];
      node.querySelector(".name").addEventListener("click", () => this.more(d.entity));
      if (!d.rows.length) return;
      this.hover(node.querySelector("svg"), node.querySelector(".tip"), (px) => {
        const time = start + (px - 5) / (W - 10) * (end - start);
        const row = d.rows.reduce((a, b) => (Math.abs(b.start - time) < Math.abs(a.start - time) ? b : a));
        return {x: x(row.start), html: `<b>${fmt(row.mean)}</b> LQI · ${when(row.start)}`};
      }, W);
    });
  }
}
if (!customElements.get("signal-history-card")) customElements.define("signal-history-card", SignalHistoryCard);

// Five lanes at most, checked for colour blindness side by side, in light and dark.
const LANES = [...PHASES, "#7a6bd8", "#3a8a2e"];
// When something was on or open: one row per day, hours across, and the exact times in words.
class DayTimesCard extends UsageCard {
  getCardSize() { return 6; }
  setConfig(config) { super.setConfig({...config, devices: config.entities}); }
  // A sensor still to be installed ("optional") takes no lane until it exists; each one keeps its own colour.
  items() {
    return this.config.entities.map((item, i) => ({...item, tone: this.config.entities.length === 1 ? TONES[this.config.color] ?? LANES[0] : LANES[i]}))
      .filter((item) => !item.optional || this._hass.states[item.entity]);
  }
  entities() { return this.items().map((item) => item.entity); }
  async refresh() {
    const now = this.entities().map((id) => this.value(id)).join();
    if (this.busy || (now === this.last && Date.now() - (this.readAt ?? 0) < 300_000)) return;
    this.busy = true;
    this.last = now;
    this.readAt = Date.now();
    try {
      this.log = await this._hass.callWS({type: "history/history_during_period", entity_ids: this.entities(),
        start_time: new Date(this.midnight(this.config.days - 1)).toISOString(), minimal_response: true, no_attributes: true});
      this.failed = false;
    } catch { this.failed = true; }
    this.busy = false;
    this.draw();
  }
  midnight(back) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {timeZone: this._hass.config.time_zone, hourCycle: "h23",
      hour: "2-digit", minute: "2-digit", second: "2-digit"}).formatToParts(Date.now()).map(({type, value}) => [type, Number(value)]));
    return Math.floor(Date.now() / 1000) * 1000 - (p.hour * 3600 + p.minute * 60 + p.second) * 1000 - back * 86_400_000;
  }
  render() {
    const c = {...this.config, entities: this.items()}, en = c.label === "Times", t = (pt, eng) => en ? eng : pt, DAY = 86_400_000, end = Date.now();
    const clock = (time) => new Date(time).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit", timeZone: this._hass.config.time_zone});
    const date = (time) => new Date(time).toLocaleDateString(en ? "en-GB" : "pt-BR",
      {weekday: "short", day: "2-digit", month: "2-digit", timeZone: this._hass.config.time_zone}).replace(".", "").replace(",", "");
    const long = (ms) => { const min = Math.round(ms / 60_000); return min < 1 ? "< 1 min" : min < 60 ? `${min} min` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`; };
    const spans = c.entities.map((item, lane) => {
      const list = this.log?.[item.entity] ?? [];
      return list.map((entry, i) => ({lane, from: entry.lu * 1000, to: list[i + 1] ? list[i + 1].lu * 1000 : end, open: !list[i + 1],
        kind: entry.s === (item.active ?? "on") ? "on" : ["unknown", "unavailable"].includes(entry.s) ? "none" : null})).filter((span) => span.kind);
    }).flat();
    const W = Math.max(200, this.width - 44 - 74 - (this.width >= 520 ? 104 : 62)), lanes = c.entities.length, lane = lanes > 1 ? 9 : 20, H = lanes * lane + (lanes - 1) * 2;
    const step = W < 330 ? 6 : 3;
    const days = Array.from({length: c.days}, (_, back) => {
      const start = this.midnight(back), stop = start + DAY;
      const own = spans.filter((s) => s.to > start && s.from < stop).map((s) => ({...s, a: Math.max(s.from, start), b: Math.min(s.to, stop)}));
      const on = own.filter((s) => s.kind === "on"), total = on.reduce((sum, s) => sum + s.b - s.a, 0);
      const marks = own.map((s) => {
        const x = W * (s.a - start) / DAY, w = Math.max(s.kind === "on" ? 3 : 1, W * (s.b - s.a) / DAY);
        return `<rect x="${Math.min(x, W - w)}" y="${s.lane * (lane + 2)}" width="${w}" height="${lane}" rx="${Math.min(3, w / 2)}" ${s.kind === "on" ? `fill="${c.entities[s.lane].tone}"` : 'class="none"'}/>`;
      }).join("");
      const future = back === 0 ? `<rect class="future" x="${W * (end - start) / DAY}" y="0" width="${W * (stop - end) / DAY}" height="${H}"/>` : "";
      return {start, on, html: `<div class="day"><span>${back === 0 ? t("Hoje", "Today") : date(start + DAY / 2)}</span><div class="plot"><svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${date(start + DAY / 2)}: ${on.length} ${t("vezes", "times")}">
        <rect class="base" width="${W}" height="${H}" rx="4"/>${Array.from({length: 24 / step - 1}, (_, i) => `<line class="grid" x1="${W * (i + 1) * step / 24}" x2="${W * (i + 1) * step / 24}" y1="0" y2="${H}"/>`).join("")}${future}${marks}<line class="cross" y1="0" y2="${H}"/></svg><div class="tip"></div></div>
        <span class="sum">${on.length ? `<b>${on.length}×</b>${lanes > 1 ? "" : `<i> · ${long(total)}</i>`}` : "—"}</span></div>`};
    });
    const recent = spans.filter((s) => s.kind === "on").sort((a, b) => b.from - a.from).slice(0, 8);
    const today = this.midnight(0);
    const words = (s) => `${s.from >= today ? t("Hoje", "Today") : date(s.from)} <b>${clock(s.from)}${s.open ? ` ${t("até agora", "until now")}` : `–${clock(s.to)}`}</b> <small>${long(s.to - s.from)}</small>`;
    const key = (i) => `<span class="dot" style="background:${c.entities[i].tone}"></span>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      h3{margin:0 0 14px;font-size:16px;font-weight:500}
      .legend{display:flex;flex-wrap:wrap;gap:6px 18px;margin:-4px 0 14px;font-size:13px}
      .dot{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:7px}
      .day,.axis{display:grid;grid-template-columns:64px 1fr 94px;gap:10px;align-items:center;padding:4px 0;font-size:13px;font-variant-numeric:tabular-nums}
      .day>span:first-child{color:var(--secondary-text-color)}
      .sum{text-align:right;color:var(--secondary-text-color)}
      .sum b{color:var(--primary-text-color);font-weight:600}
      .sum i{font-style:normal}
      .base{fill:color-mix(in srgb,var(--primary-text-color) 7%,transparent)}
      .future{fill:var(--card-background-color);opacity:.75}
      .none{fill:var(--secondary-text-color);opacity:.28}
      .axis div{display:flex;justify-content:space-between;font-size:12px;color:var(--secondary-text-color)}
      .tip{top:auto;bottom:calc(100% + 4px)}
      .recent{display:grid;grid-template-columns:repeat(auto-fill,minmax(215px,1fr));gap:7px 18px;margin-top:14px;padding-top:14px;
        border-top:1px solid var(--divider-color);font-size:13px;font-variant-numeric:tabular-nums}
      .recent b{font-weight:600}
      .recent small{margin-left:3px}
      @container(max-width:519px){.day,.axis{grid-template-columns:64px 1fr 42px}.sum i{display:none}}
    </style><ha-card>${c.title ? `<h3>${esc(c.title)}</h3>` : ""}
      ${lanes > 1 ? `<div class="legend">${c.entities.map((item, i) => `<span>${key(i)}${esc(item.name)}</span>`).join("")}</div>` : ""}
      ${!this.log ? `<div class="empty">${this.failed ? t("Histórico indisponível", "History unavailable") : t("Carregando…", "Loading…")}</div>` : `
      ${days.map((d) => d.html).join("")}
      <div class="axis"><span></span><div>${Array.from({length: 24 / step + 1}, (_, i) => `<span>${i * step}h</span>`).join("")}</div><span></span></div>
      ${recent.length ? `<div class="recent">${recent.map((s) => `<span>${lanes > 1 ? key(s.lane) : ""}${words(s)}</span>`).join("")}</div>`
        : `<div class="recent"><span class="muted">${esc(c.text ?? t("Nenhuma vez neste período", "Not once in this period"))}</span></div>`}`}</ha-card>`;
    this.shadowRoot.querySelectorAll(".day").forEach((node, i) => {
      const d = days[i];
      this.hover(node.querySelector("svg"), node.querySelector(".tip"), (px) => {
        const time = d.start + px / W * DAY, slack = DAY * 5 / W;
        if (time > end + slack) return null;
        const hit = d.on.filter((s) => time >= s.a - slack && time <= s.b + slack);
        return {x: Math.max(0, Math.min(W, px)), html: hit.length ? hit.map((s) => `${lanes > 1 ? key(s.lane) + esc(c.entities[s.lane].name) + " · " : ""}${words(s)}`).join("<br>") : clock(time)};
      }, W);
    });
  }
}
if (!customElements.get("day-times-card")) customElements.define("day-times-card", DayTimesCard);

// A place kept ready for a backlog item: says what will be there, until the real cards replace it.
class ReservedPlaceCard extends HTMLElement {
  getCardSize() { return 1; }
  setConfig(config) {
    this.style.display = "block";
    if (!this.shadowRoot) this.attachShadow({mode: "open"});
    this.shadowRoot.innerHTML = `<style>
      .box{display:grid;grid-template-columns:24px 1fr;gap:2px 12px;align-items:center;box-sizing:border-box;height:100%;padding:12px 14px;
        border:1.5px dashed color-mix(in srgb,var(--secondary-text-color) 45%,transparent);border-radius:var(--ha-card-border-radius,12px);color:var(--secondary-text-color)}
      ha-icon{grid-row:span 3;--mdc-icon-size:22px}
      small{font-size:11px;font-weight:500;letter-spacing:.04em}
      b{font-size:14px;font-weight:500;color:var(--primary-text-color)}
      span{font-size:12px;line-height:1.35}
    </style><div class="box"><ha-icon icon="${esc(config.icon ?? "mdi:hammer-wrench")}"></ha-icon>
      <small>${esc(config.label)}</small><b>${esc(config.title)}</b><span>${esc(config.text ?? "")}</span></div>`;
  }
}
if (!customElements.get("reserved-place-card")) customElements.define("reserved-place-card", ReservedPlaceCard);

// Doors, gates and windows: the drawing and one word say open or closed. Node-RED (monitoramento_cftv) decides the
// position and the warnings (sensor.security_overview); a place whose sensor is still to come says so.
const OPENING_ART = {
  garage: ['<path d="M5 26 32 9l27 17v31H5z"/><path class="fill" d="M14 31h36v26H14z"/><path class="cut" d="M14 37.5h36M14 44h36M14 50.5h36"/>',
    '<path d="M5 26 32 9l27 17v31H5z"/><path class="hole" d="M14 31h36v26H14z"/><path class="fill" d="M14 31h36v7H14z"/>'],
  gate: ['<path d="M7 12v46M57 12v46"/><path d="M12 20h40M12 50h40"/><path d="M18 16v38M27 16v38M37 16v38M46 16v38"/>',
    '<path d="M7 12v46M57 12v46"/><path class="fill" d="m10 18 17 6v35l-17-7z"/><path class="cut" d="M15.5 20v34M21.5 22v35"/>'],
  door: ['<path d="M14 58V7h36v51M6 58h52"/><path class="fill" d="M19 12h26v46H19z"/><circle class="knob" cx="40" cy="36" r="2.4"/>',
    '<path d="M14 58V7h36v51M6 58h52"/><path class="hole" d="M19 12h26v46H19z"/><path class="fill" d="m19 12 15 5v45l-15-4z"/><circle class="knob" cx="30.5" cy="39" r="2"/>'],
  window: ['<path d="M9 10h46v44H9zM5 58h54"/><path class="pane" d="M14 15h16v34H14zM34 15h16v34H34z"/>',
    '<path d="M9 10h46v44H9zM5 58h54"/><path class="fill" d="m14 15 9 5v34l-9-5zM50 15l-9 5v34l9-5z"/>'],
};
// A door or window sensor paired with any other name also counts: an open window may never hide behind "everything closed".
// One that lost its state is still in the registry: it stays here, not confirmed, instead of vanishing as if it were shut.
const openingsSeen = new Set();
const isOpening = (hass, id) => {
  const state = hass.states[id];
  if (state ? ["door", "window", "opening"].includes(state.attributes.device_class) : openingsSeen.has(id) || /_contact$/.test(id)) return Boolean(openingsSeen.add(id));
  return false;
};
const extraOpenings = (hass, known) => [...new Set([...Object.keys(hass.states), ...Object.keys(hass.entities ?? {})])].filter((id) => {
  const entry = hass.entities?.[id];
  return /^binary_sensor\./.test(id) && !known.includes(id) && isOpening(hass, id) && entry && !entry.hidden && !entry.entity_category
    && hass.devices?.[entry.device_id]?.identifiers?.some((item) => String(item[1]).startsWith("zigbee2mqtt_"));
}).map((id) => {
  const entry = hass.entities[id], device = hass.devices[entry.device_id];
  return {id, area: entry.area_id || device.area_id, name: device.name_by_user || device.name || hass.states[id]?.attributes.friendly_name || id,
    position: openingPosition(hass.states[id])}; // Nobody evaluated it yet: it can only say "open" or "not confirmed".
});
// A place only counts as closed while its own sensor says so now and Node-RED agrees. The evaluation alone may be older
// than a sensor that stopped answering.
const openingPosition = (contact, evaluated) => contact?.state === "on" ? "not_closed" : contact?.state === "off" && evaluated === "closed" ? "closed" : null;
class OpeningsCard extends UsageCard {
  getCardSize() { return 6; }
  setConfig(config) {
    if (!config.places?.length) throw new Error("places is required");
    super.setConfig(config);
  }
  ids(place) {
    return {contact: `binary_sensor.${place.sensor}_contact`, tamper: `binary_sensor.${place.sensor}_tamper`, battery: `sensor.${place.sensor}_battery`,
      signal: `sensor.zigbee_coverage_${place.sensor}`, button: place.button_battery};
  }
  extra() { return extraOpenings(this._hass, this.config.places.map((place) => this.ids(place).contact)); }
  entities() { return [this.config.entity, ...this.config.places.flatMap((place) => Object.values(this.ids(place)).filter(Boolean)), ...this.extra().map((x) => x.id)]; }
  render() {
    const c = this.config, en = c.title === "Openings", t = (pt, eng) => en ? eng : pt, zone = this._hass.config.time_zone;
    const state = this._hass.states[c.entity], live = state && !["unknown", "unavailable"].includes(state.state);
    const stamp = (time) => {
      const date = new Date(time), day = (d) => d.toLocaleDateString("en-CA", {timeZone: zone});
      const clock = date.toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit", timeZone: zone});
      return day(date) === day(new Date()) ? clock : `${date.toLocaleDateString("pt-BR", {day: "2-digit", month: "2-digit", timeZone: zone})}, ${clock}`;
    };
    const reasons = {missing: t("Sensor sem leitura", "Sensor without a reading"), stale: t("Leitura antiga", "Old reading"), offline: t("Sensor fora do ar", "Sensor offline")};
    const warnings = {missing: reasons.missing, battery: t("Trocar a pilha", "Replace the battery")};
    const places = c.places.map((place) => {
      const id = this.ids(place), contact = this._hass.states[id.contact], r = live ? state.attributes[place.role] : null;
      const position = !contact ? this._hass.entities?.[id.contact] ? "unknown" : "future" : {closed: "closed", not_closed: "open"}[openingPosition(contact, r?.position)] ?? "unknown";
      return {...place, id, contact, r, position, kind: contact?.attributes.device_class === "window" ? "window" : place.kind ?? "door"};
    });
    const others = this.extra().map((x) => ({name: x.name, position: {closed: "closed", not_closed: "open"}[x.position] ?? "unknown"}));
    const count = (position) => [...places, ...others].filter((p) => p.position === position), open = count("open"), unknown = count("unknown"), blind = count("future");
    const names = (list) => list.map((p) => esc(p.name)).join(", ");
    const headline = open.length ? `${open.length} ${open.length === 1 ? t("lugar aberto", "place open") : t("lugares abertos", "places open")}`
      : unknown.length || !count("closed").length ? t("Falta confirmar", "Not confirmed")
      : blind.length ? t("Fechado onde há sensor", "Closed where there is a sensor") : t("Tudo fechado", "Everything closed");
    // "Everything closed" only with a closed reading from every place; the rest is always named here.
    const detail = [open.length ? names(open) : "", unknown.length ? `${open.length ? `${t("Falta confirmar", "Not confirmed")}: ` : ""}${names(unknown)}` : "",
      blind.length ? `${t("Sem sensor", "No sensor")}: ${names(blind)}` : ""].filter(Boolean).join(" · ");
    const tile = (p) => {
      const female = p.female, word = {closed: t(female ? "Fechada" : "Fechado", "Closed"), open: t(female ? "Aberta" : "Aberto", "Open"),
        unknown: t("Sem confirmação", "Not confirmed"), future: t("A construir", "To be constructed")}[p.position];
      const line = p.position === "future" ? t("Aparece aqui ao instalar o sensor", "Shows up here once the sensor is installed")
        : p.position === "unknown" ? !live ? t("Monitor parado", "Monitor stopped") : reasons[p.r?.quality] ?? t("Aguardando leitura", "Waiting for a reading")
        : p.r?.changed ? `${t("desde", "since")} ${stamp(p.r.changed)}` : "";
      const notes = [...new Set([...(p.r?.alerts ?? []).filter((a) => !(a === "missing" && p.position === "unknown")).map((a) => a === "prolonged" ? t(`${p.female ? "Aberta" : "Aberto"} há tempo demais`, "Open for too long") : warnings[a]), this.value(p.id.tamper) === "on" ? t("Sensor violado", "Sensor tampered with") : null].filter(Boolean))];
      const battery = this.value(p.id.battery), signal = this.value(p.id.signal), button = p.button_battery && this.value(p.button_battery);
      const facts = p.position === "future" ? [] : [valid(battery) ? `${t("Pilha", "Battery")} ${fmt(battery)}%` : "", signal && !["unknown", "unavailable"].includes(signal) ? `${t("Sinal", "Signal")} ${esc(this._hass.formatEntityState?.(this._hass.states[p.id.signal]) ?? signal)}` : "",
        valid(button) ? `${t("Botão", "Button")} ${fmt(button)}%` : ""].filter(Boolean);
      const art = OPENING_ART[p.kind][p.position === "open" ? 1 : 0];
      return `<div class="place ${p.position}"><button class="main" ${p.contact ? `data-more="${p.id.contact}"` : "disabled"}><svg viewBox="0 0 64 64" aria-hidden="true">${art}</svg>
        <span><small>${esc(p.name)}</small><b>${word}</b><small>${line}</small></span></button>
        ${notes.map((note) => `<p><ha-icon icon="mdi:alert"></ha-icon>${note}</p>`).join("")}
        ${facts.length || p.camera ? `<footer><span>${facts.join(" · ")}</span>${p.camera && p.contact ? `<a href="${esc(p.camera)}"><ha-icon icon="mdi:cctv"></ha-icon>${t("Câmera", "Camera")}</a>` : ""}</footer>` : ""}</div>`;
    };
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;margin-bottom:16px}
      .head b{font-size:28px;font-weight:600;letter-spacing:-.4px}.head small{font-size:14px}
      .places{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:12px}
      .place{display:flex;flex-direction:column;border-radius:16px;overflow:hidden;--tone:${TONES.teal};border:1px solid transparent;
        background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .place.open{--tone:var(--warning-color,#ffa600);border-color:color-mix(in srgb,var(--tone) 60%,transparent);background:color-mix(in srgb,var(--tone) 15%,transparent)}
      .place.unknown{--tone:var(--secondary-text-color)}
      .place.future{--tone:var(--secondary-text-color);background:none;border:1px dashed var(--divider-color)}
      .main{display:grid;grid-template-columns:64px 1fr;gap:16px;align-items:center;padding:16px;width:100%;flex:1}.main:disabled{cursor:default}
      .main:focus-visible{outline-offset:-3px}
      .main svg{width:64px;height:64px;fill:none;stroke:var(--tone);stroke-width:3;stroke-linejoin:round;stroke-linecap:round}
      .main .fill{fill:var(--tone);stroke-width:1.5}.main .cut{stroke:var(--card-background-color);stroke-width:2}.main .knob{fill:var(--card-background-color);stroke:none}
      .main .pane{fill:color-mix(in srgb,var(--tone) 35%,transparent);stroke-width:2}.main .hole{fill:color-mix(in srgb,var(--primary-text-color) 12%,transparent);stroke:none}
      .future svg,.unknown svg{opacity:.55}
      .main small{display:block;font-size:13.5px;line-height:1.4}.main b{display:block;font-size:22px;line-height:1.3;font-weight:600}
      .unknown .main b{font-size:18px}
      .future .main b{font-size:16px;font-weight:500;color:var(--secondary-text-color)}
      .place p{display:flex;gap:8px;align-items:center;margin:0;padding:0 16px 10px;font-size:13.5px;font-weight:500}.place p ha-icon{--mdc-icon-size:18px;color:var(--warning-color,#ffa600)}
      footer{display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:40px;padding:0 16px;font-size:12.5px;color:var(--secondary-text-color);
        border-top:1px solid var(--divider-color);font-variant-numeric:tabular-nums}
      footer a{display:flex;gap:5px;align-items:center;min-height:40px;color:var(--primary-color);text-decoration:none;font-weight:500}footer ha-icon{--mdc-icon-size:17px}
    </style><ha-card><div class="head"><b>${headline}</b><small>${detail}</small></div><div class="places">${places.map(tile).join("")}</div></ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => { node.onclick = () => this.more(node.dataset.more); });
  }
}
if (!customElements.get("openings-card")) customElements.define("openings-card", OpeningsCard);

// Garden soil: one tile per Zigbee soil sensor, found by its numeric soil moisture; light and temperature come from the
// same device. "dry" and "wet" only choose the word; watering is decided by Node-RED.
const soilDevices = (hass) => {
  const found = new Map();
  for (const id of Object.keys(hass.states)) {
    const entry = hass.entities?.[id];
    if (!id.startsWith("sensor.") || hass.states[id].attributes.device_class !== "moisture" || !entry?.device_id || entry.hidden) continue;
    if (hass.devices?.[entry.device_id]?.identifiers?.some((item) => String(item[1]).startsWith("zigbee2mqtt_"))) found.set(entry.device_id, id);
  }
  return found;
};
class GardenSoilCard extends UsageCard {
  getCardSize() { return 4; }
  setConfig(config) { super.setConfig({entity: "-", ...config}); }
  find() {
    const h = this._hass;
    return [...soilDevices(h)].map(([device, moisture]) => {
      const mine = Object.keys(h.entities).filter((id) => id.startsWith("sensor.") && h.entities[id].device_id === device && h.states[id]);
      const by = (kind) => mine.find((id) => h.states[id].attributes.device_class === kind);
      return {moisture, name: h.devices[device].name_by_user || h.devices[device].name || moisture, temperature: by("temperature"), light: by("illuminance"), battery: by("battery")};
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  entities() { this.found = this.find(); return this.found.flatMap((d) => [d.moisture, d.temperature, d.light, d.battery]).filter(Boolean); }
  async refresh() {
    const ids = this.find().map((d) => d.moisture), key = ids.join();
    if (!ids.length || this.busy || (key === this.asked && Date.now() - (this.readAt ?? 0) < 1_800_000)) return;
    this.busy = true;
    this.asked = key;
    this.readAt = Date.now();
    try {
      this.rows = await this._hass.callWS({type: "recorder/statistics_during_period", period: "hour", types: ["mean"], statistic_ids: ids,
        start_time: new Date(Date.now() - 7 * 86_400_000).toISOString()});
    } catch { this.rows ??= {}; }
    this.busy = false;
    this.draw();
  }
  render() {
    const c = this.config, en = c.title === "Garden soil", t = (pt, eng) => en ? eng : pt;
    if (!this.found.length) {
      this.shadowRoot.innerHTML = "";
      const box = document.createElement("reserved-place-card");
      box.setConfig({title: c.title, text: c.text, label: c.label, icon: "mdi:sprout"});
      this.shadowRoot.append(box);
      return;
    }
    const all = this.found.map((d) => {
      const raw = this.value(d.moisture), level = valid(raw) ? Number(raw) : null;
      return {...d, level, tone: level === null ? "none" : level < c.dry ? "dry" : level > c.wet ? "wet" : "good"};
    });
    const dry = all.filter((d) => d.tone === "dry"), wet = all.filter((d) => d.tone === "wet"), none = all.filter((d) => d.tone === "none"), names = (list) => list.map((d) => esc(d.name)).join(", ");
    const [headline, detail] = dry.length ? [t("Terra seca", "Dry soil"), dry] : wet.length ? [t("Terra encharcada", "Soaked soil"), wet] : none.length ? [t("Falta leitura", "Reading missing"), none] : [t("Terra com boa umidade", "Soil moisture is good"), []];
    const word = {dry: t("Seca", "Dry"), good: t("Boa", "Good"), wet: t("Encharcada", "Soaked"), none: t("Sem leitura", "No reading")};
    const curve = (d) => {
      const rows = (this.rows?.[d.moisture] ?? []).filter((r) => valid(r.mean));
      if (rows.length < 12) return "";
      const first = rows[0].start, last = rows.at(-1).start, line = path(rows.map((r) => [2 + 196 * (r.start - first) / (last - first), 3 + 34 * (1 - Math.min(100, r.mean) / 100)]));
      const days = Math.max(1, Math.round((last - first) / 86_400_000)), low = Math.min(...rows.map((r) => r.mean)), high = Math.max(...rows.map((r) => r.mean));
      return `<div class="week"><svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="${line}"/></svg><small>${days} ${days === 1 ? t("dia", "day") : t("dias", "days")}: ${t("de", "from")} ${fmt(low)}% ${t("a", "to")} ${fmt(high)}%</small></div>`;
    };
    const tile = (d) => {
      const fill = 25 * Math.min(100, d.level ?? 0) / 100, fact = (id, icon, digits, unit) => id && valid(this.value(id)) ? `<span><ha-icon icon="${icon}"></ha-icon>${fmt(this.value(id), digits)}${unit}</span>` : "";
      return `<div class="soil ${d.tone}"><button data-more="${esc(d.moisture)}"><svg viewBox="0 0 64 64" aria-hidden="true"><path class="leaf" d="M32 31V13M32 24c-9 1-14-4-14-11 9-1 14 4 14 11zM32 19c8 1 12-3 12-10-8-1-12 3-12 10z"/><path class="water" d="M10 ${58 - fill}h44v${fill}H10z"/><path d="M8 31h48v23a5 5 0 0 1-5 5H13a5 5 0 0 1-5-5z"/></svg>
        <span><small>${esc(d.name)}</small><b>${d.level === null ? "—" : `${fmt(d.level)}<em>%</em>`}</b><small>${word[d.tone]}</small></span></button>${curve(d)}
        <footer>${fact(d.temperature, "mdi:thermometer", 1, " °C")}${fact(d.light, "mdi:white-balance-sunny", 0, " lx")}${fact(d.battery, "mdi:battery", 0, "%")}</footer></div>`;
    };
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;margin-bottom:14px}.head b{font-size:28px;font-weight:600;letter-spacing:-.4px}.head small{font-size:14px}
      .grid2{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:12px}
      .soil{--tone:${TONES.teal};display:flex;flex-direction:column;border-radius:16px;border:1px solid transparent;overflow:hidden;background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .soil.dry{--tone:var(--warning-color,#ffa600);border-color:color-mix(in srgb,var(--tone) 60%,transparent);background:color-mix(in srgb,var(--tone) 15%,transparent)}
      .soil.wet{--tone:${TONES.blue};border-color:color-mix(in srgb,var(--tone) 60%,transparent)}
      .soil.none{--tone:var(--secondary-text-color);background:none;border:1px dashed var(--divider-color)}
      .soil button{display:flex;gap:16px;align-items:center;padding:16px;width:100%;flex:1}.soil button:focus-visible{outline-offset:-3px}
      .soil button svg{width:64px;height:64px;flex:none;fill:none;stroke:var(--tone);stroke-width:3;stroke-linejoin:round;stroke-linecap:round}.soil .water{fill:color-mix(in srgb,var(--tone) 45%,transparent);stroke:none}
      .soil small{display:block;font-size:13.5px;line-height:1.4}.soil b{display:block;font-size:30px;line-height:1.2;font-weight:600;font-variant-numeric:tabular-nums}.soil em{font-style:normal;font-size:17px;font-weight:500;margin-left:2px;color:var(--secondary-text-color)}
      .week{padding:0 16px 12px}.week svg{height:40px;fill:none;stroke:var(--tone);stroke-width:2;stroke-linejoin:round}.week small{font-size:12.5px;margin-top:4px}
      footer{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:center;min-height:38px;padding:0 16px;border-top:1px solid var(--divider-color);font-size:13px;color:var(--secondary-text-color);font-variant-numeric:tabular-nums}
      footer span{display:flex;gap:5px;align-items:center}footer ha-icon{--mdc-icon-size:17px}
    </style><ha-card><div class="head"><b>${headline}</b><small>${names(detail)}</small></div><div class="grid2">${all.map(tile).join("")}</div></ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => { node.onclick = () => this.more(node.dataset.more); });
  }
}
if (!customElements.get("garden-soil-card")) customElements.define("garden-soil-card", GardenSoilCard);

// A Zigbee sensor paired later shows up by itself, with the native tile, in the place reserved for its kind.
// Readings only: a relay or any other command must be placed by hand and never appears here.
const PRESENCE = ["occupancy", "motion", "presence", "moving"];
class NewSensorsCard extends HTMLElement {
  setConfig(config) {
    if (!config.classes?.length) throw new Error("classes is required");
    this.config = config;
    this.style.display = "block";
    this.hidden = true;
  }
  getCardSize() { return 2; }
  set hass(hass) {
    this._hass = hass;
    const found = this.find(), key = found.join();
    if (key !== this.key) { this.key = key; this.build(found); }
    this.cards?.forEach((card) => { card.hass = hass; });
  }
  find() {
    const c = this.config, h = this._hass, skip = new Set(c.exclude ?? []);
    // Light measured by a presence sensor stays beside it, not in a second place.
    const kind = (id) => h.states[id].attributes.device_class;
    const soil = soilDevices(h); // garden soil has its own card; only its battery is shared
    const owned = new Set(Object.keys(h.states).filter((id) => PRESENCE.includes(kind(id))).map((id) => h.entities?.[id]?.device_id));
    const found = Object.keys(h.states).filter((id) => {
      if (!/^(binary_)?sensor\./.test(id) || skip.has(id)) return false;
      const state = h.states[id], entry = h.entities?.[id], device = h.devices?.[entry?.device_id];
      if (!c.classes.includes(state.attributes.device_class) || !entry || entry.hidden) return false;
      if (entry.entity_category && state.attributes.device_class !== "battery") return false;
      if (!device?.identifiers?.some((item) => String(item[1]).startsWith("zigbee2mqtt_"))) return false;
      if (state.attributes.device_class === "illuminance" && owned.has(entry.device_id)) return false;
      if (soil.has(entry.device_id) && state.attributes.device_class !== "battery") return false;
      if (c.below !== undefined) return state.state !== "" && Number(state.state) < c.below;
      return !c.active_only || state.state === "on";
    }).sort((a, b) => this.name(a).localeCompare(this.name(b)));
    if (!c.light) return found;
    const devices = new Set(found.map((id) => h.entities[id].device_id));
    const light = Object.keys(h.states).filter((id) => kind(id) === "illuminance" && devices.has(h.entities?.[id]?.device_id));
    return found.flatMap((id) => [id, ...light.filter((item) => h.entities[item].device_id === h.entities[id].device_id)]);
  }
  name(id) {
    const entry = this._hass.entities[id], device = this._hass.devices[entry.device_id];
    return device?.name_by_user || device?.name || this._hass.states[id].attributes.friendly_name || id;
  }
  async build(found) {
    const c = this.config, helpers = found.length ? await window.loadCardHelpers() : null;
    if (found.join() !== this.key) return;
    if (!found.length && c.text) { // the place is ready and says so until the first sensor is paired
      const box = document.createElement("reserved-place-card");
      box.setConfig({title: c.title, icon: c.icon, text: c.text, label: c.label === "Times" ? "To be constructed" : "A construir"});
      this.cards = [];
      this.replaceChildren(box);
      this.hidden = false;
      this.style.display = "block";
      this.dispatchEvent(new CustomEvent("card-visibility-changed", {detail: {value: true}, bubbles: true, composed: true}));
      return;
    }
    const empty = found.length === 0;
    const list = found.map((entity) => ({type: "tile", entity, name: this.name(entity), color: c.color, state_content: c.since && entity.startsWith("binary_") ? ["state", "last_changed"] : "state"}));
    const events = found.filter((entity) => entity.startsWith("binary_"));
    const charts = [];
    for (let i = 0; c.days && i < events.length; i += LANES.length) charts.push({type: "custom:day-times-card", label: c.label, days: c.days,
      entities: events.slice(i, i + LANES.length).map((entity) => ({entity, name: this.name(entity)}))});
    const make = (config) => { const card = helpers.createCardElement(config); card.hass = this._hass; return card; };
    const grid = document.createElement("div");
    grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,205px),1fr));gap:8px";
    const tiles = list.map(make), graphs = charts.map(make);
    grid.append(...tiles);
    graphs.forEach((card) => { card.style.marginTop = "8px"; });
    const heading = found.length ? [make({type: "heading", heading: c.title, icon: c.icon})] : [];
    heading.forEach((card) => { card.style.cssText = "display:block;margin-bottom:8px"; });
    this.cards = [...heading, ...tiles, ...graphs];
    this.replaceChildren(...heading, grid, ...graphs);
    this.hidden = empty;
    this.style.display = empty ? "none" : "block";
    this.dispatchEvent(new CustomEvent("card-visibility-changed", {detail: {value: !empty}, bubbles: true, composed: true}));
  }
}
NewSensorsCard.prototype.connectedWhileHidden = true;
if (!customElements.get("new-sensors-card")) customElements.define("new-sensors-card", NewSensorsCard);

// A battery drawn with its charge; "lead" is the car and UPS shape, the others a small cell.
const batteryArt = (level, lead) => {
  const part = Math.max(0, Math.min(100, Number(level) || 0)) / 100;
  return lead ? `<svg viewBox="0 0 84 64" aria-hidden="true"><path d="M18 14V7h10v7M56 14V7h10v7"/><rect x="5" y="14" width="74" height="44" rx="7"/>
      ${part ? `<rect class="fill" x="11" y="20" width="${(62 * part).toFixed(1)}" height="32" rx="3"/>` : ""}</svg>`
    : `<svg viewBox="0 0 40 64" aria-hidden="true"><path d="M15 8V4h10v4"/><rect x="5" y="8" width="30" height="52" rx="7"/>
      ${part ? `<rect class="fill" x="10" y="${(55 - 42 * part).toFixed(1)}" width="20" height="${(42 * part).toFixed(1)}" rx="3"/>` : ""}</svg>`;
};

// Batteries of the devices: a drawing, the charge and, for disposable cells, how much it fell in 30 days. The limit
// "low" is the one of the weekly notice in Node-RED (aviso_semanal_baterias); a test keeps both equal.
class BatteriesCard extends UsageCard {
  getCardSize() { return 6; }
  entities() { return [...this.config.devices.map((d) => d.entity), ...(this.config.elsewhere?.entities ?? [])]; }
  async refresh() {
    if (this.busy || Date.now() - (this.readAt ?? 0) < 3_600_000) return;
    this.busy = true;
    this.readAt = Date.now();
    try {
      this.rows = await this._hass.callWS({type: "recorder/statistics_during_period", period: "day", types: ["mean"],
        statistic_ids: this.config.devices.filter((d) => d.kind === "cell").map((d) => d.entity), start_time: new Date(Date.now() - 30 * 86_400_000).toISOString()});
    } catch { this.rows ??= {}; }
    this.busy = false;
    this.draw();
  }
  render() {
    const c = this.config, en = c.title === "Device batteries", t = (pt, eng) => en ? eng : pt;
    const kinds = {cell: t("Pilha", "Disposable battery"), rechargeable: t("Recarregável", "Rechargeable"), lead: t("Bateria do carro", "Car battery"), key: t("Pilha da chave do carro", "Car key battery")};
    const read = (d) => {
      const state = this.value(d.entity);
      if (d.kind === "key") return {...d, tone: {on: "low", off: "good"}[state] ?? "none"};
      return {...d, level: valid(state) ? Number(state) : null, tone: !valid(state) ? "none" : Number(state) < c.low ? "low" : "good"};
    };
    const all = c.devices.map(read).filter((d) => !(d.optional && d.tone === "none")), low = all.filter((d) => d.tone === "low"), none = all.filter((d) => d.tone === "none");
    const names = (list) => list.map((d) => esc(d.name)).join(", ");
    const headline = low.length ? `${low.length} ${low.length === 1 ? t("bateria baixa", "low battery") : t("baterias baixas", "low batteries")}`
      : none.length ? t("Falta leitura", "Reading missing") : t("Tudo com carga", "Everything charged");
    const trend = (d) => {
      const rows = (this.rows?.[d.entity] ?? []).filter((r) => valid(r.mean));
      if (rows.length < 7) return "";
      const first = rows[0].mean, change = Math.round(rows.at(-1).mean - first), top = rows[0].start, days = Math.round((rows.at(-1).start - top) / 86_400_000);
      const line = path(rows.map((r) => [2 + 96 * (r.start - top) / (rows.at(-1).start - top), 3 + 18 * (1 - r.mean / 100)]));
      const words = Math.abs(change) < 1 ? t(`Estável em ${days} dias`, `Steady in ${days} days`)
        : change < 0 ? t(`−${-change}% em ${days} dias`, `−${-change}% in ${days} days`) : t(`+${change}% em ${days} dias`, `+${change}% in ${days} days`);
      return `<footer><span>${words}</span><svg viewBox="0 0 100 24" aria-hidden="true"><path d="${line}"/></svg></footer>`;
    };
    const tile = (d) => {
      const key = d.kind === "key", big = d.tone === "none" ? t("Sem leitura", "No reading") : key ? (d.tone === "low" ? t("Trocar a pilha", "Replace the battery") : t("Boa", "Good")) : `${fmt(d.level)}<em>%</em>`;
      return `<div class="bat ${d.tone}"><button data-more="${esc(d.entity)}">${batteryArt(key ? (d.tone === "good" ? 100 : d.tone === "low" ? 12 : 0) : d.level, d.kind === "lead")}
        <span><small>${esc(d.name)}</small><b class="${key || d.tone === "none" ? "word" : ""}">${big}</b><small>${kinds[d.kind]}${d.tone === "low" && !key ? ` · ${d.kind === "cell" ? t("trocar", "replace") : t("carregar", "charge")}` : ""}</small></span></button>${d.kind === "cell" ? trend(d) : ""}</div>`;
    };
    const other = c.elsewhere, levels = (other?.entities ?? []).map((id) => this.value(id)).filter(valid).map(Number);
    const link = (href, icon, title, text) => `<a href="${esc(href)}"><ha-icon icon="${icon}"></ha-icon><span><b>${esc(title)}</b><small>${text}</small></span><ha-icon icon="mdi:chevron-right"></ha-icon></a>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .head{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;margin-bottom:14px}.head b{font-size:28px;font-weight:600;letter-spacing:-.4px}.head small{font-size:14px}
      .grid2{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,215px),1fr));gap:12px}
      .bat{--tone:${TONES.teal};display:flex;flex-direction:column;border-radius:16px;border:1px solid transparent;overflow:hidden;background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .bat.low{--tone:var(--warning-color,#ffa600);border-color:color-mix(in srgb,var(--tone) 60%,transparent);background:color-mix(in srgb,var(--tone) 15%,transparent)}
      .bat.none{--tone:var(--secondary-text-color);background:none;border:1px dashed var(--divider-color)}
      .bat button{display:flex;gap:16px;align-items:center;padding:16px;width:100%;flex:1}.bat button:focus-visible{outline-offset:-3px}
      .bat button svg{height:64px;width:auto;flex:none;fill:none;stroke:var(--tone);stroke-width:3;stroke-linejoin:round;stroke-linecap:round}.bat .fill{fill:var(--tone);stroke:none}
      .bat small{display:block;font-size:13.5px;line-height:1.4}.bat b{display:block;font-size:30px;line-height:1.2;font-weight:600;font-variant-numeric:tabular-nums}.bat b.word{font-size:20px;line-height:1.5}
      .bat em{font-style:normal;font-size:17px;font-weight:500;margin-left:2px;color:var(--secondary-text-color)}
      footer{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:38px;padding:0 16px;border-top:1px solid var(--divider-color);font-size:12.5px;color:var(--secondary-text-color)}
      footer svg{width:58px;height:20px;flex:none;fill:none;stroke:var(--tone);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
      nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:0 24px;margin-top:16px;border-top:1px solid var(--divider-color)}
      nav a{display:grid;grid-template-columns:24px 1fr 20px;gap:12px;align-items:center;min-height:56px;color:inherit;text-decoration:none}nav b{display:block;font-size:14px;font-weight:500}nav small{font-size:13px}nav ha-icon{color:var(--secondary-text-color)}
    </style><ha-card><div class="head"><b>${headline}</b><small>${low.length ? names(low) : names(none)}</small></div>
      <div class="grid2">${all.map(tile).join("")}</div>
      <nav>${other ? link(other.path, "mdi:door", other.name, levels.length ? t(`${levels.length} com leitura · a menor em ${fmt(Math.min(...levels))}%`, `${levels.length} with a reading · lowest at ${fmt(Math.min(...levels))}%`) : t("Sem leitura", "No reading")) : ""}
      ${c.phones ? link(c.phones.path, "mdi:cellphone", c.phones.name, t("No painel Manutenção", "In the Maintenance dashboard")) : ""}</nav></ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => { node.onclick = () => this.more(node.dataset.more); });
  }
}
if (!customElements.get("batteries-card")) customElements.define("batteries-card", BatteriesCard);

// The UPS joins by itself: the readings of the official Network UPS Tools integration (platform "nut"), found by their
// kind and not by a name that does not exist yet. Until then every reading is a dash and the card says so.
const UPS_READINGS = {status: "ups_status", charge: "battery_charge", runtime: "battery_runtime", input: "input_voltage", output: "output_voltage",
  load: "ups_load", power: "ups_realpower", cell: "battery_voltage", test: "ups_test_result", date: "battery_date"};
class UpsCard extends UsageCard {
  getCardSize() { return 6; }
  setConfig(config) { super.setConfig({entity: "-", ...config}); }
  find() {
    const entries = this._hass.entities ?? {}, mine = Object.keys(entries).filter((id) => id.startsWith("sensor.") && entries[id].platform === "nut" && this._hass.states[id]).sort();
    const device = mine.length ? entries[mine[0]].device_id : null, found = {};
    for (const [name, key] of Object.entries(UPS_READINGS)) found[name] = mine.find((id) => entries[id].device_id === device && entries[id].translation_key === key);
    return found;
  }
  entities() { this.found = this.find(); return Object.values(this.found).filter(Boolean); }
  async refresh() {
    const id = this.find().input;
    if (!id || this.busy || Date.now() - (this.readAt ?? 0) < 300_000) return;
    this.busy = true;
    this.readAt = Date.now();
    try {
      const rows = await this._hass.callWS({type: "recorder/statistics_during_period", period: "5minute", types: ["mean", "min", "max"],
        statistic_ids: [id], start_time: new Date(Date.now() - 86_400_000).toISOString()});
      this.rows = (rows[id] ?? []).filter((r) => valid(r.mean));
    } catch { this.rows ??= []; }
    this.busy = false;
    this.draw();
  }
  render() {
    const c = this.config, en = c.label === "To be constructed", t = (pt, eng) => en ? eng : pt, future = !this.entities().length, id = this.found;
    const text = (name) => { const v = this.value(id[name]); return v == null || ["unknown", "unavailable", ""].includes(v) ? null : v; };
    const unit = (name) => this._hass.states[id[name]]?.attributes?.unit_of_measurement;
    const flags = (text("status") ?? "").split(/\s+/).filter(Boolean), has = (flag) => flags.includes(flag), charge = valid(text("charge")) ? Number(text("charge")) : null;
    // Only what the device itself declares; the card sets no limit.
    const [tone, headline] = future ? ["none", t("À espera do nobreak", "Waiting for the UPS")] : !flags.length ? ["none", t("Sem leitura", "No reading")]
      : has("LB") || has("FSD") ? ["bad", t("Bateria no fim", "Battery almost empty")] : has("OFF") ? ["bad", t("Saída desligada", "Output off")]
      : has("OB") ? ["warn", t("Sem luz, na bateria", "Power out, on battery")]
      : has("RB") ? ["warn", t("Trocar a bateria", "Replace the battery")] : has("OVER") ? ["warn", t("Carga acima do limite", "Overloaded")] : has("ALARM") ? ["warn", t("Alarme no aparelho", "Alarm on the device")]
      : has("OL") ? ["good", has("CHRG") ? t("Na tomada, carregando", "On mains, charging") : t("Na tomada", "On mains")] : ["none", esc(flags.join(" "))];
    const seconds = valid(text("runtime")) ? Number(text("runtime")) * ({min: 60, h: 3600, d: 86400}[unit("runtime")] ?? 1) : null;
    const minutes = seconds === null ? null : Math.floor(seconds / 60);
    const runtime = minutes === null ? "—" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
    const number = (name, digits, u) => valid(text(name)) ? `${fmt(text(name), digits)} ${u}` : "—";
    const test = text("test"), health = has("RB") ? t("Trocar", "Replace") : !test ? "—" : /fail|error|bad/i.test(test) ? t("Reprovada", "Failed") : /pass|\bok\b|good/i.test(test) ? t("Boa", "Good") : esc(test);
    const date = text("date")?.replace(/^(\d{4})[/-](\d\d)[/-](\d\d)$/, "$3/$2/$1"), note = has("RB") ? t("o aparelho pede a troca", "the device asks for a new one") : test ? t("no último teste", "in the last test") : t("depende do modelo", "depends on the model");
    const facts = [["input", t("Tensão de entrada", "Input voltage"), number("input", 0, "V"), t("o que chega da rede", "what the grid delivers")], ["output", t("Tensão de saída", "Output voltage"), number("output", 0, "V"), t("o que vai aos aparelhos", "what the devices get")],
      ["load", t("Uso", "Load"), number("load", 0, "%"), valid(text("power")) ? `${fmt(text("power"))} W` : t("da capacidade", "of the capacity")],
      ["test", t("Saúde da bateria", "Battery health"), health, note], ["cell", t("Tensão da bateria", "Battery voltage"), number("cell", 1, "V"), date ? `${t("bateria de", "battery from")} ${esc(date)}` : t("medida no aparelho", "measured by the device")]];
    const mains = has("OL"), out = !future && flags.length && !has("OFF");
    const rows = this.rows ?? [], W = Math.max(220, this.width - 44), H = 132, L = 42;
    let chart = "";
    if (rows.length > 1) {
      const lo = Math.floor(Math.min(...rows.map((r) => r.min ?? r.mean)) / 5) * 5, hi = Math.max(lo + 10, Math.ceil(Math.max(...rows.map((r) => r.max ?? r.mean)) / 5) * 5);
      const end = Date.now(), start = end - 86_400_000, x = (v) => L + (W - L - 4) * (v - start) / (end - start), y = (v) => 8 + (H - 30) * (1 - (v - lo) / (hi - lo));
      const points = [];
      rows.forEach((r, i) => { if (i && r.start - rows[i - 1].start > 900_000) points.push([x(r.start), null]); points.push([x(r.start), y(r.mean)]); });
      const clock = (v) => new Date(v).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit", timeZone: this._hass.config.time_zone});
      this.plot = {x, clock, rows};
      chart = `<h3>${t("Tensão de entrada nas últimas 24 h", "Input voltage in the last 24 h")}</h3><div class="plot"><svg viewBox="0 0 ${W} ${H}" height="${H}">
        ${[lo, (lo + hi) / 2, hi].map((v) => `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fmt(v, v % 1 ? 1 : 0)}</text>`).join("")}
        ${[0, 1, 2, 3, 4].map((i) => { const v = start + i * 21_600_000; return `<text x="${x(v)}" y="${H - 4}" text-anchor="${i === 0 ? "start" : i === 4 ? "end" : "middle"}">${clock(v)}</text>`; }).join("")}
        <path d="${path(points)}" fill="none" stroke="${TONES.amber}" stroke-width="2" stroke-linejoin="round"/><line class="cross" y1="8" y2="${H - 22}"/></svg><div class="tip"></div></div>`;
    }
    const step = (icon, name, state, on) => `<div class="step ${on ? "on" : ""}"><ha-icon icon="${icon}"></ha-icon><b>${name}</b><small>${state}</small></div>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{--tone:var(--secondary-text-color)}ha-card.good{--tone:${TONES.teal}}ha-card.warn{--tone:var(--warning-color,#ffa600)}ha-card.bad{--tone:var(--error-color,#db4437)}
      .top{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:18px 32px;align-items:center}
      .main{display:flex;gap:20px;align-items:center}.main svg{width:112px;height:86px;flex:none;fill:none;stroke:var(--tone);stroke-width:2.6;stroke-linejoin:round;stroke-linecap:round}.main .fill{fill:var(--tone);stroke:none}
      .main small{display:block;font-size:14px;line-height:1.45}.main .word{display:block;font-size:24px;font-weight:600;line-height:1.3}.main .big{font-size:18px;font-weight:600;color:var(--primary-text-color)}
      .flow{display:grid;grid-template-columns:auto 1fr auto 1fr auto;align-items:start;text-align:center}
      .step{--mdc-icon-size:26px;width:86px;color:var(--secondary-text-color)}.step ha-icon{display:grid;place-items:center;width:52px;height:52px;margin:0 auto 6px;border-radius:50%;border:1.5px dashed var(--divider-color)}
      .step.on ha-icon{color:var(--tone);border:1.5px solid var(--tone);background:color-mix(in srgb,var(--tone) 14%,transparent)}.step b{display:block;font-size:13.5px;font-weight:500;color:var(--primary-text-color)}.step small{font-size:12.5px}
      .wire{height:0;margin-top:26px;border-top:2px dashed var(--divider-color)}.wire.on{border-top:3px solid var(--tone)}
      .facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(142px,1fr));gap:10px;margin-top:20px}
      .fact{padding:12px 14px;border-radius:14px;background:color-mix(in srgb,var(--primary-text-color) 5%,transparent);width:100%}.fact small{display:block;font-size:12.5px;line-height:1.45}.fact b{display:block;font-size:21px;font-weight:600;line-height:1.35;font-variant-numeric:tabular-nums}
      .future .fact{background:none;border:1px dashed var(--divider-color)}.fact:disabled{cursor:default}
      h3{margin:20px 0 8px;font-size:14px;font-weight:500}p{margin:16px 0 0;font-size:13.5px;line-height:1.5;color:var(--secondary-text-color)}
    </style><ha-card class="${tone} ${future ? "future" : ""}"><div class="top"><div class="main">${batteryArt(charge, true)}<span>${future ? `<small>${esc(c.label)}</small>` : ""}<span class="word">${headline}</span>
        <small>${t("Carga", "Charge")} <span class="big">${charge === null ? "—" : `${fmt(charge)}%`}</span></small><small>${t("Autonomia", "Runtime")} <span class="big">${runtime}</span></small></span></div>
      <div class="flow">${step("mdi:power-plug", t("Tomada", "Mains"), future || !flags.length ? "—" : mains ? t("com energia", "powered") : has("OB") ? t("sem energia", "no power") : "—", mains)}<i class="wire ${mains ? "on" : ""}"></i>
        ${step("mdi:battery-charging-medium", t("Nobreak", "UPS"), future || !flags.length ? "—" : has("OB") ? t("segurando", "holding") : has("CHRG") ? t("carregando", "charging") : t("ligado", "on"), out)}<i class="wire ${out ? "on" : ""}"></i>
        ${step("mdi:server-network", t("Aparelhos", "Devices"), future || !flags.length ? "—" : out ? t("alimentados", "powered") : t("sem saída", "no output"), out)}</div></div>
      <div class="facts">${facts.map(([name, title, value, below]) => `<button class="fact" ${id[name] ? `data-more="${esc(id[name])}"` : "disabled"}><small>${title}</small><b>${value}</b><small>${below}</small></button>`).join("")}</div>
      ${future ? `<p>${esc(c.text)}</p>` : chart}</ha-card>`;
    this.shadowRoot.querySelectorAll("[data-more]").forEach((node) => { node.onclick = () => this.more(node.dataset.more); });
    const svg = this.shadowRoot.querySelector(".plot svg");
    if (svg) this.hover(svg, this.shadowRoot.querySelector(".tip"), (px) => {
      const {x, clock, rows: list} = this.plot, near = list.reduce((a, b) => Math.abs(x(b.start) - px) < Math.abs(x(a.start) - px) ? b : a);
      return {x: x(near.start), html: `${clock(near.start)}<br><b>${fmt(near.mean, 1)} V</b>`};
    });
  }
}
if (!customElements.get("ups-card")) customElements.define("ups-card", UpsCard);

// Can the air conditioning be turned on? One line per room that has one, from the doors and windows Node-RED already
// evaluates (sensor.security_overview). It only informs: it neither blocks nor turns anything on.
class ClimateDoorsCard extends UsageCard {
  getCardSize() { return 2; }
  setConfig(config) {
    if (!config.rooms?.length) throw new Error("rooms is required");
    super.setConfig(config);
  }
  area(id) { const entry = this._hass.entities?.[id]; return entry?.area_id || this._hass.devices?.[entry?.device_id]?.area_id; }
  // A new unit joins through its area: the one written here or the one of the room's own sensor.
  climate(room) {
    if (room.climate) return room.climate;
    const areas = room.areas ?? room.doors.map((d) => this.area(`binary_sensor.${d.sensor}_contact`)).filter(Boolean);
    return Object.keys(this._hass.states).find((id) => id.startsWith("climate.") && !this._hass.entities?.[id]?.hidden && areas.includes(this.area(id)));
  }
  // Any other door or window of the same area counts too.
  extra(room, climate) {
    const own = room.doors.map((d) => `binary_sensor.${d.sensor}_contact`), areas = [...(room.areas ?? []), this.area(climate), ...own.map((id) => this.area(id))].filter(Boolean);
    return extraOpenings(this._hass, own).filter((x) => areas.includes(x.area));
  }
  entities() { return [this.config.entity, ...this.config.rooms.flatMap((room) => { const climate = this.climate(room);
    return [climate, ...room.doors.map((d) => `binary_sensor.${d.sensor}_contact`), ...(climate ? this.extra(room, climate).map((x) => x.id) : [])]; }).filter(Boolean)]; }
  render() {
    const c = this.config, en = c.title === "Doors for cooling", t = (pt, eng) => en ? eng : pt, state = this._hass.states[c.entity];
    const live = state && !["unknown", "unavailable"].includes(state.state);
    const rows = c.rooms.map((room) => {
      const climate = this.climate(room), unit = this._hass.states[climate];
      if (!unit) return "";
      const doors = [...room.doors.map((d) => {
        const id = `binary_sensor.${d.sensor}_contact`, contact = this._hass.states[id], there = contact ?? this._hass.entities?.[id], window = d.kind === "window" || contact?.attributes.device_class === "window";
        return {...d, there, window, name: window ? d.window ?? d.name : d.name, position: openingPosition(contact, live ? state.attributes[d.role]?.position : null)};
      }), ...this.extra(room, climate).map((x) => ({...x, there: true, window: this._hass.states[x.id]?.attributes.device_class === "window"}))];
      const open = doors.filter((d) => d.there && d.position === "not_closed"), missing = doors.filter((d) => !d.there), unsure = doors.filter((d) => d.there && !["closed", "not_closed"].includes(d.position));
      const names = (list) => list.map((d) => esc(d.name)).join(t(" e ", " and ")), windows = doors.filter((d) => d.window).length, on = !["off", "unknown", "unavailable", "fan_only"].includes(unit.state);
      // Says only what has a sensor: a door alone never answers for the window.
      const shut = !windows ? doors.length > 1 ? t("portas fechadas", "doors closed") : t("porta fechada", "door closed")
        : windows < doors.length ? t("portas e janelas fechadas", "doors and windows closed") : windows > 1 ? t("janelas fechadas", "windows closed") : t("janela fechada", "window closed");
      const [tone, icon, text] = open.length ? ["warn", open.every((d) => d.window) ? "mdi:window-open" : "mdi:door-open", on ? unit.attributes.assumed_state || room.assumed ? t(`Último pedido foi ligar, com abertura: ${names(open)}`, `Last request was on, while open: ${names(open)}`) : t(`Ligado com abertura: ${names(open)}`, `Running while open: ${names(open)}`) : t(`Feche antes de ligar: ${names(open)}`, `Close before turning on: ${names(open)}`)]
        : missing.length ? ["none", "mdi:door", t(`Falta o sensor: ${names(missing)}`, `Sensor missing: ${names(missing)}`)]
        : unsure.length ? ["none", "mdi:help-circle-outline", t(`Sem confirmação: ${names(unsure)}`, `Not confirmed: ${names(unsure)}`)]
        : ["good", "mdi:check-circle-outline", on ? shut[0].toUpperCase() + shut.slice(1) : t(`Pode ligar, ${shut}`, `Ready, ${shut}`)];
      return `<div class="row ${tone}"><ha-icon icon="${icon}"></ha-icon><span><b>${esc(room.name)}</b><small>${text}</small></span></div>`;
    }).join("");
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:4px 16px;padding:10px 14px}
      .row{display:grid;grid-template-columns:24px 1fr;gap:12px;align-items:center;min-height:44px;color:var(--secondary-text-color)}.row.good ha-icon{color:${TONES.teal}}.row.warn ha-icon{color:var(--warning-color,#ffa600)}
      .row b{display:block;font-size:14px;font-weight:500;color:var(--primary-text-color)}.row small{display:block;font-size:13px;line-height:1.35}.row.warn small{color:var(--primary-text-color)}
    </style>${rows ? `<ha-card>${rows}</ha-card>` : ""}`;
  }
}
if (!customElements.get("climate-doors-card")) customElements.define("climate-doors-card", ClimateDoorsCard);

// The place of the coming alarm: what each source already offers. Arming, the siren and every decision are Node-RED's.
class AlarmSourcesCard extends UsageCard {
  getCardSize() { return 4; }
  presence() {
    const h = this._hass;
    return Object.keys(h.states).filter((id) => id.startsWith("binary_sensor.") && PRESENCE.includes(h.states[id].attributes.device_class) && h.entities?.[id] && !h.entities[id].hidden
      && h.devices?.[h.entities[id].device_id]?.identifiers?.some((item) => String(item[1]).startsWith("zigbee2mqtt_")));
  }
  openings() { const own = this.config.openings.map((s) => `binary_sensor.${s}_contact`); return [...own, ...extraOpenings(this._hass, own).map((x) => x.id)]; }
  entities() { return [this.config.entity, ...this.openings(), ...this.presence()]; }
  render() {
    const c = this.config, en = c.label === "To be constructed", t = (pt, eng) => en ? eng : pt, state = this._hass.states[c.entity];
    const live = state && !["unknown", "unavailable"].includes(state.state), reads = (id) => ["on", "off"].includes(this.value(id));
    const speeds = live ? state.attributes.recorder?.speeds ?? {} : {}, cameras = Object.keys(live ? state.attributes.recorder?.channels ?? {} : {}), answer = cameras.filter((id) => ["fast", "slow", "loss"].includes(speeds[id]));
    const measured = cameras.filter((id) => speeds[id] && speeds[id] !== "unknown");
    const places = this.openings(), openings = places.filter(reads).length, presence = this.presence().filter(reads).length;
    const source = (icon, name, have, all, text) => `<div class="src"><ha-icon icon="${icon}"></ha-icon><span><b>${name}</b><small>${text}</small></span><strong>${have === null ? "—" : `${have}<em>/${all}</em>`}</strong></div>`;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .box{padding:14px 16px;border:1.5px dashed color-mix(in srgb,var(--secondary-text-color) 45%,transparent);border-radius:var(--ha-card-border-radius,12px)}
      .box>small{font-size:12px}.box h2{margin:2px 0 8px;font-size:16px;font-weight:600;color:var(--primary-text-color)}
      .src{display:grid;grid-template-columns:24px 1fr auto;gap:12px;align-items:center;min-height:48px;border-top:1px solid var(--divider-color);color:var(--secondary-text-color)}
      .src b{display:block;font-size:14px;font-weight:500;color:var(--primary-text-color)}.src small{font-size:12.5px}.src strong{font-size:18px;font-weight:600;color:var(--primary-text-color);font-variant-numeric:tabular-nums}.src em{font-style:normal;font-size:14px;font-weight:400;color:var(--secondary-text-color)}
      p{margin:10px 0 0;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
    </style><div class="box"><small>${esc(c.label)}</small><h2>${esc(c.title)}</h2>
      ${source("mdi:door", t("Portas, portões e janelas", "Doors, gates and windows"), openings, places.length, t("com sensor lendo", "with a working sensor"))}
      ${source("mdi:motion-sensor", t("Presença humana", "Human presence"), presence, Math.max(c.presence, presence), t("com sensor lendo", "with a working sensor"))}
      ${source("mdi:cctv", t("Câmeras", "Cameras"), measured.length ? answer.length : null, cameras.length, t("respondendo na rede", "answering on the network"))}
      <p>${esc(c.text)}</p></div>`;
  }
}
if (!customElements.get("alarm-sources-card")) customElements.define("alarm-sources-card", AlarmSourcesCard);

// What scares a thief away (owner, 31/12/2026): siren, lights and smoke. Each button asks before acting and works only
// when Node-RED offers it; before that the place says what is missing. Node-RED decides, limits the time and stops.
const DETERRENTS = {
  siren: ["mdi:alarm-light-outline", "Sirene", "Siren", "Tocar a sirene agora?", "Sound the siren now?"],
  lights: ["mdi:light-flood-down", "Luzes", "Lights", "Acender as luzes do alarme agora?", "Turn on the alarm lights now?"],
  smoke: ["mdi:weather-fog", "Fumaça", "Smoke", "Soltar a fumaça agora? Só com a casa vazia: ela tira a visão de quem estiver dentro.", "Release the smoke now? Only with the house empty: it blinds whoever is inside."],
};
class AlarmActionsCard extends UsageCard {
  getCardSize() { return this.config.arm ? 4 : 2; }
  setConfig(config) {
    if (!config.actions) throw new Error("actions is required");
    super.setConfig(config);
  }
  disconnectedCallback() { super.disconnectedCallback(); clearTimeout(this.timer); this.ask = null; }
  entities() { const c = this.config; return [c.entity, c.stop, c.arm, c.test, ...Object.values(c.actions)].filter(Boolean); }
  ready(id) { const state = this.value(id); return state !== undefined && state !== "unavailable"; }
  question(ask) {
    clearTimeout(this.timer);
    this.ask = ask && {...ask, at: Date.now()};
    if (ask) this.timer = setTimeout(() => this.question(null), 10_000);
    this.draw();
  }
  async send({domain, service, id}) {
    this.question(null);
    if (this.sent || !this.ready(id)) return;
    if (domain === "switch" && !["on", "off"].includes(this.value(id))) return; // its state was lost meanwhile
    this.sent = true; // one confirmation, one request
    this.failed = false;
    this.draw();
    try { await this._hass.callService(domain, service, {}, {entity_id: id}); } catch { this.failed = true; }
    setTimeout(() => { this.sent = false; this.draw(); }, 3000);
  }
  render() {
    const c = this.config, en = c.label === "To be constructed", t = (pt, eng) => en ? eng : pt, state = this._hass.states[c.entity];
    const known = state && !["unknown", "unavailable"].includes(state.state), active = known ? state.attributes.active ?? [] : [];
    const press = (id, text, yes) => ({domain: "button", service: "press", id, text, yes}), asks = {};
    const kinds = Object.entries(c.actions).filter(([kind]) => DETERRENTS[kind]), some = kinds.some(([, id]) => this.value(id) !== undefined);
    const tiles = kinds.map(([kind, id]) => {
      const [icon, pt, eng, ask, askEn] = DETERRENTS[kind], there = this.value(id) !== undefined, on = active.includes(kind);
      asks[kind] = press(id, t(ask, askEn), t("Acionar", "Activate"));
      const word = !there ? c.label : !this.ready(id) ? t("Sem conexão", "No connection") : on ? t("Acionada", "Active") : t("Pronta", "Ready");
      return `<button class="act ${there ? "" : "todo"} ${on ? "on" : ""}" data-ask="${kind}" ${this.ready(id) && !this.sent ? "" : "disabled"}><ha-icon icon="${icon}"></ha-icon><b>${t(pt, eng)}</b><small>${esc(word)}</small></button>`;
    }).join("");
    const extra = [], line = (key, icon, name, off) => extra.push(`<button class="line ${key}" data-ask="${key}" ${off || this.sent ? "disabled" : ""}><ha-icon icon="${icon}"></ha-icon><span>${name}</span></button>`);
    // The stop button shows while something is on, and also when nobody can tell.
    if (this.ready(c.stop) && (active.length || !known)) { asks.stop = press(c.stop, t("Parar a sirene, as luzes e a fumaça?", "Stop the siren, the lights and the smoke?"), t("Parar", "Stop")); line("stop", "mdi:stop-circle-outline", t("Parar tudo", "Stop everything")); }
    if (c.arm) {
      const armed = this.value(c.arm) === "on", told = ["on", "off"].includes(this.value(c.arm));
      if (told) asks.arm = {domain: "switch", service: armed ? "turn_off" : "turn_on", id: c.arm, yes: armed ? t("Desativar", "Disarm") : t("Ativar", "Arm"),
        text: armed ? t("Desativar o disparo automático?", "Disarm the automatic alarm?") : t("Ativar o disparo automático pelos sensores?", "Arm the automatic alarm with the sensors?")};
      line("arm", !told ? "mdi:shield-alert-outline" : armed ? "mdi:shield-check-outline" : "mdi:shield-off-outline", this.value(c.arm) === undefined ? t("Ativar disparo automático", "Arm automatic alarm") : !told ? t("Automático: sem confirmação", "Automatic alarm: not confirmed") : armed ? t("Automático ativado", "Automatic alarm armed") : t("Automático desativado", "Automatic alarm disarmed"), !told);
    }
    if (c.test) { asks.test = press(c.test, t("Fazer um teste curto? A sirene toca por instantes, sem fumaça.", "Run a short test? The siren sounds briefly, without smoke."), t("Testar", "Test")); line("test", "mdi:bell-ring-outline", t("Testar", "Test"), !this.ready(c.test)); }
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{padding:12px}ha-card.todo{background:none;box-shadow:none;border:1.5px dashed color-mix(in srgb,var(--secondary-text-color) 45%,transparent)}
      h2{margin:2px 4px 2px;font-size:16px;font-weight:600}p{margin:0 4px 12px;font-size:13px;line-height:1.45;color:var(--secondary-text-color)}
      .acts{display:grid;grid-template-columns:repeat(${kinds.length},minmax(0,1fr));gap:8px}
      .act{display:grid;justify-items:center;align-content:center;gap:2px;min-height:78px;padding:8px 4px;text-align:center;border-radius:12px;background:color-mix(in srgb,var(--primary-text-color) 6%,transparent)}
      .act b{font-size:14px;font-weight:500}.act small{font-size:12px;line-height:1.25}.act ha-icon{color:var(--error-color,#db4437)}
      .act.todo ha-icon{color:var(--secondary-text-color)}.act.on{background:var(--error-color,#db4437);color:#fff}.act.on small,.act.on ha-icon{color:#fff}
      button[disabled]{cursor:default}.act[disabled]:not(.todo),.line[disabled]{opacity:.55}
      .more{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:8px;margin-top:8px}.more:empty{display:none}
      .line{display:flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:4px 12px;border-radius:12px;font-size:14px;font-weight:500;background:color-mix(in srgb,var(--primary-text-color) 6%,transparent)}
      .stop{grid-column:1/-1;min-height:52px;background:var(--error-color,#db4437);color:#fff}
      .ask{display:grid;gap:12px;padding:4px}.ask strong{font-size:15px;font-weight:500;line-height:1.4}.ask div{display:grid;grid-template-columns:1fr 1fr;gap:8px}
      .ask button{min-height:48px;text-align:center;font-size:15px;font-weight:600;border-radius:12px;background:color-mix(in srgb,var(--primary-text-color) 9%,transparent)}.ask .yes{background:var(--error-color,#db4437);color:#fff}
      .fail{margin:10px 4px 0;color:var(--error-color,#db4437)}
    </style><ha-card class="${some ? "" : "todo"}">${c.arm ? `<h2>${esc(c.title)}</h2><p>${esc(c.text)}</p>` : ""}${this.ask
      ? `<div class="ask" role="alertdialog"><strong>${esc(this.ask.text)}</strong><div><button class="no">${t("Cancelar", "Cancel")}</button><button class="yes">${esc(this.ask.yes)}</button></div></div>`
      : `<div class="acts">${tiles}</div><div class="more">${extra.join("")}</div>`}${this.failed ? `<p class="fail">${t("O pedido não foi aceito. Confira e tente de novo.", "The request was not accepted. Check and try again.")}</p>` : ""}</ha-card>`;
    this.shadowRoot.querySelectorAll("[data-ask]").forEach((node) => node.addEventListener("click", () => { if (!node.hasAttribute("disabled")) this.question(asks[node.dataset.ask]); }));
    this.shadowRoot.querySelector(".no")?.addEventListener("click", () => this.question(null));
    // A double tap on the first button never confirms.
    this.shadowRoot.querySelector(".yes")?.addEventListener("click", () => { if (this.ask && Date.now() - this.ask.at > 700) this.send(this.ask); });
  }
}
if (!customElements.get("alarm-actions-card")) customElements.define("alarm-actions-card", AlarmActionsCard);

// The owner's work computers (owner, 31/12/2026). Home Assistant accepts the command only from the owner's account and
// Node-RED decides; the card offers what makes sense now and asks before a shutdown or a hibernation.
class WorkComputersCard extends UsageCard {
  getCardSize() { return 4 * this.config.computers.length; }
  setConfig(config) {
    if (!config.computers?.length) throw new Error("computers is required");
    super.setConfig({...config, entity: config.computers[0]});
  }
  disconnectedCallback() { super.disconnectedCallback(); clearTimeout(this.timer); this.ask = null; }
  entities() { return this.config.computers; }
  question(ask) {
    clearTimeout(this.timer);
    this.ask = ask && {...ask, at: Date.now()};
    if (ask) this.timer = setTimeout(() => this.question(null), 10_000);
    this.draw();
  }
  async send(id, command) {
    this.question(null);
    if (this.sent) return;
    this.sent = true; // one press, one request
    this.failed = null;
    this.draw();
    try { await this._hass.callService("script", "work_computer_command", {computer: id.split(".")[1], command}); } catch { this.failed = id; }
    setTimeout(() => { this.sent = false; this.draw(); }, 2500);
  }
  render() {
    const en = this.config.title === "Work computers", t = (pt, eng) => en ? eng : pt;
    const hour = (at) => { const d = new Date(at), today = d.toDateString() === new Date().toDateString(); return d.toLocaleString(en ? "en-US" : "pt-BR", {...(today ? {} : {day: "2-digit", month: "2-digit"}), hour: "2-digit", minute: "2-digit"}); };
    const states = {on: [t("Ligado", "On"), "good"], off: [t("Desligado", "Off"), ""], hibernating: [t("Hibernando", "Hibernating"), "rest"], not_answering: [t("Não responde", "Not answering"), ""], not_registered: [t("Falta cadastrar", "Not registered yet"), "warn"]};
    const hints = {not_answering: t("Desligado, dormindo ou fora de casa", "Off, asleep or away from home"), key_refused: t("O computador recusou a chave da casa. Cadastre de novo", "The computer refused the house key. Register it again"),
      identity_changed: t("A identidade do computador mudou. Confira antes de cadastrar de novo", "The identity of the computer changed. Check before registering it again"), no_configuration: t("O acesso por SSH ainda não foi feito", "The SSH access is not set up yet")};
    const doing = {wake: t("Ligando", "Turning on"), screen_on: t("Acendendo a tela", "Turning the screen on"), screen_off: t("Escurecendo a tela", "Dimming the screen"), hibernate: t("Hibernando", "Hibernating"), poweroff: t("Desligando", "Shutting down")};
    const why = {still_on: t("Continua ligado. Um programa pode ter um arquivo sem salvar", "Still on. A program may have an unsaved file"), no_answer: t("O computador não respondeu", "The computer did not answer"), no_user: t("Ninguém entrou no Windows, então não há tela para mudar", "Nobody is signed in to Windows, so there is no screen to change"),
      hibernate_off: t("A hibernação está desativada no Windows", "Hibernation is turned off in Windows"), not_on: t("O computador não está ligado", "The computer is not on"), already_on: t("Já está ligado", "Already on"), cannot_wake: t("Este computador não liga pela rede", "This computer cannot turn on through the network")};
    const actions = {screen_off: ["mdi:brightness-4", t("Escurecer tela", "Dim screen")], screen_on: ["mdi:monitor-shimmer", t("Ligar tela", "Screen on")], hibernate: ["mdi:sleep", t("Hibernar", "Hibernate")], poweroff: ["mdi:power", t("Desligar", "Shut down")], wake: ["mdi:power", t("Ligar", "Turn on")]};
    const one = (id, i) => {
      const s = this._hass.states[id], a = s?.attributes ?? {}, state = s?.state ?? "unknown", [word, tone] = states[state] ?? [t("Sem leitura", "No reading"), ""], name = a.name || `${t("Computador", "Computer")} ${i + 1}`;
      const busy = a.result === "sent" && Date.now() - Date.parse(a.last_command_at) < 15 * 60000, bad = ["not_confirmed", "refused", "not_sent"].includes(a.result) && Date.now() - Date.parse(a.last_command_at) < 3600000;
      const seen = state !== "on" && a.last_seen_at ? `${t("visto às", "last seen")} ${hour(a.last_seen_at)}` : "";
      const facts = [state === "on" && valid(a.battery) ? `${t("bateria", "battery")} ${fmt(a.battery)}%${a.plugged ? t(", na tomada", ", plugged in") : ""}` : "", state === "on" && a.screen === "off" ? t("tela escurecida", "screen dimmed") : "", state === "on" ? "" : seen].filter(Boolean).join(" · ");
      const hint = state === "not_registered" ? hints[a.reason] ?? hints.no_configuration : hints[state] ?? "";
      const offer = state === "on" ? ["screen_off", "screen_on", "hibernate", "poweroff"] : a.can_wake && state !== "not_registered" ? ["wake"] : [];
      const note = this.failed === id ? t("O pedido não foi aceito. Só a conta do dono comanda.", "The request was not accepted. Only the owner's account can command.") : bad ? why[a.result_reason] ?? t("O computador não confirmou", "The computer did not confirm") : "";
      const asking = this.ask?.id === id ? this.ask : null;
      return `<section class="${tone}"><header><span class="shape"><ha-icon icon="${this.config.icons?.[i] ?? "mdi:laptop"}"></ha-icon></span><div><h2>${esc(name)}</h2><p><b>${busy ? doing[a.last_command] : word}</b>${facts ? ` · ${facts}` : ""}</p></div></header>
        ${hint ? `<p class="hint">${hint}</p>` : ""}${asking ? `<div class="ask" role="alertdialog"><strong>${asking.command === "poweroff" ? t(`Desligar ${esc(name)}?`, `Shut down ${esc(name)}?`) : t(`Hibernar ${esc(name)}?`, `Hibernate ${esc(name)}?`)}</strong><div><button class="no">${t("Cancelar", "Cancel")}</button><button class="yes">${actions[asking.command][1]}</button></div></div>`
        : offer.length ? `<div class="acts n${offer.length}">${offer.map((command) => `<button data-id="${id}" data-command="${command}" ${busy || this.sent ? "disabled" : ""}><ha-icon icon="${actions[command][0]}"></ha-icon><span>${actions[command][1]}</span></button>`).join("")}</div>` : ""}
        ${note ? `<p class="note" role="status">${note}</p>` : ""}</section>`;
    };
    this.shadowRoot.innerHTML = `<style>${STYLE}
      :host{container-type:inline-size}.all{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:12px}
      section{--tone:var(--secondary-text-color);display:grid;align-content:start;gap:12px;padding:16px;border-radius:var(--ha-card-border-radius,12px);border:1px solid var(--divider-color);background:var(--ha-card-background,var(--card-background-color))}
      section.good{--tone:var(--success-color,#43a047)}section.warn{--tone:var(--warning-color,#ffa600)}section.rest{--tone:var(--primary-color)}
      header{display:flex;align-items:center;gap:14px;min-width:0}header>div{min-width:0}.shape{display:grid;place-items:center;flex:none;width:46px;height:46px;border-radius:50%;color:var(--tone);background:color-mix(in srgb,var(--tone) 18%,transparent)}
      h2{margin:0;font-size:17px;font-weight:600;overflow-wrap:anywhere}p{margin:2px 0 0;font-size:13px;line-height:1.4;color:var(--secondary-text-color)}p b{color:var(--primary-text-color);font-weight:600}.hint,.note{margin:0}.note{color:var(--warning-color,#ffa600)}
      .acts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.acts.n1{grid-template-columns:1fr}
      button{min-height:64px;padding:8px 4px;display:grid;justify-items:center;align-content:center;gap:4px;text-align:center;font-size:12.5px;line-height:1.2;border-radius:12px;background:color-mix(in srgb,var(--primary-text-color) 6%,transparent)}
      .n1 button{min-height:48px;display:flex;align-items:center;justify-content:center;gap:10px;font-size:15px;font-weight:500}button ha-icon{color:var(--primary-color)}button[data-command=poweroff] ha-icon{color:var(--error-color,#db4437)}button[disabled]{opacity:.45;cursor:default}
      .ask{display:grid;gap:12px}.ask strong{font-size:15px;font-weight:500}.ask div{display:grid;grid-template-columns:1fr 1fr;gap:8px}.ask button{min-height:48px;font-size:15px;font-weight:600}.ask .yes{background:var(--error-color,#db4437);color:#fff}
    </style><div class="all">${this.config.computers.map(one).join("")}</div>`;
    this.shadowRoot.querySelectorAll("[data-command]").forEach((node) => node.addEventListener("click", () => { const {id, command} = node.dataset;
      if (node.hasAttribute("disabled")) return; if (["hibernate", "poweroff"].includes(command)) this.question({id, command}); else this.send(id, command); }));
    this.shadowRoot.querySelector(".no")?.addEventListener("click", () => this.question(null));
    // A double tap on the first button never confirms.
    this.shadowRoot.querySelector(".yes")?.addEventListener("click", () => { if (this.ask && Date.now() - this.ask.at > 700) this.send(this.ask.id, this.ask.command); });
  }
}
if (!customElements.get("work-computers-card")) customElements.define("work-computers-card", WorkComputersCard);

// The open guest Wi-Fi of the main router (owner, 31/12/2026). Node-RED (rede_convidados) keeps the hour to end and
// confirms by reading; the card asks for hours, shows the time left and who is connected.
class GuestNetworkCard extends UsageCard {
  getCardSize() { return 4; }
  setConfig(config) {
    if (!config.reading) throw new Error("reading is required");
    super.setConfig(config);
  }
  connectedCallback() { super.connectedCallback?.(); clearInterval(this.minute); this.minute = setInterval(() => this._hass && this.draw(), 30_000); }
  disconnectedCallback() { super.disconnectedCallback(); clearInterval(this.minute); clearTimeout(this.timer); this.ask = null; }
  entities() { return [this.config.entity, this.config.reading]; }
  question(ask) {
    clearTimeout(this.timer);
    this.ask = ask && {...ask, at: Date.now()};
    if (ask) this.timer = setTimeout(() => this.question(null), 15_000);
    this.draw();
  }
  // What the control accepts now: a confirmation opened before it was lost sends nothing.
  accepts(hours) { return (Number(hours) ? ["on", "on_no_end", "off"] : ["on", "on_no_end", "turning_on", "stuck_on"]).includes(this.value(this.config.entity)); }
  async send(hours) {
    this.question(null);
    if (this.sent || !this.accepts(hours)) return;
    this.sent = true; // one press, one request
    this.failed = false;
    this.draw();
    try { await this._hass.callService("script", "rede_convidados", {hours: String(hours)}); } catch { this.failed = true; }
    setTimeout(() => { this.sent = false; this.draw(); }, 2500);
  }
  render() {
    const en = this.config.title === "Guest network", t = (pt, eng) => en ? eng : pt;
    const s = this._hass.states[this.config.entity], a = s?.attributes ?? {}, state = s?.state ?? "unknown";
    const reading = this._hass.states[this.config.reading], on = ["on", "on_no_end"].includes(state);
    // Without the control, the router's own reading still says on or off.
    const direct = ["unknown", "unavailable"].includes(state) ? {on: [t("Ligada", "On"), "good"], off: [t("Desligada", "Off"), ""]}[reading?.state] : null;
    const [word, tone] = direct ?? {on: [t("Ligada", "On"), "good"], on_no_end: [t("Ligada sem hora para acabar", "On with no end time"), "warn"], off: [t("Desligada", "Off"), ""],
      turning_on: [t("Ligando", "Turning on"), "wait"], turning_off: [t("Desligando", "Turning off"), "wait"],
      stuck_on: [t("Não confirmou que desligou", "Not confirmed as off"), "bad"]}[state] ?? [t("Sem leitura do roteador", "No reading from the router"), "warn"];
    const until = Date.parse(a.until ?? ""), left = until - Date.now(), min = Math.max(0, Math.round(left / 60000));
    const span = min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}` : `${min} min`;
    const clock = Number.isFinite(until) ? new Date(until).toLocaleTimeString(en ? "en-US" : "pt-BR", {hour: "2-digit", minute: "2-digit"}) : "";
    const line = direct ? t("Leitura do roteador. O controle por aqui não está disponível agora.", "Read from the router. Control from here is not available now.") : clock && state !== "turning_off" ? t(`Desliga sozinha às ${clock}, em ${span}`, `Turns off by itself at ${clock}, in ${span}`)
      : {off: t("Sem senha, para visitas. Desliga sozinha na hora marcada.", "No password, for visitors. Turns off by itself at the set time."),
        on_no_end: t("Não há hora confirmada para desligar. Escolha um tempo ou desligue.", "There is no confirmed end time. Choose a time or turn it off."),
        turning_off: t("O roteador confirma em até 5 minutos.", "The router confirms within 5 minutes."),
        stuck_on: t("Desligue no aplicativo do roteador.", "Turn it off in the router app.")}[state] ?? "";
    const why = this.failed ? t("O pedido não foi aceito.", "The request was not accepted.")
      : state === "off" && a.result === "not_confirmed" ? t("O roteador não confirmou que ligou.", "The router did not confirm that it turned on.")
      : state === "off" && a.result === "turned_off_outside" ? t("Foi desligada fora do painel.", "It was turned off outside the panel.") : "";
    const guests = on && Array.isArray(reading?.attributes?.guests) ? reading.attributes.guests : [], count = on && valid(a.guests) ? Number(a.guests) : null;
    const choices = [3, 6, 12], off = ["on", "on_no_end", "turning_on", "stuck_on"].includes(state), can = on || state === "off", busy = this.sent ? "disabled" : "";
    if (this.ask && !this.accepts(this.ask.hours)) { clearTimeout(this.timer); this.ask = null; }
    const ask = this.ask;
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{--tone:var(--secondary-text-color);display:grid;gap:14px;padding:16px;height:100%;box-sizing:border-box;align-content:start}
      .good{--tone:var(--success-color,#43a047)}.warn{--tone:var(--warning-color,#ffa600)}.bad{--tone:var(--error-color,#db4437)}.wait{--tone:var(--primary-color)}
      header{display:flex;align-items:center;gap:14px}.shape{display:grid;place-items:center;flex:none;width:46px;height:46px;border-radius:50%;color:var(--tone);background:color-mix(in srgb,var(--tone) 18%,transparent)}
      h2{margin:0;font-size:17px;font-weight:600}p{margin:2px 0 0;font-size:13px;line-height:1.4;color:var(--secondary-text-color)}.note{margin:0;color:var(--warning-color,#ffa600)}
      .acts{display:grid;grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:8px}
      button{min-height:48px;padding:6px 8px;display:flex;align-items:center;justify-content:center;text-align:center;font-size:14px;font-weight:500;border-radius:12px;background:color-mix(in srgb,var(--primary-text-color) 6%,transparent)}
      button[disabled]{opacity:.45;cursor:default}.stop{color:var(--error-color,#db4437)}
      .ask{display:grid;gap:12px}.ask strong{font-size:15px;font-weight:500}.ask div{display:grid;grid-template-columns:1fr 1fr;gap:8px}.yes{background:var(--primary-color);color:#fff}
      h3{margin:0 0 4px;font-size:13px;font-weight:500;color:var(--secondary-text-color)}ul{list-style:none;margin:0;padding:0}
      li{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--divider-color);font-size:14px}li span:first-child{overflow-wrap:anywhere}li span:last-child{flex:none;color:var(--secondary-text-color)}
    </style><ha-card class="${tone}"><header><span class="shape"><ha-icon icon="${on || (direct && reading.state === "on") ? "mdi:wifi" : "mdi:wifi-off"}"></ha-icon></span><div><h2>${word}</h2>${line ? `<p>${line}</p>` : ""}</div></header>
      ${ask ? `<div class="ask" role="alertdialog"><strong>${t(`Ligar a rede sem senha por ${ask.hours} horas? Quem estiver perto pode entrar.`, `Turn on the network without a password for ${ask.hours} hours? Anyone nearby can join.`)}</strong><div><button class="no">${t("Cancelar", "Cancel")}</button><button class="yes">${t("Ligar", "Turn on")}</button></div></div>`
        : `${can ? `<div><h3>${on ? t("Desligar daqui a", "Turn off in") : t("Ligar por", "Turn on for")}</h3><div class="acts">${choices.map((h) => `<button data-hours="${h}" ${busy}>${h} ${t("horas", "hours")}</button>`).join("")}</div></div>` : ""}
      ${off ? `<button class="stop" data-hours="0" ${busy}>${t("Desligar agora", "Turn off now")}</button>` : ""}`}
      ${why ? `<p class="note" role="status">${why}</p>` : ""}
      ${on ? `<div><h3>${count === null ? t("Aparelhos: sem leitura", "Devices: no reading") : count === 0 ? t("Nenhum aparelho conectado", "No devices connected") : count === 1 ? t("1 aparelho conectado", "1 device connected") : t(`${count} aparelhos conectados`, `${count} devices connected`)}</h3>
        ${guests.length ? `<ul>${guests.map((g) => `<li><span>${esc(g.name || t("Aparelho sem nome", "Unnamed device"))}</span><span>${g.band === "guest_5g" ? "5 GHz" : `${t("2,4", "2.4")} GHz`}</span></li>`).join("")}</ul>` : ""}</div>` : ""}</ha-card>`;
    this.shadowRoot.querySelectorAll("[data-hours]").forEach((node) => node.addEventListener("click", () => {
      if (node.hasAttribute("disabled")) return;
      const hours = Number(node.dataset.hours);
      // Turning on opens a network without a password, so it asks; more time and turning off do not.
      if (hours && !on) this.question({hours}); else this.send(hours); }));
    this.shadowRoot.querySelector(".no")?.addEventListener("click", () => this.question(null));
    // A double tap on the first button never confirms.
    this.shadowRoot.querySelector(".yes")?.addEventListener("click", () => { if (this.ask && Date.now() - this.ask.at > 700) this.send(this.ask.hours); });
  }
}
if (!customElements.get("guest-network-card")) customElements.define("guest-network-card", GuestNetworkCard);

// What is new in a room enters the room by itself (owner, 30/12/2026): the area chosen in Home Assistant decides the
// place and the native tile does the rest. A switch may be a gate relay, so it needs the label; until then only an
// administrator sees a count, with no name and no command.
// The gate relays never enter a room, whatever their area, label or name in the registry.
const GATE_RELAYS = ["switch.rele_acionador_portao", "switch.rele_abertura_portao_pedestre"];
const ROOM_KINDS = ["light", "climate", "fan", "humidifier", "media_player", "vacuum"];
class NewInRoomCard extends HTMLElement {
  setConfig(config) {
    if (!Array.isArray(config.areas) || !config.switch_label) throw new Error("areas and switch_label are required");
    this.config = config;
    this.style.display = "block";
    this.hidden = true;
  }
  getCardSize() { return 1; }
  set hass(hass) {
    this._hass = hass;
    const found = this.find(), key = JSON.stringify(found);
    if (key !== this.key) { this.key = key; this.build(found, key); }
    this.cards?.forEach((card) => { card.hass = hass; });
  }
  find() {
    const c = this.config, h = this._hass, rooms = {}, skip = new Set([...GATE_RELAYS, ...(c.exclude ?? [])]), platforms = new Set(c.exclude_platforms ?? []);
    let relays = 0, homeless = 0;
    for (const id of Object.keys(h.states)) {
      const entry = h.entities?.[id], kind = id.split(".")[0], relay = kind === "switch";
      if (!entry || entry.hidden || entry.entity_category || skip.has(id) || platforms.has(entry.platform)) continue;
      const device = h.devices?.[entry.device_id];
      if (!device || (!relay && !ROOM_KINDS.includes(kind))) continue;
      if (relay && !device.identifiers?.some((item) => String(item[1]).startsWith("zigbee2mqtt_0x"))) continue;
      const area = entry.area_id || device.area_id;
      // "jardim" also takes "jardim_dos_fundos": one more garden needs no change here.
      const mine = c.areas.some((name) => area === name || area?.startsWith(name + "_"));
      if (c.others ? mine : !mine) continue;
      if (relay && !entry.labels?.includes(c.switch_label)) relays += 1;
      else if (!area) homeless += 1;
      else (rooms[area] ??= []).push(id);
    }
    const name = (area) => h.areas?.[area]?.name ?? area;
    return {rooms: Object.keys(rooms).sort((a, b) => name(a).localeCompare(name(b))).map((area) => [name(area), rooms[area].sort()]),
      relays: h.user?.is_admin ? relays : 0, homeless: h.user?.is_admin ? homeless : 0};
  }
  name(id) {
    const entry = this._hass.entities[id], device = this._hass.devices[entry.device_id];
    return entry.name || device?.name_by_user || device?.name || this._hass.states[id].attributes.friendly_name || id;
  }
  async build(found, key) {
    const english = this.config.label === "New here", helpers = found.rooms.length ? await window.loadCardHelpers() : null;
    if (key !== this.key) return;
    const make = (config) => { const card = helpers.createCardElement(config); card.hass = this._hass; return card; };
    const parts = [];
    this.cards = [];
    for (const [room, ids] of found.rooms) {
      if (this.config.others) parts.push(make({type: "heading", heading: room, icon: "mdi:door-open"}));
      const grid = document.createElement("div");
      grid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,205px),1fr));gap:8px";
      const tiles = ids.map((entity) => make({type: "tile", entity, name: this.name(entity)}));
      grid.append(...tiles);
      this.cards.push(...tiles);
      parts.push(grid);
    }
    const note = (title, text) => {
      const box = document.createElement("reserved-place-card");
      box.setConfig({title, text, icon: "mdi:help-circle-outline", label: english ? "Needs a decision" : "Falta decidir"});
      parts.push(box);
    };
    if (found.relays) note(english ? `New relays or plugs: ${found.relays}` : `Relés ou tomadas novos: ${found.relays}`,
      english ? "Add the label “Painel dos cômodos” to show it here; never to a gate relay" : "Dê a etiqueta “Painel dos cômodos” para aparecer aqui; nunca a relé de portão");
    if (found.homeless) note(english ? `New devices without a room: ${found.homeless}` : `Aparelhos novos sem cômodo: ${found.homeless}`,
      english ? "Choose the area in Home Assistant and it goes to its room" : "Escolha a área no Home Assistant e ele vai para o cômodo");
    if (!found.rooms.length && this.config.text) { // nothing in this room yet: the place says so
      const box = document.createElement("reserved-place-card");
      box.setConfig({title: this.config.title, text: this.config.text, icon: this.config.icon, label: english ? "To be constructed" : "A construir"});
      parts.unshift(box);
    }
    parts.forEach((part, index) => { part.style.display = part.style.display || "block"; if (index) part.style.marginTop = "8px"; });
    this.replaceChildren(...parts);
    this.hidden = !parts.length;
    this.style.display = parts.length ? "block" : "none";
    this.dispatchEvent(new CustomEvent("card-visibility-changed", {detail: {value: parts.length > 0}, bubbles: true, composed: true}));
  }
}
NewInRoomCard.prototype.connectedWhileHidden = true;
if (!customElements.get("new-in-room-card")) customElements.define("new-in-room-card", NewInRoomCard);

// Same tables that custom_templates/diagnostics.jinja writes, laid out as one panel.
// The template decides every word and mark; this card only places them.
class ReadingChecksCard extends HTMLElement {
  setConfig(config) {
    if (!Array.isArray(config.groups)) throw new Error("groups is required");
    this.config = config;
    this.answers = config.groups.map(() => null);
    if (!this.shadowRoot) this.attachShadow({mode: "open"});
    this.stop();
    if (this._hass && this.isConnected) this.start();
  }
  getCardSize() { return 6; }
  set hass(hass) { this._hass = hass; if (this.isConnected) this.start(); }
  connectedCallback() { if (this._hass && this.config) this.start(); }
  disconnectedCallback() { this.stop(); }
  stop() { this.feeds?.forEach((feed) => feed.then((end) => end?.()).catch(() => {})); this.feeds = null; }
  start() {
    if (this.feeds || !this.config) return;
    this.feeds = this.config.groups.map((group, i) => this._hass.connection.subscribeMessage((answer) => {
      this.answers[i] = answer.error ? "" : String(answer.result ?? "");
      this.render();
    }, {type: "render_template", template: group.content}).catch(() => { this.answers[i] = ""; this.render(); }));
    this.render();
  }
  render() {
    const text = (raw) => esc(raw).replace(/`([^`]*)`/g, "<code>$1</code>");
    const cell = (raw) => {
      const mark = raw.startsWith("✅") ? ["ok", "check-circle"] : raw.startsWith("⚠️") ? ["warn", "alert"] : null;
      const words = text(raw.replace(/^(✅|⚠️)\s*/, ""));
      return mark ? `<span class="${mark[0]}"><ha-icon icon="mdi:${mark[1]}"></ha-icon>${words}</span>` : `<span>${words}</span>`;
    };
    const group = ({name, icon}, answer) => {
      const lines = (answer ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
      const rows = lines.filter((line) => line.startsWith("|") && !/^\|[:\-|]+\|$/.test(line))
        .map((line) => line.split("|").slice(1, -1).map((part) => part.trim()));
      const head = rows[0]?.slice(1).some(Boolean) ? rows[0] : null;
      const body = rows.slice(1), warn = body.some((row) => row.some((part) => part.startsWith("⚠️")));
      const when = body.find((row) => ["Lido", "Read"].includes(row[0]))?.[1];
      const list = body.filter((row) => !["Lido", "Read"].includes(row[0]));
      const foot = lines.filter((line) => !line.startsWith("|")).map(text).join("<br>");
      return `<section class="${warn ? "attention" : ""}"><header><i><ha-icon icon="${esc(icon)}"></ha-icon></i>
        <h3>${esc(name)}</h3><small>${when ? text(when) : ""}</small></header>
        ${answer === null ? `<div class="row"><span>…</span></div>` : !list.length ? `<div class="row"><span>—</span></div>` : `
        ${head ? `<div class="row wide head">${head.map((part) => `<span>${text(part)}</span>`).join("")}</div>` : ""}
        ${list.map((row) => `<div class="row ${head ? "wide" : ""}"><span>${text(row[0])}</span>${row.slice(1).map(cell).join("")}</div>`).join("")}`}
        ${foot ? `<footer>${foot}</footer>` : ""}</section>`;
    };
    this.shadowRoot.innerHTML = `<style>
      :host{display:block;container-type:inline-size}
      ha-card{display:grid;gap:26px 34px;padding:20px 22px;color:var(--primary-text-color)}
      @container(min-width:700px){ha-card{grid-template-columns:1fr 1fr}}
      @container(min-width:1080px){ha-card{grid-template-columns:repeat(3,1fr)}}
      header{display:flex;align-items:center;gap:11px;margin-bottom:8px}
      i{display:grid;place-items:center;width:36px;height:36px;border-radius:50%;flex:none;
        color:var(--primary-color);background:color-mix(in srgb,var(--primary-color) 15%,transparent)}
      .attention i{color:var(--warning-color);background:color-mix(in srgb,var(--warning-color) 17%,transparent)}
      i ha-icon{--mdc-icon-size:20px}
      h3{margin:0;font-size:16px;font-weight:600;flex:1}
      small,footer,.head,.row>span:first-child{color:var(--secondary-text-color)}
      small{font-size:12px}
      .row{display:flex;justify-content:space-between;gap:14px;padding:8px 0;font-size:14px;line-height:1.35;
        border-top:1px solid color-mix(in srgb,var(--divider-color) 70%,transparent)}
      header+.row{border-top:0}
      .row>span+span{text-align:right;font-weight:500}
      .wide{display:grid;grid-template-columns:1fr 72px 104px}
      .head{font-size:12px;padding:2px 0 5px}
      .head>span+span{font-weight:400}
      .ok,.warn{display:inline-flex;align-items:center;justify-content:flex-end;gap:5px}
      .ok ha-icon,.warn ha-icon{--mdc-icon-size:16px;display:flex;color:var(--success-color)}
      .warn ha-icon{color:var(--warning-color)}
      footer{margin-top:6px;font-size:12px}
      code{font-size:12px;padding:1px 5px;border-radius:5px;background:color-mix(in srgb,var(--primary-text-color) 8%,transparent)}
    </style><ha-card>${this.config.groups.map((entry, i) => group(entry, this.answers[i])).join("")}</ha-card>`;
  }
}
if (!customElements.get("reading-checks-card")) customElements.define("reading-checks-card", ReadingChecksCard);

// The house's two dogs, traced by hand over the owner's photos (31/12/2026), the small one at its real proportion.
// Flat shapes only; no photo in the file.
const DOGS_ART = `<g><path fill="#1c1f25" stroke="#8892a0" stroke-width="6.25" d="M429 290C389 286 385 312 370 325C355 337 347 347 341 364C334 382 334 410 331 430C328 450 330 472 323 484C315 495 300 492 288 499C276 505 262 510 252 522C242 533 240 553 229 568C218 582 200 592 187 610C175 628 165 651 154 676C144 701 132 729 126 758C119 787 27 833 113 848C200 863 560 863 647 848C734 833 637 784 636 758C635 732 640 711 639 692C638 673 631 661 631 643C632 625 638 608 643 586C647 564 652 541 656 512C659 483 672 441 664 413C656 386 649 368 610 348C571 327 469 294 429 290zM575 167C590 168 606 169 619 173C632 177 654 191 654 191C654 191 653 162 656 147C660 132 668 115 677 100C686 86 698 72 710 61C722 51 739 38 749 37C760 36 767 40 773 53C779 66 782 92 784 113C785 134 784 159 782 178C781 198 776 214 775 231C774 247 775 263 776 280C777 297 780 314 780 331C780 348 779 367 776 383C772 400 767 415 760 429C753 442 743 454 734 463C724 473 713 478 704 486C696 494 689 501 683 512C678 522 676 535 670 549C664 562 659 580 648 592C637 604 622 614 605 619C589 625 569 626 551 625C533 624 513 621 497 614C482 607 467 595 458 582C448 569 445 551 441 537C436 523 436 509 431 498C426 487 420 480 413 471C405 462 394 456 386 445C378 435 369 422 363 408C358 394 354 378 353 361C351 345 352 326 354 309C356 292 362 273 363 258C364 243 363 231 362 219C361 206 360 195 357 184C354 173 350 162 344 152C338 142 329 134 319 126C309 118 295 113 284 106C273 100 259 94 252 88C245 83 243 77 245 73C246 69 250 66 260 62C270 58 288 52 303 50C319 47 338 44 354 47C371 51 388 56 404 68C421 80 439 101 454 120C469 139 494 183 494 183C494 183 517 171 530 168C544 166 560 167 575 167z"/><path fill="#1c1f25" d="M429 290C389 286 385 312 370 325C355 337 347 347 341 364C334 382 334 410 331 430C328 450 330 472 323 484C315 495 300 492 288 499C276 505 262 510 252 522C242 533 240 553 229 568C218 582 200 592 187 610C175 628 165 651 154 676C144 701 132 729 126 758C119 787 27 833 113 848C200 863 560 863 647 848C734 833 637 784 636 758C635 732 640 711 639 692C638 673 631 661 631 643C632 625 638 608 643 586C647 564 652 541 656 512C659 483 672 441 664 413C656 386 649 368 610 348C571 327 469 294 429 290z"/><path fill="#1c1f25" stroke="#8892a0" stroke-width="6.25" d="M575 167C590 168 606 169 619 173C632 177 654 191 654 191C654 191 653 162 656 147C660 132 668 115 677 100C686 86 698 72 710 61C722 51 739 38 749 37C760 36 767 40 773 53C779 66 782 92 784 113C785 134 784 159 782 178C781 198 776 214 775 231C774 247 775 263 776 280C777 297 780 314 780 331C780 348 779 367 776 383C772 400 767 415 760 429C753 442 743 454 734 463C724 473 713 478 704 486C696 494 689 501 683 512C678 522 676 535 670 549C664 562 659 580 648 592C637 604 622 614 605 619C589 625 569 626 551 625C533 624 513 621 497 614C482 607 467 595 458 582C448 569 445 551 441 537C436 523 436 509 431 498C426 487 420 480 413 471C405 462 394 456 386 445C378 435 369 422 363 408C358 394 354 378 353 361C351 345 352 326 354 309C356 292 362 273 363 258C364 243 363 231 362 219C361 206 360 195 357 184C354 173 350 162 344 152C338 142 329 134 319 126C309 118 295 113 284 106C273 100 259 94 252 88C245 83 243 77 245 73C246 69 250 66 260 62C270 58 288 52 303 50C319 47 338 44 354 47C371 51 388 56 404 68C421 80 439 101 454 120C469 139 494 183 494 183C494 183 517 171 530 168C544 166 560 167 575 167z"/><g fill="#3d3539"><path d="M741 69C732 74 717 97 708 112C698 127 689 145 685 160C682 175 680 190 685 199C690 209 703 219 714 217C724 216 738 208 746 193C755 178 762 146 764 128C767 110 764 97 760 87C756 77 750 65 741 69z"/><path d="M361 138C365 128 387 121 400 120C412 120 426 128 437 137C447 147 461 167 463 178C464 189 454 200 445 205C435 210 418 213 407 210C395 206 384 195 377 183C369 171 357 149 361 138z"/></g><g fill="#242931"><path d="M575 174C600 175 626 188 649 198C671 207 694 219 710 232C726 245 739 258 745 275C751 292 750 314 747 333C744 352 735 373 724 389C714 405 696 416 684 428C673 440 677 454 657 459C636 465 592 464 559 462C527 461 483 457 463 449C443 441 449 428 439 415C429 402 412 389 403 372C394 355 388 333 386 314C385 294 386 273 394 257C402 241 417 229 434 218C452 206 475 197 498 190C522 182 549 173 575 174z"/></g><g fill="#2c313a"><path d="M573 195C581 196 591 198 596 206C601 214 603 229 604 243C605 257 601 274 603 292C606 310 612 331 618 350C623 370 633 391 638 409C643 427 647 442 649 459C651 475 652 494 648 508C644 522 633 536 623 543C613 550 599 552 588 553C576 553 566 545 555 544C544 544 533 551 522 549C511 548 497 544 488 536C478 527 469 513 466 499C464 484 467 466 471 450C474 433 480 419 487 401C494 384 505 364 513 345C521 326 529 306 534 289C538 271 535 254 538 239C541 225 544 211 550 204C556 197 566 195 573 195z"/><path d="M732 274C741 271 759 287 766 301C772 314 773 338 771 355C768 372 762 390 753 404C743 417 727 431 716 436C705 441 689 442 685 433C681 423 685 397 690 379C694 360 705 340 712 323C719 305 723 278 732 274z"/><path d="M407 257C399 253 379 267 371 280C363 293 360 316 361 334C361 351 366 369 374 384C381 398 396 414 407 420C417 426 432 429 438 420C443 411 441 384 438 366C436 347 427 325 422 307C417 289 416 262 407 257z"/><path d="M251 73C253 66 286 59 303 55C320 52 338 50 354 53C370 56 390 67 401 73C411 79 421 85 418 90C415 95 394 99 381 101C368 104 353 108 338 107C323 107 306 102 291 97C277 91 249 80 251 73z"/></g><g fill="#101217"><path d="M616 265C612 261 612 250 614 243C615 237 621 229 626 226C631 223 639 221 646 223C652 224 660 229 665 235C670 240 676 251 677 257C678 262 677 267 673 269C669 270 662 265 655 264C649 264 640 266 634 266C627 266 619 269 616 265z"/><path d="M524 260C528 257 529 246 528 239C527 232 523 224 518 220C513 216 505 214 498 215C492 216 484 220 478 225C472 230 466 240 464 245C462 251 463 256 467 258C470 260 478 255 485 256C491 256 499 258 506 259C513 260 520 263 524 260z"/></g><g fill="#4b535f"><path d="M567 321C575 322 585 322 590 331C595 340 595 359 597 374C599 389 604 413 602 424C601 434 595 436 588 438C581 439 570 433 561 433C552 432 540 437 534 435C527 433 521 430 521 419C521 409 528 386 531 371C535 355 537 337 543 328C549 320 559 321 567 321z"/><path d="M573 202C580 202 590 205 592 211C594 217 586 233 583 240C579 247 574 253 570 253C567 252 562 246 560 239C557 232 551 215 553 209C556 203 567 202 573 202z"/><path d="M632 450C634 449 638 471 638 483C638 494 635 510 632 519C629 527 619 538 618 533C616 528 622 504 624 490C626 477 630 451 632 450z"/><path d="M489 442C487 441 481 463 479 475C478 486 479 502 481 511C484 520 492 531 494 526C496 522 493 498 492 484C492 470 491 444 489 442z"/></g><g fill="#9aa4b2"><path d="M518 444C517 441 522 434 528 431C534 428 544 426 552 426C559 426 574 428 575 430C575 433 562 436 555 439C548 442 537 447 531 448C525 449 518 447 518 444z"/><path d="M551 618C569 619 590 617 604 611C618 605 629 591 637 580C644 568 650 542 649 541C649 540 642 567 633 576C624 586 610 594 597 599C583 604 567 609 552 608C537 607 521 601 508 594C495 588 482 579 474 568C467 558 462 531 462 531C461 532 464 559 470 571C477 584 486 598 500 606C513 613 534 617 551 618z"/></g><clipPath id="dog-a"><path d="M429 290C389 286 385 312 370 325C355 337 347 347 341 364C334 382 334 410 331 430C328 450 330 472 323 484C315 495 300 492 288 499C276 505 262 510 252 522C242 533 240 553 229 568C218 582 200 592 187 610C175 628 165 651 154 676C144 701 132 729 126 758C119 787 27 833 113 848C200 863 560 863 647 848C734 833 637 784 636 758C635 732 640 711 639 692C638 673 631 661 631 643C632 625 638 608 643 586C647 564 652 541 656 512C659 483 672 441 664 413C656 386 649 368 610 348C571 327 469 294 429 290z"/><path d="M575 167C590 168 606 169 619 173C632 177 648 196 654 191C660 187 653 162 656 147C660 132 668 115 677 100C686 86 698 72 710 61C722 51 739 38 749 37C760 36 767 40 773 53C779 66 782 92 784 113C785 134 784 159 782 178C781 198 776 214 775 231C774 247 775 263 776 280C777 297 780 314 780 331C780 348 779 367 776 383C772 400 767 415 760 429C753 442 743 454 734 463C724 473 713 478 704 486C696 494 689 501 683 512C678 522 676 535 670 549C664 562 659 580 648 592C637 604 622 614 605 619C589 625 569 626 551 625C533 624 513 621 497 614C482 607 467 595 458 582C448 569 445 551 441 537C436 523 436 509 431 498C426 487 420 480 413 471C405 462 394 456 386 445C378 435 369 422 363 408C358 394 354 378 353 361C351 345 352 326 354 309C356 292 362 273 363 258C364 243 363 231 362 219C361 206 360 195 357 184C354 173 350 162 344 152C338 142 329 134 319 126C309 118 295 113 284 106C273 100 259 94 252 88C245 83 243 77 245 73C246 69 250 66 260 62C270 58 288 52 303 50C319 47 338 44 354 47C371 51 388 56 404 68C421 80 439 101 454 120C469 139 481 175 494 183C506 191 517 171 530 168C544 166 560 167 575 167z"/></clipPath><g clip-path="url(#dog-a)"><path fill="none" stroke="#2a78d6" stroke-width="30" d="M298 479C303 486 318 505 331 522C343 539 356 562 373 581C391 599 414 619 437 633C460 648 490 662 511 668C533 674 548 673 565 669C583 665 600 656 618 643C636 630 666 602 675 594"/><path fill="none" stroke="#dbe8f8" stroke-width="2.5" stroke-dasharray="9 8" d="M298 479C303 486 318 505 331 522C343 539 356 562 373 581C391 599 414 619 437 633C460 648 490 662 511 668C533 674 548 673 565 669C583 665 600 656 618 643C636 630 666 602 675 594"/></g><g transform="translate(446 681) rotate(-28)"><path d="M-10 -31V-44" stroke="#9aa4b1" stroke-width="5"/><path d="M-50 0A50 13 0 0 1 50 0" fill="none" stroke="#c9a465" stroke-width="8"/><circle r="31" fill="#f0dcb0"/><path d="M-28 -13H28M-26 17H26" stroke="#d9b77c" stroke-width="6"/><path d="M-50 0A50 13 0 0 0 50 0" fill="none" stroke="#e6c88f" stroke-width="8"/><path d="M-42 2A44 9 0 0 0 42 2" fill="none" stroke="#8d6f3f" stroke-width="2"/></g><g transform="translate(481 298) rotate(-5)"><path fill="#0b0a0b" d="M-35 3Q0 -45 35 3Q0 37 -35 3z"/><circle r="21" fill="#a5622f"/><circle r="15" fill="#0b0a0b"/><circle cx="8" cy="-9" r="7" fill="#fff"/><path d="M-35 3Q0 37 35 3" fill="none" stroke="#9aa4b2" stroke-width="3.25" opacity=".8"/></g><g transform="translate(655 307) rotate(11)"><path fill="#0b0a0b" d="M-35 3Q0 -45 35 3Q0 37 -35 3z"/><circle r="21" fill="#a5622f"/><circle r="15" fill="#0b0a0b"/><circle cx="8" cy="-9" r="7" fill="#fff"/><path d="M-35 3Q0 37 35 3" fill="none" stroke="#9aa4b2" stroke-width="3.25" opacity=".8"/></g><g fill="#3a1c22"><path d="M555 543C566 543 577 553 588 553C599 552 610 549 621 541C632 533 649 502 652 505C656 508 648 545 642 560C635 576 626 589 611 597C596 604 571 608 552 607C533 606 509 600 495 590C480 581 473 567 468 551C462 535 459 498 463 495C466 492 480 525 490 534C500 543 511 548 522 549C533 551 544 542 555 543z"/></g><g fill="#e8838d"><path d="M554 562C562 563 571 556 578 557C584 558 592 561 595 569C597 577 595 595 593 605C590 616 585 626 578 631C571 636 559 638 550 638C541 637 530 634 524 628C517 622 513 612 511 601C510 591 510 573 513 565C517 557 525 555 531 555C538 554 546 562 554 562z"/></g><path fill="none" stroke="#c4606c" stroke-width="4.375" d="M554 567C554 571 554 583 554 592C553 600 552 614 551 618"/><g fill="#111317"><path d="M561 436C572 437 587 439 595 443C604 447 610 455 612 462C613 469 610 479 605 486C600 493 590 499 583 503C575 507 565 509 557 508C549 508 540 505 532 500C525 496 516 489 512 481C508 474 505 463 507 456C510 449 517 443 526 439C535 436 549 436 561 436z"/></g><g fill="#5f6876"><path d="M560 444C570 445 583 446 589 449C596 452 602 460 600 461C599 463 586 459 579 458C572 457 566 455 560 454C553 454 547 455 540 456C534 456 521 459 519 457C517 455 524 448 531 446C538 444 551 444 560 444z"/></g><path fill="#060607" d="M596 475C596 477 596 479 594 481C593 483 589 485 586 486C583 487 579 487 576 487C573 486 571 484 570 482C569 480 570 477 572 475C573 474 577 471 580 471C583 470 587 470 590 470C592 471 595 473 596 475zM547 481C546 483 543 484 540 485C538 485 533 484 530 483C528 482 524 480 523 478C522 476 521 473 522 471C523 469 526 468 529 467C531 467 536 467 539 468C541 470 545 472 546 474C547 476 548 479 547 481z"/><path fill="none" stroke="#060607" stroke-width="5" d="M557 507C557 513 556 537 555 543M455 482C456 484 457 488 463 497C468 506 480 526 490 534C500 543 511 548 522 549C533 551 544 542 555 543C566 543 577 553 588 553C599 552 610 549 621 541C632 534 645 515 652 507C659 499 660 495 662 492"/><path fill="none" stroke="#9aa4b2" stroke-width="3.25" d="M489 483C479 480 453 467 433 466C413 464 380 472 369 474M488 498C479 498 453 494 435 497C418 500 391 511 382 514M491 513C484 515 461 519 448 524C434 529 416 541 410 545M632 491C636 489 651 484 659 482C667 481 675 481 679 480M631 506C635 506 650 506 658 507C666 508 675 512 679 513"/><path fill="none" stroke="#4b535f" stroke-width="4.25" d="M290 495C286 501 274 517 268 528C263 539 259 556 257 561M249 594C245 601 231 620 224 635C217 650 210 676 208 684M323 545C319 551 308 572 303 586C298 599 296 620 295 627M495 692C495 699 494 720 497 733C499 747 506 768 508 774M569 676C568 683 567 703 564 717C561 731 551 751 549 758M758 374C755 380 750 398 743 408C736 418 723 430 719 435M371 354C373 360 377 378 383 389C388 400 400 413 404 418M739 390C736 394 730 409 723 417C716 425 703 435 699 438M388 371C391 376 396 391 402 400C408 409 420 420 423 424M627 323C626 328 620 339 620 351C620 362 624 379 627 392C630 405 637 423 639 429M507 317C508 321 513 333 511 345C510 356 504 373 499 385C495 398 487 415 484 421"/></g>
  <g transform="translate(478 300) scale(.56)"><path fill="#1f1a18" stroke="#978b83" stroke-width="10.5" d="M484 485C424 498 475 532 472 562C469 593 466 631 465 666C465 700 467 731 469 769C471 806 409 869 477 889C545 909 813 909 878 889C942 869 868 807 864 769C860 730 856 688 853 657C851 625 850 608 847 580C843 551 893 501 833 485C772 469 544 472 484 485zM626 259C646 258 668 257 688 260C708 263 729 270 746 279C763 287 788 313 788 313C788 313 809 300 823 299C837 298 856 302 870 309C885 317 901 330 912 344C923 359 932 378 937 394C942 411 943 434 942 444C940 454 935 458 927 457C920 456 907 444 897 440C886 437 875 434 864 436C853 438 839 444 832 452C825 459 828 470 824 481C820 493 815 509 808 522C801 535 790 548 781 560C772 572 762 584 754 595C747 606 742 617 736 627C730 637 725 648 717 656C709 664 700 670 689 673C679 677 667 678 655 679C644 680 631 681 621 678C610 676 599 671 590 665C582 658 575 648 568 639C560 630 554 619 545 609C536 599 524 590 514 579C503 568 491 557 482 545C473 533 466 518 461 507C455 496 456 485 448 478C441 472 426 467 415 467C404 467 393 471 383 476C373 481 362 495 355 497C347 499 342 496 339 486C336 476 334 453 337 436C339 419 345 399 354 383C363 368 377 353 391 343C404 333 422 327 436 326C450 325 473 336 473 336C473 336 494 306 509 295C525 284 545 275 564 269C584 263 605 261 626 259z"/><path fill="#1f1a18" d="M484 485C424 498 475 532 472 562C469 593 466 631 465 666C465 700 467 731 469 769C471 806 409 869 477 889C545 909 813 909 878 889C942 869 868 807 864 769C860 730 856 688 853 657C851 625 850 608 847 580C843 551 893 501 833 485C772 469 544 472 484 485z"/><path fill="#1f1a18" stroke="#978b83" stroke-width="10.5" d="M626 259C646 258 668 257 688 260C708 263 729 270 746 279C763 287 788 313 788 313C788 313 809 300 823 299C837 298 856 302 870 309C885 317 901 330 912 344C923 359 932 378 937 394C942 411 943 434 942 444C940 454 935 458 927 457C920 456 907 444 897 440C886 437 875 434 864 436C853 438 839 444 832 452C825 459 828 470 824 481C820 493 815 509 808 522C801 535 790 548 781 560C772 572 762 584 754 595C747 606 742 617 736 627C730 637 725 648 717 656C709 664 700 670 689 673C679 677 667 678 655 679C644 680 631 681 621 678C610 676 599 671 590 665C582 658 575 648 568 639C560 630 554 619 545 609C536 599 524 590 514 579C503 568 491 557 482 545C473 533 466 518 461 507C455 496 456 485 448 478C441 472 426 467 415 467C404 467 393 471 383 476C373 481 362 495 355 497C347 499 342 496 339 486C336 476 334 453 337 436C339 419 345 399 354 383C363 368 377 353 391 343C404 333 422 327 436 326C450 325 473 336 473 336C473 336 494 306 509 295C525 284 545 275 564 269C584 263 605 261 626 259z"/><g fill="#4a3732"><path d="M815 329C820 318 843 322 856 328C869 333 885 348 895 361C904 375 915 399 913 408C912 417 897 416 887 417C876 418 862 419 852 416C842 412 831 410 825 395C819 381 810 340 815 329z"/><path d="M448 354C441 344 420 352 407 359C395 366 381 383 374 398C366 412 359 438 362 447C364 456 379 452 390 452C400 451 414 451 424 446C433 441 444 437 448 422C452 406 455 365 448 354z"/></g><g fill="#2a221f"><path d="M627 277C650 275 674 275 696 280C718 286 742 297 759 310C775 324 787 343 795 363C803 383 806 410 805 431C804 453 798 474 790 492C783 511 769 529 759 543C750 556 751 566 732 574C714 582 677 586 649 588C621 590 584 591 564 586C545 581 545 571 533 559C522 547 506 530 495 513C485 496 476 476 472 454C469 433 468 406 473 385C478 364 487 344 501 328C516 312 538 299 559 290C580 281 604 278 627 277z"/></g><g fill="#342b28"><path d="M628 290C635 290 645 292 650 304C654 317 652 341 656 364C659 387 663 418 669 441C676 463 687 481 696 499C705 517 716 535 722 551C728 566 731 580 732 593C732 606 728 618 724 628C719 638 717 647 705 653C693 660 671 664 654 666C637 667 615 665 602 661C590 656 586 647 580 638C574 629 569 617 567 604C566 592 567 577 571 561C575 545 584 526 590 506C596 487 604 468 608 445C611 422 611 390 611 367C611 344 606 320 608 307C611 294 621 291 628 290z"/></g><g fill="#120e0c"><path d="M681 357C679 352 681 343 685 338C688 333 695 329 701 328C707 328 716 331 721 335C725 340 728 349 727 354C726 359 720 364 714 367C709 370 699 372 694 370C688 368 682 362 681 357z"/><path d="M585 364C586 358 582 350 578 345C574 341 567 338 561 338C555 338 546 343 542 348C539 353 537 362 539 367C540 372 547 376 553 378C559 380 569 381 574 378C579 376 584 369 585 364z"/></g><g fill="#544740"><path d="M639 443C644 442 650 440 655 449C659 457 665 479 668 492C671 505 678 520 674 526C670 533 655 533 645 534C635 534 620 537 615 530C611 524 615 509 617 496C618 483 620 460 624 451C627 442 633 443 639 443z"/><path d="M629 299C632 299 638 300 640 308C642 317 642 339 641 348C640 357 636 364 633 364C630 364 626 358 623 349C621 340 618 318 619 310C620 301 625 299 629 299z"/><path d="M704 559C706 559 715 573 717 580C719 588 719 598 717 603C715 607 706 612 704 609C701 605 700 590 700 581C700 573 701 559 704 559z"/><path d="M590 567C588 567 581 582 580 590C579 597 580 608 583 612C586 616 595 620 597 616C600 612 598 597 597 589C596 580 593 566 590 567z"/></g><g fill="#a89b92"><path d="M654 657C662 656 672 657 679 655C687 653 695 642 697 644C700 645 696 658 692 663C688 668 682 671 675 673C669 675 662 675 655 676C648 676 641 677 634 676C628 674 621 672 616 668C612 664 606 651 608 650C610 648 620 658 628 659C635 660 645 658 654 657z"/></g><clipPath id="dog-b"><path d="M484 485C424 498 475 532 472 562C469 593 466 631 465 666C465 700 467 731 469 769C471 806 409 869 477 889C545 909 813 909 878 889C942 869 868 807 864 769C860 730 856 688 853 657C851 625 850 608 847 580C843 551 893 501 833 485C772 469 544 472 484 485z"/><path d="M626 259C646 258 668 257 688 260C708 263 729 270 746 279C763 287 775 310 788 313C801 317 809 300 823 299C837 298 856 302 870 309C885 317 901 330 912 344C923 359 932 378 937 394C942 411 943 434 942 444C940 454 935 458 927 457C920 456 907 444 897 440C886 437 875 434 864 436C853 438 839 444 832 452C825 459 828 470 824 481C820 493 815 509 808 522C801 535 790 548 781 560C772 572 762 584 754 595C747 606 742 617 736 627C730 637 725 648 717 656C709 664 700 670 689 673C679 677 667 678 655 679C644 680 631 681 621 678C610 676 599 671 590 665C582 658 575 648 568 639C560 630 554 619 545 609C536 599 524 590 514 579C503 568 491 557 482 545C473 533 466 518 461 507C455 496 456 485 448 478C441 472 426 467 415 467C404 467 393 471 383 476C373 481 362 495 355 497C347 499 342 496 339 486C336 476 334 453 337 436C339 419 345 399 354 383C363 368 377 353 391 343C404 333 422 327 436 326C450 325 460 341 473 336C485 330 494 306 509 295C525 284 545 275 564 269C584 263 605 261 626 259z"/></clipPath><g clip-path="url(#dog-b)"><path fill="none" stroke="#d5404b" stroke-width="30" d="M433 657C438 663 450 673 467 691C484 710 511 747 536 769C560 790 591 809 613 820C635 832 650 837 669 837C687 837 703 832 725 820C746 809 775 790 798 769C820 747 842 710 859 691C875 673 890 663 896 657"/><path fill="none" stroke="#d5404b" stroke-width="30" d="M669 837C669 846 670 880 670 889"/><rect x="646" y="821" width="46" height="32" rx="6" fill="#dfe3e8"/></g><g transform="translate(544 436) rotate(-5)"><path fill="#0b0a0b" d="M-57 4Q0 -72 57 4Q0 59 -57 4z"/><circle r="34" fill="#b05a2c"/><circle r="24" fill="#0b0a0b"/><circle cx="13" cy="-15" r="11" fill="#fff"/><path d="M-57 4Q0 59 57 4" fill="none" stroke="#a89b92" stroke-width="5.46" opacity=".8"/></g><g transform="translate(732 423) rotate(-3)"><path fill="#0b0a0b" d="M-57 4Q0 -72 57 4Q0 59 -57 4z"/><circle r="34" fill="#b05a2c"/><circle r="24" fill="#0b0a0b"/><circle cx="13" cy="-15" r="11" fill="#fff"/><path d="M-57 4Q0 59 57 4" fill="none" stroke="#a89b92" stroke-width="5.46" opacity=".8"/></g><g fill="#120f0e"><path d="M645 537C654 536 664 534 671 537C678 540 685 547 688 553C690 559 689 569 686 576C683 582 674 590 668 594C662 598 656 600 650 600C643 601 637 600 630 597C624 593 615 587 610 581C606 574 604 565 605 559C607 552 613 544 620 541C626 537 637 538 645 537z"/></g><g fill="#6d625c"><path d="M646 546C653 545 663 545 668 547C673 548 677 554 676 556C674 557 665 556 660 556C655 556 651 555 646 555C642 555 638 557 633 558C628 558 619 561 618 560C616 558 619 552 624 550C628 547 638 546 646 546z"/></g><path fill="#060607" d="M676 568C677 570 676 572 675 574C674 575 672 577 670 578C668 579 665 579 663 579C661 578 659 577 659 575C658 574 658 571 659 570C660 568 663 566 665 565C667 564 670 564 672 565C674 565 676 567 676 568zM637 577C637 578 635 580 633 581C632 581 629 582 626 581C624 581 622 579 620 577C619 576 618 574 619 572C619 571 621 569 623 568C625 567 628 567 630 568C632 568 634 570 636 571C637 573 638 575 637 577z"/><path fill="none" stroke="#060607" stroke-width="8.4" d="M650 599C650 603 651 620 651 624M556 591C558 595 559 604 566 611C573 619 585 630 595 635C605 640 616 642 625 640C634 638 642 625 651 624C660 624 670 636 680 636C689 637 699 633 708 627C717 621 729 608 734 600C739 592 740 582 741 579"/><path fill="none" stroke="#a89b92" stroke-width="5.46" d="M712 575C719 573 741 560 759 558C776 556 806 562 816 563M585 584C577 583 553 574 536 574C518 574 489 584 480 586M713 591C721 590 745 586 761 588C777 589 800 598 808 600M586 600C578 600 553 599 538 603C522 607 500 619 493 622"/><path fill="none" stroke="#544740" stroke-width="7.14" d="M587 700C589 706 591 723 596 734C600 746 610 763 613 769M656 700C656 706 656 726 658 738C659 749 662 763 663 769M725 696C723 701 721 720 718 731C714 742 706 757 704 762M787 450C786 455 786 470 783 481C779 492 769 508 766 513M492 470C494 475 496 491 501 501C506 511 519 525 522 530"/></g>`;
// The feeder in one place: serve now, the meal plan and what was really served.
// Serving goes through the feeder's own control; the plan is read only and is changed in the Tuya app.
class FeederCard extends UsageCard {
  getCardSize() { return 7; }
  setConfig(config) {
    if (!config.report || !config.feed) throw new Error("report and feed are required");
    this.portions ??= 1;
    super.setConfig({...config, entity: config.report});
  }
  entities() { return [this.config.report, this.config.feed, this.config.status, this.config.plan].filter(Boolean); }
  async refresh() {
    const now = this.value(this.config.report);
    if (this.busy || (now === this.last && Date.now() - (this.readAt ?? 0) < 300_000)) return;
    this.busy = true;
    this.last = now;
    this.readAt = Date.now();
    try {
      const log = await this._hass.callWS({type: "history/history_during_period", entity_ids: [this.config.report],
        start_time: new Date(Date.now() - 4 * 86_400_000).toISOString(), minimal_response: true, no_attributes: true});
      // A restart repeats the last value: only a change of value is a new report from the feeder.
      let before = null;
      this.served = (log[this.config.report] ?? []).filter((entry) => valid(entry.s)).filter((entry) => {
        const changed = before !== null && entry.s !== before;
        before = entry.s;
        return changed;
      }).map((entry) => ({at: entry.lu * 1000, portions: Number(entry.s)})).reverse();
    } catch { this.served = null; }
    this.busy = false;
    this.draw();
  }
  // Days, hour, minute, portions and on/off, one byte each. Anything else is not shown as a plan.
  plan() {
    const raw = this.config.plan && this.value(this.config.plan);
    if (!raw || ["unknown", "unavailable"].includes(raw)) return null;
    let bytes;
    try { bytes = Array.from(atob(raw), (char) => char.charCodeAt(0)); } catch { return null; }
    if (!bytes.length || bytes.length % 5) return null;
    const meals = Array.from({length: bytes.length / 5}, (_, i) => bytes.slice(i * 5, i * 5 + 5));
    if (!meals.every(([days, hour, minute, portions, on]) => days <= 127 && hour < 24 && minute < 60 && portions >= 1 && portions <= 40 && on <= 1)) return null;
    return meals.map(([days, hour, minute, portions, on]) => ({daily: days === 127, minutes: hour * 60 + minute, portions, on: on === 1}))
      .sort((a, b) => a.minutes - b.minutes);
  }
  render() {
    const c = this.config, en = c.label === "Serve", t = (pt, eng) => en ? eng : pt, zone = this._hass.config.time_zone;
    const status = this.value(c.status), feed = this._hass.states[c.feed];
    const online = Boolean(feed) && feed.state !== "unavailable";
    const clock = (time) => new Date(time).toLocaleTimeString("pt-BR", {hour: "2-digit", minute: "2-digit", timeZone: zone});
    const day = (time) => new Date(time).toLocaleDateString("en-CA", {timeZone: zone});
    const count = (n) => `${fmt(n)} ${n === 1 ? t("porção", "portion") : t("porções", "portions")}`;
    const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const plan = this.plan(), [h, m] = clock(Date.now()).split(":").map(Number);
    const daily = plan?.filter((meal) => meal.on && meal.daily) ?? [];
    const next = daily.find((meal) => meal.minutes > h * 60 + m) ?? daily[0];
    const max = Number(feed?.attributes.max ?? 40);
    const words = !online ? t("Sem conexão", "No connection") : {standby: t("Em espera", "Standby"), feeding: t("Servindo agora", "Serving now"),
      feeding_complete: t("Acabou de servir", "Just served")}[status] ?? t("Sem leitura", "No reading");
    const groups = [];
    for (const item of this.served ?? []) {
      const key = day(item.at);
      if (groups.at(-1)?.key !== key) groups.push({key, at: item.at, items: []});
      groups.at(-1).items.push(item);
    }
    const title = (group) => group.key === day(Date.now()) ? t("Hoje", "Today") : group.key === day(Date.now() - 86_400_000) ? t("Ontem", "Yesterday")
      : new Date(group.at).toLocaleDateString(en ? "en-GB" : "pt-BR", {weekday: "short", day: "2-digit", month: "2-digit", timeZone: zone}).replace(".", "").replace(",", "");
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{display:grid;gap:26px 34px;--feeder:#2a78d6}
      @container(min-width:640px){ha-card{grid-template-columns:1fr 1fr}.serve{grid-row:span 2}}
      @container(min-width:980px){ha-card{grid-template-columns:1.05fr 1fr 1.05fr}.serve{grid-row:auto}}
      h3{margin:0 0 12px;font-size:16px;font-weight:600}
      .serve{display:flex;flex-direction:column;align-items:center;text-align:center;gap:4px}
      .face{width:min(100%,212px);height:auto;margin-bottom:6px;stroke-linecap:round;stroke-linejoin:round;-webkit-mask:linear-gradient(#000 80%,transparent);mask:linear-gradient(#000 80%,transparent)}
      .face.off{filter:grayscale(1);opacity:.4}
      .serve b{font-size:18px;font-weight:600}
      .serve>span{font-size:14px;color:var(--secondary-text-color);min-height:20px}
      .control{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:100%;margin-top:14px}
      .step{display:grid;grid-template-columns:44px 1fr 44px;align-items:center;border-radius:14px;background:color-mix(in srgb,var(--primary-text-color) 7%,transparent)}
      .step button{height:52px;display:grid;place-items:center;font-size:24px;color:var(--secondary-text-color)}
      .step output{font-size:25px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1}
      .step small{display:block;font-size:11px;font-weight:400;margin-top:2px}
      .go{min-height:52px;text-align:center;border-radius:14px;background:var(--feeder);color:#fff;font-size:16px;font-weight:600}
      .go.ask{background:#b45f06}
      .go[disabled]{opacity:.5;cursor:default}
      .meal{display:grid;grid-template-columns:1fr auto;align-items:center;padding:11px 14px;margin-bottom:8px;border-radius:14px;
        background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
      .meal strong{font-size:24px;font-weight:500;line-height:1.15;font-variant-numeric:tabular-nums}
      .meal small{display:block;font-size:13px}
      .meal.off{opacity:.55}
      .pill{padding:4px 12px;border-radius:99px;font-size:12px;font-weight:600;background:color-mix(in srgb,var(--feeder) 20%,transparent)}
      .off .pill{background:color-mix(in srgb,var(--primary-text-color) 10%,transparent)}
      .note{font-size:12px;line-height:1.4;color:var(--secondary-text-color);margin:4px 0 0}
      .log h4{margin:12px 0 4px;font-size:13px;font-weight:500;color:var(--secondary-text-color)}
      .log h3+h4{margin-top:0}
      .served{position:relative;display:grid;grid-template-columns:12px 54px 1fr;gap:10px;align-items:center;padding:6px 0;font-size:14px;font-variant-numeric:tabular-nums}
      .served i{width:12px;height:12px;border-radius:50%;box-sizing:border-box;border:3.5px solid var(--feeder)}
      .served:not(:last-child):not(.end)::after{content:"";position:absolute;left:5px;top:calc(50% + 9px);height:calc(100% - 18px);width:2px;background:var(--divider-color)}
      .served b{font-weight:600}
    </style><ha-card>
      <section class="serve"><svg class="face ${online ? "" : "off"}" viewBox="55 8 1000 800" aria-hidden="true">${DOGS_ART}</svg>
        <b>${words}</b><span>${next ? `${t("Próxima", "Next")}: ${next.minutes > h * 60 + m ? t("hoje", "today") : t("amanhã", "tomorrow")} ${hm(next.minutes)} · ${count(next.portions)}` : ""}</span>
        <div class="control"><div class="step"><button data-step="-1" aria-label="${t("Menos", "Less")}">−</button><output>${this.portions}<small>${this.portions === 1 ? t("porção", "portion") : t("porções", "portions")}</small></output><button data-step="1" aria-label="${t("Mais", "More")}">+</button></div>
        <button class="go ${this.asked ? "ask" : ""}" ${online && !this.sent ? "" : "disabled"}>${this.sent ? t("Pedido enviado", "Request sent") : this.asked ? `${t("Confirmar", "Confirm")} ${this.portions}?` : t("Servir", "Serve")}</button></div></section>
      <section><h3>${t("Plano de refeições", "Meal plan")}</h3>${plan ? plan.map((meal) => `<div class="meal ${meal.on ? "" : "off"}"><div><strong>${hm(meal.minutes)}</strong><small>${meal.daily ? t("Todos os dias", "Every day") : t("Alguns dias", "Some days")} · ${count(meal.portions)}</small></div><span class="pill">${meal.on ? t("Ligada", "On") : t("Desligada", "Off")}</span></div>`).join("")
        + `<p class="note">${t("Para mudar horários, use o aplicativo Tuya.", "Change the times in the Tuya app.")}</p>`
        : `<p class="note">${t("O plano ainda não é lido aqui. Ele continua valendo no comedouro.", "The plan is not read here yet. The feeder still follows it.")}</p>`}</section>
      <section class="log"><h3>${t("O que foi servido", "What was served")}</h3>${this.served === undefined ? `<p class="note">${t("Carregando…", "Loading…")}</p>`
        : !this.served ? `<p class="note">${t("Histórico indisponível", "History unavailable")}</p>`
        : groups.slice(0, 3).map((group) => `<h4>${title(group)} · ${count(group.items.reduce((sum, item) => sum + item.portions, 0))}</h4>${group.items.map((item, i) => `<div class="served ${i === group.items.length - 1 ? "end" : ""}"><i></i><span>${clock(item.at)}</span><b>${count(item.portions)}</b></div>`).join("")}`).join("") || `<p class="note">${t("Nada nos últimos dias", "Nothing in the last days")}</p>`}
        <p class="note">${t("Porções iguais seguidas contam uma vez: o aparelho só avisa quando a quantidade muda.", "Equal servings in a row count once: the feeder only reports a change of amount.")}</p></section></ha-card>`;
    this.shadowRoot.querySelectorAll("[data-step]").forEach((node) => node.addEventListener("click", () => {
      clearTimeout(this.asked);
      this.asked = null;
      this.portions = Math.min(max, Math.max(1, this.portions + Number(node.dataset.step)));
      this.draw();
    }));
    this.shadowRoot.querySelector(".go").addEventListener("click", async () => {
      if (this.sent || !online) return;
      if (!this.asked) { // the second press within six seconds serves
        this.asked = setTimeout(() => { this.asked = null; this.draw(); }, 6000);
        return this.draw();
      }
      clearTimeout(this.asked);
      this.asked = null;
      this.sent = true; // one confirmation, one request
      this.draw();
      try { await this._hass.callService("number", "set_value", {value: this.portions}, {entity_id: c.feed}); }
      finally { setTimeout(() => { this.sent = false; this.draw(); }, 6000); }
    });
  }
}
if (!customElements.get("feeder-card")) customElements.define("feeder-card", FeederCard);

// Every part of the house that receives updates: whether it is current, its version and when that was checked.
// The words follow the state each source publishes; a part with no source says so.
class UpdateListCard extends UsageCard {
  getCardSize() { return 9; }
  setConfig(config) {
    if (!config.groups?.length) throw new Error("groups is required");
    super.setConfig({...config, devices: config.groups.flatMap((group) => group.items)});
  }
  entities() { return this.config.devices.flatMap((item) => [item.entity, item.version_entity].filter(Boolean)); }
  read(item, t) {
    const state = this._hass.states[item.entity], a = state?.attributes ?? {}, value = state?.state;
    const none = {rank: 3, text: t("Sem leitura", "No reading"), version: null, at: null};
    const own = item.version_entity ? this.value(item.version_entity) : item.version === "home_assistant" ? this._hass.config.version : null;
    const version = own && !["unknown", "unavailable"].includes(own) ? own : null;
    // DietPi left no mark of waiting packages. That is not a count, so the line does not say "up to date".
    // While a new DietPi waits, it does not count packages either.
    const unmarked = item.packages && ["package_marker_absent", "package_count_deferred"].includes(a.reason);
    if (!state || !unmarked && ["unknown", "unavailable"].includes(value)) return {...none, version};
    if (item.entity.startsWith("update.")) return value === "on"
      ? {rank: 1, text: `${t("Disponível", "Available")}: ${a.latest_version ?? ""}`, version: a.installed_version}
      : {rank: a.in_progress ? 2 : 4, text: a.in_progress ? t("Atualizando", "Updating") : t("Em dia", "Up to date"), version: a.installed_version};
    if (item.packages) {
      if (!unmarked && !valid(value)) return none;
      const n = unmarked ? 0 : Number(value), restart = a.reboot_required === true;
      const text = [n ? `${n} ${n === 1 ? t("pacote esperando", "package waiting") : t("pacotes esperando", "packages waiting")}` : null,
        a.dietpi_available ? `DietPi ${a.dietpi_available}` : null, restart ? t("falta reiniciar", "restart needed") : null].filter(Boolean).join(" · ");
      return {rank: text ? 1 : 4, text: text || (unmarked ? t("Nenhum marcado", "None marked") : t("Em dia", "Up to date")), version: a.dietpi ? `DietPi ${a.dietpi}` : null, at: a.checked_at};
    }
    if (item.published) {
      const latest = ["v1", "v2", "v3"].filter((key) => a[`disponivel_${key}`]).map((key) => `${key.toUpperCase()} ${String(a[`disponivel_${key}`]).split(" ")[0]}`);
      return {...none, text: latest.length ? `${t("Publicada", "Published")}: ${latest.join(", ")}` : none.text, version: a.versao_instalada, at: a.consultado_em};
    }
    const [rank, text] = {
      failed: [0, t("Falhou", "Failed")], rollback: [0, t("Voltou à anterior", "Rolled back")], conflict: [0, t("Conflito", "Conflict")], blocked: [0, t("Bloqueada", "Blocked")],
      pending: [1, t("Disponível", "Available")], running: [2, t("Atualizando", "Updating")], applying: [2, t("Atualizando", "Updating")],
      deferred: [2, t("Adiada", "Postponed")], held: [2, t("Versão fixada", "Pinned version")], changed_held: [2, t("Versão fixada", "Pinned version")],
      ...Object.fromEntries(["success", "current", "compatible", "unchanged", "converged", "not_needed", "completed", "main_published"].map((key) => [key, [4, t("Em dia", "Up to date")]])),
      ...Object.fromEntries(["updated", "applied", "changed"].map((key) => [key, [4, t("Atualizada", "Updated")]])),
    }[value] ?? [3, none.text];
    return {rank, text, version: a.installed ?? version, at: a.at};
  }
  render() {
    const en = this.config.label === "Update", t = (pt, eng) => en ? eng : pt, zone = this._hass.config.time_zone;
    const when = (at) => !at || Number.isNaN(Date.parse(at)) ? "" : new Date(at).toLocaleString("pt-BR", {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: zone}).replace(", ", " · ");
    const groups = this.config.groups.map((group) => ({...group, rows: group.items.map((item) => ({...item, ...this.read(item, t)})).sort((a, b) => a.rank - b.rank)}));
    const all = groups.flatMap((group) => group.rows), total = (test) => all.filter((row) => test(row.rank)).length;
    const ICON = ["alert-circle", "package-up", "progress-clock", "help-circle-outline", "check-circle"], CLASS = ["bad", "new", "mid", "none", "ok"];
    const sum = [[total((r) => r === 0), t("com falha", "failed"), "bad"], [total((r) => r === 1), t("para atualizar", "to update"), "new"],
      [total((r) => r === 4), t("em dia", "up to date"), "ok"], [total((r) => r === 2), t("fixados ou em andamento", "pinned or in progress"), "mid"], [total((r) => r === 3), t("sem leitura", "no reading"), "none"]].filter(([n]) => n);
    this.shadowRoot.innerHTML = `<style>${STYLE}
      .sum{display:flex;flex-wrap:wrap;gap:8px 26px;padding-bottom:16px;margin-bottom:18px;border-bottom:1px solid var(--divider-color)}
      .sum span{display:flex;align-items:baseline;gap:7px;font-size:14px;color:var(--secondary-text-color)}
      .sum b{font-size:28px;font-weight:600;line-height:1;color:var(--primary-text-color)}
      .groups{display:grid;gap:26px 34px;align-items:start}
      @container(min-width:700px){.groups{grid-template-columns:1fr 1fr}}
      @container(min-width:1080px){.groups{grid-template-columns:repeat(3,1fr)}}
      h3{margin:0 0 6px;font-size:16px;font-weight:600}
      .row{display:grid;grid-template-columns:22px 1fr auto;gap:2px 11px;align-items:center;width:100%;padding:9px 0;border-radius:0;border-top:1px solid var(--divider-color);font-size:14px}
      h3+.row{border-top:0}
      .row ha-icon{--mdc-icon-size:19px;display:flex;grid-row:span 2}
      .row b{font-weight:500}
      .row small{font-size:12px}
      .row>:nth-child(3),.row>:nth-child(5){text-align:right}
      .row>:nth-child(3){font-variant-numeric:tabular-nums;overflow-wrap:anywhere;max-width:150px}
      .ok{color:var(--success-color)}.new{color:var(--info-color,#2a78d6)}.mid{color:var(--secondary-text-color)}.none{color:var(--secondary-text-color)}.bad{color:var(--error-color)}
    </style><ha-card><div class="sum">${sum.map(([n, text]) => `<span><b>${n}</b>${text}</span>`).join("")}</div>
      <div class="groups">${groups.map((group) => `<section><h3>${esc(group.name)}</h3>${group.rows.map((row) => `<button class="row" data-id="${esc(row.entity)}">
        <ha-icon class="${CLASS[row.rank]}" icon="mdi:${ICON[row.rank]}"></ha-icon><b>${esc(row.name)}</b><span>${row.version ? esc(row.version) : "—"}</span>
        <small>${esc(row.text)}</small><small>${when(row.at)}</small></button>`).join("")}</section>`).join("")}</div></ha-card>`;
    this.shadowRoot.querySelectorAll(".row").forEach((node) => node.addEventListener("click", () => { if (this._hass.states[node.dataset.id]) this.more(node.dataset.id); }));
  }
}
if (!customElements.get("update-list-card")) customElements.define("update-list-card", UpdateListCard);

// The robot in one place, with only what it accepts today: every button is a native Home Assistant command.
class VacuumCard extends UsageCard {
  getCardSize() { return 6; }
  setConfig(config) {
    if (!String(config.entity).startsWith("vacuum.")) throw new Error("entity must be a vacuum");
    super.setConfig(config);
  }
  entities() {
    const c = this.config;
    return [c.entity, c.battery, c.time, c.area, c.water, c.quiet, c.volume, c.problem].filter(Boolean);
  }
  render() {
    const c = this.config, en = c.label === "Clean", t = (pt, eng) => en ? eng : pt;
    const robot = this._hass.states[c.entity], state = robot?.state, online = Boolean(robot) && !["unavailable", "unknown"].includes(state);
    const problem = this.value(c.problem) === "on", busy = ["cleaning", "returning", "paused"].includes(state);
    const words = !online ? t("Sem conexão", "No connection") : {cleaning: t("Limpando", "Cleaning"), docked: t("Na base", "Docked"), idle: t("Parado", "Stopped"),
      paused: t("Pausado", "Paused"), returning: t("Voltando à base", "Returning to dock"), error: t("Com problema", "Has a problem")}[state] ?? t("Sem leitura", "No reading");
    const number = (id, unit, name) => `<div><b>${fmt(this.value(id))}</b><i>${unit}</i><small>${name}</small></div>`;
    const action = (service, icon, name, on = true, main = false) => `<button class="act ${main ? "main" : ""}" data-service="${service}" ${online && on ? "" : "disabled"}><ha-icon icon="mdi:${icon}"></ha-icon><span>${name}</span></button>`;
    const choice = (title, kind, options, now) => `<div class="line"><span>${title}</span><div class="seg" role="group" aria-label="${title}">${options.map(([value, name]) =>
      `<button data-${kind}="${value}" class="${value === now ? "on" : ""}" aria-pressed="${value === now}" ${online ? "" : "disabled"}>${name}</button>`).join("")}</div></div>`;
    const fan = {gentle: t("Suave", "Gentle"), normal: "Normal", strong: t("Forte", "Strong")}, level = {low: t("Pouca", "Low"), medium: t("Média", "Medium"), high: t("Muita", "High")};
    const listed = (list, names) => (list ?? []).map((value) => [value, names[value] ?? value]);
    const volume = this.value(c.volume), quiet = this.value(c.quiet);
    this.shadowRoot.innerHTML = `<style>${STYLE}
      ha-card{display:grid;gap:24px 34px;--robot:#2a78d6}
      @container(min-width:700px){ha-card{grid-template-columns:1fr 1.15fr}}
      header{display:flex;align-items:center;gap:14px}
      header i{display:grid;place-items:center;width:52px;height:52px;border-radius:50%;flex:none;color:#fff;background:var(--robot)}
      header i ha-icon{--mdc-icon-size:28px}
      .warn header i{background:var(--error-color)} .away header i{background:var(--disabled-color,#777)}
      header b{display:block;font-size:20px;font-weight:600;line-height:1.2}
      .numbers{display:grid;grid-template-columns:repeat(3,1fr);margin:20px 0;text-align:center}
      .numbers b{font-size:27px;font-weight:600;font-variant-numeric:tabular-nums}
      .numbers i{font-style:normal;font-size:13px;margin-left:3px;color:var(--secondary-text-color)}
      .numbers small{display:block;font-size:12px}
      .acts{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}
      .act{display:grid;justify-items:center;align-content:center;gap:5px;min-height:66px;padding:6px 2px;border-radius:14px;font-size:12px;text-align:center;
        background:color-mix(in srgb,var(--primary-text-color) 6%,transparent)}
      .act ha-icon{--mdc-icon-size:23px;color:var(--robot)}
      .act.main{background:var(--robot);color:#fff;font-weight:600}.act.main ha-icon{color:#fff}
      [disabled]{opacity:.42;cursor:default}
      .line{display:grid;grid-template-columns:84px 1fr;gap:12px;align-items:center;min-height:42px;margin-bottom:12px;font-size:14px}
      .line>span{color:var(--secondary-text-color)}
      .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;padding:3px;border-radius:12px;background:color-mix(in srgb,var(--primary-text-color) 7%,transparent)}
      .seg button{min-height:38px;text-align:center;font-size:13px;border-radius:9px}
      .seg .on{background:var(--robot);color:#fff;font-weight:600}
      input{width:100%;accent-color:var(--robot);height:32px}
    </style><ha-card class="${problem || state === "error" ? "warn" : online ? "" : "away"}"><section><header><i><ha-icon icon="mdi:robot-vacuum"></ha-icon></i><div><b>${words}</b><small>${problem ? t("O robô avisou um problema", "The robot reported a problem") : t("Robô aspirador", "Robot vacuum")}</small></div></header>
      <div class="numbers">${number(c.time, "min", t("Limpeza", "Cleaning"))}${number(c.area, "m²", t("Área", "Area"))}${number(c.battery, "%", t("Bateria", "Battery"))}</div>
      <div class="acts">${state === "cleaning" ? action("pause", "pause", t("Pausar", "Pause"), true, true) : action("start", "play", state === "paused" ? t("Continuar", "Resume") : t("Limpar tudo", "Clean all"), true, true)}
        ${action("clean_spot", "target", t("Aqui", "Here"), state !== "docked")}${action("stop", "stop", t("Parar", "Stop"), busy)}${action("return_to_base", "home-import-outline", t("Base", "Dock"), state !== "docked")}${action("locate", "map-marker-radius", t("Achar", "Find"))}</div></section>
      <section>${choice(t("Sucção", "Suction"), "fan", listed(robot?.attributes.fan_speed_list, fan), robot?.attributes.fan_speed)}
        ${c.water ? choice(t("Água", "Water"), "water", listed(this._hass.states[c.water]?.attributes.options, level), this.value(c.water)) : ""}
        ${c.quiet ? choice(t("Silêncio", "Quiet"), "quiet", [["off", t("Desligado", "Off")], ["on", t("Não perturbe", "Do not disturb")]], quiet) : ""}
        ${c.volume ? `<div class="line"><span>${t("Voz", "Voice")} ${valid(volume) ? `${fmt(volume)}%` : ""}</span><input type="range" min="0" max="100" step="10" value="${valid(volume) ? volume : 0}" aria-label="${t("Volume da voz", "Voice volume")}" ${online ? "" : "disabled"}></div>` : ""}</section></ha-card>`;
    const call = (domain, service, data, id) => this._hass.callService(domain, service, data, {entity_id: id});
    const root = this.shadowRoot;
    root.querySelectorAll("[data-service]").forEach((node) => node.addEventListener("click", () => { if (!node.disabled) call("vacuum", node.dataset.service, {}, c.entity); }));
    root.querySelectorAll("[data-fan]").forEach((node) => node.addEventListener("click", () => call("vacuum", "set_fan_speed", {fan_speed: node.dataset.fan}, c.entity)));
    root.querySelectorAll("[data-water]").forEach((node) => node.addEventListener("click", () => call("select", "select_option", {option: node.dataset.water}, c.water)));
    root.querySelectorAll("[data-quiet]").forEach((node) => node.addEventListener("click", () => call("switch", node.dataset.quiet === "on" ? "turn_on" : "turn_off", {}, c.quiet)));
    root.querySelector("input")?.addEventListener("change", (event) => call("number", "set_value", {value: Number(event.target.value)}, c.volume));
    root.querySelector("header").addEventListener("click", () => this.more(c.entity));
  }
}
if (!customElements.get("vacuum-card")) customElements.define("vacuum-card", VacuumCard);

// Wraps a native camera card (card: picture-glance or picture-entity) and shows the last still while the video opens.
// Node-RED keeps one file per camera (monitoramento_cftv, group 7). It is dropped at 30 minutes and always labelled as a picture.
const STILL_MAX = 30 * 60000, STILL_RECHECK = 60000, stills = new Map();
async function loadStill(hass, number) {
  const known = stills.get(number);
  if (known && Date.now() - known.checked < STILL_RECHECK) return known.loading;
  const entry = {checked: Date.now(), at: 0, url: known?.url};
  stills.set(number, entry);
  entry.loading = (async () => {
    try {
      const {url} = await hass.callWS({type: "media_source/resolve_media", media_content_id: `media-source://media_source/local/cameras/cftv_${number}.jpg`});
      const reply = await fetch(url, {cache: "no-store"});
      const written = Date.parse(reply.headers.get("Last-Modified")), now = Date.parse(reply.headers.get("Date"));
      if (!reply.ok || !(now - written < STILL_MAX)) return entry;
      const picture = URL.createObjectURL(await reply.blob());
      if (entry.url) URL.revokeObjectURL(entry.url);
      entry.url = picture;
      // The server's own clock gives the age, so a phone with the wrong time cannot hide or keep a picture.
      entry.at = Date.now() - Math.max(0, now - written);
    } catch { /* no still: the native card keeps its own loading state */ }
    return entry;
  })();
  return entry.loading;
}
const deepAll = (root, tag, found = []) => {
  if (root?.shadowRoot) deepAll(root.shadowRoot, tag, found);
  for (const el of root?.querySelectorAll("*") ?? []) {
    if (el.localName === tag) found.push(el);
    if (el.shadowRoot) deepAll(el.shadowRoot, tag, found);
  }
  return found;
};
// Home Assistant opens two players and keeps the one that works, so an empty video beside the good one is normal.
const hasPicture = (v) => v.readyState >= 3 && v.currentTime > 0 && v.videoWidth > 0;
const playingVideo = (root) => deepAll(root, "video").find(hasPicture);
// The gate asks for more: a paused or frozen video keeps its last picture, so "live" needs new frames in the last seconds.
const FROZEN = 3000, SAMPLE = 1500, frameMarks = new WeakMap();
// Invisible, or without a way to know it: not the picture on the screen, so the notice stays.
const onScreen = (v) => v.getClientRects().length > 0 && v.checkVisibility?.({checkOpacity: true, checkVisibilityCSS: true}) === true;
// A clock that only moves forward: the time of the phone may be corrected while the question is open.
const movingVideo = (root, now = performance.now()) => {
  // Only the one player that shows a picture counts. With none, or two at once, nothing proves which one the person sees.
  const seen = (root.localName === "video" ? [root] : deepAll(root, "video")).filter((v) => v.videoWidth > 0 && onScreen(v));
  const v = seen.length === 1 ? seen[0] : null, playing = v && !v.paused && !v.ended && v.readyState >= 2;
  // Frames that reached the screen: the total also counts the dropped ones. Without the count the notice comes back at once.
  const count = playing ? v.getVideoPlaybackQuality?.() : null, frames = count ? count.totalVideoFrames - (count.droppedVideoFrames || 0) : 0;
  const before = frameMarks.get(root);
  const source = v && (v.srcObject ?? v.currentSrc), track = v?.srcObject?.getVideoTracks?.().map((one) => one.id).join() ?? "";
  // Another player, stream or track, a count that went back or a pause in the readings starts a new measure: old frames prove nothing about now.
  const same = frames > 0 && before?.v === v && before.source === source && before.track === track && now - before.read < SAMPLE && before.frames > 0 && frames >= before.frames;
  const at = !same ? -Infinity : frames > before.frames ? now : before.at;
  frameMarks.set(root, {v, source, track, frames, at, read: now});
  return now - at < FROZEN;
};
// See and act together (owner, 2026-12-31): the gate button over its own camera, on the camera's page and in full screen.
// It presses the same Home Assistant button as Home and always asks here: a native dialog would stay behind the full screen.
class CameraGate {
  constructor(config, english, live) {
    Object.assign(this, {config, live, t: (pt, eng) => english ? eng : pt, element: document.createElement("div")});
    this.element.style.cssText = "position:absolute;left:max(8px,var(--cam-left,0px));bottom:max(4px,var(--cam-bottom,0px));max-width:calc(100% - max(8px,var(--cam-left,0px)) - max(8px,var(--cam-right,0px)));box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:4px 4px 4px 10px;border-radius:12px;background:rgba(0,0,0,.72);color:#fff;font-size:14px;line-height:1.3;z-index:2";
    this.element.addEventListener("click", (event) => {
      event.stopPropagation();
      const action = event.target.closest("button")?.dataset.gate;
      if (action === "ask" && this.ready()) {
        this.ask = performance.now();
        this.live(true); // each question starts a new measure of the picture
      }
      else if (action === "no") this.ask = null;
      // A double tap on the first button never confirms.
      else if (action === "yes" && this.ask && performance.now() - this.ask > 700) this.send();
      this.update();
    });
  }
  ready() {
    const state = this.hass?.states[this.config.button];
    return Boolean(state) && state.state !== "unavailable" && !this.sent;
  }
  async send() {
    this.ask = null;
    if (!this.ready()) return;
    this.sent = "sending"; // one confirmation, one request
    this.update();
    try {
      await this.hass.callService("button", "press", {}, {entity_id: this.config.button});
      this.sent = "sent";
    } catch { this.sent = "failed"; }
    this.update();
    setTimeout(() => { this.sent = null; this.update(); }, 6000);
  }
  update(hass) {
    if (hass) this.hass = hass;
    const {t, config} = this;
    if (this.ask && (performance.now() - this.ask > 15000 || !this.ready())) this.ask = null;
    // The evaluated position, as on Home: security_access_* only repeats the last reading, which may be old.
    const states = this.hass?.states ?? {}, overview = states["sensor.security_overview"], role = config.sensor.replace("sensor.security_access_", "");
    const evaluated = overview && !["unknown", "unavailable"].includes(overview.state) ? overview.attributes[role]?.position : null;
    const position = {closed: t("Fechado", "Closed"), not_closed: t("Aberto", "Open")}[openingPosition(states[config.contact], evaluated)] ?? t("Sem confirmação", "Not confirmed");
    const button = (action, text, main) => `<button type="button" data-gate="${action}" style="flex:none;min-height:44px;padding:0 11px;border:0;border-radius:9px;font:inherit;font-weight:600;white-space:nowrap;cursor:pointer;color:${main ? "#fff" : "inherit"};background:${main ? "#1f6fb2" : "rgba(255,255,255,.18)"}">${text}</button>`;
    const label = (text, note) => `<span style="flex:1 1 auto;min-width:0;padding:4px 4px 4px 0">${text}${note ? `<br><small style="font-size:12px;opacity:.85">${note}</small>` : ""}</span>`;
    const html = this.sent ? label({sending: t("Enviando…", "Sending…"), sent: t("Pedido enviado. Acompanhe pela câmera.", "Request sent. Watch the camera."), failed: t("Não foi possível enviar", "Could not send")}[this.sent])
      : this.ask ? label(esc(config.text), this.live() ? "" : t("A imagem ainda não é ao vivo", "The picture is not live yet")) + button("no", t("Cancelar", "Cancel")) + button("yes", t("Acionar", "Activate"), true)
      : label(esc(config.name), position) + (this.ready() ? button("ask", t("Abrir ou fechar", "Open or close"), true) : label(t("Botão indisponível", "Button unavailable")));
    if (html === this.html) return;
    this.html = this.element.innerHTML = html;
  }
}
// The stage always lies down, like a video app: a phone held upright, or with its rotation locked, gets the picture
// turned by 90 degrees, with the top of the picture on the right edge, and the safe areas turn with it.
// Home Assistant's players stop 97 px before the bottom of the page and sit on a rounded grey card: both are taken away.
// A computer never turns it, even with a touch screen. An iPad calls itself a Macintosh.
const isMobile = (nav) => /Android|iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
const FULL_STYLE = `
  .cam-stage{--cam-w:100vw;--cam-h:100vh;--cam-left:env(safe-area-inset-left);--cam-right:env(safe-area-inset-right);--cam-top:env(safe-area-inset-top);--cam-bottom:env(safe-area-inset-bottom);
    position:absolute;left:0;top:0;width:var(--cam-w);height:var(--cam-h);display:grid;place-items:center;overflow:hidden;background:#000}
  .cam-frame{width:min(var(--cam-w),calc(var(--cam-h) * 16 / 9));position:relative;pointer-events:none;
    --video-max-height:none;--ha-card-background:#000;--ha-card-border-radius:0;--ha-card-border-width:0;--ha-card-box-shadow:none}
  @supports (height:100dvh){.cam-stage{--cam-h:100dvh}}
  @media (orientation:portrait){
    .cam-stage.mobile{--cam-w:100vh;--cam-h:100vw;--cam-left:env(safe-area-inset-top);--cam-right:env(safe-area-inset-bottom);--cam-top:env(safe-area-inset-right);--cam-bottom:env(safe-area-inset-left);
      left:100%;transform-origin:0 0;transform:rotate(90deg)}
    @supports (height:100dvh){.cam-stage.mobile{--cam-w:100dvh}}
  }`;
class CameraStillCard extends HTMLElement {
  setConfig(config) {
    const {type, card, label, gate, ...native} = config;
    const camera = /^camera\.cftv_(\d\d)(?:_hd)?$/.exec(native.camera_image ?? native.entity ?? "");
    if (!camera || !["picture-glance", "picture-entity"].includes(card)) throw new Error("card and a camera.cftv_NN are required");
    if (gate && !(/^button\./.test(gate.button) && gate.sensor && gate.contact && gate.name && gate.text)) throw new Error("gate needs button, sensor, contact, name and text");
    this.gateConfig = gate; // Used only by openFull: a stray touch on the card itself can only open the camera.
    this.style.cssText = "display:block;position:relative";
    this.number = camera[1];
    this.english = label === "Picture";
    this.contain = native.fit_mode === "contain";
    this.done = false;
    this.dropStill();
    if (!this.button) {
      this.button = document.createElement("button");
      this.button.type = "button";
      this.button.innerHTML = `<ha-icon icon="mdi:fullscreen" style="--mdc-icon-size:22px"></ha-icon>`;
      this.button.style.cssText = "position:absolute;right:4px;bottom:4px;width:40px;height:40px;display:grid;place-items:center;border:0;border-radius:10px;background:rgba(0,0,0,.45);color:#fff;cursor:pointer;z-index:1";
      this.button.addEventListener("click", (event) => { event.stopPropagation(); this.openFull(); });
      // A single camera view opens full screen from a touch anywhere on the video.
      this.addEventListener("ll-custom", (event) => {
        if (!event.detail?.camera_fullscreen) return;
        event.stopPropagation();
        this.openFull();
      });
    }
    this.button.title = this.english ? "Full screen" : "Tela cheia";
    this.button.setAttribute("aria-label", this.button.title);
    this.ready = window.loadCardHelpers().then((helpers) => {
      this.helpers = helpers;
      this.card = helpers.createCardElement({type: card, ...native});
      if (this._hass) this.card.hass = this._hass;
      this.replaceChildren(this.card, this.button);
    });
  }
  getCardSize() { return this.card?.getCardSize?.() ?? 3; }
  set hass(hass) {
    this._hass = hass;
    if (this.card) this.card.hass = hass;
    if (this.full) {
      this.full.hd.hass = hass;
      this.full.gate?.update(hass);
    }
    if (!this.timer && this.isConnected) this.start();
  }
  connectedCallback() { if (this._hass) this.start(); }
  disconnectedCallback() {
    clearInterval(this.timer);
    this.timer = null;
    this.dropStill();
    this.closeFull();
  }
  dropStill() {
    this.still?.remove();
    this.still = null;
  }
  start() {
    clearInterval(this.timer);
    this.done = false;
    this.timer = setInterval(() => this.check(), 400);
    this.check();
  }
  async check() {
    if (this.done || this.busy || !this._hass) return;
    this.busy = true;
    try {
      const entry = await loadStill(this._hass, this.number);
      await this.ready;
      if (!this.isConnected) return;
      const holder = deepAll(this, "hui-image").find((el) => !el.closest("dialog"));
      if (holder?.shadowRoot && playingVideo(holder.shadowRoot)) {
        this.done = true;
        clearInterval(this.timer);
        this.dropStill();
      } else if (!entry.at || Date.now() - entry.at >= STILL_MAX) this.dropStill();
      else if (holder?.shadowRoot) this.show(holder, entry);
    } finally { this.busy = false; }
  }
  show(holder, entry) {
    if (!this.still) {
      this.still = document.createElement("div");
      this.still.style.cssText = "position:absolute;inset:0;pointer-events:none;background:#000";
      this.still.innerHTML = `<img alt="" style="width:100%;height:100%;display:block;object-fit:${this.contain ? "contain" : "cover"}">
        <span style="position:absolute;left:8px;top:8px;padding:2px 7px;border-radius:6px;background:rgba(0,0,0,.6);color:#fff;font-size:11px;line-height:1.4"></span>`;
      holder.style.position = "relative";
      holder.style.display = "block";
    }
    if (this.still.parentNode !== holder.shadowRoot) holder.shadowRoot.append(this.still);
    const [img, tag] = this.still.children, minutes = Math.floor((Date.now() - entry.at) / 60000);
    if (img.src !== entry.url) img.src = entry.url;
    const text = this.english ? `Picture · ${minutes} min ago` : `Foto · há ${minutes} min`;
    if (tag.textContent !== text) tag.textContent = text;
  }
  // One touch: the picture already on the card fills the screen at once and the HD stream takes its place when it plays.
  // The dialog keeps the player inside Home Assistant's tree, which it needs, and above everything else.
  // iPhone has no full screen for a page, so there the dialog itself covers the whole page.
  openFull() {
    if (this.full || !this.helpers || !this._hass) return;
    const dialog = document.createElement("dialog"), layer = document.createElement("div"), stage = document.createElement("div");
    dialog.style.cssText = "width:100vw;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#000";
    layer.style.cssText = "position:relative;width:100%;height:100%;background:#000;overflow:hidden";
    stage.className = isMobile(navigator) ? "cam-stage mobile" : "cam-stage";
    layer.innerHTML = `<style>${FULL_STYLE}</style>`;
    layer.append(stage);
    dialog.append(layer);
    stage.innerHTML = `<video muted autoplay playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain"></video>
      <div class="cam-frame" style="opacity:.001"></div>
      <button type="button" style="position:absolute;left:max(12px,var(--cam-left));top:max(12px,var(--cam-top));width:44px;height:44px;display:grid;place-items:center;border:0;border-radius:12px;background:rgba(0,0,0,.55);color:#fff;cursor:pointer"><ha-icon icon="mdi:close"></ha-icon></button>`;
    const [video, frame, close] = stage.children, now = playingVideo(this.card);
    video.muted = true;
    if (now?.srcObject) video.srcObject = now.srcObject;
    else if (now) {
      const canvas = document.createElement("canvas");
      canvas.width = now.videoWidth;
      canvas.height = now.videoHeight;
      canvas.getContext("2d").drawImage(now, 0, 0);
      video.poster = canvas.toDataURL("image/jpeg", 0.8);
    } else {
      const entry = stills.get(this.number);
      if (entry?.at && Date.now() - entry.at < STILL_MAX) video.poster = entry.url;
    }
    const hd = this.helpers.createCardElement({type: "picture-entity", entity: `camera.cftv_${this.number}_hd`, camera_view: "live",
      show_name: false, show_state: false, aspect_ratio: "16:9", fit_mode: "contain", tap_action: {action: "none"}, hold_action: {action: "none"}});
    hd.hass = this._hass;
    frame.append(hd);
    close.setAttribute("aria-label", this.english ? "Close" : "Fechar");
    close.addEventListener("click", () => this.closeFull());
    const gate = this.gateConfig ? new CameraGate(this.gateConfig, this.english, (fresh) => {
      const shown = frame.style.opacity === "1" ? hd : video; // Only the video on the screen: the HD one starts invisible.
      if (fresh) frameMarks.delete(shown);
      return movingVideo(shown);
    }) : null;
    if (gate) {
      gate.update(this._hass);
      stage.append(gate.element);
    }
    const pulse = gate && setInterval(() => gate.update(), 500); // The notice comes back when the picture stops.
    const watch = setInterval(() => {
      // The frame waits almost transparent, not at zero, so a player hidden by anything around it still counts as hidden.
      if (!deepAll(hd, "video").some((v) => hasPicture(v) && v.getClientRects().length > 0 && v.checkVisibility?.({checkOpacity: true, checkVisibilityCSS: true}) !== false)) return;
      clearInterval(watch);
      frame.style.opacity = "1";
      video.srcObject = null;
      video.removeAttribute("poster");
    }, 300);
    const leave = () => { if (!document.fullscreenElement) this.closeFull(); };
    dialog.addEventListener("close", () => this.closeFull());
    this.full = {hd, gate, dialog, layer, end: () => {
      clearInterval(watch);
      clearInterval(pulse);
      document.removeEventListener("fullscreenchange", leave);
      video.srcObject = null;
    }};
    this.append(dialog);
    dialog.showModal();
    layer.requestFullscreen?.({navigationUI: "hide"}).then(() => {
      document.addEventListener("fullscreenchange", leave);
      return screen.orientation?.lock?.("landscape");
    }).catch(() => { /* the layer already covers the page */ });
  }
  closeFull() {
    if (!this.full) return;
    const {dialog, layer, end} = this.full;
    this.full = null;
    end();
    if (document.fullscreenElement === layer) document.exitFullscreen().catch(() => {});
    dialog.remove();
  }
}
if (!customElements.get("camera-still-card")) customElements.define("camera-still-card", CameraStillCard);
// The dashboards changed address, and each account keeps its own first page and sidebar with the old ones.
// Only the account's own session may write them, so the first open of any dashboard moves them, once.
const MOVED_PAGES = {"painel-casa": "house-home-pt", "casa-en": "house-home", "creta-viagens": "house-car-pt", "creta-en": "house-car", "painel-sistema": "house-system"};
// The copies of the other language leave the sidebar. System has only one version, and history goes as the owner asked.
const OTHER_LANGUAGE = {
  en: ["house-home-pt", "house-car-pt", "house-cameras-pt", "painel-seguranca", "history"],
  pt: ["house-home", "house-car", "house-cameras", "seguranca-en"]};
const movedAccount = (core, bar, panels, language) => {
  const old = (page) => Object.hasOwn(MOVED_PAGES, page) && Object.hasOwn(panels, MOVED_PAGES[page]);
  const move = (list) => [...new Set((list ?? []).map((page) => old(page) ? MOVED_PAGES[page] : page))];
  const result = {}, first = move([core?.default_panel])[0], english = /^en/.test(language ?? "");
  if (old(core?.default_panel)) result.core = {...core, default_panel: first};
  if (!result.core && ![...(bar?.panelOrder ?? []), ...(bar?.hiddenPanels ?? [])].some(old)) return result;
  const order = move(bar?.panelOrder);
  const others = Object.hasOwn(panels, "house-home") ? [...OTHER_LANGUAGE[english ? "en" : "pt"], ...(english ? ["seguranca-en"] : [])] : [];
  // The page the account opens first is never hidden.
  const hidden = [...new Set([...move(bar?.hiddenPanels), ...others])].filter((page) => page !== first);
  const cameras = english ? "house-cameras" : "house-cameras-pt", car = order.indexOf(english ? "house-car" : "house-car-pt");
  if (car >= 0 && !order.includes(cameras)) order.splice(car + 1, 0, cameras);
  const sidebar = {...bar, panelOrder: order, hiddenPanels: hidden};
  if (JSON.stringify(sidebar) !== JSON.stringify(bar)) result.sidebar = sidebar;
  return result;
};
// Each key is read again right before it is saved, and a change that arrives meanwhile from another window wins:
// Home Assistant reports every save in order, so what was replaced in those milliseconds goes back.
const moveAccountPages = async (hass) => {
  const ask = (type, data) => hass.connection.sendMessagePromise({type: `frontend/${type}_user_data`, ...data});
  const read = async (key) => (await ask("get", {key})).value;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of ["sidebar", "core"]) {
    const seen = [], stop = await hass.connection.subscribeMessage((event) => seen.push(event.value), {type: "frontend/subscribe_user_data", key});
    try {
      const core = key === "core" ? seen.at(-1) : await read("core");
      const mine = movedAccount(core, key === "core" ? null : seen.at(-1), hass.panels, hass.locale?.language ?? hass.language)[key];
      if (!mine) continue;
      const at = seen.length;
      await ask("set", {key, value: mine});
      const after = seen.slice(at), theirs = after.filter((value) => !same(value, mine)).at(-1);
      if (theirs !== undefined && same(after.at(-1), mine)) await ask("set", {key, value: theirs});
    } finally { stop(); }
  }
};
if (document.querySelector) {
  let tries = 0;
  const wait = setInterval(() => {
    const hass = document.querySelector("home-assistant")?.hass;
    if (!(hass?.connection && hass.panels && hass.user) && ++tries < 60) return;
    clearInterval(wait);
    if (hass?.connection) moveAccountPages(hass).catch(() => { /* the next open tries again */ });
  }, 500);
}
