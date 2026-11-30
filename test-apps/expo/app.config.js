module.exports = {
  expo: {
    name: 'Relay Expo Test',
    slug: 'relay-expo-test',
    version: '1.0.0',
    platforms: ['ios', 'android', 'web'],
    scheme: 'relay-expo-test',
    orientation: 'default',
    newArchEnabled: true,
    ios: {
      bundleIdentifier: 'app.feedbackrelay.test.expo', supportsTablet: true,
      infoPlist: { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } },
    },
    android: { package: 'app.feedbackrelay.test.expo' },
    plugins: [
      ['expo-build-properties', { ios: { enableSceneSupport: true } }],
    ],
  },
};
