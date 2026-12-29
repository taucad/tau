import QuickLookUI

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
}
