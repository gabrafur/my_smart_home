# Reparo manual para uma entrada compartilhada

[Português](ICLOUD_WAITING_REPAIR.md) · [English](ICLOUD_WAITING_REPAIR.en.md)

A [candidata de reautenticação](../scripts/raspberry-mcp/icloud-waiting-repair-candidate/manifest.json) trata a entrada que chega a `waiting_for_user` com `delivery_unknown` e fica sem um formulário acessível. Depois de carregar a correção, o Home Assistant oferece um formulário por entrada iCloud carregada, mesmo quando dois perfis de presença usam a mesma conta. Abrir o formulário não solicita login, código nem posição. Cancelar mantém o bloqueio e as atualizações seguintes dessa entrada não reabrem o formulário.

O pacote no repositório é uma proposta para cadastro. Antes da publicação, confira a base, os hashes dos arquivos e o patch inverso do manifesto. O executor precisa admitir o contêiner e a imagem atuais e reconhecer o formato da prova que o adaptador emite. Valide a revisão cadastrada com `validate_icloud_deployment` e obtenha a confirmação da interface para aplicar. Se o contêiner fixado já foi substituído, a inspeção falha antes da comparação da base. O patch de diagnóstico do MCP dá a essa falha o código `sealed_container_inspection_failed`.

Para o aceite, abra o reparo da entrada em **Configurações → Dispositivos e serviços**, confirme que só há um formulário para a conta e cancele. Verifique que o estado continua bloqueado. Após reautenticar manualmente, compare em cada perfil a hora original da posição do Buscar com a hora anterior. Observe a seleção do iCloud quando o aplicativo perder a elegibilidade em uso normal. A hora de atualização de uma entidade, sozinha, não comprova uma posição nova.

Para reverter, confira os hashes de destino e use a reversão vinculada à mesma publicação pela rota aprovada. Restaure o arquivo do adaptador, preserve os três armazenamentos de autenticação e confira o hash original e a prova do código carregado. O teste acompanha a árvore de fontes. O pacote não instala jobs nem altera o pré-voo diário de compatibilidade da imagem.

## Publicação de 11/12/2026

A correção foi publicada na `main` com o mesmo conteúdo revisado do patch `c992dfdc…` (reverso `0e8cf2cf…`, base `ea2290c9`). O Home Assistant carregou o código quando a Eva preparou e aplicou o reinício do contêiner `homeassistant` pelo MCP, com `service_prepare_restart` e `change_apply`. Depois da partida, o estado salvo da entrada compartilhada era `session_valid`, sem reparo de reautenticação aberto. Os rastreadores iCloud atualizaram em seguida.

Não use `deploy_icloud_manual_auth` com o contrato de outubro (`77a240c1…`). Esse contrato grava os 24 arquivos da integração a partir da release selada na época, o que desfaria as correções publicadas depois. Para usar essa rota, sele antes um contrato novo, com os arquivos atuais e o vínculo de sucessão à prova ativa.

Para retomar manualmente uma entrada bloqueada, abra o iCloud em **Configurações → Dispositivos e serviços** e use o formulário de reautenticação dessa entrada. Para reverter, aplique o patch inverso, confira o hash original de `native_bridge.py` e reinicie o Home Assistant pela mesma rota do MCP. Preserve os três armazenamentos de autenticação da entrada.
