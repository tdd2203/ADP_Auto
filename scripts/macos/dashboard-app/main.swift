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

// MARK: - Ngôn ngữ của menu và hộp thoại
// Theo ngôn ngữ chọn trên dashboard (chủ dự án 2026-12-08: «dịch luôn menu của app macOS»): trang báo <html lang>,
// app nhớ lần cuối cho lúc chưa nạp được trang. Chưa có gì thì English, như dashboard.

let uiWords: [String: [String: String]] = [
    "about": ["vi": "Giới thiệu %@", "en": "About %@", "zh": "关于 %@"],
    "hide": ["vi": "Ẩn %@", "en": "Hide %@", "zh": "隐藏 %@"],
    "hideOthers": ["vi": "Ẩn các app khác", "en": "Hide Others", "zh": "隐藏其他"],
    "showAll": ["vi": "Hiện tất cả", "en": "Show All", "zh": "全部显示"],
    "quit": ["vi": "Thoát %@", "en": "Quit %@", "zh": "退出 %@"],
    "edit": ["vi": "Chỉnh sửa", "en": "Edit", "zh": "编辑"],
    "undo": ["vi": "Hoàn tác", "en": "Undo", "zh": "撤销"],
    "redo": ["vi": "Làm lại", "en": "Redo", "zh": "重做"],
    "cut": ["vi": "Cắt", "en": "Cut", "zh": "剪切"],
    "copy": ["vi": "Sao chép", "en": "Copy", "zh": "拷贝"],
    "paste": ["vi": "Dán", "en": "Paste", "zh": "粘贴"],
    "selectAll": ["vi": "Chọn tất cả", "en": "Select All", "zh": "全选"],
    "view": ["vi": "Xem", "en": "View", "zh": "显示"],
    "reload": ["vi": "Tải lại", "en": "Reload", "zh": "重新载入"],
    "window": ["vi": "Cửa sổ", "en": "Window", "zh": "窗口"],
    "close": ["vi": "Đóng cửa sổ", "en": "Close Window", "zh": "关闭窗口"],
    "minimize": ["vi": "Thu nhỏ", "en": "Minimize", "zh": "最小化"],
    "zoom": ["vi": "Phóng", "en": "Zoom", "zh": "缩放"],
    "ok": ["vi": "Đồng ý", "en": "OK", "zh": "好"],
    "cancel": ["vi": "Hủy", "en": "Cancel", "zh": "取消"],
    "waiting": ["vi": "Đang chờ dashboard…", "en": "Waiting for the dashboard…", "zh": "正在等待 dashboard…"],
]

/// vi / en / zh từ một giá trị lang bất kỳ; lạ thì English.
func langCode(_ v: String?) -> String {
    let s = (v ?? "").lowercased()
    return s.hasPrefix("zh") ? "zh" : s.hasPrefix("vi") ? "vi" : "en"
}
let langKey = "uiLang"
var uiLang = langCode(UserDefaults.standard.string(forKey: langKey))
func word(_ k: String, _ arg: String = "") -> String {
    (uiWords[k]?[uiLang] ?? uiWords[k]?["en"] ?? k).replacingOccurrences(of: "%@", with: arg)
}

/// Trang báo <html lang> mỗi lần nó đổi; chỉ nhận từ khung chính của dashboard.
final class LangBridge: NSObject, WKScriptMessageHandler {
    let onChange: (String) -> Void
    init(_ onChange: @escaping (String) -> Void) { self.onChange = onChange }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "lang", message.frameInfo.isMainFrame, isAllowedURL(message.frameInfo.request.url),
              let v = message.body as? String, v.count <= 16 else { return }
        onChange(langCode(v))
    }
}

let langShim = """
(function () {
  try {
    var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.lang;
    if (!h) return;
    var last = null;
    var send = function () {
      var l = document.documentElement && document.documentElement.lang;
      if (l && l !== last) { last = l; h.postMessage(String(l)); }
    };
    var watch = function () {
      send();
      new MutationObserver(send).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    };
    if (document.documentElement) watch(); else document.addEventListener('DOMContentLoaded', watch);
  } catch (e) {}
})();
"""

func makeWebView(pasteboard: NSPasteboard, onLang: @escaping (String) -> Void = { _ in }) -> WKWebView {
    let conf = WKWebViewConfiguration()
    conf.userContentController.addScriptMessageHandler(ClipboardBridge(pasteboard: pasteboard), contentWorld: .page, name: "copy")
    conf.userContentController.addUserScript(
        WKUserScript(source: clipboardShim, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    conf.userContentController.add(LangBridge(onLang), contentWorld: .page, name: "lang")
    conf.userContentController.addUserScript(
        WKUserScript(source: langShim, injectionTime: .atDocumentStart, forMainFrameOnly: true))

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
/// Cửa sổ luôn 16:10 (chủ dự án chọn «Khoá tỉ lệ khung cửa sổ»); trang tự dàn theo bề ngang, không phóng/thu.
let firstContent = NSSize(width: 1600, height: 1000)
let minContent = NSSize(width: 1280, height: 800)

/// Cỡ 16:10 lớn nhất nằm trong `avail`.
func fitContent(_ avail: NSSize) -> NSSize {
    let w = floor(min(avail.width, avail.height * firstContent.width / firstContent.height))
    return NSSize(width: w, height: floor(w * firstContent.height / firstContent.width))
}

final class AppController: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    enum Phase { case waiting, loading, loaded }

    var window: NSWindow!
    var webView: WKWebView!
    var placeholder: NSView!
    var waitingLabel: NSTextField?
    var ownsMenu = false
    var phase = Phase.waiting
    var timer: Timer?
    var downloads = Set<WKDownload>()
    var loadTimeout: TimeInterval = 15
    var loadWatchdog: Timer?
    var onLoadStart: (() -> Void)?   // chỉ để tự kiểm
    var dragTest = false             // --drag-test: đo lúc đổi cỡ liên tục rồi thoát
    var logSize = false              // --log-size
    var logTimer: Timer?
    var worstRatio: CGFloat = 0

    func applicationDidFinishLaunching(_ n: Notification) {
        ownsMenu = true
        NSApp.mainMenu = buildMenu()
        setup(show: true, pasteboard: .general)
    }

    func setup(show: Bool, pasteboard: NSPasteboard) {
        webView = makeWebView(pasteboard: pasteboard) { [weak self] code in self?.applyLang(code) }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isHidden = true
        webView.allowsMagnification = false

        let content = NSView()
        placeholder = makePlaceholder()
        for v in [placeholder!, webView!] {
            v.frame = content.bounds
            v.autoresizingMask = [.width, .height]
            content.addSubview(v)
        }

        window = NSWindow(contentRect: NSRect(origin: .zero, size: firstContent),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "AdsPower Auto"
        window.contentView = content
        window.backgroundColor = .windowBackgroundColor
        window.isReleasedWhenClosed = false
        window.contentAspectRatio = firstContent
        window.collectionBehavior = [.fullScreenNone]   // toàn màn hình sẽ phá tỉ lệ
        window.delegate = self
        // Màn nhỏ hơn cỡ tối thiểu thì lấy theo màn.
        let room = (window.screen ?? NSScreen.main)?.visibleFrame.size ?? firstContent
        let biggest = fitContent(NSSize(width: room.width, height: room.height - window.frameRect(forContentRect: .zero).height))
        window.contentMinSize = biggest.width < minContent.width ? biggest : minContent
        if show {
            if !window.setFrameUsingName("AdsPowerAutoWindow") {
                window.setContentSize(biggest.width < firstContent.width ? biggest : firstContent)
                window.center()
            }
            keepRatio()
            window.setFrameAutosaveName("AdsPowerAutoWindow")
            window.makeKeyAndOrderFront(nil)
        }

        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.tick() }
        tick()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    // MARK: Tỉ lệ cửa sổ

    var contentSize: NSSize { window.contentRect(forFrameRect: window.frame).size }
    var offRatio: CGFloat { abs(contentSize.width * firstContent.height / firstContent.width - contentSize.height) }

    /// Khung nhớ từ trước, hay xếp cửa sổ của macOS, có thể lệch 16:10 hoặc nhỏ quá: đưa về đúng.
    func keepRatio() {
        let now = contentSize
        if offRatio <= 1.5 && now.width >= window.contentMinSize.width { return }
        let fit = fitContent(NSSize(width: max(now.width, window.contentMinSize.width), height: max(now.height, window.contentMinSize.height)))
        window.setContentSize(fit)
    }

    func windowDidResize(_ n: Notification) {
        if window.inLiveResize { worstRatio = max(worstRatio, offRatio); return }
        DispatchQueue.main.async { [weak self] in self?.keepRatio(); self?.logSizeSoon() }
    }

    func windowWillStartLiveResize(_ n: Notification) { worstRatio = 0 }

    func windowDidEndLiveResize(_ n: Notification) {
        if logSize { print("LIVE drag: worst ratio error \(worstRatio)px"); fflush(stdout) }
        keepRatio()
        logSizeSoon()
    }

    func windowWillUseStandardFrame(_ w: NSWindow, defaultFrame: NSRect) -> NSRect {
        let chrome = w.frameRect(forContentRect: .zero).height
        let size = fitContent(NSSize(width: defaultFrame.width, height: defaultFrame.height - chrome))
        return NSRect(x: defaultFrame.midX - size.width / 2, y: defaultFrame.maxY - size.height - chrome,
                      width: size.width, height: size.height + chrome)
    }

    /// --log-size: in cỡ cửa sổ và số đo của trang sau mỗi lần đổi.
    func logSizeSoon() {
        guard logSize else { return }
        logTimer?.invalidate()
        logTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: false) { [weak self] _ in
            guard let self else { return }
            self.measure { v in
                print("SIZE content \(Int(self.contentSize.width))x\(Int(self.contentSize.height)) ratio error \(self.offRatio)px, inner client scroll zoom = \(v)")
                fflush(stdout)
            }
        }
    }

    // MARK: Đo khi đổi cỡ (--drag-test)

    func resize(_ width: CGFloat) {
        window.setContentSize(NSSize(width: floor(width), height: floor(floor(width) * 0.625)))
        window.displayIfNeeded()
    }

    /// 180 bước, 16ms một bước, 1280↔2400. Trang đếm khung hình và số lần resize.
    func dragRun(_ done: @escaping () -> Void) {
        resize(1840)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [self] in
            webView.evaluateJavaScript("window.__m = { n: 0, f: 0, slow: 0, gap: 0, last: 0, on: true }; window.__mf = function () { window.__m.n++ }; addEventListener('resize', window.__mf); (function tick(t) { var m = window.__m; if (!m.on) return; if (t) { if (m.last) { var d = t - m.last; m.f++; if (d > 34) m.slow++; m.gap = Math.max(m.gap, d) } m.last = t } requestAnimationFrame(tick) })()", completionHandler: nil)
            let start = Date()
            var i = 0, last = Date(), worst = 0.0
            Timer.scheduledTimer(withTimeInterval: 0.016, repeats: true) { [self] t in
                worst = max(worst, Date().timeIntervalSince(last)); last = Date()
                if i < 180 {
                    resize(1840 - 560 * CGFloat(sin(Double(i + 1) / 180 * 2 * Double.pi)))
                    i += 1
                    return
                }
                t.invalidate()
                let took = Date().timeIntervalSince(start)
                webView.evaluateJavaScript("(function () { var m = window.__m; m.on = false; removeEventListener('resize', window.__mf); return 'page resize events ' + m.n + ', frames ' + m.f + ', frames over 34ms ' + m.slow + ', longest ' + Math.round(m.gap) + 'ms' })()") { r, _ in
                    print(String(format: "DRAG: 180 steps in %.2fs, longest app step %.0fms, ", took, worst * 1000) + (r as? String ?? "?"))
                    fflush(stdout)
                    done()
                }
            }
        }
    }

    /// --frame: viền tím quanh trang (để chụp cửa sổ từ ngoài kiểm mép nội dung), in số cửa sổ.
    func showFrame() {
        webView.evaluateJavaScript("(function () { var d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;border:6px solid #ff00ff;pointer-events:none;z-index:2147483647'; document.documentElement.appendChild(d) })()", completionHandler: nil)
        print("WINDOW \(window.windowNumber)"); fflush(stdout)
    }

    /// Đặt từng cỡ, chờ, in số đo của trang.
    func holdRun(_ widths: [CGFloat], _ done: @escaping () -> Void) {
        guard let w = widths.first else { done(); return }
        resize(w)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [self] in
            measure { v in
                print("HELD \(Int(w)): inner client scroll zoom = \(v)"); fflush(stdout)
                self.holdRun(Array(widths.dropFirst()), done)
            }
        }
    }

    func measure(_ done: @escaping (String) -> Void) {
        webView.evaluateJavaScript("innerWidth + ' ' + document.documentElement.clientWidth + ' ' + document.documentElement.scrollWidth") { [self] r, _ in
            done("\(r as? String ?? "?") \(webView.pageZoom)")
        }
    }

    /// Dashboard đổi ngôn ngữ: menu, chữ chờ và hộp thoại sau đó theo nó; nhớ cho lần mở sau.
    func applyLang(_ code: String) {
        guard code != uiLang else { return }
        uiLang = code
        UserDefaults.standard.set(code, forKey: langKey)
        if ownsMenu { NSApp.mainMenu = buildMenu() }
        waitingLabel?.stringValue = word("waiting")
    }

    func makePlaceholder() -> NSView {
        let v = NSView()
        let spin = NSProgressIndicator()
        spin.style = .spinning
        spin.controlSize = .regular
        spin.startAnimation(nil)
        let label = NSTextField(labelWithString: word("waiting"))
        waitingLabel = label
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
        if dragTest {
            dragTest = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [self] in
                if CommandLine.arguments.contains("--frame") { showFrame() }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                    self.dragRun { self.dragRun { self.holdRun([1280, 2400, 1600]) { NSApp.terminate(nil) } } }
                }
            }
        }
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
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: word("ok"))
        present(a) { _ in completionHandler() }
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String,
                 initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = m
        a.addButton(withTitle: word("ok")); a.addButton(withTitle: word("cancel"))
        present(a) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText: String?,
                 initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = p
        a.addButton(withTitle: word("ok")); a.addButton(withTitle: word("cancel"))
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
            entry(m, word("about", app), #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
            m.addItem(.separator())
            entry(m, word("hide", app), #selector(NSApplication.hide(_:)), "h")
            entry(m, word("hideOthers"), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
            entry(m, word("showAll"), #selector(NSApplication.unhideAllApplications(_:)))
            m.addItem(.separator())
            entry(m, word("quit", app), #selector(NSApplication.terminate(_:)), "q")
        }
        _ = add(word("edit")) { m in
            entry(m, word("undo"), Selector(("undo:")), "z")
            entry(m, word("redo"), Selector(("redo:")), "z", [.command, .shift])
            m.addItem(.separator())
            entry(m, word("cut"), #selector(NSText.cut(_:)), "x")
            entry(m, word("copy"), #selector(NSText.copy(_:)), "c")
            entry(m, word("paste"), #selector(NSText.paste(_:)), "v")
            entry(m, word("selectAll"), #selector(NSText.selectAll(_:)), "a")
        }
        _ = add(word("view")) { m in
            entry(m, word("reload"), #selector(reloadPage(_:)), "r", target: self)
            m.addItem(.separator())
        }
        let win = add(word("window")) { m in
            entry(m, word("close"), #selector(NSWindow.performClose(_:)), "w")
            entry(m, word("minimize"), #selector(NSWindow.performMiniaturize(_:)), "m")
            entry(m, word("zoom"), #selector(NSWindow.performZoom(_:)))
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
        DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [self] in line(false, "timeout"); finish() }
        c.setup(show: false, pasteboard: pb)
        c.loadTimeout = 4
        let w = c.window!
        // Trang ở cửa sổ chưa hiện thì không vẽ khung nào (rAF đứng), cột bảng giữ số của cỡ trước và đo ra «tràn ngang» giả.
        // Nên hiện cửa sổ thật nhưng trong suốt, không nhận chuột: trang vẽ như khi dùng, người dùng không thấy gì.
        w.alphaValue = 0.01
        w.ignoresMouseEvents = true
        w.level = .floating
        w.center()
        w.orderFrontRegardless()
        line(w.styleMask.contains(.resizable) && w.contentAspectRatio == firstContent && !c.webView.allowsMagnification
             && w.contentMinSize == minContent, "window: resizable, 16:10, min \(w.contentMinSize)")
        line(fitContent(NSSize(width: 3840, height: 2098)) == NSSize(width: 3356, height: 2097), "fit 16:10 inside a screen")
        until(20, { self.c.phase == .loaded }) { ok in
            self.line(ok, "loaded")
            self.c.webView.evaluateJavaScript("document.title") { r, _ in
                let t = r as? String ?? ""
                self.line(t.contains("AdsPower Dashboard"), "title: \(t)")
                self.langTest()
            }
        }
    }

    /// Menu và hộp thoại theo ngôn ngữ của trang: app nhận <html lang> qua cầu "lang" (đổi tại chỗ rồi trả lại).
    func langTest() {
        let w = c.webView!
        w.evaluateJavaScript("document.documentElement.lang") { [self] r, _ in
            let page = langCode(r as? String)
            until(3, { uiLang == page }) { [self] ok in
                line(ok, "lang follows page: page \(page), app \(uiLang), ok = \(word("ok"))")
                let other = page == "zh" ? "vi" : "zh"
                w.evaluateJavaScript("document.documentElement.lang = '\(other)'") { [self] _, _ in
                    until(3, { uiLang == other }) { [self] ok in
                        line(ok, "lang switch reaches app: \(other) → \(word("reload"))")
                        w.evaluateJavaScript("document.documentElement.lang = '\(page == "zh" ? "zh-CN" : page)'") { [self] _, _ in
                            until(3, { uiLang == page }) { [self] ok in line(ok, "lang back: \(uiLang)"); sizeTest() }
                        }
                    }
                }
            }
        }
    }

    /// Đổi cỡ thì trang rộng đúng bằng cửa sổ, zoom luôn 1 và không tràn ngang — cả vi, en, zh.
    /// Đổi ngôn ngữ bằng I18N.set (không lưu cài đặt) rồi trả lại. Đi 1600 → 1280 → … → 1280 để bắt cả lúc thu hẹp.
    func sizeTest() {
        let w = c.webView!
        let drawn = "!document.querySelector('#rows .skeleton, #rows .sk-tr')"
        var ready = false
        func check() { w.evaluateJavaScript(drawn) { r, _ in ready = r as? Bool ?? false } }
        until(15, { check(); return ready }) { [self] ok in
            line(ok, "profile list drawn")
            w.evaluateJavaScript("document.visibilityState") { [self] r, _ in
                line(r as? String == "visible", "page is drawing: \(r as? String ?? "?") (hỏng nếu màn hình khóa hay tắt)")
            }
            w.evaluateJavaScript("I18N.lang") { [self] r, _ in
                let saved = r as? String ?? "en"
                let widths: [CGFloat] = [1280, 1600, 2400, 1280]
                sizeSteps(["vi", "en", "zh"].flatMap { l in widths.map { (l, $0) } }) { [self] in
                    c.window.setContentSize(firstContent)
                    w.evaluateJavaScript("I18N.set('\(saved)')") { [self] _, _ in clipboardTest() }
                }
            }
        }
    }

    /// Chờ trang dàn xong: đo lại mỗi 0,25s, tối đa 5s. Tràn thật thì hết 5s vẫn tràn. Dòng in kèm ngôn ngữ trang đang
    /// dùng, trang có đang vẽ không (hidden = cửa sổ bị che, số đo không tin được) và đã chờ bao lâu.
    func sizeSteps(_ steps: [(String, CGFloat)], _ done: @escaping () -> Void) {
        guard let (lang, width) = steps.first else { done(); return }
        c.webView.evaluateJavaScript("I18N.set('\(lang)')") { [self] _, _ in
            c.window.setContentSize(NSSize(width: width, height: width * 0.625))
            let start = Date()
            func poll() {
                c.measure { [self] v in
                    c.webView.evaluateJavaScript("I18N.lang + ' ' + document.visibilityState") { [self] r, _ in
                        let page = r as? String ?? "?"
                        let n = v.split(separator: " ").map { Double($0) ?? -1 }   // inner client scroll zoom
                        let got = c.contentSize.width   // cửa sổ trên màn bị màn hình chặn bề ngang: chỉ cỡ lớn nhất được phép hụt
                        let ok = page == "\(lang) visible" && n.count == 4 && n[0] == Double(got)
                            && (got == width || (width > 1600 && got > 1600)) && n[1] > 0 && n[2] >= 0 && n[2] <= n[1] && n[3] == 1
                        let waited = Date().timeIntervalSince(start)
                        if waited < 0.5 || (!ok && waited < 5) {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { poll() }
                            return
                        }
                        line(ok, "\(lang) width \(Int(width)): inner client scroll zoom = \(v), page \(page), \(String(format: "%.1f", waited))s")
                        sizeSteps(Array(steps.dropFirst()), done)
                    }
                }
            }
            poll()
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
    app.setActivationPolicy(.accessory)   // .prohibited không đưa được cửa sổ lên màn
    let t = SelfTest()
    app.delegate = t
    app.run()
} else {
    app.setActivationPolicy(.regular)
    // Bản trước đã ép thanh cuộn nổi cho riêng app: trả về theo cài đặt hệ thống.
    UserDefaults.standard.removeObject(forKey: "AppleShowScrollBars")
    let c = AppController()
    c.dragTest = CommandLine.arguments.contains("--drag-test")
    c.logSize = CommandLine.arguments.contains("--log-size")
    app.delegate = c
    app.run()
}
