# Verify CIRNET Interface

[Tiếng Việt](../../vi/contributing/verification.md) · [Documentation](../index.md)

## GitHub Actions

**Interface Windows x64 verification** runs on pushes to `master`. It builds the dependency inputs from the exact Contracts and Remote commits pinned in the workflow.

The push lane selects the production Contracts source of qualified Foundation
`1.0.0-candidate.2`. It packages the allocator alongside the generated SDK
and verifies the Remote OpenAPI handoff.

Provide `CIRNET_DEPENDENCIES_READ_TOKEN` through [organization Actions secrets](https://github.com/organizations/cirnetlab/settings/secrets/actions) or a repository secret where necessary. Use a fine-grained token with resource owner `cirnetlab` and `Contents: read` on both `cirnet-contracts` and `cirnet-remote`. Both checkouts use this secret. A same-name repository secret takes precedence over the organization secret.

For a manual run, select a Remote **Windows x64 native candidate** run ID and the reviewed `manifestSha256`. Provide `CIRNET_READ_TOKEN` with `Actions: read` on Remote through the same secret mechanism. Keep both secret names; a shared read-only token may serve both when it has the required permissions. Both paths run the component build, unit checks and Chromium platform tests.

## Phase 02 Interface qualification — 2026-11-30

The Interface contribution to Phase 02 — Core System Integration was accepted
on 2026-11-30 at source commit `3ca77dbf3b98b925089b036342380a00667509c9`.

| Check | Result |
| --- | --- |
| [Frozen-baseline push verification](https://github.com/cirnetlab/cirnet-interface/actions/runs/46407218213) | PASS |
| [Reviewed candidate verification, attempt 2](https://github.com/cirnetlab/cirnet-interface/actions/runs/46420485946/attempts/2) | PASS — artifact verification, SDK bootstrap, component checks, build and 38 Chromium platform tests |
| Local installed candidate | PASS — native schematic movement, same-net wiring, undo/redo, free assembly translation, save/reopen, package restoration, Run, Stop, capture and reconnect |

The reviewed run consumed [Remote candidate 46407277135, attempt 2](https://github.com/cirnetlab/cirnet-remote/actions/runs/46407277135/attempts/2)
with manifest SHA-256
`c604ead680514efaa961c8d7763f164aab683338c3b572b14f8a17ca388d4e22`,
Remote `a09ce1bb295793f2f061545d0e67688adfd88635` and additive Contracts
`12b3c29d484730cfd75a1862e997588df424d90f`. The first manual attempt failed
before build because the artifact-read secret was unavailable. The hosted
platform suite is distinct from the installed real-process E2E qualification.

Native graphical authoring covers the implemented operations in the Virtual
Digital native project panel. The main workbench, historical document and
recovery paths, mounted placement, assignments and memory editing remain
supported compatibility paths. Do not retire them without a verified
replacement or explicitly retained boundary.

The [Remote system qualification record](https://github.com/cirnetlab/cirnet-remote/blob/ddd3cd2a2e93a7abc2dc15852a33a077a53248de/docs/en/operations/native-candidate.md)
records the accepted system selection and artifact identities. Documentation
commits do not replace the qualified source commit. Production deployment
and physical execution remain outside this acceptance.

## Local checks

Prepare the [exact build inputs](../guides/getting-started.md) in a fresh copy. Apply the ownership context and session from the bootstrap JSON before running checks. Keep npm cache, browser traces, test bundles and raw logs in that session.

```powershell
npm run check:boundaries
npm test -- --all-script-tests
npx tsc --noEmit -p tsconfig.e2e.json
npm run build
npm run test:e2e:install
npm run test:e2e:platform -- --forbid-only
```

The runner discovers `*.test.ts` recursively in [tests](../../../tests) and preserves each feature path in its build output. [Shared helpers](../../../tests/helpers) and [historical fixtures](../../../tests/fixtures/historical) stay at stable paths. Select a test by suite-relative path, repository-relative path or unique filename. Ambiguous and unknown selections fail before executing tests.

```powershell
npm test -- tests/instruments/oscilloscope.test.ts
node scripts/test.mjs scripts/verification/test-runner.test.mjs
```

`--all-script-tests` includes all recursively discovered `*.test.mjs` files. [Scripts](../../../scripts) separate build and packaging, Contracts bootstrap, verification, browser execution, benchmarks, asset export and utilities. The root launchers keep existing integration commands available. [Browser specs and harnesses](../../../e2e) group auth, projects, workbench, rendering and lab; Playwright discovers the nested specs from the same configuration.

Set `CIRNET_E2E_BROWSER_CACHE` to an absolute external directory to select the pinned Chromium installation. The platform suite exercises depth rendering and pending-observation storage. Verify project startup, New/Open, the 3D and schematic views, and tab switching with the separate native Workbench scenarios.

Use the prepared Remote test API and its usual runner inputs. Start the native
helper with the verified standard catalog and a fresh disposable project
location. Supply `CIRNET_E2E_NATIVE_PROJECT_TOKEN` and
`CIRNET_E2E_STANDARD_CATALOG=selected` to the browser runner.

```powershell
npm run test:e2e -- --forbid-only e2e/workbench/native-recovery.spec.ts
```

Use `e2e/rendering/graphics-recovery.spec.ts` for actual context loss and
restoration and `e2e/workbench/light-theme.spec.ts` for responsive docks and
Focus Mode. For the auth scenarios, also select the verified CircuitGraph 1.3
fixture with `CIRNET_E2E_NATIVE_PROJECTION_FILE` and a Virtual Digital station.

The component-palette benchmark verifies and loads the checked-in source fixtures named in its [baseline manifest](../../../tests/fixtures/historical/40a4cad80be76a5b08943fab51ee2218cb7d7012/manifest.json). The original Git revision identifies provenance.

## Browser against the installed native product

For the installed product, use the same browser cache. Set `CIRNET_E2E_API_TARGET` to `http://127.0.0.1:14173`, `CIRNET_E2E_STATIC_FINGERPRINT` to the selected static artifact fingerprint and `CIRNET_E2E_ADMIN_PASSWORD` to the test administrator credential.

```powershell
node scripts/e2e.mjs test-packaged --forbid-only --grep 'real login|administrator creates|actual authoring UI'
```

The launcher checks the served metadata before running. The full browser suite also requires Remote-owned restart control and test data. See the [deployment guide](../operations/deployment.md).

## Local development storage

With `CIRNET_LOCAL_STORAGE_ROOT` set, use the verified Contracts DEV allocator supporting this setting. Select the reviewed source module via `CIRNET_ARTIFACT_PATHS_MODULE` when the installed DEV archive predates it. Unit bundles, runtime fixtures and direct production builds use an external session. Keep `CIRNET_ARTIFACTS_SESSION` for related runs. Candidate packaging keeps dist in the external source snapshot. Dependency inputs remain under node_modules and .artifacts.

Allocate one approved session in the calling shell before running `npm run build` and `npm run preview`. Keep `CIRNET_ARTIFACTS_SESSION` and select the reviewed Contracts DEV module with `CIRNET_ARTIFACT_PATHS_MODULE`. Preview requires the existing `dist/index.html` in that session. A missing session or incomplete build fails without allocation.
