module.exports = { dependency: { platforms: {
  ios: { podspecPath: 'RelayReplay.podspec' },
  android: { sourceDir: 'android', packageImportPath: 'import app.feedbackrelay.reactnativereplay.RelayReplayPackage;', packageInstance: 'new RelayReplayPackage()' }
} } };
