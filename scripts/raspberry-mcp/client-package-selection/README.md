# Seleção do pacote do cliente MCP

O seletor Root precisa preservar os metadados dos provedores de componentes e
de releases preparados ao trocar um pacote de continuação. A compatibilidade
aceita apenas a mudança da referência de um alvo MCP já autorizado. Os demais
alvos, concessões, requisitos de confirmação e metadados permanecem iguais.
A troca exige base inativa e os quatro hashes anteriores do pacote inscrito.

O instalador deriva a correção de uma cópia da fonte instalada, atualiza os
dois manifestos que fixam essa fonte e mantém os arquivos anteriores em área
privada. Execute a partir de um diretório revisado, protegido pelo Root, com
`python3 -I -S -B install.py prepare`. Passe o digest retornado em
`install.py apply --plan-sha256`, confira com `install.py verify` e use o mesmo
digest em `install.py rollback --plan-sha256` para reverter essa revisão exata.
Essa instalação atualiza o seletor. A inscrição e a confirmação das operações
continuam pelo ciclo nativo do pacote.

Teste sintético no repositório com
`node --test scripts/raspberry-mcp/client-package-selection.test.mjs`.
