# CIRNET Interface version 0 changelog

[Changelog index](README.md)

## Unreleased

- Align the allocator lockfile metadata with the canonical `cirnet-artifact-paths` command.
- Attach the committed native project projection to Assignment 3.0. Select assignments when running saved Virtual Digital circuits.

### Fixed

- Fix the E2E TypeScript check for the native assembly drag test by querying the canvas owner document.
- Keep the active native session intact until a replacement project is ready. Show editor commands and navigation for the loaded view.
- Restore native 3D and schematic rendering in the Light Workbench. Keep project management outside the design viewport and synchronize tabs with successfully loaded documents.
- Keep mounted parts and annotations in place when deleting a breadboard in native assembly. Undo restores the original mounts and wiring.
- Clear pending Inspector validation when the committed native source changes.
- Apply the latest selected projection file to the current native schematic and discard reads from previous file or document selections.
- Build Windows CI inputs from the frozen Foundation Contracts revision and its relocated artifact allocator package.

### Added

- Edit inline 8-bit memory images in native schematics with revision fencing, Undo/Redo, MemoryImage import/export and CircuitGraph 1.3 projection.
- Author assembly links from exact component ports and board contacts in the native project panel and preview the resulting projection through the selected Remote handoff.
- Import canonical CircuitGraph projections and run a saved circuit revision from the Simulate ribbon when bundled with the Virtual Digital SDK profile.
- Edit an operator-selected native project through the locked Project Manager, Format Core and Contracts Projection Adapter.

- Add the seven-tab engineering Ribbon, Activity Bar, independently pinnable docks and a read-only Schematic view of authored circuit connections.
- Introduce the CIRNET LAB Light Workbench with a Project Explorer, docked PropertyManager, command search and reversible Focus Mode.
- Add keyboard and pointer resizing for both docks and a 3D view tab with an editing toolbar.

### Changed

- Record future graphics and schematic engine ownership and retain CircuitGraph 1.3 as the supported exchange version.
- Unify dialogs, workbench popups and floating windows with the light theme. Place new windows in available workspace and expose open windows in the status bar.
- Extend command search to editor and layout actions and standardize Ribbon group icons around the existing instrument artwork.
- Group Interface source, tests, scripts and browser suites by responsibility. Discover nested tests and accept unambiguous targeted selectors.
- Group the procedural Three.js instrument models, artwork and chassis in `src/three/instruments/` and document workbench source ownership.
- Standardize English major-version changelog navigation.

## v0.3.0-dev.1 — Development

Git tags and GitHub Releases provide no publication date for this development version.

### Added

- Add an Interface verification workflow that selects a Remote candidate by run ID and checks all four build inputs against its reviewed manifest.

### Changed

- Migrate the Vue and Three.js workbench, browser tests and assets. Select native Contracts and Remote build inputs by digest.
- Link the workbench safety boundary to CIRNET Lab-First.
- Run Interface CI on master pushes using generated inputs from pinned sources, and allocate manual candidate paths after the runner starts.
- Limit the private dependency secret to the Contracts checkout.
- Authenticate the pinned Remote checkout after Remote became private.
- Check the pinned CI toolchain order and reconnect the real browser event stream after a virtual AND run without replaying Create or Run.
- Use the verified source fixtures for the palette benchmark and pin the independent Contracts and Remote roots in CI.

**Source**

- [Native implementation baseline](https://github.com/cirnetlab/cirnet-interface/commit/216d965cafaf164686e8134ae8603d907fc6d381)
