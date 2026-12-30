#if TOUR
import AppKit
import RevZeroCore

/// Goes through the screens for `scripts/photograph-mac.sh`, which reads what is printed here. It says when a screen is at
/// rest, and draws each window itself too, because a Mac may not let a script see its screen.
enum Tour {
    static func go(through app: AppModel) async {
        NSApp.activate(ignoringOtherApps: true)
        if let screen = NSScreen.main { NSApp.windows.first?.setFrame(screen.visibleFrame, display: true) }
        await rest(4)
        let way = UserDefaults.standard.integer(forKey: "way")
        if app.projects.count < 12 { for example in Example.all.prefix(14) { try? await app.open(example) } }
        if let second = app.projects.dropFirst().first, !second.isPaused { await app.pause(second.id) }
        app.perform(.projects)
        await rest(3)
        measure("top \(way)")
        await show("way-\(way)-top")
        for view in NSApp.windows.compactMap(\.contentView) { scrollToEnd(in: view) }
        await rest(1)
        measure("end \(way)")
        await show("way-\(way)-end")
        say("tour-end")
    }

    private static func show(_ name: String) async {
        for (place, window) in NSApp.windows.enumerated() where window.isVisible {
            guard let view = window.contentView?.superview, let picture = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
            view.cacheDisplay(in: view.bounds, to: picture)
            guard let data = picture.representation(using: .png, properties: [:]) else { continue }
            say("tour-drawn \(name)-\(place) \(data.base64EncodedString())")
        }
        say("tour \(name)")
        // For the script to take its own.
        await rest(4)
    }

    private static func scroll(in view: NSView) {
        if let list = view as? NSScrollView, let page = list.documentView, page.frame.height > list.frame.height + 200 {
            list.contentView.scroll(to: NSPoint(x: 0, y: list.contentView.bounds.minY + 160))
            list.reflectScrolledClipView(list.contentView)
        }
        for part in view.subviews { scroll(in: part) }
    }

    private static func scrollToEnd(in view: NSView) {
        if let list = view as? NSScrollView, let page = list.documentView {
            let (clip, insets) = (list.contentView, list.contentView.contentInsets)
            clip.scroll(to: NSPoint(x: clip.bounds.minX, y: max(-insets.top, page.frame.height + insets.bottom - clip.bounds.height)))
            list.reflectScrolledClipView(clip)
        }
        for part in view.subviews { scrollToEnd(in: part) }
    }

    private static func measure(_ name: String) {
        func go(_ view: NSView) {
            if let list = view as? NSScrollView, let page = list.documentView {
                let clip = list.contentView
                say("measured \(name) \(type(of: page)) list=\(list.frame) clip=\(clip.bounds) insets=\(clip.contentInsets) page=\(page.frame)")
                if let table = page as? NSTableView {
                    for row in [0, 1, 2, table.numberOfRows - 1] where row >= 0 { say("measured \(name) row \(row) \(table.convert(table.rect(ofRow: row), to: nil))") }
                }
            }
            for part in view.subviews { go(part) }
        }
        for view in NSApp.windows.compactMap(\.contentView) { go(view) }
    }

    private static func rest(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private static func say(_ words: String) {
        print(words) // lint: allow read by CI
        fflush(stdout)
    }
}
#endif
