# Prévia da atualização isolada dos dois brokers

[Português (principal)](broker-pair-preview.md) · [English](broker-pair-preview.en.md)

Execute `python3 -B scripts/raspberry-mcp/broker-pair-preview.py --rehearse`
no checkout da candidata. O ensaio usa cópias temporárias e confirma troca,
preservação de metadados, reversão a frio e recusa diante de alteração local.
As antes-imagens vêm de revisões do Git fixadas. O ensaio funciona depois do
commit da candidata quando o checkout possui essas revisões.
Execute o mesmo programa com `--preview` em um contexto de leitura já admitido
para os dois alvos instalados. A prévia confere os quatro SHA-256 fixados,
compila as candidatas sem executá-las, lê identidade do arquivo e saúde
das unidades. Os dois modos retornam JSON. O programa só escreve no diretório
temporário do ensaio.

## Entrega ao mantenedor

1. Anexe o JSON da prévia e do ensaio à operação que o executor admitido
   apresentar na interface. O escopo da proposta são os dois arquivos
   `broker.py` identificados na prévia. A aprovação deve vincular os hashes e
   os alvos. Se a interface não oferecer esse escopo e uma reversão equivalente,
   encerre na prévia.
2. Sob exclusão mútua de manutenção autorizada, confirme novamente os hashes,
   metadados e saúde dos dois alvos, com ambas as coletas ociosas. Guarde
   antes-imagens independentes em armazenamento privado do operador, com
   hash, proprietário, grupo, modo e atributos estendidos. Preserve os
   recibos e o estado dos brokers. Uma divergência bloqueia a troca.
3. No efeito admitido, prepare ambos os arquivos no mesmo sistema de arquivos
   de seus destinos, confira bytes e metadados e registre a intenção antes do
   primeiro rename. Releia a identidade de cada alvo imediatamente antes do
   rename e confira o resultado depois. O rename é atômico por arquivo.
   Registre o resultado de cada alvo no mesmo recibo. Se houver interrupção
   ou resultado incerto, consulte o mesmo recibo e compare ambos os arquivos
   com os hashes da prévia antes de decidir. Suspenda a operação diante de
   qualquer estado divergente. A troca não requer iniciar unidades ou recarregar
   o systemd.
4. Para a reversão a frio, use o mesmo escopo e compare todos os alvos com o
   estado reconciliado. Restaure somente os arquivos que ainda correspondam à
   candidata instalada pela operação. Confira o hash e os metadados da
   antes-imagem e registre o resultado no mesmo recibo. Preserve qualquer
   alteração posterior e mantenha o recibo aberto se houver divergência.

## Verificação após a coleta natural

- Espere os timers existentes e confira o sucesso da execução natural, os
  hashes carregáveis e o avanço de `observed_at` na amostra. A gravação de
  `written_at` sozinha não comprova observação nova.
- Pelo MCP, compare `collector_recovery` em `status`, somente se disponível
  ao perfil já admitido, com o `observed_at` do retrato. Essa consulta usa o
  registro de observações do coletor. O carimbo e a idade devem corresponder
  à amostra, com tolerância de arredondamento e de tempo entre leituras.
- Leia `sensor.roteador_internet` em `ha_states_read`. Se a resposta ainda
  declarar `age_basis=home_assistant_last_report`, registre a idade WAN da
  projeção como pendente. A correção dos dois brokers muda a prova de frescor
  do coletor, enquanto o relógio publicado por `ha_states_read` pertence a
  outra superfície.
- Use o replay isolado dos testes dos brokers para confirmar amostra antiga,
  campo WAN indeterminado e WAN explicitamente desconectada. Compare a
  lacuna prolongada com o limiar de 900 segundos. Preserve os alarmes do
  kernel do SSD e o diagnóstico de lacuna de coleta.
