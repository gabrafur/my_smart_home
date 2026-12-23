import assert from "node:assert/strict";
import { test } from "node:test";
import { mobilePayload } from "./deliver.mjs";

const facts = { rows: 800, row_limit: 1000, pages: 950, page_limit: 1000, used: 875, free: 75,
  recent_rows: 130, row_baseline: 45, recent_pages: 50, page_baseline: 12, prior_peak: 820, backlog: 5 };

test("archive alerts render via the native owner's mobile binding", () => {
  for (const kind of ["capacity", "growth", "slow_growth", "stall", "regression", "measurement"]) {
    const payload = mobilePayload({ kind, facts, audience: "owner", severity: "warning" });
    assert.deepEqual([payload.role, payload.action], ["mobile_primary", "notify_3"]);
    assert.match(payload.data.title, /^🟠 Eventos: /);
    assert.match(payload.data.message, /O que fazer:/);
    assert.equal(payload.data.data.tag, `events_archive_${kind}`);
  }
  const critical = mobilePayload({ kind: "capacity", facts, audience: "owner", severity: "critical" });
  assert.match(critical.data.title, /^🔴 Eventos: arquivo no limite$/);
  const journal = { used: 1.75 * 2 ** 30, limit: 2 * 2 ** 30, idle_seconds: 5400 };
  const render = (kind, severity, extra = {}) => mobilePayload({ kind, severity, audience: "owner", facts: { ...journal, ...extra } }).data;
  assert.match(render("journal_capacity", "warning").title, /^🟠 Registros do sistema: cópia perto do limite$/);
  assert.match(render("journal_capacity", "warning").message, /1,8 de 2 GB.*O que fazer:/s);
  assert.match(render("journal_capacity", "critical").title, /^🔴 Registros do sistema: cópia parou por falta de espaço$/);
  assert.match(render("journal_stall", "warning").message, /há 1,5 h\./);
  assert.match(render("journal_stall", "warning", { used: null, limit: null, idle_seconds: null }).title, /situação da cópia desconhecida$/);
  assert.throws(() => mobilePayload({ kind: "capacity", facts, audience: "eva", severity: "critical" }));
});
