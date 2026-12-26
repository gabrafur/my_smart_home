const result = msg.external_sunset_result;
const voice = msg.external_voice_request === true;
const off = result.expected === 'off';
if (!voice && result.targets.some(t => t.excluded)) {
    const summary = result.summary;
    const names = ids => result.targets.filter(t => ids.includes(t.id)).map(t => t.label).join(', ');
    msg.notify_text = [
        `Pôr do sol. ${summary.confirmed.length} de ${summary.active.length} alvos ativos confirmados.`,
        summary.new_failures.length ? 'Novas falhas: ' + names(summary.new_failures) + '.' : '',
        summary.out_of_service.length ? 'Temporariamente fora de serviço: ' + names(summary.out_of_service) + '.' : ''
    ].filter(Boolean).join(' ');
    return msg;
}
if (result.outcome === 'all_confirmed') {
    msg.notify_text = `${voice ? '' : 'Pôr do sol. '}A iluminação externa foi ${off ? 'desligada' : 'ligada'}.`;
    return msg;
}

const labels = {
    lampada_varanda: 'a luz da varanda',
    lampadas_garagem: 'as luzes da garagem',
    refletores_jardim: 'os refletores do jardim',
    abajour_sala_de_estar: 'o abajur da sala'
};
const list = new Intl.ListFormat('pt-BR');
// Only a voice request reaches this point with lamps out of service; one that answered counts as confirmed.
const out = target => target.verdict !== 'confirmed' && (result.summary?.out_of_service ?? []).includes(target.id);
const names = verdict => list.format(result.targets.filter(target => target.verdict === verdict && !out(target)).map(target => labels[target.id]));
const confirmed = names('confirmed');
const failed = names('failed');
const mismatch = names('mismatch');
const missing = names('no_report');
const unavailable = list.format(result.targets.filter(out).map(target => labels[target.id]));
const action = off ? 'desligamento' : 'acendimento';
msg.notify_text = [
    voice ? '' : 'Pôr do sol.',
    confirmed ? `O ${action} foi confirmado para ${confirmed}.` : `Nenhuma luz teve o ${action} confirmado.`,
    failed ? `Houve falha no comando para ${failed}.` : '',
    mismatch ? `Foi informado o estado ${off ? 'ligado' : 'desligado'} para ${mismatch}.` : '',
    missing ? `Fiquei sem confirmação para ${missing}.` : '',
    unavailable ? `Sem resposta e fora de serviço: ${unavailable}.` : ''
].filter(Boolean).join(' ');
return msg;
