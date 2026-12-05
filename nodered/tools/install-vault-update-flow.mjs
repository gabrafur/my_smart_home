// Nightly Raspberry vault stage inside atualizacoes_diarias (docs/raspberry-mcp/vault.md). The vault
// broker runs the official Bitwarden CLI on a private Node 22 tree; the fixed Root helper moves both
// to releases at least 7 days old, checks that `bw` still answers with the same lock state using the
// kept session and otherwise puts the previous trees back. This canvas schedules the stage, keeps test
// and production apart and reports the sanitized result.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (name) => fs.readFileSync(path.join(here, "functions", name), "utf8");

export const VAULT_UPDATE_PREFIX = "daily_update_vault_";
export const VAULT_UPDATE_SCHEDULE = "45 05 * * *";

export function installVaultUpdateFlow(nodes) {
  const tab = "daily_host_updates_tab";
  const prefix = VAULT_UPDATE_PREFIX;
  // Placed right below the Tailscale routine, which the generator adds just before this one.
  const anchor = nodes.find((n) => n.id === "daily_update_tailscale_tests_group");
  if (!anchor) throw new Error("Tailscale test group missing; install it before the vault flow");
  const y = anchor.y + anchor.h + 100;
  const x0 = anchor.x;
  const group = prefix + "group";
  const tests = prefix + "tests_group";
  const add = (n) => { nodes.push(n); return n.id; };
  add({
    id: group, type: "group", z: tab,
    name: "Cofre do Raspberry: Bitwarden CLI e Node novos, conferência do bw e volta automática",
    style: { label: true, stroke: "#1d4ed8", fill: "#dbeafe", "fill-opacity": "0.2" },
    nodes: [], x: x0, y, w: 1560, h: 520,
  });
  add({
    id: tests, type: "group", z: tab,
    name: "TESTES do cofre — mesmo caminho até dry-run",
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
    name: "Só versões com 7 dias; o bw precisa responder igual, senão volta a versão anterior",
    info: "Às 05:45 o host roda o helper root smart-home-raspberry-vault-upgrade (sudo, sem argumentos). Ele procura o Node 22 mais novo (índice oficial do nodejs.org, conferido pelo SHASUMS256) e o @bitwarden/cli estável mais novo do npm, aceitando só versões publicadas há pelo menos 7 dias e nunca voltando versão. Monta a árvore nova ao lado da atual, troca, e exige que o bw responda com a versão nova e o mesmo estado de antes (destravado continua destravado, usando a sessão guardada); se não, repõe a árvore anterior e confere de novo. A linha de resultado traz só versões e códigos estáticos, sem chave de sessão, itens ou contas. Falha avisa pelo observador global; versão já atual é silenciosa. Detalhes: docs/raspberry-mcp/vault.md.",
    x: X(760), y: y + 40, wires: [],
  });
  grouped(group, {
    id: prefix + "daily", type: "inject", name: "Todo dia às 05:45", props: [{ p: "payload", v: '{"source":"schedule"}', vt: "json" }],
    repeat: "", crontab: VAULT_UPDATE_SCHEDULE, once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(180), y: y + 100, wires: [[prefix + "prepare"]],
  });
  grouped(group, {
    id: prefix + "manual", type: "inject", name: "Atualizar cofre agora", props: [{ p: "payload", v: '{"source":"manual"}', vt: "json" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(190), y: y + 160, wires: [[prefix + "prepare"]],
  });
  grouped(group, {
    id: prefix + "test_request_in", type: "link in", name: "Receber pedido TESTE",
    links: [prefix + "test_request_out"], x: X(140), y: y + 220, wires: [[prefix + "prepare"]],
  });
  fn(prefix + "prepare", group, "Preparar etapa do cofre", "daily-update-vault-prepare.js", X(470), y + 160, [[prefix + "route_test"]]);
  grouped(group, {
    id: prefix + "route_test", type: "switch", name: "Cofre: produção ou TESTE?", property: "_daily_update_test", propertyType: "msg",
    rules: [{ t: "true" }, { t: "else" }], checkall: "true", repair: false, outputs: 2,
    x: X(750), y: y + 160, wires: [[prefix + "request_test_out"], [prefix + "request_host"]],
  });
  grouped(group, {
    id: prefix + "request_test_out", type: "link out", name: "Pedido TESTE → dry-run", mode: "link",
    links: ["daily_update_dry_run_in"], x: X(1000), y: y + 100, wires: [],
  });
  grouped(group, {
    id: prefix + "request_host", type: "exec",
    command: "/opt/request-host-update-stage.sh raspberry-vault", addpay: "", append: "", useSpawn: "false",
    timer: "30", winHide: false, oldrc: false, name: "Solicitar atualização ao host",
    x: X(1010), y: y + 180,
    wires: [[prefix + "request_ack"], [prefix + "request_error"], [prefix + "request_complete"]],
  });
  fn(prefix + "request_ack", group, "Registrar solicitação", "daily-update-vault-request-record.js", X(1300), y + 120, [], 0);
  fn(prefix + "request_error", group, "Falha segura da ponte", "daily-update-vault-bridge-error.js", X(1300), y + 180, [], 0);
  fn(prefix + "request_complete", group, "Código da ponte", "daily-update-vault-bridge-complete.js", X(1300), y + 240, [], 0);
  grouped(group, {
    id: prefix + "result_startup", type: "inject", name: "Cofre: ler ao subir", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: true, onceDelay: "50", topic: "", payload: "", payloadType: "date",
    x: X(190), y: y + 320, wires: [[prefix + "read_result"]],
  });
  grouped(group, {
    id: prefix + "result_poll", type: "inject", name: "Cofre: resultado a cada 1 min", props: [{ p: "payload" }],
    repeat: "60", crontab: "", once: false, onceDelay: "0.1", topic: "", payload: "", payloadType: "date",
    x: X(210), y: y + 380, wires: [[prefix + "read_result"]],
  });
  grouped(group, {
    id: prefix + "read_result", type: "exec",
    command: "/opt/read-host-update-stage-result.sh raspberry-vault", addpay: "", append: "", useSpawn: "false",
    timer: "15", winHide: false, oldrc: false, name: "Ler resultado do cofre",
    x: X(520), y: y + 350,
    wires: [[prefix + "parse_result"], [prefix + "read_error"], [prefix + "read_complete"]],
  });
  grouped(group, {
    id: prefix + "test_result_in", type: "link in", name: "Receber resultado TESTE",
    links: [prefix + "test_success_out", prefix + "test_failure_out"], x: X(700), y: y + 280, wires: [[prefix + "parse_result"]],
  });
  fn(prefix + "read_complete", group, "Código da leitura", "daily-update-vault-bridge-complete.js", X(880), y + 460, [], 0);
  fn(prefix + "read_error", group, "Falha ao ler resultado", "daily-update-vault-bridge-error.js", X(880), y + 405, [], 0);
  fn(prefix + "parse_result", group, "Normalizar resultado do cofre", "daily-update-vault-parse.js", X(860), y + 340, [[prefix + "result_test_out"]]);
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
  testInject("test_success", "TESTE T2: bw novo conferido", [{
    p: "payload", vt: "str",
    v: "host-update stage=raspberry-vault status=success request_id=test-vault stage=raspberry-vault stage_exit=0 vault=updated node_from=v22.23.5 node_to=v22.23.9 cli_from=2026.11.1 cli_to=2026.12.0 check=ok rollback=not_required reason=none mode=production",
  }], X(520));
  testInject("test_failure", "TESTE T3: bw quebrado → versão anterior", [{
    p: "payload", vt: "str",
    v: "host-update stage=raspberry-vault status=failed request_id=test-vault-failed exit_code=70 stage=raspberry-vault stage_exit=70 vault=failed node_from=v22.23.5 node_to=v22.23.5 cli_from=2026.11.1 cli_to=2026.12.0 check=failed rollback=verified reason=cli_check_failed mode=production",
  }], X(850));
  grouped(tests, {
    id: prefix + "test_reset", type: "inject", name: "RESET: somente estado de TESTE", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: X(1180), y: y + 640, wires: [[prefix + "test_reset_apply"]],
  });
  grouped(tests, {
    id: prefix + "test_reset_apply", type: "function", name: "Limpar estado de TESTE",
    func: "flow.set('host_update_vault_last_result_v1__test', undefined);node.status({fill:'grey',shape:'ring',text:'TESTE limpo'});return null;",
    outputs: 0, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [], x: X(1420), y: y + 640, wires: [],
  });

  const dry = nodes.find((n) => n.id === "daily_update_dry_run_in");
  if (!dry) throw new Error("daily dry-run terminal missing");
  dry.links = [...new Set([...dry.links, prefix + "request_test_out", prefix + "result_test_out"])];
}
