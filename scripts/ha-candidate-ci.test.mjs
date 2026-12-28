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
