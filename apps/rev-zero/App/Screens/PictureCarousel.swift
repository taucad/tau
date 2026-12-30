import SwiftUI

/// What an agent saw, in one row that moves under a finger. A tap shows a picture as large as the screen, and all others
/// of the same work are a swipe away.
// CUSTOM: the system has no row of pictures that goes on. How it moves is the system's.
struct PictureCarousel: View {
    let looks: [WorkPicture]
    /// Everything that was seen in the same work, for the slideshow.
    let all: [WorkPicture]
    /// From here to the edge of what it stands in. The row goes on that far, so that it is seen to go on.
    let edge: CGFloat
    /// While the work goes on the last picture is the one that matters.
    var startsAtNewest = false
    @Environment(AppModel.self) private var app
    /// Those that are still there. Missing until that is known.
    @State private var there: Set<UUID>?

    @Environment(\.dynamicTypeSize) private var size

    private static let side: CGFloat = 220

    var body: some View {
        // Room for it, so that nothing jumps when it comes.
        let shown = looks.filter { there?.contains($0.name) ?? true }
        let isTitled = shown.contains { $0.title != nil }
        Group {
            if !shown.isEmpty {
                ScrollView(.horizontal) { // NATIVE
                    LazyHStack(spacing: Theme.talk.sentGap) {
                        ForEach(Array(shown.enumerated()), id: \.element.id) { place, look in
                            Button { open(look) } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    SeenPicture(name: look.name, side: Self.side)
                                    if isTitled { title(look.title ?? "") }
                                }
                            }
                                .buttonStyle(.plain)
                                .contentShape(Host.menuShape, .rect(cornerRadius: Theme.pictureRadius))
                                .contextMenu { // NATIVE
                                    // While the assistant works the screen stays with what it works on.
                                    if let sight = look.sight, !app.agent.isAtWork {
                                        Button("Show the model as it was", systemImage: Panel.history.symbol) { app.look(like: sight) }
                                    }
                                }
                                .accessibilityLabel((look.words ?? "What it saw") + (shown.count == 1 ? "" : ", picture \(place + 1) of \(shown.count)"))
                                .accessibilityHint("Shows it larger")
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.viewAligned)
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .contentMargins(.trailing, edge, for: .scrollContent)
                .defaultScrollAnchor(startsAtNewest ? .trailing : .leading, for: .initialOffset)
                // A new one comes into sight, unless the person looks at an earlier one.
                .defaultScrollAnchor(startsAtNewest ? .trailing : .leading, for: .sizeChanges)
                .frame(height: isTitled ? nil : Self.side)
                .fixedSize(horizontal: false, vertical: isTitled)
                .padding(.trailing, -edge)
            }
        }
        .task(id: looks.map(\.name)) {
            guard let project = app.document?.id else { return }
            let left = Set(await app.store.there(files(of: looks, in: project)))
            there = Set(looks.map(\.name).filter { left.contains(app.store.seenPicture($0, of: project)) })
        }
    }

    /// As many lines for each, so that the row is as high as before when the next one comes.
    private func title(_ words: String) -> some View {
        Text(words).styled(.detail).lineLimit(size > .xLarge ? 3 : 2, reservesSpace: true).multilineTextAlignment(.leading).frame(width: Self.side, alignment: .leading)
    }

    private func files(of looks: [WorkPicture], in project: UUID) -> [URL] { looks.map { app.store.seenPicture($0.name, of: project) } }

    private func open(_ look: WorkPicture) {
        guard let project = app.document?.id else { return }
        Task { await app.show(files(of: all, in: project), from: app.store.seenPicture(look.name, of: project)) }
    }
}

/// One of them.
private struct SeenPicture: View {
    let name: UUID
    let side: CGFloat
    @Environment(AppModel.self) private var app
    @State private var picture: UIImage?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.pictureRadius)
        ZStack {
            Theme.fill
            if let picture { Image(uiImage: picture).resizable().scaledToFill() }
        }
        // The scale of a result stands below the square, and could not be read this small. The slideshow has it.
        .frame(width: side, height: side, alignment: .top)
        .clipShape(shape)
        // Its ground is that of the page, so without a line nobody sees where it ends.
        .overlay { shape.strokeBorder(Theme.line) }
        .contentShape(shape)
        .task(id: name) {
            guard let project = app.document?.id else { return }
            picture = await app.store.picture(name, of: project).flatMap(UIImage.init(data:))
        }
    }
}
