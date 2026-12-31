#import "CVirtualDisplay.h"
#import <Foundation/Foundation.h>

// Private CoreGraphics classes. Declared here because no SDK header has them;
// looked up by name so a macOS that drops them makes `create` fail, not launch.
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned)w height:(unsigned)h refreshRate:(double)r;
@end
@interface CGVirtualDisplayDescriptor : NSObject
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic, copy) NSString *name;
@property(nonatomic) unsigned maxPixelsWide, maxPixelsHigh, productID, vendorID, serialNum;
@property(nonatomic) CGSize sizeInMillimeters;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(nonatomic) unsigned hiDPI;
@property(nonatomic, copy) NSArray *modes;
@end
@interface CGVirtualDisplay : NSObject
@property(nonatomic, readonly) unsigned displayID;
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)d;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)s;
@end

void *secondo_display_create(uint32_t width, uint32_t height, const char *name) {
	Class descriptorClass = NSClassFromString(@"CGVirtualDisplayDescriptor");
	Class settingsClass = NSClassFromString(@"CGVirtualDisplaySettings");
	Class modeClass = NSClassFromString(@"CGVirtualDisplayMode");
	Class displayClass = NSClassFromString(@"CGVirtualDisplay");
	if (!descriptorClass || !settingsClass || !modeClass || !displayClass) return NULL;

	CGVirtualDisplayDescriptor *descriptor = [descriptorClass new];
	descriptor.queue = dispatch_get_main_queue();
	descriptor.name = @(name);
	descriptor.maxPixelsWide = width * 2;
	descriptor.maxPixelsHigh = height * 2;
	descriptor.sizeInMillimeters = CGSizeMake(width * 0.12, height * 0.12);
	// Fixed identity: macOS then restores the same arrangement each time.
	descriptor.vendorID = 0xC0DE;
	descriptor.productID = 0x4355;
	descriptor.serialNum = 1;

	CGVirtualDisplay *display = [[displayClass alloc] initWithDescriptor:descriptor];
	if (!display) return NULL;
	CGVirtualDisplaySettings *settings = [settingsClass new];
	settings.hiDPI = 1;
	settings.modes = @[ [[modeClass alloc] initWithWidth:width height:height refreshRate:60] ];
	if (![display applySettings:settings]) return NULL;
	return (void *)CFBridgingRetain(display);
}

CGDirectDisplayID secondo_display_id(void *display) {
	return ((__bridge CGVirtualDisplay *)display).displayID;
}

void secondo_display_destroy(void *display) { CFRelease(display); }
