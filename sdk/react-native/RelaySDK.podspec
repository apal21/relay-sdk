require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'RelaySDK'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = 'https://github.com/apal21/relay-sdk'
  s.license = { :type => 'Apache-2.0', :file => 'LICENSE' }
  s.author = 'Relay SDK'
  s.source = { :path => '.' }
  s.platforms = { :ios => '15.1' }
  s.module_name = 'RelaySDK'
  s.swift_version = '5.9'
  s.source_files = 'ios/**/*.{h,m,mm,swift}', 'native/ios/**/*.swift'
  # Swift must not import the Codegen Objective-C++ header through its umbrella.
  s.private_header_files = 'ios/RCTRelaySDK.h'
  s.resource_bundles = { 'RelaySDKResources' => ['native/ios/Resources/**/*'] }
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_OBJC_INTERFACE_HEADER_NAME' => 'RelaySDK-Swift.h'
  }
  install_modules_dependencies(s)
end
