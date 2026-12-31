#import <AppKit/AppKit.h>
#import <objc/runtime.h>

// Tests never show a window or take the focus. FOX_SHOW_WINDOWS=1 turns this off.
static void replace(Class type, SEL name, id (^make)(IMP)) {
  Method method = class_getInstanceMethod(type, name);
  if (method) method_setImplementation(method, imp_implementationWithBlock(make(method_getImplementation(method))));
}

__attribute__((constructor)) static void hideTestWindows(void) {
  if (getenv("FOX_SHOW_WINDOWS")) return;
  SEL fade = @selector(setAlphaValue:);
  replace(NSWindow.class, fade, ^id(IMP old) {
    return ^(NSWindow *window, CGFloat value) { ((void (*)(id, SEL, CGFloat))old)(window, fade, 0); };
  });
  SEL order = @selector(orderWindow:relativeTo:);
  replace(NSWindow.class, order, ^id(IMP old) {
    return ^(NSWindow *window, NSWindowOrderingMode mode, NSInteger other) {
      if (mode != NSWindowOut) window.alphaValue = 0;
      ((void (*)(id, SEL, NSWindowOrderingMode, NSInteger))old)(window, order, mode, other);
    };
  });
  for (NSString *name in @[ @"makeKeyAndOrderFront:", @"orderFront:", @"orderBack:" ]) {
    SEL show = NSSelectorFromString(name);
    replace(NSWindow.class, show, ^id(IMP old) {
      return ^(NSWindow *window, id sender) {
        window.alphaValue = 0;
        ((void (*)(id, SEL, id))old)(window, show, sender);
      };
    });
  }
  SEL regardless = @selector(orderFrontRegardless);
  replace(NSWindow.class, regardless, ^id(IMP old) {
    return ^(NSWindow *window) {
      window.alphaValue = 0;
      ((void (*)(id, SEL))old)(window, regardless);
    };
  });
  SEL policy = @selector(setActivationPolicy:);
  replace(NSApplication.class, policy, ^id(IMP old) {
    return ^BOOL(NSApplication *app, NSApplicationActivationPolicy value) {
      return ((BOOL (*)(id, SEL, NSApplicationActivationPolicy))old)(app, policy, NSApplicationActivationPolicyProhibited);
    };
  });
  replace(NSApplication.class, @selector(activateIgnoringOtherApps:), ^id(IMP old) { return ^(id app, BOOL other) {}; });
  replace(NSApplication.class, @selector(activate), ^id(IMP old) { return ^(id app) {}; });
}
