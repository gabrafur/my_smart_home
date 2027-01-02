import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../www/house-usage-cards.js", import.meta.url), "utf8");
const cards = new Map();
class FakeElement {
  style = {};
  attachShadow() { return this.shadowRoot = {innerHTML: "", querySelector: () => null, querySelectorAll: () => []}; }
}
const context = vm.createContext({HTMLElement: FakeElement, customElements: {get: (n) => cards.get(n), define: (n, c) => cards.set(n, c)},
  window: {}, document: {}, console, setTimeout, clearTimeout, setInterval, clearInterval, Intl, URL});
vm.runInContext(source, context);

const hassWith = (states, more = {}) => ({config: {time_zone: "UTC"}, entities: {}, devices: {}, states: Object.fromEntries(Object.entries(states)
  .map(([id, s]) => [id, {state: s?.state ?? s, attributes: s?.attributes ?? {}}])), ...more});
const draw = (name, config, hass) => {
  const card = new (cards.get(name))();
  card.setConfig(config);
  card._hass = hass;
  if (!card.shadowRoot) card.attachShadow({mode: "open"});
  card.render();
  return card.shadowRoot.innerHTML;
};

const places = [{sensor: "a", role: "a", name: "Porta A"}, {sensor: "b", role: "b", name: "Porta B"}];
const openings = (title, readings, contacts = {}) => draw("openings-card", {title, entity: "sensor.security_overview", places}, hassWith({
  "sensor.security_overview": {state: "ok", attributes: Object.fromEntries(Object.entries(readings).map(([k, position]) => [k, {position, changed: "2026-01-01T00:00:00Z"}]))},
  ...Object.fromEntries(Object.keys(readings).map((k) => [`binary_sensor.${k}_contact`, contacts[k] ?? (readings[k] === "not_closed" ? "on" : "off")]))})).match(/<div class="head"><b>(.*?)<\/b><small>(.*?)<\/small>/).slice(1);

test("openings say everything closed only with a closed reading from every place", () => {
  assert.deepEqual(openings("Aberturas", {}), ["Falta confirmar", "Sem sensor: Porta A, Porta B"]);
  assert.deepEqual(openings("Aberturas", {a: "closed"}), ["Fechado onde há sensor", "Sem sensor: Porta B"]);
  assert.deepEqual(openings("Aberturas", {a: "closed", b: null}), ["Falta confirmar", "Porta B"]);
  assert.deepEqual(openings("Aberturas", {a: "not_closed", b: null}), ["1 lugar aberto", "Porta A · Falta confirmar: Porta B"]);
  assert.deepEqual(openings("Openings", {a: "closed", b: "closed"}), ["Everything closed", ""]);
});

test("an old evaluation never closes a place whose own sensor stopped answering", () => {
  for (const state of ["unavailable", "unknown"]) assert.deepEqual(openings("Aberturas", {a: "closed", b: "closed"}, {b: state}), ["Falta confirmar", "Porta B"]);
  assert.deepEqual(openings("Aberturas", {a: "closed", b: "closed"}, {b: "on"}), ["1 lugar aberto", "Porta B"]);
  assert.deepEqual(openings("Aberturas", {a: "closed", b: "not_closed"}, {b: "off"}), ["Falta confirmar", "Porta B"]);
  const ready = (evaluated, contact) => draw("climate-doors-card", {title: "Portas para o ar", entity: "sensor.security_overview", rooms: [{name: "Quarto", climate: "climate.q", doors: [{sensor: "a", role: "a", name: "porta"}]}]},
    hassWith({"climate.q": "off", "sensor.security_overview": {state: "ok", attributes: {a: {position: evaluated}}}, "binary_sensor.a_contact": contact})).match(/<\/b><small>(.*?)<\/small>/)[1];
  assert.equal(ready("closed", "off"), "Pode ligar, porta fechada");
  assert.equal(ready("closed", "unavailable"), "Sem confirmação: porta");
  assert.equal(ready("closed", "on"), "Feche antes de ligar: porta");
});

test("a contact nobody evaluated is never read as closed", () => {
  const more = {entities: {"binary_sensor.novo_contact": {device_id: "d", area_id: "quarto"}, "climate.q": {area_id: "quarto"}}, devices: {d: {name: "Janela nova", identifiers: [["mqtt", "zigbee2mqtt_0x1"]]}}};
  const hass = (state) => hassWith({"climate.q": "off", "sensor.security_overview": {state: "ok", attributes: {a: {position: "closed"}}}, "binary_sensor.a_contact": "off",
    "binary_sensor.novo_contact": {state, attributes: {device_class: "window"}}}, more);
  const head = (state) => draw("openings-card", {title: "Aberturas", entity: "sensor.security_overview", places: [places[0]]}, hass(state)).match(/<div class="head"><b>(.*?)<\/b><small>(.*?)<\/small>/).slice(1);
  assert.deepEqual(head("off"), ["Falta confirmar", "Janela nova"]);
  assert.deepEqual(head("on"), ["1 lugar aberto", "Janela nova"]);
  const ready = (state) => draw("climate-doors-card", {title: "Portas para o ar", entity: "sensor.security_overview", rooms: [{name: "Quarto", climate: "climate.q", doors: [{sensor: "a", role: "a", name: "porta"}]}]}, hass(state)).match(/<\/b><small>(.*?)<\/small>/)[1];
  assert.equal(ready("off"), "Sem confirmação: Janela nova");
  assert.equal(ready("on"), "Feche antes de ligar: Janela nova");
});

test("the full screen of the garage says closed only with the contact answering now", () => {
  const gate = (contact, evaluated) => {
    const g = vm.runInContext("(c, h) => { const g = Object.create(CameraGate.prototype); Object.assign(g, {config: c, hass: h, t: (pt) => pt, element: {}, live: () => true}); g.update(); return g.html; }", context)(
      {button: "button.g", sensor: "sensor.security_access_g", contact: "binary_sensor.g", name: "Portão", text: "?"}, hassWith({"button.g": "unknown", "sensor.security_access_g": "closed", ...(evaluated === null ? {} : {"sensor.security_overview": evaluated === "unavailable" ? {state: evaluated, attributes: {g: {position: "closed"}}} : {state: "ok", attributes: {g: {position: evaluated}}}}), ...(contact ? {"binary_sensor.g": contact} : {})}));
    return g.match(/<small[^>]*>(.*?)<\/small>/)[1];
  };
  assert.equal(gate("off", "closed"), "Fechado");
  assert.equal(gate("on", "closed"), "Aberto");
  for (const [contact, evaluated] of [["unavailable", "closed"], ["unknown", "closed"], [null, "closed"], ["off", "unavailable"], ["off", "not_closed"], ["off", "unknown"], ["off", null]]) assert.equal(gate(contact, evaluated), "Sem confirmação");
});

test("the garage button of a camera exists only inside the full screen", () => {
  const body = cards.get("camera-still-card").toString(), full = body.slice(body.indexOf("openFull() {"), body.indexOf("closeFull() {\n"));
  assert.equal(body.split("new CameraGate(").length, 2);
  assert.ok(full.includes("new CameraGate("));
});

test("full screen always lies down and uses the whole height", () => {
  const style = vm.runInContext("FULL_STYLE", context), body = cards.get("camera-still-card").toString();
  const upright = style.slice(style.indexOf("@media (orientation:portrait)"));
  assert.ok(upright.length < style.length, "a phone held upright has its own layout");
  for (const rule of ["--cam-w:100vh", "--cam-h:100vw", "left:100%", "transform-origin:0 0", "transform:rotate(90deg)",
    "--cam-left:env(safe-area-inset-top)", "--cam-right:env(safe-area-inset-bottom)", ".cam-stage.mobile", "--cam-top:env(safe-area-inset-right)", "--cam-bottom:env(safe-area-inset-left)"]) assert.ok(upright.includes(rule), rule);
  assert.ok(!style.slice(0, style.indexOf("@media")).includes("rotate("), "a computer never turns the picture");
  assert.ok(style.includes("--video-max-height:none"), "the player's own 97 px margin is off");
  assert.ok(body.includes("stage.append(gate.element)"), "the gate turns together with the picture");
  assert.ok(!body.includes("177.78vh"));
  const mobile = vm.runInContext("isMobile", context), ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  for (const [userAgent, maxTouchPoints, turns] of [[ios, 5, true], ["Mozilla/5.0 (Linux; Android 16)", 5, true], [mac, 5, true], [mac, 0, false], ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10, false]])
    assert.equal(mobile({userAgent, maxTouchPoints}), turns, userAgent);
});

test("an account keeps its own choices when the dashboards change address", () => {
  const all = Object.fromEntries(["house-home", "house-home-pt", "house-car", "house-car-pt", "house-system", "house-cameras", "map"].map((page) => [page, {}]));
  const moved = (core, bar, language = "en", panels = all) => JSON.parse(JSON.stringify(vm.runInContext("movedAccount", context)(core, bar, panels, language)));
  const portuguese = ["house-home-pt", "house-car-pt", "house-cameras-pt", "painel-seguranca", "history", "seguranca-en"];
  const english = moved({default_panel: "casa-en", showAdvanced: true}, {panelOrder: ["casa-en", "creta-en", "map", "painel-sistema"], hiddenPanels: ["painel-casa", "creta-viagens", "todo"]});
  assert.deepEqual(english.core, {default_panel: "house-home", showAdvanced: true});
  assert.deepEqual(english.sidebar.panelOrder, ["house-home", "house-car", "house-cameras", "map", "house-system"]);
  assert.deepEqual(english.sidebar.hiddenPanels.toSorted(), [...portuguese, "todo"].toSorted());
  assert.deepEqual(moved(english.core, english.sidebar), {}, "the second time changes nothing");
  assert.deepEqual(moved({default_panel: "casa-en"}, english.sidebar), {core: {default_panel: "house-home"}}, "interrupted halfway, only the rest is done");
  assert.deepEqual(moved({default_panel: "casa-en"}, null).sidebar, {panelOrder: [], hiddenPanels: portuguese}, "a default sidebar also keeps one language");
  const resident = moved({default_panel: "painel-casa"}, {panelOrder: ["painel-casa"], hiddenPanels: ["painel-casa", "map"]}, "pt-BR");
  assert.deepEqual(resident.sidebar, {panelOrder: ["house-home-pt"], hiddenPanels: ["map", "house-home", "house-car", "house-cameras", "seguranca-en"]}, "the first page is shown again");
  const first = moved({default_panel: "house-car-pt"}, {panelOrder: [], hiddenPanels: ["painel-casa"]}).sidebar.hiddenPanels;
  assert.ok(first.includes("house-home-pt") && !first.includes("house-car-pt"), "the first page of the account stays visible");
  for (const [core, bar] of [[null, null], [{default_panel: "map"}, {panelOrder: ["map"], hiddenPanels: ["todo"]}]]) assert.deepEqual(moved(core, bar), {}, "an account without old addresses is left alone");
  assert.deepEqual(moved({default_panel: "casa-en"}, null, "en", {"house-home-pt": {}}), {}, "never to a screen the account cannot open");
});

test("the automatic alarm is armed or disarmed only from a known state", () => {
  const line = (state) => {
    const html = draw("alarm-actions-card", {label: "A construir", title: "t", text: "x", entity: "sensor.alarm", stop: "button.stop", arm: "switch.arm", actions: {siren: "button.siren"}},
      hassWith({"sensor.alarm": "ok", ...(state ? {"switch.arm": state} : {})}));
    const [, off, text] = html.match(/class="line arm" data-ask="arm" (disabled)?>.*?<span>(.*?)<\/span>/);
    return [text, off === "disabled"];
  };
  assert.deepEqual(line("unknown"), ["Automático: sem confirmação", true]);
  assert.deepEqual(line("unavailable"), ["Automático: sem confirmação", true]);
  assert.deepEqual(line("on"), ["Automático ativado", false]);
  assert.deepEqual(line("off"), ["Automático desativado", false]);
  assert.equal(line(null)[1], true);
});

test("a confirmation is dropped when the alarm switch lost its state", async () => {
  const card = new (cards.get("alarm-actions-card"))(), calls = [];
  card.setConfig({label: "A construir", entity: "sensor.alarm", arm: "switch.arm", actions: {}});
  card.attachShadow({mode: "open"});
  card.draw = () => {};
  card._hass = {...hassWith({"switch.arm": "unknown"}), callService: async (...a) => calls.push(a)};
  await card.send({domain: "switch", service: "turn_on", id: "switch.arm"});
  assert.equal(calls.length, 0);
});

test("the gate relays never enter a room, even visible and labelled", () => {
  const ids = ["switch.rele_acionador_portao", "switch.rele_abertura_portao_pedestre", "switch.tomada_nova"];
  for (const others of [false, true]) for (const labels of [["painel_dos_comodos"], []]) {
    const card = new (cards.get("new-in-room-card"))();
    card.setConfig({areas: [others ? "sala" : "garagem"], others, switch_label: "painel_dos_comodos"});
    card._hass = hassWith(Object.fromEntries(ids.map((id) => [id, "off"])), {user: {is_admin: true},
      entities: Object.fromEntries(ids.map((id) => [id, {device_id: id, area_id: "garagem", labels}])),
      devices: Object.fromEntries(ids.map((id) => [id, {identifiers: [["mqtt", "zigbee2mqtt_0x1"]]}]))});
    const found = card.find();
    assert.ok(!JSON.stringify(found).includes("rele_"));
    assert.deepEqual([JSON.stringify(found).includes("tomada_nova"), found.relays], labels.length ? [true, 0] : [false, 1]);
  }
});

test("an opening that lost its state stays in the evaluation, not confirmed", () => {
  const more = {entities: {"binary_sensor.novo_contact": {device_id: "d", area_id: "quarto"}, "binary_sensor.b_contact": {device_id: "e"}, "climate.q": {area_id: "quarto"}},
    devices: {d: {name: "Janela nova", identifiers: [["mqtt", "zigbee2mqtt_0x1"]]}, e: {name: "Porta B", identifiers: [["mqtt", "zigbee2mqtt_0x2"]]}}};
  const hass = hassWith({"climate.q": "off", "sensor.security_overview": {state: "ok", attributes: {a: {position: "closed"}, b: {position: "closed"}}}, "binary_sensor.a_contact": "off"}, more);
  const head = (title) => draw("openings-card", {title, entity: "sensor.security_overview", places}, hass).match(/<div class="head"><b>(.*?)<\/b><small>(.*?)<\/small>/).slice(1);
  for (const title of ["Aberturas", "Openings"]) {
    const [state, names] = head(title);
    assert.equal(state, title === "Aberturas" ? "Falta confirmar" : "Not confirmed");
    assert.ok(names.includes("Janela nova") && names.includes("Porta B") && !/Sem sensor|No sensor/.test(names), names);
  }
  const ready = (title) => draw("climate-doors-card", {title, entity: "sensor.security_overview", rooms: [{name: "Quarto", climate: "climate.q", doors: [{sensor: "a", role: "a", name: "porta"}]}]}, hass).match(/<\/b><small>(.*?)<\/small>/)[1];
  assert.equal(ready("Portas para o ar"), "Sem confirmação: Janela nova");
  assert.match(ready("Doors for the air"), /Janela nova/);
});

test("an infrared unit reports the last request, never that it is running", () => {
  const line = (assumed) => draw("climate-doors-card", {title: "Portas para o ar", entity: "sensor.security_overview", rooms: [{name: "Quarto", climate: "climate.q", assumed, doors: [{sensor: "a", role: "a", name: "porta"}]}]},
    hassWith({"climate.q": "cool", "sensor.security_overview": {state: "ok", attributes: {a: {position: "not_closed"}}}, "binary_sensor.a_contact": "on"})).match(/<\/b><small>(.*?)<\/small>/)[1];
  assert.equal(line(true), "Último pedido foi ligar, com abertura: porta");
  assert.equal(line(false), "Ligado com abertura: porta");
});

test("the gate takes a video as live only while new frames arrive", () => {
  let frames = 1;
  const video = {localName: "video", paused: false, ended: false, readyState: 4, videoWidth: 640, currentTime: 1, getClientRects: () => [1], checkVisibility: () => true, getVideoPlaybackQuality: () => ({totalVideoFrames: frames})};
  const moving = vm.runInContext("(() => { const root = {querySelectorAll: () => root.players}; return (v, now) => { root.players = [v].flat(); return movingVideo(root, now); }; })()", context);
  assert.equal(moving(video, 10000), false, "one picture is not a live video yet");
  frames = 2; assert.equal(moving(video, 10500), true);
  for (const now of [11500, 12500, 13000]) assert.equal(moving(video, now), true);
  for (const now of [13600, 14600, 15600, 16600, 17600, 18600]) { video.currentTime += 1; assert.equal(moving(video, now), false, "the clock runs without a new frame"); }
  frames = 3; assert.equal(moving(video, 19000), true, "back");
  video.paused = true; frames = 4; assert.equal(moving(video, 19100), false);
  video.paused = false; assert.equal(moving(video, 19150), false, "resumed without a new picture"); frames = 5; assert.equal(moving(video, 19200), true);
  video.getClientRects = () => []; frames = 6; assert.equal(moving(video, 19300), false, "hidden");
  video.getClientRects = () => [1]; frames = 7; moving(video, 19400); frames = 8; assert.equal(moving(video, 19500), true);
  const counter = video.getVideoPlaybackQuality;
  video.getVideoPlaybackQuality = undefined; assert.equal(moving(video, 19600), false, "the count disappeared: the notice is back at once");
  video.getVideoPlaybackQuality = counter; frames = 9; assert.equal(moving(video, 19700), false); frames = 10; assert.equal(moving(video, 19800), true);
  for (const count of [() => ({totalVideoFrames: 0}), undefined]) {
    const blind = {...video, getClientRects: () => [1], checkVisibility: () => true, getVideoPlaybackQuality: count};
    for (let n = 0; n < 6; n += 1) { blind.currentTime += 1; assert.equal(moving(blind, 20000 + n * 500), false, "no frame count"); }
  }
});

test("a stopped picture never counts as live through another player, a restart or dropped frames", () => {
  const clip = (q, visible = true) => ({localName: "video", paused: false, ended: false, readyState: 4, videoWidth: 640, currentSrc: "a", getClientRects: () => [1],
    checkVisibility: (o) => visible && o.checkOpacity && o.checkVisibilityCSS, getVideoPlaybackQuality: () => ({...q})});
  const start = () => vm.runInContext("(() => { const root = {querySelectorAll: () => root.players}; return (players, now) => { root.players = players; return movingVideo(root, now); }; })()", context);
  const live = (q, v, moving, others = []) => { moving([v, ...others], 1000); q.totalVideoFrames += 5; assert.equal(moving([v, ...others], 1500), true); };
  let q = {totalVideoFrames: 105, droppedVideoFrames: 0}, v = clip(q), moving = start();
  live(q, v, moving);
  q.totalVideoFrames = 2; assert.equal(moving([v], 2000), false, "the count went back");
  q.totalVideoFrames = 3; assert.equal(moving([v], 2500), true, "new frames after the restart");
  v.currentSrc = "b"; q.totalVideoFrames = 9; assert.equal(moving([v], 3000), false, "another stream in the same player");
  const hiddenCount = {totalVideoFrames: 1}, hidden = clip(hiddenCount, false); moving = start(); q = {totalVideoFrames: 10}; v = clip(q);
  live(q, v, moving, [hidden]);
  for (let now = 2000; now < 9000; now += 500) { hiddenCount.totalVideoFrames += 9; assert.equal(moving([v, hidden], now), now - 1500 < 3000, "only the invisible player runs"); }
  assert.equal(moving([hidden], 9500), false);
  const other = clip({totalVideoFrames: 500}); moving = start(); q = {totalVideoFrames: 10}; v = clip(q); live(q, v, moving);
  assert.equal(moving([other], 2000), false, "another player on the screen");
  assert.equal(moving([v, other], 2500), false, "two pictures at once");
  q = {totalVideoFrames: 10, droppedVideoFrames: 0}; v = clip(q); moving = start(); live(q, v, moving);
  for (let now = 2000; now < 7000; now += 500) { q.totalVideoFrames += 5; q.droppedVideoFrames += 5; assert.equal(moving([v], now), now - 1500 < 3000, "every new frame was dropped"); }
  const ids = ["one"], stream = {getVideoTracks: () => ids.map((id) => ({id}))};
  q = {totalVideoFrames: 10}; v = {...clip(q), srcObject: stream}; moving = start(); live(q, v, moving);
  ids[0] = "two"; assert.equal(moving([v], 2000), false, "another track in the same stream");
  q.totalVideoFrames += 5; assert.equal(moving([v], 2500), true);
  q.totalVideoFrames += 50; assert.equal(moving([v], 9000), false, "old frames after a pause in the readings");
  q.totalVideoFrames += 5; assert.equal(moving([v], 9500), true);
  delete v.checkVisibility; q.totalVideoFrames += 50; moving([v], 8000); q.totalVideoFrames += 50; assert.equal(moving([v], 8500), false, "no way to know it is visible");
});

test("the page asks for the exact bytes of each card", () => {
  const config = readFileSync(new URL("../configuration.yaml", import.meta.url), "utf8");
  for (const name of ["house-usage-cards.js", "vehicle-range-card.js"]) {
    const sum = createHash("sha256").update(readFileSync(new URL(`../www/${name}`, import.meta.url))).digest("hex");
    assert.ok(config.includes(`/local/${name}?v=${sum.slice(0, 12)}\n`), name);
  }
});

test("a registry change alone redraws the openings", () => {
  const base = {"climate.q": "off", "sensor.security_overview": {state: "ok", attributes: {a: {position: "closed"}}}, "binary_sensor.a_contact": "off"};
  const before = {entities: {"climate.q": {area_id: "quarto"}, "binary_sensor.a_contact": {}}, devices: {}}, old = hassWith(base, before);
  const joined = {...old, entities: {...before.entities, "binary_sensor.novo_contact": {device_id: "d", area_id: "quarto"}}, devices: {d: {name: "Janela nova", identifiers: [["mqtt", "zigbee2mqtt_0x1"]]}}};
  const lost = {...old, states: Object.fromEntries(Object.entries(old.states).filter(([id]) => id !== "binary_sensor.a_contact"))};
  for (const [name, config, words] of [["openings-card", {title: "Aberturas", places: [places[0]]}, ["Tudo fechado", "Falta confirmar", "Falta confirmar"]],
    ["openings-card", {title: "Openings", places: [places[0]]}, ["Everything closed", "Not confirmed", "Not confirmed"]],
    ["climate-doors-card", {title: "Portas para o ar", rooms: [{name: "Quarto", climate: "climate.q", doors: [{sensor: "a", role: "a", name: "porta"}]}]}, ["Pode ligar, porta fechada", "Sem confirmação: Janela nova", "Sem confirmação: porta"]],
    ["climate-doors-card", {title: "Doors for cooling", rooms: [{name: "Quarto", climate: "climate.q", doors: [{sensor: "a", role: "a", name: "porta"}]}]}, ["Ready, door closed", "Not confirmed: Janela nova", "Not confirmed: porta"]]]) {
    const card = new (cards.get(name))();
    card.setConfig({entity: "sensor.security_overview", ...config});
    card.width = 400;
    [old, joined, lost].forEach((hass, i) => { card.hass = hass; assert.ok(card.shadowRoot.innerHTML.includes(words[i]), `${name} ${words[i]}`); if (i) assert.ok(!card.shadowRoot.innerHTML.includes(words[0])); });
  }
});

test("the guest network shows the router's reading while the control is missing", () => {
  const view = (title, reading, control) => draw("guest-network-card", {title, entity: "sensor.guest", reading: "sensor.router_guest"},
    hassWith({...(reading ? {"sensor.router_guest": reading} : {}), ...(control ? {"sensor.guest": control} : {})}));
  for (const control of [undefined, "unavailable"]) {
    assert.match(view("Rede de convidados", "on", control), /Ligada/);
    assert.match(view("Rede de convidados", "off", control), /Desligada/);
    assert.match(view("Guest network", "off", control), />Off</);
    assert.match(view("Rede de convidados", "unavailable", control), /Sem leitura do roteador/);
    assert.doesNotMatch(view("Rede de convidados", "on", control), /data-hours|class="stop"/);
  }
  assert.match(view("Rede de convidados", "on", "off"), /Desligada/);
});

test("only the video on the screen answers for the picture", () => {
  const body = cards.get("camera-still-card").toString();
  assert.ok(body.includes('const shown = frame.style.opacity === "1" ? hd : video;') && body.includes("return movingVideo(shown);"));
  const clip = (next) => ({localName: "video", paused: false, ended: false, readyState: 4, videoWidth: 640, getClientRects: () => [1], checkVisibility: () => true, getVideoPlaybackQuality: () => ({totalVideoFrames: next()})});
  let n = 1;
  const still = clip(() => 0), moving = vm.runInContext("(v, now) => movingVideo(v, now)", context), hd = clip(() => (n += 1));
  for (let now = 1000; now < 4000; now += 500) assert.equal(moving(still, now), false, "a picture with the hidden HD running");
  assert.equal(moving(hd, 4000), false, "just shown");
  assert.equal(moving(hd, 4500), true);
});

test("a guest network confirmation opened before the control was lost sends nothing", async () => {
  for (const title of ["Rede de convidados", "Guest network"]) for (const lost of ["unavailable", "unknown", null]) {
    const calls = [], more = {callService: async (...args) => calls.push(args)}, card = new (cards.get("guest-network-card"))();
    card.setConfig({title, entity: "sensor.guest", reading: "sensor.router_guest"});
    card.width = 400;
    card.hass = hassWith({"sensor.guest": "off", "sensor.router_guest": "off"}, more);
    card.question({hours: 3});
    assert.match(card.shadowRoot.innerHTML, /class="yes"/);
    card.hass = hassWith({...(lost ? {"sensor.guest": lost} : {}), "sensor.router_guest": "on"}, more);
    assert.equal(card.ask, null);
    assert.doesNotMatch(card.shadowRoot.innerHTML, /class="yes"/);
    assert.match(card.shadowRoot.innerHTML, /icon="mdi:wifi"/);
    await card.send(3); await card.send(0);
    assert.equal(calls.length, 0);
    card.hass = hassWith({"sensor.guest": "off", "sensor.router_guest": "off"}, more);
    assert.match(card.shadowRoot.innerHTML, /icon="mdi:wifi-off"/);
    await card.send(3);
    assert.equal(calls.length, 1, "with the control back it works");
  }
});
