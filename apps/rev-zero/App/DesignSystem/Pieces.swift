import RevZeroCore
import SwiftUI
#if os(iOS)
import UIKit.UIGestureRecognizerSubclass
#endif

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
    let isEmpty: Bool
    let vacancy: Vacancy
    @ViewBuilder let tiles: Tiles
    @ViewBuilder let bar: Bar
    @Environment(AppModel.self) private var app

    init(isEmpty: Bool, or vacancy: Vacancy, @ViewBuilder tiles: () -> Tiles, @ViewBuilder bar: () -> Bar) {
        (self.isEmpty, self.vacancy, self.tiles, self.bar) = (isEmpty, vacancy, tiles(), bar())
    }

    private let columns = [GridItem(.adaptive(minimum: Theme.tile, maximum: 280), spacing: Theme.gap, alignment: .top)]

    var body: some View {
        Filled(pageFill(rows: isEmpty ? 0 : 1, isLooking: false), or: vacancy, pulls: true) {
            ScrollView {
                LazyVGrid(columns: columns, spacing: Theme.gap) { tiles }.padding(Theme.pad)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .onScrollPhaseChange { app.spinner.isPageMoving = $1 == .interacting || $1 == .decelerating || $1 == .animating }
        .onChange(of: isCovered) { if $1 { app.spinner.stop() } }
        .onDisappear {
            app.spinner.stop()
            app.spinner.isPageMoving = false
        }
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { app.places.page = $0 }
        .background(Theme.canvas)
        .toolbarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { bar.overPaper() }
    }

    private var isCovered: Bool { app.showsSettings || app.projectInSettings != nil || app.reportsInSight != nil }
}

extension PiecePage where Bar == PageBar {
    /// One that always has something, such as that of the examples.
    init(@ViewBuilder tiles: () -> Tiles) { self.init(isEmpty: false, or: Vacancy(""), tiles: tiles, bar: { PageBar() }) }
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
        .buttonStyle(Pressed(dims: !turns, action: touch))
        #if os(iOS)
        .gesture(TouchDown(action: touch))
        #endif
        .onHover { if turns || !$0 { app.spinner.point(at: piece.id, $0) } } // NATIVE
        .onChange(of: turns) { if !$1 { app.spinner.stop() } }
        .onChange(of: app.still(of: piece.id)) { app.spinner.renew(piece.id) }
        .onAppear { if turns { app.spinner.appear(piece.id) } }
        .onDisappear { app.spinner.leave(piece.id) }
        .accessibilityAddTraits(pick?.isPicked == true ? .isSelected : [])
        .picksUp(piece.id, in: .page, isEnabled: pick == nil)
    }

    /// Whether a touch makes its model turn, until another one is touched or the page is left.
    private var turns: Bool { pick == nil && !isCalm }

    private func touch() { if turns { app.spinner.touch(piece.id) } }

    private func mark(_ isPicked: Bool) -> some View {
        Image(systemName: isPicked ? "checkmark.circle.fill" : "circle")
            .symbolRenderingMode(.palette)
            .foregroundStyle(isPicked ? Theme.onAccent : Theme.branch, Theme.accent)
            .styled(.title)
            .padding(Theme.gap)
            .accessibilityHidden(true)
    }
}

/// Says when it is pressed. The model turns then, so it is dimmed only where that does not.
// The app has a `Configuration` of its own, so the name of the system's is written out.
private struct Pressed: ButtonStyle {
    let dims: Bool
    let action: () -> Void

    func makeBody(configuration: ButtonStyleConfiguration) -> some View {
        configuration.label
            .opacity(dims && configuration.isPressed ? 0.7 : 1)
            .onChange(of: configuration.isPressed) { if $1 { action() } }
    }
}

#if os(iOS)
/// A finger has come down, whatever it does next. A button hears of it later, and of one that scrolls the page not at all.
private struct TouchDown: UIGestureRecognizerRepresentable {
    let action: () -> Void

    func makeUIGestureRecognizer(context: Context) -> Recognizer { Recognizer() }
    func updateUIGestureRecognizer(_ recognizer: Recognizer, context: Context) { recognizer.action = action }

    /// It only listens: it gives up at once, so that everything else goes on as if it were not there.
    final class Recognizer: UIGestureRecognizer {
        var action: () -> Void = {}

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            super.touchesBegan(touches, with: event)
            action()
            state = .failed
        }
    }
}
#endif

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
                            Wheel(size: .mini).accessibilityHidden(true)
                            Text(activity.words).lineLimit(textSize.isAccessibilitySize ? nil : 1).contentTransition(.opacity)
                        }
                        .animation(Theme.quick, value: activity)
                    } else if project.isPaused {
                        Text("On hold")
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
