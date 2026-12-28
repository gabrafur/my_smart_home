# Arquivo de registros do Node-RED

**Português (Brasil)** | [English](evidence-archive.en.md)

`evidence_archive.py` tira dos registros ativos do administrador do Node-RED o
que já não pode mudar uma decisão. O administrador recusa trabalho novo ao chegar
a 2.048 arquivos de sessão ou 1.024 provas de conexão. As operações não têm teto,
mas exigem 10 GiB livres no disco. O programa
só move: nunca apaga nem altera um registro. Mover libera a cota ativa.

| Registro | Sai quando | Fica sempre |
|---|---|---|
| Operações | contém só `plan.json` há mais de 24 horas | qualquer operação inspecionada, com atestados, tentada, aplicada, validada ou incerta |
| Sessões | o encerramento foi confirmado há mais de 7 dias | sessão sem confirmação ou citada por outro registro |
| Provas de conexão | nenhum registro ativo a cita e ela tem mais de 24 horas | prova citada por sessão, operação ou recuperação ativa |

O destino é `/var/lib/raspberry-nodered-admin-archive`, do root, com permissão
`0700`. O programa usa as cinco travas do administrador, sem esperar, e as solta a cada
dois segundos de trabalho. Se alguma estiver ocupada, ele tenta de novo
alguns segundos depois, até 30 vezes por execução. Um nome ou arquivo
inesperado interrompe tudo antes de qualquer movimento.

Comandos, como root: `check` mostra o que sairia, `archive` move e
`restore TIPO ID` devolve um registro (`operations`, `sessions` ou `peer`).
Desative o timer antes de `restore`, ou o registro sai de novo. Um ID usado outra
vez guarda os dois registros. Para o administrador, uma operação arquivada passa a
constar como `operation_missing`.

O timer `raspberry-nodered-evidence.timer` roda às 4h20 e às 12h20 de Brasília,
com limites de CPU, memória e tarefas. A instalação segue a
[política de implantação](../../../AGENTS.md). Para reverter, desative o timer e
devolva os registros com `restore`.
