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
struct PiecePage<Tiles: View, Bar: View>: View {
    @ViewBuilder let tiles: Tiles
    @ViewBuilder let bar: Bar
    @Environment(AppModel.self) private var app

    private let columns = [GridItem(.adaptive(minimum: Theme.tile, maximum: 280), spacing: Theme.gap, alignment: .top)]

    var body: some View {
        ScrollView {
            LazyVGrid(columns: columns, spacing: Theme.gap) { tiles }.padding(Theme.pad)
        }
        .scrollDismissesKeyboard(.interactively)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { app.places.page = $0 }
        .background(Theme.canvas)
        .toolbarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { bar }
    }
}

extension PiecePage where Bar == PageBar {
    init(@ViewBuilder tiles: () -> Tiles) { self.init(tiles: tiles, bar: { PageBar() }) }
}

/// The bar to ask in, where what is asked for is something new.
struct PageBar: View {
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?") }
}

/// One of them. A tap takes its picture to the viewer, and a long hold picks it up.
struct PieceTile: View {
    /// While several are being picked, a tap picks one or lets it go.
    struct Pick {
        let isPicked: Bool
        let toggle: () -> Void
    }

    let piece: Piece
    let pick: Pick?
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var isCalm
    @State private var isPressed = false
    @State private var isPointedAt = false

    init(_ piece: Piece, pick: Pick? = nil) {
        self.piece = piece
        self.pick = pick
    }

    var body: some View {
        Button { if let pick { pick.toggle() } else { app.choose(piece, from: .page) } } label: {
            VStack(alignment: .leading, spacing: 8) {
                RoundedRectangle(cornerRadius: Theme.cardRadius)
                    .fill(Theme.card)
                    .aspectRatio(1, contentMode: .fit)
                    .overlay { StillPicture(piece: piece.id, place: .page) }
                    .clipShape(.rect(cornerRadius: Theme.cardRadius))
                    .overlay(alignment: .topTrailing) { if let pick { mark(pick.isPicked) } }
                PieceCaption(piece: piece).padding(.horizontal, 6)
            }
            .contentShape(.rect)
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(Pressed(isPressed: $isPressed, dims: isCalm || pick != nil))
        .onHover { isPointedAt = $0 } // NATIVE
        .onChange(of: isTouched) { if $1 { app.spinner.touch(piece.id) } else { app.spinner.letGo(piece.id) } }
        .onDisappear { app.spinner.leave(piece.id) }
        .accessibilityAddTraits(pick?.isPicked == true ? .isSelected : [])
        .picksUp(piece.id, in: .page, isEnabled: pick == nil)
    }

    /// Its model turns while a finger or a pointer is on it, and on the card that a hold makes of it. The system gives the
    /// button a touch only once it is no scroll.
    private var isTouched: Bool {
        guard pick == nil, !isCalm else { return false }
        if let peek = app.peek, peek.piece == piece.id { return peek.place == .page && !peek.opens }
        return isPressed || isPointedAt
    }

    private func mark(_ isPicked: Bool) -> some View {
        Image(systemName: isPicked ? "checkmark.circle.fill" : "circle")
            .symbolRenderingMode(.palette)
            .foregroundStyle(isPicked ? Theme.onAccent : Theme.branch, Theme.accent)
            .styled(.title)
            .padding(Theme.gap)
            .accessibilityHidden(true)
    }
}

/// Says when it is pressed. It turns then, so it is dimmed only where it does not.
// The app has a `Configuration` of its own, so the name of the system's is written out.
private struct Pressed: ButtonStyle {
    @Binding var isPressed: Bool
    let dims: Bool

    func makeBody(configuration: ButtonStyleConfiguration) -> some View {
        configuration.label
            .opacity(dims && configuration.isPressed ? 0.7 : 1)
            .onChange(of: configuration.isPressed) { isPressed = $1 }
    }
}

/// Its name, and what goes on in a project, when it was last changed, or what an example shows.
struct PieceCaption: View {
    let piece: Piece
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text(piece.name).styled(.name).lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                if piece.isPinned { Image(systemName: "pin.fill").mark(beside: .name).accessibilityLabel("Pinned") }
            }
            Group {
                switch piece {
                case .project(let project):
                    if let activity = app.activity(in: project.id) {
                        HStack(spacing: 4) {
                            ProgressView().controlSize(.mini).accessibilityHidden(true)
                            Text(activity.words).lineLimit(textSize.isAccessibilitySize ? nil : 1).contentTransition(.opacity)
                        }
                        .animation(Theme.quick, value: activity)
                    } else if project.isPaused {
                        Text("Paused")
                    } else if let news = app.news(in: project.id) {
                        Text(news.words)
                    } else {
                        Text(project.updatedAt, format: .relative(presentation: .named))
                    }
                case .example(let example): Text(example.detail).lineLimit(textSize.isAccessibilitySize ? nil : 2)
                }
            }
            .styled(.detail)
            .multilineTextAlignment(.leading)
        }
        .surface(.rows)
    }
}

extension Shape {
    /// One row's part of a line that goes on in the next row. The round ends would overlap where two rows meet and show as
    /// a dot, because the colour is partly clear. So nothing is drawn above or below the row.
    func drawnAsBranch(in color: Color) -> some View {
        stroke(color, style: StrokeStyle(lineWidth: 1.5, lineCap: .round)).mask { Rectangle().padding(.horizontal, -1) }
    }
}
