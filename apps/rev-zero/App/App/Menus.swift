import RevZeroCore
import SwiftUI

/// The menu bar of a Mac and of an iPad, and the list that an iPad shows while ⌘ is held. Every entry, its key and whether it
/// is offered come from the core.
struct AppMenus: Commands {
    let app: AppModel

    var body: some Commands {
        #if os(iOS)
        // A Mac has this entry from its window of settings.
        CommandGroup(replacing: .appSettings) { ActItems(menu: .app, app: app) }
        #endif
        CommandGroup(replacing: .newItem) { ActItems(menu: .file, app: app) }
        CommandGroup(replacing: .undoRedo) {
            step(.undo)
            step(.redo)
        }
        CommandGroup(after: .textEditing) { ActItems(menu: .edit, without: [.undo, .redo], app: app) }
        CommandGroup(replacing: .sidebar) { ActItems(menu: .view, app: app) }
        CommandMenu("Assistant") { ActItems(menu: .assistant, app: app) }
    }

    /// While words are being written, undo is about the words.
    private func step(_ act: Act) -> some View {
        Button(act.title) { if !Host.stepsInWords(isRedo: act == .redo) { app.perform(act) } }
            .keyboardShortcut(act.keys)
    }
}
