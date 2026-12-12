# Saúde NVMe do SSD do sistema

[Português (principal)](RASPBERRY_PI_SSD_HEALTH.md) · [English](RASPBERRY_PI_SSD_HEALTH.en.md)

Desde 12/12/2026 o painel Sistema mostra a saúde do SSD do sistema (Kingston NV3 de 500 GB num
case USB com ponte Realtek RTL9210, `0bda:9210`). A ponte repassa o log SMART/Health do NVMe por
`smartctl -d sntrealtek`, o que exige `CAP_SYS_RAWIO`; por isso a leitura não cabe no coletor
passivo, que roda sem capacidade nenhuma.

- **Produtor**: unidade root `raspberry-ssd-smart.service` + timer de 5 min
  (`scripts/host-ssd-smart/`), confinada a `CAP_SYS_RAWIO`, `/dev/sda`, sem rede e com
  `ProtectSystem=strict`. Uma única leitura somente leitura
  (`smartctl -j -d sntrealtek -i -H -c -A -l error`, timeout de 30 s, `nice`/`ionice`, cerca de
  40 ms), nunca autoteste, firmware, escrita ou reset. Lê só quando o disco da raiz é `sda` atrás
  da ponte RTL9210; outro disco ou outra ponte vira `unsupported`, sem consulta.
- **Arquivo**: `ssd_smart.json` no diretório de status do host (`.throttling-status`, fora do Git), com `attempt` (instante, status,
  motivo), `sample` (última amostra válida, com `measured_at` = quando o disco respondeu),
  `valid_for_seconds` = 600 e a tendência dos erros de mídia. Serial, WWN, EUI-64 e NGUID são
  descartados antes de gravar. Uma leitura que falha não renova `measured_at`.
- **Classificação**: `raspberry_pi_health.py` publica `system_disk_smart_status` (`ok`, `stale`,
  `failed`, `unsupported`, `missing`), `system_disk_smart_reason` e
  `system_disk_smart_available`. Valores só com `ok`; fora disso as entidades ficam
  indisponíveis, nunca zero. O painel e o MCP não consultam o disco.
- **Entidades**: `sensor.raspberry_pi_system_disk_smart` (estado da coleta, com motivo,
  `measured_at`, `attempt_at` e validade), `sensor.raspberry_pi_system_disk_temperature`
  (temperatura composta do NVMe; não é CPU nem PMIC; `warning_threshold_c`/`critical_threshold_c`
  quando o SSD informa), `binary_sensor.raspberry_pi_system_disk_smart_critical` (bit de aviso
  crítico ou SMART reprovado), `sensor.raspberry_pi_system_disk_media_errors` (erros de mídia e
  integridade, com `increased_since_last_valid` e `last_increase_at`; separados dos erros USB e
  do kernel), `sensor.raspberry_pi_system_disk_wear` (Percentage Used: desgaste, não espaço
  ocupado), `sensor.raspberry_pi_system_disk_spare` (com `threshold_percent`) e os contadores
  `_data_written` (TB), `_power_on_hours` e `_unsafe_shutdowns`. Nenhuma delas gera aviso.
- **Campos**: os do log SMART/Health do NVMe (log page 02h). Nomes do libnvme
  (`struct nvme_smart_log`) e do JSON do smartctl: `critical_warning`;
  `temperature` (composta; o log guarda kelvin e o smartctl já entrega °C); `avail_spare` =
  `available_spare`; `spare_thresh` = `available_spare_threshold`; `percent_used` =
  `percentage_used`; `data_units_written` (unidades de 512.000 bytes); `power_on_hours`;
  `unsafe_shutdowns`; `power_cycles`; `media_errors`; `num_err_log_entries`; `warning_temp_time`;
  `critical_comp_time`. Os bits de `critical_warning` (`enum nvme_smart_crit`) saem decodificados
  no atributo `flags` do aviso crítico: `spare`, `temperature`, `degraded`, `media_read_only`,
  `volatile_memory_backup` e `pmr_read_only`; bit acima do 5 vira `reserved_bits`. Os limites
  térmicos (WCTEMP/CCTEMP) vêm do Identify Controller, não deste log.
- **Painel**: seção própria "Saúde do SSD (SMART)" na aba Servidor, ao lado de "Disco do
  sistema" (`row_span: 4`, medido no navegador a 1366, 1440 e 1920 px). À vista ficam temperatura
  (com 24 h), aviso crítico com os bits, erros de mídia (com o horário do último aumento, quando houver) e
  desgaste; estado da coleta (o motivo só quando a leitura não está ok), reserva e
  limite, total gravado, horas ligado e desligamentos não seguros ficam no cartão "Detalhes do
  SSD (SMART)". Em Saúde, o aviso crítico aparece em "Pede atenção" só quando liga.
- **Eva**: as nove entidades estão na semente do `ha_states_read` com `measured_at`; o broker
  usa esse atributo como instante da medição (`age_basis=producer_collected_at`), nunca o último
  relatório do Home Assistant.

Primeira leitura (12/12/2026): SMART aprovado, 40 °C, 0 % de desgaste, reserva 100 % (limite
10 %), 0 erro de mídia, cerca de 0,11 TB gravados, 7 desligamentos não seguros, 9 ciclos.
Limitações deste SSD: ele não informa limite térmico (WCTEMP/CCTEMP), então o painel não mostra
linha de limite. As horas ligado (6 h após dois dias de uso contínuo) contam só o tempo ativo do
controlador, por isso aparecem como contador, não como tempo real. O sensor de temperatura 2
(46 °C) não é usado.


## Instalar e reverter

Operador root `scripts/host-ssd-smart/install.py` (`prepare`, `apply`, `verify`, `rollback`), uma
invocação por verbo, com hashes fixados. `apply` instala o coletor e as duas unidades, roda a
primeira leitura e liga o timer; `rollback` desliga o timer e remove os arquivos e o
`ssd_smart.json`. Regressões: `scripts/host-ssd-smart/test_collect.py`,
`homeassistant/tests/test_system_disk_telemetry.py` (`SsdSmart`) e
`scripts/raspberry-mcp/ha-states/test_broker.py`.

Visão geral do monitoramento: [RASPBERRY_PI_SYSTEM_HEALTH.md](RASPBERRY_PI_SYSTEM_HEALTH.md).
