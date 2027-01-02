# Discovery, tools and schemas

[Português (primary)](tools.md) · [English](tools.en.md)

The additional contract `operating_policy_v1`, when loaded in the installation,
describes the next steps through the existing tools. Each action tells apart
`ready`, `blocked`, `unsupported` and `requires_confirmation`, with the reason
and origin of the decision. The field reports admission, validity, shared
budget, pending operations and storage confirmations separately. It creates no
authority, scheduler or shell tool. The absence or failure of this field cannot
be replaced by a conclusion based only on `tools/list`.

The source version and its tests do not prove a persistent frontend has already
loaded the code. Confirm the real MCP answer, in both the structured and text
representations, keeping the client's gates and confirmations. The contract
uses roles and states independent of the model; the `codex_task_*` names only
identify the task backend currently implemented.

### Independent admissions

A normal project window may be active while administration has expired. Use
`authority.workspace_admission_active`, `workspace_expires_at` and the actions
`prepare_workspace_task`/`execute_existing_workspace_task` for the existing
workspace profile, without network or sudo. The availability of that profile
does not renew `authority.admission_active` nor `administrative_expires_at`,
does not release the administrative prefix and does not authorize modifying
protected files. The legacy send to existing references may also stay disabled
by `codex_thread_control.send_enabled=false`, with metadata reads available.

All these paths stay subject to shared budget, spacing, revocation, identity,
validity and operation reconciliation. Storage has its own admission and keeps
the interface's confirmations. In the historical task listing,
`administrative_admission_closed` may reflect only the closing of the general
transport; it does not replace the specific administration decision nor prove
authorization for a send. `notLoaded` still does not indicate completion.

`tools/list` on the server and on the connector actually used is the source of
the current catalog. The table below is a historical capture, with 38 names; it
does not promise that an intermediary publishes all of them nor excludes later
extensions. Also compare `maintenance_capabilities` before planning an effect.
Names, availability, annotations and arguments cannot be inferred from a tool's
title alone.

The arguments follow closed JSON Schema. Authorized references and enums are
emitted by the server; documentation placeholders are not executable IDs. Keep
`readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint` through
the transport. These annotations guide the client, while authorization is still
validated by the broker. An idempotent tool may leave an uncertain result: query
the same ID, without repeating the action with a new key.

The [sanitized documentation catalog](../../scripts/raspberry-mcp/portable-http/catalog.template.json)
and the [exported sources](../../scripts/raspberry-mcp/runtime-source/SOURCE-MAP.json)
let you review the implementation. Candidate catalogs and exported copies do not
prove the loaded version, the admission or the real execution.

### Refusal reasons in observation reads

`project_read`, `nodered_admin_read`, `codex_task_status`, `codex_thread_read`/`status` and
`codex_task_find_incident` return the classified reason when it is known
(`reason_class: classified`). A new static code (`word_word`, up to 64 characters)
passes as is (`unclassified_code`). Only free text, such as an exception message, a path
or a value, stays hidden as `observation_unconfirmed` (`withheld_free_text`).

## Incident observation

The [observation reference](reference/incident-observation.md) describes the
timeline, history coverage, infrastructure diagnosis and the per-batch Events
receipt. Each read reports the source and the available evidence.

## Protocol and discovery

The independent client acceptance negotiated MCP `2025-06-18`, initialization
and a listing of 38 tools on the real socket. `serverInfo` still uses the
historical name `raspberry-readonly` and version `0.1.0`; that does not describe
the current authority of the extensions. Check the real descriptors and
capabilities.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cliente-mcp","version":"1.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"maintenance_capabilities","arguments":{"host":"raspberry"}}}
```

Each stdio message takes one JSON line; diagnostic output cannot be mixed into
the protocol's stdout. Names may get a connector prefix in the client. Use the
names it returns, without assuming a name installed on the server has already
been published by the intermediary.

The full schemas, with specific identities replaced by markers, are in
[`catalog.template.json`](../../scripts/raspberry-mcp/portable-http/catalog.template.json).
The file is a documentation template; the markers are not executable IDs. For
another installation, export `tools/list` again: thread IDs, allowlists,
revisions and policies are server-specific. Do not fill authorized enums with
invented IDs. The argument objects reject extra properties.

## Compare the Dots and Duet tools

On 2027-01-02 the ChatGPT projects and services connector listed 77 names.
The 70 in the snapshot below were joined by six backlog tools and
`collector_recovery`. The backlog is private and collector recovery is an
administrative operation. All seven are outside the 30 Duet reads.

To check another snapshot, export only this connector's tool names without
the application prefix as a JSON array of strings. From the repository root run

```sh
python3 -B scripts/raspberry-mcp/remote-edge/test_parity.py --dots-stdin < names.json
```

The test rejects new, missing or duplicate names. Without the option it checks
only repository sources. To compare responses, use identical arguments and
check the source, observation time, coverage, collection error and values in
both apps. See the [remote connector](remote-connector.en.md).

## Full index of the captured catalog

Type, limit and enum details are in the schema template mentioned above. This table lists every required field of the captured local catalog, without copying private identities into the examples.

Checked against the real `tools/list` of Eva's connection on 02/12/2026 (70 tools). The four
`admin_action_*` publish schemas per variant, without `required` at the top level; the fields listed are the
ones required in each variant. The read routes (`ha_*`, `zigbee_devices_read`, `nodered_flow_errors_read`,
`incident_*`, `infrastructure_read`, `events_delivery_receipt_read` and `household_status_read`) enter the
catalog through the frontend routes, not through the schema template.

| Tool | Required fields |
| --- | --- |
| `service_health` | `host` |
| `service_versions` | `host` |
| `disk_space` | `host` |
| `backup_results` | `host` |
| `log_summary` | `host`, `service` |
| `project_files` | `host`, `category`, `offset` |
| `project_read` | `host`, `file_id`, `offset` |
| `project_prepare_edit` | `host`, `file_id`, `expected_sha256`, `old_text`, `new_text` |
| `service_prepare_restart` | `host`, `service` |
| `change_apply` | `host`, `change_id` |
| `change_revert` | `host`, `change_id` |
| `maintenance_capabilities` | `host` |
| `host_diagnostics` | `host` |
| `service_diagnostics` | `host`, `service` |
| `operation_status` | `host`, `change_id` |
| `change_validate` | `host`, `change_id` |
| `operation_submit` | `host`, `operation`, `idempotency_key`, `expected_revision` |
| `ha_notifications` | `host`; optional `notification_id`, `offset`, `expected_digest` |
| `events_status` | `host` |
| `codex_thread_read` | `host`, `thread_id` |
| `codex_thread_status` | `host`, `thread_id` |
| `codex_thread_send` | `host`, `thread_id`, `operation_id`, `intent` |
| `admin_action_apply` | `host`, `action`, `idempotency_key` |
| `admin_action_status` | `host`, `action`, `idempotency_key` |
| `admin_action_reconcile` | `host`, `action`, `idempotency_key` |
| `admin_action_revoke` | `host`, `action`, `idempotency_key` |
| `codex_task_create` | `host`, `operation_id`, `task_key`, `objective`, `acceptance` |
| `codex_task_send` | `host`, `operation_id`, `task_id`, `text` |
| `codex_task_status` | `host`, `operation_id`, `kind` |
| `codex_task_find_incident` | `host`, `object_id`, `revision` |
| `codex_task_reconcile` | `host`, `operation_id`, `result_hash` |
| `codex_task_revoke` | `host` |
| `codex_task_list` | `host`, `page_size`, `cursor` |
| `codex_repair_submit` | `host`, `operation_id`, `task` |
| `codex_repair_status` | `host`, `operation_id` |
| `codex_repair_result` | `host`, `operation_id` |
| `codex_repair_reconcile` | `host`, `operation_id`, `result_hash` |
| `codex_repair_revoke` | `host` |
| `codex_repair_capabilities` | `host` |
| `codex_account_status` | `host` |
| `events_delivery_receipt_read` | `host`, `batch_id` |
| `ha_action_run` | `host`, `action`, `target` |
| `ha_actions_read` | `host` |
| `ha_entities_read` | `host` |
| `ha_history_read` | `host`, `entity_id` |
| `ha_light_set` | `host`, `state`, `target` |
| `ha_lights_read` | `host` |
| `ha_notification_content` | `host` |
| `ha_service_call` | `host`, `domain`, `entity_id`, `service` |
| `ha_states_read` | `host` |
| `household_status_read` | `host` |
| `incident_chain_read` | `host` |
| `incident_timeline_read` | `host`, `window_end`, `window_minutes` |
| `infrastructure_read` | `host`, `view` |
| `maintenance_apply` | `host`, `expected_plan_sha256`, `operation_id` |
| `maintenance_prepare` | `host`, `expected_plan_sha256`, `new_operation_id`, `operation_id`, `operation_kind`, `phase`, `target_id` |
| `maintenance_read` | `host`, `incident`, `operation_id`, `target_id`, `view` |
| `nodered_admin_apply` | `host`, `approval_id`, `operation_id`, `plan_sha256` |
| `nodered_admin_preflight` | `host`, `approval_id`, `operation_id` |
| `nodered_admin_prepare` | `host`, `edits`, `expected_revision`, `expected_sha256`, `operation_id` |
| `nodered_admin_read` | `host`, `expected_sha256`, `field`, `node_id`, `offset`, `operation_id`, `view` |
| `nodered_admin_revoke` | `host`, `operation_id` |
| `nodered_admin_rollback` | `host`, `operation_id`, `rollback_operation_id` |
| `nodered_admin_status` | `host`, `operation_id` |
| `nodered_admin_validate` | `host`, `operation_id` |
| `nodered_admin_verify` | `host`, `operation_id` |
| `nodered_flow_errors_read` | `host` |
| `router_action` | `host`, `phase` |
| `router_read` | `host` |
| `zigbee_devices_read` | `host` |

For the Node-RED reader binding, `admin_action_apply`, `admin_action_status` and `admin_action_reconcile` accept the closed actions `nodered_plan_reader_binding`, `nodered_apply_reader_binding`, `nodered_plan_restore_reader_binding` and `nodered_restore_reader_binding`. `admin_action_revoke` accepts only `nodered_revoke_reader_binding` in this family; that action is not accepted by the other three methods. The revocation marker closes new admissions and keeps ledger, history and quotas. The client's separate event policy and its eligibility are in the [reader reference](reference/nodered-reader-binding.en.md#client-events-and-eligibility); its discovery neither proves client execution nor replaces interface confirmation or executor gates.

`events_status` may include `latest_delivery_receipt`, without a new argument.
The field ties the batch to the IDs/revisions of the retained events and to the
HTTP receipt; it returns up to eight details and declares truncation. The
association and the HTTP acceptance do not prove assistant execution. Check the
[receipt semantics](reference/notifications.en.md#event-batch-and-transport-receipt)
before attributing delivery, loss or recovery.


### History and diagnosis of devices and flows

- `ha_history_read` queries up to seven days of transitions kept by the
  Recorder for a numeric/binary sensor or helper already exposed to Eva. The
  values are numeric or `on`/`off`. The answer makes unknown transitions,
  unavailability, duration and coverage gaps explicit. An initial sample at the
  edge of the window shows the value at that point. For the energy meter it
  also reads the switch, the timer, the limits and the reset buttons, which are
  not sensors.
- `zigbee_devices_read` lists the registered devices or queries an exact name.
  It exposes, when present, type, power source, availability recorded by the
  monitor, time of the last persisted packet and the map's last path and time.
  The LQI is the cached value and has an unknown measurement time. The monitor
  keeps drops of up to 24 hours. Area and the seven-day count stay unknown
  without a producer that proves them. `view=logs` requires a device and
  projects only times and codes from the recent rotating logs.
- `nodered_flow_errors_read` lists inventory tabs and lets you filter by ID or
  label. The error observation uses the global observer's sanitized index,
  limited to the recent records still in it. If the index omits the tab, the
  tool may link it through the notification's exact identifier and the node
  inventory, as long as the association is unique. The source time shows the
  last write of the error index. A missing record leaves the error state
  unknown.

To continue a pagination, resend `window_end`, `next_offset` as `offset`, the
`digest` as `expected_digest` and the original filters. If the source changed,
start from the first page. The tools trigger no new Zigbee scan and do not
trigger devices.
