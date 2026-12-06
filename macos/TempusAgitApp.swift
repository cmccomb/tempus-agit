import Cocoa
import WebKit

final class TempusAgitWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var window: TempusAgitWindow?
    private var webView: WKWebView?
    private var keyMonitor: Any?
    private var nativeFullscreen = true
    private var windowedFrame: NSRect?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let screen = NSScreen.main,
              let resources = Bundle.main.resourceURL else {
            NSApp.terminate(nil)
            return
        }

        NSApp.setActivationPolicy(.accessory)
        NSApp.presentationOptions = [.autoHideDock, .autoHideMenuBar]
        installMainMenu()

        let configuration = WKWebViewConfiguration()
        configuration.preferences.setValue(true, forKey: "developerExtrasEnabled")
        configuration.userContentController.add(self, name: "playback")
        configuration.userContentController.add(self, name: "diagnostics")
        configuration.userContentController.add(self, name: "fullscreen")
        configuration.userContentController.addUserScript(WKUserScript(
            source: """
            window.__tempusNativeFullscreen = true;
            window.addEventListener('error', (event) => {
              window.webkit.messageHandlers.diagnostics.postMessage({
                status: 'javascript-error',
                message: event.message || 'A script resource failed to load.',
                sourceURL: event.filename || event.target?.src || '',
                line: event.lineno || 0,
                column: event.colno || 0
              });
            }, true);
            window.addEventListener('unhandledrejection', (event) => {
              window.webkit.messageHandlers.diagnostics.postMessage({
                status: 'unhandled-rejection',
                message: String(event.reason || 'Unknown rejected promise')
              });
            });
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        let webView = WKWebView(frame: screen.frame, configuration: configuration)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        self.webView = webView

        let appWindow = TempusAgitWindow(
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
        appWindow.delegate = self
        appWindow.makeKeyAndOrderFront(nil)
        window = appWindow

        let webRoot = resources.appendingPathComponent("web", isDirectory: true)
        let index = webRoot.appendingPathComponent("index.html")
        writePlaybackReceipt([
            "version": "0.9.0",
            "status": "loading-document",
            "source": "native-lifecycle"
        ])
        webView.loadFileURL(index, allowingReadAccessTo: webRoot)

        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.modifierFlags.contains(.command) && event.charactersIgnoringModifiers == "q" {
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

    private func installMainMenu() {
        let mainMenu = NSMenu(title: "Main Menu")
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "Tempus Agit")

        let aboutItem = NSMenuItem(
            title: "About Tempus Agit",
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: ""
        )
        aboutItem.target = NSApp
        appMenu.addItem(aboutItem)
        appMenu.addItem(.separator())

        let settingsItem = NSMenuItem(
            title: "Settings…",
            action: #selector(openSettings(_:)),
            keyEquivalent: ","
        )
        settingsItem.target = self
        appMenu.addItem(settingsItem)
        appMenu.addItem(.separator())

        let quitItem = NSMenuItem(
            title: "Quit Tempus Agit",
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        quitItem.target = NSApp
        appMenu.addItem(quitItem)
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)
        NSApp.mainMenu = mainMenu
    }

    @objc private func openSettings(_ sender: Any?) {
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        webView?.evaluateJavaScript("window.__tempusOpenSettings?.()")
    }

    private func publishFullscreen() {
        let fullscreen = nativeFullscreen || window?.styleMask.contains(.fullScreen) == true
        webView?.evaluateJavaScript("window.__tempusSetNativeFullscreen?.(\(fullscreen))")
    }

    private func setFullscreen(_ fullscreen: Bool) {
        guard let window else { return }
        if window.styleMask.contains(.fullScreen) {
            if !fullscreen { window.toggleFullScreen(nil) }
            return
        }
        guard fullscreen != nativeFullscreen, let screen = window.screen ?? NSScreen.main else { return }
        if fullscreen {
            windowedFrame = window.frame
            NSApp.presentationOptions = [.autoHideDock, .autoHideMenuBar]
            window.styleMask = [.borderless]
            window.level = .screenSaver
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            window.setFrame(screen.frame, display: true)
        } else {
            NSApp.presentationOptions = []
            window.level = .normal
            window.collectionBehavior = [.managed]
            window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
            let bounds = screen.visibleFrame
            let width = min(bounds.width * 0.8, 1100)
            let height = min(bounds.height * 0.8, 680)
            let centered = NSRect(x: bounds.midX - width / 2, y: bounds.midY - height / 2,
                                  width: width, height: height)
            let restored = windowedFrame.flatMap { $0.intersects(bounds) ? $0 : nil }
            window.setFrame(restored ?? centered, display: true)
        }
        nativeFullscreen = fullscreen
        publishFullscreen()
    }

    func windowDidEnterFullScreen(_ notification: Notification) { publishFullscreen() }
    func windowDidExitFullScreen(_ notification: Notification) { publishFullscreen() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        publishFullscreen()
        writePlaybackReceipt([
            "version": "0.9.0",
            "status": "document-loaded",
            "source": "native-lifecycle"
        ])
        verifyPlayback(in: webView, attemptsRemaining: 20)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        writePlaybackReceipt([
            "version": "0.9.0",
            "status": "navigation-failed",
            "error": error.localizedDescription,
            "source": "native-lifecycle"
        ])
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        writePlaybackReceipt([
            "version": "0.9.0",
            "status": "provisional-navigation-failed",
            "error": error.localizedDescription,
            "source": "native-lifecycle"
        ])
    }

    private func verifyPlayback(in webView: WKWebView, attemptsRemaining: Int) {
        let probe = """
        (() => {
          const canvas = document.querySelector('#simulation');
          return {
            ready: document.body?.dataset.playbackReady === 'true',
            clock: document.body?.dataset.physicalClock || '',
            frameNow: Number(document.body?.dataset.frameNow || 0),
            mode: document.querySelector('#mode-name')?.textContent || '',
            coreType: typeof window.ChronoCore,
            simulationsType: typeof window.ChronoSimulations,
            captureType: typeof window.__chronoCaptureFrame,
            settingsBridgeType: typeof window.__tempusOpenSettings,
            documentState: document.readyState,
            width: canvas?.width || 0,
            height: canvas?.height || 0
          };
        })()
        """
        webView.evaluateJavaScript(probe) { [weak self, weak webView] result, error in
            guard let self else { return }
            if let state = result as? [String: Any], state["ready"] as? Bool == true {
                var receipt = state
                receipt.removeValue(forKey: "ready")
                receipt["version"] = "0.9.0"
                receipt["settingsMenuInstalled"] = self.settingsMenuInstalled
                receipt["source"] = "native-render-probe"
                self.writePlaybackReceipt(receipt)
                return
            }
            guard attemptsRemaining > 1, let webView else {
                var receipt = (result as? [String: Any]) ?? [:]
                receipt["version"] = "0.9.0"
                receipt["status"] = "render-timeout"
                receipt["error"] = error?.localizedDescription ?? "The document did not report rendered frames."
                receipt["source"] = "native-render-probe"
                self.writePlaybackReceipt(receipt)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self.verifyPlayback(in: webView, attemptsRemaining: attemptsRemaining - 1)
            }
        }
    }

    private var settingsMenuInstalled: Bool {
        NSApp.mainMenu?.items
            .compactMap { $0.submenu }
            .flatMap { $0.items }
            .contains { item in
                item.action == #selector(openSettings(_:)) && item.keyEquivalent == ","
            } ?? false
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "fullscreen", message.frameInfo.isMainFrame, let fullscreen = message.body as? Bool {
            setFullscreen(fullscreen)
            return
        }
        guard var receipt = message.body as? [String: Any] else { return }
        if message.name == "playback" {
            receipt["source"] = "javascript-bridge"
            writePlaybackReceipt(receipt)
        } else if message.name == "diagnostics" {
            receipt["version"] = "0.9.0"
            receipt["source"] = "javascript-diagnostics"
            writePlaybackReceipt(receipt)
        }
    }

    private func writePlaybackReceipt(_ receiptValue: [String: Any]) {
        var receipt = receiptValue
        receipt["timestamp"] = ISO8601DateFormatter().string(from: Date())
        receipt["pid"] = ProcessInfo.processInfo.processIdentifier
        receipt["bundleIdentifier"] = Bundle.main.bundleIdentifier ?? "com.mccomb.tempusagit"
        guard JSONSerialization.isValidJSONObject(receipt),
              let data = try? JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys]) else { return }
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Tempus Agit", isDirectory: true)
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
