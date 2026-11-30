module.exports = {
  dependency: {
    platforms: {
      ios: { podspecPath: 'RelaySDK.podspec' },
      android: { sourceDir: 'android', packageImportPath: 'import app.feedbackrelay.reactnative.RelaySDKPackage;', packageInstance: 'new RelaySDKPackage()' }
    }
  }
};
