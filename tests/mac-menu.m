// Compile a separate AppKit entry point. Exercise the production menu,
// WKWebView and manager together without opening the user's browser.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <arpa/inet.h>
#import <unistd.h>
#define main pentomiMain
#import "../apps/mac/Pentomi.m"
#undef main

static BOOL listening(int port) {
    struct sockaddr_in addr = {
        .sin_family = AF_INET, .sin_port = htons(port),
        .sin_addr = { .s_addr = htonl(INADDR_LOOPBACK) }
    };
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    NSCAssert(fd >= 0, @"Cannot check preview port");
    BOOL open = connect(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0;
    close(fd);
    return open;
}

@interface MenuTest : Pentomi
@property int port;
@property BOOL intercepted;
@property BOOL ready;
@property BOOL stopped;
@property BOOL testingQuit;
@property (copy) NSString *siteID;
@end

@implementation MenuTest
- (void)check:(NSString *)label recording:(BOOL)active {
    NSAssert([self.indicator.title isEqual:label], @"Expected %@, got %@", label, self.indicator.title);
    NSAssert(self.preview.enabled == active && self.stop.enabled == active, @"Incorrect menu actions");
    NSAssert(self.status.button.image.template && [self.status.button.toolTip containsString:label], @"Missing status image or tooltip");
}
- (void)click:(NSString *)title {
    NSMenu *menu = self.status.menu;
    NSInteger index = [menu indexOfItemWithTitle:title];
    NSAssert(index >= 0 && [menu itemAtIndex:index].enabled, @"Missing action %@", title);
    [menu performActionForItemAtIndex:index];
}
- (void)send:(NSDictionary *)message {
    if ([message[@"action"] isEqual:@"open"]) {
        NSAssert([message[@"id"] isEqual:(self.siteID ?: @"demo")], @"Open targeted the wrong project");
        self.intercepted = YES;
        return;
    }
    [super send:message];
}
- (void)quitDuringLaunch {
    // Wait for the supervisor to allocate the actual disposable session.
    NSString *folder = NSProcessInfo.processInfo.environment[@"TMPDIR"];
    for (NSString *name in [NSFileManager.defaultManager contentsOfDirectoryAtPath:folder error:nil]) {
        if ([name hasPrefix:@"pentomi-sonora-"]) {
            [self check:@"Starting preview…" recording:NO];
            self.testingQuit = YES;
            [self click:@"Quit Pentomi"];
            return;
        }
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        [self quitDuringLaunch];
    });
}
- (void)startPreview {
    [self send:@{@"request":@90001, @"action":@"start", @"id":self.siteID ?: @"demo"}];
    [self check:@"Starting preview…" recording:NO];
    if ([NSProcessInfo.processInfo.arguments containsObject:@"--quit-starting"]) [self quitDuringLaunch];
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)event {
    if ([event.body[@"action"] isEqual:@"rendered"]) {
        if (self.ready) return;
        self.ready = YES;
        self.verifyLaunch = NO;
        NSDictionary *env = self.manager.environment;
        for (NSString *key in @[@"PENTOMI_TEST_PRIVATE", @"SSH_AUTH_SOCK", @"npm_config_userconfig"]) {
            NSAssert(!env[key], @"Unexpected launcher setting in manager environment");
        }
        NSAssert([env[@"PENTOMI_DATA_DIR"] isEqual:NSProcessInfo.processInfo.environment[@"PENTOMI_DATA_DIR"]],
                 @"Manager history directory changed");
        NSAssert(self.web.configuration.preferences.tabFocusesLinks, @"Keyboard navigation disabled");
        NSAssert([self applicationShouldTerminateAfterLastWindowClosed:NSApp], @"Close must stop the preview");
        NSAssert([self.status.menu itemWithTitle:@"Show Pentomi"].target == self, @"Missing reopen action");
        [self check:@"Not recording" recording:NO];
        [self updateStatus:@{@"failure":@"fixture"}];
        [self check:@"Preview interrupted" recording:NO];
        [self.web evaluateJavaScript:@"window.addEventListener('pentomi:refresh', () => window.webkit.messageHandlers.pentomi.postMessage({action:'refreshed'}), {once:true})"
            completionHandler:^(id result, NSError *error) {
                NSAssert(!error, @"Could not monitor dashboard refresh");
                if ([NSProcessInfo.processInfo.arguments containsObject:@"--vanilla"]) {
                    NSString *root = NSProcessInfo.processInfo.environment[@"TMPDIR"];
                    [self send:@{@"request":@90002, @"action":@"add", @"value":[root stringByAppendingPathComponent:@"Low Tide"]}];
                } else [self startPreview];
            }];
        return;
    }
    if ([event.body[@"action"] isEqual:@"refreshed"]) {
        NSAssert(self.stopped, @"Dashboard refreshed before stop completed");
        [self startPreview];
        return;
    }
    [super userContentController:controller didReceiveScriptMessage:event];
}
- (void)receive:(NSDictionary *)reply {
    [super receive:reply];
    if ([reply[@"request"] isEqual:@90002]) {
        NSAssert([reply[@"result"][@"kind"] isEqual:@"vanilla"], @"Expected a static site");
        self.siteID = reply[@"result"][@"id"];
        [self startPreview];
        return;
    }
    if ([reply[@"request"] isEqual:@"stop"]) {
        [self check:@"Not recording" recording:NO];
        NSAssert(!listening(self.port), @"Stop left the preview running");
        self.stopped = YES;
    }
    if (![reply[@"request"] isEqual:@90001]) return;
    NSAssert(!reply[@"error"], @"Preview failed to start: %@", reply[@"error"]);
    [self check:self.siteID ? @"Recording · Low Tide" : @"Recording · Sonora" recording:YES];
    self.port = [NSURL URLWithString:reply[@"result"][@"url"]].port.intValue;
    NSAssert(self.port && listening(self.port), @"No running preview");
    if ([NSProcessInfo.processInfo.arguments containsObject:@"--close-window"]) {
        // Bring the real window on screen invisibly so the test does not take
        // keyboard focus or flash a second copy of the app over the desktop.
        self.window.alphaValue = 0;
        [self click:@"Show Pentomi"];
        NSAssert(self.window.visible, @"Menu failed to show window");
        self.testingQuit = YES;
        [self.window performClose:nil];
    } else if (self.stopped) {
        self.testingQuit = YES;
        [self click:@"Quit Pentomi"];
    } else {
        [self click:@"Open Preview"];
        NSAssert(self.intercepted, @"Open action was not dispatched");
        [self click:@"Stop Recording"];
        [self check:@"Stopping preview…" recording:NO];
    }
}
- (void)applicationWillTerminate:(NSNotification *)note {
    [super applicationWillTerminate:note];
    NSAssert(self.testingQuit, @"Quit happened before the expected menu action");
    NSAssert(!self.manager.running, @"Quit left the project manager running");
    NSAssert(!self.port || !listening(self.port), @"Quit left the preview listening");
    puts("Pentomi menu and preview shutdown passed");
}
@end

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        MenuTest *app = [MenuTest new];
        NSApp.delegate = app;
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [NSApp run];
    }
    return 0;
}
