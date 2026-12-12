# Repair and diagnosis per component

[Português (primary)](component-repair.md) · [English](component-repair.en.md)

Thematic reference of implementation and historical acceptances. Dates identify
evidence; they are not current authorization or proof of current coverage. Check
the [operational index](../README.en.md) and the real capabilities before acting.

## Protected core installed with the host's initial profile

The Root core was installed and queried through the real MCP interface. The
field `evidence.data.protected_component_maintenance` of
`maintenance_capabilities` returned a valid collection and the
`observacao_host` profile. A real send call in the same task registered and
prepared the candidate; the isolated native validation passed the profile's
nine checks. Earlier attempts were refused before the effect, with a terminal
receipt and confirmed cleanup. A later run completed application, confirmation
of the loaded identity, an isolated functional test after application and final
native reads. The operation was verified and released. That acceptance covers
only the status isolation of the observer's test reset; it is not the same as a
full flow replay, residential health, a real rollback or spontaneous action by
the client.
A later attempt finished sealing normally, but ended the application phase
without a verifiable native receipt. Its original uncertainty was kept and later
reconciled by protected forensic proof of a failure before the worker's record.
The result identifies that origin and does not claim to have recovered the
process's lost output. The operation was released without repeating the effect.
The isolated regression, by itself, does not authorize that reconciliation.

Reading the inventory accepts the four records the executor already admitted
and keeps rejecting a fifth. The real MCP query confirmed the four released
records, without pending jobs or active logical reservations. After the source
change, the initial profile becomes stale and reports `profile_refresh_required`;
that must not be confused with a transport failure or an authorization to repeat
the old proposal. A new repair requires a profile and a proposal compatible with
the current source. Recurrence stays a separate setting.

The inventory tells `workflow_state` apart from `terminal_result`: a `released`
operation may have been verified, rolled back or closed without effect.
`terminal_result_at` keeps the time of the terminal receipt, before the release.
The reader compares state, result and receipt hashes in the same read-only
SQLite snapshot. Incomplete, divergent or future-dated evidence keeps
`unknown`. That projection does not repeat the repair or prove current health,
a full native replay or spontaneous action by the client.

The [exported sources](../../../scripts/raspberry-mcp/runtime-source/component-repair/README.md)
separate authorization, durable reservations, read-only observation, canonical
writing, isolated validation, review, effect and receipts. The export removes
temporary bindings and does not install policies, grant sudo or enable a
schedule. Each `SOURCE-MAP.json` entry reports when the source bytes were
observed. The public snapshot may predate an installed fix or a candidate under
review: check the current hashes before using the export to reinstall or
diagnose the runtime. Approving a candidate does not prove its installation; an
installed file existing does not prove it runs. The immediate transport uses
`codex_task_create`, `codex_task_send`, `codex_task_status` and
`codex_task_reconcile`; no new tool name or schema was needed. The twelve tools
of the historical prototype below stay out of the active catalog.

### Discovery and execution

1. Query the current capabilities. `execution_active` describes admission for
   a new preparation; it is not a generic permission or functional readiness.
   Check `component_id`, `pending_jobs`, `active_reservations`,
   `canonical_before_matches_profile` and `profile_refresh_required`. An own
   operation already registered keeps independent gates for its phases.
2. Register real creation/sending and check the administrative profile. The
   protected request binds operation, task and that same send; invented text,
   flags or IDs are not authorization. A turn different from the request needs
   a reviewed binding before running. Do not send another turn to repeat a
   phase whose result is uncertain.
3. The executor uses the closed internal CLI for `prepare`, `validate`, `seal`,
   `apply`, `rollback`, `status`, `reconcile`, `verify`, `cancel` and
   `release`. They are not MCP shell tools. Before `seal`, the authorized
   operator reviews the diff and the real source/render hashes; the model does
   not simply provide a test-passed boolean.
4. Application and rollback are durable jobs, with intent before the native
   request, CAS of sources and configuration, locks and session revocation.
   Status and reconciliation do not repeat tests, POST or compensation. An
   uncertain result keeps its reservation. Cancel and release follow the proven
   state and keep the history.
5. Keep the terminal result and acknowledge the turn's exact hash. Verify
   separately the native behavior the component requires and the client's
   specific execution. A loaded hash, a published source and an active
   diagnosis do not replace those proofs.

### Partial receipts and refusal diagnosis

A publication may finish writing the four artifacts and fail to return the
result to the caller. Before concluding nothing happened, check the receipt,
the hashes and the file identities. An authorized reconciliation may complete a
state transition proven to be missing; it must not republish the artifacts or
repeat an uncertain effect. Also keep the original failure.

In a transient package, test that the directories and unit names of the
installer, launcher, service and real adapter agree. Testing only the in-memory
protocol does not cover the executable's first gate. Also check the nodes'
`initialize` and `finalize`: keep the existing bodies exact against the
reviewed source; do not assume they are empty or accept an unknown body.

A refusal before launch requires reconciliation, not a new key. Correlate the
terminal command, the immutable code that records before dispatching, the
journal and the unit's resources. A missing file or process alone is not
enough. If the evidence proves the phase was never launched and the current
admission passes, an authorized continuation may complete the pending phase
with the same package and binding. Keep the refusal and the original limits.
When there is uncertainty about effect or authentication, stay in observation.

The executor's protected diagnosis records the step, exception class, errno and
a reason from a closed list. Free messages, arguments, traceback, credentials
and payload are not part of that result. A refusal before the process launches
does not prove an authentication failure or Node-RED being unavailable.

An incompatibility reproduced in the earlier revision happened because the
parent could keep `diagnostic.json` next to the refusal receipt, but the
worker's register rejected that name when examining earlier operations. The fix
admits only that additional name, keeping ownership, modes, links, count and
byte limits. Do not remove the diagnosis to get around the block.

The workflow's logical reservation and the storage reservation have separate
lifecycles. The preparer adds present bytes and space still promised; free
space on the host does not replace that limit. Closing an operation does not
delete its artifacts or automatically release the disk reservation. A
reservation reconciliation must prove the closing, the absence of effect and
the safety cleanup, keep the original receipt and exclude concurrency. Do not
raise the ceiling or prune to mask a stale reservation. A failure before
creating the preparation requires proof of that exact point before continuing
only the step not yet run.

A forensic reconciliation uses separate Root evidence, bound to the operation
and the result by hash. The result keeps `receipt_origin`,
`original_worker_receipt_present: false` and
`historical_stdout_recovered: false`. No retroactive native receipt is created.
The verification must show that the mandatory record did not happen, that the
matching code was the pinned one, that the executor ended, that the sources are
still consistent and that there is no pending session cleanup. That proof is not
a functional repair or an authorization to repeat the operation. Trust assumes
the integrity of the Root host.

An additional operation requires the current admission and a new send that is
still active, in the same task and proposal. Releasing an old operation does not
delete its record, renew authority or reset quotas. Check the effective limit in
the current contract; do not infer authorization to repeat from an error.

To review the freshness check, compare the observation with the clock obtained
after the collection and revalidate the authorization's margin. Reject old or
future observations. To review the publication, also check the return contract:
the revision hash verified in the receipt must reach the caller that requires
it. Those two contracts have isolated regressions; their candidate fix stays
distinct from installation and native acceptance.

### Scope and isolation

Only `observacao_host` is enabled. The profile restricts nine canonical sources
and a coherent public Git revision, without copying private configuration for
tests. Changing another component or advancing the revision requires a new
protected profile and validation. `profile_refresh_required` keeps that
requirement visible.

SourceWriter's atomic rename requires access to both parent folders; the
restriction to the nine names is enforced by the pinned Root code, with byte,
metadata and inode comparison. The candidate runs only in the UID65534 sandbox,
without network, credentials or private data. Publishing a source does not run
it.

The concurrency guard is an internal read/admission-only socket, without
credentials and with empty capabilities. A readonly bind of a single lock makes
it possible to compare its inode with the peer's WRITE FLOCK in `/proc/locks`,
without changing the original mode, ACL or owner or granting broad DAC/ptrace.
The mutations of the registered dispatches query that guard; the executors also
check legacy jobs, reservations, maintenance locks and unknown states.

The initial functional consumer proves the specific defect of the host's test
reset in an isolated run and its match with the loaded hash. It declares
`native_full_flow_replay: false`: the replay in the real Node-RED runtime stays
separate. It does not certify physical health, Zigbee, other integrations, Eva's
reaction or the full goal. Recurrence stays **disabled**, without turning
health/webhooks into maintenance executors.

The core and the contracts do not select a model. Another chatbot can use the
same MCP and the same local authority; the current task route still depends on
the Codex adapter/daemon. Swapping the executor also requires implementation
and acceptance.

## Continuous runtime of the component (installed on 17/11/2026)

Closure 3a installed the continuous provider of the `observacao_host` component
(operation `0d1a2c0e78f5781061ea5f5d3f2753b8`, activated at 00:32 UTC). It is a
permanent, revocable Root authority. Eva proposes, reviews, prepares and applies
ordinary repairs of that component through `maintenance_read`,
`maintenance_prepare` and `maintenance_apply`, on the target "Observacao do
host" (`component_repair`). The limits are these:

- nine source keys and the sixteen existing function nodes;
- no new wires, types, startup or device actions;
- native validation and graph render;
- registered delegated review;
- CAS on the source, a finite 900 s operation and interface confirmation on
  each effect.

`events_status` shows the state in `component_execution_policy`.

- The anchor (`standing-continuity/enrollment.json`) pins the scope of the
  component policy without the leaves the client package manages (worker and
  repair policy). The `job` and `validate` units run
  `continuity_entry.py <anchor>`, and the client's reference recomposition keeps
  them intact.
- The Node-RED administration engine started adding the component's attempts to
  the same daily deploy quota (`continuity_quota.py`). The two were installed
  together.
- Revocation by the local operator is always executable. Observation, receipts
  and the own inverse stay available after it.
- The functional proof with Eva has not been done yet.

## Historical prototype of twelve disabled tools

The [prototype and its schemas](../../../scripts/raspberry-mcp/component-repair-candidate/README.md)
separate reviewed source, loaded identity, reservations, receipts and
functional proof. The twelve tools of that prototype do not belong to the active
catalog. A real administrative read confirmed the identities of the two allowed
canvases and the code proof of the iCloud process; that is not the same as
access by the authorized MCP client or repair execution through the MCP. The
heartbeat already emits code identity in a natural cycle, bound to the
invocation completed by systemd; the owner-only read does not enable new tools
for the authorized MCP client.

The prototype requires the exact operation's receipt to reconcile uncertain
effects and explicit coordination/resource confirmation to apply. The candidate
has a parent and IPC tested in isolation. Safe review, root installation,
reciprocal gates, an HA effect port, a protected binding of the heartbeat
worker, specific approval and acceptance by the MCP client are still pending.
The candidate heartbeat worker already has atomic writing, a journal and
reconciliation without repetition, tested with synthetic sources and
observations. It waits for the natural invocation to tell a written file apart
from loaded code; that does not prove sending to the destination or functional
recovery. Publishing sources and tests does not install or authorize that
widening.

## Generic unavailability and the iCloud nodes' contract

The location update nodes call `public_bindings.call` with the action
`refresh_location`; the node's name does not imply a direct call to an
`icloud.*` service. `HomeAssistantError: Service not available` does not by
itself identify a missing service, an incompatible handler or an unavailable
remote dependency. The sanitized content keeps the origin unproven and advises
checking those layers separately. Changing the wording does not remove the
notice or prove recovery.

An administrative observation of the two loaded nodes confirmed that contract
and the presence of `public_bindings.call` in the service cache of the existing
connection. The proof bound to the HA process confirmed the iCloud adapter in
`entry_ready`. A cache is not a live HA query; entry ready does not prove Apple
health. The field `evidence.data.icloud_readiness` of `maintenance_capabilities`
now exposes the process proof and the presence of `public_bindings.call` in the
HA registry queried locally. Two reads through the real MCP client passed, with
420.031 seconds of progress in the native collection. Presence in the registry
does not prove the handler runs or the Apple provider is available. The real
location calls were not repeated to test the diagnosis.

The installed Node-RED wraps API responses with code/message in
`HomeAssistantError`, keeping the message and losing the original code. That
label does not identify the Python class or tell a provider update apart from a
downstream call. The diagnosis still does not attribute a cause based only on
the generic text.

Source, fields, preparation by another operator, limits, socket pre-check,
persistent revocation and rollback restrictions are in the
[iCloud diagnosis guide](../../../scripts/raspberry-mcp/icloud-readiness-candidate/README.md).
The public export has disarmed bindings and no private policies; it must not be
copied over a live installation. The MCP client's acceptance does not by itself
identify a specific run of the authorized MCP client/dots.


## Loaded iCloud contract and natural attempts

The 26/10 widening adds `native_contract` to the existing iCloud diagnosis. The
real MCP client got the eight booleans of the two fixed roles, bound to the
process proof and the loaded public setup. The collection keeps its original
time, limits validity independently and does not call services or the provider.
A later natural call recorded an error in the `provider_refresh` step; the
`entry_waiting_user` phase and the visual repair confirmed by the owner point to
the need for manual reauthentication. That does not prove the cause of every
historical failure or authorize automatic OTP or capturing a password/code in
the chat.

The package kept entity/device/entry registries, Recorder and the times of the
other six services. The HA configuration passed before the single loading
restart. The current acceptance is not the same as functional recovery.
Root/client sources, the closed schema, freshness tests and rollback are in the
[disarmed loaded contract](../../../scripts/raspberry-mcp/loaded-contract-candidate/README.md).
The export contains no grant, private policy or armed installer.

## Diagnosis of every Node-RED component

The read scope includes every loaded flow and node needed on the Raspberry,
plus Kia. The real client proved pagination of the 31 flows, connections and
node code in `observacao_host`. The static source catalog is still available;
two virtual roots on the first page add the loaded observation and the fixed
diagnosis of the Kia update:

```json
{"name":"project_files","arguments":{"host":"raspberry","category":"nodered","offset":0}}
{"name":"project_read","arguments":{"host":"raspberry","file_id":"<32-hex ID returned>","offset":0}}
```

In `project_files`, `offset` still paginates only the static catalog. Virtual
roots appear only at `offset=0`; `pagination_semantics` reports that
difference. The IDs are opaque and read-only. JSON documents may have several
pages of 4000 characters: concatenate `text` following `next_offset` before
interpreting the JSON. Internal resources use `resource_id`; pass that value in
`project_read.file_id`. Follow `resources`/`next_page` for inventories,
parameters, source and source continuation. No parameter accepts a free path.

Each collection gets a snapshot, origin, time, age, errors and coverage. The
inventory is ordered by ID. Global/configuration nodes are discovered through
the `all_nodes` root. Code and parameters are only disclosed after matching an
approved public commit and sanitization, with `redacted_fields` and a reason
when withheld. Private drift does not produce a hash of the private values. The
base of the code hashes is `sanitized_reviewed_source`; do not confuse it with
private bytes. The process limits cache and input; the maximum TTL is 120 s. The
service may exit after 30 s idle, requiring early rediscovery; an expired ID
does not authorize arbitrary access or prove a component was removed. Do not mix
pages from different snapshots.

The local proxy reuses the user and authentication; it does not expose free
HTTP, shell, Docker, context history or credentials. The Root pre-read has fixed
targets and keeps namespace and capabilities empty. Queries do not inject
messages, create subscriptions or run devices. The systemd listener may show
UID 0 when cold and the service's UID during operation: the client checks only
those expected identities, plus the inode's owner/mode. Inbound authentication
still belongs to the existing MCP, not to a new specific chatbot.

Activation included a minimal fix for the TCP return of the same container,
specifically approved. No Docker subnet is granted. The HTTP destination stays
fixed. The collection also has an absolute deadline, because
request.setTimeout alone does not cover TCP not yet connected. A failure does
not repeat authentication/sending automatically. The client keeps closed reason
codes and never a raw error. Receipts of initial failures, manifests,
recoveries and approvals are kept outside Git; the presence of the public code
does not replace those receipts.

The new read was authorized until revocation, including its fixed Root
pre-read. That does not renew the administrative deadline or allow running
repairs after it. Revocation and compared rollback are in the
[disarmed Node-RED and Kia guide](../../../scripts/raspberry-mcp/nodered-readonly-candidate/README.md).
To install through another AI, connect the same MCP endpoint through the
compatible transport and the owner's authentication; discover the schema, read
the two roots and check the fields received. Another deployment of the server
requires a private binding, checked versions/routes, a sealed policy, approval
and a test by the real client. Do not carry the Raspberry's tokens over to the
chatbot.

## Kia update: observed state is not installation

By default, the second virtual root gathers the integration's sensor, the
protected state of the safe updater, worker, merge/promotion, pending flags and
scheduling/TZ. It is not an update of the vehicle data. The MCP client observed
version 3.19.0 in HA's manifest and candidate v3.20.0: merge success at 06:06
UTC and promotion failed at 06:11 UTC on 26/10. The exact reason of the old
receipt stays unknown; `reason_code=null` is not turned into an invented cause.
A later audit with a conflict does not erase that failure or prove an install
run or publication. The loaded schedule is 03:00 in the America/Sao_Paulo time
zone, but the old chain lost the cycle ID in the target-only bridge; correlation
by version is partial. The manifest in HA is not a certificate of every loaded
Python object. No installation, wake, vehicle refresh or uncertain operation was
repeated. The next natural cycle and functional recovery still need proof.

In the old `host_obs_resource_age` notice, the MCP client confirmed the loaded
switch and normalizer. Five synthetic cases using the native switch and util of
the same image passed, without residential configuration or network. The `null`
operator exists in that version. The historical error was not reproduced; do
not change the availability policy or invent a cause based only on the title.

The read described is proven implementation. General controlled application of
Node-RED components, functional validation and specific execution by the
authorized MCP client stay separate acceptances, subject to locks, version,
rollback and receipt. Notifications disappearing or a healthy container do not
close those acceptances.

### Native Kia indicators with separate authorization

The optional `runtime_facts` read stays disarmed without a binding protected by
Root and specific approval. Its scope matches the six roles of the existing
validator: fuel, last scan, refresh button, alert button, recent trip and
command return. The selection requires a single match per role, in the same
integration, entry and device. Discovery uses only entity registry metadata; it
does not read account configuration.

The collector checks the already approved identity before sending a fixed
template to Home Assistant. The result contains only `missing`, `unknown`,
`unavailable` or `value`, the collection time and the valid time of the last
scan. Vehicle numeric values, attributes, location and private IDs stay out of
the answer. The button states are read; no button is pressed. The module gets no
templates, paths or destinations from the client and does not create
subscriptions, call services, request provider data or install integrations.

The local binding uses `/etc/raspberry-nodered-diagnostics/kia-runtime-binding.json`,
owned by Root, readable by the diagnosis group, with six fixed targets and the
approval's reference. The file is not part of the repository. A missing,
invalid or revoked binding prevents the query. Revocation uses the fixed marker
`/var/lib/raspberry-nodered-diagnostics/kia-runtime-facts-revoked` and closes
the diagnosis session to invalidate the earlier cache; it does not restart the
residential services. Invalid identity, response or transport keep `unknown`.
There is an absolute deadline of one second and an answer limited to 16 KiB; a
failure of this optional read keeps the earlier metadata diagnosis.

Those facts do not certify the loaded Python objects, the cause of an old
failure or functional recovery. Scan progress requires two correlated natural
observations; continuity, freshness and installation acceptance stay separate
checks. The published source and the tests do not prove activation: that
requires approval, sealed application and a new read through the real MCP.


## iCloud session: transport, concurrency and acceptance

The 26/10 fix separates typed transport during validation of the saved token
from truly expired authentication. A snapshot of the gate under lock avoids
false repairs during concurrent validations. Setup keeps the native backoff;
keep-alive does not repeat the call immediately. Primary login, authenticated
renewal, OTP and reopening old blocked states were not automated. The
operational contract and its tests are in
[ICLOUD_MANUAL_AUTH.en.md](../../ICLOUD_MANUAL_AUTH.en.md).

The real MCP client confirmed the new Python objects and the process identity.
After the restart, the observed state stayed `entry_waiting_user`; so the
acceptance of the local fix is not the same as a recovered remote session. The
earlier completed natural calls stay historical evidence. The same public
catalog IDs were kept, with the reviewed source hashes updated; no path or edit
permission was added.


## Application and rollback of a Kia diagnosis through the existing MCP

On 26/10/2026, the existing `eva-admin-` delegation ran three serial phases:
application, confirmed rollback and reapplication of a Kia diagnosis fix. Each
phase had creation/sending registered before the call, a root receipt and a
terminal result acknowledged by the exact hash. The MCP client redid discovery
and read every part of the Kia document between the phases: the new fields
appeared, disappeared on rollback and reappeared on reapplication. That proves a
real effect beyond the catalog or the administrative identity.

The package changes only the promoter, the Kia projection library and its
dependency seal. It keeps grants, deadline, quotas, credentials, network,
integration and the original receipt. The helper requires the existing locks
and exactly the task/send admitted for that phase; any other pending item
prevents the effect. It does not change or clean ledgers. Attribution stays with
the already authenticated principal, without new cryptographic isolation per
conversation.

Only `raspberry-nodered-diagnostics.service` was activated. Its idle exit after
30 seconds is normal; an expired snapshot requires `project_files` again before
`project_read`. Paginating the resource of the current discovery avoids
confusing a lost cache with Node-RED going down. The projection keeps the
unknown step of old receipts and does not prove vehicle health.

The [sanitized acceptance](../../../scripts/raspberry-mcp/kia-promotion-evidence.acceptance.json)
and the [Kia runbook](../../VEHICLE_PRIMARY_KIA_UVO_UPDATE_RUNBOOK.en.md) bound
the result. That proof covers the diagnosis fix; general application of
Node-RED flows, natural consumption of Events by the authorized MCP client and
functional recovery of the candidate still require their own evidence. There is
no new tool or shell gateway.
