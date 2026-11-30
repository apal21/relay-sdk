# Verification and size record

Updated 30 November 2026. The current revision moves SDK options into the host app and adds optional ten-second replay modules. It removes the settings request. The version-2 event envelope and receipt stay unchanged; replay uses a separate version-1 media protocol.

## Replay implementation: initial compilation checks

This milestone is limited to compilation and package checks. New replay runtime, browser, simulator/emulator and physical-device checks are deferred. No completed replay recording, codec, playback, lifecycle, privacy or upload test is claimed here. Compilation alone cannot verify those behaviors.

Completed checks for this revision:

| Target | Compilation/package check only |
| --- | --- |
| Web | SDK build/pack and isolated SSR-import/notices checks passed (12 archive files); replay/MP4/delivery test sources passed strict TypeScript compilation. No browser or unit tests executed |
| iOS | `build-for-testing` succeeded for the SDK, optional `RelayReplay` product and test target on generic iOS Simulator arm64/x86_64; the separate Swift consumer's Release arm64 build also passed. All 55 defined SDK test cases compiled; no tests executed |
| Android | Core/replay Release AARs, JVM-test Kotlin, the example's Android-test APK and the separate Kotlin consumer's Debug build compiled successfully. No JVM or instrumentation tests executed |
| React Native | Core/replay archives passed TypeScript compilation/native staging; Codegen produced both platforms' bindings. Core/addon regression sources also passed strict TypeScript compilation. No JavaScript or bridge tests executed |
| Standalone web consumer | TypeScript and Vite production build passed; no browser execution |
| Expo consumer | Fresh archives installed; host TypeScript, Android arm64 Debug assembly/Hermes production export, iOS arm64 Debug build for a generic Simulator and Expo Web production export passed. CocoaPods installed both SDK/replay pods from archives. No emulator, Simulator app or UI-test execution |
| Local endpoint | Node syntax checks passed for `server.mjs`, `mp4.mjs` and `server.test.mjs`; the server and its tests were not run |

Source review tightened recorder ownership, late callback cleanup, foreground frame scheduling and URL validation. Compilation confirms the code builds; these behaviors still need runtime tests.

The iOS manifest is `sdk/ios/Package.swift`; there is no repository-root Swift package. The native consumer resolves `../../sdk/ios`. The local package and consumer passed iOS Simulator compilation after this path change; no runtime test is implied.

Current measurements follow. A paired final APK/IPA measurement for React Native is still unavailable. Older measurements and executed runtime checks are labeled historical below; none validate the new replay runtime. Tests, examples and development tools are excluded from app contents in these measurements.

## Distribution preparation

The distribution-only source snapshot was checked locally on 30 November 2026. All three npm packages passed their existing unit suites (216 web, 76 React Native core, 16 replay), builds, archive checks and independent installation without source links. Both React Native packages passed Codegen. Twelve release/export safety tests passed. The Swift package and test sources compiled; the exported manifest resolves both products and privacy resources. These checks supplement the earlier compilation-only milestone.

Android passed 84 JVM tests, Release lint, local Maven publication and compilation in a separate consumer using the published replay/core coordinates. Artifact licenses, dependency metadata and stale-signature cleanup were verified. A Central bundle and all ten detached signatures were checked locally with a disposable signing key; the test ZIP and private key were removed. An unsigned bundle was correctly refused. The GitHub workflow passed static checks but has not run remotely; production-key/Central validation, registry publication and physical-device tests remain unverified. Distribution tooling adds no SDK runtime code or dependencies.

## Current web runtime size

Minified, split ESM output. Measurements use Node.js 26.13.1 `gzipSync` at level 6 per file; totals sum those compressed files:

| Module | Raw | gzip |
| --- | ---: | ---: |
| Base entry | 11,612 B | 4,585 B |
| Shared runtime chunk | 10,680 B | 4,373 B |
| Core total | 22,292 B | 8,958 B |
| Optional replay increment | 15,030 B | 6,061 B |
| Lazy DOM renderer | 203,663 B | 47,810 B |
| Core + renderer (PNG capture) | 225,955 B | 56,768 B |
| Core + replay + renderer | 240,985 B | 62,829 B |

The core entry contains no video encoder. Replay adds its optional module; PNG/replay capture loads the existing DOM renderer when needed. The shared chunk is counted once. These are shipped JavaScript bytes, not memory use or a native-app increase; the host bundler/compression can change the result. Package archive bytes are not app-size measurements.

## Current native iOS final-app size

Three matched minimal UIKit hosts used Xcode 27.2/device SDK 27.2, arm64, iOS 15, Release `-O`, dead stripping and unsigned output. Builds ran sequentially. Integration calls retained the SDK APIs; examples, tests and toolchains are not included in app contents.

| Measurement | Without SDK | Core | Core + replay |
| --- | ---: | ---: | ---: |
| App files | 90,394 B | 512,008 B | 851,633 B |
| Executable | 89,392 B | 508,712 B | 846,752 B |
| ZIP Payload proxy | 15,271 B | 160,402 B | 263,163 B |

| Increase | Core | Replay added to core | Combined |
| --- | ---: | ---: | ---: |
| App files | 421,614 B (411.73 KiB) | 339,625 B (331.67 KiB) | 761,239 B (743.40 KiB) |
| ZIP proxy | 145,131 B (141.73 KiB) | 102,761 B (100.35 KiB) | 247,892 B (242.08 KiB) |

ZIP uses deflate level 9 and is a local IPA-like proxy, **not an App Store download measurement**. App totals include resources; executable sizes show the code portion. These results apply to this host/toolchain, not every app.

## Current native Android final-app size

Three matched minimal hosts used AGP 8.13.2, Kotlin 2.2, JDK 17, compile API 36 and minimum API 24. Release APKs used R8 shrinking and the same UI and permissions. Builds ran sequentially; examples, tests and build tools are not included in app contents.

| Measurement | Without SDK | Core | Core + replay |
| --- | ---: | ---: | ---: |
| APK | 16,320 B | 61,080 B | 82,988 B |
| Uncompressed DEX | 1,656 B | 96,748 B | 139,516 B |

| Increase | Core | Replay added to core | Combined |
| --- | ---: | ---: | ---: |
| APK | 44,760 B (43.71 KiB) | 21,908 B (21.39 KiB) | 66,668 B (65.11 KiB) |
| DEX | 95,092 B (92.86 KiB) | 42,768 B (41.77 KiB) | 137,860 B (134.63 KiB) |

DEX is compiled Android code; it is compressed inside the APK. Store processing, shared host code and optimizer choices can change the final increase. Keep the control and SDK builds from the same measurement set.

## Current React Native JavaScript size

Packaged JavaScript before Metro/Hermes, counting the exact runtime file list. Measurements use Node.js 26.13.1 `gzipSync` at level 6 separately per file:

| Package portion | Runtime files | Raw | gzip |
| --- | ---: | ---: | ---: |
| Core | 7 | 39,770 B | 11,734 B |
| Optional replay addon | 4 | 15,196 B | 4,452 B |
| Both | 11 | 54,966 B | 16,186 B |

These figures cover JavaScript only. They exclude RN's native adapters/recorders and are **not** a final APK/IPA increase. A paired RN app measurement is not available. Its native code is shared with the native SDKs, but shared-code elimination and the host build prevent an exact result by adding the standalone measurements together.

## Recording data and runtime cost

Video targets 500,000 bits per second. At that target, ten seconds is about **625,000 bytes (610.35 KiB)** before MP4 overhead. This is arithmetic from the encoder setting, not a measured clip size. Screen content, keyframes, dropped frames and encoder behavior change actual output. Each clip is capped at 2 MiB and contains no audio.

The compressed rolling history is capped at 2 MiB. The SDK-controlled retention budget is 8 MiB with at most four leases and one media worker; all caps apply together. This budget is not total process memory: renderer/raster copies, networking and platform codec/GPU buffers can allocate more.

Actual peak RAM/RSS, CPU load, frame drops and battery use have **not** been benchmarked for this revision. Automatic sampling starts at 1 fps and targets 1–5; fixed 1–10 fps values are requested rates, not a guarantee that busy devices render every frame. Code/download-size measurements above cannot predict these runtime costs.

## Historical checks before local configuration and replay

| SDK | Completed checks on the preceding implementation |
| --- | --- |
| Web | 203 unit tests; strict types; package/SSR checks; 12 Chromium and 12 WebKit cases |
| iOS | 45 SDK XCTest cases on the iOS Simulator, including invalid capture geometry |
| Android | 70 JVM and 27 emulator cases without skips; lint, Release AAR and example builds; failed metadata/capture and throwing-callback recovery |
| React Native | 68 JavaScript regressions; strict types; 11 Swift bridge cases on the iOS Simulator and 6 Android emulator bridge cases from the packed package, including failing runtime callbacks |

The earlier consumer runs passed 42 local-endpoint HTTP cases, 16 standalone browser cases per engine, 9 native Swift UI cases, native Kotlin live multipart/retry checks, 21 Expo Android scenarios, 10 Expo iOS UI cases and 10 Expo Web groups per engine. They used simulators/emulators and Chromium/WebKit, not physical phones. Those full consumer flows preceded the failure-isolation update and were not repeated for it; the SDK-specific checks above covered that implementation's guards. All builds and runtimes run sequentially.

Firefox could not launch its renderer on this Mac because of the host sandbox/framebuffer environment, before SDK assertions ran. No Firefox pass is claimed. Browser and native checks do not certify every OS, device or vendor surface. The local endpoint verifies receipt of actual bytes; it does not provide durable storage or certify the excluded production backend.

## Historical web runtime size

Minified, split ESM output targeting ES2022, built with tsup without source maps. Each file uses gzip level 6:

| Module | Raw | gzip |
| --- | ---: | ---: |
| Entry | 22,175 B | 8,215 B |
| Lazy screenshot renderer | 203,663 B | 47,810 B |
| Both | 225,838 B | 56,025 B |

The renderer loads only when capture is requested. These are shipped JavaScript bytes, not RAM or a native app-size increase. Declarations, tests, examples and docs are excluded.

## Historical native iOS final-app size

Paired minimal UIKit hosts used identical inputs except the SDK. Measured with Xcode 27.2/iPhoneOS 27.2, device arm64, iOS 15 deployment, Release `-O`, dead stripping and unsigned output. The SDK host retains automatic JSON/diagnostics, multipart Data/file inputs, context, cancellation, destruction and capture.

| Measurement | Without SDK | With SDK | Increase |
| --- | ---: | ---: | ---: |
| Uncompressed app files | 111,805 B | 527,227 B | 415,422 B (405.69 KiB) |
| ZIP-compressed Payload proxy | 17,564 B | 160,501 B | 142,937 B (139.59 KiB) |

The uncompressed increase includes 413,128 B of executable and 2,294 B of privacy resources. The ZIP uses deflate level 9; it is a local IPA-like proxy, **not an App Store download measurement**. Tests and build dependencies are excluded. Host code and toolchain settings affect the result.

## Historical native Android final-app size

Paired minified Release unsigned APKs used Kotlin 2.2, AGP 8.13.2, JDK 17, compile API 36 and minimum API 24. Both hosts kept the same UI, assets, manifest and normal network permissions. The SDK host retains automatic input handling, multipart bytes/File/Uri inputs, context, cancellation, destruction and capture.

| Measurement | Without SDK | With SDK | Increase |
| --- | ---: | ---: | ---: |
| APK | 17,328 B | 64,616 B | 47,288 B (46.18 KiB) |
| Uncompressed DEX | 4,060 B | 104,588 B | 100,528 B (98.17 KiB) |

DEX is compiled Android code; its uncompressed size differs from the compressed APK. The Release AAR was 122,899 B, but that archive is **not** the final app increase. Store processing and the host's shared code/shrinking can change the result.

## Historical React Native runtime and packaging

Compiled, packaged React Native JavaScript measured **39,245 B raw / 11,667 B gzip before Metro/Hermes**, summing seven runtime files and compressing each separately at gzip level 6. This is the JavaScript portion, not the final APK/IPA increase. A paired final-app measurement for React Native is not available; do not treat these JavaScript bytes as its APK/IPA increase.

The independent Expo consumer installed archives without sibling repository dependencies or package symlinks. The earlier full native consumer builds preceded the failure-isolation update. Its shared iOS capture source was rebuilt in those bridge tests, and its Android adapter was tested from that archive. The RN archive has 32 files, and web has 7; required native resources and independent docs are included, with no tests, dependency trees, source maps or temporary build folders.

All 21 Android live scenarios completed, with one explicit UI recovery. The run observed a native PNG transport failure before a storage request reached the local endpoint. The app's explicit retry with the same submission ID recovered. Its underlying cause is unconfirmed; no SDK automatic retry or connection workaround was added. Expo iOS verified exact attachment sizes/hashes. Both platforms left no SDK temporary screenshots, and caller-owned files remained unchanged.

## Measuring other hosts

Use matched Release builds of the same host with and without Relay, keeping toolchain, architecture, optimization and assets identical. Include RN's native adapters in its comparison; do not add standalone native SDK costs again.

Package archives, AARs, debug apps, runtime RAM and store downloads measure different things. Native multipart bodies are assembled in memory; choose local file allowances suitable for the target devices and respect service limits. Measure replay as a separate optional module, including its native recorder/encoder and video buffers; do not infer its cost from the historical core-only figures. Web's optional screenshot renderer is lazy, so measure it separately from the entry module.

## What compilation does not verify

- DOM screenshots are approximate and cannot cover every CSS feature or cross-origin surface.
- Android API 24–25 rendering differs from PixelCopy; protected/hardware surfaces need intended-device checks.
- Drawing cannot always stop mid-call. Deadlines ignore late results rather than promise immediate CPU interruption.
- Diagnostic inspection is bounded and incomplete; it cannot make arbitrary host code side-effect-free.
- The local endpoint cannot certify production authorization, deduplication, storage policy, networking or abuse controls.

Replay additionally needs tests for H.264 support, complete MP4 playback, rolling-window boundaries, resource caps, scope sharing, cleared history, same-ID retries and event-first failure isolation. Local file allowances must also be exercised after removing the settings request. These runtime checks have not been run for this revision.

Historical results apply to the listed hosts and toolchains. The SDKs are licensed under the [Apache License 2.0](../LICENSE); third-party components retain their own licenses.
