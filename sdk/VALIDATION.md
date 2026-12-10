# Verification and size record

Updated 10 December 2026. The npm SDKs are published at `0.1.4`, Flutter core at `0.1.1`, and Flutter replay remains `0.1.0`. Standalone Swift/Maven releases remain `0.1.1`. SDK configuration remains local. The version-2 event envelope and receipt stay unchanged; replay uses a separate version-1 media protocol.

## npm 0.1.4 publication

Published on 10 December 2026 from clean commit `0c06fe5dc123923172b238a7241e3e2bf17d29e3`, tagged `v0.1.4`. Preparation passed 278 web, 97 React Native core, 36 replay-addon and seven release-tooling tests, strict builds, Codegen and isolated archive-consumer checks. The release includes the reviewed upload implementation, the `0.1.4` version metadata and updated installation guides. The existing native runtime results below remain separate.

All three public npm versions and `latest` tags were verified. Anonymous registry downloads matched the tested archives byte for byte and matched their SHA-512 integrity metadata. Web tarball availability lagged behind the accepted publish response; verification waited for the public file rather than relying on the local npm cache.

| Package | Archive bytes | Files | SHA-256 |
| --- | ---: | ---: | --- |
| `@feedbackrelay/web@0.1.4` | 81,308 | 12 | `3665c22143aefdd4bc74480dec43914a9fab7d68725be984e5fc59068f820f70` |
| `@feedbackrelay/react-native@0.1.4` | 48,610 | 38 | `427588889676d290d052cb0837e61326345585e93cdfe9388c2f00280256a570` |
| `@feedbackrelay/react-native-replay@0.1.4` | 46,482 | 28 | `c1d84beafe1f8dd4d6779a91383713ab1c8a03ee920ac31e930d09a992ac84c8` |

These are archive sizes, not final app-size increases. No new native device, browser playback or performance run is claimed for this publication pass. Native consumers must rebuild when upgrading; a JavaScript reload does not update the Android upload bridge.

The browser and Expo test apps now lock npm registry `0.1.4` packages. Every installed SDK file matched its verified archive, without source links. The browser app passed TypeScript and its Vite production build; Expo passed TypeScript and all five player-lifecycle scenarios. Browser UI and native app builds were not rerun in this publication pass. No AWS or production Relay requests were made.

## 7 December 2026 preparation — before publication

All three npm versions, runtime version fields, SDK lockfiles and matching dependency ranges are now `0.1.4`. Replay requires core `^0.1.4`; both React Native packages require web `0.1.4`. Preparation passed 278 web, 97 core, 36 replay and seven release-tooling tests, plus builds, Codegen and isolated archive-consumer checks. Nothing was published.

The native runtime results below used local archives before this version-only bump. They are not new device runs of `0.1.4`. Test-app registry manifests and lockfiles still use published `0.1.3`; contributor archives use the source version.

## Android multipart fix — local checks before publication

Checked on 7 December 2026 using matching local npm archives, installed without source links. Published `0.1.3` still contains the earlier `Expect: 100-continue` workaround. The new core/addon sources require a native rebuild and were not published, pushed or deployed. The production backend and AWS were not accessed.

Android forms, PNG and MP4 now share one native multipart transport using React Native's existing OkHttp dependency. It reopens each URI for every body write and checks its length; normal upload cleanup waits for readers to settle. It adds no library, `Expect`/`Connection` header, SDK retry loop or global networking patch. iOS and browser transports remain unchanged.

Final package preparation passed 278 web, 97 React Native core and 36 replay-addon tests, strict builds, Codegen and isolated package-consumer checks. The local endpoint passed all 68 tests; Expo type checks and all five player-lifecycle scenarios passed. Tests, temporary certificates and HTTP harness code are excluded from the SDK archives.

| Packaged consumer | Completed checks |
| --- | --- |
| Expo Android: Pixel 10 ARM64, Android 17/API 37 | Debug app/test builds; all seven existing UI groups; all three focused transport groups; all 32 native checks, including HTTP/1.1, negotiated TLS HTTP/2, refused streams, GOAWAY, repeatable URI bodies, size checks, response limits, cancellation, invalidation, host-queue saturation and authenticated proxies |
| Expo iOS: iPhone 18 Pro Simulator, iOS 27 | Fresh pods, Codegen and app/test builds; all eleven UI cases passed in one run, including binary PNG, repeated FormData/files, replay, cancellation and same-ID retry |

Android ran first and was stopped before iOS. Its UI runs accepted 22 synthetic submissions and four ready MP4s, with no `Expect` headers. Faults covered servers withholding `100 Continue`, separate-origin storage, dropped reused connections before/after body consumption and replay-upload failure after event acceptance. File hashes and caller-file preservation were checked. Native tests also verified that an unrecoverable fresh-connection failure rejects without an SDK retry loop, then permits explicit retry.

iOS accepted 14 submissions, eight with PNG and one with a ready 330 × 720 MP4: 290,997 bytes over 9,141 ms, SHA-256 `950d8f7c842d7cc0e81b3c10ba58e88068671eb43e0905297b7d7b97d51d5af7`. These checks establish local preview preparation and accepted media bytes, not playback-clock advancement or performance. No physical device or production proxy was tested.

Follow-up review isolated the Android upload dispatcher from host queue limits while sharing the existing executor/pool, and preserved host proxy authentication. New native tests verify both fixes and assert that body writing has stopped at callback time. Replay tests now model native lease revocation during clear/detach/destroy rather than assuming URI persistence. Archive comparison confirmed that only the Android transport changed at runtime after the iOS pass; iOS was not rerun for these Android-only changes.

One follow-up Android UI run timed out with an instrumentation/UiAutomation disconnect and did not pass. A direct rerun passed all three groups. The harness now reports the original failure without another accessibility dump and shares deadlines across nested searches; all three focused groups and all seven existing groups passed through that bounded harness. No SDK failure was established from the timeout.

## npm 0.1.3 and Flutter core 0.1.1 publication

Published from clean source commit `8ab7755a62d7c592e2123a033c19eed0381f7a3c`, tagged `v0.1.3` for npm. Preparation passed 278 web, 89 React Native, 29 replay-addon and 49 Flutter core regressions, plus builds, Codegen and isolated npm consumer checks. Flutter core passed publication validation with zero warnings. Flutter replay and standalone Swift/Maven packages were not republished.

Registry downloads matched the tested npm archives byte for byte. Every installed npm SDK file matched its archive; the 37 published Flutter core files matched the clean source. Test apps use registry versions and committed lockfiles, without SDK source links or local overrides.

| Package | Archive bytes | Files | SHA-256 |
| --- | ---: | ---: | --- |
| `@feedbackrelay/web@0.1.3` | 81,312 | 12 | `24f7366d89af6b73165ace034b01c03d5db8fa0e4c1b1d686155661edf341088` |
| `@feedbackrelay/react-native@0.1.3` | 44,536 | 35 | `eb2bd96464ddb2fee5050169e009cd00fcb9e87290655d77e3d6c0d862dd785f` |
| `@feedbackrelay/react-native-replay@0.1.3` | 46,176 | 28 | `63ec877a2b2b310bb1c047c79cbe4e35cc34f5a7b9f47cae3350f9e562657a6c` |
| `feedbackrelay 0.1.1` | 47,930 | 37 | `75d5f81aed516b322d3e11eee24c7ee7891fc12910cd648e223e6c843b76192f` |

App builds, UI suites and browser engines ran one at a time against the loopback test endpoint. Frontend servers and the emulator/simulator were stopped when switching platforms. Android used Pixel 10 ARM64, Android 17/API 37, software graphics, two virtual CPUs and 4 GiB guest RAM. iOS used iPhone 18 Pro Simulator/iOS 27 and Xcode 27.2. Flutter used 3.50.1/Dart 3.14 and Chrome 158; npm browser checks used Playwright Chromium and WebKit.

| Registry consumer | Completed checks |
| --- | --- |
| Standalone web | Production build; six groups each in Chromium/WebKit: JavaScript-disabled HTML, Unicode, binary multipart, repeated fields, exact JSON/errors/cycles, capture restrictions, runtime/deleted CSS rules at narrow/wide sizes, and local PNG hashes matching received bytes |
| Expo Web | Typecheck, production export, five player-lifecycle scenarios and twelve groups each in Chromium/WebKit; 36 accepted submissions, 20 PNGs and a verified WebKit MP4; Chromium omitted unsupported replay |
| Expo Android | Debug app/test builds and all seven UI groups in one run; 13 accepted submissions, seven PNGs, two ready MP4s and recovery from three deliberate connection drops |
| Expo iOS | Fresh pod/app/test builds and all eleven UI cases in one run; 14 accepted submissions, eight PNGs and one ready MP4 |
| Flutter Android | All seven groups in the final full run; 19 submissions, 13 PNGs, offline playback, accepted replay and cleanup |
| Flutter iOS | All seven groups in one run; 18 submissions, 13 PNGs, offline playback, accepted replay and cleanup |
| Flutter web | All seven Chrome groups passed again after the final demo-player change; 18 submissions, 13 PNGs, offline playback and accepted replay |

Flutter Android initially encountered a player initialized with `0×0` dimensions. The isolated replay case passed, and a copied H.264 clip decoded independently with FFmpeg. The demo now rejects missing player size/duration and disposes the player before releasing its borrowed clip; four cleanup tests pass. Its existing bounded, explicit preview retry logs the unavailable reason and still requires valid dimensions plus advancing playback. The final Android run used one such retry. No SDK encoding or dependency change was made.

Ready replay examples were 113,744/182,170 B on Expo Android, 249,545 B on Expo iOS, and 119,133 B/81,095 B/38,161 B on Flutter Android/iOS/web. All were silent H.264 MP4 within the ten-second and 720-pixel limits. Expo native checks verified preview preparation and accepted uploads, without a playback-clock assertion; Flutter asserted actual playback progress. These clip/archive sizes are not final app-size or performance measurements.

The local fixture passed all 64 regressions. Its accepted-media request hashes allow exact PNG comparisons without retaining image bytes. Browser network inspection and Safari stack formatting required test-harness corrections; SDK code was unchanged. No physical phones, Firefox, broad OS lifecycle/performance matrix or production/AWS services were tested in this release pass.

## Flutter web capture source checks before publication

Flutter web reads painted widget pixels rather than reconstructing the DOM. PNG now uses the selected view's pixel ratio, capped at 2 and a 1600-pixel longer edge. Raw replay retains its existing scaling and 720-pixel limit. No dependency, permission or asset was added.

Checked serially with Flutter 3.50.1/Dart 3.14: both packages passed analysis; core passed 49 VM tests and 19 Chrome capture/diagnostic/multipart tests; replay passed 19 VM tests and its Chrome initialization-recovery test. Capture regressions check densities 1/2/3, size limits, fractional-size rounding in both orientations, unchanged replay dimensions, light/dark themes, RTL, narrow/wide layouts, painted text/panel pixels and unchanged live layout. The shared-source preparation regression also passed.

A separately prepared core package passed the publication dry run with zero warnings and a compressed archive of about 46 KB, excluding tests/tools. A minimal consumer built its release web app using that package outside the repository; the compiler's Wasm compatibility check also passed. This preparatory pass did not publish packages or retest native devices, other browsers, Wasm runtime behavior, video playback or performance.

## npm 0.1.2 publication and registry-consumer checks

Published all three packages from clean source commit `f100483cc1258399498fef6c10eeff91c4dd2d2b`, tagged `v0.1.2`. Release preparation passed 273 web, 89 React Native core and 29 replay-addon tests, strict builds, Codegen, SSR/type checks and isolated consumer installation. Native Swift/Maven and Flutter were not republished.

The public registry metadata and downloaded tarballs matched the tested archives. Both test apps then refreshed their SDK lock entries from npm and ran `npm ci`. Every installed SDK file matched its published archive, with no source links or local archive dependencies. Expo installs only core/replay directly; their web dependency resolves transitively.

| npm package | Published archive | Files | SHA-256 |
| --- | --- | --- | --- |
| `@feedbackrelay/web` | 81,088 B | 12 | `3e8417cb36f6cc36b723854d02f709e0c0b1d4f53115fdc32141b0ea31a88daf` |
| `@feedbackrelay/react-native` | 44,442 B | 35 | `ed9e39d7c68bb2eba0a7640cb9cc68354776db48a9783d2d97b242966112dddb` |
| `@feedbackrelay/react-native-replay` | 46,069 B | 28 | `a1e36e11e3445b8c17ceb73a3565680c05df9faaeacd443bdf08e491ecdafd75` |

| Registry consumer | Completed checks |
| --- | --- |
| Standalone web | TypeScript/Vite production build; URL-encoded Unicode and binary multipart HTML with JavaScript disabled; enhanced FormData, repeated fields, binary file hash, inferred origin and visible local JSON/PNG |
| Expo Web | TypeScript, five player-lifecycle scenarios and Metro production export; all twelve scenario groups each in Chromium and WebKit, run sequentially |
| Expo Android | Arm64 Debug app/test-APK builds and all seven UI groups passed in one emulator run |
| Expo iOS | CocoaPods/arm64 Simulator app build; all eleven UI scenarios passed across the initial run and a focused rerun |

Web checks used the separate local endpoint. It accepted 39 submissions across the standalone and Expo browser flows. WebKit attached a verified H.264 MP4: 88,995 B, 720 × 648, 2,048 ms, SHA-256 `9ad47a5372a1d1753c30294251ac439c5afce1345417a2a8109010cef1ed6bbc`. Chromium reported unsupported encoding and delivered events without PNG fallback.

A separate WebKit check blocked the API, exported local replay before any Send, decoded a 720 × 648 clip of 2.071 seconds and observed its playback clock advance. It made zero API requests. These checks are not performance or physical-device measurements. Firefox remains unverified after the earlier host launch failure.

Android ran on the Pixel 10 ARM64 emulator, Android 17/API 37, with SwiftShader graphics, two virtual CPUs and 4 GiB guest RAM. All thirteen accepted submissions reported SDK `0.1.2`, platform `react-native` and inferred app ID `app.feedbackrelay.test.expo`. Seven PNGs and exact multipart file hashes were received. No settings GET or scoped fatal/JavaScript/released-player error was observed.

Two 320 × 720 MP4s reached ready: 114,670 B over 4,568 ms (SHA-256 `62d2b251e4069c561e81cab4ebf78102658ce7316ffc24757dc6289c5c9070c6`) and 182,552 B over 7,715 ms (`725f6ccdb2b8c63b5cee45b92994365ce06e1ba0cafa77b84cc1e8cadc3f3a23`). Both video routes and one PNG route recovered deliberate connection drops before `100 Continue`. The native harness prepared local preview but did not assert playback advancement. Android's emulator and Metro server were stopped before starting iOS; the shared test endpoint remained running.

iOS used iPhone 18 Pro Simulator, iOS 27. The first run passed nine of eleven scenarios. One failed while launching the app; the replay test tapped Preview while replay remained disabled. Both scenarios passed in a focused rerun, including a ready MP4. This was not one clean eleven-case run. The host test now verifies the replay switch and waits for the enabled preview control after Apply; that strengthened scenario also passed separately. No published SDK code changed.

The fixture accepted eighteen iOS submissions with inferred app identity `app.feedbackrelay.test.expo` and SDK `0.1.2`, including eight binary 663 × 1,440 PNGs and exact multipart files. The 19 B text attachment and 70 B PNG matched SHA-256 `de6e0602df8cff60fd70efb148b35384f912486c88aeb7a6a91bd1ac39f45c25` and `abc58d5127d7cdf313beb9ec8ee839860a9c6bfbc48c8b8eb6a3f7d8bb63de6f`. Two 330 × 720 MP4s reached ready: 249,146 B over 9,601 ms (SHA-256 `13d54649b32470039165b110802e6afabb28ed7c11e500e738090604b68f2eef`) and 239,786 B over 8,998 ms (`d48bba204a3c84c5aab7cabe33a8ca6cc55aa7257b7b6373a4a27a87e8c7f996`). These native preview assertions establish preparation, not playback-clock advancement. Web, Android and iOS ran sequentially; no physical devices or performance checks were used.

## npm 0.1.2 source update

The following results used local archives before publication; the registry checks above are separate.

React Native core/replay now select the canonical browser implementation through the same imports on web. JavaScript appId is optional and inferred from native app identity or browser origin. Native identity is read once before replay attaches; browser identity excludes paths, queries and fragments. Missing identity uses `unknown`. Explicit overrides remain supported.

The serial preparation pipeline passed 273 web, 89 React Native core, 29 replay-addon and seven release-tooling tests, strict builds, Codegen and archive checks. Regression coverage includes identity defaults/overrides/failures, SSR factory construction, delayed native lookup, common error-code types, browser Blob ownership and replay freezing before input/context inspection. Invalid local data releases replay; delivery failure preserves retry history. Recorder handoff tests cover last-owner detach, disabled owners, failed native attachment and unfinished upload ownership. Unused-local/parameter checks are enabled; an unused type import was removed.

An isolated host installed the three archives with normal strict npm peer resolution and no sibling sources. Browser-only installation added neither React nor React Native; supplied compatible native peers were also accepted. Default/browser factories worked during SSR without native frameworks installed, and the explicit React Native condition selected native entries. Browser conditions delivered exact JSON, errors, cycles and binary multipart files. The same TypeScript consumer compiled with browser and default conditions, including library declaration checks. Archive checks exclude development files and browser imports from native JavaScript files.

| Consumer | Completed source checks |
| --- | --- |
| Standalone web | TypeScript and Vite production build |
| Expo shared host | TypeScript and five player-lifecycle scenarios |
| Expo iOS | CocoaPods integration at `0.1.2`, arm64 Simulator app compilation and installation |
| Expo Android | Arm64 Debug APK compilation, including both generated native bindings |
| Expo Web | Metro production export; all twelve scenario groups passed separately in Chromium and WebKit using the same RN imports |

Browser flows checked inferred origin and explicit identity, HTML action, enhanced FormData, binary files/PNG, exact JSON, errors/cycles, capture restrictions, validation, same-ID retry, upload failure, replay lifecycle, cancellation and destruction. After review fixes, both browser suites passed again from the refreshed archives. The separate endpoint accepted 36 synthetic submissions. WebKit attached a verified H.264 MP4: 88,995 B, 720 × 648, 2,072 ms, SHA-256 `28f32a44853670e0ee25be6daf3d918ef92dca3cf4301fedced4f236e0ee499b`. Chromium reported unsupported encoding and continued delivering events without PNG fallback. These checks do not establish video playback or performance.

iOS runtime checks are deferred: the app built/installed, but Simulator app launching stalled before a JavaScript request. Android runtime checks were not rerun. The native builds above precede the later JavaScript-only review fixes; native bridge sources were unchanged by that follow-up. Firefox failed its 20-second browser launch with a host framebuffer error before SDK assertions. No physical-device checks were run. Builds and browser engines ran one at a time; published-release results below remain separate.

Prepared local archives, not registry publications:

| npm package | Compressed archive | Files | SHA-256 |
| --- | --- | --- | --- |
| `@feedbackrelay/web` | 81,143 B | 12 | `6426953d12f59e62f7476080e5a18e4a9de2061527dc4b5b4986892194bb71f2` |
| `@feedbackrelay/react-native` | 44,476 B | 35 | `d8a304f8a5949169861d1274c0001d582c75c2d521278d484c2daf9e56b56182` |
| `@feedbackrelay/react-native-replay` | 46,094 B | 28 | `15e9c7914be5205828e06a40de2d3e8e6a62cf067d7cf35c130dff0b7da00bd5` |

The browser adapter files are 224 B for core and 995 B for replay before bundling (144 B / 422 B gzip). They delegate to one shared web dependency; no codec, permission or third-party library was added. The explicit native entry excludes browser code. Web production modules total 23,332 B for core/shared code, plus the existing lazy renderer at 203,663 B; optional replay is 16,339 B. These source/module/archive sizes are not final application-size measurements. This table describes pre-release local archives; consumer lockfiles now use the published archive integrity values recorded above.

## Flutter 0.1.0 publication

Published [`feedbackrelay`](https://pub.dev/packages/feedbackrelay) and [`feedbackrelay_replay`](https://pub.dev/packages/feedbackrelay_replay) on 2 December 2026. Release commit `e55f574` contains their uploaded README/AGENTS guides. Both public version APIs returned HTTP 200. Pub.dev reports these archive SHA-256 values:

| Package | Compressed archive | Files | Archive SHA-256 |
| --- | --- | --- | --- |
| `feedbackrelay` | 47,519 B | 37 | `5488a778b68b1453bc142003e39dbfd494ba4fa4856118963627e213452528fb` |
| `feedbackrelay_replay` | 56,131 B | 25 | `3e4d015e46db19265341651dfff4d83d30214a0236d4d7df6ab7d30131535410` |

Downloaded archive hashes matched the public metadata. Runtime code, native files/resources and the web helper matched prepared release source. Archives exclude caches, tools, tests, local overrides and generated Flutter engine files. These are source-archive sizes, not final-app increases.

The consumer's manifest/lockfile resolve both hosted packages at exactly `0.1.0`, with no local overrides. Dart package resolution and SwiftPM symlink targets point into the pub cache, not this checkout. Analysis, all three host preview tests and nineteen replay lifecycle tests using hosted core passed.

| Hosted-package target | Completed runtime checks |
| --- | --- |
| Pixel 10 ARM64, Android 17/API 37 | All seven integration groups passed |
| iPhone 17 Pro Simulator, iOS 26.5 | All seven integration groups passed |
| Chrome 158 on macOS | All seven integration groups passed |

Targets ran one at a time and verified actual Flutter PNG, exact multipart files, offline MP4 playback and ready replay upload. Hosted JavaScript and WebAssembly release builds also compiled; WebAssembly runtime was not tested. Physical devices, other browsers, performance and actual OS lifecycle changes were not tested. The earlier source-package verification remains separate below.

## Flutter 0.1.0 source verification

Checked with Flutter 3.50.1/Dart 3.14 on macOS, one platform at a time. Both packages and the consumer passed static analysis. Core passed 35 VM regressions and five Chrome capture/transport/diagnostic tests; replay passed 19 lifecycle regressions and its browser initialization-recovery test. Three consumer preview-ownership tests passed, including disposal failure and shutdown ordering. Shared browser code passed 254 tests, TypeScript/package/SSR checks and the separately checked Flutter helper. The shared Android sources passed 85 JVM tests and two actual-encoder regressions for delayed capture and source loss. Four focused Swift regressions passed on the Simulator, covering host loss, invocation expiry, playable MP4s and queued-frame rejection after Clear.

| Target | Completed runtime checks |
| --- | --- |
| Pixel 10 ARM64, Android 17/API 37 | All seven integration groups passed together. Actual Flutter pixels appeared in PNG; protected capture, exact multipart bytes, cancellation, offline MP4 playback and ready replay upload passed. |
| iPhone 17 Pro Simulator, iOS 26.5 | All seven groups passed together, including real Flutter PNG, exact files, cancellation, local video playback and ready upload. Independently extracted packages compiled through both SwiftPM and CocoaPods; runtime used SwiftPM. |
| Chrome 158 on macOS | All seven groups passed together, including raw Flutter pixels, binary multipart, offline playback, ready upload and cleanup. Both release JavaScript and WebAssembly builds compiled; WebAssembly runtime was not tested. |

The follow-up run accepted MP4s of 320 × 720 / 49,203 B / 3,690 ms on Android, 330 × 720 / 81,190 B / 3,480 ms on iOS, and 720 × 396 / 38,031 B / 4,002 ms in Chrome. These are synthetic examples, not performance or compression benchmarks. The browser video hash was `3e2384ebad0ed6095af86f1f55d975a0c82282865bd1834408463a61950e9513`.

The browser run exposed an immutable typed-array conversion failure; normalizing bytes only at the Blob boundary fixed it, with an exact-binary regression. Test controls also needed to clear Flutter's tracked focus after unfocus and mute silent browser previews for autoplay. Recording readiness is checked with a bounded preview wait; an omission never counts as a video pass. Shared caller cancellation tokens now remain unchanged when a single client is destroyed.

Both pub packaging dry runs completed with zero warnings. The replay package reports the expected local core-override hint. Reported compressed source archives are approximately 46 KB for core and 54 KB for replay, including guides and licenses. They contain staged native sources/privacy resources and SwiftPM manifests; generated Flutter engine frameworks are excluded. Core adds no package beyond Flutter; replay adds only core/Flutter and its web-only helper. No codec/player/networking library was added to either SDK.

The follow-up review fixed Flutter host-loss and late-host capture, premature source reuse, pending attachment cancellation by Clear, failed-initialization caching, validation failures holding replay slots, Set reference paths, oversized-text allocation and localhost file URI handling. A native encoder generation guard prevents pre-Clear jobs from restoring stale frames. Replay expiry stays tied to the original event; a late helper script cannot replace a live browser registry. Consumer preview cleanup now owns pending players, waits for overlapping cleanup before releasing files, and stops media readers before detaching clients. Player-disposal failures cannot abort SDK shutdown. Empty test scaffolding and duplicate permissions were removed. No SDK runtime dependency was added.

These archive sizes are not final-app increases. Flutter app-size deltas, physical devices, other browsers, actual OS rotation/background/termination behavior and performance remain unmeasured in this pass. Existing published-SDK size measurements below do not measure Flutter. These checks preceded pub.dev publication.

## Native 0.1.1 distribution

Published Swift Package Manager tag `0.1.1` in the public [relay-sdk-swift](https://github.com/apal21/relay-sdk-swift) repository on 1 December 2026. Distribution commit `b381643ece042e6bcfb7fa5964adf5030d61f342` contains exactly the 21 exported files from canonical source commit `3b942cfd27ba052d3ee4d87c52701f05534006d2`. It includes both products, privacy manifests, tests, independent guides and the Apache license; it excludes examples and build output.

Seven exporter tests passed. The exported package compiled, and all 65 SDK tests passed in the documented iOS example host on the iPhone 17 Pro/iOS 26.5 Simulator. A direct package test run lacked the host window/main-bundle layout and failed two host-dependent assertions; the complete host-based run passed without source changes. A fresh consumer outside this checkout resolved the public Git tag and built both products for the Simulator. Its lockfile pins the published commit; anonymous Git access was verified. The contributor/release command now selects `RelaySDK-Package` so `build-for-testing` compiles both products and the test sources; that corrected command also passed.

The native Swift consumer now uses the public GitHub package at exactly `0.1.1`, with release commit `b381643ece042e6bcfb7fa5964adf5030d61f342` in its shared lockfile. A fresh package checkout supplied all compiled SDK sources; its source and privacy resources match the canonical implementation. Both privacy bundles were present in the built app. The schema-2 lockfile preserves Swift 5.9 compatibility; Xcode 27.2 successfully resolved it without changing the pin.

All sixteen native consumer UI cases passed in one clean iPhone 17 Pro/iOS 26.5 Simulator run using Xcode 27.2. The tests verify SDK identity/version in local and accepted payloads, JSON, errors/cycles, multipart files, PNG, history limits, retry, capture restrictions, relay replacement, upload failure, cancellation and replay cleanup. Offline PNG display and local MP4 playback with advancing time passed. A destroyed recorder correctly leaves later accepted events without PNG or a replay record; the stale test expectation was corrected without changing SDK behavior.

The endpoint accepted 17 new native-iOS submissions, including six with PNG metadata. Multipart delivery included text, PNG and PDF files; the text attachment's received SHA-256 matched its original bytes. A 330 × 720 MP4 reached ready state at 143,491 B over 6,121 ms, with SHA-256 `c7ee251a00d5cd3c92be9c74b12b6d0fb6330cf1b7067f811325ddfa645f1e9c`. No SDK runtime code, API or dependencies changed. The Expo UI harness's obsolete local-package rewrite was removed and its script syntax checked; Expo was not rebuilt or rerun in this native-iOS pass.

Android `0.1.1` passed all 85 JVM tests and Release lint during native distribution preparation. Both AARs and their local Maven publications were rebuilt. Checksums, embedded licenses, core runtime version and replay's dependency on core `0.1.1` were checked. A fresh external Android app built using only the locally published replay coordinate, resolving core transitively without source modules. Those preparation checks used local Maven files; they did not verify Central publication or installation.

Both Android `0.1.1` artifacts are now published on Maven Central. On 1 December 2026, all ten public POM, Gradle module metadata, AAR, sources and Javadoc files returned HTTP 200 and matched Central's SHA-256 checksums. Archives were readable; the replay metadata depends on core `0.1.1` and Kotlin stdlib `2.2.0`, with Apache-2.0 license metadata. The core AAR is 130,816 B (SHA-256 `a4d69e84be4d4d6bd36883baa47d9b438d55d4f26344308f593577768de5c187`); replay is 100,069 B (`7aca30825870927a8bc2b3bf3917ddada65ba3d9e4f9c3ce0e9119f0fade852f`). These archive sizes are not the final app-size increase.

The native Kotlin consumer now defaults to Maven Central `0.1.1`. Debug and Release APK assembly, Debug lint and the refreshed runtime dependency check passed. Its only SDK dependency is the published replay artifact, which resolves core transitively; there are no SDK project dependencies. All sixteen published Kotlin source files (eleven core and five replay) matched the canonical files byte for byte. This initial publication-build check had no attached device/emulator; the subsequent runtime checks are recorded below. Contributors can explicitly select source modules with `-PrelaySdkSource=local`.

A separate temporary API-24-minimum Android consumer also compiled a Release APK using only `app.feedbackrelay:relay-sdk:0.1.1` from Maven Central. Its Kotlin source calls JSON, Throwable and RelayFormData APIs. The dependency graph contains core and Kotlin stdlib/annotations, without replay, source projects or a local Maven repository. This was compilation verification, not a UI/device run.

Native checks ran one platform at a time. No runtime code or dependencies changed for distribution, and no new physical-device or performance result is claimed.

### Native Android emulator follow-up

On 1 December 2026, the native Kotlin app using Maven Central `0.1.1` passed all seven framework-instrumentation groups in one completed run. The target was a Pixel 10 ARM64 emulator running Android 17/API 37, with Emulator 37.3.10, software SwiftShader graphics, two virtual CPUs and the OS-required 4 GiB guest RAM. No physical device was used.

The run verified SDK identity/version, exact JSON/strings, errors with causes, cycles/redaction, device diagnostics, local/uploaded PNG, multipart fields/file bytes, capture restrictions, `FLAG_SECURE`, absent Activity, same-ID retry, cancellation, relay/context changes and invalid-context recovery. The emulator supplied `batteryLevel: 1`, displayed as 100%. Offline fixed-1-FPS MP4 playback advanced without API requests while the SDK URL was unreachable. The online Auto target was within 1–5 FPS before sending. Rotation/backgrounding cleared host preview copies; clear/destroy/reconnect behavior passed. No fatal app log was observed.

The endpoint accepted seventeen native-Android submissions, twelve with PNG metadata. Multipart included a six-byte `sample.txt` whose received SHA-256 matched the original. One 320 × 720 MP4 reached ready state at 110,805 B over 4,003 ms, with SHA-256 `d37dd7c0669d37f40583289094e8bb28d1aa507efc2bee51b3ceeb8a2326c8ec`. The replay check required actual playable video and a completed attachment, not an encoding omission.

An initial harness attempt stopped before the first SDK send because its button selectors did not account for uppercase labels. After correcting those test selectors, all seven groups passed. The host app and contributor example now catch the existing context exception after client destruction; the example compiled. The framework-only harness is confined to the test APK. This follow-up changed no SDK runtime code, dependency or version and is not a performance benchmark.

## npm 0.1.1 publication and registry-consumer checks

Published on 1 December 2026. All three packages—`@feedbackrelay/web`, `@feedbackrelay/react-native` and `@feedbackrelay/react-native-replay`—are available as `0.1.1`, including the Android multipart fix. They were built from clean source commit `8b8fe057ec9eb57b5c74c101320755c2c3a6c7e3`, tagged `v0.1.1`. Registry SHA-512 integrity values matched the prepared release archives.

The clean source passed 243 web, 82 React Native core and 23 replay-addon regressions, strict builds, Codegen and package checks. All 64 local-endpoint HTTP regressions passed. A fresh Expo `npm ci` installed all three registry packages without source links; every installed package file matched the built archives. Consumer manifests and lockfiles resolve registry version `0.1.1`.

| Consumer | Completed checks |
| --- | --- |
| Standalone web | TypeScript and Vite production build passed |
| Expo shared host | TypeScript checks and all five host-player lifecycle cases passed |
| Expo Web | Production export and all eleven UI groups in each of Chromium and WebKit passed. The runtime checks assert SDK version `0.1.1` |
| Expo Android | Arm64 app/test-APK builds from a fresh registry installation and all seven UI groups passed in one run, with SDK version `0.1.1` checked on accepted submissions. Coverage includes replay, PNG after turning off replay, cancellation and two new clients sending without media after recorder destruction |
| Expo iOS | Registry installation, CocoaPods integration with `RelaySDK`/`RelayReplay` version `0.1.1` and the arm64 Simulator app build passed. All eleven UI scenarios passed across nine cases in the full run and two cases in the successful focused rerun on the same iPhone 17 Pro/iOS 26.5 Simulator. Accepted submissions assert SDK version `0.1.1` |

The Android run accepted 13 submissions, all reporting SDK `0.1.1`. Two 320 × 720 MP4s reached ready state: 105,544 B over 5,109 ms and 173,634 B over 7,996 ms, with hashes verified. For each video, the endpoint dropped a reused connection before `100 Continue`; the request history shows that fault followed by one complete binary upload returning 204.

In the full iOS run, two cases timed out during application-launch setup before their SDK assertions. An initial focused attempt also stalled and was canceled before assertions. After restarting the host CoreSimulator service without erasing device data, both remaining cases passed on the original Simulator. This is a nine-plus-two result, not one clean eleven-case run. A spare Simulator stalled during OS setup and was not used for SDK testing.

The iOS endpoint accepted a ready 330 × 720 MP4 of 260,254 B over 8,926 ms, with SHA-256 `8e4172e43efc610182c0c94c14269d57f540c89c1c431820ec9396851d9f7f16`.

These are registry-installed `0.1.1` consumer results; the earlier local-patch checks remain separate below. No physical device was tested, and Firefox's earlier host launch limitation remains. These runs do not establish performance or correctness on every supported device.

## Pre-release Android multipart upload checks

Checked locally on 1 December 2026, before preparing `0.1.1`. The three npm `0.1.0` packages from source commit `4930ffe` remained unchanged. These Android results used locally packed patched sources, not the published release.

The native failure was confirmed: a reused HTTP connection returned EOF after the first write, then the native HTTP client retried with an already closed file stream. The small fix adds `Expect: 100-continue` to React Native multipart requests on Android. JSON requests, iOS, web and the standalone Swift/Kotlin SDKs are unchanged. It adds no library, native code or SDK retry loop.

Strict builds and package checks passed, along with 243 web, 82 React Native core, 23 replay-addon, 64 local-endpoint and five host-player lifecycle regressions. Clean Android app/test-APK compilation passed. All seven Android UI groups passed in one clean run, covering screenshots, errors/cycles, exact multipart file hashes, retry, cancellation, destruction and replay.

The endpoint deliberately closed a reused connection before sending `100 Continue` for each video. Each upload recorded exactly one injected connection failure and one complete binary POST. Two MP4 assets reached ready state at 115,649 B and 172,102 B; their SHA-256 hashes and MP4 structure were verified. PNG capture after opting out of replay also recovered from the injected connection failure.

The run used one Pixel 10/API 37 emulator with software graphics, after updating Android Emulator from 36.6.11 to 37.3.10 and platform tools from 37.0.0 to 37.0.3. No physical device was tested. These results resolve the locally reproduced upload failure for the patch; they do not retroactively change the npm `0.1.0` Android result below.

A final review reran the 82 core, 23 addon and 64 endpoint tests successfully. The locally packed sources also passed a fresh Expo iOS Simulator build and all eleven UI scenarios across the full run (ten passes) and corrected replay rerun (one pass). The replay rerun checks that two clients created after recorder destruction still deliver data without PNG or replay. The iOS endpoint accepted a 283,775 B MP4 with SHA-256 `a670b1a34648a673e590c0ae0b555661ffc0b9cd0462e83f0ade1eded3817b17`.

The focused native Swift UI check `testRetryCannotEnableCaptureDisabledForTheOriginalSend` also passed. These are Simulator checks; no physical device pass is implied.

The two Android replay/destruction groups were then rerun with the updated assertions; both passed, including two new clients delivering without media after recorder destruction. Expo TypeScript checks and the five host-player lifecycle cases also passed again.

The final web checks passed: all 243 SDK regressions, the standalone TypeScript/Vite production build, the Expo Web production export and all eleven UI groups in each of Chromium and WebKit. The browser rerun includes two new clients delivering without PNG or replay after recorder destruction. These consumers still use the unchanged npm `@feedbackrelay/web@0.1.0`; only host UI/tests changed. Firefox was not rerun; its earlier launch limitation still applies.

## npm 0.1.0 release-consumer checks

Checked on 1 December 2026. `@feedbackrelay/web`, `@feedbackrelay/react-native` and `@feedbackrelay/react-native-replay` version `0.1.0` were published from source commit `4930ffe`. The downloaded registry packages' SHA-512 integrity values matched the release archives. During those release checks, consumer lockfiles resolved npm registry packages, without local archives or source symlinks.

The clean committed source passed 243 web, 81 React Native core, 22 replay-addon and 61 local-endpoint regression tests before publication.

| Consumer | Completed release checks |
| --- | --- |
| Standalone web, Chrome 158 | JSON, circular diagnostics and multipart submissions passed against the separate local endpoint, including exact file bytes. Local PNG display, advancing MP4 preview and preservation of local media after delivery failure passed |
| Expo iOS | A fresh npm installation, CocoaPods integration and arm64 Simulator build passed. Eleven UI scenarios passed across the initial run and targeted replay rerun. After terminal recorder destruction, the event remains accepted without PNG or a replay record; the corrected test checks this behavior |
| Expo Android | Fresh npm installation, arm64 app/test-APK builds and five runtime groups passed: JSON, diagnostics/PNG, errors/cycles, exact multipart file hashes, capture restrictions/invalid input and retry. The published release's full seven-group suite did not pass; the local patch checks above cover the subsequent fix |
| Expo Web | Fresh npm types and production export passed. All 11 UI groups passed in each of Chromium and WebKit, covering normal HTML actions after page rendering, enhanced FormData/PNG, JSON/errors/cycles, exact multipart file bytes, URI objects as JSON, capture restrictions/validation, retry/upload failure, replay, cancellation and destruction. No settings GET request was made |

In the published Android release run, replay registration returned an upload ticket but the native upload failed with a closed-stream error. That result remains part of npm `0.1.0`'s record. The cause and local patch verification are documented above. API 37 emulator startup freezes also limited the initial reruns. A host-player lifecycle correction passed five React Strict Mode regression tests; it did not change SDK `0.1.0`.

Firefox was unavailable before SDK assertions: browser startup reached a 20-second timeout with host framebuffer/sandbox failures. No Firefox pass is claimed.

These checks use desktop browsers and Simulator/emulator hosts, not physical devices. They do not establish performance, battery cost or correctness on every supported device. The earlier measurements below remain tied to their stated source and toolchains.

## 30 November local-source checks

Builds and checks ran one platform at a time. The Swift consumer also ran three focused offline UI checks on one iPhone 17 Pro Simulator with iOS 26.5. These verified actual PNG display, playable local MP4 before Send, and automatic local video playback after a failed Send. Playback assertions require player readiness and advancing playback time, not just a visible player. The final run also checked the Auto FPS readout.

Completed checks for that source snapshot:

| Target | Completed checks |
| --- | --- |
| Web | 243 mocked unit regressions passed; strict SDK/test types, build/pack and isolated SSR-import/notices checks passed. Archive contains 12 files, without development files or source maps |
| iOS | 65 SDK XCTest cases passed through the example test host on the Simulator. The separate Swift consumer passed the three focused UI cases above. No physical device used |
| Android | 85 JVM tests passed without failures/skips. Core/replay Release AARs, the example's Android-test APK and the separate Kotlin consumer's Debug app compiled. Instrumentation cases were compiled, not executed |
| React Native | 81 core and 22 addon JavaScript regressions passed with mocked native modules. Strict source/test types, independent archives/native staging and both platforms' Codegen passed |
| Standalone web consumer | TypeScript and Vite production build passed; no browser execution |
| Expo consumer | Fresh archives installed; host TypeScript, Android arm64 Debug assembly/Hermes production export, iOS arm64 Debug build for a generic Simulator and Expo Web production export passed. CocoaPods includes the test-app-only Expo video player. No Expo app/UI runtime check in this pass |
| Local endpoint | Separate fixture health check passed. Its implementation/protocol did not change in this follow-up; the HTTP suite was not rerun |

Regression coverage includes observer exceptions/cancellation, PNG ownership and absent capture, preview release/expiry, stale work, recorder replacement and selected-FPS access. Mocked and focused Simulator checks do not establish performance or correctness on every device. Full replay upload/playback, browser engines, physical devices, CPU/RAM/battery benchmarks and the remaining native lifecycle/UI matrix are deferred.

The iOS manifest is `sdk/ios/Package.swift`; there is no repository-root Swift package. At this source snapshot, the native consumer resolved `../../sdk/ios`; its current GitHub integration is recorded above. An isolated copy of the package-location fix passed package/test-source and consumer compilation before that fix was pushed.

Apache-2.0 packaging checks passed: the web, React Native core and replay archives contain the full license (12, 33 and 26 files respectively). Web build and isolated imports passed again; both React Native packages rebuilt and packed. Native Android Release AARs include the license with unchanged compiled code. Both CocoaPods specifications passed Ruby syntax checks. Third-party license texts are unchanged. These packaging checks do not replace the device tests listed above.

Current JavaScript measurements follow. Native final-app measurements below are the replay-introduction baseline, before the local-preview/FPS additions; they have not been remeasured. A paired final APK/IPA measurement for React Native is still unavailable. Tests, examples and development tools are excluded from runtime measurements.

## Distribution preparation

The distribution-only source snapshot was checked locally on 30 November 2026. All three npm packages passed their existing unit suites (216 web, 76 React Native core, 16 replay), builds, archive checks and independent installation without source links. Both React Native packages passed Codegen. Twelve release/export safety tests passed. The Swift package and test sources compiled; the exported manifest resolves both products and privacy resources. These checks supplement the earlier compilation-only milestone.

Android passed 84 JVM tests, Release lint, local Maven publication and compilation in a separate consumer using the published replay/core coordinates. Artifact licenses, dependency metadata and stale-signature cleanup were verified. A Central bundle and all ten detached signatures were checked locally with a disposable signing key; the test ZIP and private key were removed. An unsigned bundle was correctly refused. The GitHub workflow passed static checks but has not run remotely; production-key/Central validation, Maven Central publication and physical-device tests remain unverified. Distribution tooling adds no SDK runtime code or dependencies.

## Current web runtime size

Minified, split ESM output. Measurements use Node.js 26.13.1 `gzipSync` at level 6 per file; totals sum those compressed files:

| Module | Raw | gzip |
| --- | ---: | ---: |
| Base entry | 12,266 B | 4,795 B |
| Shared runtime chunk | 10,716 B | 4,386 B |
| Core total | 22,982 B | 9,181 B |
| Optional replay increment | 16,339 B | 6,514 B |
| Lazy DOM renderer | 203,663 B | 47,810 B |
| Core + renderer (PNG capture) | 226,645 B | 56,991 B |
| Core + replay + renderer | 242,984 B | 63,505 B |

The core entry contains no video encoder. Replay adds its optional module; PNG/replay capture loads the existing DOM renderer when needed. The shared chunk is counted once. These are shipped JavaScript bytes, not memory use or a native-app increase; the host bundler/compression can change the result. Package archive bytes are not app-size measurements.

## Native iOS final-app size: replay-introduction baseline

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

## Native Android final-app size: replay-introduction baseline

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

## React Native JavaScript size: pre-release upload fix

Locally packed JavaScript before Metro/Hermes, counting the exact runtime file list. These measurements include the Android multipart fix before the `0.1.1` version bump. Measurements use Node.js 26.13.1 `gzipSync` at level 6 separately per file:

| Package portion | Runtime files | Raw | gzip |
| --- | ---: | ---: | ---: |
| Core | 7 | 41,544 B | 12,156 B |
| Optional replay addon | 4 | 18,921 B | 5,316 B |
| Both | 11 | 60,465 B | 17,472 B |

The published `0.1.0` baseline was 41,253 B raw / 12,045 B gzip for core and 18,646 B raw / 5,195 B gzip for replay, totaling 59,899 B / 17,240 B. The local patch adds 566 B raw / 232 B gzip across both packages.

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

The current checks exercise buffer/resource rules and retry/failure isolation with unit regressions, plus focused offline H.264 playback on the iOS Simulator. Broader real-encoder/device coverage is still needed for capture protection, rotation/backgrounding, scope sharing, interrupted uploads, runtime reload and resource use under load. Unit tests and one Simulator do not replace that matrix.

Historical results apply to the listed hosts and toolchains. The SDKs are licensed under the [Apache License 2.0](../LICENSE); third-party components retain their own licenses.
