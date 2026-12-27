import SwiftUI

/// What a page shows as a picture with a name: a project of the person's, or an example. Both look and answer alike.
nonisolated enum Piece: Identifiable, Hashable, Sendable {
    case project(Project), example(Example)

    enum ID: Hashable, Sendable { case project(UUID), example(String) }

    var id: ID {
        switch self {
        case .project(let project): .project(project.id)
        case .example(let example): .example(example.id)
        }
    }

    var name: String {
        switch self {
        case .project(let project): project.name
        case .example(let example): example.name
        }
    }

    var isExample: Bool { if case .example = self { true } else { false } }
    var isPinned: Bool { if case .project(let project) = self { project.isPinned } else { false } }
}

/// A page of pictures, and one place to ask for something new.
struct PiecePage<Tiles: View>: View {
    @ViewBuilder let tiles: Tiles
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize

    private let columns = [GridItem(.adaptive(minimum: 156, maximum: 280), spacing: Theme.gap, alignment: .top)]

    var body: some View {
        ScrollView {
            LazyVGrid(columns: columns, spacing: Theme.gap) { tiles }.padding(Theme.pad)
        }
        .scrollDismissesKeyboard(.interactively)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { app.places.page = $0 }
        .background(Theme.canvas)
        .toolbarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?") }
    }
}

/// One of them. A tap takes its picture to the viewer, and a long hold picks it up.
struct PieceTile: View {
    let piece: Piece
    @Environment(AppModel.self) private var app

    init(_ piece: Piece) { self.piece = piece }

    var body: some View {
        Button { app.choose(piece, from: .page) } label: {
            VStack(alignment: .leading, spacing: 8) {
                RoundedRectangle(cornerRadius: Theme.cardRadius)
                    .fill(Theme.card)
                    .aspectRatio(1, contentMode: .fit)
                    .overlay { StillPicture(piece: piece.id, place: .page) }
                    .clipShape(.rect(cornerRadius: Theme.cardRadius))
                PieceCaption(piece: piece).padding(.horizontal, 6)
            }
            .contentShape(.rect)
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .picksUp(piece.id, in: .page)
    }
}

/// Its name, and when a project was last changed or what an example shows.
struct PieceCaption: View {
    let piece: Piece
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text(piece.name).font(.subheadline.weight(.medium)).lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                if piece.isPinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary).accessibilityLabel("Pinned") }
            }
            Group {
                switch piece {
                case .project(let project): Text(project.updatedAt, format: .relative(presentation: .named))
                case .example(let example): Text(example.detail).lineLimit(textSize.isAccessibilitySize ? nil : 2)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.leading)
        }
    }
}
