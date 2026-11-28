# Feedback SDK project

This project contains small feedback SDKs for iOS, Android, React Native and the web. Each SDK opens a form with a text box, an optional screenshot, **Submit** and **Close**. Device information is included in the report, outside the form.

Each SDK supports a local submission callback or direct delivery to a compatible feedback API. The included test apps use local callbacks, so you can try the form without AWS or a backend. Server implementation and deployment are outside this repository.

## 1. Find your way around

```text
cmdh/
├── sdk/         SDK implementations and integration guides
└── test-apps/   Separate apps for testing the SDKs
```

The **project root** means this `cmdh` folder. Commands starting with `cd test-apps/...` or `cd sdk/...` must start here. In Terminal, run `cd "/path/to/cmdh"`, replacing `/path/to/cmdh` with the folder's location on your computer. Keep the quotes if the path contains spaces.

## 2. Run a test app first

Follow the [test-app setup guide](test-apps/README.md). It explains which tools to install, where to run each command and what you should see.

| You want to test | Project |
| --- | --- |
| Android with Kotlin | [Native Android app](test-apps/android/README.md) |
| iOS with Swift | [Native iOS app](test-apps/ios/README.md) |
| React Native on Android or iOS | [One Expo app for both platforms](test-apps/expo/README.md) |
| A browser | [Web app](test-apps/web/README.md) |

In the app, press **Open feedback**, write a message and press **Submit**. Then try removing the screenshot, the failure/retry mode and the cancellation mode. The report appears in the app; nothing is uploaded.

## 3. Add the SDK to your own app

Use the guide for your platform. All four guides follow the same order: requirements, local test app, installation, initialization, opening feedback, optional settings, report handling and troubleshooting.

- [iOS SDK](sdk/ios/README.md)
- [Android SDK](sdk/android/README.md)
- [React Native SDK](sdk/react-native/README.md)
- [Web SDK](sdk/web/README.md)

These packages have not been published by this project. Follow the local installation steps rather than assuming they can be installed from a package registry.

## 4. Read the shared reference when needed

- [SDK overview](sdk/README.md): common behavior, defaults and current versus planned features.
- [Report and behavior reference](sdk/CONTRACT.md): field names, screenshot formats and platform differences.
- [Verification and size measurements](sdk/VALIDATION.md): checks that ran, measured app-size increases and remaining test limits.

Edit the SDK source in `sdk/`. React Native packaging copies the Swift and Kotlin implementations into its generated `native/` folder; change the original files instead of those copies. Test apps, documentation and development tools are separate from the SDK code shipped in a final app.
