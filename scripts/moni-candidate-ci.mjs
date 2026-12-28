// Inspect public Git objects only. Never load alarm code or contact a device.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {newest} from "./ha-candidate-ci.mjs";

const source = "https://github.com/gabrafur/moni_mobile_home_assistant";
const root = "custom_components/moni_mobile";
const density = "2x";
const expected = ["__init__.py", "alarm_control_panel.py", "brand/icon.png", `brand/icon@${density}.png`,
  "client.py", "const.py", "manifest.json"];

export function auditMoni(directory, tag, object) {
  assert.match(tag, /^v\d{1,6}\.\d{1,6}\.\d{1,6}$/);
  assert.match(object, /^[a-f0-9]{40}$/);
  const git = (...args) => execFileSync("git", args, {cwd:directory, timeout:30000, maxBuffer:1048576});
  assert.equal(git("rev-parse", "refs/tags/"+tag).toString().trim(), object);
  const tree = git("rev-parse", object+"^{commit}:"+root).toString().trim();
  const files = git("ls-tree","-rz",tree).toString().split("\0").filter(Boolean);
  assert.deepEqual(files.map(row => {
    assert.match(row, /^100644 blob [a-f0-9]{40}\t/);
    return row.split("\t").slice(1).join("\t");
  }), expected);
  const read = file => git("cat-file","blob",tree+":"+file);
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.domain, "moni_mobile");
  assert.equal(manifest.documentation, source);
  assert.equal(manifest.version, tag.slice(1));
  assert.deepEqual(manifest.requirements, ["pycryptodome==3.23.0"]);
  for (const file of expected.filter(name => name.endsWith(".py"))) {
    execFileSync("python3", ["-I","-B","-c","import sys; compile(sys.stdin.buffer.read(), '<candidate>', 'exec')"],
      {input:read(file), timeout:5000, stdio:["pipe","ignore","ignore"]});
  }
  return {tag, object, tree};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const refs = execFileSync("git", ["ls-remote","--tags","--refs",source+".git","v*"],
    {encoding:"utf8",timeout:30000});
  const release = newest("moni",refs,"v0.0.0");
  assert(release, "No numbered Moni release");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"moni-check-"));
  try {
    execFileSync("git",["clone","--quiet","--no-checkout","--depth","1","--branch",release.target,source+".git",dir],
      {timeout:60000});
    const {tag,object,tree} = auditMoni(dir, release.target, release.sha);
    const line = "Moni Mobile static checks only · "+tag+" · "+object+" · "+tree;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,line+"\n");
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
