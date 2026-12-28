import {auditMoni} from "./moni-candidate-ci.mjs";
import {execFileSync} from "node:child_process";
import os from "node:os";
import path from "node:path";

import {test} from "node:test";
import assert from "node:assert/strict";
import {allowedKia,newest,verifyAlexa} from "./ha-candidate-ci.mjs";
import fs from "node:fs";

test("only newer numbered releases or exact worker refs are candidates",()=>{
  const ref=name=>"a".repeat(40)+"\trefs/"+name;
  const refs=["tags/v5.9.0","tags/v5.10.0","tags/v6.1.1-beta","heads/codex/kia-uvo-4.4.0-20261228t060328z",
    "heads/codex/kia-uvo-4.4.0-20261228t060327z","heads/codex/kia-uvo-9.9.9-bad"].map(ref).join("\n");
  assert.equal(newest("alexa",refs,"v5.8.1").target,"v5.10.0");
  assert.equal(newest("kia",refs,"v4.3.0").stamp,"20261228t060328z");
  assert.equal(newest("kia",refs,"v4.4.0"),undefined);
  assert.equal(newest("alexa",refs,"v5.10.0"),undefined);
});
test("candidate scope excludes administrative files and hidden paths",()=>{
  const files="scripts/kia-uvo-upstream.json\0homeassistant/custom_components/kia_uvo/manifest.json\0";
  allowedKia(files);
  for(const extra of ["scripts/other.mjs",".github/workflows/x.yml","homeassistant/custom_components/kia_uvo/../a"])
    assert.throws(()=>allowedKia(files+extra));
  assert.throws(()=>allowedKia(""));
});
test("public CI has no write, deployment, cache or secret channel",()=>{
  const text=fs.readFileSync(new URL("../.github/workflows/home-assistant-candidates.yml",import.meta.url),"utf8");
  assert.match(text,/contents: read/);
  assert.match(text,/persist-credentials: false/);
  assert.match(text,/make validate-public/);
  for (const required of ["00 5 * * *","37 6 * * *","test-daily-host-update-flow.mjs",
    "test-firmware-auto-update.mjs","zigbee-firmware-maintenance.test.mjs","moni-candidate-ci.mjs",
    "integration-repository.test.mjs"]) assert(text.includes(required), required);
  assert.doesNotMatch(text,/secrets\.|: write|git push|cache:|self-hosted/);
});

test("Alexa rejects any privacy or memory finding before staging",()=>{
  const c={metadata:{base_version:"v1.0.0"},targetRef:{version:"v1.0.1",commit:"a".repeat(40)}};
  assert.throws(()=>verifyAlexa(c,()=>["finding"]),/privacy review/);
  assert.throws(()=>verifyAlexa(c,()=>[],()=>({errors:["finding"]})),/memory review/);
  const result=verifyAlexa(c,()=>[],(_,metadata)=>{
    assert.equal(metadata.base_version,c.targetRef.version);
    assert.equal(metadata.base_commit,c.targetRef.commit);
    return {errors:[]};
  });
  assert.equal(result.base_version,"v1.0.1");
});

test("Moni checks immutable identity, dependencies, source syntax and regular files without running code", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"moni-fixture-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const git = (...args) => execFileSync("git", args, {cwd:dir,encoding:"utf8"}).trim();
  git("init","-q");
  const root = path.join(dir,"custom_components/moni_mobile");
  fs.mkdirSync(path.join(root,"brand"),{recursive:true});
  const write = (file,data) => fs.writeFileSync(path.join(root,file),data);
  for(const file of ["__init__.py","alarm_control_panel.py","client.py","const.py"]) write(file,"raise RuntimeError()");
  const density = "2x";
  for(const file of ["brand/icon.png",`brand/icon@${density}.png`]) write(file,"");
  const manifest = {domain:"moni_mobile",version:"0.1.2",requirements:["pycryptodome==3.23.0"],
    documentation:"https://github.com/gabrafur/moni_mobile_home_assistant"};
  function save() {
    write("manifest.json",JSON.stringify(manifest));
    git("add","custom_components");
    git("-c","user.name=Test","-c","user.email=test@example.invalid","-c","commit.gpgsign=false","commit","-qm","test: build a synthetic release");
    git("tag","-f","v0.1.2");
    return git("rev-parse","HEAD");
  }
  const original=save();
  assert.equal(auditMoni(dir,"v0.1.2",original).tag,"v0.1.2");
  manifest.requirements.push("other");
  const changed=save();
  assert.throws(()=>auditMoni(dir,"v0.1.2",original));
  assert.throws(()=>auditMoni(dir,"v0.1.2",changed));
  manifest.requirements.pop();
  write("client.py","if");
  const invalid=save();
  assert.throws(()=>auditMoni(dir,"v0.1.2",invalid));
  write("client.py","pass");
  fs.symlinkSync("client.py",path.join(root,"unexpected"));
  const linked=save();
  assert.throws(()=>auditMoni(dir,"v0.1.2",linked));
});
