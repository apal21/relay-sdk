Pod::Spec.new do |s|
  s.name = 'feedbackrelay'
  s.version = '0.1.0'
  s.summary = 'Headless Relay submissions for Flutter.'
  s.homepage = 'https://github.com/apal21/relay-sdk'
  s.license = { :type => 'Apache-2.0', :file => '../LICENSE' }
  s.author = 'FeedbackRelay'
  s.source = { :path => '.' }
  s.platform = :ios, '15.0'
  s.swift_version = '5.9'
  s.source_files = 'feedbackrelay/Sources/feedbackrelay/**/*.swift'
  s.resource_bundles = { 'feedbackrelay_privacy' => ['feedbackrelay/Sources/feedbackrelay/Native/Resources/*.xcprivacy'] }
  s.dependency 'Flutter'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
