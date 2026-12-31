import AppKit
import RevZeroCore
import SwiftUI
import UniformTypeIdentifiers

extension View {
    /// Command-V with a picture on the clipboard. A field for words turns that away, and says so before anybody else is
    /// asked, so it is heard before the field. `isFirst`: a paste is for this one while nothing is written in.
    func pastesPictures(room: Int, isWriting: Bool, isFirst: Bool, files: @escaping ([URL]) -> Void, picture: @escaping (Data) -> Void) -> some View {
        background {
            PasteKeys {
                let board = NSPasteboard.general
                let kinds: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true, .urlReadingContentsConformToTypes: [UTType.image.identifier]]
                let found = board.readObjects(forClasses: [NSURL.self], options: kinds) as? [URL] ?? []
                let image = board.availableType(from: [.png, .tiff])
                switch pasteBrings(
                    hasFiles: !found.isEmpty, hasWords: board.availableType(from: [.string]) != nil, hasPicture: image != nil,
                    isForRequest: isWriting || isFirst && !(NSApp.keyWindow?.firstResponder is NSTextView), hasRoom: room > 0
                ) {
                case .words: return false
                case .files: files(Array(found.prefix(room)))
                case .picture:
                    guard let image, let data = board.data(forType: image) else { return false }
                    picture(data)
                }
                return true
            }
        }
    }
}

/// Hears the keys of its window before the field that is written in.
private struct PasteKeys: NSViewRepresentable { // NATIVE: SwiftUI's `onPasteCommand` is not asked while a field has the cursor.
    /// Whether the paste was taken.
    let paste: () -> Bool

    func makeNSView(context: Context) -> Place { Place() }
    func updateNSView(_ place: Place, context: Context) { place.paste = paste }

    final class Place: NSView {
        var paste: () -> Bool = { false }
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard let self, event.window === window, event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command,
                      event.charactersIgnoringModifiers == "v", paste()
                else { return event }
                return nil
            }
        }

        /// It is only there to hear.
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
}
