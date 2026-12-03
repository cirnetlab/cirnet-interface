# Interface architecture

[Tiếng Việt](../../vi/architecture/workbench.md) · [Documentation](../index.md)

One mounted Vue 3 workspace coordinates the active native document, Pinia state and the 3D or schematic view. Native transactions own durable edits. The scene projects the design and has transient interaction and rendering state. Wire bends, visual crossings, panel overlays and camera positions cannot create or change electrical connectivity.

| Owner | Boundary |
| --- | --- |
| Interface | Browser workbench, native edit requests and view history, the Three.js breadboard projection, instrument panels and typed Lab client. |
| Contracts | Canonical schemas and catalog data, plus the packaged SDK used by the browser. |
| Remote and station services | Remote authorizes Lab actions and owns the execution API and leases. Hardware enforces local protection and owns private FPGA access. The browser displays the service decisions. |

## Source ownership

Interface groups related features within layers that already have distinct dependencies.

| Source | Responsibility |
| --- | --- |
| [`src/components/workbench/`](../../../src/components/workbench) and [`src/components/windows/`](../../../src/components/windows) | Vue workbench shell, viewport, ribbon and window presentation. Instrument windows render controls and observations. |
| [`src/composables/`](../../../src/composables) and [`src/editor/`](../../../src/editor) | UI bindings and editor gestures for placement, selection, editing and wire routing. |
| [`src/domain/document/`](../../../src/domain/document) and [`src/domain/capture/`](../../../src/domain/capture) | Pure graph commands, history, revisions and document formats, plus capture decoding and validation. |
| [`src/electrical/`](../../../src/electrical), [`src/geometry/`](../../../src/geometry) and [`src/wires/`](../../../src/wires) | Electrical topology and connectivity, mechanical poses and constraints, and wire routing and appearance. |
| [`src/three/`](../../../src/three) | Scene projection, rendering, picking and resource lifecycle. [`three/package/`](../../../src/three/package) owns procedural component packages. [`three/instruments/`](../../../src/three/instruments) owns the procedural supply, oscilloscope and generator visuals and shared artwork and chassis. |
| [`src/application/`](../../../src/application) | Project, assignment, execution and instrument workflows. Application ports express the services these workflows need. |
| [`src/stores/`](../../../src/stores) | Pinia facades and browser state for the document, workspace, UI, session, projects, assignments, station, execution and instruments. |
| [`src/services/`](../../../src/services) | Browser adapters for Remote REST and WebSocket, session scope, files, recovery, captures and model loading. |
| [`src/contracts/`](../../../src/contracts), [`src/data/`](../../../src/data) and [`src/types/`](../../../src/types) | Browser validation and projections of the Contracts SDK, editor catalogs, local presentation data and types. Contracts publishes the shared schemas and canonical catalogs. |

The AST dependency check enforces the pure domain and application boundaries, the renderer transport boundary, approved public SDK entrypoints and acyclic store runtime imports. [Dependency checker](../../../scripts/verification/check-boundaries.mjs)

Within the UI layer, workbench chrome, palette, execution and wire controls have separate homes. Editor, instrument and lab windows are grouped with their UI responsibilities. Shared floating-window mechanics stay in `components/windows/`.

Selection and pointer placement live under `editor/selection/` and `editor/interaction/`. Electrical connectivity and mounting are separate, and mechanical geometry groups breadboard and placement functions. Three.js groups scene, camera, breadboard, selection, labels, packages, instruments and wires beneath its renderer boundary. Pinia groups document, lab and workbench state. REST and WebSocket services expose their existing entrypoints from their own directories.

## Graph and contract boundaries

- Native engineering resources are authoritative for authoring. The Projection Adapter produces CircuitGraph 1.3 for exchange and the browser accepts that version. Graph 1.0–1.2 rejection is covered by the contract boundary tests.
- For native schematic 1.1 resources, the local helper saves inline byte images through Project Manager and Format Core. The byte editor shares MemoryImage validation with the existing Hex Editor. Asset-backed images and other word widths keep their authored data. The current Simulator worker has no memory-image execution service.
- Generated DTOs and runtime validators from `@cirnet/contracts` define the REST and WebSocket boundaries. The selected Contracts npm package and test resources come from the reviewed artifact lock. The DEV allocator stays in build and test tooling.
- Ribbon and drawer transforms update DOM layout without an extra draw of an unchanged canvas. Genuine scene or camera changes still draw. The native browser checks exercise the real scene and preserve the pixel oracle.

## Application services and persistence

Remote supplies authentication, private projects, assignment publication, execution queues and history. The API issues HttpOnly session cookies. Interface keeps CSRF state in memory and partitions browser recovery by principal. Guest transfer is explicit. Revision conflicts preserve local edits, and Import and Export are separate user actions. IndexedDB stores recovery drafts. Publishing an assignment is separate from editing its draft. Observation and history can report an operation without replaying it.

The virtual profile returns supported digital capture payloads as NCAP. Physical and analog capabilities depend on the selected profile and implemented driver. The default virtual profile leaves Scope and Generator unavailable as hardware actions. Remote and Hardware decide whether an experiment can run safely. See the [Lab-First Architecture](https://github.com/cirnetlab/cirnet-rules/blob/master/docs/tai-lieu-kien-tuc-he-thong/cirnet-architecture-lab-first-en.md).

Standalone instrument previews and local editing exercise browser behavior. Packaged browser E2E exercises an installed Remote with the matching Interface archive and the real Hardware and Simulator chain. [Verification](../contributing/verification.md#browser-against-the-installed-native-product)


## Document and scene ownership

The Workbench keeps its shell mounted, with editors scoped to the authenticated principal and the opened native project. The panel keeps loaded view state between tabs, retains history for the project and blocks switching when a raw edit is unsaved. Authentication, remote projects, workspace, station, execution, instruments and UI keep separate lifetimes. The execution and instrument stores coordinate through an application controller.

The Workbench shell coordinates project selection, document revisions and Lab API calls. Renderers consume transient views of native documents. The native helper at `127.0.0.1:18173` owns persisted edits, with its existing token, origin and revision checks. The Projection Adapter owns the CircuitGraph 1.3 exchange projection.

Scene resources stay outside Pinia. The renderer coalesces graph, camera and gesture updates into animation frames. Hidden, zero-sized and context-lost scenes pause. Resize and context restoration redraw. Unmount releases observers, controls, frames and GPU resources. The asset provider checks the preview models by revision and falls back to procedural visuals on import failure. [Instrument model guide](../guides/instrument-models.md)

The current source skips an equivalent camera preset. When the previous draw took at least as long as the transition, the renderer applies the final pose directly. Both choices limit redundant rendering while keeping graph commands and electrical connectivity independent of view state. [Scene manager](../../../src/three/scene/SceneManager.ts)

See the [workbench guide](../guides/workbench.md) for editor behavior and [verification](../contributing/verification.md) for the two browser test boundaries.

## Engine extraction inventory

The destinations below describe future ownership. The current Workbench uses
the local implementations. This inventory records internal interfaces for
separating them and does not define a package API.

| Current source and interface | Destination and remaining dependencies |
| --- | --- |
| `src/three/{scene,camera,selection}/` and `StudioEnvironment.ts`. `createSceneManager` receives a `SceneRenderer`, a canvas, frame scheduling and notifications. It returns resize, suspend, projection, picking and disposal operations. `SceneContent`, `PickResult`, `EndpointPick`, `WireEditPick` and `NavigationSnapshot` are transient data. | `cirnet-graphics-3d`. Three.js, OrbitControls and browser canvas/WebGL are renderer dependencies. Frame and scene code stay independent of Vue, Pinia and transport. Scene configuration, catalog lookup, pose and wire route inputs still reach Interface modules. The host consumes the internal `WorkbenchViewport` commands and content availability without depending on Three.js objects. |
| `src/three/{breadboard,labels,package,instruments,wires}/`, `ComponentModel.ts` and `PackageThumbnails.ts`. Procedural visuals, textures, lead and wire meshes, hit shapes, thumbnails and resource disposal. | `cirnet-graphics-3d` owns visual geometry. `src/data/{partCatalog,editorCatalog,leadProperties,labelProperties,instrumentVisuals}.ts` remain host inputs until catalog, text and instrument presentation inputs are separated. Preserve thumbnails and standalone instrument preview/export handlers. |
| `src/geometry/{breadboard,placement}/`, `src/electrical/mounting/`, `src/wires/{routing,editing,presentation}/` and `src/editor/{interaction,selection}/`. Examples include `BreadboardGeometrySpec`, `WireRouteContext`, `solveWireRoute`, `PointerGestureSession` and `EditorSelection`. | Shared inputs to 3D placement and interaction. Keep viewport transforms, visual route previews and hit geometry with graphics. Keep mounting, occupied contacts, clearance, route feasibility and persisted route semantics with engineering/application ownership pending a separate decision. Tests also consume `FlexiblePlacementController` and generic selection and mount previews. Exact mechanical tables and mount and wire DTOs come from Contracts. |
| `src/components/workbench/schematicLayout.ts` and the SVG viewport code in `NativeSchematicEditor.vue`. `fitSchematicCoordinates` subtracts native coordinates exactly before mapping to pixels. The editor uses SVG coordinate transforms and pointer handling. | `cirnet-graphics-2d` owns reusable viewport, primitive rendering and hit testing. Separate generic projection from the schematic-specific sheet fit. The current primitives and SVG interaction still live inside the Vue editor. A 2D package must be useful without Three.js or schematic document knowledge. |
| `NativeSchematicEditor.vue`, `nativeDesign.ts` and `src/electrical/connectivity/`. The editor projects symbols, ports, connections and annotations into the sheet and emits typed `DesignEdit` requests. | `cirnet-schematic` owns symbol, port, connection, layout and edit semantics. Presentation can depend on `cirnet-graphics-2d`; the schematic semantics remain usable without rendering. Native DTOs and validation stay with their current owners. Breadboard contact topology is a shared Contracts input to 3D and assembly, and must not be copied into schematic ownership. |
| `NativeProjectPanel.vue`, `NativeAssemblyEditor.vue`, `NativeSchematicEditor.vue`, `nativeJumperRoutes.ts` and `nativeAssemblyClipboard.ts`. | Interface hosts Vue/Pinia selection, mode and camera readouts, pointer focus and dialogs. Keep helper auth, revision bases, native transactions, Undo/Redo, drafts, projection and Lab operations in the host. The editor components still mix these bindings with rendering calls. Undo/Redo keeps project order and is available from the originating document. |

Retain the [renderer and resource tests](../../../tests/rendering), [geometry and
mount tests](../../../tests/geometry), [editor interaction tests](../../../tests/editor),
[wire tests](../../../tests/wires), [instrument tests](../../../tests/instruments)
and [native browser tests](../../../e2e/workbench/native-recovery.spec.ts).
Keep the [browser render probes](../../../e2e/rendering), the
[palette benchmark](../../../scripts/benchmarks/benchmark-component-palette.mjs)
and its [frozen source baseline](../../../tests/fixtures/historical).
Keep the independently tested component properties form for its exact SI
input and catalog parameter behavior when extracting an authoring UI.
Preserve the [icon manifest](../../../src/assets/icons/manifest.json),
[instrument assets and provenance](../guides/instrument-models.md), Contracts
resource provenance, npm notices and existing license texts. The
[licensing review](../../../LICENSING.md) governs any future redistribution.

Build each future engine as a separately versioned optional package. A host
build selects only the capabilities it includes and can lazy-load a selected
engine on first use. The host checks whether the compatible engine is present,
whether the browser can initialize its rendering context and whether the
requested document and resources are supported. Without the capability, it
can explain the unavailable view and keep project operations and other installed
views accessible. Package version ranges, export shapes, shared Three.js
ownership and asset redistribution need agreement before extraction.

## Light Workbench

`src/workbench-light.css` owns the light chrome tokens. Navy `#102c50` frames
the app, cyan `#5ce6fb` identifies CIRNET, and blue `#184f9d` identifies
interactive controls. Neutral panels and a slate 3D background keep focus on
the circuit. Local Segoe UI supports Vietnamese glyphs. Measurements and inputs
use tabular figures where useful. Generic and custom commands use the shared
`WorkbenchIcon` SVG paths. Library and instrument artwork retains its existing
asset manifest and provenance.

The Title Bar provides File shortcuts, notifications, Focus Mode and browser
full screen where supported. The Ribbon groups existing actions under File,
View, Component, Simulate, Library, Window and Help. The Activity Bar opens
project navigation, circuit editing, libraries, results and lab execution.

Project Explorer reflects graph components, views and session drafts.
PropertyManager edits the current selection through existing graph commands.
Each dock remembers its pin and width for the session. A pinned dock reserves
editor space. An unpinned dock overlays the editor and closes on outside click
or Escape. Drag the inner edge, use its arrow keys or double-click to reset
the width. Focus Mode hides the docks, Activity Bar and Ribbon and restores
their previous visibility.

The editor tabs share the current graph and selection. 3D Simulation keeps
its canvas, camera and scene instance while Schematic is active. The renderer
pauses drawing until 3D Simulation returns. Schematic shows authored graph
connections, supports selection and has independent zoom and scroll. Schematic
editing and physical pin or breadboard net expansion are outside this view.
Ctrl+Q searches File, editing, Ribbon and layout commands.

Dialogs, floating windows, and workbench popups use the light chrome tokens and
shared overlay styles. Account and command search open as browser modal dialogs.
The workspace places new floating windows in free space when they fit, and
keeps their positions when reactivated. Use **Open windows** in the status bar
to bring a covered window to the front. Floating window headers support dragging,
arrow keys, and Escape. Instrument faceplates and wire swatches keep their
measurement and circuit colors. [Shared overlay styles](../../../src/workspace-overlays.css)

### Workbench icons

Use the shared [WorkbenchIcon](../../../src/components/workbench/chrome/WorkbenchIcon.vue)
registry for commands. Its outline icons use a 24 × 24 viewBox, a 1.6-unit
rounded stroke and `currentColor`. Search and Project Explorer show the
shared style for navigation, and Wire, Probe and Scope show the same style
for engineering actions. Label the button or control, then keep its SVG
decorative. Use the existing illustrated artwork separately for part and
instrument previews, with provenance recorded in the [asset manifest](../../../src/assets/icons/manifest.json).
