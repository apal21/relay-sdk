#import "RCTFeedbackSDK.h"
#import "FeedbackSDK-Swift.h"

@implementation RCTFeedbackSDK {
  FeedbackSDKBridge *_bridge;
}

RCT_EXPORT_MODULE(FeedbackSDK)

+ (BOOL)requiresMainQueueSetup { return YES; }

- (instancetype)init {
  if ((self = [super init])) {
    _bridge = [FeedbackSDKBridge new];
    __weak RCTFeedbackSDK *weakSelf = self;
    _bridge.onSubmitRequested = ^(NSDictionary *event) { [weakSelf emitOnSubmitRequested:event]; };
    _bridge.onSubmitCancelled = ^(NSDictionary *event) { [weakSelf emitOnSubmitCancelled:event]; };
  }
  return self;
}

- (void)initialize:(NSString *)configJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge initialize:configJson resolve:resolve reject:reject]; });
}
- (void)refreshConfiguration:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge refreshConfiguration:resolve reject:reject]; });
}
- (void)open:(NSString *)optionsJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge open:optionsJson resolve:resolve reject:reject]; });
}
- (void)invoke:(NSString *)optionsJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge invoke:optionsJson resolve:resolve reject:reject]; });
}
- (void)close:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge close:resolve reject:reject]; });
}
- (void)replaceContext:(NSString *)contextJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge replaceContext:contextJson resolve:resolve reject:reject]; });
}
- (void)clearContext:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge clearContext:resolve reject:reject]; });
}
- (void)setScreenshotEnabled:(BOOL)enabled resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge setScreenshotEnabled:enabled resolve:resolve reject:reject]; });
}
- (void)setShakeEnabled:(BOOL)enabled resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge setShakeEnabled:enabled resolve:resolve reject:reject]; });
}
- (void)shutdown:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge shutdown:resolve reject:reject]; });
}
- (void)completeSubmit:(NSString *)attemptId success:(BOOL)success errorMessage:(NSString *)errorMessage resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge completeSubmit:attemptId success:success errorMessage:errorMessage resolve:resolve reject:reject]; });
}
- (void)invalidate {
  FeedbackSDKBridge *bridge = _bridge;
  dispatch_async(dispatch_get_main_queue(), ^{ [bridge invalidate]; });
}
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeFeedbackSDKSpecJSI>(params);
}
@end
