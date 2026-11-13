# How it works

## Document ownership

The IFC model has one owner: `viewer/src/ifc-worker.ts`. The worker keeps the
`web-ifc` model open, extracts render and collision geometry, builds semantic
facts, applies commands, serializes revisions, and stores projects in OPFS. The
main thread and the MCP bridge cannot mutate IFC entities directly.

An imported project contains its immutable source, current IFC, manifest,
history metadata, and revision snapshots. The manifest is written last so an
interrupted import is not presented as a project. Each edit is serialized and
reopened before it becomes durable. Failed commands reopen the pre-edit bytes.

Selection is browser-local. `get_focus` reads the selected express ID and latest
command from the open project, so “this” stays tied to the visible document.

## Agent access

`bridge/` is a Node/TypeScript MCP server over stdio. It listens only on
`127.0.0.1:47831`, accepts localhost browser origins, and forwards requests to
one active tab. It never opens, stores, or validates an IFC file.

The browser exposes model overview, semantic search, element inspection,
nearby context, materials, focus, simple IFC attributes and properties,
placement-aware move, relationship-aware deletion, mapped door/window
resize, undo/redo, and `run_ifcopenshell` for anything else. Unsupported
representation shapes are refused without committing.

`get_focus` and `get_element` include an element's relations (opening, host,
openings, type), read from IFC relationships on demand, so resolving "this
window" doesn't need a script. Deleting a door or window also deletes its
opening, unless another filling still uses that opening.

`run_ifcopenshell` scripts can read `si`, a spatial index. Its boxes and plan
footprints come from the viewer's own tessellation, measured when the model
opens, so Python tessellates only elements the viewer couldn't mesh. The Python
worker keeps the parsed model and the last index of one model state (project and
latest command), so later scripts on that state skip serializing, parsing and
indexing. A read-only script that changes the model gets it dropped, not rolled
back; a committing script always drops it. Python starts when an agent connects,
and from then on each new model state is parsed in the background.

In VR, each request carries a compact state block: where the user stands, and
any spray paint summarised by colour and element (centre, size, dot count), in
IFC world metres. Paint is session-only, lives in the viewer, and is dropped
when an edit touches what it marks.

Agent sessions from the headset are traced; see `agent-tracing.md`.

All agent-facing lengths are metres and coordinates are IFC world, Z-up. The
viewer's Y-up, origin-shifted frame stays internal; `ifc-frame.ts` converts it.
Compass directions come from the model's TrueNorth, or +Y without one. IFC unit conversion happens at the worker
boundary. Spatial facts include provenance; exterior and facing currently use
the tessellated building envelope and are labelled as geometric inference.

## Rendering and XR

Parsing and geometry generation remain off the UI thread. Successful edits
currently rebuild the complete render/collision result and swap it into the
scene, preserving the XR session position.

Everything 3D happens in WebXR on a standalone headset: viewing, walking,
teleporting and talking to the agent. The flat page is only a password gate, a
status line, the Enter VR button and an IFC download.

## Current limits

- OPFS belongs to an origin and browser profile; export before clearing site
  data or changing the deployment origin.
- Projects are single-user and single-device. There is no hosted sync or
  cross-device agent rendezvous.
- Door/window resizing requires a mapped body representation and center
  anchoring. Unsupported geometry is rejected atomically.
- Setting properties updates existing single-value properties; creating a new
  property-set graph is not implemented yet.
- Operations cover the safe proof-of-concept core rather than structural, MEP,
  regulatory, or specialist-analysis authoring.
