// All observations and estimates come from HA. The card handles presentation only.
class VehicleRangeCard extends HTMLElement {
  setConfig(config) {
    this.config = config;
    if (!this.shadowRoot) this.attachShadow({mode: "open"});
    this.signature = null;
  }

  getCardSize() { return 6; }

  set hass(hass) {
    const c = this.config;
    if (!c) return;
    const [tank, native, estimate, windowSensor, reference, odometer] =
      [c.fuel, c.native, c.estimate, c.window, c.reference, c.odometer].map(id => hass.states[id]);
    const a = windowSensor?.attributes || {};
    const minute = Math.floor(Date.now() / 60000);
    const signature = JSON.stringify([minute, tank?.state, native?.state, estimate?.state,
      windowSensor?.state, a.end_time, a.km_per_l, a.distance_km, a.start_time,
      reference?.state, odometer?.state]);
    if (signature === this.signature) return;
    this.signature = signature;
    const en = c.title === "Range";
    const t = (pt, eng) => en ? eng : pt;
    const valid = value => value != null && String(value).trim() !== "" && Number.isFinite(Number(value));
    const fmt = (v, digits = 0) => valid(v)
      ? Number(v).toLocaleString("pt-BR", {minimumFractionDigits: digits, maximumFractionDigits: digits}) : "—";
    const date = value => valid(value) ? new Date(Number(value) * 1000).toLocaleDateString(
      "pt-BR", {day:"2-digit", month:"2-digit", timeZone:hass.config.time_zone}) : "—";
    const fuel = valid(tank?.state) ? Math.min(100, Math.max(0, Number(tank.state))) : null;
    const ranges = /^Etanol (\d+)-(\d+) km \/ Gasolina (\d+)-(\d+) km$/.exec(reference?.state || "");
    const scale = Math.max(1, ...[native?.state, estimate?.state, ranges?.[4]].filter(valid).map(Number));
    const track = (name, low, high, color) => {
      const left = valid(low) ? 100 * Number(low) / scale : 0;
      const width = valid(high) ? Math.max(0, 100 * Number(high) / scale - left) : 0;
      return `<div class="row"><span>${name}</span><i><b style="left:${left}%;width:${width}%;background:${color}"></b></i>
        <strong>${fmt(low)}–${fmt(high)} km</strong></div>`;
    };
    const gauge = (label, value, icon, color) => `<div class="metric" style="--accent:${color}">
      <div class="caption"><ha-icon icon="${icon}"></ha-icon>${label}</div>
      <div class="value">${fmt(value)} <small>km</small></div>
      <i><b style="width:${valid(value) ? 100 * Number(value) / scale : 0}%"></b></i></div>`;
    const unavailable = windowSensor?.state === "no_refill"
      ? t("Aguardando o próximo abastecimento", "Waiting for the next refill")
      : windowSensor?.state === "insufficient"
        ? t("Acumulando distância e consumo", "Collecting distance and fuel data")
        : t("Sem leitura recente e sincronizada", "No recent matched reading");
    this.shadowRoot.innerHTML = `
      <style>
        :host{display:block;container-type:inline-size}
        ha-card{display:block;padding:17px 18px;color:var(--primary-text-color);font-variant-numeric:tabular-nums}
        header,.caption,.row,.summary,footer{display:flex;align-items:center;gap:7px}
        header{font-weight:600;font-size:16px}
        .right{margin-left:auto}
        ha-icon{--mdc-icon-size:18px;color:var(--accent,var(--primary-color))}
        .fuel{display:flex;align-items:center;gap:6px;font-size:14px}
        .ticks{width:65px;height:10px;overflow:hidden;border-radius:2px;background:var(--track);
          mask:repeating-linear-gradient(to right,#000 0 4px,transparent 4px 6px)}
        .ticks div{height:100%;background:var(--primary-color)}
        .metrics{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:18px 0 12px}
        .caption{font-size:13px;font-weight:500}
        .value{font-size:clamp(30px,10cqw,40px);line-height:1.27;font-weight:600;letter-spacing:-1px}
        small{font-size:15px;font-weight:400;color:var(--secondary-text-color);letter-spacing:0}
        ha-card{--track:color-mix(in srgb,currentColor 12%,transparent)}
        i,b{display:block;position:relative;height:6px;border-radius:8px}
        i{background:var(--track);overflow:hidden;margin-top:5px;flex:1}
        b{background:var(--accent)}
        .summary{flex-wrap:wrap;font-size:13px;font-weight:500}
        .summary span+span:before{content:"·";margin-right:7px;color:var(--secondary-text-color)}
        .hint,footer{font-size:12px;color:var(--secondary-text-color)}
        .hint{margin-top:3px}
        section{margin-top:14px;border-top:1px solid var(--divider-color);padding-top:12px}
        .row{font-size:13px;gap:12px;margin-top:7px}
        .row span{min-width:58px}
        .row i{margin:0}
        strong{font-weight:500}
        footer{margin-top:14px}
        @container (max-width:310px){ha-card{padding:13px}.metrics{gap:10px}.ticks{width:40px}.row{gap:7px}}
      </style>
      <ha-card>
        <header>${t("Autonomia","Driving range")}
          <span class="fuel right"><ha-icon icon="mdi:gas-station"></ha-icon>
          <span class="ticks"><div style="width:${fuel ?? 0}%"></div></span>${fmt(fuel)}%</span>
        </header>
        <div class="metrics">
          ${gauge("Bluelink", native?.state, "mdi:car-connected", "#439cf4")}
          ${gauge(t("Calculada","Calculated"), estimate?.state, "mdi:map-marker-distance", "#17b497")}
        </div>
        ${valid(estimate?.state) ? `<div class="summary"><span>≈ ${fmt(a.km_per_l, 2)} km/L</span><span>${fmt(a.distance_km, 1)} km</span><span>${t("desde","since")} ${date(a.start_time)}</span></div>
        <div class="hint">${t("Estimativa pelo odômetro e nível do tanque","Estimate from odometer and fuel level")} · Bluelink</div>` :
        `<div class="hint">${unavailable}</div>`}
        <section><div class="caption">PBEV · ${t("várias versões","multiple versions")}</div>
          ${track(t("Etanol","Ethanol"),ranges?.[1],ranges?.[2],"#de9c39")}
          ${track(t("Gasolina","Gasoline"),ranges?.[3],ranges?.[4],"#9481e6")}
        </section>
        <footer><ha-icon icon="mdi:counter"></ha-icon>${t("Odômetro","Odometer")} ${fmt(odometer?.state)} km
          <span class="right">${valid(a.end_time) ? t("Há ","")+fmt(Math.max(0, minute - Math.floor(Number(a.end_time)/60)))+t(" min"," min ago") : ""}</span>
        </footer>
      </ha-card>`;
  }
}
if (!customElements.get("vehicle-range-card")) customElements.define("vehicle-range-card", VehicleRangeCard);
