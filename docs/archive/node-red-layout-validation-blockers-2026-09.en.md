# Pre-existing Node-RED validation blockers

[Português (primary)](node-red-layout-validation-blockers-2026-09.md) · [English](node-red-layout-validation-blockers-2026-09.en.md)

The functional baseline is the snapshot before the visual reorganization, with SHA-256 `3411d46c3b20e1e8c3b0e4aa0eec801749e9622609678c2808b4f4a09cf14412`.

The following checks already failed on that baseline. Fixing them requires changes to functional flows, policies, or generators. The reorganization was limited to layout for safety.

| Validation | Failure observed on the baseline |
| --- | --- |
| `flows:validate` | The check rejects `infra_notify_persistent` as a persistent output outside the canonical hub. |
| `test:all` | The first replay, `test-alarm-arrival-disarm-flow.mjs`, finds `api-call-service` where it expects `change`. |
| `flows:test-notification-hubs` | The hub generator changes `grp_internet_publish.h` from 760 to 770 on the second run. |
| `flows:validate-manual-tests` | The check rejects `resident_notifications_test_notify_secondary` as invalid test delivery. |
| `flows:validate-observability` | The domain input omits a reference to `notification_hub_mobile_observer_out`. |

The layout-only comparator runs again for each batch against a snapshot of the active `flows.json` taken immediately beforehand. This also preserves concurrent functional changes already incorporated into the active flow. Each batch keeps IDs, types, rules, functions, payloads, wires, links, memberships, and every other functional field identical, so these failures predate the reorganization.

## Enforced visual checks

The layout-only comparator now rejects a candidate when it finds any of the following on a changed canvas.

- Overlapping groups or nodes.
- A group more than 160 px from its nearest neighbor, including the global observer, or a canvas split into multiple spatial group chains at that limit.
- A regression from the 80 px target gutter or a significant increase in the width or area of the full group envelope. Observability, tests, and effects must reuse free lanes before extending the canvas.
- A node outside its group's bounds.
- A wire whose curve crosses a third node.
- A local wire longer than 500 px.
- A local wire with a visual reversal, where the destination input sits more than 60 px behind the output port even if the centers seem to move forward.
- Branches from a node whose vertical order conflicts with the output port order. The vertical order is production, alternatives, retry, and dry-run.

Possible wire crossings produce a mandatory warning and require inspection of the PNG or SVG at a legible scale. Legitimate branches can intersect in the approximate geometry. The audit from before the changes keeps these indicators as a historical baseline. The checks above govern the resulting canvases.
