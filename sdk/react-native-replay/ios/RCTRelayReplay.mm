#import "RCTRelayReplay.h"
#import "RelayReplay-Swift.h"
@implementation RCTRelayReplay { RelayReplayBridge *_bridge; }
RCT_EXPORT_MODULE(RelayReplay)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (instancetype)init { if ((self = [super init])) _bridge = [RelayReplayBridge new]; return self; }
- (NSString *)create:(NSString *)json {
  __block NSString *value = @"";
  void (^work)(void) = ^{ value = [self->_bridge create:json]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return value;
}
- (NSNumber *)getCurrentFPS:(NSString *)identifier {
  __block double value = 0;
  void (^work)(void) = ^{ value = [self->_bridge getCurrentFPS:identifier]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return @(value);
}
- (NSString *)attach:(NSString *)json {
  __block NSString *value = @"";
  void (^work)(void) = ^{ value = [self->_bridge attach:json]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return value;
}
- (NSString *)freeze:(NSString *)json {
  __block NSString *value = @"";
  void (^work)(void) = ^{ value = [self->_bridge freeze:json]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return value;
}
- (NSString *)preview:(NSString *)json {
  __block NSString *value = @"";
  void (^work)(void) = ^{ value = [self->_bridge preview:json]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return value;
}
- (NSNumber *)release:(NSString *)identifier {
  __block BOOL value = NO;
  void (^work)(void) = ^{ value = [self->_bridge release:identifier]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return @(value);
}
- (NSNumber *)detach:(NSString *)identifier {
  __block BOOL value = NO;
  void (^work)(void) = ^{ value = [self->_bridge detach:identifier]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return @(value);
}
- (NSNumber *)clear:(NSString *)identifier {
  __block BOOL value = NO;
  void (^work)(void) = ^{ value = [self->_bridge clear:identifier]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return @(value);
}
- (NSNumber *)destroy:(NSString *)identifier {
  __block BOOL value = NO;
  void (^work)(void) = ^{ value = [self->_bridge destroy:identifier]; };
  if ([NSThread isMainThread]) work(); else dispatch_sync(dispatch_get_main_queue(), work);
  return @(value);
}
- (void)materialize:(NSString *)identifier resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  dispatch_async(dispatch_get_main_queue(), ^{ [self->_bridge materialize:identifier resolve:resolve reject:reject]; });
}
- (void)invalidate { RelayReplayBridge *bridge = _bridge; dispatch_async(dispatch_get_main_queue(), ^{ [bridge invalidate]; }); }
- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeRelayReplaySpecJSI>(params);
}
@end
