import fs from 'node:fs';

const source = (name) => fs.readFileSync(new URL(`functions/${name}.js`, import.meta.url), 'utf8').trimEnd();

// Add notification-only branches to existing canonical decisions. Existing
// canvases, decisions, device effects and user-selected recipients stay intact.
export function installOperationalAlerts(flows) {
  const byId = new Map(flows.map(node => [node.id, node]));
  for (const [tab, prefix, origin] of [
    ['daily_host_updates_tab', 'operations_daily', 'atualizacoes_diarias'],
    ['host_memory_guardian_tab', 'operations_memory', 'guardiao_memoria_host'],
  ]) {
    if (!byId.has(tab)) continue;
    const groupId = `${prefix}_group`;
    const existing = byId.get(groupId);
    const bottom = Math.max(0, ...flows.filter(n => n.z === tab && n.type === 'group' && n.id !== groupId).map(n => n.y + n.h));
    const x = existing?.x ?? 64, y = existing?.y ?? bottom + 100;
    const members = [];
    const add = (id, type, name, dx, dy, rest = {}) => {
      const desired = { id: `${prefix}_${id}`, type, z: tab, g: groupId, name, x: x + dx, y: y + dy, wires: [], ...rest };
      const current = byId.get(desired.id);
      if (current) {
        const position = { x: current.x, y: current.y };
        Object.assign(current, desired, position);
      } else { flows.push(desired); byId.set(desired.id, desired); }
      members.push(desired.id);
      return desired.id;
    };
    const fn = (id, name, dx, dy, func, outputs, wires) => add(id, 'function', name, dx, dy, { func, outputs, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [], wires });
    const decisionLinkOut = (id, name, links, x, y) => {
      const desired = {
        id: `${prefix}_${id}`, type: 'link out', z: tab,
        g: 'host_memory_guardian_decision_group', name, mode: 'link', links,
        x, y, wires: [],
      };
      const current = byId.get(desired.id);
      if (current) {
        const position = { x: current.x, y: current.y };
        Object.assign(current, desired, position);
      }
      else { flows.push(desired); byId.set(desired.id, desired); }
      const decisionGroup = byId.get(desired.g);
      if (decisionGroup && !decisionGroup.nodes.includes(desired.id)) decisionGroup.nodes.push(desired.id);
      return desired.id;
    };
    const reaches = (id, target, seen = new Set()) => {
      if (id === target) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      const node = byId.get(id);
      if (!['link in', 'link out'].includes(node?.type)) return false;
      return (node.type === 'link out' ? node.links ?? [] : node.wires?.flat() ?? []).some(next => reaches(next, target, seen));
    };
    const branch = (nodeId, output, target) => {
      const node = byId.get(nodeId);
      if (!node?.wires?.[output]) throw new Error(`Missing operational decision: ${nodeId}/${output}`);
      if (node.type === 'link in') {
        // Fan out the named logical route at its senders, keeping both inputs
        // next to their consumers instead of drawing a cross-canvas wire.
        node.wires[output] = node.wires[output].filter(id => id !== target);
        const endpoint = byId.get(target);
        const input = add(`input_${target}`, 'link in', `Receber ${endpoint.name}`, 80, endpoint.y - y, {
          links: [...node.links], wires: [[target]],
        });
        for (const outId of node.links) {
          const out = byId.get(outId);
          if (!out.links.includes(input)) out.links.push(input);
        }
        return;
      }
      if (!node.wires[output].some(id => reaches(id, target))) node.wires[output].push(target);
    };
    const adapter = `${prefix}_adapt`;
    const update = origin === 'atualizacoes_diarias';
    const entry = (id, label, row, active, reason, message, messageEn, extra = {}) => {
      const { titleEn = update ? 'Updates: action required' : 'Server memory: needs attention', ...fields } = extra;
      return add(id, 'change', label, 300, 90 + row * 70, {
        rules: [{ t: 'set', p: 'operational_alert', pt: 'msg', to: JSON.stringify({
          source: origin, active, reason,
          title: update ? 'Atualização exige ação' : 'Memória do servidor exige atenção',
          message, severity: active ? 'warning' : 'resolved',
          translations: { en: { title: titleEn, message: messageEn } },
          ...fields,
        }), tot: 'json' }],
        action: '', property: '', from: '', to: '', reg: false, wires: [[adapter]],
      });
    };
    if (origin === 'atualizacoes_diarias') {
      const hacs = entry('hacs', 'Decisão recebida: auditoria HACS necessária', 0, true, 'hacs_audit_required',
        'Uma integração aguarda auditoria antes da atualização.', 'An integration is waiting for an audit before it can be updated.');
      const unknown = entry('unknown', 'Decisão recebida: fonte não classificada', 1, true, 'update_classification_required',
        'Uma atualização foi bloqueada e precisa ser classificada.', 'An update was blocked until its source can be classified.');
      const firmware = entry('firmware', 'Decisão recebida: firmware manual pendente', 2, true, 'firmware_approval_required',
        'Um firmware aguarda sua decisão de instalação.', 'A firmware update is waiting for you to decide whether to install it.');
      const firmwareAutomatic = entry('firmware_automatic', 'Automático habilitado: sem aprovação pendente', 5, false, 'firmware_automatic_enabled',
        'O firmware seguirá a atualização automática; não há aprovação pendente.',
        'The firmware will update automatically. No approval is pending.', { titleEn: 'Firmware: automatic update enabled' });
      const dependency = entry('dependency', 'Decisão recebida: dependência bloqueada', 3, true, 'dependency_policy_blocked',
        'Uma dependência vulnerável não pôde ser atualizada automaticamente. Revise o candidato e a política.',
        'A vulnerable dependency could not be updated automatically. What to do: review the candidate version and the update policy.');
      const resolved = entry('resolved', 'Estado canônico atual: encerrar aviso', 4, false, 'update_current',
        'A pendência de atualização foi resolvida.', 'The outstanding update issue was resolved.', { titleEn: 'Updates: issue resolved' });
      branch('daily_update_hacs_state', 0, hacs);
      branch('daily_update_unknown_in', 0, unknown);
      branch('daily_update_firmware_auto', 1, firmware);
      branch('daily_update_firmware_auto', 0, firmwareAutomatic);
      branch('daily_update_dependency_blocked_in', 0, dependency);
      branch('daily_update_inventory_state', 2, resolved);
      branch('daily_update_dependency_parse_result', 1, resolved);
    } else {
      const pressure = entry('pressure', 'Pressão sem ação segura: pedir intervenção', 0, true, 'memory_pressure',
        'A memória está sob pressão e o guardião não encontrou uma ação segura. Revise as sessões e processos em uso.',
        'The server is under memory pressure and the memory guardian found no safe action. What to do: review active sessions and processes.');
      const resolved = entry('resolved', 'Saudável ou recuperado: encerrar aviso', 2, false, 'memory_recovered',
        'A pressão de memória foi resolvida.', 'Server memory pressure has cleared.', { titleEn: 'Server memory: pressure cleared' });
      const failureIdentity = {
        subject: 'memory_guardian_failure',
        // The guardian failing is not a memory problem: its own title keeps it apart from memory pressure.
        title: 'Falha no guardião de memória do host',
        titleEn: 'Server memory guardian: failed',
        incident_key: 'host_memory_guardian_tab_host_memory_guardian_effect_error',
        persistent_incident_kind: 'node_error',
      };
      const failure = entry('failure', 'Falha do guardião: pedir intervenção', 1, true, 'memory_guardian_failure',
        'O guardião de memória do host falhou.', 'The server memory guardian failed.',
        { ...failureIdentity, severity: 'critical' });
      const failureResolved = entry('failure_resolved', 'Guardião saudável: encerrar falha', 3, false, 'memory_guardian_recovered',
        'O guardião voltou a produzir resultados válidos.', 'The server memory guardian is reporting valid results again.',
        { ...failureIdentity, titleEn: 'Server memory guardian: recovered', dismiss_if_absent_once: true });
      const pressureDecisionIn = add('pressure_decision_in', 'link in', 'Receber pressão canônica', 80, 300, {
        links: [`${prefix}_pressure_decision_out`], wires: [[`${prefix}_pressure_gate`]],
      });
      const failureIn = add('failure_in', 'link in', 'Receber falha canônica', 80, 160, {
        links: [`${prefix}_failure_out`], wires: [[failure]],
      });
      const recoveredIn = add('recovered_in', 'link in', 'Receber recuperação canônica', 80, 230, {
        links: [`${prefix}_recovered_out`], wires: [[resolved, failureResolved]],
      });
      const pressureDecisionOut = decisionLinkOut('pressure_decision_out', 'Pressão → lifecycle', [pressureDecisionIn], 4200, 465);
      const failureOut = decisionLinkOut('failure_out', 'Falha → lifecycle', [failureIn], 4200, 315);
      const recoveredOut = decisionLinkOut('recovered_out', 'Recuperação → lifecycle', [recoveredIn], 4200, 385);
      const pressureInput = add('pressure_accepted_in', 'link in', 'Receber pressão que exige ação', 80, 90, {
        links: [`${prefix}_pressure_accepted_out`], wires: [[pressure]],
      });
      const pressureOutput = add('pressure_accepted_out', 'link out', 'Pressão confirmada → aviso', 520, 300, {
        mode: 'link', links: [pressureInput],
      });
      const classify = add('pressure_gate', 'switch', 'Pressão exige intervenção humana?', 300, 300, {
        property: 'payload.status', propertyType: 'msg', rules: ['pressure_no_safe_duplicate', 'pressure_no_safe_candidate', 'candidate_active'].map(v => ({ t: 'eq', v, vt: 'str' })), checkall: 'false', repair: false, outputs: 3,
        wires: [[pressureOutput], [pressureOutput], [pressureOutput]],
      });
      branch('host_memory_guardian_status_switch', 6, pressureDecisionOut);
      for (const output of [0, 1]) branch('host_memory_guardian_status_switch', output, failureOut);
      for (const output of [2, 3, 4]) {
        branch('host_memory_guardian_status_switch', output, recoveredOut);
      }
    }
    const adaptId = fn('adapt', 'Normalizar aviso', 690, 160, source('operational-alert-adapt'), 1, [[`${prefix}_copy`]]);
    const lifecycleId = fn('lifecycle', 'Deduplicar aviso', 1080, 160, source('operational-alert-lifecycle'), 1, [[`${prefix}_alert_out`]]);
    const adaptNode = byId.get(adaptId);
    const lifecycleNode = byId.get(lifecycleId);
    fn('copy', 'Aviso PT / EN', (adaptNode.x + lifecycleNode.x) / 2 - x, adaptNode.y - y,
      source('operational-alert-copy'), 1, [[lifecycleId]]);
    add('alert_out', 'link out', 'Ação necessária → HA + celular principal', 1430, 160, { mode: 'link', links: ['global_observer_alert_to_dispatch_in'] });
    fn('reset', 'TESTE: limpar somente incidentes sintéticos', 1080, 360, 'flow.set("operational_action_alerts_v1__test", undefined); return null;', 0, []);
    add('test_reset', 'inject', 'TESTE 0: reset dos avisos', 690, 360, { props: [{ p: 'payload' }], payload: '', payloadType: 'date', repeat: '', crontab: '', once: false, onceDelay: 0.1, topic: '', wires: [[`${prefix}_reset`]] });
    if (origin === 'guardiao_memoria_host') {
      add('test_pressure', 'inject', 'TESTE: pressão sem ação segura', 300, 430, {
        props: [{ p: '_host_memory_guardian_test', v: 'true', vt: 'bool' }, { p: 'payload', v: JSON.stringify({ status: 'pressure_no_safe_candidate', request_id: 'synthetic-pressure', checked_at: '2026-01-01T00:00:00Z', test_mode: true }), vt: 'json' }],
        payload: '', payloadType: 'date', repeat: '', crontab: '', once: false, onceDelay: 0.1, topic: '', wires: [['host_memory_guardian_result_in']],
      });
    }
    add('instructions', 'comment', 'TESTE: reset → cenário manual do canvas → repetir → recuperação; conferir dry-run global', 760, 460, {
      info: 'Somente falhas e ações necessárias. Produção: HA persistente + resident_primary. Repetição e restart não reenviam o mesmo incidente; recuperação apenas remove o aviso. Testes usam memória separada e o terminal global simulated:true/dispatched:false.',
    });
    const desiredGroup = { id: groupId, type: 'group', z: tab, name: 'NOTIFICAÇÕES: ações necessárias, dedupe e recuperação', style: { label: true, color: '#d97706' }, nodes: members, x, y, w: 1580, h: 520 };
    if (existing) {
      existing.nodes = [...new Set([...existing.nodes, ...members])];
    } else { flows.push(desiredGroup); byId.set(groupId, desiredGroup); }
  }
  return flows;
}
