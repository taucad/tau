import QuickLook
import SwiftUI

/// Pictures as large as the screen, one a swipe away from the next. The system's viewer zooms, shares and draws on them.
// NATIVE: QLPreviewController. SwiftUI's `quickLookPreview` does not say when a picture was drawn on, and goes with the
// row it was opened from, which the assistant's next step can take away.
final class Slideshow: QLPreviewController, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    private let files: [URL]
    private let onClose: ([URL]) -> Void
    /// Those that the person drew on.
    private(set) var marked: Set<Int> = []
    private var isClosed = false

    /// `files` are copies, because what is drawn on them is written into them.
    init(files: [URL], start: Int, onClose: @escaping ([URL]) -> Void) {
        (self.files, self.onClose) = (files, onClose)
        super.init(nibName: nil, bundle: nil)
        (dataSource, delegate) = (self, self)
        currentPreviewItemIndex = start
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { nil }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { files.count }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem { files[index] as NSURL }

    /// The slide itself changes, so that what is shared from it has the marks.
    func previewController(_ controller: QLPreviewController, editingModeFor previewItem: any QLPreviewItem) -> QLPreviewItemEditingMode { .updateContents }

    /// The system says so from a thread of its own.
    nonisolated func previewController(_ controller: QLPreviewController, didUpdateContentsOf previewItem: any QLPreviewItem) {
        guard let name = (previewItem as? NSURL)?.lastPathComponent else { return }
        Task { @MainActor in self.mark(name) }
    }

    private func mark(_ name: String) {
        guard let place = files.firstIndex(where: { $0.lastPathComponent == name }) else { return }
        // A drawing can be written after the viewer has gone.
        if isClosed { onClose([files[place]]) } else { marked.insert(place) }
    }

    func previewControllerDidDismiss(_ controller: QLPreviewController) {
        // Handed over once, however often the system says so.
        defer { (marked, isClosed) = ([], true) }
        onClose(marked.sorted().map { files[$0] })
    }

    /// The copies have the project's name, which is what the viewer shows and what a shared picture is called. Those of the
    /// last time make room.
    @concurrent nonisolated static func copies(of pictures: [URL], named name: String) async throws -> [URL] {
        let copies = try places(for: pictures.count, named: name)
        for (picture, copy) in zip(pictures, copies) { try FileManager.default.copyItem(at: picture, to: copy) }
        return copies
    }

    /// The same for pictures that are not sent yet, which have no files.
    @concurrent nonisolated static func copies(of pictures: [Attachment], named name: String) async throws -> [URL] {
        let copies = try places(for: pictures.count, named: name)
        for (picture, copy) in zip(pictures, copies) { try picture.data.write(to: copy) }
        return copies
    }

    private nonisolated static func places(for count: Int, named name: String) throws -> [URL] {
        let files = FileManager.default
        let folder = URL.temporaryDirectory.appending(path: "Slideshow", directoryHint: .isDirectory)
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        return (1...max(1, count)).map { folder.appending(path: count == 1 ? "\(name).jpg" : "\(name) \($0).jpg") }
    }

    @concurrent nonisolated static func attachment(of file: URL) async -> Attachment? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return await Attachment.make(from: data)
    }
}

extension AppModel {
    /// Show pictures of the open project as large as the screen, from the one that was tapped. Old ones may be gone.
    func show(_ pictures: [URL], from first: URL) async {
        let there = await store.there(pictures)
        guard let start = there.firstIndex(of: first), let name = document?.about.name else { return }
        await present(from: start) { try await Slideshow.copies(of: there, named: ExportedFile.safe(name)) } onClose: { [weak self] marked, _ in
            await self?.attach(marked)
        }
    }

    /// Show the pictures of a message that is still being written, from the one that was tapped. One that the person draws
    /// on is changed where it stands, because nothing has been sent that has to stay as it was.
    func show(_ pictures: Binding<[Attachment]>, from first: Attachment) async {
        var shown = pictures.wrappedValue
        guard let start = shown.firstIndex(of: first) else { return }
        let name = document.map { ExportedFile.safe($0.about.name) } ?? "Picture"
        await present(from: start) { [shown] in try await Slideshow.copies(of: shown, named: name) } onClose: { [weak self] marked, copies in
            for file in marked {
                guard let place = copies.firstIndex(of: file) else { continue }
                guard let changed = await Slideshow.attachment(of: file) else {
                    self?.problem = "A picture you drew on could not be read."
                    continue
                }
                if let now = pictures.wrappedValue.firstIndex(of: shown[place]) { pictures.wrappedValue[now] = changed }
                shown[place] = changed
            }
        }
    }

    /// `onClose` gets those that were drawn on, and all.
    private func present(from start: Int, making: () async throws -> [URL], onClose: @escaping ([URL], [URL]) async -> Void) async {
        guard let screen = Self.front, !(screen is Slideshow) else { return }
        do {
            let copies = try await making()
            // A second tap may have been faster.
            guard let screen = Self.front, !(screen is Slideshow) else { return }
            screen.present(Slideshow(files: copies, start: start) { marked in
                guard !marked.isEmpty else { return }
                Task { await onClose(marked, copies) }
            }, animated: !UIAccessibility.isReduceMotionEnabled)
        } catch {
            problem = "The pictures could not be opened."
        }
    }

    /// What the person drew on goes into the message they write next, where it can be taken out again. The picture in the
    /// conversation stays as it was.
    func attach(_ marked: [URL]) async {
        var new: [Attachment] = []
        for file in marked { if let picture = await Slideshow.attachment(of: file) { new.append(picture) } }
        // The card to write in lies under it.
        drawer = nil
        document?.check.showsFindings = false
        let room: Int
        // A worker is not written to, so its pictures go to the assistant.
        if let session, session.role == .thread {
            room = Attachment.limit - session.draft.pictures.count
            session.draft.pictures += new.prefix(max(0, room))
        } else {
            room = Attachment.limit - agent.draft.pictures.count
            agent.draft.pictures += new.prefix(max(0, room))
        }
        if new.count < marked.count {
            problem = "A picture you drew on could not be read."
        } else if new.count > room {
            problem = "A message holds \(Attachment.limit) pictures, so not all that you drew on were added."
        }
    }

    #if DEBUG
    /// The one that is open, for the demos.
    static var slideshow: Slideshow? { front as? Slideshow }
    #endif

    /// What lies over everything else.
    private static var front: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var front = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow?.rootViewController
        while let next = front?.presentedViewController, !next.isBeingDismissed { front = next }
        return front
    }
}
