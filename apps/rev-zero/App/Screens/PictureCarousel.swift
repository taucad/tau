import SwiftUI

/// What an agent saw, in one row that moves under a finger. A tap shows a picture as large as the screen, and all others
/// of the same work are a swipe away.
// CUSTOM: the system has no row of pictures that goes on. How it moves is the system's.
struct PictureCarousel: View {
    /// The steps in which they were seen.
    let looks: [WorkStep]
    /// Everything that was seen in the same work, for the slideshow.
    let all: [WorkStep]
    /// From here to the edge of what it stands in. The row goes on that far, so that it is seen to go on.
    let edge: CGFloat
    /// While the work goes on the last picture is the one that matters.
    var startsAtNewest = false
    @Environment(AppModel.self) private var app
    /// Those that are still there. Missing until that is known.
    @State private var there: Set<UUID>?

    private static let side: CGFloat = 220

    var body: some View {
        // Room for it, so that nothing jumps when it comes.
        let shown = looks.filter { look in look.picture.map { there?.contains($0) ?? true } ?? false }
        Group {
            if !shown.isEmpty {
                ScrollView(.horizontal) { // NATIVE
                    LazyHStack(spacing: Theme.talk.sentGap) {
                        ForEach(Array(shown.enumerated()), id: \.element.id) { place, look in
                            Button { open(look) } label: { SeenPicture(name: look.picture, side: Self.side) }
                                .buttonStyle(.plain)
                                .contentShape(Host.menuShape, .rect(cornerRadius: Theme.pictureRadius))
                                .contextMenu { // NATIVE
                                    // While the assistant works the screen stays with what it works on.
                                    if let sight = look.sight, !app.agent.isAtWork {
                                        Button("Show the model as it was", systemImage: Panel.history.symbol) { app.look(like: sight) }
                                    }
                                }
                                .accessibilityLabel(shown.count == 1 ? "What it saw" : "What it saw, picture \(place + 1) of \(shown.count)")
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
                .frame(height: Self.side)
                .padding(.trailing, -edge)
            }
        }
        .task(id: looks.map(\.picture)) {
            guard let project = app.document?.id else { return }
            let left = Set(await app.store.there(files(of: looks, in: project)))
            there = Set(looks.compactMap(\.picture).filter { left.contains(app.store.seenPicture($0, of: project)) })
        }
    }

    private func files(of looks: [WorkStep], in project: UUID) -> [URL] { looks.compactMap(\.picture).map { app.store.seenPicture($0, of: project) } }

    private func open(_ look: WorkStep) {
        guard let project = app.document?.id, let picture = look.picture else { return }
        Task { await app.show(files(of: all, in: project), from: app.store.seenPicture(picture, of: project)) }
    }
}

/// One of them.
private struct SeenPicture: View {
    let name: UUID?
    let side: CGFloat
    @Environment(AppModel.self) private var app
    @State private var picture: UIImage?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.pictureRadius)
        ZStack {
            Theme.fill
            if let picture { Image(uiImage: picture).resizable().scaledToFit() }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .opens(name?.uuidString, as: picture, cornerRadius: Theme.pictureRadius)
        // Its ground is that of the page, so without a line nobody sees where it ends.
        .overlay { shape.strokeBorder(Theme.line) }
        .contentShape(shape)
        .task(id: name) {
            guard let project = app.document?.id, let name else { return }
            picture = await app.store.picture(name, of: project).flatMap(UIImage.init(data:))
        }
    }
}
