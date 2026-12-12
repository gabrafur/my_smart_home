# Arquivo local do journal do Raspberry

O timer copia o journal de sistema local para `/var/lib/raspberry-journal-archive`
em lotes de até 1.024 entradas. A pasta é privativa do root e fica fora de
`/var/log`, que o DietPi limpa periodicamente. O serviço limita CPU, I/O,
memória, tempo e o volume lido em cada execução.

Cada diretório numerado guarda um arquivo `journal.export.gz` no formato de
exportação do systemd e o cursor correspondente. A próxima captura começa após
esse cursor. Se o journal de origem já perdeu o cursor, a captura recomeça no
trecho ainda disponível e deixa um arquivo `coverage` com essa ocorrência. Um
boot ou a rotação do journal em RAM pode deixar uma lacuna entre capturas.

O arquivo deixa de crescer antes de 256 MiB e preserva os lotes anteriores.
`journalctl -u raspberry-journal-archive.service` indica o motivo de uma captura
ignorada ou com erro. As mensagens do journal são privadas e devem permanecer
fora do repositório e de canais públicos.
