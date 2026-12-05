// AdsPower Auto: cửa sổ riêng cho dashboard http://127.0.0.1:8790
// Không ghi log nội dung clipboard. Không mạng nào ngoài 127.0.0.1:8790.
import AppKit
import WebKit

let dashboardURL = URL(string: "http://127.0.0.1:8790/")!

/// Chỉ http://127.0.0.1:8790 và http://localhost:8790 được nạp trong web view.
func isAllowedURL(_ url: URL?) -> Bool {
    guard let url, url.scheme?.lowercased() == "http",
          let host = url.host?.lowercased(), url.port == 8790 else { return false }
    return host == "127.0.0.1" || host == "localhost"
}

/// about:blank và blob: của chính origin được phép (tải file do trang tạo).
func isInternalURL(_ url: URL?) -> Bool {
    guard let str = url?.absoluteString.lowercased() else { return false }
    return str == "about:blank" || str.hasPrefix("blob:http://127.0.0.1:8790/")
        || str.hasPrefix("blob:http://localhost:8790/")
}

// Cầu clipboard: navigator.clipboard.writeText -> NSPasteboard. Không log nội dung.
final class ClipboardBridge: NSObject, WKScriptMessageHandlerWithReply {
    let pasteboard: NSPasteboard
    init(pasteboard: NSPasteboard) { self.pasteboard = pasteboard }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.name == "copy", message.frameInfo.isMainFrame,
              isAllowedURL(message.frameInfo.request.url),
              let text = message.body as? String, text.utf8.count <= 1_000_000 else {
            replyHandler(nil, "refused"); return
        }
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        replyHandler("ok", nil)
    }
}

let clipboardShim = """
(function () {
  try {
    var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.copy;
    if (!h) return;
    var fn = function (t) {
      try { return h.postMessage(String(t)).then(function () {}); } catch (e) { return Promise.reject(e); }
    };
    if (navigator.clipboard) {
      Object.defineProperty(navigator.clipboard, 'writeText', { value: fn, configurable: true, writable: true });
    } else {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: fn }, configurable: true });
    }
  } catch (e) {}
})();
"""

func makeWebView(pasteboard: NSPasteboard) -> WKWebView {
    let conf = WKWebViewConfiguration()
    conf.userContentController.addScriptMessageHandler(ClipboardBridge(pasteboard: pasteboard), contentWorld: .page, name: "copy")
    conf.userContentController.addUserScript(
        WKUserScript(source: clipboardShim, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let wv = WKWebView(frame: .zero, configuration: conf)
    wv.underPageBackgroundColor = .windowBackgroundColor
    wv.autoresizingMask = [.width, .height]
    return wv
}

// Một session duy nhất cho mọi lần dò (không cache, không cookie).
var pingSessionsCreated = 0
let pingSession: URLSession = {
    pingSessionsCreated += 1
    let c = URLSessionConfiguration.ephemeral
    c.urlCache = nil
    c.httpCookieStorage = nil
    c.requestCachePolicy = .reloadIgnoringLocalCacheData
    c.timeoutIntervalForRequest = 2
    return URLSession(configuration: c)
}()

func ping(_ done: @escaping (Bool) -> Void) {
    var req = URLRequest(url: dashboardURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 2)
    req.httpMethod = "HEAD"   // chỉ cần có phản hồi HTTP, kể cả 405
    pingSession.dataTask(with: req) { _, resp, _ in
        DispatchQueue.main.async { done(resp is HTTPURLResponse) }
    }.resume()
}

// MARK: - Ứng dụng

/// ⌘= cũng phóng to (⌘+ cần Shift trên bàn phím Mỹ).
final class DashWindow: NSWindow {
    var onZoomIn: (() -> Void)?
    override func performKeyEquivalent(with e: NSEvent) -> Bool {
        if e.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, e.charactersIgnoringModifiers == "=" {
            onZoomIn?(); return true
        }
        return super.performKeyEquivalent(with: e)
    }
}

final class AppController: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    enum Phase { case waiting, loading, loaded }

    var window: NSWindow!
    var webView: WKWebView!
    var placeholder: NSView!
    var phase = Phase.waiting
    var timer: Timer?
    var downloads = Set<WKDownload>()
    var loadTimeout: TimeInterval = 15
    var loadWatchdog: Timer?
    var onLoadStart: (() -> Void)?   // chỉ để tự kiểm

    func applicationDidFinishLaunching(_ n: Notification) {
        NSApp.mainMenu = buildMenu()
        setup(show: true, pasteboard: .general)
    }

    func setup(show: Bool, pasteboard: NSPasteboard) {
        webView = makeWebView(pasteboard: pasteboard)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isHidden = true

        let content = NSView()
        placeholder = makePlaceholder()
        for v in [placeholder!, webView!] {
            v.frame = content.bounds
            v.autoresizingMask = [.width, .height]
            content.addSubview(v)
        }

        let dw = DashWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900),
                            styleMask: [.titled, .closable, .miniaturizable, .resizable],
                            backing: .buffered, defer: false)
        dw.onZoomIn = { [weak self] in self?.zoomIn(nil) }
        window = dw
        window.title = "AdsPower Auto"
        window.contentView = content
        window.contentMinSize = NSSize(width: 1100, height: 700)
        window.backgroundColor = .windowBackgroundColor
        window.isReleasedWhenClosed = false
        if show {
            if !window.setFrameAutosaveName("AdsPowerAutoMain") { window.center() }
            window.makeKeyAndOrderFront(nil)
        }

        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.tick() }
        tick()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    func makePlaceholder() -> NSView {
        let v = NSView()
        let spin = NSProgressIndicator()
        spin.style = .spinning
        spin.controlSize = .regular
        spin.startAnimation(nil)
        let label = NSTextField(labelWithString: "Đang chờ dashboard…")
        label.font = .systemFont(ofSize: 15)
        label.textColor = .secondaryLabelColor
        let stack = NSStackView(views: [spin, label])
        stack.orientation = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        v.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: v.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: v.centerYAnchor),
        ])
        return v
    }

    // MARK: Chờ / nạp lại

    func tick() {
        // Chỉ dò khi đang chờ; nạp xong thì dừng dò (lỗi trang sẽ đưa về chờ).
        guard phase == .waiting else { return }
        ping { [weak self] ok in
            guard let self, self.phase == .waiting, ok else { return }
            self.phase = .loading
            self.webView.load(URLRequest(url: dashboardURL))
            self.loadWatchdog?.invalidate()
            self.loadWatchdog = Timer.scheduledTimer(withTimeInterval: self.loadTimeout, repeats: false) { [weak self] _ in
                if self?.phase == .loading { self?.showWaiting() }
            }
            self.onLoadStart?()
        }
    }

    func showWaiting() {
        loadWatchdog?.invalidate()
        phase = .waiting
        webView.stopLoading()
        webView.isHidden = true
        placeholder.isHidden = false
    }

    func webView(_ w: WKWebView, didFinish nav: WKNavigation!) {
        loadWatchdog?.invalidate()
        phase = .loaded
        placeholder.isHidden = true
        webView.isHidden = false
        window.makeFirstResponder(webView)
    }
    func webView(_ w: WKWebView, didFail nav: WKNavigation!, withError e: Error) { failure(e) }
    func webView(_ w: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError e: Error) { failure(e) }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { showWaiting() }
    func failure(_ e: Error) {
        let ns = e as NSError
        let benign = ns.code == NSURLErrorCancelled || (ns.domain == "WebKitErrorDomain" && ns.code == 102)
        switch phase {
        case .waiting: return                      // do showWaiting tự hủy
        case .loaded where benign: return          // trang vẫn hiện (vd. vừa chuyển sang tải file)
        default: showWaiting()                     // đang nạp mà bị hủy/lỗi: thử lại
        }
    }

    // MARK: Chính sách điều hướng

    func webView(_ w: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download); return }
        let url = action.request.url
        if isAllowedURL(url) || isInternalURL(url) { decisionHandler(.allow); return }
        if action.targetFrame?.isMainFrame ?? true { openExternally(url) }
        decisionHandler(.cancel)
    }

    func webView(_ w: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !response.canShowMIMEType { decisionHandler(.download); return }
        if let http = response.response as? HTTPURLResponse,
           let cd = http.value(forHTTPHeaderField: "Content-Disposition"),
           cd.lowercased().hasPrefix("attachment") { decisionHandler(.download); return }
        decisionHandler(.allow)
    }

    func openExternally(_ url: URL?) {
        guard let url, let s = url.scheme?.lowercased(), ["http", "https"].contains(s) else { return }
        NSWorkspace.shared.open(url)
    }

    // target=_blank / window.open
    func webView(_ w: WKWebView, createWebViewWith conf: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if isAllowedURL(action.request.url) { w.load(action.request) } else { openExternally(action.request.url) }
        return nil
    }

    // MARK: Tải xuống

    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { adopt(d) }
    func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) { adopt(d) }
    func adopt(_ d: WKDownload) { d.delegate = self; downloads.insert(d) }

    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        var base = (name as NSString).lastPathComponent
        if base.isEmpty || base.hasPrefix(".") { base = "download" + base }
        let ext = (base as NSString).pathExtension
        let stem = (base as NSString).deletingPathExtension
        var url = dir.appendingPathComponent(base)
        var i = 1
        while FileManager.default.fileExists(atPath: url.path) {
            url = dir.appendingPathComponent(ext.isEmpty ? "\(stem) (\(i))" : "\(stem) (\(i)).\(ext)")
            i += 1
        }
        completionHandler(url)
    }
    func downloadDidFinish(_ d: WKDownload) {
        downloads.remove(d)
        NSApp.requestUserAttention(.informationalRequest)
    }
    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) {
        downloads.remove(d)
    }

    // MARK: Hộp thoại JS và chọn file

    func present(_ alert: NSAlert, _ done: @escaping (NSApplication.ModalResponse) -> Void) {
        if let win = window, win.isVisible { alert.beginSheetModal(for: win, completionHandler: done) }
        else { done(alert.runModal()) }
    }

    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String,
                 initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "Đồng ý")
        present(a) { _ in completionHandler() }
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String,
                 initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = m
        a.addButton(withTitle: "Đồng ý"); a.addButton(withTitle: "Hủy")
        present(a) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText: String?,
                 initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = p
        a.addButton(withTitle: "Đồng ý"); a.addButton(withTitle: "Hủy")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        a.accessoryView = field
        a.window.initialFirstResponder = field
        present(a) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    func webView(_ w: WKWebView, runOpenPanelWith params: WKOpenPanelParameters,
                 initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = params.allowsMultipleSelection
        p.canChooseDirectories = params.allowsDirectories
        p.canChooseFiles = true
        p.begin { completionHandler($0 == .OK ? p.urls : nil) }
    }

    // MARK: Menu

    @objc func reloadPage(_ s: Any?) {
        if phase == .loaded { webView.reload() } else { tick() }
    }
    @objc func zoomIn(_ s: Any?) { webView.pageZoom = min(3.0, webView.pageZoom + 0.1) }
    @objc func zoomOut(_ s: Any?) { webView.pageZoom = max(0.5, webView.pageZoom - 0.1) }
    @objc func zoomReset(_ s: Any?) { webView.pageZoom = 1.0 }

    func buildMenu() -> NSMenu {
        let main = NSMenu()
        func add(_ title: String, _ build: (NSMenu) -> Void) -> NSMenu {
            let item = NSMenuItem(); main.addItem(item)
            let m = NSMenu(title: title); item.submenu = m; build(m); return m
        }
        func entry(_ m: NSMenu, _ t: String, _ sel: Selector?, _ key: String = "",
                   _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) {
            let i = m.addItem(withTitle: t, action: sel, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            if let target { i.target = target }
        }
        let app = "AdsPower Auto"
        _ = add(app) { m in
            entry(m, "Giới thiệu \(app)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
            m.addItem(.separator())
            entry(m, "Ẩn \(app)", #selector(NSApplication.hide(_:)), "h")
            entry(m, "Ẩn các app khác", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
            entry(m, "Hiện tất cả", #selector(NSApplication.unhideAllApplications(_:)))
            m.addItem(.separator())
            entry(m, "Thoát \(app)", #selector(NSApplication.terminate(_:)), "q")
        }
        _ = add("Chỉnh sửa") { m in
            entry(m, "Hoàn tác", Selector(("undo:")), "z")
            entry(m, "Làm lại", Selector(("redo:")), "z", [.command, .shift])
            m.addItem(.separator())
            entry(m, "Cắt", #selector(NSText.cut(_:)), "x")
            entry(m, "Sao chép", #selector(NSText.copy(_:)), "c")
            entry(m, "Dán", #selector(NSText.paste(_:)), "v")
            entry(m, "Chọn tất cả", #selector(NSText.selectAll(_:)), "a")
        }
        _ = add("Xem") { m in
            entry(m, "Tải lại", #selector(reloadPage(_:)), "r", target: self)
            m.addItem(.separator())
            entry(m, "Cỡ thật", #selector(zoomReset(_:)), "0", target: self)
            entry(m, "Phóng to", #selector(zoomIn(_:)), "+", target: self)
            entry(m, "Thu nhỏ", #selector(zoomOut(_:)), "-", target: self)
            m.addItem(.separator())
            entry(m, "Toàn màn hình", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
        }
        let win = add("Cửa sổ") { m in
            entry(m, "Đóng cửa sổ", #selector(NSWindow.performClose(_:)), "w")
            entry(m, "Thu nhỏ", #selector(NSWindow.performMiniaturize(_:)), "m")
            entry(m, "Phóng", #selector(NSWindow.performZoom(_:)))
        }
        NSApp.windowsMenu = win
        return main
    }
}

// MARK: - Tự kiểm tra (--selftest)

final class SelfTest: NSObject, NSApplicationDelegate {
    let c = AppController()
    let pb = NSPasteboard(name: NSPasteboard.Name("org.adspower-auto.selftest.\(UUID().uuidString)"))
    var failed = false

    func line(_ ok: Bool, _ msg: String) {
        print("\(ok ? "PASS" : "FAIL") \(msg)")
        fflush(stdout)
        if !ok { failed = true }
    }
    func finish() -> Never {
        pb.releaseGlobally()
        print(failed ? "RESULT FAIL" : "RESULT PASS"); fflush(stdout)
        exit(failed ? 1 : 0)
    }
    func until(_ secs: Double, _ cond: @escaping () -> Bool, _ then: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(secs)
        func poll() {
            if cond() { then(true) }
            else if Date() > end { then(false) }
            else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { poll() } }
        }
        poll()
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        line(isAllowedURL(URL(string: "http://127.0.0.1:8790/x")) && isAllowedURL(URL(string: "http://localhost:8790/")), "policy: local allowed")
        line(!isAllowedURL(URL(string: "https://example.com/")) && !isAllowedURL(URL(string: "http://127.0.0.1:8791/"))
             && !isAllowedURL(URL(string: "http://evil.com:8790/")), "policy: others blocked")
        line(isInternalURL(URL(string: "blob:http://127.0.0.1:8790/abc")) && !isInternalURL(URL(string: "blob:https://evil.com/abc")),
             "policy: blob only from own origin")
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [self] in line(false, "timeout"); finish() }
        c.setup(show: false, pasteboard: pb)
        c.loadTimeout = 4
        until(20, { self.c.phase == .loaded }) { ok in
            self.line(ok, "loaded")
            self.c.webView.evaluateJavaScript("document.title") { r, _ in
                let t = r as? String ?? ""
                self.line(t.contains("AdsPower Dashboard"), "title: \(t)")
                self.clipboardTest()
            }
        }
    }

    func clipboardTest() {
        let w = c.webView!
        w.evaluateJavaScript("typeof navigator.clipboard") { [self] r, _ in
            line((r as? String) == "object", "navigator.clipboard: \(r as? String ?? "?")")
            w.callAsyncJavaScript("await navigator.clipboard.writeText('selftest-ok'); return 'done'",
                                  arguments: [:], in: nil, in: .page) { [self] res in
                var ok = false
                if case .success = res { ok = true }
                line(ok, "writeText resolved")
                line(pb.string(forType: .string) == "selftest-ok", "private pasteboard got text")
                w.callAsyncJavaScript("try { await navigator.clipboard.writeText('x'.repeat(1000001)); return 'resolved' } catch (e) { return 'rejected' }",
                                      arguments: [:], in: nil, in: .page) { [self] res in
                    var v = "?"
                    if case .success(let any) = res { v = any as? String ?? "?" }
                    line(v == "rejected", "refused copy rejects: \(v)")
                    line(pb.string(forType: .string) == "selftest-ok", "refused copy left pasteboard unchanged")
                    cancelTest()
                }
            }
        }
    }

    func cancelTest() {
        c.onLoadStart = { [self] in c.onLoadStart = nil; c.webView.stopLoading() }
        c.showWaiting()
        until(20, { self.c.phase == .loaded }) { ok in
            self.line(ok, "cancelled load recovers to loaded")
            self.line(pingSessionsCreated == 1, "one URLSession reused: \(pingSessionsCreated)")
            self.finish()
        }
    }
}

// MARK: - Khởi động

let app = NSApplication.shared
if CommandLine.arguments.contains("--selftest") {
    app.setActivationPolicy(.prohibited)
    let t = SelfTest()
    app.delegate = t
    app.run()
} else {
    app.setActivationPolicy(.regular)
    let c = AppController()
    app.delegate = c
    app.run()
}
