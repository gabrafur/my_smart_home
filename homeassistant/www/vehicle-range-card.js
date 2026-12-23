const valid = value => value != null && String(value).trim() !== "" && Number.isFinite(Number(value));
const fmt = (v, digits = 0) => valid(v)
      ? Number(v).toLocaleString("pt-BR", {minimumFractionDigits: digits, maximumFractionDigits: digits}) : "—";

// All observations and estimates come from HA. The card handles presentation only.
class VehicleRangeCard extends HTMLElement {
  setConfig(config) {
    this.config = config;
    if (!this.shadowRoot) this.attachShadow({mode: "open"});
    this.signature = null;
  }

  getCardSize() { return 8; }

  set hass(hass) {
    const c = this.config;
    if (!c) return;
    const [tank, native, snapshot, reference, odometer] =
      [c.fuel, c.native, c.snapshot, c.reference, c.odometer].map(id => hass.states[id]);
    // Render a single versioned record. Never mix live SQL fields with retained values.
    const parts = (snapshot?.state || "").split("|");
    const [version, quality, end_time, calculated, km, start_time, start_percent, fuel_percent,
      distance_km, used_liters, remaining_liters, km_per_l, start_odometer, end_odometer,
      start_reported, end_reported, observations, refill_time, km_per_day, usage_days, refill_percent] = parts;
    const estimate = {state: version === "v1" && parts.length === 21 ? km : null};
    const a = {end_time, start_time, start_percent, fuel_percent, distance_km, used_liters,
      remaining_liters, km_per_l, start_odometer, end_odometer, start_reported, end_reported,
      observations, refill_time, km_per_day, usage_days, refill_percent};
    const seconds = Math.max(0, Math.floor(Date.now()/1000 - Number(end_time)));
    const elapsed = seconds < 60 ? fmt(seconds) + " s" : fmt(Math.floor(seconds/60)) + " min";
    const signature = JSON.stringify([elapsed, tank?.state, native?.state, snapshot?.state,
      reference?.state, odometer?.state]);
    if (signature === this.signature) return;
    this.signature = signature;
    const en = c.title === "Range";
    const t = (pt, eng) => en ? eng : pt;
    const fuel = valid(tank?.state) ? Math.min(100, Math.max(0, Number(tank.state))) : null;
    const ranges = /^Etanol (\d+)-(\d+) km \/ Gasolina (\d+)-(\d+) km$/.exec(reference?.state || "");
    const scale = Math.max(1, ...[native?.state, estimate?.state, ranges?.[4]].filter(valid).map(Number));
    const track = (name, low, high, color) => {
      const left = valid(low) ? 100 * Number(low) / scale : 0;
      const width = valid(high) ? Math.max(0, 100 * Number(high) / scale - left) : 0;
      return `<div class="row"><span>${name}</span><i><b style="left:${left}%;width:${width}%;background:${color}"></b></i>
        <strong>${fmt(low)}–${fmt(high)} km</strong></div>`;
    };
    const gauge = (label, value, icon, color, digits = 0) => `<div class="metric" style="--accent:${color}">
      <div class="caption"><ha-icon icon="${icon}"></ha-icon>${label}</div>
      <div class="value">${fmt(value,digits)} <small>km</small></div>
      <i><b style="width:${valid(value) ? 100 * Number(value) / scale : 0}%"></b></i></div>`;
    const stamp = v => valid(v) && Number(v) > 0 ? new Date(Number(v)*1000).toLocaleString("pt-BR",
      {day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZone:hass.config.time_zone}) : "—";
    const endpoint = (label, observed, reported, km, pct) => `<div class="endpoint">
      <strong>${label} · ${fmt(km,3)} km · ${fmt(pct)}%</strong>
      <div class="hint">Bluelink ${stamp(observed)} · HA ${stamp(reported)}</div></div>`;
    const expanded = this.shadowRoot.querySelector("details")?.open;
    const refilled = version === "v1" && quality === "refilled" && parts.length === 3;
    const refillDate = value => {
      if (!valid(value) || Number(value) <= 0) return null;
      const day = new Date(Number(value) * 1000);
      if (!Number.isFinite(day.getTime())) return null;
      return day.toLocaleDateString(en ? "en-GB" : "pt-BR",
        {day:"numeric", month:"short", year:"numeric", timeZone:hass.config.time_zone}).replaceAll(" de ", " ");
    };
    const lastRefill = refilled ? refillDate(parts[2]) : valid(estimate.state) ? refillDate(a.start_time) : null;
    const forecast = valid(estimate.state) ? refillDate(a.refill_time) : null;
    const unavailable = refilled
      ? t("Aguardando leitura recente do carro","Waiting for a recent car reading")
      : t("Sem estimativa válida","No valid estimate");
    const label = {
      fresh: t("Estimativa atual","Current estimate"),
      stale: t("Desatualizada · última estimativa válida","Outdated · last valid estimate"),
      pending: t("Aguardando sincronização · última estimativa válida","Sync pending · last valid estimate"),
      no_time: t("Horário da telemetria não confirmado","Telemetry time unconfirmed")
    }[quality];
    const age = valid(end_time) && Number(end_time) > 0 && quality !== "no_time"
      ? elapsed : "—";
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
        .value{font-size:clamp(23px,8.6cqw,36px);line-height:1.27;font-weight:600;letter-spacing:-1px}
        small{font-size:15px;font-weight:400;color:var(--secondary-text-color);letter-spacing:0}
        ha-card{--track:color-mix(in srgb,currentColor 12%,transparent)}
        i,b{display:block;position:relative;height:6px;border-radius:8px}
        i{background:var(--track);overflow:hidden;margin-top:5px;flex:1}
        b{background:var(--accent)}
        .summary{flex-wrap:wrap;font-size:13px;font-weight:500}
        .summary span+span:before{content:"·";margin-right:7px;color:var(--secondary-text-color)}
        .hint,footer{font-size:12px;color:var(--secondary-text-color)}
        .hint{margin-top:3px}
        details{margin-top:8px;font-size:13px}
        summary{cursor:pointer;color:var(--primary-color);font-weight:500}
        .endpoint{padding-left:10px;border-left:3px solid #17b497;margin:10px 0}
        .endpoint+.endpoint{border-color:#439cf4}
        .reading{border-left:3px solid #de9c39;padding:2px 8px;margin:10px 0;font-size:13px}
        .reading.current{border-color:#17b497}
        .reading strong{display:block;margin-bottom:3px}
        .forecast{display:grid;grid-template-columns:1fr 1fr;margin-top:14px;padding:11px;
          border-radius:12px;background:color-mix(in srgb,#17b497 10%,transparent)}
        .refill{display:grid;justify-items:center;align-content:start;gap:2px;text-align:center}
        .refill+.refill{border-inline-start:1px solid var(--track)}
        .refill ha-icon{color:#17b497}
        .refill:first-child ha-icon{color:var(--primary-color)}
        .refill strong{font-size:clamp(15px,4.6cqw,20px);font-weight:600;line-height:1.35}
        .forecast>.hint{grid-column:1/-1;text-align:center}
        @container(max-width:410px){
          .forecast{padding:10px 4px}
          .refill .caption{font-size:12px;gap:4px}
          .refill ha-icon{--mdc-icon-size:15px}
          .forecast>.hint{font-size:11px}
        }
        @container(max-width:350px){.refill ha-icon{display:none}.refill .caption{font-size:11px}}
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
          ${gauge(t("Calculada","Calculated"), estimate.state, "mdi:map-marker-distance", quality === "fresh" ? "#17b497" : "#de9c39",1)}
        </div>
        ${valid(estimate?.state) ? `<div class="reading ${quality === "fresh" ? "current" : ""}">
          <strong>${label || unavailable}</strong>
          Bluelink ${stamp(end_time)} · ${age}
          <div class="hint">${t("Cálculo","Calculated")} ${stamp(calculated)} · ${t("Reporte HA","HA report")} ${stamp(end_reported)}</div>
        </div>
        <div class="summary">
          <span>≈ ${fmt(a.km_per_l, 2)} km/L</span>
          <span>${fmt(a.distance_km, 1)} ${t("km rodados","km driven")}</span>
        </div>` :
        `<div class="hint">${unavailable}</div>`}
        ${valid(estimate?.state) && valid(a.start_odometer) ? `<details ${expanded ? "open" : ""}>
          <summary>${t("Ver cálculo","Show calculation")} · ${fmt(a.observations)} ${t("leituras","readings")}</summary>
          ${endpoint(t("Abastecimento","Refill"),a.start_time,a.start_reported,a.start_odometer,a.start_percent)}
          ${endpoint(t("Última leitura","Latest"),a.end_time,a.end_reported,a.end_odometer,a.fuel_percent)}
          <div>${fmt(a.km_per_l,2)} km/L × ${fmt(a.remaining_liters,2)} L ≈ ${fmt(estimate.state,1)} km</div>
          <div class="hint">${t("Consumo habitual ajustado por","Typical consumption adjusted by")} ${fmt(a.distance_km,1)} km ${t("e","and")} ${fmt(a.used_liters,1)} L ${t("deste tanque","from this tank")}.</div>
          <div class="hint">${t("Cálculo pelo odômetro e nível do tanque do Bluelink. Litros estimados para um tanque de 50 L.","Based on Bluelink odometer and fuel level. Liters estimated for a 50 L tank.")}</div>
        </details>` : ""}
        <div class="forecast">
          <div class="refill">
            <div class="caption"><ha-icon icon="mdi:gas-station-outline"></ha-icon>${t("Último abastecimento","Last refill")}</div>
            <strong>${lastRefill || "—"}</strong>
          </div>
          <div class="refill">
            <div class="caption"><ha-icon icon="mdi:calendar-clock-outline"></ha-icon>${t("Próximo previsto","Estimated next refill")}</div>
            <strong>${forecast || "—"}</strong>
          </div>
          ${!valid(estimate.state) ? "" : forecast ? `<div class="hint">${fmt(a.km_per_day,1)} ${t("km/dia","km/day")} · ${fmt(a.usage_days,1)} ${t("dias","days")} · ${t("nível habitual","typical level")} ${fmt(a.refill_percent,1)}%</div>`
            : `<div class="hint">${t("Histórico de uso insuficiente","More usage history needed")}</div>`}
        </div>
        <section><div class="caption">PBEV · ${t("várias versões","multiple versions")}</div>
          ${track(t("Etanol","Ethanol"),ranges?.[1],ranges?.[2],"#de9c39")}
          ${track(t("Gasolina","Gasoline"),ranges?.[3],ranges?.[4],"#9481e6")}
        </section>
        <footer><ha-icon icon="mdi:counter"></ha-icon>${t("Odômetro","Odometer")} ${fmt(odometer?.state)} km
        </footer>
      </ha-card>`;
  }
}
if (!customElements.get("vehicle-range-card")) customElements.define("vehicle-range-card", VehicleRangeCard);

class VehicleDetailsCard extends HTMLElement {
  setConfig(config) {
    this.config = config;
    if (!this.shadowRoot) this.attachShadow({mode:"open"});
    this.last = null;
  }

  getCardSize() { return this.config.view === "trips" ? 10 : 5; }

  set hass(hass) {
    if (!this.config) return;
    const {entity, title, view} = this.config;
    const state = hass.states[entity];
    if (this.last === state) return;
    this.last = state;
    const a = ["unknown","unavailable"].includes(state?.state) ? {} : state?.attributes || {};
    const en = ["Diagnostics", "Trips and Bluelink model"].includes(title);
    const t = (pt, eng) => en ? eng : pt;
    const metric = (name, value, unit) => `<div><small>${name}</small><strong>${value} <em>${unit}</em></strong></div>`;
    const icon = name => `<ha-icon icon="mdi:${name}"></ha-icon>`;
    const open = this.shadowRoot.querySelector("details")?.open;
    const scroll = this.shadowRoot.querySelector("article")?.scrollTop || 0;
    let body;
    if (view === "trips") {
      const trips = Array.isArray(a.trips) ? a.trips : [];
      const model = a.fuel_efficiency || {};
      const stamp = v => Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString("pt-BR",
        {day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",timeZone:hass.config.time_zone}) : "—";
      const clock = v => /^(\d{2}):?(\d{2})(?:\d{2})?$/.exec(String(v))?.slice(1).join(":") || "—";
      const tripRow = trip => {
        const day = /^(?:\d{4})(\d{2})(\d{2})$/.exec(String(trip.date));
        const distance = fmt(trip.distance,1);
        return `<section>
          <header>${day ? day[2]+"/"+day[1] : "—"} · ${clock(trip.start_time)} – ${clock(trip.end_time)}
            <b>${distance} km</b></header>
          <div class="line">${icon("speedometer")}${fmt(trip.avg_speed,1)} km/h · ${fmt(trip.duration_min)} min</div>
          <div class="bar" aria-hidden="true"><i style="flex:${valid(trip.drive_time_min) ? Number(trip.drive_time_min) : 0}"></i>
            <i style="flex:${valid(trip.idle_time_min) ? Number(trip.idle_time_min) : 0}"></i></div>
          <small>${t("Em movimento","Driving")} ${fmt(trip.drive_time_min)} min · ${t("Parado","Idle")} ${fmt(trip.idle_time_min)} min</small>
          ${valid(trip.estimated_km_per_l) && valid(trip.estimated_liters)
            ? `<small>≈ ${fmt(trip.estimated_km_per_l,2)} km/L · ${fmt(trip.estimated_liters,2)} L ${t("modelados","modeled")}</small>` : ""}
        </section>`;
      };
      body = `<header>${icon("routes")}${t("Hoje e ontem","Today and yesterday")}<b>${fmt(Array.isArray(a.trips) ? trips.length : null)} ${t("viagens","trips")}</b></header>
        <article tabindex="0">${trips.map(tripRow).join("") || t("Nenhuma viagem disponível","No trips available")}</article>
        <details ${open ? "open" : ""}><summary>${t("Modelo Bluelink","Bluelink model")} · ${model.data_sufficient
          ? fmt(model.km_per_l,2)+" km/L" : t("Amostras insuficientes","More data needed")}</summary>
        <p>${fmt(model.samples_used)} ${t("amostras","samples")} · ${fmt(model.fuel_span_percent,1)}% ${t("de variação","fuel span")} · ${fmt(model.search_window_days)} ${t("dias pesquisados","days searched")}</p>
        <p>${stamp(model.sample_window_start)} – ${stamp(model.sample_window_end)}</p>
        ${t("O Bluelink não fornece litros consumidos por viagem. O modelo usa a mediana da autonomia por litro entre 20% e 80% do tanque, com 5 leituras e variação mínima de 10 pontos. A estimativa por viagem considera distância e marcha lenta.",
          "Bluelink does not report liters per trip. The model uses median range per liter between 20% and 80% fuel, with at least 5 readings and a 10-point change. Trip estimates account for distance and idling.")}</details>`;
    } else {
      body = `<header>${icon("sync")}${t("Atualização automática","Automatic refresh")}</header>
        <div class="metrics">
          ${metric(t("Perto de casa","Near home"),fmt(a.approaching_interval_minutes),"min")}
          ${metric(t("Fora","Away"),fmt(a.away_interval_minutes),"min")}
          ${metric(t("Em casa","Home"),fmt(a.home_interval_minutes),"min")}
        </div>
        <div class="line">${icon("weather-night")}${t("Pausa em casa","Quiet hours at home")}<b>${fmt(a.quiet_start_hour)}h – ${fmt(a.quiet_end_hour)}h</b></div>
        <div class="line">${icon("cloud-sync-outline")}${t("Cache Bluelink","Bluelink cache")}<b>15 min</b></div>
        <details ${open ? "open" : ""}><summary>${t("Quando o carro é acordado?","When does the car wake up?")}</summary>
        <p>${t("A consulta ao cache não acorda o carro. Em caso de limitação, o intervalo pode chegar a 6 horas. Só um novo horário do Bluelink confirma a atualização.",
          "Cache checks do not wake the car. Rate limits can extend checks to 6 hours. Only a newer Bluelink timestamp confirms a refresh.")}</p>
        ${t("A chegada tem prioridade. Fora dela, a recuperação usa o intervalo de fora de casa. O fluxo confere o cache antes de repetir a tentativa. Atualizar agora força o despertar, salvo bloqueio do provedor.",
          "Arrival takes priority. Otherwise recovery uses the away interval. The cache is checked before retrying. Refresh now wakes the car unless the provider blocks it.")}</details>`;
    }
    this.shadowRoot.innerHTML = `<style>
      :host{display:block;container-type:inline-size}
      ha-card{display:block;padding:16px 18px;font-variant-numeric:tabular-nums;color:var(--primary-text-color)}
      header,.line{display:flex;gap:7px;align-items:center;flex-wrap:wrap;font-size:14px}
      header{font-size:16px;font-weight:600}
      ha-icon{--mdc-icon-size:18px;color:var(--primary-color)}
      b{margin-left:auto;font-weight:600}
      header b{padding:3px 9px;border-radius:12px;background:color-mix(in srgb,#439cf4 14%,transparent);font-size:13px}
      article{max-height:435px;overflow:auto;padding-right:6px;margin-top:12px;scrollbar-width:thin}
      section{padding:12px 0;border-top:1px solid var(--divider-color)}
      section header{font-size:14px}
      .line{margin:9px 0}
      .bar{display:flex;height:6px;border-radius:6px;overflow:hidden;background:var(--divider-color)}
      i{background:#17b497}i+i{background:#e4a43f}
      small,em,details{display:block;color:var(--secondary-text-color);font-size:12px;line-height:1.5;margin-top:5px}
      .metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:15px 0}
      .metrics div{padding:7px 2px 10px;text-align:center;border-radius:10px;background:color-mix(in srgb,#439cf4 9%,transparent)}
      strong{display:block;font-size:clamp(17px,6cqw,24px);font-weight:600}
      em{display:inline;font-style:normal;font-weight:400}
      details{border-top:1px solid var(--divider-color);padding-top:12px;margin-top:14px;font-size:13px}
      summary{color:var(--primary-text-color);cursor:pointer;font-weight:500}
      @container(max-width:320px){ha-card{padding:12px}section header{font-size:13px}}
    </style><ha-card>${body}</ha-card>`;
    if (scroll && view === "trips") this.shadowRoot.querySelector("article").scrollTop = scroll;
  }
}
if (!customElements.get("vehicle-details-card")) customElements.define("vehicle-details-card", VehicleDetailsCard);

// The header shows the coordinator's current telemetry. The range card keeps
// its own retained observation, which may still refer to an earlier sample.
class VehicleStatusCard extends HTMLElement {
  setConfig(config) {
    this.config = config;
    if (!this.shadowRoot) {
      this.attachShadow({mode:"open"});
      this.shadowRoot.innerHTML = `
        <style>
          :host{display:block;container-type:inline-size}
          ha-card{display:block;overflow:hidden}
          button{display:grid;grid-template-columns:auto 1fr auto;gap:5px 13px;align-items:center;
            width:100%;padding:16px;text-align:start;cursor:pointer;border:0;color:var(--primary-text-color);
            background:linear-gradient(105deg,color-mix(in srgb,var(--tone) 12%,transparent),transparent);
            font:inherit;font-variant-numeric:tabular-nums}
          button:focus-visible{outline:2px solid var(--primary-color);outline-offset:-3px}
          ha-icon{display:grid;place-items:center;width:46px;height:46px;border-radius:15px;
            color:var(--tone);background:color-mix(in srgb,var(--tone) 14%,transparent);--mdc-icon-size:27px;grid-row:1/3}
          strong{font-size:clamp(18px,5cqw,23px);line-height:1.15;font-weight:600}
          span{display:flex;align-items:center;gap:7px;color:var(--secondary-text-color);font-size:13px;line-height:1.4}
          span:before{content:"";width:7px;height:7px;flex:none;border-radius:50%;background:var(--tone)}
          time{grid-area:1/3/3/4;font-size:13px;font-weight:500;padding:5px 10px;border-radius:16px;
            background:color-mix(in srgb,var(--tone) 12%,transparent)}
          @container(max-width:365px){button{padding:13px;column-gap:10px}time{grid-area:1/3;padding:3px 7px;font-size:12px}
            span{grid-column:2/4}ha-icon{width:38px;height:38px;--mdc-icon-size:23px}}
        </style>
        <ha-card><button type="button"><ha-icon aria-hidden="true"></ha-icon>
          <strong></strong><span></span><time></time></button></ha-card>`;
      this.shadowRoot.querySelector("button").onclick = () => this.dispatchEvent(
        new CustomEvent("hass-more-info",{bubbles:true,composed:true,detail:{entityId:this.config.engine}}));
    }
    this.previous = null;
  }

  getCardSize() { return 2; }

  set hass(hass) {
    if (!this.config) return;
    const {engine, coordinator, title} = this.config;
    const motor = hass.states[engine]?.state;
    const source = hass.states[coordinator];
    if (this.previous && this.previous.motor === motor && this.previous.source === source) return;
    this.previous = {motor, source};
    const en = title === "Status";
    const t = (pt, eng) => en ? eng : pt;
    const a = ["unknown","unavailable"].includes(source?.state) ? {} : source?.attributes || {};
    const {data_freshness: quality, data_freshness_reason: reason, data_age_seconds: age} = a;
    const [name, icon] = motor === "on" ? [t("Em uso","In use"),"car-connected"]
      : motor === "off" ? [t("Estacionado","Parked"),"car-brake-parking"]
      : [t("Motor sem leitura","Engine unknown"),"car-info"];
    const message = {
      healthy: reason === "planned_quiet_hours" ? t("Pausa noturna programada","Overnight pause")
        : t("Dados atualizados","Data up to date"),
      attention: t("Leitura ficando antiga","Reading getting old"),
      critical: reason === "future_timestamp" ? t("Horário inválido recebido do carro","Invalid vehicle timestamp")
        : reason === "missing" ? t("Sem telemetria válida","No valid telemetry")
        : t("Telemetria desatualizada","Telemetry out of date")
    }[quality] || t("Telemetria indisponível","Telemetry unavailable");
    const find = selector => this.shadowRoot.querySelector(selector);
    find("button").style.setProperty("--tone", ({healthy:"#17b497",attention:"#de9c39",critical:"#ed6565"})[quality] || "var(--secondary-text-color)");
    find("ha-icon").setAttribute("icon","mdi:" + icon);
    find("strong").textContent = name;
    find("span").textContent = message;
    const showAge = valid(age) && Number(age) >= 0 && !["future_timestamp","missing"].includes(reason);
    const duration = age < 60 ? fmt(age) + " s" : fmt(age / 60) + " min";
    find("time").hidden = !showAge;
    find("time").textContent = showAge ? t("há " + duration, duration + " ago") : "";
  }
}
if (!customElements.get("vehicle-status-card")) customElements.define("vehicle-status-card", VehicleStatusCard);
