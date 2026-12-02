import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compareVersions, newestModel, parseSlug, refresh, resolveNewest, upgradeConfigModel } from "./codex-models.mjs";

const model = (slug, extra = {}) => ({ slug, visibility: "list", supported_in_api: true, supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }], ...extra });
const catalog = {
  models: [
    model("gpt-6.2-sol"), model("gpt-6.1-sol"), model("gpt-6-sol"), model("gpt-6.1-terra"), model("gpt-5.6-terra"),
    model("gpt-6-luna"), model("gpt-5.6-luna"), model("gpt-6.2-astra"),
    model("gpt-7-sol", { visibility: "hide" }), model("gpt-7-terra", { supported_in_api: false }), model("gpt-reserve"), model("codex-auto-review"),
  ],
};

test("newest listed API model wins inside each category", () => {
  const newest = resolveNewest(catalog);
  assert.deepEqual(Object.fromEntries(Object.entries(newest).map(([k, v]) => [k, v.slug])),
    { sol: "gpt-6.2-sol", terra: "gpt-6.1-terra", luna: "gpt-6-luna", astra: "gpt-6.2-astra" });
  assert.deepEqual(newest.sol.reasoning_levels, ["medium", "high"]);
  assert.ok(compareVersions(parseSlug("gpt-6.10-sol"), parseSlug("gpt-6.9-sol")) > 0);
  assert.ok(compareVersions(parseSlug("gpt-6-sol"), parseSlug("gpt-6.0-sol")) === 0);
});

test("a catalog without a required category fails closed", () => {
  assert.throws(() => resolveNewest({ models: [model("gpt-6.2-sol"), model("gpt-6.1-terra")] }), /category_missing_luna/);
  assert.throws(() => resolveNewest({}), /catalog_invalid/);
});

test("interactive default moves forward only inside its category", () => {
  const newest = resolveNewest(catalog);
  const text = 'model = "gpt-6-terra"\nmodel_reasoning_effort = "medium"\n[profiles.x]\nmodel = "gpt-5.6-luna"\n';
  const result = upgradeConfigModel(text, newest);
  assert.equal(result.outcome, "config_updated");
  assert.equal(result.text, text.replace('"gpt-6-terra"', '"gpt-6.1-terra"'));
  assert.equal(upgradeConfigModel('model = "gpt-6.1-terra"\n', newest).outcome, "config_current");
  assert.equal(upgradeConfigModel('model = "gpt-9-terra"\n', newest).outcome, "config_current");
  assert.equal(upgradeConfigModel('[profiles.x]\nmodel = "gpt-5.6-luna"\n', newest).outcome, "config_model_absent");
  assert.equal(upgradeConfigModel('model = "o3"\n', newest).outcome, "config_model_unrecognized");
});

test("refresh writes the catalog, upgrades config and reports the Root helper outcome", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-models-"));
  const codex = path.join(dir, "codex");
  fs.writeFileSync(codex, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(catalog)}\nJSON\n`, { mode: 0o755 });
  const sudo = path.join(dir, "sudo");
  fs.writeFileSync(sudo, "#!/bin/sh\necho 'maintenance=updated model=gpt-6.2-sol reason=none'\n", { mode: 0o755 });
  const config = path.join(dir, "config.toml");
  fs.writeFileSync(config, 'model = "gpt-6-terra"\n', { mode: 0o600 });
  const catalogFile = path.join(dir, "current.json");
  const result = refresh({ codexBin: codex, catalogFile, configFile: config, sudo, helper: "/x" });
  assert.equal(result.status, 0);
  assert.equal(result.line, "stage_exit=0 astra=gpt-6.2-astra luna=gpt-6-luna sol=gpt-6.2-sol terra=gpt-6.1-terra config=config_updated maintenance=updated maintenance_model=gpt-6.2-sol reason=none");
  assert.equal(fs.statSync(config).mode & 0o777, 0o600);
  assert.equal(newestModel("terra", "gpt-5.6-terra", catalogFile), "gpt-6.1-terra");
  assert.equal(newestModel("terra", "gpt-5.6-terra", path.join(dir, "missing.json")), "gpt-5.6-terra");
  fs.writeFileSync(sudo, "#!/bin/sh\necho 'maintenance=refused model=unknown reason=coordinator_busy'\nexit 75\n");
  assert.match(refresh({ codexBin: codex, catalogFile, configFile: config, sudo, helper: "/x" }).line, /^stage_exit=0 .* maintenance=refused .*reason=coordinator_busy$/);
  fs.writeFileSync(sudo, "#!/bin/sh\necho 'maintenance=failed model=unknown reason=custody_chain_drift'\nexit 70\n");
  assert.match(refresh({ codexBin: codex, catalogFile, configFile: config, sudo, helper: "/x" }).line, /^stage_exit=70 .*maintenance=failed .*reason=custody_chain_drift$/);
  fs.writeFileSync(codex, "#!/bin/sh\nexit 1\n");
  assert.deepEqual(refresh({ codexBin: codex, catalogFile, configFile: config, sudo, helper: "/x" }), { status: 69, line: "stage_exit=69 reason=catalog_unavailable" });
  fs.rmSync(dir, { recursive: true });
});

test("the Root helper keeps the original 0644 mode under a restrictive umask", async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-model-mode-"));
  const target = path.join(dir, "policy.json");
  fs.writeFileSync(target, "{}\n");
  fs.chmodSync(target, 0o644);
  const helper = new URL("./codex-model-reconcile-root.py", import.meta.url).pathname;
  const probe = "import importlib.util,os,sys;from pathlib import Path;os.umask(0o027);"
    + "s=importlib.util.spec_from_file_location('h',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);"
    + "m.write_atomic(Path(sys.argv[2]),b'{\"a\":1}\\n')";
  const run = spawnSync("python3", ["-I", "-S", "-B", "-c", probe, helper, target], { encoding: "utf8" });
  try {
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.statSync(target).mode & 0o777, 0o644);
    assert.equal(fs.readFileSync(target, "utf8"), '{"a":1}\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
