#!/usr/bin/env node
// Published flows versus the flows Node-RED is running. A commit on GitHub is
// not a deployment: this names what is still missing in production.
// Read-only. It never deploys, fetches or writes.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const LAYOUT = new Set(["x", "y", "w", "h", "nodes"]);
const FLOWS = "nodered/flows.json";
const MAX_BYTES = 32 * 1024 * 1024;

// The order matters: each state needs every state before it.
export const DELIVERY_STATES = {
  developed: "Desenvolvido", tested: "Testado", published: "Publicado", reviewed: "Revisado",
  approved: "Aprovado", deployed: "Implantado", validated: "Validado em funcionamento",
  awaiting_event: "Aguardando evento real", blocked: "Bloqueado",
};

// A later proof without an earlier one does not advance the state.
export function deliveryState(proof) {
  if (proof.blocked_reason) return "blocked";
  let reached = "developed";
  for (const step of ["tested", "published", "reviewed", "approved", "deployed"]) {
    if (proof[step] !== true) return reached;
    reached = step;
  }
  if (proof.validated === true) return "validated";
  return proof.awaiting_event ? "awaiting_event" : "deployed";
}

const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
};

const index = (nodes) => {
  if (!Array.isArray(nodes)) throw new Error("flows_unreadable");
  const byId = new Map(nodes.map((node) => [node?.id, node]));
  if (byId.size !== nodes.length || byId.has(undefined)) throw new Error("flows_invalid");
  return byId;
};

export function compareFlows(publishedNodes, activeNodes) {
  const published = index(publishedNodes), active = index(activeNodes);
  const label = (node) => {
    const tab = node.type === "tab" ? node : published.get(node.z) ?? active.get(node.z);
    return tab?.label ?? "configuração global";
  };
  const result = { missing: [], extra: [], changed: [], layout_only: 0 };
  for (const [id, node] of published) {
    const live = active.get(id);
    if (!live) { result.missing.push({ id, tab: label(node) }); continue; }
    const fields = [...new Set([...Object.keys(node), ...Object.keys(live)])]
      .filter((key) => canonical(node[key]) !== canonical(live[key])).sort();
    if (!fields.length) continue;
    if (fields.every((key) => LAYOUT.has(key))) result.layout_only += 1;
    else result.changed.push({ id, tab: label(node), fields });
  }
  for (const [id, node] of active) if (!published.has(id)) result.extra.push({ id, tab: label(node) });
  return result;
}

export function summarizeGap(gap) {
  const tabs = {};
  for (const item of [...gap.missing, ...gap.changed, ...gap.extra]) tabs[item.tab] = (tabs[item.tab] ?? 0) + 1;
  return {
    pending: gap.missing.length + gap.changed.length + gap.extra.length,
    missing: gap.missing.length, changed: gap.changed.length, extra: gap.extra.length, layout_only: gap.layout_only,
    tabs: Object.entries(tabs).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, nodes]) => ({ name, nodes })),
  };
}

export function readGap({ repoRoot, ref = "origin/main", run = spawnSync, timeout = 10000 }) {
  const git = (...args) => {
    const result = run("git", ["--no-optional-locks", ...args], { cwd: repoRoot, encoding: "utf8", timeout, maxBuffer: MAX_BYTES, windowsHide: true });
    if (result?.error || result?.status !== 0) throw new Error("published_flows_unreadable");
    return String(result.stdout ?? "");
  };
  const commit = git("rev-parse", "--verify", `${ref}^{commit}`).trim();
  const published = JSON.parse(git("show", `${commit}:${FLOWS}`));
  const active = JSON.parse(fs.readFileSync(path.join(repoRoot, FLOWS), "utf8"));
  return { commit, gap: compareFlows(published, active) };
}

function main(argv) {
  const at = argv.indexOf("--ref");
  const ref = at >= 0 ? argv[at + 1] : "origin/main";
  if (!ref || ref.startsWith("-")) throw new Error("usage: flow-delivery-gap.mjs [--ref REF] [--json]");
  const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const { commit, gap } = readGap({ repoRoot, ref });
  const summary = summarizeGap(gap);
  if (argv.includes("--json")) console.log(JSON.stringify({ commit, ...summary, gap }, null, 1));
  else if (!summary.pending) console.log(`Fluxos ativos iguais ao publicado ${commit.slice(0, 8)}. Diferença só de disposição: ${summary.layout_only} nó(s).`);
  else {
    console.log(`${DELIVERY_STATES.published}, ainda não ${DELIVERY_STATES.deployed.toLowerCase()}: ${summary.pending} nó(s) do commit ${commit.slice(0, 8)}.`);
    for (const tab of summary.tabs) console.log(`  ${tab.name}: ${tab.nodes}`);
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
