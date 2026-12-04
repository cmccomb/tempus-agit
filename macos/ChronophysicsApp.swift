import Cocoa
import WebKit

final class ChronophysicsWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var window: ChronophysicsWindow?
    private var keyMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let screen = NSScreen.main,
              let resources = Bundle.main.resourceURL else {
            NSApp.terminate(nil)
            return
        }

        NSApp.setActivationPolicy(.accessory)
        NSApp.presentationOptions = [.autoHideDock, .autoHideMenuBar]

        let configuration = WKWebViewConfiguration()
        configuration.preferences.setValue(true, forKey: "developerExtrasEnabled")
        configuration.userContentController.add(self, name: "playback")
        let webView = WKWebView(frame: screen.frame, configuration: configuration)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        let appWindow = ChronophysicsWindow(
            contentRect: screen.frame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false,
            screen: screen
        )
        appWindow.backgroundColor = NSColor(red: 8 / 255, green: 11 / 255, blue: 14 / 255, alpha: 1)
        appWindow.contentView = webView
        appWindow.level = .screenSaver
        appWindow.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        appWindow.isOpaque = true
        appWindow.makeKeyAndOrderFront(nil)
        window = appWindow

        let webRoot = resources.appendingPathComponent("web", isDirectory: true)
        let index = webRoot.appendingPathComponent("index.html")
        webView.loadFileURL(index, allowingReadAccessTo: webRoot)

        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == 53 || (event.modifierFlags.contains(.command) && event.charactersIgnoringModifiers == "q") {
                NSApp.terminate(nil)
                return nil
            }
            return event
        }

        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
        NSCursor.unhide()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "playback",
              var receipt = message.body as? [String: Any] else { return }
        receipt["timestamp"] = ISO8601DateFormatter().string(from: Date())
        receipt["pid"] = ProcessInfo.processInfo.processIdentifier
        receipt["bundleIdentifier"] = Bundle.main.bundleIdentifier ?? "com.mccomb.chronophysics"
        guard JSONSerialization.isValidJSONObject(receipt),
              let data = try? JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys]) else { return }
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Chronophysics", isDirectory: true)
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        try? data.write(to: support.appendingPathComponent("playback.json"), options: .atomic)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
