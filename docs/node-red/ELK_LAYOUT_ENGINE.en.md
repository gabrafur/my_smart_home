# ELK layout engine for Node-RED

[Português (primary)](ELK_LAYOUT_ENGINE.md) · [English](ELK_LAYOUT_ENGINE.en.md)

This engine rearranges only the versioned geometry of the canvases. The active
file is still `nodered/flows.json`, and
`nodered/tools/flow-layout-overrides.json` records the approved geometry that
the generators reapply. The engine does not deploy, does not restart Node-RED
and does not read `flows_cred.json`.

## Safety contract

Only `x` and `y` of positioned objects and `x`, `y`, `w` and `h` of a `group`
may change. The global order of objects and properties stays the same. IDs,
types, tabs, `z`, `g`, `group.nodes`, `wires`, `links`, ports, outputs,
functions, entities, services, topics, credentials and config nodes are part of
the semantic hash and block the write if they change.

The virtual graph includes local wires, `link out`/`link in` and `link call`.
These links serve only to compute components and visual direction; they are
never converted or rewritten. Subflows are canvases of their own. Config nodes
stay out of the layout. Nested groups without an unambiguous contract are
frozen.

## Strategies and precedence

ELK Layered (`elk.direction=RIGHT`) produces two deterministic proposals:

1. a full hierarchical layout of the nodes inside the groups and of the groups
   in the tab;
2. a conservative layout of each connected component inside the group's
   already approved space.

The post-processor applies a 10 px grid, a minimum left margin of 64 px, group
padding of 20/36/20/20 px, 40 px between nodes, 100 px between layers and 70 px
between components/groups. The project's rules take precedence over the raw ELK
result.

For each tab, the engine compares the two proposals with the baseline. A
proposal is accepted only when it brings a measurable gain without increasing
overlaps, wire–node intersections, wires above 500 px, returns, output
inversions, isolated groups, split chains, component intersections or estimated
crossings. Without a safe proposal, the original geometry is preserved and the
reason appears in the report.

## Commands

```bash
npm --prefix nodered run layout:dry-run
npm --prefix nodered run layout
npm --prefix nodered run layout:check
```

`layout:dry-run` computes every proposal in memory and reports, per tab,
components, changed objects/fields, overlaps, intersections, long wires,
returns, crossings, minimum/average spacing, intersections between component
envelopes and canvas size. `layout` repeats the same gates, proves an identical
second run and only then updates the flow and the overrides. The write is
atomic when the directory allows it; on the residential host, where the file is
writable but the directory may not be, the operation keeps the previous content
and rolls back both files if any stage fails. `layout:check` fails when the
approved geometry is not a fixed point of the engine.

To limit the analysis:

```bash
node nodered/tools/layout-flows-elk.mjs --dry-run --tabs storage_health,backup_git
```

## Validation

Before accepting a change, run the targeted tests, the layout-only comparator
against the previous snapshot, the Node-RED validators and the strict render.
Visually inspect every changed PNG. The automated test covers chains,
fan-in/fan-out, switches, cycles, independent components, groups, links,
subflows, comments, HA/MQTT/custom nodes, collisions, a large graph, semantic
hash, global order and idempotence.

Deliberate limitation: ELK does not know the exact Bézier routing of the
Node-RED editor. That is why crossings and intersections are reassessed by the
local auditor, and a worse proposal is discarded even if ELK considers it
valid.
