import SwiftUI

/// The picture of a project, as large as the place it is in.
struct StillPicture: View {
    let project: UUID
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
        .task(id: app.pictures[project, default: 0]) {
            // The file is written when a project closes, so the open one is drawn as it is now.
            if app.document?.id == project, let scene = app.document?.scene, let now = app.renderer?.thumbnail(of: scene, size: 512) {
                image = UIImage(data: now)
                return
            }
            image = await Self.read(app.store.thumbnail(of: project))
        }
    }

    /// Unpacked at the size of a tile: a grid of full pictures is how a project list runs out of memory.
    @concurrent private nonisolated static func read(_ file: URL) async -> UIImage? {
        await UIImage(contentsOfFile: file.path(percentEncoded: false))?.byPreparingThumbnail(ofSize: CGSize(width: 512, height: 512))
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

/// What a long hold on a project shows: the model large enough to know it by, without opening it.
struct ProjectPreview: View {
    let project: Project

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StillPicture(project: project.id)
                .frame(width: Self.side, height: Self.side)
                .clipped()
            ProjectCaption(project: project).padding(.horizontal, Theme.pad).padding(.vertical, Theme.gap)
        }
        .frame(width: Self.side)
        .background(Theme.card)
    }

    private static let side: CGFloat = 240
}

/// The same long hold wherever a project is listed.
private struct ProjectMenu: ViewModifier {
    let project: Project
    @Binding var doomed: Project?
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.contextMenu { // NATIVE: a touch beside it closes it, and what was held is where it was
            if app.document?.id != project.id {
                Button("Open", systemImage: "arrow.up.forward") { Task { await app.visit(project) } }
            }
            PinButton(project: project)
            Button("Project settings", systemImage: "gearshape") { app.projectInSettings = project }
            Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
        } preview: {
            // The system shows it in a place of its own, which knows nothing of the app.
            ProjectPreview(project: project).environment(app)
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

private struct DeletesProject: ViewModifier {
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
    /// A long hold shows the project in a small bubble, with what can be done to it. `doomed` is what
    /// `deletesProject` then asks about.
    func projectMenu(_ project: Project, doomed: Binding<Project?>) -> some View { modifier(ProjectMenu(project: project, doomed: doomed)) }

    /// Asks before a project is deleted.
    func deletesProject(_ doomed: Binding<Project?>) -> some View { modifier(DeletesProject(doomed: doomed)) }
}
