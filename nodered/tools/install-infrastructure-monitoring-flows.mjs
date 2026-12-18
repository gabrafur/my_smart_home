#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { routeLikeApproved } from "./install-notification-hubs.mjs";
import { reconcileGeneratedFlows } from "./reconcile-generated-flows.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(process.argv[2] ?? path.resolve(here, "..", "flows.json"));
const outputPath = path.resolve(process.argv[3] ?? sourcePath);
// The Admin API can save JSON without a final LF. Preserve the source
// convention across the generator chain, including in-place writes.
const sourceText = fs.readFileSync(sourcePath, "utf8");
const finalNewline = sourceText.endsWith("\n") ? "\n" : "";
const flows = JSON.parse(sourceText);
const originalFlows = structuredClone(flows);
const broker = flows.find((node) => node.id === "721c47f31046b8bc");
if (!broker) throw new Error("Configuração MQTT esperada não foi encontrada.");
Object.assign(broker, {
  birthTopic: "nodered/status", birthQos: "1", birthRetain: "true", birthPayload: "online",
  closeTopic: "nodered/status", closeQos: "1", closeRetain: "true", closePayload: "offline",
  willTopic: "nodered/status", willQos: "1", willRetain: "true", willPayload: "offline",
});
fs.writeFileSync(outputPath, `${JSON.stringify(flows, null, 4)}${finalNewline}`);

for (const script of [
  "install-infrastructure-notifier-subflow.mjs",
  "install-internet-monitor-flow.mjs",
  "install-zigbee-monitor-flow.mjs",
  "install-tuya-monitor-flow.mjs",
  "install-global-flow-observer.mjs",
]) {
  execFileSync(process.execPath, [path.join(here, script), outputPath, outputPath], {
    stdio: "inherit",
    env: { ...process.env, NODE_RED_NOTIFICATION_ROUTE_WIRES: "0", NODE_RED_INFRASTRUCTURE_CANONICAL: "1" },
  });
}
// Keep the approved visual bridges and route only edges that are new; the
// narrower notification-tab routing used before dropped 14 production bridges.
const routedFlows = routeLikeApproved(originalFlows, JSON.parse(fs.readFileSync(outputPath, "utf8")));
// Updating infrastructure must not reset the user's lighting, notification hubs
// or manual routes in other canvases as a side effect of shared generators.
const tabs = new Set(["monitoramento_internet_tab", "monitoramento_zigbee_tab", "monitoramento_tuya_tab"]);
const owned = (node) => tabs.has(node.id) || tabs.has(node.z) || node.id === broker.id;
const reconciled = reconcileGeneratedFlows(originalFlows, routedFlows, { isOwned: owned, shouldUpdate: owned });
fs.writeFileSync(outputPath, `${JSON.stringify(reconciled, null, 4)}${finalNewline}`);
console.log(`Canonical infrastructure flows installed in ${outputPath}`);
