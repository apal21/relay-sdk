require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))
Pod::Spec.new do |s|
  s.name = 'RelayReplay'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = 'https://github.com/apal21/relay-sdk'
  s.license = { :type => 'Apache-2.0', :file => 'LICENSE' }
  s.author = 'Relay SDK'
  s.source = { :path => '.' }
  s.platforms = { :ios => '15.1' }
  s.module_name = 'RelayReplay'
  s.swift_version = '5.9'
  s.source_files = 'ios/**/*.{h,m,mm,swift}', 'native/ios/**/*.swift'
  s.private_header_files = 'ios/RCTRelayReplay.h'
  s.resource_bundles = { 'RelayReplayResources' => ['native/ios/Resources/**/*'] }
  s.frameworks = 'UIKit', 'AVFoundation', 'VideoToolbox'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_OBJC_INTERFACE_HEADER_NAME' => 'RelayReplay-Swift.h' }
  install_modules_dependencies(s)
end
