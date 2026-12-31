#if TOUR
import AppKit
import RevZeroCore
import SwiftUI

/// Goes through the screens for `scripts/photograph-mac.sh`, which reads what is printed here. It says when a screen is at
/// rest, and draws each window itself too, because a Mac may not let a script see its screen.
enum Tour {
    static func go(through app: AppModel) async {
        NSApp.activate(ignoringOtherApps: true)
        if let screen = NSScreen.main { NSApp.windows.first?.setFrame(screen.visibleFrame, display: true) }
        await rest(4)
        let tried = UserDefaults.standard.string(forKey: "try") ?? "waits"
        guard let example = Example.with(id: "gearbox") ?? Example.all.first else { return }
        try? await app.open(example)
        await rest(6)
        app.perform(.parts)
        await rest(2)
        func split(in view: NSView?) -> [String] {
            guard let view else { return [] }
            if let found = view as? NSSplitView { return [found.arrangedSubviews.map { "\($0.frame.minX)+\($0.frame.width)" }.joined(separator: " ")] + view.subviews.flatMap { split(in: $0) } }
            return view.subviews.flatMap { split(in: $0) }
        }
        if let window = NSApp.windows.first(where: \.isVisible) {
            let usual = window.frame
            func go(_ width: Double) async {
                say("trying \(width)")
                window.setFrame(NSRect(origin: usual.origin, size: CGSize(width: width, height: usual.height)), display: true, animate: tried == "moving")
                await rest(1)
                say("stood \(width): \(window.frame.width), list \(app.isListShown), least \(window.minSize.width) \(window.contentMinSize.width), \(split(in: window.contentView).joined(separator: " | "))")
            }
            func at(_ words: String) { say("stood \(words): \(window.frame.width), least \(window.minSize.width), list \(app.isListShown), \(split(in: window.contentView).joined(separator: " | "))") }
            if tried == "forced" { for width in stride(from: 1_000.0, through: 720, by: -20) { await go(width) } }
            if tried == "opens" { app.panel = nil; await rest(2); await go(720); app.perform(.parts); await rest(2); at("panel opened"); await show("opens"); return say("tour-end") }
            if tried == "lists" { app.showsProjects = false; await rest(2); await go(720); app.perform(.list); await rest(2); at("list opened"); await show("lists"); return say("tour-end") }
            for width in stride(from: 1_280.0, through: 1_000, by: -40) { await go(width) }
            await show("\(tried)-both")
            app.perform(.parts)
            await rest(2)
            at("panel closed")
            await go(720)
            await show("\(tried)-list")
            app.perform(.parts)
            await rest(2)
            at("panel opened")
            await show("\(tried)-grown")
            app.perform(.list)
            await rest(2)
            at("list closed")
            await go(720)
            await show("\(tried)-panel")
            app.perform(.list)
            await rest(2)
            at("list opened")
            app.perform(.conversation)
            await rest(2)
            at("conversation")
            for act in [Act.projects, .examples, .artifacts, .newProject] {
                await go(1_280)
                app.perform(act)
                await rest(2)
                at(act.title)
                await go(1_000)
                await go(720)
                for width in stride(from: 1_020.0, through: 720, by: -60) { await go(width) }
                app.perform(.list)
                await rest(1)
                await go(720)
                app.perform(.list)
                await rest(1)
                at("list again")
                await show("\(tried)-\(act.title.lowercased().replacing(" ", with: "-"))")
            }
        }
        say("tour-end")
        if !tried.isEmpty { return }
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
        // The narrowest window, where the list waits while a panel is open, and comes back in its place when it is asked for.
        if let window = NSApp.windows.first(where: \.isVisible) {
            let usual = window.frame
            window.setFrame(NSRect(origin: usual.origin, size: CGSize(width: 720, height: usual.height)), display: true)
            await rest(2)
            await show("narrow-panel")
            app.perform(.list)
            await rest(2)
            await show("narrow-list")
            app.perform(.parts)
            await rest(1)
            window.setFrame(usual, display: true)
            await rest(1)
        }
        await paste(in: app)
        app.perform(.history)
        for act in [Act.model, .kernel, .team] {
            app.perform(act)
            await rest(2)
            await show(act.title.lowercased())
        }
        await showMarks(in: app)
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
        for page in [SettingsPage.account, .models, .appearance] {
            app.settingsPage = page
            if page == .account { app.perform(.settings) }
            await rest(2)
            await show("settings-\(page.rawValue)")
        }
        say("tour-end")
    }

    /// Every mark before a line of words, in a window of its own: nobody works for the tour, so its conversation has none.
    private static func showMarks(in app: AppModel) async {
        var log = WorkLog(start: .now)
        for (words, end) in [("Checked the model", StepEnd.failed("It took too long.")), ("Read the project memory", .done), ("Read the model", .done)] {
            log.begin(words, call: words)
            log.finish(call: words, as: words, end)
        }
        let tasks = [
            SessionTask(title: "Read the project", state: .done),
            SessionTask(title: "Fix the shared dimensions and the fits of all the parts", state: .doing),
            SessionTask(title: "Measure the clearances", state: .open),
        ]
        let rows = VStack(spacing: Theme.gap) {
            TasksCard(tasks: tasks, isMoving: true)
            TasksCard(tasks: tasks)
            LiveWork(log: log) { ActivityRow(activity: Activity(words: "Thinking", start: .now)) }
        }
        .surface(.talk)
        .padding(Theme.pad)
        .frame(width: 380)
        // The window is as high as its rows, also where the words take two lines.
        .fixedSize(horizontal: false, vertical: true)
        .background(Theme.canvas)
        .environment(app)
        let window = NSWindow(contentViewController: NSHostingController(rootView: rows))
        window.isReleasedWhenClosed = false
        window.orderFront(nil)
        await rest(2)
        await show("marks")
        window.close()
    }

    /// A picture from the clipboard goes with the request, whether its field has the cursor or not.
    private static func paste(in app: AppModel) async {
        guard let window = NSApp.keyWindow ?? NSApp.windows.first(where: \.isVisible), let picture = NSImage(systemSymbolName: "cube", accessibilityDescription: nil)?.tiffRepresentation else {
            return say("tour-problem no window to paste in")
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(picture, forType: .tiff)
        window.makeFirstResponder(nil)
        for count in 1 ... 2 {
            if count == 2, let field = window.contentView.flatMap(field) { window.makeFirstResponder(field) }
            await rest(1)
            let isWriting = window.firstResponder is NSTextView
            for type in [NSEvent.EventType.keyDown, .keyUp] {
                NSEvent.keyEvent(
                    with: type, location: .zero, modifierFlags: .command, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, characters: "v", charactersIgnoringModifiers: "v", isARepeat: false, keyCode: 9
                ).map { NSApp.postEvent($0, atStart: false) }
            }
            await rest(2)
            let found = app.agent.draft.pictures.count
            say(found == count && isWriting == (count == 2) ? "tour-pasted \(found)" : "tour-problem pasted \(count), found \(found), writing \(isWriting)")
        }
        await show("pasted")
        app.agent.draft.pictures = []
        window.makeFirstResponder(nil)
        await rest(1)
    }

    private static func field(in view: NSView) -> NSTextField? {
        if let field = view as? NSTextField, field.isEditable, !(field is NSSearchField) { return field }
        return view.subviews.lazy.compactMap(field).first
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

    private static func rest(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private static func say(_ words: String) {
        print(words) // lint: allow read by CI
        fflush(stdout)
    }
}
#endif
