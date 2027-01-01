import RevZeroCore
import SwiftUI

/// Every project by name, as a list of the system's: arrow keys go through it, and a right click says what can be done.
struct MacSidebar: View {
    private enum Place: Hashable { case projects, examples, artifacts, project(UUID) }

    /// As wide as the picture of a project.
    private let picture: CGFloat = 28

    @Environment(AppModel.self) private var app
    @AppStorage("projectOrder") private var order = ProjectOrder.changed
    @AppStorage("projectKind") private var kind = ProjectKind.all
    @State private var words = ""
    @State private var isSearching = false
    @State private var doomed: Project?

    var body: some View {
        List(selection: Binding(get: { here }, set: { if let place = $0 { go(to: place) } })) { // NATIVE
            if wanted.isEmpty {
                Section {
                    page("Projects", symbol: "square.grid.2x2").tag(Place.projects)
                    page("Examples", symbol: "books.vertical").tag(Place.examples)
                    page("Artifacts", symbol: "doc.richtext").tag(Place.artifacts)
                } header: { gap }
                let pinned = app.projects.filter(\.isPinned)
                if !pinned.isEmpty { Section { ForEach(pinned, content: row) } header: { heading("Pinned") } }
                Section { ForEach(app.projects.shown(kind, by: order, in: .recents), content: row) } header: { heading("Recents") }
            } else {
                Section { ForEach(app.projects.named(wanted), content: row) } header: { gap }
            }
        }
        .listStyle(.sidebar)
        .searchable(text: $words, isPresented: $isSearching, placement: .sidebar, prompt: "Search projects")
        .toolbar {
            ToolbarItem { Button("New project", systemImage: "square.and.pencil") { app.perform(.newProject) }.help(tip(.newProject)) }
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                // As under the field to search in: the list ends here, and nothing of it shows behind the account.
                Divider() // NATIVE
                Button { app.perform(.settings) } label: { AccountLabel().contentShape(.rect) }
                    .buttonStyle(.plain)
                    .padding(8)
                    .help(tip(.settings))
            }
            .background(Theme.canvas)
        }
        .deletesProject($doomed)
        .onChange(of: app.asked, initial: true) {
            guard app.asked == .findProject else { return }
            (app.asked, app.showsProjects, isSearching) = (nil, true, true)
        }
    }

    private var wanted: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var here: Place? {
        if let project = app.goal { return .project(project) }
        return app.isAtProjects ? .projects : app.isAtExamples ? .examples : app.isAtArtifacts ? .artifacts : nil
    }

    private func go(to place: Place) {
        guard place != here else { return }
        switch place {
        case .projects: app.perform(.projects)
        case .examples: app.perform(.examples)
        case .artifacts: app.perform(.artifacts)
        case .project(let id): if let project = app.projects.first(where: { $0.id == id }) { app.choose(.project(project)) }
        }
    }

    /// Keeps the first row off the line under the field to search in, by as much as the system leaves for a heading. Margins of
    /// the list do nothing on a Mac, and room outside it takes the line along.
    private var gap: some View { Color.clear.frame(height: 1).accessibilityHidden(true) }

    private func heading(_ words: String) -> some View { Text(words).systemWords(on: .rows, as: .detail) }

    /// Its symbol stands in the column of the pictures below, so a wide one keeps as far from its word as a narrow one.
    private func page(_ title: String, symbol: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).imageScale(.large).frame(width: picture).accessibilityHidden(true)
            Text(title)
        }
        .systemWords(on: .rows)
    }

    private func row(_ project: Project) -> some View {
        let state = app.activity(in: project.id)?.words ?? (project.isPaused ? "On hold" : nil) ?? app.news(in: project.id)?.words
        return HStack(spacing: 8) {
            StillPicture(piece: .project(project.id), place: .list)
                .frame(width: picture, height: picture)
                .clipShape(.rect(cornerRadius: Theme.pictureRadius))
            VStack(alignment: .leading, spacing: 2) {
                Text(project.name).lineLimit(1)
                if let state { Text(state).styled(.detail).surface(.rows).lineLimit(1) }
            }
            Spacer(minLength: 0)
            if app.activity(in: project.id) != nil { Wheel(size: .mini).accessibilityHidden(true) }
        }
        // Two lines are higher than the picture, and would reach the rows above and below.
        .padding(.vertical, state == nil ? 0 : 4)
        .systemWords(on: .rows)
        .tag(Place.project(project.id))
        .contextMenu {
            PinButton(project: project)
            Button("Project settings", systemImage: "gearshape") { app.projectInSettings = project }
            Divider()
            Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
        }
    }
}
