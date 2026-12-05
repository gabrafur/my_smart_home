#!/usr/bin/env node
// Headroom of the internal size limits that refuse a publication when crossed.
// On 05/12/2026 AGENTS.md went over its 32 KiB preload limit and a guardian
// function reached 1981 of its 2000 characters; both were found only when the
// pre-push tests refused the push. This reports every catalogued limit and
// marks the ones at or above WARN_RATIO so they can be trimmed in advance.
//
// The catalogue mirrors the assertions of the listed tests; the companion test
// checks that each test still states the same tab and limit.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { maxAgentInstructionBytes } from "./public-memory-check.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WARN_RATIO = 0.8;

export const FUNCTION_LIMITS = [
  { tab: "host_memory_guardian_tab", limit: 2000, test: "nodered/tools/test-host-memory-guardian-flow.mjs" },
  { tab: "monitoramento_zigbee_tab", limit: 2000, test: "nodered/tools/test-zigbee-monitor-flow.mjs",
    exceptions: { zigbee_route_state_mutate: 4000, zigbee_network_state_read: 4000 } },
  { tab: "storage_health_tab", limit: 2000, test: "nodered/tools/test-storage-health-flow.mjs",
    skip: ["storage_discovery", "storage_visual_history_analyze"] },
  { tab: "1f468eaeef0733dd", limit: 2000, test: "nodered/tools/test-alarm-arrival-disarm-flow.mjs" },
  { tab: "monitoramento_vpn_tab", limit: 2000, test: "nodered/tools/test-vpn-monitor-flow.mjs", skip: ["vpn_monitor_discovery"] },
];

const item = (id, used, limit, test) => ({ id, used, limit, percent: Math.round((used / limit) * 1000) / 10, test });

export function measureHeadroom(root = REPO_ROOT) {
  const items = [];
  const agents = path.join(root, "AGENTS.md");
  if (fs.existsSync(agents)) {
    items.push(item("AGENTS.md", fs.statSync(agents).size, maxAgentInstructionBytes, "scripts/public-memory-check.mjs"));
  }
  const flowsFile = path.join(root, "nodered", "flows.json");
  const flows = fs.existsSync(flowsFile) ? JSON.parse(fs.readFileSync(flowsFile, "utf8")) : [];
  for (const rule of FUNCTION_LIMITS) {
    const functions = flows.filter((node) => node.z === rule.tab && node.type === "function" && !(rule.skip ?? []).includes(node.id));
    if (!functions.length) continue;
    // Report the function closest to its own limit in each tab.
    const worst = functions.map((node) => item(`${rule.tab}/${node.id}`, String(node.func ?? "").length,
      rule.exceptions?.[node.id] ?? rule.limit, rule.test)).sort((a, b) => b.percent - a.percent)[0];
    items.push(worst);
  }
  return items.sort((a, b) => b.percent - a.percent);
}

export const nearLimit = (items, ratio = WARN_RATIO) => items.filter((entry) => entry.used >= entry.limit * ratio);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const items = measureHeadroom();
  const near = nearLimit(items);
  console.log(JSON.stringify({ warn_ratio: WARN_RATIO, near_limit: near.length, items }, null, 1));
  for (const entry of near) console.error(`perto do limite: ${entry.id} usa ${entry.used} de ${entry.limit} (${entry.percent}%), verificado por ${entry.test}`);
}
