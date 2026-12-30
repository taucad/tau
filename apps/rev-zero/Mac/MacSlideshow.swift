import QuickLookUI
import RevZeroCore
import SwiftUI

/// Pictures in the system's panel, as Finder shows them on the space bar: arrow keys for the next one, and Escape closes it.
// NATIVE: QLPreviewPanel. SwiftUI's `quickLookPreview` goes with the row it was opened from.
final class MacSlideshow: NSObject, @preconcurrency QLPreviewPanelDataSource {
    static let shared = MacSlideshow()
    private var files: [URL] = []

    func show(_ files: [URL], from start: Int) {
        guard let panel = QLPreviewPanel.shared() else { return }
        self.files = files
        panel.dataSource = self
        panel.reloadData()
        panel.currentPreviewItemIndex = start
        panel.makeKeyAndOrderFront(nil)
    }

    /// Under the project's name, which the panel shows. Those of the last time make room.
    @concurrent nonisolated static func files(of pictures: [Attachment], named name: String) async throws -> [URL] {
        let folder = URL.temporaryDirectory.appending(path: "Slideshow", directoryHint: .isDirectory)
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return try pictures.enumerated().map { place, picture in
            let file = folder.appending(path: pictures.count == 1 ? "\(name).jpg" : "\(name) \(place + 1).jpg")
            try picture.data.write(to: file)
            return file
        }
    }

    func numberOfPreviewItems(in panel: QLPreviewPanel?) -> Int { files.count }
    func previewPanel(_ panel: QLPreviewPanel?, previewItemAt index: Int) -> (any QLPreviewItem)? { files[index] as NSURL }
}

extension AppModel {
    /// Show pictures of the open project from the one that was clicked. Old ones may be gone.
    func show(_ pictures: [URL], from first: URL) async {
        let there = await store.there(pictures)
        guard let start = there.firstIndex(of: first) else { return }
        MacSlideshow.shared.show(there, from: start)
    }

    /// Show the pictures of a message that is still being written. They have no files yet, and the panel takes nothing else.
    func show(_ pictures: Binding<[Attachment]>, from first: Attachment) async {
        let shown = pictures.wrappedValue
        guard let start = shown.firstIndex(of: first) else { return }
        do {
            MacSlideshow.shared.show(try await MacSlideshow.files(of: shown, named: document.map { ExportedFile.safe($0.about.name) } ?? "Picture"), from: start)
        } catch {
            problem = "The pictures could not be opened."
        }
    }
}
