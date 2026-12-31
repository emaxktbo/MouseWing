#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include "lookup.h"

static id attribute(AXUIElementRef e, NSString *key) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(e, (__bridge CFStringRef)key, &value) != kAXErrorSuccess)
        return nil;
    return CFBridgingRelease(value);
}
static int roleFor(NSString *role) {
    if ([role isEqual:@"AXButton"] || [role isEqual:@"AXMenuButton"] || [role isEqual:@"AXPopUpButton"])
        return BUTTON;
    if ([role isEqual:@"AXTextField"] || [role isEqual:@"AXTextArea"] || [role isEqual:@"AXComboBox"])
        return EDIT;
    if ([role isEqual:@"AXLink"])
        return LINK;
    if ([role isEqual:@"AXCheckBox"] || [role isEqual:@"AXSwitch"])
        return CHECK;
    if ([role isEqual:@"AXTabButton"])
        return TAB;
    return ANY;
}
static bool pointBelongs(AXUIElementRef candidate, CGPoint p) {
    AXUIElementRef system = AXUIElementCreateSystemWide(), hit = NULL;
    AXUIElementCopyElementAtPosition(system, p.x, p.y, &hit);
    CFRelease(system);
    id node = CFBridgingRelease(hit);
    for (int i = 0; node && i < 6; i++) {
        if (CFEqual(candidate, (__bridge CFTypeRef)node))
            return true;
        node = attribute((__bridge AXUIElementRef)node, @"AXParent");
    }
    return false;
}
static bool focusedEdit(AXUIElementRef e, unsigned long pid) {
    Boolean writable = false;
    return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == (pid_t)pid &&
           [attribute(e, @"AXFocused") isEqual:@YES] &&
           AXUIElementIsAttributeSettable(e, kAXValueAttribute, &writable) == kAXErrorSuccess &&
           writable;
}
static void walk(AXUIElementRef e, unsigned long pid, uint64_t window, int depth) {
    if (hits > 1 || incomplete)
        return;
    if (depth > 36 || ++visits > 1200) {
        incomplete = true;
        return;
    }
    @autoreleasepool {
        const void *keys[] = {CFSTR("AXRole"), CFSTR("AXChildren"), CFSTR("AXEnabled"),
                              CFSTR("AXSubrole")};
        CFArrayRef attrs = CFArrayCreate(NULL, keys, 4, &kCFTypeArrayCallBacks), values = NULL;
        AXError err = AXUIElementCopyMultipleAttributeValues(e, attrs, 0, &values);
        CFRelease(attrs);
        NSArray *v = CFBridgingRelease(values);
        if (err != kAXErrorSuccess || v.count != 4) {
            incomplete = true;
            return;
        }
        int role = roleFor(v[0]);
        if ([v[0] isEqual:@"AXRadioButton"] && [v[3] isEqual:@"AXTabButton"])
            role = TAB;
        if (role && (!wanted || wanted == role) && ![v[3] isEqual:@"AXSecureTextField"] &&
            ![v[2] isEqual:@NO]) {
            int index = -1;
            for (NSString *key in @[ @"AXTitle", @"AXDescription", @"AXPlaceholderValue" ]) {
                id name = attribute(e, key);
                if ([name isKindOfClass:NSString.class] &&
                    (index = match(role, [name UTF8String])) >= 0)
                    break;
            }
            if (index < 0 && [v[3] isEqual:@"AXSearchField"])
                index = match(role, "Search");
            if (index >= 0 && (!focusedOnly || focusedEdit(e, pid))) {
                id position = attribute(e, @"AXPosition"), size = attribute(e, @"AXSize");
                CGPoint p;
                CGSize s;
                if (position && size &&
                    AXValueGetValue((__bridge AXValueRef)position, kAXValueCGPointType, &p) &&
                    AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &s) &&
                    pointBelongs(e, CGPointMake(p.x + s.width / 2, p.y + s.height / 2)))
                    record_hit(pid, window, p.x, p.y, s.width, s.height, role, index);
            }
        }
        if ([v[1] isKindOfClass:NSArray.class])
            for (id child in v[1]) {
                walk((__bridge AXUIElementRef)child, pid, window, depth + 1);
                if (hits > 1 || incomplete)
                    break;
            }
    }
}
int main(void) {
    @autoreleasepool {
        if (!read_query() || !AXIsProcessTrusted())
            return 1;
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        for (NSDictionary *item in windows) {
            int pid = [item[@"kCGWindowOwnerPID"] intValue];
            if (pid == owner || pid <= 0 || [item[@"kCGWindowLayer"] intValue] != 0 ||
                [item[@"kCGWindowAlpha"] doubleValue] == 0)
                continue;
            AXUIElementRef app = AXUIElementCreateApplication(pid);
            AXUIElementSetMessagingTimeout(app, 0.10);
            id window = attribute(app, @"AXFocusedWindow") ?: attribute(app, @"AXMainWindow");
            if (window)
                walk((__bridge AXUIElementRef)window, pid,
                     [item[@"kCGWindowNumber"] unsignedLongLongValue], 0);
            CFRelease(app);
            break;
        }
        return report();
    }
}
