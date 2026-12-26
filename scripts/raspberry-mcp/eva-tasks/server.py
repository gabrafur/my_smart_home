import sys,os,stat,json,subprocess,socket,struct,hashlib,fcntl,time,re,shutil,sqlite3,datetime
from pathlib import Path
D=Path(__file__).resolve().parent
sys.path.insert(0,str(D))
from peer import connect_peer
from task_store import BUSY,Store,fingerprint,need
L=Path('/var/lib/eva-task-ledger')
P='${EVA_PROJECT_ID}'
LEASE='persistent_revocable'
DAILY,SPACING=48,60
# Raised before anything is recorded or sent; the MCP route explains them to Eva.
BEFORE_INTENT=('created_task_reserved','result_requires_central_reconciliation','prior_task_requires_reconciliation','other_task_reserved',
 'duplicate_task_key','invalid_task_key','invalid_task_text')
def check(v):need(v,'scope_refused')
def policy():
 f=D/'policy.json'
 s=f.lstat()
 check(stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022)
 b=f.read_bytes();p=json.loads(b)
 check(p['uid']==1002 and p['project']==P)
 return p,hashlib.sha256(b).hexdigest()
def blocks(count=0,latest=None):
 p,_=policy();found=[]
 # Standing grant: no deadline. Eva's own revocation is in L; D holds the one only Root can undo.
 if not (p['enabled'] is True and p.get('lease')==LEASE and p.get('expires',0) is None and not os.path.lexists(L/'revoked') and not os.path.lexists(D/'revoked')):found.append('access_closed')
 if not (count<DAILY and (latest is None or time.time()-latest>=SPACING)):found.append('rate_limited')
 disk=shutil.disk_usage(L)
 mem=int(Path('/proc/meminfo').read_text().split('MemAvailable:')[1].split()[0])
 if not (mem>=2097152 and disk.free>=disk.total*.15 and os.getloadavg()[0]<os.cpu_count()*.85):found.append('resources_busy')
 return found
def admit(count=0,latest=None):
 found=blocks(count,latest)
 need(not found,found and found[0])

def admission(path):
 # Read only and without the lock: Eva's own requests refuse a busy one. Says what would be refused now; grants nothing.
 db=sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=1)
 try:
  db.execute('BEGIN');marks=','.join('?'*len(BUSY));now=time.time()
  count,oldest=db.execute('SELECT count(*),min(created) FROM sends WHERE created>?',(now-86400,)).fetchone()
  latest=db.execute('SELECT max(created) FROM sends').fetchone()[0]
  busy=[x[0] for t in ('tasks','sends') for x in db.execute('SELECT id FROM '+t+' WHERE state IN ('+marks+') ORDER BY id LIMIT 4',BUSY)]
  held=db.execute('SELECT id,state FROM tasks WHERE reconciled=0 ORDER BY id LIMIT 2').fetchall()
  sends=[x[0] for x in db.execute('SELECT id FROM sends WHERE reconciled=0 OR state IN ('+marks+') ORDER BY id LIMIT 4',BUSY)]
  results=db.execute('SELECT 1 FROM sends WHERE reconciled=0 LIMIT 1').fetchone()
 finally:db.close()
 create=blocks()
 if busy:create.append('prior_task_requires_reconciliation')
 if any(x[1]=='created' for x in held):create.append('created_task_reserved')
 if results:create.append('result_requires_central_reconciliation')
 send=blocks(count,latest)
 if sends:send.append('prior_send_requires_reconciliation')
 only=held[0][0] if len(held)==1 and held[0][1]=='created' else None
 if held and not only:send.append('other_task_reserved')
 free=[]
 if latest is not None:free.append(latest+SPACING)
 if count>=DAILY:free.append(oldest+86400)
 return dict(state='observed',source='eva_task_registry',observed_at=iso(now),
  create=dict(open=not create,blocked_by=create),send=dict(open=not send,blocked_by=send,only_for_task_id=only),
  sends_last_24h=count,daily_send_limit=DAILY,min_spacing_seconds=SPACING,next_send_at=iso(max(free)) if free and max(free)>now else None,
  pending_operation_ids=sorted(set(busy+sends+[x[0] for x in held])),grants_permission=False,automatic_retry=False,
  coverage=['codex_account_quota_and_thread_checked_only_at_request','interface_confirmation_still_applies'])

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

def invoke(q, routing=None):
 check(q['mode'] in ('create_preflight','create','send_preflight','send','observe','creation_probe'))
 if q['mode'] not in ('observe','creation_probe'):admit()
 p,h=policy()
 with connect_peer(p['peer']) as s:
  fd=s.fileno()
  proc=subprocess.run(['/usr/bin/node',str(D/'task_rpc.cjs')],env={'PATH':'/usr/bin:/bin','TASK_PEER_FD':str(fd),'TASK_POLICY_SHA256':h},pass_fds=(fd,),input=json.dumps(dict(request=q,routing=routing),ensure_ascii=False).encode(),capture_output=True,timeout=16)
  r=json.loads(proc.stdout)
  need(proc.returncode==0 and r['ok'] is True,'rpc_unconfirmed')
  return r['result']
def iso(value):
 return datetime.datetime.fromtimestamp(value,datetime.timezone.utc).isoformat(timespec='seconds') if type(value) in (int,float) else None
def reply(row):
 # task_rpc.cjs bounded and filtered the text before it was recorded. Here it must also belong to this exact
 # operation and turn. Ending, text and proof are separate facts: none of them stands for another.
 value=json.loads(row['result']);a=value.get('answer')
 out=dict(state='none',operation_id=row['id'],turn_id=row['turn'],result_hash=fingerprint(value),finished_at=iso(value.get('completed_at')),
  limits=dict(summary_chars=1200,next_step_chars=300,links_addresses_and_secrets='whole_reply_withheld'),untrusted_text=True,functional_recovery_proven=False)
 if row['state']!='completed':
  why=value.get('reason')
  return dict(out,reason=why if type(why)==str and re.fullmatch('[a-z_]{1,60}',why) else 'turn_ended_without_final_reply')
 if value.get('answer_withheld') is not False or type(a)!=dict:return dict(out,state='withheld',reason='format_or_privacy_filter')
 if value.get('turn_id')!=row['turn'] or a.get('operation_id')!=row['id'] or not all(type(a.get(k))==str and len(a[k])<=n for k,n in (('state',16),('summary',1200),('next_step',300))):
  return dict(out,state='withheld',reason='reply_not_bound_to_operation')
 return dict(out,state='available',task_state=a['state'],summary=a['summary'],next_step=a['next_step'])
def binding(db,tid):
 row=db._binding_row(tid)
 need(row and row['verified']==1 and row['verified_at'] and row['project_id']==P and row['project_name']=='Raspberry - Eva' and row['project_root']=='/home/codex/projetos/eva','receipt_required')
def missing(db,kind,op):
 other='creation' if kind=='turn' else 'turn'
 if db.row('tasks' if other=='creation' else 'sends',op):
  return dict(state='recorded_as_other_kind',requested_kind=kind,recorded_kind=other,operation_id=op,record_found=True,
   automatic_retry=False,next_step='ask_again_with_recorded_kind')
 # A registry without any task was lost or replaced: it proves nothing about this id.
 need(db.db.execute('select 1 from tasks limit 1').fetchone(),'registry_without_records')
 return dict(state='absent',kind=kind,operation_id=op,record_found=False,reason='no_record_in_current_registry',
  source='eva_task_registry',intent_recorded_before_dispatch=True,automatic_retry=False,
  coverage=['current_registry_only','retired_connector_records_not_consulted','earlier_sends_of_adopted_tasks_not_imported','restored_older_copy_not_detected'],
  next_step='absence_here_is_not_permission_to_send')
def dispatch(db,msg):
 check(type(msg)==dict and set(msg)=={'name','arguments'} and msg['name'].startswith('codex_task_'))
 a=msg['name'][11:];q=dict(msg['arguments']);check(q.pop('host')=='raspberry')
 op=q.get('operation_id')
 if a=='list':
  check(set(q)=={'cursor','page_size'} and type(q['page_size'])==int and 1<=q['page_size']<=16)
  c=q['cursor'];check(c is None or re.fullmatch('[a-f0-9]{32}',c))
  rows=db.db.execute('select id,task_key,state from tasks where id>? order by id limit ?',(c or '',q['page_size']+1)).fetchall()
  items=[]
  for t in rows[:q['page_size']]:
   items.append(dict(task_id=t[0],task_key=t[1],state=t[2],can_accept_input=False,resume_reason='fresh_preflight_required' if t[2]=='created' else 'receipt_required'))
  return dict(items=items,next_cursor=items[-1]['task_id'] if len(rows)>len(items) else None,scope='eva_verified_only')
 check(type(op)==str and re.fullmatch('[a-f0-9]{32}',op))
 if a=='create':
  check(not db.row('sends',op) and q['task_key'].startswith('eva-workspace-'))
  row=db.create(q,routed(db,op,q['objective']+' '+q['acceptance']),admit)
 elif a=='send':
  check(not db.row('tasks',op) and re.fullmatch('[a-f0-9]{32}',q['task_id']))
  binding(db,q['task_id'])
  row=db.send(q,routed(db,q['task_id']),admit,admit,allow_workspace=False)
 elif a=='status':
  check(set(q)=={'kind','operation_id'} and q['kind'] in ('creation','turn'))
  if not db.row('tasks' if q['kind']=='creation' else 'sends',op):return missing(db,q['kind'],op)
  row=db.row('tasks',op) if q['kind']=='creation' else db.observe(op,invoke)
  if q['kind']=='creation' and row['state']=='create_unknown' and row.get('thread') and db.db.execute("SELECT 1 FROM audit WHERE id=? AND state='verified_start_profile_and_project'",(op,)).fetchone():
   row=db.observe_creation(op,invoke)
 elif a=='reconcile':
  check(set(q)=={'result_hash','operation_id'} and re.fullmatch('[a-f0-9]{64}',q['result_hash']))
  return db.reconcile(op,q['result_hash'])
 else:raise ValueError('scope_refused')
 ans={k:row[k] for k in ['state','turn','reconciled','central_checkpoint','duplicate'] if k in row}
 ans.update(operation_id=op,automatic_retry=False)
 if row['state'] in ('create_intent','create_unknown','send_intent','send_unknown','outcome_unknown'):
  ans.update(reconciliation_required=True,dispatch_proven=False,next_step='inspect_same_operation_without_replay')
 if 'task_key' not in row and row['state'] in ('completed','failed','interrupted','not_dispatched') and row.get('result'):ans['reply']=reply(row)
 if 'task_key' in row:
  ans['task_id']=op
  route=route_for(db,op)
  if route:
   ans['requested_profile']=route
   ans['start_profile_verified']=bool(db.db.execute("SELECT 1 FROM audit WHERE id=? AND state='start_route_verified'",(op,)).fetchone())
  if row['state']=='created':
   binding(db,op);ans.update(project_id=P,project_name='Raspberry - Eva',project_binding_verified=True,created_by='eva',thread_id=row['thread'])
 return ans
def handle(q):
 check(os.getuid()==1002 and stat.S_IMODE(L.lstat().st_mode)==0o700 and L.lstat().st_uid==1002 and not L.is_symlink())
 if q==dict(name='codex_task_revoke',arguments={'host':'raspberry'}):
  fd=os.open(L/'revoked',os.O_CREAT|os.O_NOFOLLOW|os.O_WRONLY,0o600);os.fsync(fd);os.close(fd)
  fd=os.open(L,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
  return {'revoked':True}
 if q==dict(name='codex_task_admission',arguments={'host':'raspberry'}):
  need((L/'tasks.sqlite').lstat().st_size>0,'registry_unavailable')
  return admission(L/'tasks.sqlite')
 with (L/'lock').open('a') as l:
  fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
  path=L/'tasks.sqlite'
  # A question never creates the registry: a lost file must stay visible as an error.
  if q.get('name')=='codex_task_status':need(path.lstat().st_size>0,'registry_unavailable')
  fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
  s=os.fstat(fd);os.close(fd)
  check(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==1002 and not s.st_mode&0o077)
  db=Store(path)
  try:return dispatch(db,q)
  finally:db.close()
if __name__=='__main__':
 os.umask(0o077)
 try:
  sock=socket.socket(fileno=os.dup(0));sock.settimeout(5)
  check(struct.unpack('3i',sock.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[1:]==(985,985))
  b=sock.makefile('rb').readline(32769);check(len(b)<=32768 and b.endswith(b'\n'))
  result=dict(ok=True,result=handle(json.loads(b)))
 except Exception as e:
  result=dict(ok=False,error=str(e) if str(e) in ('rate_limited','access_closed','resources_busy','receipt_required','scope_refused','unknown_operation','prior_send_requires_reconciliation','operation_id_conflict',*BEFORE_INTENT) else 'unconfirmed_check_same_operation')
 print(json.dumps(result,separators=(',',':')),flush=True)
