# Monitoramento e notificações das VPNs

[Português (principal)](VPN_HEALTH_NOTIFICATIONS.md) · [English](VPN_HEALTH_NOTIFICATIONS.en.md)

O tab `monitoramento_vpn` acompanha as VPNs instaladas no host residencial e
notifica quando um túnel deixa de operar mesmo com a internet disponível. São
duas: o Tailscale, papel lógico `vpn_primary`, e o ZeroTier, reserva, papel
`vpn_backup`. Cada uma tem incidente, avisos e sensores próprios.

## Arquitetura

O Node-RED roda em container e não recebe acesso privilegiado ao serviço de VPN
do host. O publicador `scripts/vpn-health-publisher.mjs` executa no host uma vez
por minuto, consulta somente o estado local das VPNs e publica no tópico
retained <code>nodered&#47;infrastructure&#47;vpn&#47;host-health</code> um documento
sanitizado.

O relatório contém apenas papel lógico, tipo da VPN, estado booleano, motivo
normalizado e horário, mais a lista `key_expiry` descrita abaixo. Endereços,
nomes de host, usuários, tags e topologia da tailnet nunca entram no MQTT, nos
flows, nos logs públicos ou no Git. O instalador
idempotente `scripts/install-vpn-health-monitor-cron.sh` mantém o bloco do
`crontab` e usa `flock` para impedir sobreposição.

## Decisão e notificações

O tab combina o relatório do host com o estado retained produzido pelo tab
`monitoramento_internet`:

- internet diferente de `online`: a falha da VPN fica suprimida, pois o alerta
  causal já pertence ao monitor de internet;
- internet `online` e VPN indisponível por dois minutos: abre um incidente;
- relatório do host sem atualização por três minutos: abre incidente de
  telemetria, desde que a internet permaneça online;
- VPN saudável por um minuto após incidente: envia recuperação;
- incidente aberto é deduplicado e só repete após 24 horas;
- duas avaliações simultâneas da mesma VPN geram um só aviso: cada aviso avança
  a revisão (`rev`) do estado, e a avaliação que começou antes dele para sem gravar.

Esses tempos são definidos uma única vez no grupo visual de política: falha
120 s (limite 1–600), recovery 60 s (1–300), relatório stale 180 s (30–900) e
lembrete 86.400 s (300–172.800). Um valor inválido é rejeitado sem substituir
a última política válida. Supressão pela internet, saúde do relatório,
confirmação, incidente aberto, lembrete e recovery são `switch` nomeados; o
JavaScript remanescente apenas valida o schema, aplica a mutação atômica de
estado ou adapta os três tópicos MQTT.

Queda e recuperação usam três hubs independentes: notificação persistente no
Home Assistant, duas chamadas móveis com um destinatário explícito em cada uma
e anúncio no target lógico Alexa. Na recuperação, o hub persistente apenas
remove o alerta da queda; nenhum aviso de "recuperada" fica no Home Assistant. O estado também é publicado via MQTT Discovery como
`binary_sensor.vpn_primary_connection` e
`sensor.vpn_primary_connection_state`, com os equivalentes `vpn_backup` para o
ZeroTier. A VPN reserva só entra na avaliação depois do primeiro relatório do
host que a cita.

## ZeroTier, a VPN reserva

O ZeroTier dá um segundo caminho ao SSH e ao Home Assistant quando o Tailscale
falha. O programa lê configuração que vem de um controlador externo, então roda
com o mínimo de acesso. Os arquivos ficam em `scripts/zerotier/`:

- `zerotier-one.service` substitui a unidade do pacote: usuário próprio, sem
  root, só `CAP_NET_ADMIN` e `CAP_NET_RAW`, sem acesso aos arquivos da casa nem
  ao socket do Docker;
- `firewall.nft` só deixa passar TCP 22 e 8123 nas interfaces `zt*` e bloqueia
  encaminhamento. Sem essa tabela, o programa não inicia;
- `network.local.conf` (modelo em `network.local.conf.example`; a faixa real fica só
  no host) limita endereços e rotas do controlador à faixa do
  ZeroTier. O programa regrava esse arquivo e perde o limite, por isso a
  unidade o restaura a cada início;
- `scripts/zerotier-status-root.py` é o helper root de leitura, chamado pelo
  publicador com `sudo -n` e sem argumentos. Devolve só códigos de estado, sem
  ID de rede, endereço ou nome.

O pacote fica em hold. Um aparelho novo só entra depois que o proprietário marca
**Auth** na rede, no site do ZeroTier. O ID da rede não vai para o Git.

Regressões: `node nodered/tools/test-vpn-monitor-flow.mjs`,
`node --test scripts/vpn-health-publisher.test.mjs` e
`python3 -m unittest scripts/test_zerotier_status_root.py`.

## Validade das chaves do Tailscale

Cada aparelho da tailnet tem uma chave que vence (180 dias por padrão). Quando
ela vence, o aparelho é deslogado em silêncio: o servidor continua no ar, mas o
celular deixa de alcançá-lo e o app do Home Assistant parece fora do ar. Em
27/11/2026 isso aconteceu com o iPhone do proprietário.

O publicador inclui `key_expiry`: uma entrada por chave com vencimento, com
apenas `scope` (`host` para o Raspberry Pi, `device` para os demais),
`platform` (`ios`, `android`, `windows`, `macos`, `linux` ou `other`),
`shared` (aparelho de outra conta com acesso compartilhado) e `expires_at`.
Aparelhos sem vencimento (por exemplo, com "Disable key expiry") não aparecem.

A rotina fica no tab `atualizacoes_diarias`, grupo **VPN: validade das chaves
do Tailscale**, gerada por `nodered/tools/install-vpn-key-expiry-flow.mjs`
(chamado pelo gerador do tab):

- o `mqtt in` guarda só a lista sanitizada em contexto persistente;
- a avaliação roda todo dia às 09:00 e 120 s depois de o Node-RED subir;
- o parâmetro visual avisa a 14, 7, 3, 1 e 0 dias (`notify_days`) e ignora
  relatório com mais de 48 h (`report_max_age_hours`); a saúde do relatório
  continua com este tab `monitoramento_vpn`;
- cada chave abre um aviso persistente e um push no celular principal uma vez
  por faixa, pelo monitor global (alertas técnicos não vão ao celular
  secundário);
- chave renovada, com vencimento desativado ou fora da janela remove o aviso
  persistente, sem push;
- o texto diz qual aparelho (Raspberry Pi, plataforma ou compartilhado), a
  data, a consequência e como evitar (`login.tailscale.com` → Machines →
  Disable key expiry, ou entrar de novo no app).

Os botões `TESTE 1` a `TESTE 3` e o `RESET` usam contexto próprio e terminam no
dry-run do tab. Regressão: `node nodered/tools/test-vpn-key-expiry-flow.mjs`.

## Atualização noturna do Tailscale

O Tailscale carrega o acesso remoto (SSH, o Funnel do MCP e o app do Home
Assistant fora de casa), então tem etapa própria no tab `atualizacoes_diarias`,
grupo **Tailscale: versão nova, conferência do acesso remoto e volta
automática**, gerado por `nodered/tools/install-tailscale-update-flow.mjs`.
Ele não pega carona no `apt-get upgrade` da etapa DietPi.

- Todo dia às 05:30 o Node-RED pede a etapa `tailscale` pela ponte de updates.
  O host roda o helper root fixo `smart-home-tailscale-upgrade`
  (`scripts/tailscale-upgrade-root.py`, `sudo -n`, sem argumentos).
- O helper mantém o pacote `tailscale` em hold, para que a etapa DietPi não o
  troque, e atualiza só a lista apt do Tailscale. Só instala quando a
  candidata é mais nova que a versão instalada.
- Antes da troca, exige `tailscaled` ativo e backend `Running`, e guarda a
  configuração `serve`/`funnel`. Sem isso, recusa sem mudar nada.
- Depois da troca, exige em até 90 s: daemon ativo, backend `Running`, a versão
  nova e a mesma configuração `serve`/`funnel`. Se algo faltar, reinstala a
  versão anterior e confere de novo (`rollback=verified` ou `unconfirmed`).
- A linha de resultado traz só versões e códigos estáticos, sem peers,
  endereços, chaves ou nomes de máquina. Versão já atual é silenciosa. Falha
  avisa pelo observador global; com volta não confirmada, o aviso diz que o
  acesso remoto pode estar fora do ar.
- A etapa é independente: a falha dela não segura backups nem outras etapas.

Os botões `TESTE T1` a `T3` e o `RESET` usam contexto próprio e terminam no
dry-run do tab. Regressões: `node nodered/tools/test-tailscale-update-flow.mjs`,
`python3 -m unittest scripts/test_tailscale_upgrade_root.py` e o caso
`tailscale` de `scripts/daily-update-request.test.mjs`. O cliente Tailscale do
PC e do celular continua sendo atualizado pela loja ou pelo próprio app.

## Monitor existente de internet

O tab `monitoramento_internet` permanece responsável pela conectividade geral.
Ele exige três ciclos negativos contra três destinos independentes, abre uma
única notificação, exige dois ciclos positivos para recuperação e preserva o
dedupe após restart. A regressão isolada confirma que queda e recuperação
chegam aos hubs canônicos sem duplicação.

## Teste seguro

No tab `monitoramento_vpn`, execute na ordem:

1. `TESTE 1: reset`;
2. `TESTE 2: internet online`;
3. `TESTE 3: VPN offline`;
4. `TESTE 4: avaliar +121 s`;
5. `TESTE 5: VPN online`;
6. `TESTE 6: avaliar +61 s`.

Todos os efeitos terminam no dry-run compartilhado com `simulated: true` e
`dispatched: false`. Para o cenário negativo, use reset, `TESTE 2B: internet
offline`, VPN offline e avaliação: nenhuma notificação de VPN deve ser criada.

Validação e implantação:

```bash
node --test scripts/vpn-health-publisher.test.mjs
node nodered/tools/test-vpn-key-expiry-flow.mjs
npm --prefix nodered run flows:update-vpn-monitor
npm --prefix nodered run flows:update-daily-host-updates
npm --prefix nodered run flows:update-global-observer
npm --prefix nodered run flows:test-vpn-monitor
npm --prefix nodered run flows:validate-layout
npm --prefix nodered run flows:render-strict -- monitoramento_vpn
scripts/install-vpn-health-monitor-cron.sh
node scripts/vpn-health-publisher.mjs --publish
```

Uma VPN adicional exige um coletor sanitizado no publicador, papel lógico no
avaliador e regressões próprias. Não reutilize nomes, endereços ou peers reais
na configuração versionada.
