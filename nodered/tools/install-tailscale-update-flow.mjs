// Nightly Tailscale stage inside atualizacoes_diarias (docs/VPN_HEALTH_NOTIFICATIONS.md). Tailscale
// carries the remote access, so it has its own subflow instead of riding the DietPi apt run: the
// fixed Root helper keeps the package on hold, upgrades only to a newer candidate of the Tailscale
// list, requires tailscaled Running on the new version with the same serve/funnel configuration and
// otherwise reinstalls the previous version. This canvas schedules the stage, keeps test and
// production apart and reports the sanitized result.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (name) => fs.readFileSync(path.join(here, "functions", name), "utf8");

export const TAILSCALE_UPDATE_PREFIX = "daily_update_tailscale_";
export const TAILSCALE_UPDATE_SCHEDULE = "30 05 * * *";

export function installTailscaleUpdateFlow(nodes) {
  const tab = "daily_host_updates_tab";
  const prefix = TAILSCALE_UPDATE_PREFIX;
  // Placed right below the Codex models routine, which the generator adds just before this one.
  const anchor = nodes.find((n) => n.id === "daily_update_codex_models_tests_group");
  if (!anchor) throw new Error("Codex models test group missing; install it before the Tailscale flow");
  const y = anchor.y + anchor.h + 100;
  const x0 = anchor.x;
  const group = prefix + "group";
  const tests = prefix + "tests_group";
  const add = (n) => { nodes.push(n); return n.id; };
  add({
    id: group, type: "group", z: tab,
    name: "Tailscale: versão nova, conferência do acesso remoto e volta automática",
    style: { label: true, stroke: "#1d4ed8", fill: "#dbeafe", "fill-opacity": "0.2" },
    nodes: [], x: x0, y, w: 1560, h: 520,
  });
  add({
    id: tests, type: "group", z: tab,
    name: "TESTES do Tailscale — mesmo caminho até dry-run",
    style: { label: true, stroke: "#0891b2" },
    nodes: [], x: x0, y: y + 580, w: 1560, h: 160,
  });
  const grouped = (g, n) => { n.z = tab; n.g = g; nodes.find((v) => v.id === g).nodes.push(n.id); return add(n); };
  const fn = (id, g, name, file, x, py, wires, outputs = 1) => grouped(g, {
    id, type: "function", name, func: source(file), outputs, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [], x, y: py, wires,
  });
  const X = (dx) => x0 + dx;

  grouped(group, {
    id: prefix + "architecture", type: "comment",
    name: "Só versão mais nova; o acesso remoto precisa voltar igual, senão volta a versão anterior",
    info: "Às 05:30 o host roda o helper root smart-home-tailscale-upgrade (sudo, sem argumentos). Ele mantém o pacote tailscale em hold para que a etapa DietPi não o troque, atualiza só a lista apt do Tailscale e só instala quando a candidata é mais nova. Antes exige tailscaled ativo e backend Running; guarda a configuração serve/funnel (acesso do MCP e da Eva). Depois da troca exige daemon ativo, backend Running, a versão nova e a mesma configuração serve/funnel em até 90 s; se algo faltar, reinstala a versão anterior e confere de novo. A linha de resultado traz só versões e códigos estáticos, sem peers, endereços ou chaves. Falha avisa pelo observador global; versão já atual é silenciosa. Detalhes: docs/VPN_HEALTH_NOTIFICATIONS.md.",
    x: X(760), y: y + 40, wires: [],
  });
  grouped(group, {
    id: prefix + "daily", type: "inject", name: "Todo dia às 05:30", props: [{ p: "payload", v: '{"source":"schedule"}', vt: "json" }],
    repeat: "", crontab: TAILSCALE_UPDATE_SCHEDULE, once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(180), y: y + 100, wires: [[prefix + "prepare"]],
  });
  grouped(group, {
    id: prefix + "manual", type: "inject", name: "Atualizar Tailscale agora", props: [{ p: "payload", v: '{"source":"manual"}', vt: "json" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(190), y: y + 160, wires: [[prefix + "prepare"]],
  });
  grouped(group, {
    id: prefix + "test_request_in", type: "link in", name: "Receber pedido TESTE",
    links: [prefix + "test_request_out"], x: X(140), y: y + 220, wires: [[prefix + "prepare"]],
  });
  fn(prefix + "prepare", group, "Preparar etapa Tailscale", "daily-update-tailscale-prepare.js", X(470), y + 160, [[prefix + "route_test"]]);
  grouped(group, {
    id: prefix + "route_test", type: "switch", name: "Tailscale: produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: X(750), y: y + 160, wires: [[prefix + "request_test_out"], [prefix + "request_host"]],
  });
  grouped(group, {
    id: prefix + "request_test_out", type: "link out", name: "Pedido TESTE → dry-run", mode: "link",
    links: ["daily_update_dry_run_in"], x: X(1000), y: y + 100, wires: [],
  });
  grouped(group, {
    id: prefix + "request_host", type: "exec",
    command: "/opt/request-host-update-stage.sh tailscale", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar atualização ao host",
    x: X(1010), y: y + 180,
    wires: [[prefix + "request_ack"], [prefix + "request_error"], [prefix + "request_complete"]],
  });
  fn(prefix + "request_ack", group, "Registrar solicitação", "daily-update-tailscale-request-record.js", X(1300), y + 120, [], 0);
  fn(prefix + "request_error", group, "Falha segura da ponte", "daily-update-tailscale-bridge-error.js", X(1300), y + 180, [], 0);
  fn(prefix + "request_complete", group, "Código da ponte", "daily-update-tailscale-bridge-complete.js", X(1300), y + 240, [], 0);
  grouped(group, {
    id: prefix + "result_startup", type: "inject", name: "Tailscale: ler ao subir", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: true, onceDelay: "50", topic: "", payload: "", payloadType: "date",
    x: X(190), y: y + 320, wires: [[prefix + "read_result"]],
  });
  grouped(group, {
    id: prefix + "result_poll", type: "inject", name: "Tailscale: resultado a cada 1 min", props: [{ p: "payload" }],
    repeat: "60", crontab: "", once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: X(210), y: y + 380, wires: [[prefix + "read_result"]],
  });
  grouped(group, {
    id: prefix + "read_result", type: "exec",
    command: "/opt/read-host-update-stage-result.sh tailscale", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado do Tailscale",
    x: X(520), y: y + 350,
    wires: [[prefix + "parse_result"], [prefix + "read_error"], [prefix + "read_complete"]],
  });
  grouped(group, {
    id: prefix + "test_result_in", type: "link in", name: "Receber resultado TESTE",
    links: [prefix + "test_success_out", prefix + "test_failure_out"], x: X(700), y: y + 280, wires: [[prefix + "parse_result"]],
  });
  fn(prefix + "read_complete", group, "Código da leitura", "daily-update-tailscale-bridge-complete.js", X(880), y + 460, [], 0);
  fn(prefix + "read_error", group, "Falha ao ler resultado", "daily-update-tailscale-bridge-error.js", X(880), y + 405, [], 0);
  fn(prefix + "parse_result", group, "Normalizar resultado do Tailscale", "daily-update-tailscale-parse.js", X(860), y + 340, [[prefix + "result_test_out"]]);
  grouped(group, {
    id: prefix + "result_test_out", type: "link out", name: "Resultado TESTE → dry-run", mode: "link",
    links: ["daily_update_dry_run_in"], x: X(1160), y: y + 340, wires: [],
  });

  const testInject = (id, name, props, x) => {
    grouped(tests, {
      id: prefix + id, type: "inject", name, props: [...props, { p: "_daily_update_test", v: "true", vt: "bool" }],
      repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
      x, y: y + 640, wires: [[prefix + id + "_out"]],
    });
    grouped(tests, {
      id: prefix + id + "_out", type: "link out", name: "→ subfluxo", mode: "link",
      links: [prefix + (id === "test_request" ? "test_request_in" : "test_result_in")], x: x + 40, y: y + 700, wires: [],
    });
  };
  testInject("test_request", "TESTE T1: solicitar atualização", [{ p: "payload", v: '{"test_mode":true}', vt: "json" }], X(200));
  testInject("test_success", "TESTE T2: versão nova conferida", [{
    p: "payload", vt: "str",
    v: "host-update stage=tailscale status=success request_id=test-tailscale stage=tailscale stage_exit=0 tailscale=updated from=1.104.7 to=1.106.3 backend=running serve=preserved rollback=not_required reason=none mode=production",
  }], X(520));
  testInject("test_failure", "TESTE T3: daemon parado → versão anterior", [{
    p: "payload", vt: "str",
    v: "host-update stage=tailscale status=failed request_id=test-tailscale-failed exit_code=70 stage=tailscale stage_exit=70 tailscale=failed from=1.104.7 to=1.106.3 backend=running serve=preserved rollback=verified reason=backend_stopped mode=production",
  }], X(850));
  grouped(tests, {
    id: prefix + "test_reset", type: "inject", name: "RESET: somente estado de TESTE", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(1180), y: y + 640, wires: [[prefix + "test_reset_apply"]],
  });
  grouped(tests, {
    id: prefix + "test_reset_apply", type: "function", name: "Limpar estado de TESTE",
    func: "flow.set('host_update_tailscale_last_result_v1__test', undefined);node.status({fill:'grey',shape:'ring',text:'TESTE limpo'});return null;",
    outputs: 0, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [], x: X(1420), y: y + 640, wires: [],
  });

  const dry = nodes.find((n) => n.id === "daily_update_dry_run_in");
  if (!dry) throw new Error("daily dry-run terminal missing");
  dry.links = [...new Set([...dry.links, prefix + "request_test_out", prefix + "result_test_out"])];
}
