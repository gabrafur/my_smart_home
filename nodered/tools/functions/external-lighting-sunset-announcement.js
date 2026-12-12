const result = msg.external_sunset_result;
if (result.outcome === 'all_confirmed') {
    msg.notify_text = 'Pôr do sol. A iluminação externa foi ligada.';
    return msg;
}

const labels = {
    lampada_varanda: 'a luz da varanda',
    lampadas_garagem: 'as luzes da garagem',
    refletores_jardim: 'os refletores do jardim',
    abajour_sala_de_estar: 'o abajur da sala'
};
const list = new Intl.ListFormat('pt-BR');
const names = verdict => list.format(result.targets.filter(target => target.verdict === verdict).map(target => labels[target.id]));
const confirmed = names('confirmed');
const failed = names('failed');
const mismatch = names('mismatch');
const missing = names('no_report');
msg.notify_text = [
    'Pôr do sol.',
    confirmed ? `O acendimento foi confirmado para ${confirmed}.` : 'Nenhuma luz teve o acendimento confirmado.',
    failed ? `Houve falha no comando para ${failed}.` : '',
    mismatch ? `Foi informado o estado desligado para ${mismatch}.` : '',
    missing ? `Fiquei sem confirmação para ${missing}.` : ''
].filter(Boolean).join(' ');
return msg;
