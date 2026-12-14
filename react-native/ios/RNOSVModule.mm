#import <React/RCTBridgeModule.h>
#import <OsservioSpec/OsservioSpec.h>
#import <OsservioBridge/OsservioBridge.h>

@interface RNOSVModule : NSObject <NativeOsservioSpec>
@end

@implementation RNOSVModule
RCT_EXPORT_MODULE(Osservio)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (NSString *)exchange:(NSString *)input {
    return [OsservioBinding exchangeReactNative:input];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
    return std::make_shared<facebook::react::NativeOsservioSpecJSI>(params);
}
@end
