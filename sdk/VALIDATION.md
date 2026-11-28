# Verification and size measurements

The current direct-delivery checks and size measurements appear first. The later historical sections retain the earlier callback-only baseline. These results cover the SDKs and test apps; server implementation is maintained separately.

## Current direct-delivery verification — 28 November 2026

| Component | Checks that passed |
| --- | --- |
| iOS | 29 SDK tests on an iPhone 17 Pro/iOS 26.5 simulator; simulator test builds for arm64 and x86_64. A later focused Close-layout test also passed all 16 narrow/wide, normal/largest-text, LTR/RTL and light/dark combinations. |
| Android | 24 JVM tests; Release AAR and native callback example APK builds. |
| React Native | 26 JavaScript tests, strict build, both Codegen targets, isolated packed-package checks and three UIKit bridge tests. The packed SDK also compiled in both Expo native apps: Android arm64 Debug and generic iOS arm64 simulator Debug. |
| Web | 46 unit tests, strict types, package/SSR checks and 16 Chromium/WebKit browser cases, including an actual HTTP multipart upload and waiting for the final receipt. |

The web and React Native JavaScript suites also passed under Node 26. No new client runtime dependency was added for HTTP, AWS, file access or cryptography. React Native continues to pass image files by temporary URI; its native acknowledgement now carries a safe optional failure message, so consumers must rebuild their native app after updating the package.

### Current final-app size added with delivery enabled

These are paired arm64 Release builds with the same host UI/build inputs, normal optimizations, and built-in delivery actually retained. Tests, example assets and build dependencies are excluded from the measured runtime difference. React Native rows already include the native implementation; do not add the standalone native row again.

| Integration | Raw application payload added | Compressed artifact added |
| --- | ---: | ---: |
| Native iOS | 183,927 B | 83,224 B unsigned ZIP proxy |
| Native Android, R8/resource shrinking | 59,132 B | 28,180 B signed APK |
| React Native iOS | 311,770 B | 127,673 B unsigned ZIP proxy |
| React Native Android, R8/Hermes | 132,182 B | 109,020 B signed APK |
| Web, both JavaScript modules | 218,666 B | 53,731 B gzip / 43,992 B Brotli |

iOS ZIP values are unsigned IPA-like DEFLATE-9 comparisons, not measured App Store downloads. Android APK differences are actual signed APK file differences; their raw column sums decompressed contents. Store processing, ABIs, host dependencies and compiler settings can change the result in another app.

The native iOS main executable changed from 88,088 B to 269,712 B in its small matched host. Android's matched APK changed from 20,864 B to 49,044 B. React Native Android changed from 14,805,928 B to 14,914,948 B; its common React/Hermes libraries remained byte-identical. React Native iOS raw app size changed from 19,686,408 B to 19,998,178 B; all 12 common embedded framework files remained byte-identical.

Web's entry module is 15,003 B raw, 5,921 B gzip and 5,148 B Brotli. Its lazy capture module remains 203,663 B raw, 47,810 B gzip and 38,844 B Brotli. Only the entry is needed initially; capture loads when requested. Compression used gzip level 6 and Brotli quality 11. Relative to the earlier entry, delivery adds 1,171 gzip bytes; the capture dependency is unchanged.

Source hashes and retained delivery markers were checked in the paired native measurements. Package-archive sizes are separate: README edits change a `.tgz` size without adding that documentation to the final app. The records represent measured code snapshots, not a registry publication.

### Remaining release checks

Direct delivery still needs verification against a live service. Firefox could not be exercised on this Mac's existing runtime. The new Android Close alignment compiled and was checked in source, but its actual large-text/RTL layout still needs a device check. Browser WebKit tests do not certify every Safari device, and native build/test results do not replace physical-device shake, host-specific protected-surface or accessibility checks.

## Historical callback-only baseline

The sections below describe the SDK before direct delivery was added. Their sizes and feature limits apply to that earlier version; use the current results above for this implementation.

This file records checks that were actually run for SDK **0.1.0**. It is a reference, not the installation guide. Start with the [SDK overview](README.md) or [local test apps](../test-apps/README.md) to run the code yourself.

A **build** checks that code compiles into an app or library. A **unit test** checks a small part of the code. A **device/instrumented test** runs on an emulator or device. A successful build alone does not prove that capture, gestures or every UI flow works.

The documentation rewrite did not change SDK runtime code. The results below come from the implementation/review and test-app checks already performed; they were not all rerun just to edit documentation.

## 1. SDK checks that passed

| SDK | Recorded result |
| --- | --- |
| iOS | Swift package and UIKit/SwiftUI example built. **20 XCTest tests passed** on an arm64 iPhone 17 Pro simulator with iOS 26.5 and Xcode 27.2. Covered shake forwarding, stable retries, screenshot removal, cancellation, rendering/presentation callbacks and SwiftUI lifecycle. Release example built too. |
| Android | **13 unit tests and 8 instrumented tests passed**. Lint, release library and example APK builds passed. Device tests ran on the API 37.1 arm64 emulator. Lint had no errors and two dependency-version advisories. |
| React Native | **16 JavaScript lifecycle/protocol tests and 3 UIKit-hosted native bridge tests passed**. TypeScript, isolated public-type imports and both Codegen targets passed. The packed package built in separate iOS and Android apps without sibling SDK source folders; a production Metro bundle also built. The bare host used RN 0.86.3, React 19.3.0 and New Architecture. |
| Web | **35 unit tests passed**, plus strict TypeScript/build and isolated package/SSR import checks. **7 Chromium and 7 WebKit browser scenarios passed**, including private custom elements, private slots, iframe omission and empty-page cleanup. Firefox did not reach SDK execution; see limits below. |

**SSR** means server-side rendering. The import check verifies that importing the web package without a browser does not immediately access browser-only objects. Opening the form still requires a browser and a mounted page.

### Android device coverage

The instrumented tests checked that the native Dialog keeps its host Activity running and that the PNG captures the host before the form appears. They also checked retries, removal, rotation during submission, Close cancellation, secure-window suppression and protection, paused-host rejection, Activity recreation/redirection, a secure flag added during capture, retained completions and leaving for another Activity.

An **Activity** is an Android screen. The form uses a Dialog in that screen rather than another Activity: a separate Activity can pause React Native timers while the SDK waits for the JavaScript handler. The library manifest declares only normal `ACCESS_NETWORK_STATE` permission and no Activity or other component.

### React Native runtime coverage

An earlier packed Android consumer completed these real JavaScript flows: a timer-based Promise succeeded with a screenshot; rejection retained the draft; retry after image removal succeeded; and Close aborted a pending handler. Settled/canceled attempts left no SDK PNG files. An injected accelerometer sequence opened one form with shake enabled; its sensor baseline was restored afterward. That baseline also built for Android x86_64.

After the review, the final packed consumers built for Android arm64 and the iOS arm64 simulator with fresh Codegen and production Metro bundling. The final protocol/native bridge suites passed. The full React Native JavaScript submit/retry flow was not rerun on a device after every review change. Native bridge tests separately checked rejected-attempt PNG cleanup, retry ownership, Close cancellation and terminal runtime invalidation.

### Later callback simplification

A small Kotlin callback change replaced a bound method reference with an equivalent lambda. This let the Android shrinker remove unused reflection helpers. After that change, the 13 unit tests, lint and release library build passed again. The React Native package was refreshed with the same native source; its 16 JS tests, both Codegen targets and final optimized Android build passed.

## 2. Separate test-app checks

The apps in `test-apps/` are ordinary SDK consumers, outside library runtime artifacts.

| Host | What was checked |
| --- | --- |
| Native Kotlin | Debug APK build, lint, signature, install and visible host controls on the Android emulator. Its project dependency points to the original SDK source. |
| Native Swift | Generic simulator build for arm64/x86_64, install and launch. A successful local report and metadata were observed on iPhone 18 Pro / iOS 27. |
| Expo | Expo 57.0.34, RN 0.86.3 and React 19.2.3. TypeScript and repeated prebuild checks passed; repeated generation kept the native hook files unchanged. Android arm64 and iOS simulator Debug builds passed. Both platforms displayed Ready after native SDK initialization. The final iOS hook does not take first-responder focus. |
| Browser | Production build/typecheck and shared setup helper passed. Chromium checked capture before SDK UI, private-content omission, trimmed message/metadata, retry ID, image removal/disabling, pending cancellation and shortcut enable/disable. No uncaught page errors or submission POSTs were observed. |

The Expo version pins are deliberate. Its default toolchain differs from the standalone Kotlin project; neither was upgraded just to make versions look the same. Native mobile submission/gesture flows remain available for manual checks through the [test-app instructions](../test-apps/README.md).

### Local resource limits encountered

On the tested 16 GB Mac, simultaneous iOS/Android runtimes caused memory pressure, very slow commands and blank startup frames. iOS reached a clean Ready screen when run alone. Android reached Ready with 3 GB of emulator RAM and automatic graphics, after an earlier 1.5 GB/software-rendering session stalled. A first Expo Android build also ran out of disk space; removing completed, temporary build caches allowed it to finish.

These are development-machine/emulator observations, not SDK memory requirements. The test-app guide includes the working emulator command. No user caches, SDK features or safety checks were removed to make the apps run.

## 3. Understand the size figures

The most useful measurement is the difference between the **same release host built with and without the SDK**. This excludes the host's existing code and shared frameworks. It also excludes tests, examples and development tools.

- **Uncompressed payload:** total logical lengths of the files inside the app/package. It is not total on-device disk use, filesystem allocation, ART compilation or runtime cache size.
- **APK:** the Android installation package. Its size includes compression, signing and alignment.
- **IPA-like ZIP proxy:** a local compressed iOS app without App Store signing/encryption/processing. It is not an App Store download estimate.
- **gzip/Brotli:** compression formats often used when serving web JavaScript. Transfer size depends on the server's compression settings.

KB means 1,000 bytes here; MiB means 1,048,576 bytes. The exact table uses bytes to avoid unit confusion.

| Integration | Extra uncompressed payload | Extra packaged/compressed bytes |
| --- | ---: | ---: |
| Swift/UIKit | 137,671 B | 56,236 B, unsigned IPA-like ZIP proxy |
| Android, R8 + resource shrinking | 45,088 B | 21,776 B, signed release APK |
| Android, shrinking disabled | 70,496 B | 30,316 B, signed release APK |
| React Native on Android | 124,061 B | 101,032 B, signed release APK |
| React Native on iOS | 228,204 B | 101,137 B, unsigned IPA-like ZIP proxy |
| Web, entry + lazy capture renderer | 215,565 B | 52,560 B gzip; 42,937 B Brotli |

**React Native values already include its native implementation and bridge. Do not add a standalone native row again.** These are measurements of these hosts and settings, not a fixed charge for every app. Shared code and the linker/shrinker can change the marginal size in another host.

### iOS measurement settings

The pairs used stripped, unsigned arm64 **device** Release builds, not simulator Debug builds. Stripping removes debugging/private symbols that are not needed to run the app. The UIKit host exercised code opening, default capture/diagnostics, opt-in shake and cleanup; it did not invoke the optional SwiftUI helper.

Its executable increased by 135,368 B; the remaining increase came from the privacy resource bundle. React Native iOS added 211,608 B to its main executable and 14,189 B to Hermes bytecode, the compiled JavaScript used by that host. Embedded framework files matched between variants.

Neither iOS ZIP measurement includes App Store encryption, signing, thinning or processing. Only a real distribution build and Apple's processing can establish its store-delivery size.

### Android measurement settings

The matching release pairs used SDK 36, Kotlin 2.2.0 and AGP 8.13.2. The baseline native host already had Kotlin's standard library; the measured increase includes extra shared Kotlin code retained for the SDK.

**R8** is Android's code optimizer/shrinker. Resource shrinking removes unused resources. Both were enabled for the optimized measurements. The RN host used 0.86.3, Hermes and arm64-v8a. Its shared React Native/Hermes libraries matched; the generated app module library added 70,592 B alongside DEX, resource and bytecode changes. APK signing/alignment can absorb small payload reductions.

The callback simplification reduced the native optimized APK contribution from 23,412 to 21,776 B. The RN APK was effectively unchanged, from 101,016 to 101,032 B, despite 195 fewer uncompressed bytes.

### Web measurement settings

The production entry is **4,750 B gzip** or **4,093 B Brotli**. The screenshot renderer adds **47,810 B gzip** only when capture is requested. With capture disabled, it is not requested. Values use gzip level 6 and Brotli quality 11 on minified ESM JavaScript; declarations, docs and HTTP headers are excluded.

The renderer's ESM entry removed a shared helper chunk and one initial request. Earlier entry-plus-helper transfer was 4,887 B gzip; current entry transfer is 4,750 B gzip.

## 4. Library/package snapshots

These archive figures were recorded **before the documentation rewrite**. A `.tgz` includes its README, so repacking after a documentation edit can change archive size without changing final app code. Do not use archive size as an app-size estimate.

| Artifact | Recorded snapshot |
| --- | --- |
| iOS | System frameworks only; seven Swift source files and the 1,619-byte privacy manifest. A matching Release simulator example comparison fell from 802,192 to 783,504 B after review; that is a reference executable comparison, not incremental app impact. |
| Android | Release AAR 60,096 B, 845 B smaller after the equivalent callback change. An AAR is an Android library archive, not the final APK contribution. No media/JNI libraries were added. |
| React Native | Tarball 30,464 B, 33 files / 113,686 B unpacked. Earlier snapshot was 33,103 B / 41 files. Three runtime JS modules total 9,773 B before minification, or 2,522 B gzip. Required lifecycle/protocol fixes added 227 unminified bytes during review. |
| Web | Tarball 57,637 B / six files. No external runtime npm dependency is required; the bundled renderer remains part of capture's download cost. |

iOS uses system frameworks. Android adds Kotlin's standard library/annotations, with no UI/HTTP/monitoring framework. RN adds no runtime npm dependency beyond its React/RN peers. Examples, tests, dependency trees, build intermediates and source maps stay outside distributed library runtime artifacts. Required strings, privacy resources and third-party notices remain. No package was published.

## 5. Review fixes retained

The code review fixed reentrant callbacks leaving orphaned forms, disabled capture restoring an image, retained native completions, stale bridge acknowledgements, runtime invalidation races, context serialization bypasses and temporary image ownership. Web filtering now examines original elements before cloning, covering custom-element attribute loss; private slots omit their owner and iframe content is excluded without changing the live page.

Unused production helpers, redundant native attempt IDs, unused Android consumer-rule/publishing configuration, standalone Swift adapters from RN, duplicate staged docs, empty JS and unreachable internal declarations were removed. Accessibility and lifecycle guards were retained.

Further RN experiments were **not shipped**: removing a private bridge method, simplifying a private class, changing another callback and applying SDK-only Swift `-Osize` reduced some generated code but did not meaningfully reduce the final apps. The combined Android APK grew by 16 B and iOS raw app by 100 B; a 3,203 B reduction in unsigned ZIP proxy alone did not justify keeping the changes. Normal compiler settings, typed events and the original public API remain; no custom CMake wiring or host-wide compiler flags were introduced.

## 6. Remaining test limits

- **Firefox:** two cached runtimes and an isolated copy failed before loading a page, including headless/headful retries. macOS reported sandbox-extension/compositor errors. No Firefox SDK assertion ran; this is not a passing browser result.
- **Safari:** WebKit automation checks that engine, not every Safari version or physical device.
- **Older Android:** API 24–25 capture fallback compiled; device execution covered API 37.1. Separate hardware/media surfaces and physical sensor movement need device testing.
- **Capture timing:** synchronous UIKit drawing cannot be preempted, even when a late result is discarded. Browser rendering is approximate and cannot promise exact pixels for arbitrary host pages.
- **Full mobile host flows:** Ready confirms native initialization; it is not a claim that every submission/gesture scenario was rerun in every new host.
- **Delivery/security:** current test handlers are local. No hosted ingestion endpoint, project credential, app attestation or production abuse-control service has been implemented or tested here.

Use the platform READMEs for repeatable commands. Use the test apps for manual acceptance checks in the app/device you intend to support.
