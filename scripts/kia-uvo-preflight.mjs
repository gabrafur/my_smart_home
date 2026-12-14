// Only the existing isolated merge invocation can attest remote acceptance.
// The local catalog and login checks do not contact the vehicle or promote code.
import {spawnSync,execFileSync} from "node:child_process";
import {createHash, randomUUID} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

function blocked(reason_code, failure_stage) {
  throw Object.assign(new Error(reason_code), {reason_code, failure_stage});
}

export function workerPreflight(model, run = spawnSync) {
  function read(cmd,args,reason) {
    const r=run(cmd,args,{encoding:"utf8",timeout:90000,maxBuffer:16*1024*1024,
      stdio:["ignore","pipe","ignore"]});
    if (r.status!==0) blocked(reason,"worker_preflight");
    return r.stdout.trim();
  }
  const cli=read("codex",["--version"],"cli_missing");
  const help=read("codex",["exec","--help"],"cli_incompatible");
  if(!/^codex-cli [0-9.]+/.test(cli) ||
     !["--ephemeral","--approve-for-me","--model"].every(
       flag=>help.includes(flag))) blocked("cli_incompatible","worker_preflight");
  read("codex",["login","status"],"account_unavailable");
  for(const cmd of ["git","flock","python3","ssh"]) read(cmd,cmd==="ssh"?["-V"]:["--version"],"worker_dependency_missing");
  let catalog;
  try {catalog=JSON.parse(read("codex",["debug","models"],"catalog_unavailable"));}
  catch {blocked("catalog_unavailable","worker_preflight");}
  const listed=catalog?.models?.find(m=>m.slug===model && m.visibility==="list" && m.supported_in_api===true);
  if (!listed || !listed.supported_reasoning_levels?.some(l=>(l.effort??l)==="high"))
    blocked("model_not_in_catalog","model_compatibility");
  return {cli,model,local_catalog:"present",account:"logged_in",remote_acceptance:"unverified"};
}

// Refusal persists across token refreshes and worker restarts. No credentials in receipts.
export function attemptFile(dir,check,account) {
  if(!account) blocked("account_unidentified","worker_preflight");
  const key=createHash("sha256").update(JSON.stringify([check.cli,check.model,account])).digest("hex");
  return path.join(dir,"model-"+key+".json");
}
export function reserve(file) {
  try {fs.writeFileSync(file,JSON.stringify({state:"pending"}),{mode:0o600,flag:"wx",flush:true});}
  catch(error) {
    if(error.code!=="EEXIST")throw error;
    const state=JSON.parse(fs.readFileSync(file,"utf8")).state;
    blocked(state==="refused"?"model_refusal_unchanged":"prior_attempt_unresolved","model_compatibility");
  }
}
export function settle(file,agent) {
  if(agent.ok){fs.unlinkSync(file);return;}
  if(agent.reason_code==="model_incompatible" || agent.reason_code==="codex_authentication_failed"){
    fs.writeFileSync(file+".tmp",JSON.stringify({state:"refused",reason:agent.reason_code}),
      {mode:0o600,flag:"wx",flush:true});
    fs.renameSync(file+".tmp",file);
  } else if(agent.code!==null && agent.code!==undefined) fs.unlinkSync(file);
}

export function verifyBackup(active,backup,marketplace) {
  function tree(root) {
    const rows=[];
    for(const entry of fs.readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      if(entry.name==="__pycache__" || entry.name.endsWith(".pyc")) continue;
      const p=path.join(root,entry.name);
      if(entry.isDirectory()) rows.push([entry.name,tree(p)]);
      else if(entry.isFile()) rows.push([entry.name,createHash("sha256").update(fs.readFileSync(p)).digest("hex")]);
      else blocked("component_path_invalid","rollback_preflight");
    }
    return rows;
  }
  const a=tree(active);
  if(!a.length || JSON.stringify(a)!==JSON.stringify(tree(path.join(backup,"kia_uvo"))))
    blocked("component_backup_mismatch","rollback_preflight");
  const saved=JSON.parse(fs.readFileSync(path.join(backup,"repository-before.json"),"utf8"));
  if(!marketplace?.record || !marketplace.repository_id || !marketplace.source || !marketplace.permissions ||
      !marketplace.schema || !["marketplace.repositories","hacs.repositories"].includes(marketplace.source) ||
      marketplace.schema.key!==marketplace.source || marketplace.record.installed!==true ||
      !marketplace.record.version_installed || marketplace.record.full_name?.toLowerCase()!=="hyundai-kia-connect/kia_uvo" ||
      JSON.stringify(saved)!==JSON.stringify(marketplace)) blocked("marketplace_backup_mismatch","rollback_preflight");
  return {component:"verified",marketplace:"verified"};
}

const wheelCache = fileURLToPath(new URL("../.local-state/kia-uvo-wheel-cache/", import.meta.url));
const api553Requirement = "hyundai_kia_connect_api[image]==5.5.3";
// Public PyPI wheel hashes for the Raspberry's aarch64 musl image.
const api553Wheels = [
  {
    name: "hyundai_kia_connect_api-5.5.3-py3-none-any.whl",
    size: 322525,
    sha256: "3e19650e8667dd922ac785442d91f901584e59ac10aea5b8548331412d66164f",
  },
  {
    name: "pycryptodome-3.24.1-cp37-abi3-musllinux_1_2_aarch64.whl",
    size: 2181827,
    sha256: "9f8a311825b56b6d60169d75e71b68f11d882a77f1d1b042b8f35a80b4943cbd",
  },
];

function snapshotWheels(cache, staging, uid, gid) {
  const cacheStat = fs.lstatSync(cache);
  if (!cacheStat.isDirectory() || (cacheStat.mode & 0o077) !== 0) {
    blocked("candidate_dependency_unverified", "candidate_load");
  }
  for (const wheel of api553Wheels) {
    const fd = fs.openSync(path.join(cache, wheel.name),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let bytes;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size !== wheel.size) {
        blocked("candidate_dependency_unverified", "candidate_load");
      }
      bytes = Buffer.alloc(wheel.size);
      let count = 0;
      while (count < bytes.length) {
        const read = fs.readSync(fd, bytes, count, bytes.length - count, count);
        if (read === 0) break;
        count += read;
      }
      if (count !== bytes.length || createHash("sha256").update(bytes).digest("hex") !== wheel.sha256) {
        blocked("candidate_dependency_unverified", "candidate_load");
      }
    } finally {
      fs.closeSync(fd);
    }
    const destination = path.join(staging, wheel.name);
    fs.writeFileSync(destination, bytes, {mode: 0o600, flag: "wx"});
    if (process.getuid() === 0) fs.chownSync(destination, uid, gid);
  }
  if (process.getuid() === 0) fs.chownSync(staging, uid, gid);
}

const loaderScript = `import importlib
import importlib.metadata
import json
import sys
from pathlib import Path
from zipfile import ZipFile

from packaging.requirements import Requirement

def deny_network(event, args):
    if event in {"socket.bind", "socket.connect", "socket.getaddrinfo",
                 "socket.gethostbyname", "socket.gethostbyaddr", "socket.sendto"}:
        raise RuntimeError("network operation denied")

sys.addaudithook(deny_network)
wheel_dir = Path("/wheels")
if wheel_dir.is_dir():
    for wheel in sorted(wheel_dir.glob("*.whl")):
        with ZipFile(wheel) as archive:
            archive.extractall("/dependencies")
    sys.path.insert(0, "/dependencies")

def check_dependency(requirement, checked):
    key = (requirement.name, requirement.specifier, frozenset(requirement.extras))
    if key in checked:
        return
    checked.add(key)
    distribution = importlib.metadata.distribution(requirement.name)
    if distribution.version not in requirement.specifier:
        sys.exit(42)
    for text in distribution.requires or ():
        child = Requirement(text)
        if child.marker is None or any(child.marker.evaluate({"extra": extra})
                                       for extra in ("", *requirement.extras)):
            check_dependency(child, checked)

try:
    with open("/review/custom_components/kia_uvo/manifest.json") as source:
        manifest = json.load(source)
    checked = set()
    for text in manifest["requirements"]:
        check_dependency(Requirement(text), checked)
    if wheel_dir.is_dir():
        from Crypto.Cipher import AES
        assert AES.new(bytes(16), AES.MODE_ECB).encrypt(bytes(16)).hex() == "66e94bd4ef8a2c3b884cfa59ca342b2e"
    sys.path.insert(0, "/review")
    for module in ("", ".sensor", ".coordinator"):
        importlib.import_module("custom_components.kia_uvo" + module)
except ModuleNotFoundError:
    sys.exit(42)
print("loaded")`;

export function isolatedLoader(directory, execute = execFileSync,
  cache = process.env.KIA_UVO_OFFLINE_WHEEL_DIR || wheelCache) {
  const opts={encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:90000};
  let requirements;
  try {
    requirements = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")).requirements;
    if (!Array.isArray(requirements)) throw new Error();
  } catch {
    blocked("candidate_load_failed", "candidate_load");
  }
  let image;
  try {image=execute("docker",["inspect","--format","{{.Image}}","homeassistant"],opts).trim();}
  catch {blocked("image_unknown","candidate_load");}
  if(!/^sha256:[a-f0-9]{64}$/.test(image))blocked("image_unknown","candidate_load");
  const uid = process.getuid() || 65534;
  const gid = process.getgid() || 65534;
  const container = `kia-uvo-loader-${randomUUID()}`;
  let staging;
  try {
    const dependencies = [];
    if (requirements.includes(api553Requirement)) {
      staging = fs.mkdtempSync(path.join(os.tmpdir(), "kia-uvo-wheels-"));
      try {
        snapshotWheels(path.resolve(cache), staging, uid, gid);
      } catch (error) {
        blocked(error.code === "ENOENT" ? "candidate_dependency_missing" :
          "candidate_dependency_unverified", "candidate_load");
      }
      dependencies.push("--mount", `type=bind,src=${staging},dst=/wheels,readonly`,
        "--tmpfs", `/dependencies:rw,exec,nosuid,nodev,size=32m,uid=${uid},gid=${gid},mode=0700`);
    }
    const result=execute("docker",["run","--name",container,"--rm","--pull=never","--network","none","--read-only",
      "--cap-drop=ALL","--security-opt","no-new-privileges","--user",`${uid}:${gid}`,"--cpus","0.25",
      "--memory","512m","--memory-swap","512m","--pids-limit","16",
      "--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777",
      "--env","OPENBLAS_NUM_THREADS=1","--env","OMP_NUM_THREADS=1",
      "--mount","type=bind,src="+directory+",dst=/review/custom_components/kia_uvo,readonly",
      ...dependencies,"--entrypoint","python",image,"-I","-B","-c",loaderScript],opts);
    if(result.trim()!=="loaded")throw new Error();
  } catch(error) {
    if (error.failure_stage === "candidate_load") throw error;
    if (error.code === "ETIMEDOUT") {
      try { execute("docker", ["rm", "--force", container], {...opts, timeout: 10000}); }
      catch { /* The container may already have exited and auto-removed. */ }
    }
    blocked(error.status === 42 ? "candidate_dependency_missing" : "candidate_load_failed", "candidate_load");
  } finally {
    if (staging) fs.rmSync(staging, {recursive: true, force: true});
  }
  return "passed";
}
