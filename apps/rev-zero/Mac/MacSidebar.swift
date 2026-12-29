import RevZeroCore
import SwiftUI

/// Every project by name, as a list of the system's: arrow keys go through it, and a right click says what can be done.
struct MacSidebar: View {
    private enum Place: Hashable { case projects, examples, project(UUID) }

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
                    Label("Projects", systemImage: "square.grid.2x2").tag(Place.projects)
                    Label("Examples", systemImage: "books.vertical").tag(Place.examples)
                }
                let pinned = app.projects.filter(\.isPinned)
                if !pinned.isEmpty { Section("Pinned") { ForEach(pinned, content: row) } }
                Section("Recents") { ForEach(order.sorted(app.projects.filter { !$0.isPinned && kind.holds($0) }), content: row) }
            } else {
                ForEach(app.projects.named(wanted), content: row)
            }
        }
        .listStyle(.sidebar)
        .searchable(text: $words, isPresented: $isSearching, placement: .sidebar, prompt: "Search projects")
        .toolbar {
            ToolbarItem { Button("New project", systemImage: "square.and.pencil") { app.perform(.newProject) }.help(tip(.newProject)) }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button { app.perform(.settings) } label: { AccountLabel().contentShape(.rect) }
                .buttonStyle(.plain)
                .padding(8)
                .help(tip(.settings))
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
        return app.isAtProjects ? .projects : app.isAtExamples ? .examples : nil
    }

    private func go(to place: Place) {
        guard place != here else { return }
        switch place {
        case .projects: app.perform(.projects)
        case .examples: app.perform(.examples)
        case .project(let id): if let project = app.projects.first(where: { $0.id == id }) { app.choose(.project(project)) }
        }
    }

    private func row(_ project: Project) -> some View {
        let state = app.activity(in: project.id)?.words ?? (project.isPaused ? "Paused" : nil) ?? app.news(in: project.id)?.words
        return HStack(spacing: 8) {
            StillPicture(piece: .project(project.id), place: .list)
                .frame(width: 28, height: 28)
                .clipShape(.rect(cornerRadius: Theme.pictureRadius))
            VStack(alignment: .leading, spacing: 0) {
                Text(project.name).lineLimit(1)
                if let state { Text(state).styled(.detail).surface(.rows).lineLimit(1) }
            }
            Spacer(minLength: 0)
            if app.activity(in: project.id) != nil { ProgressView().controlSize(.mini).accessibilityHidden(true) }
        }
        .tag(Place.project(project.id))
        .contextMenu {
            PinButton(project: project)
            Button("Project settings", systemImage: "gearshape") { app.projectInSettings = project }
            Divider()
            Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
        }
    }
}

/// What a tooltip says: the name and the key.
func tip(_ act: Act) -> String {
    guard let shortcut = actShortcut(act: act) else { return act.title }
    let key = Character(UnicodeScalar(shortcut.key)).uppercased()
    return "\(act.title) (\(shortcut.option ? "⌥" : "")\(shortcut.shift ? "⇧" : "")⌘\(key))"
}
