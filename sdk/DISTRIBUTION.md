# Distributing Relay SDKs

This guide is for maintainers. Web and React Native are published on npm at `0.1.4`. Native iOS uses Swift Package Manager `0.1.1`, and native Android uses Maven Central `0.1.1`. Flutter core `0.1.1` and replay `0.1.0` are published on pub.dev. Package preparation builds files locally; it does not publish them.

The npm `0.1.4` release comes from commit `0c06fe5`, tagged `v0.1.4`. All three npm packages were released together; replay requires core `^0.1.4` for the new Android upload transport. Native apps must rebuild after upgrading.

Keep `relay-sdk` as the source of truth. Edit Swift/Kotlin there, including the sources staged into the React Native packages. Publishing tools add no SDK runtime dependencies.

## Packages

| Platform | Distribution | Name | Status |
| --- | --- | --- | --- |
| Web | npm | `@feedbackrelay/web` | Published `0.1.4` |
| React Native | npm | `@feedbackrelay/react-native` | Published `0.1.4` |
| React Native replay | npm | `@feedbackrelay/react-native-replay` | Published `0.1.4` |
| Native Android | Maven Central | `app.feedbackrelay:relay-sdk` | Published `0.1.1` |
| Native Android replay | Maven Central | `app.feedbackrelay:relay-replay` | Published `0.1.1` |
| Native iOS | Swift Package Manager | `RelaySDK` and `RelayReplay` from `apal21/relay-sdk-swift` | Published `0.1.1` |
| Flutter | pub.dev | [`feedbackrelay`](https://pub.dev/packages/feedbackrelay) | Published `0.1.1` |
| Flutter replay | pub.dev | [`feedbackrelay_replay`](https://pub.dev/packages/feedbackrelay_replay) | Published `0.1.0` |

Preparation for npm `0.1.4` passed 278 web, 97 React Native, 36 replay-addon and seven release-tooling tests, plus builds, Codegen and isolated package-consumer checks. These do not replace browser/native runtime tests; see the [verification record](VALIDATION.md).

The earlier npm `0.1.3` and Flutter core `0.1.1` releases came from source commit `8ab7755`, tagged `v0.1.3` for npm. Their preparation passed 278 web, 89 React Native and 29 replay-addon regressions, plus package/build checks; Flutter core passed 49 VM regressions.

The previous npm `0.1.2` release came from `f100483`, tagged `v0.1.2`, and added automatic browser support and app identity. Its public archive integrity values matched the clean release archives. Earlier releases remain unchanged. Published versions are immutable: fixes use a new version. Keep package versions and the SDK-reported version aligned.

React Native needs only its core and optional replay npm packages. Native hosts install pods/rebuild; browser hosts use the same imports without a separate web SDK dependency or host adapter. Native sources, resources and Codegen configuration are included; do not also install the standalone native SDKs.

Flutter's pub.dev packages include their native sources/resources and web helper. Consumers run `flutter pub add`; only contributors/release maintainers need source preparation. Do not install a second standalone native SDK in a Flutter host.

## 1. Set up publishing accounts

### npm

1. Sign in to npm and enable two-factor authentication.
2. Obtain publish access to the `feedbackrelay` npm organization. When setting up a different scope, create that organization first. Being logged in does not grant access to a scope.
3. Check your terminal login with `npm whoami`.

Manual publication requires npm's authentication challenge. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers) lets GitHub Actions publish without a stored npm token after each package's trusted publisher is configured.

### Maven Central

Use [Central Portal](https://central.sonatype.com/) for releases. The published coordinates are `app.feedbackrelay:relay-sdk:0.1.1` and `app.feedbackrelay:relay-replay:0.1.1`. Their public metadata is available from Maven Central: [core POM](https://repo.maven.apache.org/maven2/app/feedbackrelay/relay-sdk/0.1.1/relay-sdk-0.1.1.pom) and [replay POM](https://repo.maven.apache.org/maven2/app/feedbackrelay/relay-replay/0.1.1/relay-replay-0.1.1.pom).

First, verify the publishing namespace:

1. Sign in to Central Portal with GitHub, open **Namespaces**, and register `app.feedbackrelay`.
2. Copy the verification value that Central supplies. It belongs in a DNS **TXT** record at the exact root name `feedbackrelay.app`, not `api.feedbackrelay.app` or another subdomain.
3. In AWS Route 53, open the **public hosted zone** for `feedbackrelay.app`. If its root TXT record already exists, edit that record and append the Central value as another quoted value on its own line. Keep every existing TXT value, including email and other service verifications. If no root TXT record exists, create one; leave the record-name field empty so its final name is `feedbackrelay.app`.
4. Save the DNS change, wait for it to become visible, and return to Central to verify/refresh the namespace until it shows **Verified**.

Central checks the exact root domain and permits TXT values for multiple services. See its [namespace verification](https://central.sonatype.org/register/namespace/) and [TXT-record guide](https://central.sonatype.org/faq/how-to-set-txt-record/).

Next, set up a real release-signing key:

1. Run `gpg --version`. If the command is missing, install GnuPG using your operating system's package manager. This is a publishing tool, not an SDK dependency.
2. Reuse an existing suitable release key, or run `gpg --full-generate-key`. Choose a signing-capable RSA key, such as 4096 bits, an expiry, and a strong passphrase. Use a stable public release name and an email address you control; the name and email become public.
3. Run `gpg --list-secret-keys --keyid-format LONG --fingerprint` and record the full fingerprint. Back up the private key, passphrase and revocation certificate in your secret manager/encrypted backup. Do not use a disposable test key.
4. Export the ASCII-armored private key into your secret manager for the build settings below. Keep it out of Git, chat and logs. Publish only its public key to a supported key server:

```sh
gpg --keyserver hkps://keyserver.ubuntu.com --send-keys YOUR_FINGERPRINT
```

Replace `YOUR_FINGERPRINT` with the real fingerprint. Sonatype documents key generation, private-key export and supported key servers in its [PGP signing guide](https://central.sonatype.org/publish/requirements/gpg/). Its [artifact requirements](https://central.sonatype.org/publish/requirements/) explain the files and metadata Central validates.

### Swift and GitHub

The public [apal21/relay-sdk-swift](https://github.com/apal21/relay-sdk-swift) repository distributes both Swift products. Version `0.1.1` is available. Only generated copies go there; development stays in `relay-sdk`.

Swift Package Manager requires `Package.swift` at the root of the repository being installed. The source repository keeps its manifest in `sdk/ios`, so developers cannot add the source repository URL directly in Xcode. The generated distribution repository provides the required layout without adding another manifest to the source repository. No Apple Developer account is required for this Git-based distribution. See [Apple's Swift package publishing guide](https://developer.apple.com/documentation/xcode/publishing-a-swift-package-with-xcode).

The distribution repository and its version tag must remain readable without a GitHub login.

### pub.dev

Sign in to [pub.dev](https://pub.dev/) with a Google account. The first uploader owns each package; a verified publisher can manage team access. Publish core before replay because replay depends on the hosted core package. See Dart's [publishing guide](https://dart.dev/tools/pub/publishing) for account and publisher setup.

## 2. Prepare files locally

Use Node.js 26/npm. Android preparation also needs JDK 17 and Android SDK 36. Swift compilation needs Xcode. Run commands from the `relay-sdk` repository root unless a step says otherwise.

Use a clean checkout of the commit you intend to release. Finish and commit pending source changes before creating its version tag. Do not publish old archives left in SDK folders.

Create an output folder outside the checkout:

```sh
relayReleaseDir="$(mktemp -d)/relay-distribution"
node sdk/scripts/prepare-npm.mjs "$relayReleaseDir/npm"
node sdk/ios/scripts/export-package.mjs "$relayReleaseDir/swift"
```

Both commands require an empty or nonexistent destination. The npm command installs build dependencies, checks the packages and creates the three `.tgz` archives one at a time. It also writes `SHA256SUMS` and `release.json`, recording the package hashes, source commit and whether the checkout has uncommitted changes. Local preparation allows an uncommitted checkout for inspection; release from a clean commit. The Swift command copies only its manifest, sources, tests, independent guides and license. It excludes examples, build output and release scripts.

Preparation does not upload files. Review the package contents before publishing. Run consumer/native checks separately as described in the platform guides; a prepared archive alone does not prove device behavior.

### Flutter source packages

Use Flutter 3.44+/Dart 3.12+ for the built-in Kotlin plugin integration. The current host targets Flutter 3.50.1/Dart 3.14; package minimums and tested toolchains are separate.

Before installing either Flutter package from this checkout, prepare both with:

```sh
npm ci --prefix sdk/web
node sdk/flutter/tool/prepare.mjs
```

Node.js 26/npm are preparation tools only. The command stages canonical Swift/Kotlin files, manifests/privacy resources and the replay web helper into the package folders. Generated copies belong in the package but must not be hand-edited. A prepared package must build without sibling SDK folders.

The addon declares `feedbackrelay: ^0.1.0`. Preparation creates an ignored local `pubspec_overrides.yaml` for source development; a host using local package paths needs the core override shown in the Flutter replay README. Keep overrides, build caches and test-host files out of distribution. Preserve each package's README, AGENTS.md and Apache license.

Run `dart pub publish --dry-run` from each package folder and review every included file. Check that the native sources/privacy resources, SwiftPM manifests and replay helper are present, and that tests, tools, local overrides, caches and generated Flutter engine packages are absent. Use an independently extracted package for consumer compilation; a dry run alone does not prove integration.

After a clean reviewed commit and explicit publication approval, run `dart pub publish` only in packages whose version changed. If both change, publish core first and wait until it is available on pub.dev before publishing replay. Core `0.1.1` does not require republishing the unchanged replay `0.1.0`. Pub authenticates the account and asks for confirmation before uploading. Published versions are immutable; fixes require a new version. This publication is separate from the npm/Swift/Android workflow below.

### Android files

Use the reviewed source version you intend to release. The current Gradle version is `0.1.1`; rebuild from that checkout rather than renaming or reusing an older AAR.

For an unsigned local Maven repository:

```sh
cd sdk/android
./gradlew :library:publishReleasePublicationToStagingRepository \
  :replay:publishReleasePublicationToStagingRepository \
  --max-workers=2 --no-daemon
```

The result is `sdk/android/build/maven`, with `relay-sdk` and `relay-replay` AARs, sources, documentation and dependency metadata. Replay declares its dependency on core. The task's name says “Staging,” but it writes only to this local folder. It does not contact Central and requires no publishing account.

To prepare the signed Central upload locally, provide these environment variables through your secret manager:

| Variable | Value |
| --- | --- |
| `MAVEN_SIGNING_KEY` | Complete ASCII-armored private PGP key contents, not a file path |
| `MAVEN_SIGNING_PASSWORD` | Password for that key |
| `MAVEN_SIGNING_KEY_ID` | Optional signing subkey ID; normally leave unset |

Use the key you registered above. Supply its values through your local secret manager or CI secrets; do not put them in a tracked configuration file or print them. Then, from `sdk/android`, run:

```sh
./gradlew centralBundle --max-workers=2 --no-daemon
```

For the current version, the output is `build/distributions/relay-android-0.1.1.zip`. Its version comes from `sdk/android/build.gradle.kts`. The bundle contains both modules' AARs, sources, documentation, POM/module metadata, signatures and checksums, in Central's required repository layout. The command refuses to create an unsigned bundle and does not upload it. The documentation JAR contains the integration guide and license; no documentation framework is added.

Review the ZIP before uploading. Both artifact paths must use `app/feedbackrelay/` and version `0.1.1`. A generated ZIP is not a published release. The existing GitHub workflow prepares unsigned Android files only; it does not sign or upload them to Central.

## 3. Prepare a tagged release in GitHub Actions

Commit the reviewed source and publishing files, then push its npm version tag, such as `v0.1.4`. The three npm versions must match the tag; Swift and Android keep their own declared versions. Flutter packages have separate versions and preparation steps. Tags and ordinary pushes do not publish automatically.

After the intended commit is pushed and `git status --short` shows no pending changes, create its new source tag. The example below uses `v0.1.4`, which already exists; replace it with the next reviewed release version, and never move an existing tag:

```sh
git tag v0.1.4
git push origin v0.1.4
```

1. Open the repository's **Actions** tab and select the workflow in `.github/workflows/distribution.yml`.
2. Choose **Run workflow**. In **Use workflow from**, select the tag `v0.1.4`, then set the `tag` input to the same value. Leave `publish_npm` unchecked. Do not select `main`.
3. Wait for the serial package/native checks to finish.
4. Download the `relay-distribution-v0.1.4` artifact.

The artifact contains `npm/` with the three archives, hashes and release metadata; `swift/` with the exported package; and `android/` with an unsigned local Maven repository. The workflow requires the selected tag and its input to match, keeping the files and npm's build record tied to the same commit. Preparing that artifact does not create the Swift repository, publish to npm or upload to Central.

Before using downloaded npm archives, open their `release.json` and confirm the expected version and commit. From the extracted artifact's `npm` folder, verify the files:

```sh
shasum -a 256 -c SHA256SUMS
```

Publish from these reviewed files. Signed Android Central bundles still require the separate signing step above.

## 4. Publish npm packages

Only run these commands when you have scope access, the intended release is reviewed, and its version is not already published. `npm publish` uploads immediately. Update all three npm versions together and use matching archive filenames. The example shows the published `0.1.4` release; use a new version for a later release. Native versions change only when preparing their own releases.

Use the exact prepared archives. Set `relayReleaseDir` to their parent folder if you downloaded them from the workflow rather than preparing locally:

```sh
npm whoami
npm publish "$relayReleaseDir/npm/feedbackrelay-web-0.1.4.tgz" --access public --ignore-scripts
npm publish "$relayReleaseDir/npm/feedbackrelay-react-native-0.1.4.tgz" --access public --ignore-scripts
npm publish "$relayReleaseDir/npm/feedbackrelay-react-native-replay-0.1.4.tgz" --access public --ignore-scripts
```

Approve the requested npm two-factor challenges. Publish the React Native core before its addon, because the addon requires the core package.

After publication, confirm each version on npm and install it in an app outside this checkout. Verify that the lockfile resolves the SDK from `https://registry.npmjs.org/`, not a local archive or source link. The local archive steps remain useful for contributors.

### npm releases through GitHub Actions

For each existing package, add this trusted publisher in its npm settings:

| Setting | Value |
| --- | --- |
| Provider | GitHub Actions |
| Repository owner | `apal21` |
| Repository | `relay-sdk` |
| Workflow filename | `distribution.yml` |
| Environment | `npm-release` |

Create the matching `npm-release` environment in the GitHub repository settings. No npm publishing token is needed. Run the same workflow with the next version tag selected in **Use workflow from** and entered in `tag`; enable `publish_npm` only when ready to publish. It publishes the checked archives in dependency order. Keep version tags immutable; never rebuild different source under a released version.

## 5. Publish Swift and Android

For the next Swift release:

1. Export from the reviewed canonical source commit using the command above.
2. In a clean checkout of `apal21/relay-sdk-swift`, replace the six generated entries: `Package.swift`, `Sources`, `Tests`, `README.md`, `AGENTS.md` and `LICENSE`. Replacing the directories also removes obsolete source files.
3. Review and stage only those entries. Exclude Xcode's `.swiftpm`, `.build` and other local output. Commit them and record the canonical source commit in the commit message.
4. Create and push the new semantic version tag, such as `0.1.2`. Use the full version; never move an existing release tag.
5. Build a fresh consumer using the public Git URL and new version, including both products and privacy resources. Keep the integration guides in sync.

Do not edit generated source copies. Xcode users add `https://github.com/apal21/relay-sdk-swift.git` and select `RelaySDK`, plus `RelayReplay` when needed. The [iOS guide](ios/README.md#1-install) has the installation steps.

For the next Android release, choose a new version and use the signed ZIP from the Android preparation step. Replace `VERSION` below with that version:

1. Sign in to Central Portal, open its publishing page, and choose **Publish Component** to upload `sdk/android/build/distributions/relay-android-VERSION.zip`. Upload the bundle, not an individual AAR or the unsigned staging folder.
2. Wait for validation. Confirm the deployment includes both `app.feedbackrelay:relay-sdk:VERSION` and `app.feedbackrelay:relay-replay:VERSION`. If validation fails, read its errors, fix the source/signing setup, rebuild the ZIP, and submit the corrected bundle.
3. When validation succeeds and you are ready to release, click **Publish**. A published version cannot be replaced; later changes require a new version.
4. After both components are available on Maven Central, ensure `mavenCentral()` is in `dependencyResolutionManagement.repositories` in the host's `settings.gradle.kts`. In its app module's `build.gradle.kts`, use:

```kotlin
dependencies {
    implementation("app.feedbackrelay:relay-sdk:0.1.1")
    // Add only when the app needs replay; it also brings in core:
    // implementation("app.feedbackrelay:relay-replay:0.1.1")
}
```

The example installs the current release. For a new release, replace `0.1.1` with its version and build a fresh host using only Maven Central, including replay's transitive core dependency. Follow Sonatype's [bundle upload instructions](https://central.sonatype.org/publish/publish-portal-upload/) and [validation/publish guide](https://central.sonatype.org/publish/publish-portal-guide/).

The manual browser upload uses your signed-in Portal session; it needs no API token. If upload automation is added later, generate a separate [Central user token](https://central.sonatype.org/publish/generate-portal-token/) and store its generated username/password in CI secrets. Those credentials are for the Central publishing API, not npm or artifact signing. The current workflow does not implement that upload.

## Browser CDN use

[jsDelivr](https://www.jsdelivr.com/documentation) can serve the web package's existing ES modules directly from npm. For npm release `0.1.4`, the module URL is:

```text
https://cdn.jsdelivr.net/npm/@feedbackrelay/web@0.1.4/dist/index.js
```

Use it from a module script and pin the full version. Relative chunks remain in the same npm package. No extra global script bundle or hosting service is needed. Plain HTML form actions remain independent and require no JavaScript.
