import SwiftUI

/// Where a project has its picture, for the one to be found that a finger holds.
enum ProjectPlace { case list, page }

/// The pictures of projects that are on screen now. Nobody watches it, because it changes with every frame of a scroll.
final class ProjectPlaces {
    struct Spot {
        var frame = CGRect.zero
        var image: UIImage?
        /// Which side of the model a turning picture shows.
        var step: Int?
    }

    private struct Key: Hashable {
        let project: UUID
        let place: ProjectPlace
    }

    private var spots: [Key: Spot] = [:]
    /// What the bars leave of the page of projects.
    var page: CGRect?

    func spot(of project: UUID, in place: ProjectPlace) -> Spot? { spots[Key(project: project, place: place)] }
    func leave(_ project: UUID, in place: ProjectPlace) { spots[Key(project: project, place: place)] = nil }
    func put(_ frame: CGRect, of project: UUID, in place: ProjectPlace) { spots[Key(project: project, place: place), default: Spot()].frame = frame }
    func show(_ image: UIImage?, step: Int?, of project: UUID, in place: ProjectPlace) {
        let key = Key(project: project, place: place)
        spots[key, default: Spot()].image = image
        spots[key, default: Spot()].step = step
    }
}

/// A project that a finger has picked up or tapped, and where it was.
struct Peek: Identifiable {
    let id = UUID()
    let project: UUID
    let place: ProjectPlace
    let spot: ProjectPlaces.Spot
    /// It goes straight to the viewer, without a card on the way.
    let opens: Bool
    /// What could be seen of the place it was in. A picture half under a bar comes out from under it.
    let window: CGRect?
}

/// The picture of a project, as large as the place it is in.
struct StillPicture: View {
    let project: UUID
    let place: ProjectPlace
    @Environment(AppModel.self) private var app
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: "cube").font(.largeTitle).foregroundStyle(.tertiary)
            }
        }
        .accessibilityHidden(true)
        // The count rises when the picture is written, which is after the page is already back on screen.
        .task(id: app.pictures[project, default: 0]) { image = await Self.picture(of: project, in: app) }
        .modifier(PickedUp(project: project, place: place, image: image, step: nil))
    }

    static func picture(of project: UUID, in app: AppModel) async -> UIImage? {
        // The file is written when a project closes, so the open one is drawn as it is now.
        if app.document?.id == project, let scene = app.document?.scene, let now = app.renderer?.thumbnail(of: scene, size: 512) {
            return UIImage(data: now)
        }
        return await read(app.store.thumbnail(of: project))
    }

    /// Unpacked at the size of a tile: a grid of full pictures is how a project list runs out of memory.
    @concurrent private nonisolated static func read(_ file: URL) async -> UIImage? {
        await UIImage(contentsOfFile: file.path(percentEncoded: false))?.byPreparingThumbnail(ofSize: CGSize(width: 512, height: 512))
    }
}

/// A picture that a long hold picks up. While it is in the air it is not in its place, so there is only ever one.
struct PickedUp: ViewModifier {
    let project: UUID
    let place: ProjectPlace
    let image: UIImage?
    let step: Int?
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content
            .opacity(app.peek?.project == project && app.peek?.place == place ? 0 : 1)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { app.places.put($0, of: project, in: place) }
            .onChange(of: image, initial: true) { app.places.show(image, step: step, of: project, in: place) }
            .onDisappear { app.places.leave(project, in: place) }
    }
}

/// Its name, and when it was last changed.
struct ProjectCaption: View {
    let project: Project
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text(project.name).font(.subheadline.weight(.medium)).lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                if project.isPinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary).accessibilityLabel("Pinned") }
            }
            Text(project.updatedAt, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
        }
    }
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
        } message: { _ in
            Text("It exists only on this device, so this cannot be undone.")
        }
    }
}

extension View {
    /// A long hold picks the project up and shows it larger, with what can be done to it.
    func holdsProject(_ project: UUID, in place: ProjectPlace) -> some View { modifier(HoldsProject(project: project, place: place)) }

    /// Asks before a project is deleted.
    func deletesProject(_ doomed: Binding<Project?>) -> some View { modifier(DeleteQuestion(doomed: doomed)) }
}

private struct HoldsProject: ViewModifier {
    let project: UUID
    let place: ProjectPlace
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content
            .gesture(Hold { app.pickUp(project, from: place) })
            .accessibilityAction(named: "Show preview") { app.pickUp(project, from: place) }
    }
}

/// The system's own recognizer for a hold, which leaves scrolling, swiping and tapping alone until it is one.
private struct Hold: UIGestureRecognizerRepresentable {
    let action: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = 0.35
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        guard recognizer.state == .began else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        action()
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        /// The button beneath has the touch already. A list must not go on scrolling under what was picked up.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            !(other is UIPanGestureRecognizer)
        }
    }
}
