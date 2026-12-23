"""Build unprivileged release inputs from a reviewed offline export. Never install."""
import hashlib
from pathlib import Path
import sys

BASE = {
    'server.py': 'e463afa6c5b436a32d87d06ff80c65de8d9d5bca6b491e800eb9b5c594a0ad36',
    'task_rpc.cjs': 'f5d360e5845169e134c39a4334be828eb1b81aa2032dc7126b117200dcc25bc0',
}


def replace(source, old, new):
    if source.count(old) != 1:
        raise ValueError('release_anchor_changed')
    return source.replace(old, new)


def server(source):
    source = replace(source, 'def invoke(q):', '''
def route_for(db, op):
 row=db.db.execute("SELECT state FROM audit WHERE id=? AND state LIKE 'routing:%' ORDER BY seq LIMIT 1",(op,)).fetchone()
 return json.loads(row[0][8:]) if row else None

def routed(db, op, objective=None):
 route=route_for(db,op)
 def call(q):
  nonlocal route
  if q['mode']=='create_preflight':
   result=invoke(q,{'objective':objective})
   route=result['route']
   return result
  if q['mode']=='create':
   check(route is not None)
   db.audit(op,'routing:'+json.dumps(route,separators=(',',':')))
  result=invoke(q,{'pin':route})
  if q['mode']=='create' and result.get('route_verified') is True:
   db.audit(op,'start_route_verified')
  return result
 return call

def invoke(q, routing=None):''')
    source = replace(source, "input=json.dumps(q,", "input=json.dumps(dict(request=q,routing=routing),")
    source = replace(source, 'db.create(q,invoke,admit)', "db.create(q,routed(db,op,q['objective']+' '+q['acceptance']),admit)")
    source = replace(source, 'db.send(q,invoke,admit,admit,', "db.send(q,routed(db,q['task_id']),admit,admit,")
    return replace(source, "ans['task_id']=op", """ans['task_id']=op
  route=route_for(db,op)
  if route:
   ans['requested_profile']=route
   ans['start_profile_verified']=bool(db.db.execute("SELECT 1 FROM audit WHERE id=? AND state='start_route_verified'",(op,)).fetchone())""")


def executor(source):
    source = replace(source, 'function validate(q){', """const routing=require('./model-routing.js');
let context;
async function resolveRoute(rpc, decision){
 const page=await rpc('model/list',{limit:100,includeHidden:false});
 need(!page.nextCursor,'thread_profile_unconfirmed');
 const models=routing.catalog(page.data);
 return routing.select(models,decision);
}
function validate(q){""")
    source = replace(source, 'const q=JSON.parse(input);validate(q);',
                     'const frame=JSON.parse(input),q=frame.request;context=frame.routing;validate(q);')
    source = replace(source, "'initialize','account/read'", "'initialize','model/list','account/read'")
    source = replace(source, "await quota(rpc);return {included_quota_confirmed:true,project_binding_verified:true};",
                     """await quota(rpc);
  const route=await resolveRoute(rpc,routing.assess(context.objective));
  return {included_quota_confirmed:true,project_binding_verified:true,route};""")
    source = replace(source, 'No model, shell, root or caller-controlled config.',
                     'Only the internal catalog decision may override model and effort.')
    source = replace(source, "const r=await rpc('thread/start',{...profileParams(selectedProfile(q)),",
                     """const route=context.pin;
  const r=await rpc('thread/start',{...routing.parameters(profileParams(selectedProfile(q)),route),""")
    source = replace(source, 'const id=r.thread.id,profile=verifiedProfile',
                     """const matched=r.model===route.model&&r.reasoningEffort===route.effort;
  const id=r.thread.id,profile=verifiedProfile""")
    source = replace(source, 'const receipt={thread_id:id,fixed_profile_verified:profile,',
                     'const receipt={thread_id:id,route_verified:matched,fixed_profile_verified:profile,')
    source = replace(source, '...profileParams(admin)});',
                     '...(resumeChecks?.params??profileParams(admin))});')
    source = replace(source, 'if(resumeChecks)await resumeChecks.after();',
                     'if(resumeChecks)await resumeChecks.after(r);')
    source = replace(source, 'const profile=selectedProfile(q);', '''const profile=selectedProfile(q);
 let turnProfile;''')
    source = replace(source, '''before:verifyAdmission,
    after:async()=>need(await registeredAccount(rpc)===account,'registered_account_changed'),''',
                     """params:context.pin?routing.parameters(profileParams(profile),context.pin):profileParams(profile),
    before:verifyAdmission,
    after:async r=>{
     need(await registeredAccount(rpc)===account,'registered_account_changed');
     // Pre-release threads keep their own resumed profile. Never reclassify them.
     if(context.pin)routing.confirmProfile(r,context.pin);
     need(typeof r.model==='string'&&r.model&&(r.reasoningEffort==null||typeof r.reasoningEffort==='string'),'thread_profile_unconfirmed');
     turnProfile={model:r.model,effort:r.reasoningEffort??undefined};
    },""")
    return replace(source, "const r=await rpc('turn/start',{threadId:q.thread_id,",
                   """need(turnProfile,'thread_profile_unconfirmed');
 const r=await rpc('turn/start',{...turnProfile,threadId:q.thread_id,""")


def build(base, output):
    files = {name: (base / name).read_bytes() for name in BASE}
    if any(hashlib.sha256(files[name]).hexdigest() != digest for name, digest in BASE.items()):
        raise ValueError('baseline_changed')
    output.mkdir(mode=0o700)
    for name, transform in [('server.py', server), ('task_rpc.cjs', executor)]:
        (output / name).write_text(transform(files[name].decode()))
    module = Path(__file__).resolve().parents[3] / 'ia-bridge/model-routing.js'
    (output / module.name).write_bytes(module.read_bytes())


if __name__ == '__main__':
    build(*map(Path, sys.argv[1:]))
