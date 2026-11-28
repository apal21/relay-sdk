# Bare React Native example

Start with the [Expo native test app](../../../test-apps/expo/README.md) for the recommended local test host. This retained example shows lower-level React Native CLI integration with React Native 0.86.3, React 19.3 and New Architecture.

See the [SDK README](../README.md) for requirements, public APIs and lifecycle rules. No API credentials, backend or upload service are needed. The submission handler runs locally.

## Install the local package

From the repository root, build a fresh SDK tarball:

```sh
cd sdk/react-native
npm ci
npm pack
```

In the same terminal, currently in `sdk/react-native`, install it in the example:

```sh
cd example
npm install '../feedback-sdk-react-native-0.1.0.tgz'
```

That command installs the example's other dependencies too. It explicitly refreshes the local tarball dependency, so repeat it after packing an SDK change. The app consumes the packaged native sources, without Metro source symlinks or a second React copy.

For iOS, install the native dependencies from the example directory:

```sh
cd ios
pod install
cd ..
```

## Run the app

Open an Android emulator or an iOS simulator first. Android needs a configured Android SDK and JDK; iOS needs macOS, Xcode and CocoaPods. Follow the SDK README's supported versions.

In terminal 1, from the repository root:

```sh
cd sdk/react-native/example
npm start
```

Keep Metro running. In terminal 2, from the repository root:

```sh
cd sdk/react-native/example
npm run android
```

For iOS, use `npm run ios` in terminal 2 instead. Wait for **Ready. Nothing is uploaded.** before opening feedback. Stop Metro with **Ctrl+C** in terminal 1.

After changing native SDK code, pack and reinstall the tarball, run `pod install` again for iOS, and rebuild the native app. Restarting Metro alone does not rebuild native code.

## Try feedback

Choose a local handler outcome, then tap **Open feedback**:

- **Succeed locally** waits briefly and resolves; the form closes.
- **Reject once; retry succeeds** rejects once, keeping the draft and report ID. Tap Submit again to accept it.
- **Wait until Close cancels** stays pending. Close the native form to abort the handler's signal.

Also try **Open without screenshot**, removing a captured image in the form, and the opt-in shake toggle. The form requires nonblank feedback before submission.

JavaScript receives screenshot metadata and a private temporary PNG URI, never image bytes or base64. A URI belongs to one submission attempt and is removed when that attempt completes or is cancelled. Read or copy it before the handler's Promise settles; a retry receives a fresh URI. This example does not retain images or send reports anywhere.

## Native integration and verification

The iOS example uses the older AppDelegate-owned window lifecycle and explicitly creates a `FeedbackSDKWindow` for shake forwarding. It disables only the development menu's competing shake gesture. Code-triggered opening needs no shake hook.

This legacy window setup is not claimed as a tested UIKitScene launch on iOS 27. Use the primary Expo test app for the current Expo SDK 57 scene-lifecycle configuration; its generated integration follows a different hook.

Packed consumers built for Android arm64 and the iOS arm64 simulator. An earlier Android device run exercised submission, rejection/retry, screenshot removal and pending cancellation. Build success does not establish that every JavaScript flow or physical shake was exercised on iOS. The [verification record](../../VALIDATION.md) distinguishes build checks, runtime checks and remaining limits without duplicating test counts here.
