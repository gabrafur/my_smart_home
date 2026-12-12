<!-- lang: en -->

# Roles, bindings and the public boundary

- Public logic uses the roles `resident_primary`, `resident_secondary`,
  `mobile_primary`, `mobile_secondary`, `vehicle_primary`, `garage_gate`,
  `exterior_light` and `security_panel`. A logical role identifies a capability
  separately from its `entity_id`.
- Executable sources use `host_operator` for the Codex or checkout Linux
  account on the Raspberry and `workstation_primary` for the main PC in place
  of personal names. The operator resolves through `HOME`,
  `RASPBERRY_HOST_OPERATOR` or `SUDO_USER`, or through the UID in the sealed
  enrollment. Units are templates rendered at installation. See
  `docs/raspberry-mcp/reference/host-identity-roles.md`. The
  `retired-personal-identifier` privacy check blocks the retired name by hash.
- The current contract is in `bindings/public-bindings.schema.json` and the
  synthetic example is in `bindings/private-bindings.example.json`.
- Real values belong exclusively under `bindings/private/`. Git ignores it,
  and it is mounted read-only at `/run/private-bindings`.
- Home Assistant consumes the bindings through
  `homeassistant/custom_components/public_bindings`. Node-RED loads them into
  `publicBindings` through `nodered/settings.js`. Missing or invalid bindings
  must degrade safely without automatically migrating registries.
- `make privacy-check` scans the tracked tree and `make privacy-check-staged`
  scans the index. Findings never print parts of the values they detect.
- Tracked public memory and private runtime are distinct sources. Report
  content found only in runtime as `knowledge_not_versioned`.

The current sources are `docs/PRIVACY_MODEL.md` and
`docs/PUBLIC_PRIVATE_BOUNDARY.md`. They supersede residential aliases and
earlier instructions tied directly to installation IDs.

<!-- lang: pt-BR -->

# Papéis, bindings e fronteira pública

- A lógica pública usa os papéis `resident_primary`, `resident_secondary`,
  `mobile_primary`, `mobile_secondary`, `vehicle_primary`, `garage_gate`,
  `exterior_light` e `security_panel`; papel lógico não é `entity_id`.
- Fontes executáveis usam `host_operator` (conta Linux do Codex/checkout no
  Raspberry, resolvida por `HOME`, `RASPBERRY_HOST_OPERATOR`/`SUDO_USER` ou uid
  do enrollment selado) e `workstation_primary` (PC principal) no lugar de
  nomes pessoais; units são templates renderizados na instalação. Detalhes em
  `docs/raspberry-mcp/reference/host-identity-roles.md`. A regra
  `retired-personal-identifier` do privacy-check bloqueia o nome aposentado
  por hash.
- O contrato vigente está em `bindings/public-bindings.schema.json` e o exemplo
  sintético em `bindings/private-bindings.example.json`.
- Valores reais pertencem exclusivamente a `bindings/private/`, ignorado pelo
  Git e montado somente para leitura em `/run/private-bindings`.
- Home Assistant consome os bindings por
  `homeassistant/custom_components/public_bindings`; Node-RED os carrega em
  `publicBindings` por `nodered/settings.js`. Ausência ou binding inválido deve
  degradar de forma segura, sem migração automática de registries.
- `make privacy-check` examina a árvore rastreada e
  `make privacy-check-staged` examina o index; achados nunca mostram fragmentos
  dos valores detectados.
- Memória pública rastreada e runtime privado são fontes distintas. Conteúdo
  existente apenas em runtime deve ser reportado como `knowledge_not_versioned`.

Fontes atuais: `docs/PRIVACY_MODEL.md` e
`docs/PUBLIC_PRIVATE_BOUNDARY.md`. Essas fontes substituem aliases residenciais
e instruções anteriores baseadas diretamente em IDs da instalação.
