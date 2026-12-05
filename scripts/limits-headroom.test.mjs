import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FUNCTION_LIMITS, measureHeadroom, nearLimit } from "./limits-headroom.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("the catalogue still mirrors the size assertions of each test", () => {
  for (const rule of FUNCTION_LIMITS) {
    const text = fs.readFileSync(path.join(repoRoot, rule.test), "utf8");
    assert.ok(text.includes(`"${rule.tab}"`), `${rule.test} no longer names ${rule.tab}`);
    assert.match(text, /func\.length/, `${rule.test} no longer measures function size`);
    assert.match(text, new RegExp(`\\b${rule.limit}\\b`), `${rule.test} no longer limits to ${rule.limit}`);
    for (const id of [...(rule.skip ?? []), ...Object.keys(rule.exceptions ?? {})]) assert.ok(text.includes(`"${id}"`), `${rule.test} no longer names ${id}`);
    for (const limit of Object.values(rule.exceptions ?? {})) assert.ok(text.includes(String(limit)), `${rule.test} no longer allows ${limit}`);
  }
});

test("each tab reports its function closest to the limit, honouring skips and exceptions", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "headroom-"));
  try {
    fs.mkdirSync(path.join(root, "nodered"));
    fs.writeFileSync(path.join(root, "AGENTS.md"), "x".repeat(1024));
    const fn = (z, id, size) => ({ id, z, type: "function", func: "a".repeat(size) });
    fs.writeFileSync(path.join(root, "nodered/flows.json"), JSON.stringify([
      fn("host_memory_guardian_tab", "small", 100), fn("host_memory_guardian_tab", "big", 1700),
      fn("monitoramento_zigbee_tab", "zigbee_route_state_mutate", 3000), fn("monitoramento_zigbee_tab", "other", 500),
      fn("storage_health_tab", "storage_discovery", 9000), fn("storage_health_tab", "kept", 200),
      { id: "x", z: "host_memory_guardian_tab", type: "change" },
    ]));
    const items = measureHeadroom(root);
    assert.deepEqual(items.map((item) => [item.id, item.used, item.limit, item.percent]), [
      ["host_memory_guardian_tab/big", 1700, 2000, 85],
      ["monitoramento_zigbee_tab/zigbee_route_state_mutate", 3000, 4000, 75],
      ["storage_health_tab/kept", 200, 2000, 10],
      ["AGENTS.md", 1024, 32768, 3.1],
    ]);
    assert.deepEqual(nearLimit(items).map((item) => item.id), ["host_memory_guardian_tab/big"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
