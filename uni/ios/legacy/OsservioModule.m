#import "DCUniModule.h"
#import <OsservioBridge/OsservioBridge.h>

@interface OsservioModule : DCUniModule
@end

@implementation OsservioModule
UNI_EXPORT_METHOD_SYNC(@selector(exchange:))
- (NSString *)exchange:(NSString *)input {
    return [OsservioBinding exchange:input];
}
@end
