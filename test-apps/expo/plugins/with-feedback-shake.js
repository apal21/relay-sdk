const { withAppDelegate, withGradleProperties, withMainApplication } = require('expo/config-plugins');

// Expo 57 creates its scene window internally. Keep that scene lifecycle intact and
// forward motion through the factory's explicit root-controller extension point.
module.exports = function withFeedbackShake(config) {
  config = withMainApplication(config, mod => {
    if (mod.modResults.language !== 'kt') throw new Error('Feedback test app requires a Kotlin MainApplication.');
    const marker = '// feedback-test: reserve shake for feedback';
    if (!mod.modResults.contents.includes(marker)) {
      const anchor = '    loadReactNative(this)';
      if (!mod.modResults.contents.includes(anchor)) throw new Error('Unexpected Expo MainApplication template.');
      mod.modResults.contents = mod.modResults.contents.replace(anchor, `${anchor}
    ${marker}
    if (BuildConfig.DEBUG) {
      reactHost.setDevMenuConfiguration(com.facebook.react.devsupport.DevMenuConfiguration(
        devMenuEnabled = true, shakeGestureEnabled = false, keyboardShortcutsEnabled = true))
    }`);
    }
    return mod;
  });
  config = withGradleProperties(config, mod => {
    mod.modResults = mod.modResults.filter(item => item.type !== 'property' || item.key !== 'org.gradle.workers.max');
    mod.modResults.push({ type: 'property', key: 'org.gradle.workers.max', value: '2' });
    return mod;
  });
  return withAppDelegate(config, mod => {
    if (mod.modResults.language !== 'swift') throw new Error('Feedback test app requires a Swift AppDelegate.');
    let source = mod.modResults.contents;
    if (source.includes('// feedback-test: shake forwarding')) return mod;
    const delegate = 'class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {';
    const factory = '    let factory = ExpoReactNativeFactory(delegate: delegate)';
    if (!source.includes(delegate) || !source.includes(factory) || !source.includes('import React\n') ||
        source.includes('override func createRootViewController')) {
      throw new Error('Unexpected Expo AppDelegate template. Review the feedback shake config plugin before upgrading Expo.');
    }
    source = source.replace('import React\n', 'import React\nimport FeedbackSDK\n');
    source = source.replace(factory, `${factory}
#if DEBUG
    factory.devMenuConfiguration = RCTDevMenuConfiguration(
      devMenuEnabled: true, shakeGestureEnabled: false, keyboardShortcutsEnabled: true)
#endif`);
    source = source.replace(delegate, `${delegate}
  // feedback-test: shake forwarding
  override func createRootViewController() -> UIViewController {
    FeedbackTestRootViewController()
  }
`);
    source += `
// Expo 57's default root controller is a plain UIViewController. This subclass
// adds only explicit UIKit motion forwarding; it does not replace the scene window.
private final class FeedbackTestRootViewController: UIViewController {
  override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
    super.motionEnded(motion, with: event)
    if motion == .motionShake, let window = view.window {
      FeedbackSDKWindow.forwardShake(in: window)
    }
  }
}
`;
    mod.modResults.contents = source;
    return mod;
  });
};
