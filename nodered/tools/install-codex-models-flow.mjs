// Nightly Codex models stage inside atualizacoes_diarias (docs/CODEX_MODELOS.md). The host reads
// the official Codex catalog, keeps the newest model of each category, moves the interactive
// default forward inside its category and a fixed Root helper moves the sealed maintenance profile
// to the newest Sol. This canvas schedules the stage, keeps test and production apart and reports
// the sanitized result.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (name) => fs.readFileSync(path.join(here, "functions", name), "utf8");

export const CODEX_MODELS_PREFIX = "daily_update_codex_models_";
export const CODEX_MODELS_SCHEDULE = "55 06 * * *";

export function installCodexModelsFlow(nodes) {
  const tab = "daily_host_updates_tab";
  const prefix = CODEX_MODELS_PREFIX;
  // Placed right below the Eva exposure routine, which the generator adds just before this one.
  const anchor = nodes.find((n) => n.id === "daily_update_eva_exposure_tests_group");
  if (!anchor) throw new Error("Eva exposure test group missing; install it before the Codex models flow");
  const y = anchor.y + anchor.h + 100;
  const x0 = anchor.x;
  const group = prefix + "group";
  const tests = prefix + "tests_group";
  const add = (n) => { nodes.push(n); return n.id; };
  add({
    id: group, type: "group", z: tab,
    name: "Codex: modelo mais novo de cada categoria (consulta noturna)",
    style: { label: true, stroke: "#0f766e", fill: "#ccfbf1", "fill-opacity": "0.2" },
    nodes: [], x: x0, y, w: 1560, h: 520,
  });
  add({
    id: tests, type: "group", z: tab,
    name: "TESTES dos modelos Codex — mesmo caminho até dry-run",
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
    name: "Sempre o modelo mais novo da mesma categoria; a manutenção só avança dentro do Sol",
    info: "Às 06:55 o host roda scripts/codex-models.mjs refresh. Ele lê o catálogo oficial pelo Codex CLI instalado, considera só modelos listados e liberados na API com nome gpt-<versão>-<categoria>, escolhe o mais novo de luna, terra, sol e astra e grava .local-state/codex-models/current.json. O modelo padrão interativo só avança dentro da própria categoria. O helper root smart-home-codex-model-reconcile (sudo restrito, sem argumentos) move o perfil selado da manutenção para o Sol mais novo, nunca para outra categoria nem para versão anterior, e espera quando o coordenador ou uma retomada estiver em andamento. Catálogo ausente ou sem uma categoria obrigatória falha fechado e mantém os modelos em uso. Os workers de revisão semanal e merge Kia leem o Terra mais novo do catálogo. Detalhes: docs/CODEX_MODELOS.md.",
    x: X(760), y: y + 40, wires: [],
  });
  grouped(group, {
    id: prefix + "daily", type: "inject", name: "Todo dia às 06:55", props: [{ p: "payload", v: '{"source":"schedule"}', vt: "json" }],
    repeat: "", crontab: CODEX_MODELS_SCHEDULE, once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(180), y: y + 100, wires: [[prefix + "prepare"]],
  });
  grouped(group, {
    id: prefix + "manual", type: "inject", name: "Consultar modelos agora", props: [{ p: "payload", v: '{"source":"manual"}', vt: "json" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(190), y: y + 160, wires: [[prefix + "prepare"]],
  });
  grouped(group, {
    id: prefix + "test_request_in", type: "link in", name: "Receber pedido TESTE",
    links: [prefix + "test_request_out"], x: X(140), y: y + 220, wires: [[prefix + "prepare"]],
  });
  fn(prefix + "prepare", group, "Preparar consulta dos modelos", "daily-update-codex-models-prepare.js", X(470), y + 160, [[prefix + "route_test"]]);
  grouped(group, {
    id: prefix + "route_test", type: "switch", name: "Modelos: produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: X(750), y: y + 160, wires: [[prefix + "request_test_out"], [prefix + "request_host"]],
  });
  grouped(group, {
    id: prefix + "request_test_out", type: "link out", name: "Pedido TESTE → dry-run", mode: "link",
    links: ["daily_update_dry_run_in"], x: X(1000), y: y + 100, wires: [],
  });
  grouped(group, {
    id: prefix + "request_host", type: "exec",
    command: "/opt/request-host-update-stage.sh codex-models", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar consulta ao host",
    x: X(1010), y: y + 180,
    wires: [[prefix + "request_ack"], [prefix + "request_error"], [prefix + "request_complete"]],
  });
  fn(prefix + "request_ack", group, "Registrar solicitação", "daily-update-codex-models-request-record.js", X(1300), y + 120, [], 0);
  fn(prefix + "request_error", group, "Falha segura da ponte", "daily-update-codex-models-bridge-error.js", X(1300), y + 180, [], 0);
  fn(prefix + "request_complete", group, "Código da ponte", "daily-update-codex-models-bridge-complete.js", X(1300), y + 240, [], 0);
  grouped(group, {
    id: prefix + "result_startup", type: "inject", name: "Modelos: ler ao subir", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: true, onceDelay: "45", topic: "", payload: "", payloadType: "date",
    x: X(190), y: y + 320, wires: [[prefix + "read_result"]],
  });
  grouped(group, {
    id: prefix + "result_poll", type: "inject", name: "Modelos: resultado a cada 1 min", props: [{ p: "payload" }],
    repeat: "60", crontab: "", once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: X(210), y: y + 380, wires: [[prefix + "read_result"]],
  });
  grouped(group, {
    id: prefix + "read_result", type: "exec",
    command: "/opt/read-host-update-stage-result.sh codex-models", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado dos modelos",
    x: X(520), y: y + 350,
    wires: [[prefix + "parse_result"], [prefix + "read_error"], [prefix + "read_complete"]],
  });
  grouped(group, {
    id: prefix + "test_result_in", type: "link in", name: "Receber resultado TESTE",
    links: [prefix + "test_success_out", prefix + "test_failure_out"], x: X(700), y: y + 280, wires: [[prefix + "parse_result"]],
  });
  fn(prefix + "read_complete", group, "Código da leitura", "daily-update-codex-models-bridge-complete.js", X(880), y + 460, [], 0);
  fn(prefix + "read_error", group, "Falha ao ler resultado", "daily-update-codex-models-bridge-error.js", X(880), y + 405, [], 0);
  fn(prefix + "parse_result", group, "Normalizar resultado dos modelos", "daily-update-codex-models-parse.js", X(860), y + 340, [[prefix + "result_test_out"]]);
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
  testInject("test_request", "TESTE M1: solicitar consulta", [{ p: "payload", v: '{"test_mode":true}', vt: "json" }], X(200));
  testInject("test_success", "TESTE M2: manutenção avança no Sol", [{
    p: "payload", vt: "str",
    v: "host-update stage=codex-models status=success request_id=test-codex-models stage=codex-models stage_exit=0 astra=gpt-6.2-astra luna=gpt-6-luna sol=gpt-6.2-sol terra=gpt-6.1-terra config=config_current maintenance=updated maintenance_model=gpt-6.2-sol reason=none mode=production",
  }], X(520));
  testInject("test_failure", "TESTE M3: catálogo indisponível", [{
    p: "payload", vt: "str",
    v: "host-update stage=codex-models status=failed request_id=test-codex-models-failed exit_code=69 stage=codex-models stage_exit=69 reason=catalog_unavailable mode=production",
  }], X(850));
  grouped(tests, {
    id: prefix + "test_reset", type: "inject", name: "RESET: somente estado de TESTE", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(1180), y: y + 640, wires: [[prefix + "test_reset_apply"]],
  });
  grouped(tests, {
    id: prefix + "test_reset_apply", type: "function", name: "Limpar estado de TESTE",
    func: "flow.set('host_update_codex-models_last_result_v1__test', undefined);node.status({fill:'grey',shape:'ring',text:'TESTE limpo'});return null;",
    outputs: 0, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [], x: X(1420), y: y + 640, wires: [],
  });

  const dry = nodes.find((n) => n.id === "daily_update_dry_run_in");
  if (!dry) throw new Error("daily dry-run terminal missing");
  dry.links = [...new Set([...dry.links, prefix + "request_test_out", prefix + "result_test_out"])];
}
