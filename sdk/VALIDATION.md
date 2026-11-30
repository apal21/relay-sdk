# Verification and size record

Updated 30 November 2026 for the headless Relay version-2 contract: `teamId` and `relayId` at initialization, one automatic `send` method, real multipart files and backend-configured upload limits. Only completed checks are counted. Tests, examples and development tools do not enter SDK runtime size.

## Completed checks

| SDK | Completed checks |
| --- | --- |
| Web | 188 unit tests; strict types; isolated package/SSR checks; 11 Chromium and 11 WebKit cases |
| iOS | 45 SDK XCTest cases; 9 native app integration cases |
| Android | 70 JVM and 25 device cases without skips; lint, Release AAR, examples and separate host builds; live multipart bytes, screenshots, context-preserving retry and relay replacement |
| React Native | 65 JavaScript regressions; both-platform Codegen; isolated declarations/package checks; 11 Swift bridge cases and 3 Android file-provider cases; native builds and 21 live Expo Android scenarios; 10 Expo iOS UI cases, including a focused exact-file-hash rerun |

The separate local endpoint passed 42 HTTP cases. The standalone browser app passed 16 integration cases in each of Chromium and WebKit, including JavaScript-disabled URL-encoded/multipart forms, Unicode, empty/repeated fields and binary file hashes. Expo Web production export/types and 10 scenario groups per engine also passed. Builds, mobile runtimes and browser engines ran sequentially.

Firefox could not launch its renderer on this Mac because of the host sandbox/framebuffer environment, before SDK assertions ran. No Firefox pass is claimed. Browser and native checks do not certify every OS, device or vendor surface. The local endpoint verifies receipt of actual bytes; it does not provide durable storage or certify the excluded production backend.

## Web runtime size

Minified, split ESM output targeting ES2022, built with tsup without source maps. Each file uses gzip level 6:

| Module | Raw | gzip |
| --- | ---: | ---: |
| Entry | 22,008 B | 8,152 B |
| Lazy screenshot renderer | 203,663 B | 47,810 B |
| Both | 225,671 B | 55,962 B |

The renderer loads only when capture is requested. These are shipped JavaScript bytes, not RAM or a native app-size increase. Declarations, tests, examples and docs are excluded.

## Native iOS final-app size

Paired minimal UIKit hosts used identical inputs except the SDK. Measured with Xcode 27.2/iPhoneOS 27.2, device arm64, iOS 15 deployment, Release `-O`, dead stripping and unsigned output. The SDK host retains automatic JSON/diagnostics, multipart Data/file inputs, context, cancellation, destruction and capture.

| Measurement | Without SDK | With SDK | Increase |
| --- | ---: | ---: | ---: |
| Uncompressed app files | 111,805 B | 524,867 B | 413,062 B (403.38 KiB) |
| ZIP-compressed Payload proxy | 17,564 B | 159,093 B | 141,529 B (138.21 KiB) |

The uncompressed increase includes 410,768 B of executable and 2,294 B of privacy resources. The ZIP uses deflate level 9; it is a local IPA-like proxy, **not an App Store download measurement**. Tests and build dependencies are excluded. Host code and toolchain settings affect the result.

## Native Android final-app size

Paired minified Release unsigned APKs used Kotlin 2.2, AGP 8.13.2, JDK 17, compile API 36 and minimum API 24. Both hosts kept the same UI, assets, manifest and normal network permissions. The SDK host retains automatic input handling, multipart bytes/File/Uri inputs, context, cancellation, destruction and capture.

| Measurement | Without SDK | With SDK | Increase |
| --- | ---: | ---: | ---: |
| APK | 17,328 B | 64,540 B | 47,212 B (46.11 KiB) |
| Uncompressed DEX | 4,060 B | 103,980 B | 99,920 B (97.58 KiB) |

DEX is compiled Android code; its uncompressed size differs from the compressed APK. The Release AAR was 122,075 B, but that archive is **not** the final app increase. Store processing and the host's shared code/shrinking can change the result.

## React Native runtime and packaging

Compiled, packaged React Native JavaScript measured **38,105 B raw / 11,420 B gzip before Metro/Hermes**, summing seven runtime files and compressing each separately at gzip level 6. This is the JavaScript portion, not the final APK/IPA increase. A paired final-app measurement for React Native is not available; do not treat these JavaScript bytes as its APK/IPA increase.

The independent Expo consumer installed archives without sibling repository dependencies or package symlinks. Installed files matched the final archives. Native adapter/helper sources and generated bridge signatures matched the built native consumers. The RN archive has 32 files, and web has 7; required native resources and independent docs are included, with no tests, dependency trees, source maps or temporary build folders.

All 21 Android live scenarios completed, with one explicit UI recovery. The run observed a native PNG transport failure before a storage request reached the local endpoint. The app's explicit retry with the same submission ID recovered. Its underlying cause is unconfirmed; no SDK automatic retry or connection workaround was added. Expo iOS verified exact attachment sizes/hashes. Both platforms left no SDK temporary screenshots, and caller-owned files remained unchanged.

## Measuring other hosts

Use matched Release builds of the same host with and without Relay, keeping toolchain, architecture, optimization and assets identical. Include RN's native adapters in its comparison; do not add standalone native SDK costs again.

Package archives, AARs, debug apps, runtime RAM and store downloads measure different things. Native multipart bodies are assembled in memory; choose service upload limits suitable for the target devices. Web's optional screenshot renderer is lazy, so measure it separately from the entry module.

## Limits of verification

- DOM screenshots are approximate and cannot cover every CSS feature or cross-origin surface.
- Android API 24–25 rendering differs from PixelCopy; protected/hardware surfaces need intended-device checks.
- Drawing cannot always stop mid-call. Deadlines ignore late results rather than promise immediate CPU interruption.
- Diagnostic inspection is bounded and incomplete; it cannot make arbitrary host code side-effect-free.
- The local endpoint cannot certify production authorization, deduplication, storage policy, networking or abuse controls.

Results apply to the listed hosts and toolchains; other devices still need checks. Licensing remains `UNLICENSED`.
