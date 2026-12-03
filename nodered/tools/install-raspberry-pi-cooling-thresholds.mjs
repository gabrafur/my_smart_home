#!/usr/bin/env node
// Applies raspberry-pi-cooling-policy.mjs to the resfriamento_raspberry_pi tab without touching its layout:
// start close to the Home Assistant warning, restore with hysteresis (docs/RASPBERRY_PI_SYSTEM_HEALTH.md).
import fs from "node:fs";
import { applyRaspberryPiCoolingThresholds } from "./raspberry-pi-cooling-policy.mjs";

const flowUrl = new URL("../flows.json", import.meta.url);
const flows = JSON.parse(fs.readFileSync(flowUrl, "utf8"));
fs.writeFileSync(flowUrl, `${JSON.stringify(applyRaspberryPiCoolingThresholds(flows), null, 4)}\n`);
console.log("Raspberry Pi cooling thresholds applied.");
