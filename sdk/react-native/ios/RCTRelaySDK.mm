#import "RCTRelaySDK.h"
#import "RelaySDK-Swift.h"

@implementation RCTRelaySDK {
  RelaySDKBridge *_bridge;
}
RCT_EXPORT_MODULE(RelaySDK)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (instancetype)init {
  if ((self = [super init])) { _bridge = [RelaySDKBridge new]; }
  return self;
}
- (NSString *)createId { return [[NSUUID UUID].UUIDString lowercaseString]; }
- (NSString *)getAppId { return [_bridge getAppId]; }
- (void)collect:(NSString *)optionsJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge collect:optionsJson resolve:resolve reject:reject]; });
}
- (void)capture:(NSString *)optionsJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge capture:optionsJson resolve:resolve reject:reject]; });
}
- (void)uploadMultipart:(NSString *)optionsJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  reject(@"E_RELAY", @"Android multipart transport is unavailable on iOS.", nil);
}
- (void)cancelMultipart:(NSString *)requestId {}
- (void)inspectFiles:(NSString *)optionsJson resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge inspectFiles:optionsJson resolve:resolve reject:reject]; });
}
- (void)release:(NSString *)operationId resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge release:operationId resolve:resolve reject:reject]; });
}
- (void)invalidate {
  RelaySDKBridge *bridge = _bridge;
  dispatch_async(dispatch_get_main_queue(), ^{ [bridge invalidate]; });
}
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeRelaySDKSpecJSI>(params);
}
@end
