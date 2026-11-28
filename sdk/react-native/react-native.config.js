module.exports = {
  dependency: {
    platforms: {
      ios: { podspecPath: 'FeedbackSDK.podspec' },
      android: { sourceDir: 'android', packageImportPath: 'import dev.feedback.reactnative.FeedbackSDKPackage;', packageInstance: 'new FeedbackSDKPackage()' }
    }
  }
};
