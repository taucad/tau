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
        // The narrowest window, which grows once a panel is open beside the list.
        if let window = NSApp.windows.first(where: \.isVisible) {
            let usual = window.frame
            app.panel = nil
            await rest(1)
            let least = CGFloat(windowLeast(hasList: true, hasPanel: false))
            window.setFrame(NSRect(origin: usual.origin, size: CGSize(width: least, height: usual.height)), display: true)
            await rest(2)
            await show("narrow-list")
            app.perform(.parts)
            await rest(2)
            await show("narrow-both")
            if window.frame.width < CGFloat(windowLeast(hasList: true, hasPanel: true)) { say("tour-problem the window is only \(window.frame.width) wide with both columns") }
            window.setFrame(usual, display: true)
            await rest(1)
        }
        await paste(in: app)
        await leave(in: app)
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
        // One of them says something under its name.
        if let second = app.projects.dropFirst().first { await app.pause(second.id) }
        app.perform(.projects)
        await rest(3)
        await show("projects-many")
        // The text follows the width of the window. These may be wider than the screen of a Mac that builds.
        if let window = NSApp.windows.first(where: \.isVisible) {
            let usual = window.frame
            for (name, width) in [("projects-least", CGFloat(windowLeast(hasList: true, hasPanel: false))), ("projects-narrow", 800.0), ("projects-usual", 1_280), ("projects-wide", 1_900)] {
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
            TasksCard(tasks: tasks, standing: .open(status: .working))
            TasksCard(tasks: tasks, standing: .open(status: .idle))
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

    /// A click in the field goes on writing, and one outside the card ends it.
    private static func leave(in app: AppModel) async {
        guard let window = NSApp.keyWindow ?? NSApp.windows.first(where: \.isVisible), let page = window.contentView else {
            return say("tour-problem no window to click in")
        }
        app.perform(.write)
        await rest(1)
        guard window.firstResponder is NSTextView, let watch = watch(in: page) else { return say("tour-problem nobody writes, or nothing listens for a click") }
        let card = watch.convert(watch.bounds, to: nil)
        for (name, point, goesOn) in [
            ("inside", NSPoint(x: card.midX, y: card.maxY - 20), true), ("outside", NSPoint(x: page.bounds.maxX - 24, y: page.bounds.midY), false),
        ] {
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                NSEvent.mouseEvent(
                    with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0
                ).map { NSApp.postEvent($0, atStart: false) }
            }
            await rest(1)
            let isWriting = window.firstResponder is NSTextView
            say(isWriting == goesOn ? "tour-clicked \(name)" : "tour-problem clicked \(name), writing \(isWriting)")
        }
        await show("left")
    }

    private static func watch(in view: NSView) -> PressWatch.Watch? {
        if let watch = view as? PressWatch.Watch, watch.isOn { return watch }
        return view.subviews.lazy.compactMap(watch).first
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
