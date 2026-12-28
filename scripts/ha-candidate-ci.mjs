// Public, disposable GitHub runner only. No device, credential or deployment path.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import {pathToFileURL} from "node:url";
import {prepareCandidate} from "./kia-uvo-safe-update.mjs";
import {prepareUpdate, checkCandidatePrivacy, checkCandidateMemory} from "./alexa-media-safe-update.mjs";

const git = (...args) => execFileSync("git", args, {encoding:"utf8", timeout:60000}).trim();
const version = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
function compare(a,b) {
  assert(version.test(a) && version.test(b));
  const parts = v => v.slice(1).split(".").map(Number);
  const x = parts(a), y = parts(b);
  return x[0]-y[0] || x[1]-y[1] || x[2]-y[2];
}

export function newest(kind, refs, installed) {
  const pattern = kind === "kia" ?
    /^([a-f0-9]{40})\trefs\/heads\/codex\/kia-uvo-(\d+\.\d+\.\d+)-(\d{8}t\d{6}z)$/ :
    /^([a-f0-9]{40})\trefs\/tags\/v(\d+\.\d+\.\d+)$/;
  return refs.split("\n").map(line => pattern.exec(line)).filter(Boolean)
    .map(([,sha,v,stamp]) => ({sha, target:"v"+v, stamp:stamp || ""}))
    .filter(row => version.test(row.target) && compare(row.target,installed)>0)
    .sort((a,b) => compare(b.target,a.target) || b.stamp.localeCompare(a.stamp))[0];
}

export function allowedKia(files) {
  const list = files.split("\0").filter(Boolean);
  assert(list.includes("scripts/kia-uvo-upstream.json"));
  assert(list.includes("homeassistant/custom_components/kia_uvo/manifest.json"));
  assert(list.every(file => file === "scripts/kia-uvo-upstream.json" ||
    /^homeassistant\/custom_components\/kia_uvo\/[\w.-]+(?:\/[\w.-]+)*$/.test(file) &&
    !file.split("/").some(segment => segment.startsWith("."))));
}

export function verifyAlexa(candidate, privacy=checkCandidatePrivacy, memory=checkCandidateMemory) {
  const record={...candidate.metadata,base_version:candidate.targetRef.version,base_commit:candidate.targetRef.commit,
    base_tag_object:candidate.targetRef.tag_object,license_sha256:candidate.targetLicenseHash};
  assert.equal(privacy(candidate.mergedRoot).length,0,"candidate privacy review required");
  assert.equal(memory(candidate.mergedRoot,record).errors.length,0,"candidate memory review required");
  return record;
}

async function stage(kind) {
  assert(["kia","alexa"].includes(kind));
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.GITHUB_REPOSITORY,"gabrafur/my_smart_home");
  assert.equal(git("status","--porcelain"),"");
  const base=git("rev-parse","HEAD");
  assert.equal(base,git("rev-parse","origin/main"));
  const kia=kind==="kia";
  const dir="homeassistant/custom_components/"+(kia?"kia_uvo":"alexa_media");
  const metadata=kia?"scripts/kia-uvo-upstream.json":"scripts/alexa-media-upstream.json";
  const installed=JSON.parse(fs.readFileSync(metadata)).base_version;
  const refs=kia ? git("ls-remote","--heads","origin","codex/kia-uvo-*") :
    git("ls-remote","--tags","--refs","https://github.com/alandtse/alexa_media_player.git","v*");
  const row=newest(kind,refs,installed);
  if (!row) {
    console.log("No newer public candidate for",kind,installed);
    return;
  }
  const {sha,target,stamp}=row;
  if (kia) {
    const ref="refs/heads/codex/kia-uvo-"+target.slice(1)+"-"+stamp;
    git("fetch","--no-tags","origin",ref);
    assert.equal(git("rev-parse","FETCH_HEAD"),sha);
    const parents=git("show","-s","--format=%P",sha);
    assert.match(parents,/^[a-f0-9]{40}$/);
    git("merge-base","--is-ancestor",parents,base);
    git("diff","--exit-code",parents,base,"--",dir,metadata);
    allowedKia(git("diff","--name-only","--no-renames","-z",parents,sha));
    assert(git("ls-tree","-r",sha,"--",dir,metadata).split("\n").every(line=>line.startsWith("100644 blob ")));
    git("restore","--source="+sha,"--staged","--worktree","--",dir,metadata);
    const record=JSON.parse(fs.readFileSync(metadata));
    const tag="refs/tags/"+target;
    const tags=git("ls-remote","--tags","https://github.com/Hyundai-Kia-Connect/kia_uvo.git",tag,tag+"^{}");
    assert.equal(tags.split("\n").at(-1).split("\t")[0],record.base_commit);
    const candidate=prepareCandidate(target,process.cwd());
    fs.rmSync(candidate.workspace,{recursive:true});
  } else {
    const candidate=await prepareUpdate(target);
    try {
      assert.equal(candidate.targetRef.tag_object || candidate.targetRef.commit,sha);
      assert.notEqual(candidate.patch.state,"conflict");
      const record=verifyAlexa(candidate);
      fs.rmSync(dir,{recursive:true});
      fs.cpSync(candidate.mergedRoot,dir,{recursive:true,filter:file=>!file.endsWith("__pycache__")});
      fs.writeFileSync(metadata,JSON.stringify(record,null,2)+"\n");
      git("add","--",dir,metadata);
    } finally {
      fs.rmSync(candidate.workspace,{recursive:true});
    }
  }
  git("diff","--cached","--check");
  const tree=git("write-tree");
  console.log({base,kind,sha,target,tree});
  fs.appendFileSync(process.env.GITHUB_OUTPUT,"tree="+tree+"\n");
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    "Public candidate only: "+kind+" "+target+" · source "+sha+" · main "+base+" · tree "+tree+"\n");
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await stage(process.argv[2]);
