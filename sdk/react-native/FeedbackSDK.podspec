require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'FeedbackSDK'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = 'https://example.invalid/feedback-sdk'
  s.license = { :type => 'UNLICENSED' }
  s.author = 'Feedback SDK'
  s.source = { :path => '.' }
  s.platforms = { :ios => '15.1' }
  s.module_name = 'FeedbackSDK'
  s.swift_version = '5.9'
  s.source_files = 'ios/**/*.{h,m,mm,swift}', 'native/ios/**/*.swift'
  # Swift must not import the Codegen Objective-C++ header through its umbrella.
  s.private_header_files = 'ios/RCTFeedbackSDK.h'
  s.resource_bundles = { 'FeedbackSDKResources' => ['native/ios/Resources/**/*'] }
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_OBJC_INTERFACE_HEADER_NAME' => 'FeedbackSDK-Swift.h'
  }
  install_modules_dependencies(s)
end
