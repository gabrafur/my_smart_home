import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { readCandidateRuntimeProof, validateLocalRegressions } from "./kia-uvo-safe-update.mjs";

test("publication proof binds the reviewed revision to rollback-verified runtime and a later passive scan", () => {
  const candidate = { target: "v4.3.0", commit: "a".repeat(40) };
  const status = {
    state: "applied",
    installed_version: "4.3.0",
    hacs_installed_version: "v4.3.0",
    candidate_commit: candidate.commit,
    expected_library_version: "5.5.3",
    component_inventory_sha256: "c".repeat(64),
    return_proof: "verified",
    operation_id: "7ef42926-9f6b-488f-86ab-762789360aed",
    tests: {
      entities: "passed",
      cache_probe: "passed",
      rollback: { component: "verified", marketplace: "verified" },
      library_version: "5.5.3",
      cache_probe_initial_scanned_at: "2026-12-14T13:00:00Z",
      cache_probe_scanned_at: "2026-12-14T13:15:00Z",
    },
  };
  assert.deepEqual(readCandidateRuntimeProof(candidate, status), {
    maintenance_operation_id: status.operation_id,
    installed_version: "4.3.0",
    marketplace_version: "v4.3.0",
    library_version: "5.5.3",
    component_inventory_sha256: status.component_inventory_sha256,
    first_scan_at: "2026-12-14T13:00:00Z",
    natural_scan_at: "2026-12-14T13:15:00Z",
  });
  for (const changed of [
    { candidate_commit: "b".repeat(40) },
    { hacs_installed_version: "v4.2.1" },
    { return_proof: "missing_or_late" },
    { tests: { ...status.tests, library_version: "5.4.4" } },
    { tests: { ...status.tests, cache_probe_scanned_at: status.tests.cache_probe_initial_scanned_at } },
  ]) {
    assert.throws(() => readCandidateRuntimeProof(candidate, { ...status, ...changed }),
      /candidate_runtime_proof_unconfirmed/);
  }
});

test("candidate regressions run against isolated candidate bytes and fail closed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kia-regression-gate-test-"));
  try {
    const component = path.join(root, "candidate");
    fs.mkdirSync(component);
    const contract = path.join(component, "contract.txt");
    const regression = path.join(root, "regression.py");
    fs.writeFileSync(regression, `from pathlib import Path
import unittest

class CandidateContract(unittest.TestCase):
    def test_local_behavior(self):
        candidate = Path(__file__).resolve().parents[1] / "custom_components/kia_uvo/contract.txt"
        self.assertEqual(candidate.read_text(), "preserved")
`);
    fs.writeFileSync(contract, "preserved");
    assert.equal(validateLocalRegressions(component, regression), "passed");
    fs.writeFileSync(contract, "regressed");
    assert.throws(() => validateLocalRegressions(component, regression), /FAILED/);
    assert.equal(fs.readFileSync(contract, "utf8"), "regressed", "validation must not alter candidate files");
    assert.deepEqual(fs.readdirSync(component), ["contract.txt"], "test artifacts stay outside the candidate");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
