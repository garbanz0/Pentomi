#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// Draw the same five skewed tiles as the app icon. A template lets AppKit
// choose contrast for the current desktop, including highlighted menu items.
static NSImage *recordingMark(BOOL recording) {
    NSImage *mark = [NSImage imageWithSize:NSMakeSize(18, 18) flipped:YES drawingHandler:^BOOL(NSRect rect) {
        [NSGraphicsContext saveGraphicsState];
        NSAffineTransform *lean = [NSAffineTransform transform];
        lean.transformStruct = (NSAffineTransformStruct){1, 0, -.194, 1, 4.5, 1};
        [lean concat];
        CGFloat opacity[] = {1, .65, .8, 1, .6};
        for (int i = 0; i < 5; i++) {
            [[NSColor colorWithWhite:0 alpha:opacity[i]] setFill];
            NSRect tile = NSMakeRect(i % 2 * 5.65, i / 2 * 5.65, 4.7, 4.7);
            [[NSBezierPath bezierPathWithRoundedRect:tile xRadius:1 yRadius:1] fill];
        }
        [NSGraphicsContext restoreGraphicsState];
        if (recording) {
            [NSColor.blackColor setStroke];
            NSBezierPath *dot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(11, 12.6, 4.4, 4.4)];
            dot.lineWidth = 1.55;
            [dot stroke];
        }
        return YES;
    }];
    mark.template = YES;
    return mark;
}

@interface Pentomi : NSObject <NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate>
@property NSWindow *window;
@property WKWebView *web;
@property NSTask *manager;
@property NSFileHandle *writer;
@property NSMutableData *buffer;
@property NSURL *page;
@property BOOL quitting;
@property BOOL verifyLaunch;
@property NSStatusItem *status;
@property NSMenuItem *indicator;
@property NSMenuItem *preview;
@property NSMenuItem *stop;
@property NSString *activeID;
@property id transition;
@end

@implementation Pentomi
- (void)menu {
    NSMenu *bar = [[NSMenu alloc] init];
    NSMenu *app = [[NSMenu alloc] initWithTitle:@"Pentomi"];
    [bar addItemWithTitle:@"" action:nil keyEquivalent:@""].submenu = app;
    NSMenuItem *choose = [app addItemWithTitle:@"Open Project…" action:@selector(openProject:) keyEquivalent:@"o"];
    choose.target = self;
    [app addItem:[NSMenuItem separatorItem]];
    [app addItemWithTitle:@"Hide Pentomi" action:@selector(hide:) keyEquivalent:@"h"];
    [app addItemWithTitle:@"Quit Pentomi" action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
    [bar addItemWithTitle:@"" action:nil keyEquivalent:@""].submenu = edit;
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSMenu *window = [[NSMenu alloc] initWithTitle:@"Window"];
    [bar addItemWithTitle:@"" action:nil keyEquivalent:@""].submenu = window;
    [window addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [window addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [window addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    NSApp.mainMenu = bar;

    self.status = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
    self.status.visible = !self.verifyLaunch;
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Pentomi"];
    menu.autoenablesItems = NO;
    self.indicator = [menu addItemWithTitle:@"" action:nil keyEquivalent:@""];
    self.indicator.enabled = NO;
    [menu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *show = [menu addItemWithTitle:@"Show Pentomi" action:@selector(showPentomi:) keyEquivalent:@""];
    show.target = self;
    show.image = [NSImage imageWithSystemSymbolName:@"macwindow" accessibilityDescription:nil];
    self.preview = [menu addItemWithTitle:@"Open Preview" action:@selector(controlPreview:) keyEquivalent:@""];
    self.preview.target = self;
    self.preview.image = [NSImage imageWithSystemSymbolName:@"arrow.up.right.square" accessibilityDescription:nil];
    self.stop = [menu addItemWithTitle:@"Stop Recording" action:@selector(controlPreview:) keyEquivalent:@""];
    self.stop.target = self;
    self.stop.image = [NSImage imageWithSystemSymbolName:@"stop.circle" accessibilityDescription:nil];
    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItemWithTitle:@"Quit Pentomi" action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
    self.status.menu = menu;
    [self indicate:@"Loading Pentomi…" active:nil];
}
- (void)showPentomi:(id)sender {
    if (self.window.miniaturized) [self.window deminiaturize:nil];
    [NSApp unhide:nil];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activate];
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
    [self showPentomi:nil];
    return YES;
}
- (void)indicate:(NSString *)text active:(NSDictionary *)project {
    NSString *identifier = project[@"id"];
    if ([self.indicator.title isEqual:text] && (self.activeID == identifier || [self.activeID isEqual:identifier])) return;
    // Dismiss an open menu if the preview changes under the pointer.
    [self.status.menu cancelTracking];
    self.activeID = identifier;
    self.indicator.title = text;
    self.preview.enabled = self.stop.enabled = project != nil;
    self.stop.toolTip = [identifier isEqual:@"demo"] ? @"Stopping Sonora discards its temporary history." : nil;
    self.status.button.image = recordingMark(project != nil);
    self.status.button.toolTip = [@"Pentomi · " stringByAppendingString:text];
    self.status.button.accessibilityLabel = @"Pentomi";
    self.status.button.accessibilityValue = text;
}
- (void)updateStatus:(NSDictionary *)state {
    NSString *active = state[@"active"];
    if (active && state[@"url"]) {
        for (NSDictionary *project in state[@"projects"]) {
            if (![active isEqual:project[@"id"]]) continue;
            NSString *name = [project[@"name"] isKindOfClass:NSString.class] ? project[@"name"] : @"Project";
            name = [[name componentsSeparatedByCharactersInSet:NSCharacterSet.controlCharacterSet] componentsJoinedByString:@" "];
            if (name.length > 42) name = [[name substringWithRange:[name rangeOfComposedCharacterSequencesForRange:NSMakeRange(0, 42)]] stringByAppendingString:@"…"];
            return [self indicate:[@"Recording · " stringByAppendingString:name] active:project];
        }
    }
    [self indicate:[state[@"failure"] length] ? @"Preview interrupted" : @"Not recording" active:nil];
}
- (void)controlPreview:(NSMenuItem *)sender {
    if (!sender.enabled || !self.activeID || self.quitting) return;
    NSString *action = sender == self.preview ? @"open" : @"stop";
    // Native requests have string IDs. The web bridge accepts numbers only.
    // The supervisor checks the project ID again at execution time.
    [self send:@{@"request":action, @"action":action, @"id":self.activeID}];
}
- (void)openProject:(id)sender {
    [self showPentomi:nil];
    [self.web evaluateJavaScript:@"window.pentomiChoose?.()" completionHandler:nil];
}
- (void)reply:(NSDictionary *)message {
    // Pass data as an argument. Project names and class strings never become JavaScript.
    [self.web callAsyncJavaScript:@"window.pentomiReceive(response)" arguments:@{@"response":message}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
- (void)receive:(NSDictionary *)message {
    if (self.quitting) return;
    id request = message[@"request"];
    id result = message[@"result"];
    if ([request isEqual:self.transition]) {
        self.transition = nil;
        // A failed preflight can leave a previous preview running.
        if (message[@"error"]) [self send:@{@"request":@"refresh", @"action":@"state"}];
    }
    if (!self.transition && [result isKindOfClass:NSDictionary.class] && [result[@"projects"] isKindOfClass:NSArray.class]) {
        [self updateStatus:result];
    }
    if ([request isKindOfClass:NSNumber.class]) return [self reply:message];
    BOOL review = [message[@"event"] isEqual:@"site-review"];
    if (review && !NSApp.active) [NSApp requestUserAttention:NSInformationalRequest];
    if (review || [message[@"event"] isEqual:@"preview-failed"] || [request isEqual:@"stop"] || message[@"error"]) {
        [self.web evaluateJavaScript:@"window.dispatchEvent(new Event('pentomi:refresh'))" completionHandler:nil];
    }
    if (message[@"error"] && ![request isEqual:@"refresh"]) {
        [self showPentomi:nil];
        NSAlert *alert = [NSAlert new];
        alert.messageText = [request isEqual:@"open"] ? @"Couldn’t open the preview." : @"Couldn’t stop the preview.";
        alert.informativeText = @"Check the preview status in Pentomi and try again.";
        [alert beginSheetModalForWindow:self.window completionHandler:nil];
    }
}
- (void)consume:(NSData *)data {
    [self.buffer appendData:data];
    while (self.buffer.length) {
        const char *start = self.buffer.bytes;
        const char *end = memchr(start, '\n', self.buffer.length);
        if (!end) return;
        NSUInteger length = end - start;
        NSData *line = [self.buffer subdataWithRange:NSMakeRange(0, length)];
        [self.buffer replaceBytesInRange:NSMakeRange(0, length + 1) withBytes:NULL length:0];
        id message = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
        if ([message isKindOfClass:NSDictionary.class]) [self receive:message];
    }
}
- (void)send:(NSDictionary *)message {
    NSString *action = message[@"action"];
    if ([action isEqual:@"start"] || [action isEqual:@"stop"]) {
        self.transition = message[@"request"];
        [self indicate:[action isEqual:@"start"] ? @"Starting preview…" : @"Stopping preview…" active:nil];
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:message options:0 error:nil];
    NSMutableData *line = [json mutableCopy];
    [line appendBytes:"\n" length:1];
    NSError *error;
    if (!self.manager.running || ![self.writer writeData:line error:&error]) {
        [self indicate:@"Project manager unavailable" active:nil];
        [self receive:@{@"request":message[@"request"], @"error":@"The project manager stopped. Reopen Pentomi."}];
    }
}
- (BOOL)isInterface:(NSURL *)url {
    // A file URL returned by WebKit can have a different base than NSBundle's URL.
    return url.isFileURL && [url.path isEqualToString:self.page.path];
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)event {
    if (self.quitting || !event.frameInfo.isMainFrame || ![self isInterface:event.webView.URL] ||
        ![event.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *message = event.body;
    if ([message[@"action"] isEqual:@"rendered"]) {
        if (self.verifyLaunch) {
            puts("Pentomi native interface ready");
            [NSApp terminate:nil];
        }
        return;
    }
    NSNumber *request = message[@"request"];
    if (![request isKindOfClass:NSNumber.class]) return;
    NSString *action = message[@"action"];
    if ([action isEqual:@"choose"]) {
        NSOpenPanel *panel = NSOpenPanel.openPanel;
        panel.canChooseDirectories = YES;
        panel.canChooseFiles = NO;
        panel.prompt = @"Add Project";
        panel.message = @"Choose a trusted public website folder with index.html or a React and Vite project with package.json. Starting a preview runs project code and records styles locally. Confirming a restore edits the source file.";
        [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
            if (result != NSModalResponseOK) [self reply:@{@"request":request}];
            else [self send:@{@"request":request, @"action":@"add", @"value":panel.URL.path}];
        }];
    } else if ([action isEqual:@"copy"]) {
        if ([message[@"value"] isKindOfClass:NSString.class]) {
            [NSPasteboard.generalPasteboard clearContents];
            [NSPasteboard.generalPasteboard setString:message[@"value"] forType:NSPasteboardTypeString];
        }
        [self reply:@{@"request":request}];
    } else if (![action isEqual:@"add"]) {
        [self send:message];
    }
}
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    decide([self isInterface:action.request.URL] ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    [view reload];
}
- (void)applicationDidFinishLaunching:(NSNotification *)event {
    self.verifyLaunch = [NSProcessInfo.processInfo.arguments containsObject:@"--verify-launch"];
    [self menu];
    NSApp.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    NSURL *resources = NSBundle.mainBundle.resourceURL;
    self.page = [resources URLByAppendingPathComponent:@"ui/index.html"];
    self.buffer = [NSMutableData data];
    self.manager = [[NSTask alloc] init];
    self.manager.executableURL = [NSBundle.mainBundle.executableURL.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"node"];
    self.manager.arguments = @[@"--disable-warning=ExperimentalWarning", [resources URLByAppendingPathComponent:@"runtime/apps/mac/manager.mjs"].path];
    // Start the manager without credentials or executable overrides from the launcher.
    NSDictionary *inherited = NSProcessInfo.processInfo.environment;
    NSMutableDictionary *env = [NSMutableDictionary dictionary];
    for (NSString *key in @[@"HOME", @"TMPDIR", @"USER", @"LOGNAME", @"LANG", @"LC_ALL", @"LC_CTYPE", @"TZ", @"PENTOMI_DATA_DIR"]) {
        if (inherited[key]) env[key] = inherited[key];
    }
    env[@"PENTOMI_DESKTOP"] = @"1";
    env[@"PENTOMI_MENU"] = @"1";
    env[@"PATH"] = [NSString stringWithFormat:@"%@:/usr/bin:/bin:/usr/sbin:/sbin", self.manager.executableURL.URLByDeletingLastPathComponent.path];
    self.manager.environment = env;
    self.manager.currentDirectoryURL = resources;
    NSPipe *input = NSPipe.pipe;
    NSPipe *output = NSPipe.pipe;
    self.writer = input.fileHandleForWriting;
    self.manager.standardInput = input;
    self.manager.standardOutput = output;
    output.fileHandleForReading.readabilityHandler = ^(NSFileHandle *reader) {
        NSData *bytes = reader.availableData;
        if (bytes.length == 0) { reader.readabilityHandler = nil; return; }
        dispatch_async(dispatch_get_main_queue(), ^{ [self consume:bytes]; });
    };
    NSError *error;
    if (![self.manager launchAndReturnError:&error]) {
        [[NSAlert alertWithError:error] runModal];
        [NSApp terminate:nil];
        return;
    }
    __weak Pentomi *host = self;
    self.manager.terminationHandler = ^(NSTask *task) {
        // NSTerminateLater spins a nested modal event loop, even when the
        // quit action was invoked from the main dispatch queue itself.
        [NSRunLoop.mainRunLoop performInModes:@[NSDefaultRunLoopMode, NSModalPanelRunLoopMode] block:^{
            if (host.quitting) {
                [NSApp replyToApplicationShouldTerminate:YES];
                return;
            }
            [host indicate:@"Project manager unavailable" active:nil];
            NSAlert *alert = [NSAlert new];
            alert.messageText = @"Pentomi’s project manager stopped.";
            alert.informativeText = @"Close and reopen Pentomi. Check available disk space and access to your home folder if this continues.";
            [alert runModal];
            [NSApp terminate:nil];
        }];
    };
    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.preferences.tabFocusesLinks = YES;
    [config.userContentController addScriptMessageHandler:self name:@"pentomi"];
    self.web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    self.web.navigationDelegate = self;
    self.web.underPageBackgroundColor = [NSColor colorWithRed:.06 green:.1 blue:.085 alpha:1];
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable;
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,1100,706) styleMask:style backing:NSBackingStoreBuffered defer:NO];
    self.window.contentMinSize = NSMakeSize(860,560);
    self.window.title = @"Pentomi";
    self.window.releasedWhenClosed = NO;
    self.window.contentView = self.web;
    [self.window center];
    [self.window setFrameAutosaveName:@"Pentomi main"];
    if (!self.verifyLaunch) [self.window makeKeyAndOrderFront:nil];
    [self.web loadFileURL:self.page allowingReadAccessToURL:self.page.URLByDeletingLastPathComponent];
    if (!self.verifyLaunch) [NSApp activate];
    else dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (!self.verifyLaunch || self.quitting) return;
        [self.web evaluateJavaScript:@"document.body.innerText.slice(0, 50)" completionHandler:^(id text, NSError *error) {
            NSLog(@"Launch check timed out. Page: %@, state: %@, error: %@", self.web.URL, text, error);
            [NSApp terminate:nil];
        }];
    });
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return YES; }
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
    if (!self.manager.running) return NSTerminateNow;
    if (!self.quitting) {
        self.quitting = YES;
        [self indicate:@"Closing Pentomi…" active:nil];
        // EOF asks the supervisor to close Vite and clean the disposable
        // project. Wait for its exit without sleeping on the AppKit thread.
        [self.writer closeFile];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
            if (self.manager.running) [self.manager terminate];
        });
    }
    return NSTerminateLater;
}
- (void)applicationWillTerminate:(NSNotification *)note {
    [NSStatusBar.systemStatusBar removeStatusItem:self.status];
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        Pentomi *app = [Pentomi new];
        NSApp.delegate = app;
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        [NSApp run];
    }
    return 0;
}
