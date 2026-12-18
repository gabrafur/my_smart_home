import fs from 'node:fs';
import {reconcileGeneratedFlows} from './reconcile-generated-flows.mjs';
const file=process.argv[2]||new URL('../flows.json',import.meta.url);
const flows=JSON.parse(fs.readFileSync(file,'utf8')),tab='zigbee_coordinator_recovery_tab',nodes=[];
const add=n=>{nodes.push(n);return n.id};
const group=(id,name,y,h)=>add({id,type:'group',z:tab,name,style:{label:true,stroke:'#0f766e',fill:'#ccfbf1','fill-opacity':'0.2'},x:64,y,w:3020,h,nodes:[]});
const src=group('zg_source_group','1. Política visível e fatos locais; sem credenciais',20,600),dec=group('zg_decision_group','2. Decisões, confirmação, cooldown e limite diário',680,660),eff=group('zg_effect_group','3. Pedido fixo ao host e observabilidade',1400,420),tests=group('zg_test_group','4. Replay completo; efeitos sempre simulados',1880,520);
const n=(g,v)=>{v.z=tab;v.g=g;nodes.find(n=>n.id===g).nodes.push(v.id);return add(v)};
const fn=(id,g,name,func,x,y,wires,outputs=1)=>n(g,{id,type:'function',name,func,outputs,noerr:0,timeout:0,initialize:'',finalize:'',libs:[],x,y,wires});
const sw=(id,g,name,property,x,y,wires)=>n(g,{id,type:'switch',name,property,propertyType:'jsonata',rules:[{t:'true'},{t:'else'}],checkall:'false',repair:false,outputs:2,x,y,wires});
const change=(id,g,name,action,x,y,to)=>n(g,{id,type:'change',name,rules:[{t:'set',p:'guard_action',pt:'msg',to:action,tot:'str'}],x,y,wires:[[to]]});
const inject=(id,g,name,payload,x,y,to,extra={})=>n(g,{id,type:'inject',name,props:[{p:'payload',v:JSON.stringify(payload),vt:'json'}],repeat:'',crontab:'',once:false,onceDelay:1,topic:'',x,y,wires:[[to]],...extra});
const out=(id,g,name,to,x,y)=>n(g,{id,type:'link out',name,mode:'link',links:[to],x,y,wires:[]});
const input=(id,g,name,from,to,x,y)=>n(g,{id,type:'link in',name,links:Array.isArray(from)?from:[from],x,y,wires:[[to]]});
add({id:tab,type:'tab',label:'recuperacao_zigbee',disabled:false,info:'Recupera somente Zigbee2MQTT usando cópias privadas validadas. Nunca controla portão, luzes, firmware ou outros serviços. Fonte nativa publica fatos; todas as decisões residenciais estão neste canvas.',env:[]});
const policy={startup_grace_s:300,failure_confirmation_s:60,recovery_cooldown_min:15,max_recoveries_24h:2,backup_interval_min:15};
inject('zg_policy_default',src,'CONFIG: limites seguros',policy,250,100,'zg_policy_validate',{once:true});
fn('zg_policy_validate',src,'Validar e guardar última política',`const p=msg.payload,limits={startup_grace_s:[300,900],failure_confirmation_s:[30,300],recovery_cooldown_min:[15,1440],max_recoveries_24h:[1,2],backup_interval_min:[5,120]};if(!p||Object.keys(p).sort().join()!==Object.keys(limits).sort().join()||!Object.entries(limits).every(([k,[lo,hi]])=>Number.isInteger(p[k])&&p[k]>=lo&&p[k]<=hi)){node.status({fill:'red',shape:'ring',text:'política inválida; anterior preservada'});return null}flow.set('zg_policy_v1',p,'persistent');return null;`,590,100,[]);
inject('zg_tick',src,'FONTE: ler fatos a cada 30 s',{},250,200,'zg_read_facts',{repeat:'30',once:true,onceDelay:12});
n(src,{id:'zg_read_facts',type:'file in',name:'Ler fatos sanitizados do host',filename:'/data/zigbee-recovery/facts.json',filenameType:'str',format:'utf8',chunk:false,sendError:true,encoding:'none',allProps:false,x:600,y:200,wires:[['zg_parse_facts']]});
n(src,{id:'zg_parse_facts',type:'json',name:'JSON de observação',property:'payload',action:'obj',pretty:false,x:900,y:200,wires:[['zg_facts']]});
fn('zg_facts',src,'Validar estrutura e ler estado isolado',`const f=msg.payload;msg.guard_valid=!!f&&f.schema_version===1&&typeof f.id==='string'&&Number.isFinite(f.observed_at)&&typeof f.running==='boolean'&&Number.isFinite(f.uptime_s)&&Number.isInteger(f.device_count)&&typeof f.maintenance_active==='boolean'&&typeof f.blocked_unknown==='boolean'&&(f.invalid_param_count===null||Number.isInteger(f.invalid_param_count));if(!msg.guard_valid)return msg;msg.guard_facts=f;msg.guard_now=Number(msg.monitor_now??Date.now());msg.guard_policy=flow.get('zg_policy_v1','persistent');const key='zg_state_v1'+(msg.test_mode===true?'__test':'');msg.guard_state=flow.get(key,msg.test_mode===true?'memoryOnly':'persistent')||{failure_since:0,last_request_at:0,last_snapshot_request_at:0,alert_open:false};return msg;`,1230,200,[['zg_source_out']]);
out('zg_source_out',src,'Fatos → decisões','zg_decision_in',1480,200);
inject('zg_backup_now',src,'PRODUÇÃO: validar e salvar backup agora',{},330,430,'zg_read_facts',{props:[{p:'payload',v:'{}',vt:'json'},{p:'guard_force_snapshot',v:'true',vt:'bool'}]});
input('zg_test_in',src,'Receber fatos sintéticos','zg_test_out','zg_facts',990,330);
input('zg_decision_in',dec,'Receber fatos reais','zg_source_out','zg_fresh',110,760);
sw('zg_fresh',dec,'Fonte fresca e política válida?',`guard_valid = true and $exists(guard_policy) and guard_facts.observed_at <= guard_now and guard_facts.observed_at >= guard_now-90000`,380,760,[['zg_receipt_issue'],['zg_unknown_out']]);
sw('zg_receipt_issue',dec,'Último efeito falhou ou está incerto?',`guard_facts.receipt.status = 'failed' or (guard_facts.blocked_unknown = true and guard_facts.receipt.status = 'running' and guard_facts.operation_active != true)`,380,860,[['zg_alert_out','zg_ready'],['zg_ready']]);
sw('zg_ready',dec,'Manutenção/incerteza/startup encerrados?',`guard_facts.maintenance_active = false and guard_facts.blocked_unknown = false and (guard_facts.running = false or guard_facts.uptime_s >= guard_policy.startup_grace_s)`,750,760,[['zg_fault'],['zg_unknown_out']]);
sw('zg_fault',dec,'Há queda, perda total ou erro do rádio?',`guard_facts.running = false or guard_facts.device_count = 0 or guard_facts.invalid_param_count >= 3`,1130,760,[['zg_mark_failure'],['zg_mark_healthy']]);
fn('zg_mark_failure',dec,'Registrar início; mesma amostra não confirma',`if(!msg.guard_state.failure_since)msg.guard_state.failure_since=msg.guard_facts.observed_at;return msg;`,1530,760,[['zg_confirmed']]);
sw('zg_confirmed',dec,'Falha confirmada em amostra posterior?',`guard_facts.observed_at >= guard_state.failure_since + guard_policy.failure_confirmation_s*1000`,1900,760,[['zg_budget'],['zg_persist_wait']]);
sw('zg_budget',dec,'Backup íntegro, cooldown e orçamento?',`guard_facts.last_good_available = true and guard_facts.recoveries_24h < guard_policy.max_recoveries_24h and guard_now >= guard_facts.last_recovery_at + guard_policy.recovery_cooldown_min*60000 and guard_now >= guard_state.last_request_at + guard_policy.recovery_cooldown_min*60000`,2290,760,[['zg_loss'],['zg_alert_out']]);
sw('zg_loss',dec,'Banco perdeu todos os dispositivos?',`guard_facts.device_count = 0`,2700,760,[['zg_restore'],['zg_restart']]);
change('zg_restore',dec,'DECISÃO: restaurar backup','restore',2730,850,'zg_effect_out');
change('zg_restart',dec,'DECISÃO: reconectar ponte','restart',2730,930,'zg_effect_out');
out('zg_effect_out',dec,'Recuperação → efeito','zg_effect_in',2940,890);
fn('zg_mark_healthy',dec,'Encerrar contagem da falha',`msg.guard_state.failure_since=0;msg.guard_state.alert_open=false;return msg;`,1530,1070,[['zg_snapshot_health']]);
// Allow for the entire 90 s request lifetime enforced by requestValid. The host still checks the 300 s limit.
sw('zg_snapshot_health',dec,'Telemetria real recente e sem perda?',`guard_facts.invalid_param_count = 0 and $type(guard_facts.last_seen_age_s) = 'number' and guard_facts.last_seen_age_s >= 0 and guard_facts.last_seen_age_s + (guard_now - guard_facts.observed_at) / 1000 + 90 <= 300 and guard_facts.device_count > 0 and guard_facts.device_count >= guard_facts.last_good_count`,1910,1070,[['zg_snapshot_due'],['zg_persist_wait']]);
sw('zg_snapshot_due',dec,'Intervalo do backup venceu?',`(guard_force_snapshot = true or guard_facts.device_count > guard_facts.last_good_count or guard_now >= guard_facts.last_snapshot_at + guard_policy.backup_interval_min*60000) and (guard_force_snapshot = true or guard_now >= guard_state.last_snapshot_request_at + guard_policy.backup_interval_min*60000)`,2310,1070,[['zg_snapshot'],['zg_persist_wait']]);
change('zg_snapshot',dec,'DECISÃO: renovar cópia boa','snapshot',2720,1070,'zg_snapshot_out');
out('zg_snapshot_out',dec,'Backup → mesmo gate','zg_effect_in',2940,1070);
fn('zg_persist_wait',dec,'Persistir contagem sem efeito',`flow.set('zg_state_v1'+(msg.test_mode===true?'__test':''),msg.guard_state,msg.test_mode===true?'memoryOnly':'persistent');return null;`,1920,1210,[]);
out('zg_unknown_out',dec,'Fonte desconhecida → diagnóstico','zg_unknown_in',970,1230);
out('zg_alert_out',dec,'Falha sem recuperação segura → alerta','zg_alert_in',2530,1230);
input('zg_effect_in',eff,'Receber decisão de backup ou recuperação',['zg_effect_out','zg_snapshot_out'],'zg_request',110,1480);
fn('zg_request',eff,'Serializar pedido e reservar uma tentativa',`const now=msg.guard_now;const id=String(msg._msgid||'').replace(/[^a-f0-9]/gi,'').slice(0,16).padEnd(16,'0')+now.toString(16).padStart(16,'0');msg.guard_request={id,facts_id:msg.guard_facts.id,action:msg.guard_action,requested_at:now};if(msg.guard_action==='snapshot')msg.guard_state.last_snapshot_request_at=now;else msg.guard_state.last_request_at=now;flow.set('zg_state_v1'+(msg.test_mode===true?'__test':''),msg.guard_state,msg.test_mode===true?'memoryOnly':'persistent');msg.payload=JSON.stringify(msg.guard_request);return msg;`,450,1480,[['zg_final_gate']]);
sw('zg_final_gate',eff,'GATE FINAL: TESTE?',`test_mode = true`,810,1480,[['zg_dry_out'],['zg_write_request']]);
n(eff,{id:'zg_write_request',type:'file',name:'EFEITO: pedido fixo; host valida novamente',filename:'/data/zigbee-recovery/request.json',filenameType:'str',appendNewline:true,createDir:false,overwriteFile:'true',encoding:'utf8',x:1240,y:1480,wires:[['zg_requested']]});
fn('zg_requested',eff,'Aguardar prova posterior de recuperação',`node.status({fill:'yellow',shape:'ring',text:'pedido registrado; aguardando telemetria'});return null;`,1660,1480,[]);
out('zg_dry_out',eff,'TESTE → terminal seguro','zg_dry_in',1080,1600);
input('zg_unknown_in',eff,'Receber diagnóstico','zg_unknown_out','zg_unknown',110,1720);
fn('zg_unknown',eff,'Diagnóstico: sem efeito com fonte incerta',`node.status({fill:'grey',shape:'ring',text:'aguardando fonte estável ou fim da manutenção'});return null;`,450,1720,[]);
input('zg_alert_in',eff,'Receber falha bloqueada','zg_alert_out','zg_alert',1840,1660);
fn('zg_alert',eff,'Deduplicar alerta Zigbee',`const facts=msg.guard_facts;
const receipt=facts.receipt;
const networkFailure=facts.running===false||facts.device_count===0||facts.invalid_param_count>=3;
const snapshotFailed=receipt?.action==='snapshot'&&receipt.status==='failed';
if(snapshotFailed&&!networkFailure&&['snapshot_not_healthy','maintenance_active'].includes(receipt.reason)){
 node.status({fill:'yellow',shape:'ring',text:'cópia adiada; última cópia boa preservada'});
 return null;
}
const kind=snapshotFailed&&!networkFailure?'zigbee_snapshot_failed':'zigbee_recovery_blocked';
const key=[kind,msg.guard_state.failure_since,facts.last_recovery_at,receipt?.id||''].join(':');
const alertKey='zg_alert_last_v1'+(msg.test_mode===true?'__test':'');
const store=msg.test_mode===true?'memoryOnly':'persistent';
if(flow.get(alertKey,store)===key)return null;
flow.set(alertKey,key,store);
msg.guard_state.alert_key=key;msg.guard_state.alert_open=true;
flow.set('zg_state_v1'+(msg.test_mode===true?'__test':''),msg.guard_state,msg.test_mode===true?'memoryOnly':'persistent');
msg.payload={observer_kind:'domain_alert',incident_key:kind,test_mode:msg.test_mode===true,reason:kind==='zigbee_snapshot_failed'?'snapshot_failed':'no_safe_recovery',source_observed_at:facts.observed_at,source_time_kind:'native',first_detected_at:msg.guard_state.failure_since,policy_decided_at:msg.guard_now};
msg.zg_alert_copy=networkFailure?'network':snapshotFailed?'backup':'maintenance';
return msg;`,2200,1660,[['zg_alert_catalog']]);
const notices = {
  network: {title:'Recuperação Zigbee bloqueada',
    message:'A rede Zigbee falhou e não há recuperação automática segura disponível. A última cópia boa foi preservada. Veja a aba recuperacao_zigbee.',
    severity:'critical',translations:{en:{title:'Zigbee: recovery blocked',
      message:'The Zigbee network failed and safe automatic recovery is unavailable. The last good backup was kept. Where to look: open the recuperacao_zigbee tab.'}}},
  backup: {title:'Cópia Zigbee não atualizada',
    message:'Não foi possível renovar a cópia de segurança Zigbee. A última cópia boa foi preservada. Essa falha não comprova queda da rede. Veja a aba recuperacao_zigbee.',
    severity:'warning',translations:{en:{title:'Zigbee: backup not updated',
      message:'The Zigbee backup could not be refreshed. The last good backup was kept. Network availability remains unconfirmed by this check. Where to look: open the recuperacao_zigbee tab.'}}},
  maintenance: {title:'Tentativa Zigbee bloqueada',
    message:'A tentativa de manutenção Zigbee não foi concluída. A última cópia boa foi preservada. O estado observado não comprova queda da rede. Veja a aba recuperacao_zigbee.',
    severity:'warning',translations:{en:{title:'Zigbee: maintenance blocked',
      message:'Zigbee maintenance did not complete. The last good backup was kept. Network availability remains unconfirmed by this check. Where to look: open the recuperacao_zigbee tab.'}}},
};
n(eff,{id:'zg_alert_catalog',type:'change',name:'Texto PT / EN',x:2400,y:1660,
 rules:[{t:'set',p:'alert',pt:'msg',to:`$lookup(${JSON.stringify(notices)}, zg_alert_copy)`,tot:'jsonata'},
  {t:'set',p:'observer_alert.audience',pt:'msg',to:'owner',tot:'str'}],
 action:'',property:'',from:'',to:'',reg:false,wires:[['zg_alert_test_gate']]});
sw('zg_alert_test_gate',eff,'Alerta é TESTE?',`test_mode = true`,2600,1660,[['zg_alert_dry_out'],['zg_guard_alert_out']]);
out('zg_alert_dry_out',eff,'Alerta TESTE → dry-run','zg_dry_in',2840,1720);
out('zg_guard_alert_out',eff,'Alerta de domínio → monitor global','global_observer_alert_to_dispatch_in',2840,1780);
const t=Date.UTC(2026,0,1),base={schema_version:1,id:'a'.repeat(32),observed_at:t,running:true,uptime_s:600,device_count:8,maintenance_active:false,blocked_unknown:false,last_good_available:true,last_good_count:8,last_seen_age_s:1,last_snapshot_at:t,last_recovery_at:0,recoveries_24h:0,invalid_param_count:0};
for(const [id,name,over,at,y] of [['zg_test_healthy','TESTE 1: estado saudável',{},t,1980],['zg_test_down','TESTE 2: ponte caiu',{running:false},t+10000,2050],['zg_test_confirm','TESTE 3: confirmar queda',{running:false},t+71000,2120],['zg_test_loss','TESTE 4: confirmar banco vazio',{device_count:0},t+1000000,2190],['zg_test_budget','TESTE 5: limite diário atingido',{running:false,recoveries_24h:2},t+2000000,2260],['zg_test_backup','TESTE 6: renovar backup',{last_snapshot_at:0},t+3000000,2330]])inject(id,tests,name,{...base,...over,observed_at:at},350,y,'zg_test_out',{props:[{p:'payload',v:JSON.stringify({...base,...over,observed_at:at}),vt:'json'},{p:'test_mode',v:'true',vt:'bool'},{p:'monitor_now',v:String(at),vt:'num'}]});
inject('zg_test_reset',tests,'RESET: apenas contexto de TESTE',{},1100,1980,'zg_reset');
fn('zg_reset',tests,'Resetar somente replay',`flow.set('zg_state_v1__test',undefined,'memoryOnly');flow.set('zg_alert_last_v1__test',undefined,'memoryOnly');return null;`,1470,1980,[]);
out('zg_test_out',tests,'Sintético → decisões reais','zg_test_in',700,2160);
input('zg_dry_in',tests,'Receber todos os efeitos simulados',['zg_dry_out','zg_alert_dry_out'],'zg_dry_run_terminal',1060,2160);
fn('zg_dry_run_terminal',tests,'TESTE FINAL: sem dispositivo ou arquivo',`msg.simulated=true;msg.dispatched=false;node.log(JSON.stringify({simulated:true,dispatched:false,action:msg.guard_action||'alert'}));return null;`,1450,2160,[]);
const owned=n=>n.id===tab||n.z===tab;
fs.writeFileSync(file,JSON.stringify(reconcileGeneratedFlows(flows,[...flows.filter(n=>!owned(n)),...nodes],{isOwned:owned}),null,2)+'\n');
