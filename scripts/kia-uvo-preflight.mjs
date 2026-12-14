// Only the existing isolated merge invocation can attest remote acceptance.
// The local catalog and login checks do not contact the vehicle or promote code.
import {spawnSync,execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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

export function isolatedLoader(directory, execute=execFileSync) {
  const opts={encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:90000};
  let image;
  try {image=execute("docker",["inspect","--format","{{.Image}}","homeassistant"],opts).trim();}
  catch {blocked("image_unknown","candidate_load");}
  if(!/^sha256:[a-f0-9]{64}$/.test(image))blocked("image_unknown","candidate_load");
  const script=`import importlib,importlib.metadata,json,sys
from packaging.requirements import Requirement
with open('/review/custom_components/kia_uvo/manifest.json') as f: manifest=json.load(f)
for text in manifest['requirements']:
    r=Requirement(text)
    try: version=importlib.metadata.version(r.name)
    except importlib.metadata.PackageNotFoundError: sys.exit(42)
    if version not in r.specifier: sys.exit(42)
sys.path.insert(0,'/review')
try:
    for mod in ('','sensor','coordinator'):
        importlib.import_module('custom_components.kia_uvo'+('.'+mod if mod else ''))
except ModuleNotFoundError: sys.exit(42)
print("loaded")`;
  try {
    const result=execute("docker",["run","--rm","--pull=never","--network","none","--read-only",
      "--cap-drop=ALL","--security-opt","no-new-privileges","--user","1001:1001","--cpus","0.25",
      "--memory","512m","--pids-limit","16","--tmpfs","/tmp:rw,noexec,nosuid,size=32m,mode=1777",
      "--mount","type=bind,src="+directory+",dst=/review/custom_components/kia_uvo,readonly",
      "--entrypoint","python",image,"-I","-B","-c",script],opts);
    if(result.trim()!=="loaded")throw new Error();
  } catch(e){blocked(e.status===42?"candidate_dependency_missing":"candidate_load_failed","candidate_load");}
  return "passed";
}
