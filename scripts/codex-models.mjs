#!/usr/bin/env node
// Newest Codex model per category (docs/CODEX_MODELOS.md).
//
// The nightly `codex-models` stage of atualizacoes_diarias runs `refresh`: it asks the installed
// Codex CLI for the official catalog, keeps only listed API models named gpt-<major>[.<minor>]-<category>,
// picks the newest of each category and writes .local-state/codex-models/current.json. It then moves
// the interactive default in ~/.codex/config.toml forward inside the same category and asks the fixed
// Root helper to do the same for the sealed maintenance profile (Sol category only).
//
// Consumers import newestModel(category, fallback): a missing or invalid catalog falls back to the
// reviewed pin, so a broken catalog never stops a worker.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CATALOG_PATH = process.env.CODEX_MODELS_CATALOG ?? path.join(repoRoot, ".local-state/codex-models/current.json");
export const REQUIRED_CATEGORIES = ["luna", "terra", "sol"];
const SLUG = /^gpt-([1-9][0-9]{0,2})(?:\.([0-9]{1,3}))?-([a-z]{2,16})$/;
const MAX_CATALOG_BYTES = 65536;

export function parseSlug(slug) {
  const match = typeof slug === "string" ? SLUG.exec(slug) : null;
  if (!match) return null;
  return { slug, major: Number(match[1]), minor: Number(match[2] ?? 0), category: match[3] };
}

// Positive when a is newer than b inside the same category.
export function compareVersions(a, b) {
  return a.major - b.major || a.minor - b.minor;
}

function reasoningLevels(model) {
  const levels = Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : [];
  return levels.map((level) => (typeof level === "string" ? level : level?.effort)).filter((level) => typeof level === "string");
}

// Official catalog -> newest listed API model of each category. Fails closed when a required
// category is missing, so a partial or unexpected catalog never replaces the previous file.
export function resolveNewest(catalog) {
  const models = Array.isArray(catalog?.models) ? catalog.models : null;
  if (!models) throw new Error("reason=catalog_invalid");
  const newest = {};
  for (const model of models) {
    if (model?.visibility !== "list" || model?.supported_in_api !== true) continue;
    const parsed = parseSlug(model.slug);
    if (!parsed) continue;
    const current = newest[parsed.category];
    if (!current || compareVersions(parsed, current) > 0) {
      newest[parsed.category] = { ...parsed, reasoning_levels: reasoningLevels(model) };
    }
  }
  for (const category of REQUIRED_CATEGORIES) {
    if (!newest[category]) throw new Error(`reason=category_missing_${category}`);
  }
  return newest;
}

export function readCatalog(file = CATALOG_PATH) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_CATALOG_BYTES) throw new Error("reason=catalog_file_invalid");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (data?.schema_version !== 1 || typeof data.newest !== "object" || data.newest === null) throw new Error("reason=catalog_schema");
  return data;
}

// Newest model of a category from the nightly catalog, or the reviewed fallback.
export function newestModel(category, fallback, file = CATALOG_PATH) {
  try {
    const entry = readCatalog(file).newest[category];
    const parsed = parseSlug(entry?.slug);
    return parsed && parsed.category === category ? parsed.slug : fallback;
  } catch {
    return fallback;
  }
}

function writeCatalog(newest, file) {
  const body = JSON.stringify({ schema_version: 1, observed_at: new Date().toISOString(), newest }, null, 2) + "\n";
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, body, { mode: 0o644, flag: "wx" });
  fs.renameSync(temporary, file);
}

// Moves the top-level `model = "..."` of the interactive Codex config forward only inside the
// same category and only to a newer version. Returns a static outcome code.
export function upgradeConfigModel(text, newest) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => /^\s*\[/.test(line) || /^model\s*=/.test(line));
  if (index < 0 || !/^model\s*=/.test(lines[index])) return { text, outcome: "config_model_absent" };
  const current = parseSlug(/^model\s*=\s*"([^"]*)"\s*$/.exec(lines[index])?.[1]);
  if (!current) return { text, outcome: "config_model_unrecognized" };
  const target = newest[current.category];
  if (!target || compareVersions(target, current) <= 0) return { text, outcome: "config_current", model: current.slug };
  lines[index] = `model = "${target.slug}"`;
  return { text: lines.join("\n"), outcome: "config_updated", model: target.slug };
}

function updateConfig(newest, file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { outcome: "config_absent" };
  }
  const result = upgradeConfigModel(text, newest);
  if (result.outcome === "config_updated") {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, result.text, { mode: fs.statSync(file).mode & 0o777, flag: "wx" });
    fs.renameSync(temporary, file);
  }
  return result;
}

function reconcileMaintenance(sudo, helper) {
  try {
    const out = execFileSync(sudo, ["-n", helper], { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "ignore"] });
    return { status: 0, line: out.split("\n")[0] };
  } catch (error) {
    return { status: typeof error.status === "number" ? error.status : 1, line: String(error.stdout ?? "").split("\n")[0] };
  }
}

const field = (value) => String(value ?? "unknown").replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 64) || "unknown";

export function refresh({
  // Cron has no ~/.local/bin in PATH; this is the prefix update-codex-cli.sh installs into.
  codexBin = process.env.CODEX_MODELS_CODEX_BIN ?? path.join(os.homedir(), ".local/bin/codex"),
  catalogFile = CATALOG_PATH,
  configFile = process.env.CODEX_MODELS_CONFIG ?? path.join(os.homedir(), ".codex/config.toml"),
  sudo = process.env.CODEX_MODELS_SUDO_BIN ?? "/usr/bin/sudo",
  helper = process.env.CODEX_MODELS_ROOT_HELPER ?? "/usr/local/sbin/smart-home-codex-model-reconcile",
  dryRun = false,
} = {}) {
  let catalog;
  try {
    catalog = JSON.parse(execFileSync(codexBin, ["debug", "models"], { encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return { status: 69, line: "stage_exit=69 reason=catalog_unavailable" };
  }
  let newest;
  try {
    newest = resolveNewest(catalog);
  } catch (error) {
    return { status: 65, line: `stage_exit=65 ${String(error.message).match(/reason=[a-z_]+/)?.[0] ?? "reason=catalog_invalid"}` };
  }
  const models = Object.keys(newest).sort().map((category) => `${category}=${newest[category].slug}`).join(" ");
  if (dryRun) return { status: 0, line: `stage_exit=0 ${models} config=dry_run maintenance=dry_run reason=dry_run` };
  writeCatalog(newest, catalogFile);
  const config = updateConfig(newest, configFile);
  const maintenance = reconcileMaintenance(sudo, helper);
  const maintenanceState = /\bmaintenance=([a-z_]+)/.exec(maintenance.line)?.[1] ?? "helper_unavailable";
  const reason = /\breason=([a-z_]+)/.exec(maintenance.line)?.[1] ?? "none";
  // 75 = the maintenance profile is busy (coordinator or an unverified resume). The stage still
  // succeeds with maintenance=refused so the bridge does not retry every minute; the next night
  // tries again. Any other helper failure fails the stage.
  const status = maintenance.status === 0 || maintenance.status === 75 ? 0 : 70;
  return { status, line: `stage_exit=${status} ${models} config=${field(config.outcome)} maintenance=${field(maintenanceState)} maintenance_model=${field(/\bmodel=([a-z0-9.-]+)/.exec(maintenance.line)?.[1])} reason=${field(reason)}` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "refresh") {
    const result = refresh({ dryRun: rest.includes("--dry-run") });
    console.log(result.line);
    process.exit(result.status);
  } else if (command === "newest" && rest[0]) {
    console.log(newestModel(rest[0], rest[1] ?? ""));
  } else {
    console.error("Usage: codex-models.mjs refresh [--dry-run] | newest <category> [fallback]");
    process.exit(64);
  }
}
