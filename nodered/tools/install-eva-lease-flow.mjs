// Daily check of the Eva notice subscription inside atualizacoes_diarias. The host reports
// only a count and an expiry with the nightly Eva exposure result; this canvas owns the
// bands, the dedupe and the notice. Schedule, TESTE gate and exits are the VPN key ones.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (name) => fs.readFileSync(path.join(here, "functions", name), "utf8");
export const EVA_LEASE_PREFIX = "daily_update_eva_exposure_lease_";
const POLICY = { notify_days: [30, 14, 7, 3, 1, 0], report_max_age_hours: 36 };

// The groups go below the canvas as it is laid out today, so no approved node moves.
export function installEvaLeaseFlow(nodes, previous) {
  const tab = "daily_host_updates_tab";
  const prefix = EVA_LEASE_PREFIX;
  const vpn = nodes.find((n) => n.id === "daily_update_vpn_key_group");
  // The generator keeps the approved position of nodes that already exist.
  const vpnY = (previous.find((n) => n.id === "daily_update_vpn_key_group") ?? vpn)?.y;
  const vpnPolicy = nodes.find((n) => n.id === "daily_update_vpn_key_policy");
  if (!vpn || !vpnPolicy) throw new Error("VPN key routine missing; install it before the Eva lease flow");
  const y = Math.max(...previous.filter((n) => n.z === tab && n.type === "group" && !n.id.startsWith(prefix)).map((n) => n.y + n.h)) + 100;
  const group = prefix + "group";
  const tests = prefix + "tests_group";
  const box = (id, name, top, h, style) => nodes.push({ id, type: "group", z: tab, name, style, nodes: [], x: 64, y: top, w: 1560, h });
  box(group, "Eva: vencimento da inscrição de avisos → aviso ao proprietário", y, 240,
    { label: true, stroke: "#7c3aed", fill: "#ede9fe", "fill-opacity": "0.2" });
  box(tests, "TESTES da inscrição da Eva — mesmo caminho até dry-run", y + 300, 220, { label: true, stroke: "#0891b2" });
  const grouped = (g, n) => { nodes.find((v) => v.id === g).nodes.push(n.id); nodes.push({ ...n, z: tab, g }); };
  const link = (g, id, mode, name, links, x, py, wires = []) => grouped(g, {
    id: prefix + id, type: mode === "in" ? "link in" : "link out", name, ...(mode === "in" ? {} : { mode: "link" }), links, x, y: py, wires,
  });
  const fn = (g, id, name, func, x, py, wires, outputs) => grouped(g, {
    id: prefix + id, type: "function", name, func, outputs, noerr: 0, timeout: 0, initialize: "", finalize: "", libs: [], x, y: py, wires,
  });

  // Handoff with the VPN key routine: same 09:00/startup trigger, same TESTE gate and exits.
  vpnPolicy.wires[0].push(prefix + "run_out");
  link(vpn.id, "run_out", "out", "Mesmo horário → inscrição da Eva", [prefix + "run_in"], 760, vpnY + 280);
  link(vpn.id, "notice_in", "in", "Receber aviso da inscrição da Eva", [prefix + "notice_out"], 960, vpnY + 280, [["daily_update_vpn_key_gate"]]);

  const testIds = ["test_valid", "test_band", "test_none", "test_two", "test_unknown"];
  grouped(group, {
    id: prefix + "architecture", type: "comment",
    name: "Avisa a 30, 14, 7, 3, 1 e 0 dias, e se não houver exatamente uma inscrição válida",
    info: "A revisão noturna (06:50) traz do host só a contagem de inscrições válidas e o vencimento, sem ID nem endereço: o banco pertence ao serviço de eventos e o Node-RED não o lê. A decisão roda às 09:00 e ao subir, junto da validade das chaves da VPN. Cada faixa avisa uma vez; inscrição renovada remove o aviso sem push. Leitura com mais de 36 h também gera aviso. Guia: docs/EXPOSICAO_ENTIDADES_EVA.md.",
    x: 760, y: y + 40, wires: [],
  });
  link(group, "run_in", "in", "Receber horário diário", [prefix + "run_out"], 160, y + 110, [[prefix + "policy"]]);
  link(group, "test_in", "in", "Receber TESTE", testIds.map((id) => prefix + id + "_out"), 160, y + 180, [[prefix + "policy"]]);
  grouped(group, {
    id: prefix + "policy", type: "change", name: "PARÂMETRO: avisar a 30, 14, 7, 3, 1 e 0 dias",
    rules: [{ t: "set", p: "eva_lease_policy", pt: "msg", to: JSON.stringify(POLICY), tot: "json" }],
    action: "", property: "", from: "", to: "", reg: false, x: 470, y: y + 140, wires: [[prefix + "evaluate"]],
  });
  fn(group, "evaluate", "Decidir aviso da inscrição por faixa", source("daily-update-eva-lease-evaluate.js"), 880, y + 140, [[prefix + "notice_out"]], 1);
  link(group, "notice_out", "out", "Aviso → separar TESTE e produção", [prefix + "notice_in"], 1180, y + 140);

  const now = Date.UTC(2026, 0, 1, 12);
  const day = 86400000;
  const testInject = (id, name, report, x) => {
    grouped(tests, {
      id: prefix + id, type: "inject", name,
      props: [
        { p: "_ha_updates_test", v: "true", vt: "bool" },
        { p: "monitor_now", v: String(now), vt: "num" },
        { p: "eva_lease_report", v: JSON.stringify({ observed_at: now - 2 * 3600000, ...report }), vt: "json" },
      ],
      repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", x, y: y + 360, wires: [[prefix + id + "_out"]],
    });
    link(tests, id + "_out", "out", "→ política", [prefix + "test_in"], x + 40, y + 420);
  };
  testInject("test_valid", "TESTE L1: válida por 364 dias", { active: 1, expires_at: now + 364 * day }, 220);
  testInject("test_band", "TESTE L2: vence em 7 dias", { active: 1, expires_at: now + 7 * day + 3600000 }, 520);
  testInject("test_none", "TESTE L3: nenhuma ativa", { active: 0, expires_at: null }, 810);
  testInject("test_two", "TESTE L4: duas ativas", { active: 2, expires_at: now + 90 * day }, 1090);
  testInject("test_unknown", "TESTE L5: host não conferiu", { active: null, expires_at: null }, 1380);
  grouped(tests, {
    id: prefix + "test_reset", type: "inject", name: "RESET: somente estado de TESTE", props: [{ p: "payload" }],
    repeat: "", crontab: "", once: false, onceDelay: 0.1, topic: "", payload: "", payloadType: "date",
    x: 230, y: y + 480, wires: [[prefix + "test_reset_apply"]],
  });
  fn(tests, "test_reset_apply", "Limpar estado de TESTE",
    "flow.set('eva_subscription_notice_v1__test', undefined);node.status({fill:'grey',shape:'ring',text:'TESTE limpo'});return null;",
    540, y + 480, [], 0);
}
