module.exports = {
  expo: {
    name: 'Feedback Expo Test',
    slug: 'feedback-expo-test',
    version: '1.0.0',
    platforms: ['ios', 'android'],
    scheme: 'feedback-expo-test',
    orientation: 'portrait',
    newArchEnabled: true,
    ios: { bundleIdentifier: 'dev.feedback.test.expo', supportsTablet: true },
    android: { package: 'dev.feedback.test.expo' },
    plugins: [
      ['expo-build-properties', { ios: { enableSceneSupport: true } }],
      './plugins/with-feedback-shake',
    ],
  },
};
