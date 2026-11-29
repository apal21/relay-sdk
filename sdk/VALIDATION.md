# SDK verification and size measurements

This records completed SDK checks and their limits. Use the platform README to install an SDK or run its development checks. A successful build proves compilation; it does not prove every device, gesture or rendering surface works.

## Latest SDK checks — 29 November 2026

| SDK | Completed checks |
| --- | --- |
| iOS | arm64/x86_64 simulator test builds; all 36 XCTest cases. Coverage includes lifecycle, capture, stable retries, cancellation, host UI traits, diagnostic validation and bounded network sampling. |
| Android | 24 JVM tests, lint with no errors and a Release AAR build; 10 device cases on API 37.1. Coverage includes protected content, rotation, cancellation, diagnostic units, effective RTL, missing services and no UI-thread disk access after class warmup. |
| React Native | 28 JavaScript tests, strict source/test types, iOS/Android Codegen, isolated packed-package checks and three UIKit bridge cases. Coverage includes temporary-file ownership, nested diagnostic serialization, retries and cancellation. |
| Web | 60 unit tests, strict types, isolated package/SSR checks and 18 Chromium/WebKit browser cases. Coverage includes private capture exclusions, focus, delivery, optional getter failures, frozen retry snapshots and reentrant open/close/destroy. |

**SSR** means server-side rendering. Its check imports the package without browser globals; opening the form still requires a browser.

The diagnostic additions introduced no runtime library, permission, entitlement, required-reason API declaration, asset or background monitor. React Native reuses the canonical native collectors. Distribution checks compare staged native files with their source and exclude dependency trees, fixtures, tests, build outputs, source maps and local configuration. Required privacy resources, strings and third-party notices remain.

The review fixed two concrete issues: browser getters could reenter opening after disposal, and Android layout direction needed the resolved host view rather than a locale assumption. Regression tests cover both. Ordinary fallback, cancellation and version guards are retained because they handle supported failure paths.

The documentation cleanup was checked separately: all eight Swift snippets, both complete Kotlin files, the React Native screen and the web initialization/delivery examples type-check. SDK shell examples pass syntax checks. Integration guides have no consumer-project links or required sibling documentation. Packed README files include their essential instructions.

Two unused demo projects and three unused React Native development dependencies were removed. SDK-local Codegen now generates library bindings directly, without discovering an app project. Both platform outputs and isolated consumer checks pass. Native fixtures required by the SDK tests remain. These cleanup changes do not change runtime APIs or compiled runtime source.

## Current web JavaScript size

Measured on the minified ESM output after adding diagnostics:

| Module | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Entry | 17,158 B | 6,740 B | 5,868 B |
| Lazy screenshot renderer | 203,663 B | 47,810 B | 38,844 B |
| Both modules | 220,821 B | 54,550 B | 44,712 B |

Compression uses gzip level 6 and Brotli quality 11. Capture loads the renderer only when requested. Diagnostics added **819 gzip bytes** to the preceding entry; the renderer is unchanged. Declarations, documentation and HTTP headers are excluded.

## Earlier native application measurements — 28 November 2026

These paired arm64 Release measurements include built-in delivery but **predate the diagnostic additions**. They have not been repeated for the current native source. Each pair used the same host/build inputs with and without the SDK, excluding tests, development tools and unrelated assets.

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
- Live-service delivery needs verification against the service's validation and upload policy. Public keys are not app attestation, and client checks do not provide server-side abuse protection.

No claim of zero overhead, guaranteed store approval or exhaustive device coverage is made. Licensing remains `UNLICENSED` until a license is selected.
