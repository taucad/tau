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
        await show("start")
        app.perform(.examples)
        await rest(3)
        await show("examples")
        // What a page looks like under the bar once it has moved.
        for view in NSApp.windows.compactMap(\.contentView) { scroll(in: view) }
        await rest(1)
        await show("examples-scrolled")
        do {
            guard let example = Example.with(id: "gearbox") ?? Example.all.first else { return }
            try await app.open(example)
        } catch {
            say("tour-problem \(error)")
        }
        await rest(12)
        await show("project")
        app.perform(.gravity)
        await rest(3)
        await show("gravity")
        app.document?.trial.stop()
        await rest(1)
        for act in [Act.parameters, .parts, .conversation, .history] {
            app.perform(act)
            await rest(2)
            await show(act.title.lowercased().replacing(" ", with: "-"))
        }
        app.perform(.parts)
        await rest(1)
        app.showsThings = true
        await rest(2)
        await show("real-things")
        app.showsThings = false
        await rest(1)
        app.perform(.history)
        for act in [Act.model, .kernel, .team] {
            app.perform(act)
            await rest(2)
            await show(act.title.lowercased())
        }
        app.perform(.projectSettings)
        await rest(2)
        await show("project-settings")
        app.projectInSettings = nil
        await rest(1)
        app.perform(.projects)
        await rest(3)
        await show("projects")
        // Enough projects for the list to go on beneath the account at its foot.
        for example in Example.all.prefix(12) { try? await app.open(example) }
        // One of them says something under its name.
        if let second = app.projects.dropFirst().first { await app.pause(second.id) }
        app.perform(.projects)
        await rest(3)
        await show("projects-many")
        // The text follows the width of the window. These may be wider than the screen of a Mac that builds.
        if let window = NSApp.windows.first(where: \.isVisible) {
            let usual = window.frame
            for (name, width) in [("projects-narrow", 800.0), ("projects-usual", 1_280), ("projects-wide", 1_900)] {
                window.setFrame(NSRect(origin: usual.origin, size: CGSize(width: width, height: usual.height)), display: true)
                await rest(2)
                await show(name)
            }
            window.setFrame(usual, display: true)
        }
        // How the list ends above the account.
        await rest(1)
        for view in NSApp.windows.compactMap(\.contentView) { scrollToEnd(in: view) }
        await rest(1)
        await show("projects-end")
        // What a search finds.
        app.asked = .findProject
        await rest(1)
        write("b")
        await rest(1)
        await show("projects-found")
        write("")
        for page in [SettingsPage.account, .models, .appearance] {
            app.settingsPage = page
            if page == .account { app.perform(.settings) }
            await rest(2)
            await show("settings-\(page.rawValue)")
        }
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

    /// In place of what the field with the cursor holds.
    private static func write(_ words: String) {
        guard let field = NSApp.keyWindow?.firstResponder as? NSTextView else { return say("tour-problem no field to write in") }
        field.insertText(words, replacementRange: NSRange(location: 0, length: field.string.utf16.count))
    }

    private static func rest(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private static func say(_ words: String) {
        print(words) // lint: allow read by CI
        fflush(stdout)
    }
}
#endif
