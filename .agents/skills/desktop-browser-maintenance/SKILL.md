---
name: desktop-browser-maintenance
description: Access Eva directly from the Raspberry browser, diagnose access and authentication, or use an explicitly authorized existing Windows browser for catalogue refresh and assistant chat tests.
---

<!-- lang: en -->

## Direct Raspberry access

Prefer the Raspberry route for Eva checks. When the owner excludes the desktop, do not invoke its SSH transport, wake it, or copy its cookies. Use the existing system Chromium with an independent persistent profile. Its ChatGPT login is separate from the desktop browser and from the Codex CLI account.

First inspect the private interactive session metadata. If its recorded processes are alive, use that existing graphical browser and the native UI procedure below instead of launching the probe. Capture with `scrot -o` so repeat inspections overwrite the intended capture rather than silently creating a suffixed file. Verify the visible address and target conversation before sending. A transient unavailable-conversation screen can clear after normal interactive verification; do not declare the saved URL obsolete from that screen alone.

For owner login or recurring Cloudflare challenges, use the normal Chromium launched by the private `interactive.py`, without Playwright. Preserve an existing healthy session. The Playwright probe is optional diagnostics, not the default authentication route: run `xvfb-run -a node scripts/eva-browser-probe.cjs` only when no browser owns the profile, with `headless: false` in the private configuration. Use graphical Chromium for the authenticated profile; switching to headless can trigger a fresh access challenge. The machine-private runtime lives under `$HOME/.local/share/eva-direct-browser/`: `config.json` contains `url` (the exact owner-provided Eva URL), `executablePath` (the installed Chromium), and `profile` (an absolute private profile directory). Obtain the URL from the existing private target configuration when available; never publish it. The runtime also contains a pinned `playwright-core` installation and private operation receipts. Install missing dependencies only when authorized and within the host resource limits; reuse system Chromium rather than downloading another browser.

The probe uses local browser automation without opening a debugging listener, sending a message, or contacting the desktop. It records HTTP status, target matching and access classification, without printing conversation text. DOM and screenshots stay private. Inspect its result before proceeding:

- `access_challenge`: the site is displaying an access challenge; stop and report the block. Do not call the page healthy or attempt to bypass the challenge.
- `login_required`: the Raspberry profile needs the owner's normal interactive login. Do not request passwords, reuse desktop cookies, or assume Codex authentication grants ChatGPT access.
- `target_ui_detected`: the exact target and a chat composer are visible; this proves interface access only.
- `conversation_unavailable`: the site says the conversation cannot be opened. Verify the current owner-provided link and account access; do not infer deletion or recreate the assistant.
- `unverified_page` or `browser_error`: preserve the receipt and report the uncertainty.

An HTTP 200 or page shell does not prove authentication, a response from Eva, MCP execution, or autonomous operation. An authorized functional test needs a separate single-send action with durable intent, target verification, response readback, and independent tool receipts. The probe deliberately does not send. If interactive login is required, arrange an owner-accessible local graphical session separately; the probe does not expose the profile over the network.

The installed machine-private `interactive.py` in the same runtime directory provides an owner-operated Chromium session using Xvfb, password-protected x11vnc and noVNC. Both listeners bind to loopback; access uses a private Tailscale Serve HTTPS proxy, never Funnel. Inspect `interactive-session.json` for readiness and expiry; its password is private. The session expires after one hour and closes its processes and proxy. It holds `probe.lock`: do not run another browser concurrently or remove the lock while the session is alive. After the owner finishes verification and login, preserve that live browser: inspect its screen using `scrot` and use `xdotool` for authorized native UI interaction with its existing DISPLAY and XAUTHORITY. Keep captures private. Restarting the browser or switching to Playwright/headless can trigger another challenge even when login cookies persist. Only stop the supervisor with SIGINT when the interactive work is finished, and wait for cleanup before launching another browser. Do not treat remote-screen availability as proof of Eva access.

## Eva acceptance after MCP deployment

After each deployment that changes Raspberry plugin capabilities, use Eva's
authenticated graphical session to exercise a previously blocked capability.
Verify separately the catalogue, the tool call actually executed, and its result
with an independent server receipt. Record the deployed version/hash, a unique
reference and the limits of the evidence. A visible tool or textual reply alone
does not prove execution; missing correlation remains pending. Preserve uncertain
intents and inspect the same operation rather than resending it.

Use admitted observation or dry-run operations. Household effects, new access and
equipment tests still require their specific authorizations and interface
confirmations. Do not duplicate repairs to test a capability. Keep the browser
open and preserve existing drafts and unrelated conversation state.

## Existing Windows desktop route

Use the existing desktop transport and logged-in browser only when the owner has authorized that route for the current request. Consult the private runtime at `.local-state/desktop-browser-tool/AUTHORIZATION.md` and `tool.py`; these files are machine-local and must not be published. Do not copy account identifiers, browser content, authorizations or credentials into public memory.

Run `python3 -B .local-state/desktop-browser-tool/tool.py status` first. The fixed `selection-test` action checks interactive tab selection and restores the prior selection. It returns an operation ID; poll that exact ID using `inspect --operation-id ID` until terminal. An uncertain result permits inspection only. The helper prevents a new test while an earlier operation remains nonterminal or unknown.

The proven interactive route uses the existing SSH configuration with strict host-key verification, a short encoded PowerShell bootstrap with a hash-checked stdin payload, and a one-time task under the existing interactive user with a limited token. Do not enable a debugging listener, weaken host-key checks or launch a second browser profile to reach account data.

Tab selection proves UI control only. Catalogue refresh and assistant messages require their own bounded, target-checked action and post-action verification. The current fixed helper does not implement those actions. For an authorized follow-up, prepare a task-specific interactive runner, verify the exact target page and relevant controls, and record a durable intent before the single effect. Inspect an uncertain send instead of resending it. Keep test prompts explicit about being diagnostics, avoid sensitive data, and verify the assistant response and real tool receipts. A page shell or accepted webhook is insufficient.

The owner may authorize use of the desktop ChatGPT/Codex clients for extra compute. Check actual availability and repository rules first; do not claim subagents, GPU inference or remote processing without execution evidence. Keep residential host load within its current limits and leave unrelated services and browser state intact.

<!-- lang: pt-BR -->

## Acesso direto pelo Raspberry

Prefira a rota do Raspberry para verificações da Eva. Quando o proprietário excluir o desktop, não acione seu transporte SSH, não o acorde nem copie seus cookies. Use o Chromium do sistema já existente com um perfil persistente independente. O login do ChatGPT nele é separado do navegador do desktop e da conta do Codex CLI.

Primeiro inspecione os metadados privados da sessão interativa. Se os processos registrados estiverem vivos, use esse navegador gráfico existente e o procedimento de UI nativa abaixo, em vez de iniciar o probe. Capture com `scrot -o` para que inspeções repetidas sobrescrevam a captura pretendida, em vez de criar silenciosamente um arquivo com sufixo. Verifique o endereço visível e a conversa-alvo antes de enviar. Uma tela transitória de conversa indisponível pode sumir após a verificação interativa normal; não declare a URL salva obsoleta só por essa tela.

Para login do proprietário ou desafios recorrentes do Cloudflare, use o Chromium normal iniciado pelo `interactive.py` privado, sem Playwright. Preserve uma sessão saudável existente. O probe Playwright é diagnóstico opcional, não a rota padrão de autenticação: rode `xvfb-run -a node scripts/eva-browser-probe.cjs` só quando nenhum navegador for dono do perfil, com `headless: false` na configuração privada. Use o Chromium gráfico para o perfil autenticado; trocar para headless pode disparar um novo desafio de acesso. O runtime privado da máquina fica em `$HOME/.local/share/eva-direct-browser/`: `config.json` contém `url` (a URL exata da Eva fornecida pelo proprietário), `executablePath` (o Chromium instalado) e `profile` (um diretório de perfil privado absoluto). Obtenha a URL da configuração-alvo privada existente quando houver; nunca a publique. O runtime também contém uma instalação fixada de `playwright-core` e recibos privados de operação. Instale dependências ausentes só quando autorizado e dentro dos limites de recursos do host; reuse o Chromium do sistema em vez de baixar outro navegador.

O probe usa automação local do navegador sem abrir listener de depuração, enviar mensagem ou contatar o desktop. Ele registra o status HTTP, a correspondência do alvo e a classificação de acesso, sem imprimir o texto da conversa. DOM e capturas ficam privados. Inspecione o resultado antes de prosseguir:

- `access_challenge`: o site está exibindo um desafio de acesso; pare e relate o bloqueio. Não chame a página de saudável nem tente contornar o desafio.
- `login_required`: o perfil do Raspberry precisa do login interativo normal do proprietário. Não peça senhas, não reutilize cookies do desktop nem presuma que a autenticação do Codex dá acesso ao ChatGPT.
- `target_ui_detected`: o alvo exato e um compositor de chat estão visíveis; isso prova apenas acesso à interface.
- `conversation_unavailable`: o site diz que a conversa não pode ser aberta. Verifique o link atual fornecido pelo proprietário e o acesso da conta; não deduza exclusão nem recrie o assistente.
- `unverified_page` ou `browser_error`: preserve o recibo e relate a incerteza.

Um HTTP 200 ou o esqueleto da página não prova autenticação, resposta da Eva, execução do MCP nem operação autônoma. Um teste funcional autorizado exige uma ação separada de envio único com intenção durável, verificação do alvo, leitura da resposta e recibos independentes das ferramentas. O probe deliberadamente não envia. Se for preciso login interativo, providencie à parte uma sessão gráfica local acessível ao proprietário; o probe não expõe o perfil pela rede.

O `interactive.py` privado instalado no mesmo diretório de runtime oferece uma sessão Chromium operada pelo proprietário, usando Xvfb, x11vnc protegido por senha e noVNC. Os dois listeners ficam em loopback; o acesso usa um proxy HTTPS privado do Tailscale Serve, nunca Funnel. Inspecione `interactive-session.json` para prontidão e expiração; sua senha é privada. A sessão expira após uma hora e encerra seus processos e o proxy. Ela mantém `probe.lock`: não rode outro navegador ao mesmo tempo nem remova a trava enquanto a sessão estiver viva. Depois que o proprietário terminar a verificação e o login, preserve esse navegador vivo: inspecione a tela com `scrot` e use `xdotool` para interação autorizada com a UI nativa usando o DISPLAY e o XAUTHORITY existentes. Mantenha as capturas privadas. Reiniciar o navegador ou trocar para Playwright/headless pode disparar outro desafio mesmo com cookies de login persistidos. Só pare o supervisor com SIGINT quando o trabalho interativo terminar, e aguarde a limpeza antes de iniciar outro navegador. Não trate a disponibilidade da tela remota como prova de acesso à Eva.

## Aceite da Eva depois de deploy do MCP

Depois de cada deploy que mude capacidades do plugin do Raspberry, use a sessão
gráfica autenticada da Eva para exercitar uma capacidade antes bloqueada.
Verifique separadamente o catálogo, a chamada de ferramenta realmente executada e
seu resultado com um recibo independente do servidor. Registre a versão/hash
implantada, uma referência única e os limites da evidência. Uma ferramenta visível
ou uma resposta textual sozinha não prova execução; correlação ausente fica
pendente. Preserve intenções incertas e inspecione a mesma operação em vez de
reenviá-la.

Use operações de observação admitidas ou dry-run. Efeitos na casa, acessos novos e
testes de equipamento continuam exigindo suas autorizações específicas e
confirmações na interface. Não duplique reparos para testar uma capacidade.
Mantenha o navegador aberto e preserve rascunhos existentes e o estado de
conversas não relacionadas.

## Rota do desktop Windows existente

Use o transporte do desktop existente e o navegador já logado só quando o proprietário tiver autorizado essa rota para o pedido atual. Consulte o runtime privado em `.local-state/desktop-browser-tool/AUTHORIZATION.md` e `tool.py`; esses arquivos são locais da máquina e não devem ser publicados. Não copie identificadores de conta, conteúdo do navegador, autorizações ou credenciais para a memória pública.

Rode `python3 -B .local-state/desktop-browser-tool/tool.py status` primeiro. A ação fixa `selection-test` verifica a seleção interativa de aba e restaura a seleção anterior. Ela devolve um ID de operação; consulte exatamente esse ID com `inspect --operation-id ID` até um estado terminal. Um resultado incerto permite apenas inspeção. O helper impede um novo teste enquanto uma operação anterior continuar não terminal ou desconhecida.

A rota interativa comprovada usa a configuração SSH existente com verificação estrita de chave de host, um bootstrap PowerShell curto e codificado com payload em stdin verificado por hash, e uma tarefa única sob o usuário interativo existente com token limitado. Não habilite listener de depuração, não enfraqueça a verificação de chave de host nem abra um segundo perfil de navegador para chegar a dados da conta.

A seleção de aba prova apenas controle da UI. Atualização de catálogo e mensagens ao assistente exigem sua própria ação delimitada, com alvo verificado e verificação após a ação. O helper fixo atual não implementa essas ações. Para uma continuação autorizada, prepare um executor interativo específico da tarefa, verifique a página-alvo exata e os controles relevantes e registre uma intenção durável antes do efeito único. Inspecione um envio incerto em vez de reenviá-lo. Mantenha os prompts de teste explícitos quanto a serem diagnósticos, evite dados sensíveis e verifique a resposta do assistente e os recibos reais das ferramentas. O esqueleto de uma página ou um webhook aceito não basta.

O proprietário pode autorizar o uso dos clientes ChatGPT/Codex do desktop para capacidade extra de processamento. Verifique primeiro a disponibilidade real e as regras do repositório; não afirme subagentes, inferência em GPU ou processamento remoto sem evidência de execução. Mantenha a carga do host residencial dentro dos limites atuais e deixe intactos serviços não relacionados e o estado do navegador.
