# Distributing Relay SDKs

This guide is for maintainers. Web and React Native use npm; native Swift and Maven releases are separate and are not available yet. Package preparation builds files locally; it does not publish them.

Keep `relay-sdk` as the source of truth. Edit Swift/Kotlin there, including the sources staged into the React Native packages. Publishing tools add no SDK runtime dependencies.

## Packages

| Platform | Distribution | Name | Status |
| --- | --- | --- | --- |
| Web | npm | `@feedbackrelay/web` | Preparing `0.1.1` |
| React Native | npm | `@feedbackrelay/react-native` | Preparing `0.1.1` |
| React Native replay | npm | `@feedbackrelay/react-native-replay` | Preparing `0.1.1` |
| Native Android | Planned Maven Central | `app.feedbackrelay:relay-sdk` | Not published |
| Native Android replay | Planned Maven Central | `app.feedbackrelay:relay-replay` | Not published |
| Native iOS | Planned Swift Package Manager | `RelaySDK` and `RelayReplay` from `apal21/relay-sdk-swift` | Not published |

All three npm packages are being prepared at `0.1.1`, including the Android upload connection handling change. The existing `0.1.0` releases remain unchanged. Published versions are immutable: fixes use a new version. Keep package versions and the SDK-reported version aligned.

React Native needs only its npm packages, pods and a native rebuild. Its native sources, resources and Codegen configuration are included; do not also install the standalone native SDKs.

## 1. Set up publishing accounts

### npm

1. Sign in to npm and enable two-factor authentication.
2. Obtain publish access to the `feedbackrelay` npm organization. When setting up a different scope, create that organization first. Being logged in does not grant access to a scope.
3. Check your terminal login with `npm whoami`.

Manual publication requires npm's authentication challenge. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers) lets GitHub Actions publish without a stored npm token after each package's trusted publisher is configured.

### Maven Central

1. Sign in to [Central Portal](https://central.sonatype.com/) with GitHub.
2. Register `app.feedbackrelay` and prove control of `feedbackrelay.app` using the DNS TXT record shown by Central.
3. Create a PGP signing key for release artifacts. Keep its private key and password in your password manager or GitHub Actions secrets, never in this repository.
4. Before a Central release, distribute the public key through a supported key server so Central can verify the signatures. Follow [Central's signing-key guide](https://central.sonatype.org/publish/requirements/gpg/); only the public key goes to the key server.

Central requires a verified namespace and signed artifacts. See its [namespace guide](https://central.sonatype.org/register/namespace/) and [publication requirements](https://central.sonatype.org/publish/requirements/).

### Swift and GitHub

Create a public, empty repository named `apal21/relay-sdk-swift`. Only generated copies go there; development stays in `relay-sdk`.

Swift Package Manager requires `Package.swift` at the root of the repository being installed. The source repository keeps its manifest in `sdk/ios`, so developers cannot add the source repository URL directly in Xcode. The generated distribution repository provides the required layout without adding another manifest to the source repository. No Apple Developer account is required for this Git-based distribution. See [Swift package publishing](https://docs.swift.org/latest/documentation/packagemanagerdocs/releasingpublishingapackage).

Public users must be able to read both release repositories without a GitHub login. Review their contents before changing repository visibility.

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

### Android files

For an unsigned local Maven repository:

```sh
cd sdk/android
./gradlew :library:publishReleasePublicationToStagingRepository \
  :replay:publishReleasePublicationToStagingRepository \
  --max-workers=2 --no-daemon
```

The result is `sdk/android/build/maven`, with both AARs and their dependency metadata. This is useful for local installation checks and requires no publishing account.

To prepare the signed Central upload locally, provide these environment variables through your secret manager:

| Variable | Value |
| --- | --- |
| `MAVEN_SIGNING_KEY` | ASCII-armored private PGP signing key |
| `MAVEN_SIGNING_PASSWORD` | Password for that key |
| `MAVEN_SIGNING_KEY_ID` | Optional signing subkey ID |

Then, from `sdk/android`, run:

```sh
./gradlew centralBundle --max-workers=2 --no-daemon
```

The output is `build/distributions/relay-android-VERSION.zip`, using the version in `sdk/android/build.gradle.kts`. It contains both modules, their sources, documentation, POM/dependency metadata, signatures and checksums. This local artifact does not mean a native Maven release exists. The command refuses to create an unsigned Central bundle and does not upload it. The documentation JAR contains the actual integration guide and license; no documentation framework is added.

## 3. Prepare a tagged release in GitHub Actions

Commit the reviewed source and publishing files, then push its version tag, such as `v0.1.1`. The source and all package versions must agree. Tags and ordinary pushes do not publish automatically.

After the intended commit is pushed and `git status --short` shows no pending changes:

```sh
git tag v0.1.1
git push origin v0.1.1
```

1. Open the repository's **Actions** tab and select the workflow in `.github/workflows/distribution.yml`.
2. Choose **Run workflow**. In **Use workflow from**, select the tag `v0.1.1`, then set the `tag` input to the same value. Leave `publish_npm` unchecked. Do not select `main`.
3. Wait for the serial package/native checks to finish.
4. Download the `relay-distribution-v0.1.1` artifact.

The artifact contains `npm/` with the three archives, hashes and release metadata; `swift/` with the exported package; and `android/` with an unsigned local Maven repository. The workflow requires the selected tag and its input to match, keeping the files and npm's build record tied to the same commit. Preparing that artifact does not create the Swift repository, publish to npm or upload to Central.

Before using downloaded npm archives, open their `release.json` and confirm the expected version and commit. From the extracted artifact's `npm` folder, verify the files:

```sh
shasum -a 256 -c SHA256SUMS
```

Publish from these reviewed files. Signed Android Central bundles still require the separate signing step above.

## 4. Publish npm packages

Only run these commands when you have scope access, the intended release is reviewed, and its version is not already published. `npm publish` uploads immediately. For a new release, update every package/SDK version and use its matching archive filenames below; the example uses `0.1.1`.

Use the exact prepared archives. Set `relayReleaseDir` to their parent folder if you downloaded them from the workflow rather than preparing locally:

```sh
npm whoami
npm publish "$relayReleaseDir/npm/feedbackrelay-web-0.1.1.tgz" --access public --ignore-scripts
npm publish "$relayReleaseDir/npm/feedbackrelay-react-native-0.1.1.tgz" --access public --ignore-scripts
npm publish "$relayReleaseDir/npm/feedbackrelay-react-native-replay-0.1.1.tgz" --access public --ignore-scripts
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

For a future Swift release, copy the exported `swift` folder's contents into the root of the distribution repository. Commit them, then create and push the matching semantic version tag for that native release. Do not edit the generated sources. Xcode users can then add the distribution repository URL and select `RelaySDK`, plus `RelayReplay` when needed.

For a future Android release, upload the signed ZIP in Central Portal. Review Central's validation result and explicitly publish the deployment. Do not upload the unsigned local Maven repository as a release. After Central exposes both artifacts, verify a fresh host resolves the released replay artifact and its core dependency from `mavenCentral()`.

## Browser CDN use

[jsDelivr](https://www.jsdelivr.com/documentation) can serve the web package's existing ES modules directly from npm. After npm `0.1.1` is available, its module URL is:

```text
https://cdn.jsdelivr.net/npm/@feedbackrelay/web@0.1.1/dist/index.js
```

Use it from a module script and pin the full version. Relative chunks remain in the same npm package. No extra global script bundle or hosting service is needed. Plain HTML form actions remain independent and require no JavaScript.
