"""Read-only scoped inventory. Never enumerate the daemon's private global history."""
import base64
from contextlib import contextmanager
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time

from task_store import resume_projection

REFERENCES = {
 '${AUTHORIZED_THREAD_ID_1}': 'principal',
 '${AUTHORIZED_THREAD_ID_2}': 'backup',
 '${AUTHORIZED_THREAD_ID_3}': 'coordenacao_meta',
}
UUID = re.compile(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}')
OP = re.compile(r'[a-f0-9]{32}')
MAX_TASKS = 128
MAX_WORKSPACE_REFERENCES = 64

def need(ok,why):
    if not ok: raise ValueError(why)

def valid_time(value, now):
    return type(value) in (int,float) and math.isfinite(value) and 0 <= value <= now+5

def iso(value):
    return datetime.datetime.fromtimestamp(value,datetime.timezone.utc).isoformat() if value is not None else None

def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def validate(args):
    need(isinstance(args,dict) and set(args)=={'host','page_size','cursor'} and args['host']=='raspberry','invalid_list_parameters')
    need(type(args['page_size']) is int and 1<=args['page_size']<=16,'invalid_list_page_size')
    need(args['cursor'] is None or isinstance(args['cursor'],str) and 1<=len(args['cursor'])<=512,'invalid_list_cursor')

@contextmanager
def registry_snapshot(path, tasks):
    tasks.read(path,1001,0o600,1048576)
    need(not any(os.path.lexists(str(path)+suffix) for suffix in ('-wal','-journal')),
         'database_journal_requires_reconciliation')
    db=sqlite3.connect('file:'+str(path)+'?mode=ro&immutable=1',uri=True,timeout=2)
    db.row_factory=sqlite3.Row
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        yield db
    finally:
        db.close()

def read_database(path,tasks,queries,incident_tasks=False):
    with registry_snapshot(path, tasks) as db:
        result=[list(map(dict,db.execute(sql))) for sql in queries]
        if incident_tasks:
            from task_store import incident_task_projection, read_project_binding, pending_send_reason
            result.append({row['id']:incident_task_projection(db,row['id']) for row in result[0][:MAX_TASKS]})
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for row in result[0][:MAX_TASKS]:
                binding = read_project_binding(db, row['id']) if 'creation_results' in tables else None
                row['pending_send_reason'] = pending_send_reason(db, row['id'])
                row['binding_verified'] = bool(binding and binding['verified'] == 1)
                row['broad_enrolled'] = ('profile_transitions' in tables and db.execute(
                    "SELECT 1 FROM profile_transitions WHERE operation=? AND mode='create' LIMIT 1",
                    (row['id'],)).fetchone() is not None)
        return result

def find_incident(args, tasks):
    from task_store import HISTORY_RESULT, history_read, incident_decode, incident_task_projection

    object_id, revision = args['object_id'], args['revision']
    task_id, operation_id = object_id[:32], revision[-32:]
    result = {
        'state': 'absent', 'reason': 'no_recorded_binding_for_revision',
        'source': 'task_control_retained_receipts', 'project': '/mnt/data/docker',
        'object_id': object_id, 'revision': revision, 'operation_id': None,
        'task_id': None, 'thread_id': None, 'collection_error': None,
        'coverage': ['exact_authenticated_binding_in_adapter_registry', 'includes_retained_archive',
                     'unregistered_or_unlinked_threads_outside_lookup'],
        'new_task_authorized': False, 'automatic_retry': False,
    }
    with registry_snapshot(tasks.STATE / 'jobs.sqlite3', tasks) as db:
        task = db.execute('SELECT thread FROM tasks WHERE id=?', (task_id,)).fetchone()
        send = db.execute('SELECT task,state,result FROM sends WHERE id=?', (operation_id,)).fetchone()
        binding = None
        if send is not None and send['task'] == task_id:
            records = db.execute(
                "SELECT state FROM audit WHERE id=? AND state LIKE 'incident_binding_v1:%' LIMIT 2",
                (operation_id,)).fetchall()
            need(len(records) <= 1, 'incident_binding_conflict')
            if records:
                binding = incident_decode(records[0]['state'], operation_id, send['state'])
            elif send['result'] == HISTORY_RESULT:
                archived = history_read(db, 'sends', operation_id)
                need(archived is not None, 'history_snapshot_missing')
                binding = archived['incident_binding']
        if binding and (binding.get('object_id'), binding.get('revision')) == (object_id, revision):
            need(binding.get('operation_id') == operation_id and task is not None, 'incident_binding_conflict')
            thread_id = task['thread']
            need(isinstance(thread_id, str) and UUID.fullmatch(thread_id), 'invalid_registry_identity')
            return {**result, 'state': 'found', 'reason': 'exact_incident_binding',
                    'task_id': task_id, 'thread_id': thread_id, 'operation_id': operation_id,
                    'send_state': binding['send_state']}
        if task is not None:
            prior = incident_task_projection(db, task_id)
            if prior['state'] == 'unknown':
                return {**result, 'state': 'unknown', 'reason': 'candidate_binding_unconfirmed'}
            if prior['object_id'] == object_id:
                thread_id = task['thread']
                need(isinstance(thread_id, str) and UUID.fullmatch(thread_id), 'invalid_registry_identity')
                return {**result, 'state': 'related', 'reason': 'same_object_other_revision',
                        'task_id': task_id, 'thread_id': thread_id}
        return result

def registry(tasks,now):
    rows={key:{'thread_id':key,'safe_title':title,'title_source':'fixed_reference_alias',
               'origin':'existing_reference','task_id':None,'task_key':None,
               'creation_operation_id':None,'adapter_creation_state':None,
               'created_at':None,'registry_updated_at':None,'operations':[]}
          for key,title in REFERENCES.items()}
    errors=[];truncated=False
    try:
        creations,sends,bindings=read_database(tasks.STATE/'jobs.sqlite3',tasks,[
          "SELECT id,task_key,thread,state,created,updated,reconciled FROM tasks WHERE state!='archived' ORDER BY created DESC,id DESC LIMIT 129",
          "SELECT id,task,state,turn,created,updated,result,reconciled FROM sends WHERE (result IS NULL OR result!='{\"history_archive\":true}') ORDER BY updated DESC,id DESC LIMIT 1025"],incident_tasks=True)
        truncated=len(creations)>MAX_TASKS or len(sends)>1024
        for task in creations[:MAX_TASKS]:
            identifier=task['thread']
            if not isinstance(identifier,str) or not UUID.fullmatch(identifier):continue
            need(OP.fullmatch(task['id']) is not None,'invalid_registry_identity')
            rows[identifier]={'thread_id':identifier,'safe_title':'raspberry-task-'+task['id'],
              'title_source':'adapter_operation_alias_not_daemon_title','origin':'adapter_created',
              'task_id':task['id'],'task_key':task['task_key'],
              'incident_binding':bindings[task['id']],
              'pending_send_reason':task['pending_send_reason'],
              'binding_verified':task['binding_verified'],'broad_enrolled':task['broad_enrolled'],
              'creation_operation_id':task['id'],'adapter_creation_state':task['state'],
              'task_reconciled':bool(task['reconciled']),
              'created_at':task['created'] if valid_time(task['created'],now) else None,
              'registry_updated_at':task['updated'] if valid_time(task['updated'],now) else None,
              'operations':[]}
        by_task={v['task_id']:v for v in rows.values() if v['task_id']}
        for send in sends[:1024]:
            if send['task'] in by_task:
                by_task[send['task']]['operations'].append(send)
            elif isinstance(send['task'],str) and send['task'].startswith('workspace:'):
                identifier=send['task'][len('workspace:'):]
                need(UUID.fullmatch(identifier) is not None and OP.fullmatch(send['id']) is not None,
                     'invalid_workspace_reference_identity')
                value=json.loads(send['result']) if isinstance(send.get('result'),str) else None
                need(isinstance(value,dict) and value.get('route')=='workspace_thread_communication'
                     and value.get('target_thread_id')==identifier,'invalid_workspace_reference_receipt')
                if identifier not in rows:
                    need(sum(r.get('origin')=='workspace_reference' for r in rows.values())<MAX_WORKSPACE_REFERENCES,
                         'workspace_reference_capacity')
                    rows[identifier]={'thread_id':identifier,'safe_title':'workspace-thread-'+digest(identifier)[:16],
                        'title_source':'opaque_workspace_reference_not_daemon_title','origin':'workspace_reference',
                        'task_id':identifier.replace('-',''),'task_key':None,
                        'creation_operation_id':None,'adapter_creation_state':None,
                        'created_at':None,'registry_updated_at':None,'operations':[]}
                rows[identifier]['workspace_message_reference']=True
                rows[identifier]['workspace_communication_task_id']=identifier.replace('-','')
                rows[identifier]['operations'].append(send)
    except (OSError,ValueError,sqlite3.Error):errors.append('adapter_registry_collection_failed')
    try:
        (legacy,)=read_database(tasks.LEGACY_DB,tasks,[
         'SELECT id,thread,state,turn,created,updated,result FROM jobs ORDER BY updated DESC,id DESC LIMIT 65'])
        truncated=truncated or len(legacy)>64
        for send in legacy[:64]:
            if send['thread'] in rows:rows[send['thread']]['operations'].append(send)
    except (OSError,ValueError,sqlite3.Error):errors.append('legacy_registry_collection_failed')
    return list(rows.values()),errors,truncated

def project(raw,observation,now):
    ops=sorted(raw['operations'],key=lambda op:(op['updated'],op['id']),reverse=True)
    def is_workspace(op):return isinstance(op.get('task'),str)and op['task'].startswith('workspace:')
    executed=[op for op in ops if not is_workspace(op)and op['turn'] and op['state'] in ('inProgress','completed','failed','interrupted')]
    latest=ops[0] if ops else None;execution=executed[0] if executed else None
    message=next((op for op in ops if is_workspace(op)),None);communication=None
    if message:
        try:
            receipt=json.loads(message['result'])if isinstance(message.get('result'),str)else{}
            unreconciled_ops=[op['id'] for op in ops if is_workspace(op) and not op.get('reconciled')]
            followup_turn=(message['turn'] if message['state'] in ('accepted','inProgress')
                and not message.get('reconciled') and receipt.get('assistant_acknowledged') is True
                and receipt.get('input_accepted') is True and isinstance(message.get('turn'),str) else None)
            reply_meta=receipt.get('agent_reply') if isinstance(receipt.get('agent_reply'),dict) else {}
            receipt_hash=(hashlib.sha256(json.dumps(receipt,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
                if isinstance(message.get('result'),str) else None)
            communication={'operation_id':message['id'],'state':message['state'],
                'reconciled':bool(message.get('reconciled')),
                'central_reconciliation_required':bool(message['state'] in ('completed','failed','interrupted','not_dispatched') and not message.get('reconciled')),
                'result_hash':receipt_hash,
                'reply_text_available':bool(reply_meta.get('state')=='observed' and isinstance(reply_meta.get('text'),str) and reply_meta.get('text')),
                'unreconciled_operation_ids':unreconciled_ops,
                'followup_expected_turn_id':followup_turn,
                'delivery_mode':receipt.get('delivery_mode'),'input_accepted':receipt.get('input_accepted'),
                'assistant_acknowledged':receipt.get('assistant_acknowledged'),
                'receiver_turn_completed':message['state']=='completed',
                'receiver_goal_completion_verified':False,'household_execution_proven':False}
        except(ValueError,TypeError):communication={'operation_id':message['id'],'state':'unknown'}
    error=observation.get('collection_error') if isinstance(observation,dict) else 'daemon_metadata_unconfirmed'
    status=observation.get('status') if isinstance(observation,dict) else 'unknown'
    if status not in ('idle','notLoaded','active','systemError'):status='unknown'
    def operation_time(op):
        try:
            result=json.loads(op['result']) if isinstance(op.get('result'),str) else op.get('result') or {}
        except (ValueError,TypeError):return None
        values=[result.get(k) for k in ('started_at','completed_at')]
        times=[x for x in values if valid_time(x,now)]
        return max(times) if times else None
    candidates=[]
    if isinstance(observation,dict) and valid_time(observation.get('updated_at'),now):candidates.append((observation['updated_at'],'daemon_metadata'))
    if valid_time(raw['created_at'],now):candidates.append((raw['created_at'],'adapter_creation_receipt'))
    candidates.extend((operation_time(op),'daemon_turn_receipt') for op in ops if operation_time(op) is not None)
    activity,activity_source=max(candidates) if candidates else (None,'unknown')
    created=raw['created_at']
    if isinstance(observation,dict) and valid_time(observation.get('created_at'),now):created=observation['created_at']
    daemon_ready=bool(isinstance(observation,dict) and not error and status=='idle' and observation.get('can_accept_direct_input') is True)
    admission=('closed' if raw['adapter_creation_state'] in ('cancelled_before_first_send','creation_lost_before_send') else
               'fresh_preflight_required' if raw['origin']=='adapter_created' else
               'fresh_workspace_reference_preflight_required' if raw['origin']=='workspace_reference' else
               'coordinator_observation_only' if raw['thread_id']=='${AUTHORIZED_THREAD_ID_3}' else 'legacy_fixed_intents_only')
    outcome='unknown'
    if execution:
        try:
            result=json.loads(execution['result']) if isinstance(execution.get('result'),str) else execution.get('result') or {}
            answer=result.get('answer') or {}
            if isinstance(answer,dict) and answer.get('state') in ('complete','blocked','failed','progress','checkpoint'):outcome=answer['state']
        except (ValueError,TypeError):pass
    return {k:v for k,v in raw.items() if k not in ('operations','created_at','registry_updated_at')} | {
      'created_at':iso(created),'last_activity_at':iso(activity),'activity_source':activity_source,
      'state':status,'daemon_can_accept_input':daemon_ready,
      'can_accept_input':daemon_ready and admission!='closed',
      'adapter_send_admission':admission,
      'resume_supported':False,
      'fresh_scope_budget_quota_check_required':True,
      'latest_operation_id':latest['id'] if latest else None,
      'latest_operation_state':latest['state'] if latest else None,
      'latest_operation_reconciled':bool(latest.get('reconciled')) if latest and 'reconciled' in latest else None,
      'central_reconciliation_required':bool(
          (raw.get('origin')=='adapter_created' and raw.get('adapter_creation_state')=='created'
           and raw.get('task_reconciled') is False and not ops)
          or any(op.get('state') in ('completed','failed','interrupted','not_dispatched')
                 and op.get('reconciled')==0 for op in ops)),
      'last_executed_operation_id':execution['id'] if execution else None,
      'last_executed_at':iso(operation_time(execution)) if execution else None,
      'last_execution_observed_at':iso(execution['updated']) if execution and valid_time(execution['updated'],now) else None,
      'adapter_execution_proven':execution is not None,
      'workspace_communication':communication,
      'last_executed_outcome':outcome,
      'collection_error':error,'open_link':None,'compatible_platforms':[],
      'link_reason':'not_provided_or_validated_by_integration',
      'notLoaded_is_terminal':False,'observed_at':iso(now)}

def page(rows,args,registry_hash,errors,truncated,now):
    validate(args)
    ordered=sorted(rows,key=lambda r:(r['last_activity_at'] or '',r['thread_id']),reverse=True)
    # Observed time changes on every read; exclude it from the stable page identity.
    order_hash=digest([{k:v for k,v in row.items() if k!='observed_at'} for row in ordered])
    offset=0
    if args['cursor'] is not None:
        try:
            encoded=args['cursor'];need(re.fullmatch('[A-Za-z0-9_-]+',encoded) is not None,'invalid_list_cursor')
            cursor=json.loads(base64.urlsafe_b64decode(encoded+'='*((-len(encoded))%4)))
            need(set(cursor)=={'v','offset','page_size','registry','order'} and type(cursor['v']) is int and cursor['v']==1 and type(cursor['offset']) is int and 0<=cursor['offset']<=MAX_TASKS+MAX_WORKSPACE_REFERENCES+len(REFERENCES) and cursor['page_size']==args['page_size'],'invalid_list_cursor')
            if cursor['registry']!=registry_hash or cursor['order']!=order_hash:
                return {'observed_at':iso(now),'collection_error':'snapshot_changed','threads':[],
                 'next_cursor':None,'restart_pagination':True,'coverage_partial':True,
                 'ordering':'last_activity_desc_thread_id_desc'}
            offset=cursor['offset']
        except (ValueError,TypeError,KeyError,UnicodeError):raise ValueError('invalid_list_cursor') from None
    chosen=ordered[offset:offset+args['page_size']]
    end=offset+len(chosen);token=None
    if end<len(ordered):
        token=base64.urlsafe_b64encode(json.dumps({'v':1,'offset':end,'page_size':args['page_size'],
          'registry':registry_hash,'order':order_hash},sort_keys=True,separators=(',',':')).encode()).decode().rstrip('=')
    created=sorted((r for r in ordered if r['created_at']),key=lambda r:(r['created_at'],r['thread_id']),reverse=True)
    executed=sorted((r for r in ordered if r['adapter_execution_proven']),key=lambda r:(r['last_executed_at'] or r['last_execution_observed_at'] or '',r['thread_id']),reverse=True)
    summary=lambda row:{'thread_id':row['thread_id'],'creation_operation_id':row['creation_operation_id'],
        'last_executed_operation_id':row['last_executed_operation_id'],
        'last_executed_outcome':row['last_executed_outcome']} if row else None
    return {'source':'authorized_references_and_adapter_registry_plus_daemon_metadata',
      'observed_at':iso(now),'collection_error':'partial_collection_failure' if errors else None,
      'collection_errors':sorted(set(errors)),
      'row_collection_errors':{'count':sum(1 for r in ordered if r['collection_error']),
        'reasons':{reason:sum(1 for r in ordered if r['collection_error']==reason)
          for reason in sorted({r['collection_error'] for r in ordered if r['collection_error']})},
        'thread_ids':[r['thread_id'] for r in ordered if r['collection_error']][:8],
        'registered_identities_listed':not truncated,
        'semantics':'row_daemon_metadata_unavailable_identity_and_adapter_records_still_listed'},
      'coverage_partial':True,
      'coverage':['authorized_fixed_existing_references','adapter_registered_thread_identities_and_own_recorded_workspace_messages',
       'no_global_native_thread_enumeration','no_prompts_raw_history_private_titles_logs_or_credentials',
       'point_in_time_metadata_not_execution_or_PC_off_proof'],
      'registry_truncated':truncated,'maximum_registered_tasks':MAX_TASKS,'registry_window_scope':'active_records_only_archived_ids_remain_readable_by_status',
      'ordering':'last_activity_desc_thread_id_desc','snapshot_hash':order_hash,
      'total_authorized_threads_observed':len(ordered),'page_size':args['page_size'],
      'next_cursor':token,'threads':chosen,'latest_created_thread':summary(created[0] if created else None),
      'latest_executed_thread':summary(executed[0] if executed else None),
      'mutation_performed':False,'assistant_dispatches':0}

def collect(args,tasks,invoke,now=None,admission_closed=False,administrative_closed=None,legacy_send_closed=None,
            workspace_communication_closed=True,communication_policy=None,broad_closed=False,admission_reason=None):
    validate(args);now=time.time() if now is None else now
    raw,errors,truncated=registry(tasks,now)
    registry_hash=digest(raw)
    by_id={};deadline=time.monotonic()+12
    for offset in range(0,len(raw),24):
        if time.monotonic()>=deadline:
            errors.append('daemon_metadata_collection_deadline');break
        identifiers=[r['thread_id'] for r in raw[offset:offset+24]]
        try:
            reply=invoke({'mode':'metadata_batch','thread_ids':identifiers})
            values=reply['rows'];need(isinstance(values,list) and len(values)<=24,'metadata_batch_unconfirmed')
            need(all(isinstance(r,dict) and r.get('thread_id') in identifiers for r in values) and
                 len({r['thread_id'] for r in values})==len(values),'metadata_batch_identity_unconfirmed')
            by_id.update({r['thread_id']:r for r in values})
        except (OSError,ValueError,KeyError,TypeError,TimeoutError,subprocess.SubprocessError):
            errors.append('daemon_metadata_collection_failed')
    need(type(admission_closed) is bool,'invalid_internal_admission_state')
    projected=[project(r,by_id.get(r['thread_id']),now) for r in raw]
    administrative_closed = admission_closed if administrative_closed is None else administrative_closed
    legacy_send_closed = admission_closed if legacy_send_closed is None else legacy_send_closed
    need(type(administrative_closed) is bool and type(legacy_send_closed) is bool
         and type(workspace_communication_closed) is bool,
         'invalid_internal_scope_admission_state')
    for row in projected:
        if row['origin']=='adapter_created':
            key=row.get('task_key')
            scope='administrative' if isinstance(key,str) and key.startswith('eva-admin-') else 'workspace' if isinstance(key,str) else 'unknown'
            broad_blocked=row.pop('broad_enrolled',False) and broad_closed
            closed=admission_closed or broad_blocked or (administrative_closed if scope=='administrative' else scope=='unknown')
            pending=row.pop('pending_send_reason',None)
            reason=((admission_reason or 'task_admission_closed') if admission_closed else 'broad_task_profile_revoked' if broad_blocked
                    else 'administrative_admission_closed' if closed else pending)
            row.update(resume_projection(row['adapter_creation_state'],row.pop('binding_verified',False),
                                         by_id.get(row['thread_id'],{}),reason))
        elif row['origin']=='workspace_reference':
            scope='existing_workspace_communication'
            closed=admission_closed or workspace_communication_closed
            observation=by_id.get(row['thread_id'],{})
            ready=bool(not observation.get('collection_error') and observation.get('cwd_is_project') is True
                and observation.get('ephemeral') is False and observation.get('model_provider')=='openai'
                and observation.get('status') in ('idle','active')
                and observation.get('can_accept_direct_input') is True)
            row['daemon_can_accept_input']=ready
            row['can_accept_input']=ready and not closed
        else:
            scope='observation_only' if row['adapter_send_admission']=='coordinator_observation_only' else 'legacy_reference'
            closed=admission_closed or legacy_send_closed or scope=='observation_only'
        row['send_scope']=scope
        if closed:
            row['adapter_send_admission']='closed'
            row['can_accept_input']=False
            row['resume_supported']=False
        if row['origin']!='adapter_created':
            row.update(resume_scope=None,resume_tool=None,resume_reason='reference_resume_not_admitted')
        if row.get('workspace_message_reference') is True:
            observation=by_id.get(row['thread_id'],{})
            ready=bool(not observation.get('collection_error') and observation.get('cwd_is_project') is True
                and observation.get('ephemeral') is False and observation.get('model_provider')=='openai'
                and observation.get('status') in ('idle','active')
                and observation.get('can_accept_direct_input') is True)
            row['workspace_communication']={**(row.get('workspace_communication') or {}),
                'task_id':row['workspace_communication_task_id'],
                'admission':'closed' if admission_closed or workspace_communication_closed else 'fresh_preflight_required',
                'can_accept_input':ready and not(admission_closed or workspace_communication_closed),
                'provider_evidence':observation.get('model_provider') if observation.get('model_provider') in ('openai','other') else 'unknown',
                'scope':'message_only_no_permission_or_profile_change','notLoaded_resume_enabled':False}
    result=page(projected,args,registry_hash,errors,truncated,now)
    result['workspace_admission_closed']=admission_closed
    result['administrative_admission_closed']=admission_closed or administrative_closed
    result['legacy_reference_send_closed']=admission_closed or legacy_send_closed
    result['workspace_thread_communication_closed']=admission_closed or workspace_communication_closed
    communication_policy=communication_policy or {'enabled':False,'expires_at':None,'state':'not_approved'}
    need(isinstance(communication_policy,dict) and set(communication_policy)=={'enabled','expires_at','state'}
         and type(communication_policy['enabled']) is bool
         and communication_policy['state'] in ('not_approved','closed_expired','closed_peer_unconfirmed','closed_legacy_transport','closed_revoked','closed_disabled','fresh_preflight_required')
         and (communication_policy['expires_at'] is None or type(communication_policy['expires_at']) in (int,float)),
         'invalid_workspace_communication_policy_metadata')
    result['workspace_thread_communication']={
        'source':'sealed_task_policy_and_registered_reference_metadata','observed_at':iso(now),
        'age_seconds':0,'collection_error':None,'enabled':communication_policy['enabled'],
        'state':communication_policy['state'],'expires_at':communication_policy['expires_at'],
        'admission_active':communication_policy['enabled'] and not(admission_closed or workspace_communication_closed),
        'tools':['codex_task_send','codex_task_status','codex_task_reconcile'],
        'addressing':'task_id is existing thread UUID with hyphens removed only after registered-task lookup miss',
        'host':'raspberry','project':'/mnt/data/docker','owner':'same_exact_approved_daemon_UID1001',
        'maximum_aggregate_sends_per_24h':48,'minimum_spacing_seconds':60,
        'active_delivery':'turn_steer_with_recorded_expectedTurnId_CAS',
        'idle_delivery':'turn_start_without_configuration_overrides',
        'notLoaded_delivery':'blocked_no_resume_profile_proof',
        'notLoaded_delivery_scope':'workspace_reference_only',
        'provider_required':'raw_modelProvider_openai_and_current_included_ChatGPT_account',
        'provider_unknown':'blocked_no_paid_fallback','unknown_outcome':'observe_same_operation_never_replay',
        'receiver_turn_completed_is_reply':False,'existing_profiles_preserved':True,
        'global_busy_gates_preserved':True,'new_thread_creation':False,
        'discovery':'partial_fixed_references_and_own_recorded_messages; exact UUID addressing supports other scoped existing threads',
        'global_history_enumeration':False,'interface_confirmations_required':True,
        'coverage':['approval_not_fresh_recipient_admission','metadata_not_assistant_acknowledgement']}
    return result
