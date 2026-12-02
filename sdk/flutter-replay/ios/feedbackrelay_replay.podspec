Pod::Spec.new do |s|
  s.name = 'feedbackrelay_replay'
  s.version = '0.1.0'
  s.summary = 'Optional local video replay for Relay Flutter.'
  s.homepage = 'https://github.com/apal21/relay-sdk'
  s.license = { :type => 'Apache-2.0', :file => '../LICENSE' }
  s.author = 'FeedbackRelay'
  s.source = { :path => '.' }
  s.platform = :ios, '15.0'
  s.swift_version = '5.9'
  s.source_files = 'feedbackrelay_replay/Sources/feedbackrelay_replay/**/*.swift'
  s.resource_bundles = { 'feedbackrelay_replay_privacy' => ['feedbackrelay_replay/Sources/feedbackrelay_replay/Native/Resources/*.xcprivacy'] }
  s.frameworks = 'UIKit', 'AVFoundation', 'VideoToolbox'
  s.dependency 'Flutter'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
