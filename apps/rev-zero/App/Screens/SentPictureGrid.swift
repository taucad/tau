import QuickLook
import RevZeroCore
import SwiftUI

/// The pictures of a message, over its words and at the person's side. A tap shows one as large as the screen, and the
/// others are a swipe away.
// CUSTOM: the system has no layout for pictures in a conversation. How large they are is the core's `sentLayout`.
struct SentPictureGrid: View {
    let names: [UUID]
    /// Those of a message that is not said yet, which has no files.
    var waiting: [Attachment] = []
    @Environment(AppModel.self) private var app
    @State private var opened: URL?

    var body: some View {
        let layout = sentLayout(count: UInt32(names.count))
        let (columns, shown) = (Int(layout.columns), Int(layout.shown))
        VStack(alignment: .trailing, spacing: Theme.talk.sentGap) {
            ForEach(Array(stride(from: 0, to: shown, by: columns)), id: \.self) { start in
                HStack(spacing: Theme.talk.sentGap) {
                    ForEach(start..<min(start + columns, shown), id: \.self) { place in
                        let name = names[place]
                        let more = place == shown - 1 ? names.count - shown : 0
                        Button { open(name) } label: {
                            SentPicture(name: name, attachment: attachment(name), side: CGFloat(layout.side), more: more)
                        }
                        .buttonStyle(.plain)
                        .disabled(!waiting.isEmpty)
                        .accessibilityLabel(names.count == 1 ? "Picture" : "Picture \(place + 1) of \(names.count)")
                        .accessibilityHint(waiting.isEmpty ? "Shows it larger" : "")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .quickLookPreview($opened, in: files) // NATIVE
    }

    /// Those that are still there.
    private var files: [URL] {
        guard opened != nil, let project = app.document?.id else { return [] }
        return names.map { app.store.sentPicture($0, of: project) }.filter { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) }
    }

    private func attachment(_ name: UUID) -> Attachment? { waiting.first { $0.id == name } ?? app.agent.sent.picture(name) }

    private func open(_ name: UUID) {
        guard let file = app.document.map({ app.store.sentPicture(name, of: $0.id) }), FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else { return }
        opened = file
    }
}

/// One of them. It has its place before it is read, so that nothing jumps, and an old one that is gone leaves a sign.
private struct SentPicture: View {
    let name: UUID
    let attachment: Attachment?
    let side: CGFloat
    /// How many more there are than are shown.
    let more: Int
    @Environment(AppModel.self) private var app
    @Environment(\.displayScale) private var scale
    @State private var picture: UIImage?
    @State private var isGone = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.talk.pictureRadius)
        ZStack {
            Theme.fill
            if let picture { Image(uiImage: picture).resizable().scaledToFill() }
            if isGone { Image(systemName: "photo").mark(beside: .words) }
            if more > 0 {
                Color.black.opacity(0.5)
                Text("+\(more)").styled(.count, .filled).environment(\.colorScheme, .light)
            }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Theme.line) }
        .contentShape(shape)
        .task(id: name) {
            let file = app.document.map { app.store.sentPicture(name, of: $0.id) }
            picture = await Self.read(attachment?.data, or: file, side: side * scale)
            isGone = picture == nil
        }
    }

    /// Only as large as it is drawn: a conversation can have many.
    @concurrent private nonisolated static func read(_ data: Data?, or file: URL?, side: CGFloat) async -> UIImage? {
        guard let data = data ?? file.flatMap({ try? Data(contentsOf: $0) }), let image = UIImage(data: data) else { return nil }
        let short = min(image.size.width, image.size.height)
        guard short > side else { return image }
        return await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * side / short, height: image.size.height * side / short))
    }
}
