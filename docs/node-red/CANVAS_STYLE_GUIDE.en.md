# Node-RED canvas style guide

[Português (primary)](CANVAS_STYLE_GUIDE.md) · [English](CANVAS_STYLE_GUIDE.en.md)

This document is the canonical convention for the visual organization of this repository's flows. The layout represents the existing topology; it does not authorize changing behavior, architecture, connections or contracts to get a simpler drawing.

## Principles

1. **Functional preservation beats aesthetics.** If a problem cannot be fixed only with approved visual properties, keep the flow and document the exception.
2. **Mostly left-to-right reading.** Organize each responsibility as input → preparation → validation → decision → gate → effect/output → confirmation.
3. **The happy path must show first.** Keep the nominal path in a stable, recognizable horizontal band before the exceptional branches.
4. **Topology and semantics drive the geometry.** Labels, types, groups, inputs, outputs, convergences and functional roles must be considered together. Do not spread nodes blindly on a grid.
5. **Equivalent canvases use equivalent conventions.** Configuration, production, failure, observability and tests must take predictable relative positions.

## Approved visual properties

For purely visual reorganization, only these are approved:

- `x` and `y` of objects positioned on the canvas;
- `x`, `y`, `w` and `h` of `group` objects.

No other field may be assumed visual. In particular, these are functional or structural and must not change in this class of work: `id`, `type`, `z`, `g`, `nodes`, `wires`, `links`, `inputs`, `outputs`, `rules`, `func`, `payload`, `payloadType`, `topic`, `entity_id`, `device_id`, `domain`, `service`, `action`, configurations, environments and the order of objects in the array.

The mandatory comparator is:

```bash
node nodered/tools/validate-layout-only.mjs BEFORE.json AFTER.json
```

An unknown property or an added/removed visual property must fail closed.

## Grid and spacing

- Prefer multiples of 10 px for centers and group bounds.
- Keep a minimum left margin of 64 px before the first group; without groups, before the first node.
- Between the edges of consecutive nodes on the horizontal path, normally keep 80–160 px free. Long labels need more space.
- Between parallel lanes, normally keep 70–120 px between centers, widening when there are many wires or tall labels.
- Compact controls of the same parameter panel may use a smaller cadence, as long as labels, connectors and wires do not touch.
- Avoid both nodes that practically touch and local gaps above 500 px. Do not compact a canvas so much that branches get hidden.
- Fit a `group` to its content with at least 20 px on the sides, 36 px at the top for the title and 20 px at the bottom.

## Organization by responsibility

### Happy path

The main path takes the group's central lane, with increasing `x`. Preparation, validation and decision must come before the effect. Convergences come after the branches, never mixed with the inputs.

### Branches

- Give each branch a distinct vertical lane.
- Align equivalent nodes in columns of similar `x`.
- Order the outputs top to bottom following the node's output order when that reduces crossings.
- Avoid interleaving nodes of different branches or making a branch cross another's band.

### Failures, rejections and fallback

Place negative paths, rejections and failures below the happy path, unless the existing topology clearly justifies another lane. Negative terminals must stay close to the decision that produces them, without crossing nominal effects.

### Parallel effects

Independent effects start in a common column and take parallel lanes. Equivalent confirmations or results also line up. The fan-out must not create diagonals that cross other branches when a `y` swap would solve the problem.

### Tests

- Separate the test area from the production paths with its own group.
- Use one lane per scenario: trigger → preparation → shared path → dry-run terminal.
- Line up resets and instructions above or to the left of the scenarios.
- Keep the existing connections even when several tests share a node; move only the coordinates to make the wires readable.
- Test terminals stay without an output and visually separate from real effects.

### Observability

The global coverage groups take the free band closest to the functional domain — usually right below or above a short track — instead of stretching the canvas to the right. They do not cross the functional domain. `catch`, `status`, identification and the output link must form a short local sequence.

## Groups and canvas size

- Keep each group's ID, name, members, style and semantics.
- A node belonging to a group must sit entirely inside it.
- Groups do not overlap and keep visible gutters.
- Between independent groups, normally use a 24–80 px gutter; borders, titles and filled areas must not invade another group.
- No group may sit more than 160 px from its nearest neighbor and all the canvas's groups must form a single spatial chain within that limit. Legacy distances above the 80 px target can never get worse in a reorganization. The global observer must also stay close to the canvas, without looking like a disconnected island.
- The width and area of the envelope holding all groups must not grow significantly in a layout-only reorganization. Reuse free bands and break wide rows before pushing observability, tests or effects to the far right.
- Stack groups by phase or responsibility when a single row produces excessive width.
- Breaking the canvas into rows is allowed only by repositioning; do not create functional returns or change the topology.
- Remove large empty areas that do not separate responsibilities, but keep enough space to recognize the flow's phases.

## Wires

- Minimize crossings, passes over nodes and long diagonals by repositioning the endpoints.
- Validate the rendered curve from the output port to the input port against the rectangle of every third node; checking only centers or endpoints is not enough.
- Measure direction by the ports, not just the centers: if the target's input sits more than 60 px back from the source's output, the wire is an invalid visual return even when the target's center is to the right. This case often produces short loops around `link in`/`link out` and wide nodes.
- Avoid targets to the left of the source and zig-zag sequences.
- In nodes with several outputs, keep the same vertical order as the ports: main/production path on top, alternatives in the middle and retry/dry-run below. Do not interleave an output terminal above the previous effect, because that creates a braid that can escape simple crossing detection.
- Wires above 500 px are mandatory candidates for visual correction.
- In this class of work, creating, removing or converting wires, junctions or link nodes is forbidden. If the existing topology prevents a fix through coordinates alone, record the exception.
- In future functional work, the repository's general policy for long links still applies, but it requires its own scope and validation.

## Mandatory process

1. Keep a byte-for-byte snapshot of the current `flows.json` as the baseline.
2. Produce the audit from before the change and render every tab/subflow.
3. Change the canonical visual source in `nodered/tools/flow-layout-overrides.json`; do not edit only the generated output.
4. Reapply the geometry with `npm --prefix nodered run flows:apply-left-margin`.
5. After each batch or tab, run the layout-only comparator against the snapshot. It must fail on a functional change, overlapping groups or nodes, nodes outside their group, groups isolated by more than 160 px, more than one spatial chain of groups, a regression of the 80 px target gutter, a relevant increase of the envelope's width/area, vertical inversion of the output order, wires over nodes, wires above 500 px and visual returns measured between ports.
6. Run `npm --prefix nodered run flows:validate-layout` and render the changed tabs.
7. Run `npm --prefix nodered run flows:render-strict -- <tab...>` and inspect the SVG/PNG at a readable scale, without accepting a worse benchmark. Possible crossings between wires are a mandatory warning because the geometric approximation may include legitimate forks.
8. Run the relevant Node-RED validators and replays, one suite at a time and through the repository's safe wrapper when the validation is broad.
9. Inspect the final diff. Every difference outside the approved properties must be investigated and reverted.
10. Do not deploy automatically. Loading into the residential environment requires a separate authorization and operating procedure.

## Acceptance criterion

A canvas is standardized when the happy path is obvious, branches and effects have clear lanes, failures do not confuse the nominal path, tests are readable, groups contain their members, groups keep a gutter between them, there is no overlap nor a wire crossing a node, labels have room and wires have a reasonable minimum of crossings. Grid alignment alone is not enough.
