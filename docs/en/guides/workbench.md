# Use the CIRNET workbench

[Tiếng Việt](../../vi/guides/workbench.md) · [Documentation](../index.md)

## Projects, accounts and assignments

- The **New** and **Open Project** File commands open the Local Project Manager beneath the design viewport. A project with an existing design opens the matching editor. For a new project with the standard catalog selected, choose **Initialize standard workspace** to create its schematic and assembly. Collapse the manager to make more room for the design.
- To switch from an open project, enter the token from the helper for the target project. The workbench keeps the current session if you cancel or if preparing the replacement fails. When the target is empty and the helper has the standard catalog, the workbench initializes the replacement before switching.
- **Save native document** persists text edits against the selected revision. Save or discard a local text edit before switching views. The editor tabs follow the displayed document, and confirmed graphical edits keep their undo order. Return to the document that initiated the latest edit to undo it.
- Export or restore a **.cirpkg** to move the native resources together. **Generate CircuitGraph 1.3** projects the committed native revisions for exchange. Use **Remote projects** to manage server records and **Virtual Digital** to prepare a saved circuit revision for simulation.
- Account controls open above the workspace. Sign-in, sign-out and explicit guest transfer use the server session. Native recovery drafts in IndexedDB are scoped to the principal and local project. Open the matching native document to restore a draft against its saved revision.
- Instructor and administrator assignment edits save a draft. Use Publish to expose a revision to students. The student view omits restricted reference details. Selecting execution history opens authorized evidence independently of the live Run controls.

## Place, select and navigate

| Control | Use |
| --- | --- |
| Component ribbon | Choose a component or instrument visual. For a supported flexible part, select both exact board holes. The Simulate tab opens execution controls and leaves the current document mounted. |
| Editor tabs | Use the 3D assembly to place parts and connect contacts. Use Schematic to place symbols and edit logical connectivity. |
| Drawers | Collapse Components or Tools to reveal the canvas underneath. Use the floating edge buttons to reopen them. The selected tool, zoom and draft stay active. |
| Select | Click a model or wire to select it. Ctrl/Meta-click toggles multi-selection. Use Marquee Select to select an area, or the Assembly placement list for keyboard selection. Drag a model or empty space to pan XZ in Select mode. |
| Move | Drag a visible model after the four-pixel threshold to preview its new position and attached wires. Release commits one move. The model retains its elevation and rotation. Escape cancels the preview. |
| Rotate and delete | Rotate or press R for a quarter turn. Delete or Backspace removes the selection. Deleting a breadboard releases its mounted parts and annotations in place and removes wires attached to its contacts. Undo restores the board, mounts and wiring. |
| Transform gizmo | Drag a selected free model along X, Z or XZ, or drag the rotation handle around Y. Release to commit the transform. Escape cancels the preview. |
| Workspace Object Snap | Snap movement to 0.5 world units and rotation to 90° for mechanical models or 15° for other models. With snap off, arrows move 0.1 units and the gizmo rotates continuously. |
| Assembly placement and mounting | Place a catalog part or board, select an existing placement and choose contacts for rigid or flexible mounting. |
| View | Right-drag to orbit, middle-drag to pan and use the wheel or status-bar controls to zoom. Fit frames the circuit. For Zoom To Area, select the adjacent button and drag a rectangle. Fit and Area establish a new 100% reference within the 50–1000% range and preserve heading. Escape cancels the Area tool. |

Breadboards start at world yaw 0°. Other known models initially face the camera. A rotated draft retains its pose while you navigate. Docking uses compatible geometry and supported flexible attachments identify exact contacts. Electrical connectivity comes from native nets, exact board topology and authored jumpers or physical links. See the [placement guide](https://github.com/cirnetlab/cirnet-remote/blob/13a35145b6d15644c7be10d95a5410bf69e11867/docs/COMPONENT_PLACEMENT.md) and [historical rotation verification](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-15-placement-world-policy.md).

On the canvas, the arrow keys move the selected object and Escape cancels placement, wiring or a move preview. Floating windows support Escape to close and return focus. Outside form fields, use Ctrl/Meta+N/O/S/Z for New, Projects, Save and Undo, and Ctrl/Meta+Shift+Z or Ctrl/Meta+Y for Redo.

## Route wires and edit memory

1. Choose a jumper color and Free, Orthogonal or Auto routing. New wires default to Free. Legacy wires without explicit visual metadata retain Auto.
2. Click the first exact contact or logical port. When routing a board-to-board jumper, right-click to add corners, then click the last contact. Right-click the same snapped point to remove the last provisional corner. Backspace or Delete also removes the last corner. Escape cancels the wire and Alt bypasses snap where supported.
3. Select a finished wire to drag its user bends or spans, double-click a span to add an anchor, or select a bend and press Delete. Each completed gesture keeps the endpoints fixed and commits one undoable edit.
4. Use Down, Up or Top to order overlapping jumpers. Parallel lanes and local bridges are visual projections. Saved endpoints and authored anchors govern routing and connectivity.

Select a generic MEMORY component and open **Hex Editor** to load or save an image, edit bytes and Apply. Memory v1 stores 1–256 eight-bit words. A new instance starts with 32 zero bytes.

## Run, use instruments and read captures

Use **Inspector** to choose the execution target and configure typed capture, clock and test vectors. Run submits an immutable snapshot. Correct invalid numeric input before Run or Apply. Trigger drafts remain local because current adapters expose no confirmed trigger producer. Stop can cancel a pending Create, and reconnect reconciles the original operation without resubmitting Run.

When the bundled SDK includes the Virtual Digital profile, open **Simulate → Virtual Digital**. Select an owned Remote project and generate or import a CircuitGraph 1.3 projection. Validate and save it, then select the saved circuit revision and a virtual station. Supply capture signals and test vectors when required. The standard Stop, History and Signal Monitor controls apply.

### Author a native project

Start the Windows candidate's `Author` action with an absolute `.cirproj` path in an existing local directory and the candidate's workbench port. It runs the selected helper with the verified standard catalog. Keep it running and enter the displayed token under **Native project**. The helper listens on `127.0.0.1:18173` and grants access to the selected project and exact origin.

Create or open the project and register a JSON list of document `entry` and `contents` pairs. An entry is the Format Core document descriptor, including its dependency links. Contents is a JSON string containing the exact UTF-8 engineering document. The native editor works with the original `.cirlib`, `.cirsch` and `.cir3d` document data. Save checks the manifest and document revisions read by the editor.

Select an authored schematic and, when applicable, a registered assembly. Generate a coherent CircuitGraph 1.3 projection or apply a supported projection through the checked reverse-import plan. Export and verify a package beside the manifest. Restore creates a separate `.restored` directory. To open the restored project, point a new helper at its `project.cirproj`.

- **Power Supply** edits the selected source's voltage, current limit and power state through the document. Displayed voltage and current are requested settings. Power stays unknown.
- **Function Generator** shows requested settings and the selected profile's channel availability. Live Apply requires the current tab's acknowledged Run, an owned running execution with a lease, and a supported allocated channel. ACCEPTED records acceptance. APPLIED requires explicit driver acknowledgement. A lost acknowledgement keeps the original operation identity and blocks another Apply until reconciliation or context teardown.
- **Signal Monitor** reads authorized digital NCAP v1 evidence, preserving ordering, timestamps and `0`, `1` and `X`. **Scope** keeps analog acquisition disabled in the default virtual profile. Its analog viewer can display supplied, decoded NCAP v2 evidence with calibration and clock information.

Select the Scope or Generator model in the Component ribbon and place it in the native assembly. Their model poses are saved with the assembly. The instrument tools open the control windows. See [instrument models](instrument-models.md) and the [graph and service boundaries](../architecture/workbench.md).

See the historical verification for [navigation](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-14-workbench-ux.md) · [compact routing](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-15-compact-wire-routing.md) · [earlier stacking design](https://github.com/cirnetlab/cirnet-remote/blob/745077403f233790bdb6781c36d6502feca01642/docs/verification/2026-10-15-wire-visual-stacking.md).
