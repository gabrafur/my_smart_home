// Expressions for the vault's visual Change node. The incident lifecycle only
// supplies facts, so it remains independent of both translations.
const unit = {
  inactive: ["parado", "stopped"],
  failed: ["com falha", "failing"],
  activating: ["reiniciando", "restarting"],
  deactivating: ["parando", "stopping"],
  unknown: ["em estado desconhecido", "in an unknown state"],
};

const lock = {
  locked: ["O cofre está travado sem sessão guardada (trava completa ou reinício sem sessão)", "The vault is locked with no saved session (a full lock or a restart without a session)"],
  session_expired: ["A sessão do cofre expirou por inatividade ou por idade máxima", "The vault session expired after inactivity or reached its maximum age"],
  unauthenticated: ["A conta do Bitwarden foi desconectada do Raspberry", "The Bitwarden account was disconnected from the Raspberry Pi"],
  paused_home_assistant: ["O cofre foi travado pelo Home Assistant", "The vault was locked through Home Assistant"],
  paused_chatgpt: ["O cofre foi travado a pedido feito à Eva", "The vault was locked at a request to Eva"],
  paused_claude: ["O cofre foi travado a pedido feito ao Claude", "The vault was locked at a request to Claude"],
  paused_owner: ["O cofre foi travado pelo terminal do Raspberry", "The vault was locked from the Raspberry Pi terminal"],
};

const incident = {
  report: ["warning", "Cofre: monitor sem atualização",
    "O publicador de saúde do cofre não atualiza há pelo menos {stale} segundos; o estado do cofre não está sendo acompanhado.",
    "Vault: health reports stopped", "The vault health reporter has sent no updates for at least {stale} seconds. The vault is no longer being monitored."],
  broker: ["critical", "Cofre: serviço fora do ar",
    "O serviço do cofre está {unitPt} há pelo menos {seconds} segundos. Pedidos de login, rotação e organização do Bitwarden pelo ChatGPT, Codex, Dot ou Claude vão falhar.",
    "Vault: service down", "The vault service has been {unitEn} for at least {seconds} seconds. Bitwarden login, password rotation, and organisation requests from ChatGPT, Codex, Dot, or Claude will fail."],
  edge: ["critical", "Cofre: conector do Claude fora do ar",
    "O conector do Claude para o cofre está habilitado, mas {unitPt} há pelo menos {seconds} segundos; o Claude não alcança o cofre.",
    "Vault: Claude connector down", "The Claude vault connector is enabled but has been {unitEn} for at least {seconds} seconds. Claude cannot reach the vault."],
  tunnel: ["critical", "Cofre: túnel do ChatGPT fora do ar",
    "O túnel do ChatGPT para o cofre está habilitado, mas {unitPt} há pelo menos {seconds} segundos; o plugin do cofre não responde.",
    "Vault: ChatGPT tunnel down", "The ChatGPT vault tunnel is enabled but has been {unitEn} for at least {seconds} seconds. The vault plugin is unresponsive."],
  rotation: ["warning", "Cofre: rotação de senha exige atenção",
    "{reason} rotação(ões) não conseguiram salvar a senha nova no Bitwarden. A senha pendente foi preservada no item; peça ao agente o status da rotação antes de tentar de novo.",
    "Vault: password rotation needs attention", "{reason} password rotation(s) could not save the new password in Bitwarden. The pending password was retained in the item. What to do: Ask the agent for the rotation status before retrying."],
  session: ["warning", "Cofre: travado",
    "{lockPt}. Pedidos que usam o Bitwarden vão falhar até você {hintPt}.",
    "Vault: locked", "{lockEn}. Bitwarden requests will fail until the vault is unlocked. What to do: {hintEn}."],
};

const recovery = {
  report: ["resolved", "Cofre: monitor voltou a atualizar", "O publicador de saúde do cofre voltou a enviar o estado.",
    "Vault: health reports restored", "The vault health reporter is sending status updates again."],
  broker: ["resolved", "Cofre: serviço voltou", "O serviço do cofre voltou a funcionar. Se ele reiniciou, o cofre fica bloqueado até ser destravado.",
    "Vault: service restored", "The vault service is working again. If it restarted, the vault remains locked until it is unlocked."],
  edge: ["resolved", "Cofre: conector do Claude restabelecido", "O conector do Claude para o cofre voltou a funcionar.",
    "Vault: Claude connector restored", "Claude can connect to the vault again."],
  tunnel: ["resolved", "Cofre: túnel do ChatGPT restabelecido", "O túnel do ChatGPT para o cofre voltou a funcionar.",
    "Vault: ChatGPT tunnel restored", "The ChatGPT vault tunnel is working again."],
  rotation: ["resolved", "Cofre: rotação de senha resolvida", "Não há mais rotação com falha ao salvar no Bitwarden.",
    "Vault: password rotation recovered", "There are no remaining password rotations that failed to save in Bitwarden."],
  session: ["resolved", "Cofre: destravado", "O cofre foi destravado e voltou a aceitar pedidos. Se não foi você, trave pelo Home Assistant ou execute raspberry-vault lock no Raspberry.",
    "Vault: unlocked", "The vault was unlocked and is accepting requests again. If you did not unlock it, lock it through Home Assistant or run raspberry-vault lock on the Raspberry Pi."],
};

export const VAULT_NOTIFICATION_EXPRESSION = `(
  $reason := $string(vault.reason);
  $unit := $lookup(${JSON.stringify(unit)}, $reason);
  $unit := $exists($unit) ? $unit : ${JSON.stringify(unit.unknown)};
  $lock := $lookup(${JSON.stringify(lock)}, $reason);
  $lock := $exists($lock) ? $lock : ${JSON.stringify(lock.locked)};
  $hint := $reason = "unauthenticated" ?
    ["executar raspberry-vault login e depois raspberry-vault unlock no Raspberry", "Run raspberry-vault login and then raspberry-vault unlock on the Raspberry Pi"] :
    $substring($reason, 0, 7) = "paused_" ?
    ["usar o botão Destravar cofre de senhas no Home Assistant", "Use the Unlock password vault button in Home Assistant"] :
    ["executar raspberry-vault unlock no Raspberry", "Run raspberry-vault unlock on the Raspberry Pi"];
  $facts := {"reason": $reason, "stale": $string(policy.report_stale_s + policy.failure_confirm_s),
    "seconds": $string(policy.failure_confirm_s), "unitPt": $unit[0], "unitEn": $unit[1],
    "lockPt": $lock[0], "lockEn": $lock[1], "hintPt": $hint[0], "hintEn": $hint[1]};
  $render := function($text){$replace($text, /[{]([A-Za-z]+)[}]/, function($token){$lookup($facts, $token.groups[0])})};
  $text := $lookup($exists(notification.dismiss_id) ? ${JSON.stringify(recovery)} : ${JSON.stringify(incident)}, vault.key);
  $prefix := _vault_test ? "TESTE — " : "";
  $merge([notification, {"title": $prefix & $text[1], "message": $render($text[2]), "severity": $text[0],
    "translations": {"en": {"title": $prefix & $text[3], "message": $render($text[4])}}}])
)`;
