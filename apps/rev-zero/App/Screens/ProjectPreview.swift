import SwiftUI

/// Where a project or an example has its picture, for the one to be found that a finger holds.
enum ProjectPlace { case list, page }

/// The pictures that are on screen now. Nobody watches it, because it changes with every frame of a scroll.
final class ProjectPlaces {
    struct Spot {
        var frame = CGRect.zero
        var image: UIImage?
        /// Which side of the model a turning picture shows.
        var step: Int?
    }

    private struct Key: Hashable {
        let piece: Piece.ID
        let place: ProjectPlace
    }

    private var spots: [Key: Spot] = [:]
    /// What the bars leave of the page.
    var page: CGRect?

    func spot(of piece: Piece.ID, in place: ProjectPlace) -> Spot? { spots[Key(piece: piece, place: place)] }
    func hasAny(in place: ProjectPlace) -> Bool { spots.contains { $0.key.place == place && $0.value.frame != .zero } }
    func leave(_ piece: Piece.ID, in place: ProjectPlace) { spots[Key(piece: piece, place: place)] = nil }
    func put(_ frame: CGRect, of piece: Piece.ID, in place: ProjectPlace) { spots[Key(piece: piece, place: place), default: Spot()].frame = frame }
    func show(_ image: UIImage?, step: Int?, of piece: Piece.ID, in place: ProjectPlace) {
        let key = Key(piece: piece, place: place)
        spots[key, default: Spot()].image = image
        spots[key, default: Spot()].step = step
    }
}

/// A project or an example that a finger has picked up or tapped, and where it was.
struct Peek: Identifiable {
    let id = UUID()
    let piece: Piece.ID
    /// The project that the viewer shows in the end. An example has none before its copy is made.
    var project: UUID?
    let place: ProjectPlace
    let spot: ProjectPlaces.Spot
    /// It goes straight to the viewer, without a card on the way.
    let opens: Bool
    /// What could be seen of the place it was in. A picture half under a bar comes out from under it.
    let window: CGRect?
}

/// The picture of a project or an example, as large as the place it is in.
struct StillPicture: View {
    let piece: Piece.ID
    let place: ProjectPlace
    @Environment(AppModel.self) private var app

    var body: some View {
        let still = app.stills[piece]
        ZStack {
            if let image = still?.image {
                Image(uiImage: image).resizable().scaledToFill().opacity(app.spinner.shows(piece) ? 0 : 1)
            } else if still != nil {
                Image(systemName: "cube").placeholder(in: Theme.tile)
            }
            SpinPicture(piece: piece, isHere: app.peek?.piece != piece)
        }
        .accessibilityHidden(true)
        // Its version rises when the picture is written, which is after the page is already back on screen.
        .onChange(of: app.still(of: piece), initial: true) { if let want = $1 { app.stills.show(want) } }
        .onDisappear { app.stills.leave(piece) }
        .modifier(PickedUp(piece: piece, place: place, image: still?.image, step: nil))
    }

    static func picture(of piece: Piece.ID, in app: AppModel) async -> UIImage? {
        let project: UUID
        switch piece {
        case .project(let id): project = id
        case .example(let id):
            guard let file = Example.with(id: id)?.picture else { return nil }
            return await Stills.image(in: file)
        }
        // The file is written when a project closes, so the open one is drawn as it is now.
        if app.document?.id == project, app.document?.isMain == true, let scene = app.document?.scene, let now = await app.renderer?.still(of: scene, size: 512) {
            return now
        }
        guard let still = app.still(of: piece) else { return nil }
        return await Stills.image(in: still.file)
    }
}

/// A picture that a long hold picks up. While it is in the air it is not in its place, so there is only ever one.
struct PickedUp: ViewModifier {
    let piece: Piece.ID
    let place: ProjectPlace
    let image: UIImage?
    let step: Int?
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content
            .opacity(isInTheAir ? 0 : 1)
            // A list that stands beside the viewer is still there when the picture has landed. The row fills again softly.
            .animation(isInTheAir ? nil : Theme.quick, value: isInTheAir)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { app.places.put($0, of: piece, in: place) }
            .onChange(of: image, initial: true) { app.places.show(image, step: step, of: piece, in: place) }
            .onDisappear { app.places.leave(piece, in: place) }
    }

    private var isInTheAir: Bool { app.peek?.piece == piece && app.peek?.place == place }
}

struct PinButton: View {
    let project: Project
    @Environment(AppModel.self) private var app

    var body: some View {
        Button(project.isPinned ? "Unpin" : "Pin", systemImage: project.isPinned ? "pin.slash" : "pin") {
            Task { await app.pin(project, !project.isPinned) }
        }
    }
}

/// The question before a project is deleted.
struct DeleteQuestion: ViewModifier {
    @Binding var doomed: Project?
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.confirmationDialog(
            "Delete “\(doomed?.name ?? "")”?", isPresented: Binding(get: { doomed != nil }, set: { if !$0 { doomed = nil } }),
            titleVisibility: .visible, presenting: doomed
        ) { project in
            Button("Delete project", role: .destructive) { Task { await app.delete(project) } }
        } message: { project in
            Text(app.loss(of: [project]))
        }
    }
}

extension View {
    /// A long hold picks it up and shows it larger, with what can be done to it.
    func picksUp(_ piece: Piece.ID, in place: ProjectPlace, isEnabled: Bool = true) -> some View {
        modifier(PicksUp(piece: piece, place: place, isEnabled: isEnabled))
    }

    /// Asks before a project is deleted.
    func deletesProject(_ doomed: Binding<Project?>) -> some View { modifier(DeleteQuestion(doomed: doomed)) }
}

#if os(iOS)
private struct PicksUp: ViewModifier {
    let piece: Piece.ID
    let place: ProjectPlace
    let isEnabled: Bool
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content
            .gesture(Hold(isEnabled: isEnabled) { app.pickUp(piece, from: place) })
            .accessibilityActions { if isEnabled { Button("Show preview") { app.pickUp(piece, from: place) } } }
    }
}

/// The system's own recognizer for a hold, which leaves scrolling, swiping and tapping alone until it is one.
private struct Hold: UIGestureRecognizerRepresentable {
    let isEnabled: Bool
    let action: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = 0.35
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UILongPressGestureRecognizer, context: Context) { recognizer.isEnabled = isEnabled }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        guard recognizer.state == .began else { return }
        Host.feel(.held)
        action()
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        /// The button beneath has the touch already. A list must not go on scrolling under what was picked up.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            !(other is UIPanGestureRecognizer)
        }
    }
}
#else
/// With a pointer a right click asks what can be done, and nothing is picked up.
private struct PicksUp: ViewModifier {
    let piece: Piece.ID
    let place: ProjectPlace
    let isEnabled: Bool
    @Environment(AppModel.self) private var app
    @State private var doomed: Project?

    func body(content: Content) -> some View {
        content
            .contextMenu {
                if isEnabled, let shown = app.piece(piece) {
                    Button("Open", systemImage: "arrow.up.forward.square") { app.choose(shown) }
                    if case .project(let project) = shown {
                        PinButton(project: project)
                        Button("Project settings", systemImage: "gearshape") { app.projectInSettings = project }
                        Divider()
                        Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
                    }
                }
            }
            .deletesProject($doomed)
    }
}
#endif
