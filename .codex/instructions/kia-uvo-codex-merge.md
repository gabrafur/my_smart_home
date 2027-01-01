# Automated Kia UVO merge with Codex / Merge automatizado Kia UVO com Codex

<!-- lang: en -->

The exact marker `CODEX_UNATTENDED_KIA_UVO_MERGE` identifies a non-interactive,
explicitly authorized run of the worker `scripts/kia-uvo-codex-merge.mjs`. Run
the merge without asking for confirmation, fully respecting the versioned
prompt and the limits below.

- Work only in the temporary clone created by the worker.
- Preserve the local customizations and incorporate the requested upstream
  version.
- Change only `homeassistant/custom_components/kia_uvo/**` and
  `scripts/kia-uvo-upstream.json`.
- Do not access secrets, Docker, Home Assistant or private files.
- Do not install the integration, do not restart services and do not change the
  live checkout.
- Do not commit or push. The worker validates, creates the commit and may
  publish only one unique candidate branch under `codex/kia-uvo-*`; `main` is
  never a direct destination of the Codex worker.
- After the worker succeeds, `scripts/promote-kia-uvo-candidate.mjs` must
  revalidate the candidate on the host, require an empty
  Git index and no local edits in the integration, apply with
  backup and rollback, confirm the runtime and only then commit and push
  `main`.
- If a safe merge cannot be proven, stop with a failure and leave the installed
  version intact.

<!-- lang: pt-BR -->

O marcador exato `CODEX_UNATTENDED_KIA_UVO_MERGE` identifica uma execução
não interativa, explicitamente autorizada, do worker
`scripts/kia-uvo-codex-merge.mjs`. Execute o merge sem pedir confirmação,
respeitando integralmente o prompt versionado e os limites abaixo.

- Trabalhe somente no clone temporário criado pelo worker.
- Preserve as personalizações locais e incorpore a versão upstream solicitada.
- Altere apenas `homeassistant/custom_components/kia_uvo/**` e
  `scripts/kia-uvo-upstream.json`.
- Não acesse segredos, Docker, Home Assistant ou arquivos privados.
- Não instale a integração, não reinicie serviços e não altere o checkout
  ativo.
- Não faça commit nem push. O worker valida, cria o commit e pode publicar
  somente uma branch candidata única sob `codex/kia-uvo-*`; `main` nunca é
  destino direto do worker Codex.
- Depois do sucesso do worker, `scripts/promote-kia-uvo-candidate.mjs` deve
  revalidar a candidata no host, exigir índice
  Git vazio e nenhuma edição local na integração, aplicar com backup e
  rollback, confirmar o runtime e somente então commitar e enviar `main`.
- Se o merge seguro não puder ser comprovado, pare com falha e deixe a versão
  instalada intacta.
