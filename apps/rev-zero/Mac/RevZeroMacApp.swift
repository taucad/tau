import RevZeroCore
import SwiftUI

@main
struct RevZeroMacApp: App {
    @NSApplicationDelegateAdaptor(Quitting.self) private var leaving
    @State private var app = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        Window("Rev0", id: "main") {
            MacHome()
                .looksRight()
                .environment(app)
                .tint(Theme.accent)
                .preferredColorScheme(app.appearance.scheme)
                .frame(minWidth: 720, minHeight: 480)
                .task {
                    leaving.app = app
                    await app.start()
                    #if TOUR
                    if UserDefaults.standard.bool(forKey: "tour") { await Tour.go(through: app) }
                    #endif
                }
                .onOpenURL { app.links.open($0, in: app) }
                .task(id: app.account.isSignedIn) { await app.conversation.refresh() }
                .task(id: app.account.isSignedIn) { await app.syncAll() }
                .task(id: phase) { if phase == .active { await app.lookForNews() } }
                .onChange(of: app.models.isPrivate(app.content.pack, in: app.document?.about)) { if $1 { app.conversation.leave() } }
                .onReceive(NotificationCenter.default.publisher(for: ProcessInfo.thermalStateDidChangeNotification).receive(on: RunLoop.main)) { _ in
                    app.measurements.noteHeat()
                }
                .onChange(of: phase) {
                    guard phase == .active else { return }
                    app.measurements.resume()
                    Task { await app.credit.offerOpen() }
                    Task {
                        await app.content.refresh()
                        await app.models.refresh()
                        await app.deviceModels.refresh()
                        if !app.conversation.isOn { await app.conversation.refresh() }
                    }
                }
        }
        .defaultSize(width: 1_280, height: 820)
        .windowToolbarStyle(.unified)
        .commands { MacCommands(app: app) }

        Settings {
            MacSettings()
                .looksRight()
                .environment(app)
                .tint(Theme.accent)
                .preferredColorScheme(app.appearance.scheme)
        }
        .windowToolbarStyle(.unified)
    }
}

private extension View {
    /// What iOS does by itself: rows of a form in groups, and a field to write in without a frame, because the app draws its own.
    func looksRight() -> some View { formStyle(.grouped).textFieldStyle(.plain) }
}

/// Writes everything down before the app is quit.
final class Quitting: NSObject, NSApplicationDelegate {
    weak var app: AppModel?
    private var isDone = false

    /// On a Mac a person is away as soon as another app is in front.
    func applicationDidResignActive(_ notification: Notification) { app?.notices.left() }

    func applicationDidBecomeActive(_ notification: Notification) {
        app?.notices.returned()
        app?.agent.team?.resolveUnused()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ application: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ application: NSApplication) -> NSApplication.TerminateReply {
        guard let app, !isDone else { return .terminateNow }
        isDone = true
        Task {
            await app.enterBackground()
            application.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}

/// The menu bar. Every entry, its key and whether it is offered come from the core.
struct MacCommands: Commands {
    let app: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) { ActItems(menu: .file, app: app) }
        CommandGroup(replacing: .undoRedo) {
            step(.undo, "undo:")
            step(.redo, "redo:")
        }
        CommandGroup(after: .textEditing) { ActItems(menu: .edit, without: [.undo, .redo], app: app) }
        CommandGroup(replacing: .sidebar) { ActItems(menu: .view, app: app) }
        CommandMenu("Assistant") { ActItems(menu: .assistant, app: app) }
    }

    /// While words are being written, undo is about the words.
    private func step(_ act: Act, _ selector: String) -> some View {
        Button(act.title) {
            if NSApp.keyWindow?.firstResponder is NSTextView {
                NSApp.sendAction(Selector(selector), to: nil, from: nil)
            } else {
                app.perform(act)
            }
        }
        .keyboardShortcut(act.keys)
    }
}
