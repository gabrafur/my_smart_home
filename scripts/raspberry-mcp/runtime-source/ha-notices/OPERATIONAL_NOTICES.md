# Avisos operacionais persistentes

[Português (principal)](OPERATIONAL_NOTICES.md) · [English](OPERATIONAL_NOTICES.en.md)

O complemento `operational_notices.cjs` reconhece o aviso de crescimento de
armazenamento e os avisos de projeção e recuperação do Codex. Título exato e
corpo completo revisado produzem apenas códigos do catálogo
`operational_notice_templates.json`. O padrão usa `Área: assunto`, preserva
`TESTE — ` na entrada e formata a ocorrência do aviso de armazenamento em
negrito e horário local. Os corpos atuais exigem o rodapé fixo do produtor. A
detecção mantém os formatos históricos para avisos já ativos. Números e texto
de origem ficam ocultos. Sufixos e seções fora das formas revisadas mantêm a
redação conservadora.

O aviso de armazenamento informa uma solicitação de limpeza. Seu resultado
exige recibo separado. O aviso Codex descreve uma projeção de uso, sem comprovar
cota atual no provedor nem conclusão de tarefa. O escopo permanece limitado a
notificações persistentes, sem histórico completo dos pushes do celular.

Categoria, resumo legado, IDs, revisão e contadores de eventos permanecem
iguais. Recarregar o estado atual para enriquecer conteúdo não cria evento novo
e não renova assinatura nem orçamento. O sanitizador e catálogo compartilhados
com Node-RED ficam independentes deste complemento específico do coletor HA.

O leitor também reconhece o hash do identificador público exato
`raspberry_storage_health`, usado pelo produtor canônico. Quando faltam tokens
revisados do corpo, apresenta apenas a identificação do produtor e orienta a
consulta a `storage_health` em `maintenance_capabilities`. Não reconstrói
números, severidade ou texto desconhecido, nem infere limpeza ou recuperação.
Essa melhoria do leitor dispensa reiniciar o coletor e preserva a assinatura,
IDs, revisões e eventos. O erro de cobertura do corpo permanece explícito.

Implantar o catálogo e o leitor antes do produtor; validar todos os hashes e
dependências. Reiniciar somente o coletor de notificações, uma vez, após fechar
a cadeia. Preservar o cache e recibos. Resultado incerto exige reconciliação,
sem repetir restart, entrega ou aplicação. Os testes exercitam renderização
Python, sufixos privados, contratos antigos e conservação de revisões/eventos.
