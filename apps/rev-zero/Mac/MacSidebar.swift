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
    private let way = UserDefaults.standard.integer(forKey: "way")
    @State private var words = ""
    @State private var isSearching = false
    @State private var doomed: Project?

    var body: some View {
        List(selection: Binding(get: { here }, set: { if let place = $0 { go(to: place) } })) { // NATIVE
            if way == 3 { Color.clear.frame(height: 8).listRowInsets(EdgeInsets()).selectionDisabled() }
            if wanted.isEmpty {
                Section {
                    page("Projects", symbol: "square.grid.2x2").tag(Place.projects)
                    page("Examples", symbol: "books.vertical").tag(Place.examples)
                    page("Artifacts", symbol: "doc.richtext").tag(Place.artifacts)
                } header: {
                    switch way {
                    case 1: Color.clear.frame(height: 1).listRowInsets(EdgeInsets())
                    case 2: Color.clear.frame(height: 1).padding(.vertical, -5)
                    case 4: Color.clear.frame(height: 1)
                    case 7: Color.clear.frame(height: 8).listRowInsets(EdgeInsets())
                    default: EmptyView()
                    }
                }
                let pinned = app.projects.filter(\.isPinned)
                if !pinned.isEmpty { Section { ForEach(pinned, content: row) } header: { heading("Pinned") } }
                Section { ForEach(order.sorted(app.projects.filter { !$0.isPinned && kind.holds($0) }), content: row) } header: { heading("Recents") }
            } else {
                ForEach(app.projects.named(wanted), content: row)
            }
        }
        .listStyle(.sidebar)
        // The first row and the last keep off the lines above and below the list, also when one is chosen and filled.
        .modifier(Inset(way: way))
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
        let state = app.activity(in: project.id)?.words ?? (project.isPaused ? "Paused" : nil) ?? app.news(in: project.id)?.words
        return HStack(spacing: 8) {
            StillPicture(piece: .project(project.id), place: .list)
                .frame(width: picture, height: picture)
                .clipShape(.rect(cornerRadius: Theme.pictureRadius))
            VStack(alignment: .leading, spacing: 2) {
                Text(project.name).lineLimit(1)
                if let state { Text(state).styled(.detail).surface(.rows).lineLimit(1) }
            }
            Spacer(minLength: 0)
            if app.activity(in: project.id) != nil { ProgressView().controlSize(.mini).accessibilityHidden(true) }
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

private struct Inset: ViewModifier {
    let way: Int

    func body(content: Content) -> some View {
        switch way {
        case 3: content.environment(\.defaultMinListRowHeight, 1)
        case 4, 7: content.environment(\.defaultMinListHeaderHeight, 1)
        case 5: content.safeAreaPadding(.top, 8).scrollEdgeEffectStyle(.soft, for: .top)
        case 6: content.safeAreaInset(edge: .top, spacing: 0) { Divider().frame(height: 8, alignment: .top) }.scrollEdgeEffectStyle(.soft, for: .top)
        default: content
        }
    }
}
