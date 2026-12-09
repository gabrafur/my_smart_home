# Reparo manual para uma entrada compartilhada

[Português](ICLOUD_WAITING_REPAIR.md) · [English](ICLOUD_WAITING_REPAIR.en.md)

A [candidata de reautenticação](../scripts/raspberry-mcp/icloud-waiting-repair-candidate/manifest.json) trata a entrada que chega a `waiting_for_user` com `delivery_unknown` e fica sem um formulário acessível. Depois de carregar a correção, o Home Assistant oferece um formulário por entrada iCloud carregada, mesmo quando dois perfis de presença usam a mesma conta. Abrir o formulário não solicita login, código nem posição. Cancelar mantém o bloqueio e as atualizações seguintes dessa entrada não reabrem o formulário.

O pacote no repositório é uma proposta para cadastro. Antes da publicação, confira a base, os hashes dos arquivos e o patch inverso do manifesto. O executor precisa admitir o contêiner e a imagem atuais e reconhecer o formato da prova que o adaptador emite. Valide a revisão cadastrada com `validate_icloud_deployment` e obtenha a confirmação da interface para aplicar. Se o contêiner fixado já foi substituído, a inspeção falha antes da comparação da base. O patch de diagnóstico do MCP dá a essa falha o código `sealed_container_inspection_failed`.

Para o aceite, abra o reparo da entrada em **Configurações → Dispositivos e serviços**, confirme que só há um formulário para a conta e cancele. Verifique que o estado continua bloqueado. Após reautenticar manualmente, compare em cada perfil a hora original da posição do Buscar com a hora anterior. Observe a seleção do iCloud quando o aplicativo perder a elegibilidade em uso normal. A hora de atualização de uma entidade, sozinha, não comprova uma posição nova.

Para reverter, confira os hashes de destino e use a reversão vinculada à mesma publicação pela rota aprovada. Restaure o arquivo do adaptador, preserve os três armazenamentos de autenticação e confira o hash original e a prova do código carregado. O teste acompanha a árvore de fontes. O pacote não instala jobs nem altera o pré-voo diário de compatibilidade da imagem.
