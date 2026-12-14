// Historical active routing tables guide bounded configure requests. No fixed
// route, remove, reset, actuator command or unattended permit-join is emitted.
export function installZigbeePathFlow({nodes,group,fn,inject,sw,change,linkOut,linkIn,grouped,source}){
 const tab='monitoramento_zigbee_tab',g=group('grp_zigbee_paths','6. Último caminho: fonte → histórico → plano → confirmação por salto',64,4200,3600,1160,'#0f766e','#ccfbf1');
 const get=id=>nodes.find(n=>n.id===id),id=s=>'zigbee_path_'+s;
 const f=(s,name,file,x,y,wires)=>fn(id(s),g,name,file,1,x,y,wires);
 const o=(s,name,target,x,y)=>linkOut(id(s),g,name,target,x,y);
 const i=(s,name,from,target,x,y)=>linkIn(id(s),g,name,from,target,x,y);
 const switcher=(s,name,property,x,y,wires)=>sw(id(s),g,name,property,'jsonata',[{t:'true'},{t:'else'}],x,y,wires);
 const policy={facts_max_age_s:90,max_age_min:1440,scan_interval_min:60,max_hops:3,upstream_configure:true,offline_recovery:true};
 inject(id('policy_default'),g,'CONFIG: caminho 24 h; mapa 60 min; fatos 90 s; 3 saltos',[{p:'payload',v:JSON.stringify(policy),vt:'json'}],330,4280,[[id('policy')]],{once:true,onceDelay:'2'});
 f('policy','Validar: idade 60–10.080 min; scan 30–1.440; saltos 1–8','zigbee-path-policy.js',850,4280,[[id('policy_valid')]]);
 switcher('policy_valid','Política válida?','zigbee_path_policy_valid',1330,4280,[[],[id('invalid')]]);
 f('invalid','Política inválida: preservar anterior','zigbee-path-no-effect.js',1730,4280,[]);
 inject(id('clock'),g,'AGENDA: avaliar mapa a cada 60 s',[{p:'payload'}],330,4400,[[id('scan_source_test')]],{repeat:'60',once:true,onceDelay:'240'});
 switcher('scan_source_test','TESTE?','_zigbee_test = true',530,4380,[[id('guard_out')],[id('guard_file')]]);
 grouped(g,{id:id('guard_file'),type:'file in',z:tab,g,name:'FONTE: fatos do coordenador',filename:'/data/zigbee-recovery/facts.json',filenameType:'str',format:'utf8',chunk:false,sendError:false,encoding:'none',allProps:false,x:530,y:4480,wires:[[id('guard_out')]]});
 o('guard_out','Fatos → seleção comum',id('guard_in'),800,4480);
 i('guard_in','Receber fatos reais ou TESTE',id('guard_out'),id('scan_facts'),500,4340);
 f('scan_facts','Ler ponte, startup, política e pedido em andamento','zigbee-path-scan-facts.js',830,4400,[[id('scan_ready')]]);
 // Only scheduled reads may use stable observation without direct bridge evidence.
 const observed=`($o:=observation; $since:=zigbee_path_now-zigbee_path_monitor_policy.failure_confirmation_s*1000;
  ($not($exists(zigbee_path_force_scan)) or zigbee_path_force_scan=false) and $o.sameSession=true and $o.collecting=true and $o.observing=true and
  $type($o.tick)='number' and $o.tick>=$since and $o.tick<=zigbee_path_now and $o.tick>=$o.sample and
  $type($o.checked)='number' and $o.checked>=$since and $o.checked<=zigbee_path_now and $o.checked>=$o.sample and
  zigbee_path_now-$o.sample>=zigbee_path_monitor_policy.recovery_confirmation_s*1000)`;
 switcher('scan_ready','Ponte estável, livre e intervalo vencido?',`$exists(zigbee_path_policy) and $exists(zigbee_path_monitor_policy) and zigbee_path_guard.schema_version=1 and zigbee_path_guard.running=true and zigbee_path_guard.maintenance_active=false and zigbee_path_guard.operation_active=false and zigbee_path_guard.blocked_unknown=false and zigbee_path_guard.invalid_param_count=0 and $type(zigbee_path_guard.observed_at)='number' and zigbee_path_guard.observed_at<=zigbee_path_now and zigbee_path_guard.observed_at>=zigbee_path_now-zigbee_path_policy.facts_max_age_s*1000 and $type(zigbee_path_boot_age_ms)='number' and zigbee_path_boot_age_ms>=zigbee_path_monitor_policy.startup_grace_s*1000 and ((zigbee_path_bridge_online=true and $type(zigbee_path_bridge_age_ms)='number' and zigbee_path_bridge_age_ms>=zigbee_path_monitor_policy.recovery_confirmation_s*1000) or ${observed}) and zigbee_path_native_pending=false and (zigbee_path_scan_pending=false or zigbee_path_scan_age_ms>=zigbee_path_policy.scan_interval_min*60000) and (zigbee_path_force_scan=true or zigbee_path_has_scan=false or zigbee_path_scan_age_ms>=zigbee_path_policy.scan_interval_min*60000)`,1370,4400,[[id('scan_build')],[]]);
 f('scan_build','Reservar consulta correlacionada de leitura','zigbee-path-scan-build.js',1900,4400,[[id('scan_test')]]);
 switcher('scan_test','FONTE: consulta é TESTE?','_zigbee_test = true',2330,4400,[[id('scan_dry')],[id('scan_mqtt')]]);
 o('scan_dry','Mapa TESTE → terminal seguro','zigbee_dry_in',2700,4350);
 grouped(g,{id:id('scan_mqtt'),type:'mqtt out',z:tab,g,name:'EFEITO: consultar mapa, sem comandos de estado',topic:'',qos:'1',retain:'false',broker:'721c47f31046b8bc',x:2800,y:4450,wires:[]});
 get('zigbee_dry_in').links.push(id('scan_dry'));
 get('zigbee_route_scan_response_out').links=[id('map_in')];
 i('map_in','Mapa oficial → histórico','zigbee_route_scan_response_out',id('map_normalize'),120,4570);
 f('map_normalize','Correlacionar transação; validar formato nativo','zigbee-path-map-normalize.js',600,4570,[[id('map_catalog')]]);
 f('map_catalog','Validar catálogo e coordenador do mapa nativo','zigbee-path-map-catalog.js',1050,4570,[[id('map_extract')]]);
 f('map_extract','Extrair rotas ativas de ida ou retorno; rejeitar ciclos','zigbee-path-map-extract.js',1500,4570,[[id('map_parents')]]);
 f('map_parents','Adaptar vínculo pai confirmado de dispositivos finais','zigbee-path-map-parents.js',1950,4570,[[id('map_store')]]);
 f('map_store','Guardar caminhos ativos; preservar ausentes','zigbee-path-map-store.js',2400,4570,[[id('map_out'),id('coverage')]]);
 // Coverage: best LQI per device from the same hourly map, published to HA (and Eva).
 f('coverage','Cobertura: melhor LQI por dispositivo','zigbee-path-coverage.js',2700,4640,[[id('coverage_publish')]]);
 fn(id('coverage_publish'),g,'Cobertura → descoberta e estado HA','zigbee-path-coverage-publish.js',2,3080,4640,[[id('coverage_dry')],[id('coverage_out')]]);
 o('coverage_dry','Cobertura TESTE → terminal seguro','zigbee_dry_in',3380,4620);
 o('coverage_out','Cobertura → MQTT retido (HA)','zigbee_discovery_in',3380,4660);
 get('zigbee_dry_in').links.push(id('coverage_dry'));get('zigbee_discovery_in').links.push(id('coverage_out'));
 o('map_out','Mapa correlacionado → lifecycle existente','zigbee_route_scan_response_in',2810,4570);
 get('zigbee_route_scan_response_in').links=[...get('zigbee_route_scan_response_in').links.filter(v=>v!=='zigbee_route_scan_response_out'),id('map_out')];
 // Plan before the existing configure serializer, sharing its final dry-run gate.
 get('zigbee_route_scan_response_status').wires[0]=[id('select_out')];
 linkOut(id('select_out'),get('zigbee_route_scan_response_status').g,'Mapa concluído → escolher caminho',id('select_in'),3085,1600);
 i('select_in','Receber incidente correlacionado',id('select_out'),id('select'),120,4700);
 f('select','Normalizar identidade, histórico e catálogo atual','zigbee-path-select.js',600,4700,[[id('use')]]);
 switcher('use','Caminho íntegro, recente e roteadores habilitados?','zigbee_path_valid = true and zigbee_path_age_ms >= 0 and zigbee_path_age_ms <= zigbee_path_policy.max_age_min*60000 and zigbee_path_policy.upstream_configure = true and $count(zigbee_path_known.path) <= zigbee_path_policy.max_hops+2',1190,4700,[[id('known')],[id('direct')]]);
 change(id('known'),g,'DECISÃO: intermediários → dispositivo',[{t:'set',p:'zigbee_path_use',pt:'msg',to:'true',tot:'bool'}],1760,4660,[[id('plan')]]);
 change(id('direct'),g,'DECISÃO: tentativa direta, sem inventar caminho',[{t:'set',p:'zigbee_path_use',pt:'msg',to:'false',tot:'bool'}],1760,4760,[[id('plan')]]);
 f('plan','Serializar fila de destinos e evidência','zigbee-path-plan.js',2300,4700,[[id('plan_out')]]);
 o('plan_out','Plano → serializer e gate existentes',id('plan_in'),2740,4700);
 linkIn(id('plan_in'),get('zigbee_route_configure_request_build').g,'Plano de caminho → configurar',id('plan_out'),'zigbee_route_configure_request_build',2990,1530);
 get('zigbee_route_response_status').wires[0]=[id('next_out')];
 linkOut(id('next_out'),get('zigbee_route_response_status').g,'Configure aceito → próximo salto',id('next_in'),3100,1768);
 i('next_in','Receber confirmação individual',id('next_out'),id('next'),120,4900);
 f('next','Normalizar resposta e fila restante','zigbee-path-next.js',590,4900,[[id('has_next')]]);
 switcher('has_next','Há próximo destino confirmado?','zigbee_path_next = true',1100,4900,[[id('next_build')],[id('verified_out')]]);
 f('next_build','Reservar transação nova; não repetir salto anterior','zigbee-path-next-build.js',1650,4860,[[id('next_effect')]]);
 o('next_effect','Próximo salto → mesmo gate final',id('next_effect_in'),2140,4860);
 linkIn(id('next_effect_in'),get('zigbee_route_configure_test_gate').g,'Próximo salto → produção ou dry-run',id('next_effect'),'zigbee_route_configure_test_gate',3340,1510);
 o('verified_out','Último destino → aguardar dados estáveis',id('verified_in'),1600,4970);
 linkIn(id('verified_in'),get('zigbee_route_recovered').g,'Todos os saltos aceitos',id('verified_out'),'zigbee_route_recovered',3085,1735);
 get('zigbee_component_diagnose').wires[0].push(id('offline_out'));
 linkOut(id('offline_out'),get('zigbee_component_state_mutate').g,'Offline confirmado → recuperação limitada',id('offline_in'),4310,990);
 i('offline_in','Receber novo incidente offline',id('offline_out'),id('offline'),120,5140);
 f('offline','Adaptar incidente sem duplicar alerta','zigbee-path-offline.js',620,5140,[[id('offline_ok')]]);
 switcher('offline_ok','Novo offline e recuperação habilitada?',"zigbee_path_policy.offline_recovery = true and zigbee_component_action = 'open'",1190,5140,[[id('offline_recover')],[]]);
 o('offline_recover','Offline → política comum de recuperação','zigbee_route_error_in',1680,5140);get('zigbee_route_error_in').links.push(id('offline_recover'));
 const open=get('zigbee_route_open').rules.find(r=>r.p==='zigbee_route_event');open.to='zigbee_route_quiet_open = true ? "route_retry" : "route_failure"';open.tot='jsonata';
 grouped(g,{id:id('note'),type:'comment',z:tab,g,name:'Sem mapa válido: tentativa direta. Sem resposta: alertar; nunca remover nem resetar.',info:'Um caminho é evidência de tabela ativa, não uma rota imposta. Reconfigure passa pelos mesmos gates, dedupe e limites. Saída real da rede ou defeito físico pode exigir pareamento. Replay: RESET → CONFIG TESTE → catálogo/mapa → erro → confirmações de cada salto → telemetria + estabilidade.',x:1600,y:5270,wires:[]});
 inject(id('refresh_now'),g,'PRODUÇÃO: atualizar mapa conhecido agora',[{p:'payload'},{p:'zigbee_path_force_scan',v:'true',vt:'bool'}],330,5040,[[id('refresh_out')]]);
 o('refresh_out','Pedido manual → fontes e gates',id('refresh_in'),650,5040);
 i('refresh_in','Receber consulta manual',id('refresh_out'),id('scan_source_test'),120,4350);
 const t=Date.UTC(2026,0,1)+200000,co='0x0000000000000001',router='0x0000000000000002',target='0x0000000000000003';
 const map={nodes:[{ieeeAddr:co,type:'Coordinator',networkAddress:0},{ieeeAddr:router,type:'Router',networkAddress:2},{ieeeAddr:target,type:'Router',networkAddress:3}],links:[{target:{ieeeAddr:co,networkAddress:0},source:{ieeeAddr:router,networkAddress:2},lqi:100,routes:[{status:'ACTIVE',destinationAddress:3,nextHopAddress:2}]},{target:{ieeeAddr:router,networkAddress:2},source:{ieeeAddr:target,networkAddress:3},lqi:100,routes:[{status:'ACTIVE',destinationAddress:3,nextHopAddress:3}]}]};
 const tx='nodered-zigbee-path-test-manual';
 inject(id('test_map'),g,'TESTE: semear catálogo e último caminho',[{p:'payload',v:JSON.stringify({transaction:tx,status:'ok',data:{value:map}}),vt:'json'},{p:'_zigbee_test',v:'true',vt:'bool'},{p:'monitor_now',v:String(t-10000),vt:'num'}],2800,5030,[[id('test_seed')]]);
 grouped(g,{id:id('test_seed'),type:'function',z:tab,g,name:'TESTE: somente fontes e contexto isolados',func:`if(msg._zigbee_test!==true)return null;flow.set('zigbee_device_catalog_v1__test',${JSON.stringify({[co]:{name:'coordinator_test',type:'Coordinator'},[router]:{name:'router_test',type:'Router'},[target]:{name:'teste_rota',type:'Router'}})});flow.set('zigbee_path_scan__test',{transaction:msg.payload.transaction,pending:true,at:msg.monitor_now});return msg;`,outputs:1,x:2800,y:5100,wires:[[id('test_seed_out')]]});
 o('test_seed_out','Mapa TESTE → fonte comum',id('test_seed_in'),3260,5100);
 i('test_seed_in','Receber mapa TESTE',id('test_seed_out'),id('map_normalize'),120,4510);
 const base='nodered-zigbee-route-test-teste_rota_59894ed5-'+t;
 for(const [index,y] of [[0,5180],[1,5260]])inject(id('test_hop_'+index),g,'TESTE: confirmar '+(index===0?'roteador intermediário':'dispositivo final'),[{p:'payload',v:JSON.stringify({status:'ok',transaction:base+'-hop-'+index}),vt:'json'},{p:'topic',v:'zigbee2mqtt/bridge/response/device/configure',vt:'str'},{p:'_zigbee_test',v:'true',vt:'bool'},{p:'monitor_now',v:String(t+3000+index*1000),vt:'num'}],2850,y,[[id('test_hop_out_'+index)]]);
 for(const [index,y] of [[0,5180],[1,5260]]){o('test_hop_out_'+index,'Configure TESTE → resposta comum','zigbee_route_response_in',3250,y);get('zigbee_route_response_in').links.push(id('test_hop_out_'+index));}
 inject(id('test_policy'),g,'TESTE: configurar caminho isolado',[{p:'payload',v:JSON.stringify(policy),vt:'json'},{p:'_zigbee_test',v:'true',vt:'bool'}],2850,4280,[[id('test_policy_out')]]);
 o('test_policy_out','CONFIG TESTE → validador',id('test_policy_in'),3260,4280);
 i('test_policy_in','Receber CONFIG TESTE',id('test_policy_out'),id('policy'),500,4220);
}
