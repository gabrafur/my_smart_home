// Receipts for the existing maintenance producers. Never infer a restart from time alone.
import fs from "node:fs";
import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {fileURLToPath} from "node:url";

const dir=fileURLToPath(new URL("../.local-state/maintenance-evidence/",import.meta.url));
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function beginWindow(reason,services,seconds,{directory=dir,now=Date.now(),request=process.env.DAILY_OPERATION_ID}={}) {
  if(!Array.isArray(services)||!services.length||!services.every(s=>/^[a-z0-9_-]+$/.test(s))||
    !Number.isSafeInteger(seconds)||seconds<1||!/^[a-z0-9_-]+$/.test(reason)) throw new Error("invalid_maintenance_plan");
  const id=randomUUID();
  const plan={id,request_id:request||id,reason,services:[...new Set(services)].sort(),start:now,end:now+seconds*1000};
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(directory,id+".plan"),JSON.stringify(plan),{flag:"wx",mode:0o600,flush:true});
  return {plan,directory};
}

export function verdict(plan,receipt,now=Date.now()) {
  if(!plan || !receipt || receipt.id!==plan.id || receipt.plan_sha256!==hash(plan) ||
     receipt.request_id!==plan.request_id) return "missing_link";
  if(!Number.isFinite(receipt.finished) || receipt.finished<plan.start || receipt.finished>now ||
     receipt.finished>plan.end) return "outside_window";
  if(!plan.services.every(s=>receipt.returned?.[s]===true)) return "return_unconfirmed";
  return "verified";
}

export function finishWindow({plan,directory},returned,now=Date.now()) {
  const persisted=JSON.parse(fs.readFileSync(path.join(directory,plan.id+".plan"),"utf8"));
  const receipt={id:plan.id,request_id:plan.request_id,plan_sha256:hash(plan),finished:now,returned};
  const state=verdict(persisted,receipt,now);
  fs.writeFileSync(path.join(directory,plan.id+".receipt"),JSON.stringify({...receipt,state}),
    {flag:"wx",mode:0o600,flush:true});
  if(state!=="verified")throw new Error("maintenance_"+state);
  return receipt;
}
