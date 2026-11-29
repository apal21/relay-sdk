# SDK verification and size measurements

This records completed SDK checks and their limits. Use the platform README to install an SDK or run its development checks. A successful build proves compilation; it does not prove every device, gesture or rendering surface works.

## Latest SDK checks — 29 November 2026

| SDK | Completed checks |
| --- | --- |
| iOS | 51 XCTest cases on the arm64 simulator. Coverage includes trigger configuration, events without a window, capture restrictions during configuration loading, form data, retries, cancellation, diagnostics and bounded/circular payloads. Earlier x86_64 compilation predates these changes. |
| Android | 34 JVM tests, lint with no errors, a Release AAR build and 18 emulator cases on API 37.1, plus a focused rerun of the expanded capture-setting case. Coverage includes events without an Activity, cancellation/late completion, rapid capture-setting changes, configuration gating, protected capture, rotation, diagnostics and payload limits. |
| React Native | 41 JavaScript tests, strict types, both-platform Codegen and five UIKit bridge cases. Both native adapters compile against generated bindings in a packed-package consumer. Checks include normalized input, shutdown during normalization, event acknowledgement/file lifetime, retry IDs and Close before a queued invocation starts. |
| Web | 100 unit tests, strict types, package/SSR checks and 22 Chromium/WebKit browser cases. Coverage includes GET/POST at the same trigger URL, events without UI, binary upload, attached form data, cancellation after presentation, private capture, focus and bounded/circular payloads. |

These suites passed **271 test executions** before the additional focused rerun. Browser cases count once per tested browser engine. Tests and their dependencies do not ship in application runtime code.

**SSR** means server-side rendering. Its check imports the package without browser globals; opening the form still requires a browser.

The diagnostic additions introduced no runtime library, permission, entitlement, required-reason API declaration, asset or background monitor. React Native reuses the canonical native collectors. Distribution checks compare staged native files with their source and exclude dependency trees, fixtures, tests, build outputs, source maps and local configuration. Required privacy resources, strings and third-party notices remain.

The review reproduced and fixed cancellation, capture-setting and reentrant-callback bugs. Regression tests check that disabled capture stays disabled for an active invocation, including while settings load and when capture started disabled. They also check that old cleanup cannot discard a newer report, closing during input normalization cannot present UI, and aborting a visible web form cancels its pending handler. Other cases cover malformed signals, sparse context arrays, unreadable nested values, truncation markers and safe Android submission errors.

The current complete Swift UIKit/SwiftUI examples, both complete Kotlin files, the React Native screen and web initialization examples type-check. Integration guides have no consumer-project links or required sibling documentation. Packed README files include their essential instructions.

Each SDK also has a package-root `AGENTS.md` for app integration and SDK maintenance. Its Swift, Kotlin and TypeScript examples type-check. Checks across all 17 Markdown files cover local links, configuration JSON and shell syntax. Both npm archives include their own guide. Installed archive files match the packed files, all 21 staged React Native core files match the canonical native sources, and consumer lockfiles match the archive checksums. Documentation is excluded from compiled app code.

Trigger loading, invocation and payload normalization add no dependency, permission, asset, polling loop or persistent cache. Backend-disabled features cannot be re-enabled by host setters. One trigger ID is configured per client. Local mode retains backend-free form callbacks. Tests use local HTTP fixtures; a deployed service is not included or certified by these checks.

## Current web JavaScript size

Measured on the minified ESM output including diagnostics, backend configuration, trigger dispatch and payload normalization:

| Module | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Entry | 25,768 B | 9,665 B | 8,543 B |
| Lazy screenshot renderer | 203,663 B | 47,810 B | 38,844 B |
| Both modules | 229,431 B | 57,475 B | 47,387 B |

Compression uses gzip level 6 and Brotli quality 11. Trigger dispatch, bounded input normalization and the review fixes add **2,358 gzip bytes** to the earlier configuration-enabled entry. The lazy renderer is unchanged and loads only when capture is requested. Declarations, documentation and HTTP headers are excluded.

## Earlier native application measurements — 28 November 2026

These paired arm64 Release measurements include built-in delivery but **predate diagnostics, backend configuration and trigger/event support**. They have not been repeated for the current native source. Each pair used the same host/build inputs with and without the SDK, excluding tests, development tools and unrelated assets.

| Integration | Added raw payload | Added compressed artifact |
| --- | ---: | ---: |
| Native iOS | 183,927 B | 83,224 B unsigned ZIP proxy |
| Native Android, R8/resource shrinking | 59,132 B | 28,180 B signed APK |
| React Native iOS | 311,770 B | 127,673 B unsigned ZIP proxy |
| React Native Android, R8/Hermes | 132,182 B | 109,020 B signed APK |

React Native rows already include the native implementation; do not add the standalone native row again. Shared React/Hermes framework files matched between paired builds.

- **Raw payload** is the sum of uncompressed file sizes, not runtime RAM or installed disk allocation.
- **APK** is an Android installation package. These are actual signed APK differences.
- **Unsigned ZIP proxy** is an IPA-like local compression comparison, not an App Store download measurement.

Compiler, ABI, host dependencies and store processing affect final size. Package archives and AARs include different material and cannot establish the incremental size of a final application. README changes affect an npm tarball but do not add documentation to compiled app code. Measure matched Release builds to establish the cost in your own app.

## Known limits

- Firefox did not run on the recorded Mac because its browser runtime failed before loading the page; no Firefox pass is claimed.
- WebKit automation does not certify every Safari version or device. DOM screenshots remain approximate.
- Android API 24–25 fallback capture compiled; device execution covered API 37.1. Separate hardware surfaces need device checks.
- Physical shake, vendor-specific diagnostics and protected rendering should be checked on intended devices.
- Native drawing/encoding and browser rendering cannot always be interrupted mid-call. Capture deadlines discard late results rather than guarantee CPU preemption.
- Supplied-object snapshots are bounded and intentionally incomplete. Custom proxies, iterators, error formatters and native implementations cannot be made side-effect-free or preempted. No automatic error interception or crash recovery is provided.
- Live-service delivery needs verification against the service's validation and upload policy. Public keys are not app attestation, and client checks do not provide server-side abuse protection.

No claim of zero overhead, guaranteed store approval or exhaustive device coverage is made. Licensing remains `UNLICENSED` until a license is selected.
