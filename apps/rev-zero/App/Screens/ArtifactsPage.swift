import RevZeroCore
import SwiftUI

/// Everything that was written down in any project, in one list: what it is, which project it belongs to, and who can see it.
struct ArtifactsPage: View {
    @Environment(AppModel.self) private var app
    @AppStorage("artifactsByProject") private var isByProject = false
    /// Not kept for the next start, where artifacts would seem to be lost.
    @State private var kind = ArtifactKind.all
    @State private var doomed: ArtifactShelf.Line?

    private struct Reading: Hashable {
        var changes: Int
        var isSignedIn: Bool
        var projects: [UUID]
    }

    var body: some View {
        let lines = app.shelf.lines(kind)
        rows(lines)
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, Theme.target)
        .scrollDismissesKeyboard(.interactively)
        .surface(.rows)
        .overlay {
            if lines.isEmpty {
                if app.shelf.isLooking { ProgressView() } else if app.shelf.trouble == nil { nothing }
            }
        }
        .background(Theme.canvas)
        .safeAreaBar(edge: .bottom) { PageBar().overPaper() } // NATIVE: blurs the rows that scroll beneath
        .navigationTitle("Artifacts")
        .toolbarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { choices } }
        .refreshable { await app.lookAtArtifacts() }
        .task(id: Reading(changes: app.reportChanges, isSignedIn: app.account.isSignedIn, projects: app.projects.map(\.id))) { await app.lookAtArtifacts() }
        .confirmationDialog("Delete “\(doomed?.title ?? "")”?", isPresented: Binding(get: { doomed != nil }, set: { if !$0 { doomed = nil } }), titleVisibility: .visible, presenting: doomed) { line in // NATIVE
            Button(line.report == nil ? "Remove from Tau Cloud" : "Delete report", role: .destructive) { delete(line) }
        } message: { line in
            Text(line.report == nil ? "A link to it stops working. The project still has the report." : "A link to it stops working. Earlier versions of the project still have the report.")
        }
    }

    private func rows(_ lines: [ArtifactShelf.Line]) -> some View {
        List { // NATIVE
            Group {
                if isByProject {
                    ForEach(places(in: lines), id: \.id) { place in
                        Text(place.name).styled(.heading).accessibilityAddTraits(.isHeader).padding(.horizontal, 8).padding(.top, Theme.gap)
                        ForEach(lines.filter { $0.place.id == place.id }) { row($0, namesPlace: false) }
                    }
                } else {
                    ForEach(lines) { row($0, namesPlace: true) }
                }
                if let trouble = app.shelf.trouble { Text(trouble).styled(.detail).padding(8) }
            }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: Theme.pad - 8, bottom: 0, trailing: Theme.pad - 8))
        }
    }

    /// In the order in which each has its newest artifact.
    private func places(in lines: [ArtifactShelf.Line]) -> [PlacedArtifact.Place] {
        var seen = Set<String>()
        return lines.map(\.place).filter { seen.insert($0.id).inserted }
    }

    private var choices: some View {
        MenuButton {
            Picker("Show", selection: $kind) {
                Text("All artifacts").tag(ArtifactKind.all)
                Text("With a link").tag(ArtifactKind.linked)
            }
            .pickerStyle(.inline)
            .labelsHidden()
            Section { Toggle("Group by project", isOn: $isByProject) }
        } label: {
            Label("Sort and filter", systemImage: kind == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
        }
        .menuOrder(.fixed)
        .accessibilityValue(kind == .all ? "All artifacts" : "With a link")
    }

    @ViewBuilder private var nothing: some View {
        if kind == .linked {
            ContentUnavailableView { // NATIVE
                Label("Nothing is shared", systemImage: "link")
            } description: {
                Text("Nobody but the people in your projects can see your artifacts.")
            } actions: {
                Button("Show all artifacts") { kind = .all }
            }
        } else {
            ContentUnavailableView("No artifacts yet", systemImage: "doc.richtext", description: Text("Open a project and ask the assistant to write a report: what a shop needs to know, or what it found out about the model.")) // NATIVE
        }
    }

    // MARK: - One of them

    private func row(_ line: ArtifactShelf.Line, namesPlace: Bool) -> some View {
        Button { app.show(line) } label: {
            HStack(spacing: Theme.gap) {
                ReportCover(file: line.report?.pictures.first?.file, side: 128)
                    .frame(width: 56, height: 56)
                    .clipShape(.rect(cornerRadius: Theme.pictureRadius))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.title).styled(.name).lineLimit(2)
                    Text(namesPlace ? "\(line.place.name) · \(line.date.formatted(date: .abbreviated, time: .omitted))" : line.date.formatted(date: .abbreviated, time: .omitted)).styled(.detail).lineLimit(2)
                    if let words = line.stand.words {
                        Text("\(Image(systemName: line.stand == .notKnown ? "questionmark.circle" : "link")) \(words)").styled(.detail).accessibilityLabel(words)
                    }
                }
                Spacer(minLength: 0)
            }
            .multilineTextAlignment(.leading)
            .padding(8)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens it, with who can see it")
        .holdMenu { menu(line) }
    }

    @ViewBuilder private func menu(_ line: ArtifactShelf.Line) -> some View {
        if let link = line.shown?.artifact.link { ShareLink("Share the link", item: link) }
        if let pdf = line.report?.pdf { ShareLink("Share as a PDF", item: pdf) }
        if let project = line.project {
            Button("Open the project", systemImage: "cube") { Task { await app.visit(project) } }
        }
        Divider()
        if line.shown?.artifact.link != nil {
            Button("Turn the link off", systemImage: "link") { act { if let shown = line.shown { _ = try await app.share(shown, false) } } }
        }
        Button("Delete", systemImage: "trash", role: .destructive) { doomed = line }
    }

    private func delete(_ line: ArtifactShelf.Line) {
        act {
            if let report = line.report, let project = line.project { try await app.remove(report, from: project) } else if let shown = line.shown { try await app.remove(shown) }
        }
    }

    private func act(_ change: @escaping () async throws -> Void) {
        Task { do { try await change() } catch { app.problem = message(for: error) } }
    }
}

extension ArtifactStand {
    /// Who can see it, where that is more than the people in the project.
    var words: String? {
        switch self {
        case .private: nil
        case .linked: "Anyone with the link"
        case .linkedOlder: "Anyone with the link, as it was before"
        case .notKnown: "Not known who can see it"
        }
    }
}

/// An artifact that this device knows from Tau only: its project is on another device, or the report is no longer in it.
struct ShownArtifactPage: View {
    @State var shown: PlacedArtifact
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var isAtWork = false
    @State private var isRemoving = false

    var body: some View {
        Form { // NATIVE
            Section {
                Toggle(isOn: Binding(get: { shown.artifact.link != nil }, set: { share($0) })) {
                    HStack {
                        Text("Anyone with the link")
                        Spacer()
                        if isAtWork { ProgressView().accessibilityLabel("Changing who can see it") }
                    }
                }
                .tint(Theme.switchOn)
                .disabled(isAtWork)
                if let link = shown.artifact.link {
                    Link("Open it in the browser", destination: link)
                    ShareLink("Share the link", item: link) // NATIVE
                }
            } header: {
                Text("Link")
            } footer: {
                Text(shown.artifact.link == nil ? "Only you, and people the project is shared with in Tau, can see this artifact." : "The link shows this artifact and its files, without signing in, and nothing else of the project. Turn it off and the link stops working for good.").footnote()
            }
            ArtifactPlaceSection(name: shown.project.name, project: app.projects.first { TauPlace.id(of: $0) == shown.project.id })
            Section {
                Button("Remove from Tau Cloud", role: .destructive) { isRemoving = true }
                    .confirmationDialog("Remove “\(shown.artifact.title)”?", isPresented: $isRemoving, titleVisibility: .visible) { // NATIVE
                        Button("Remove from Tau Cloud", role: .destructive) { remove() }
                    } message: {
                        Text("A link to it stops working. The project still has the report.")
                    }
            } footer: {
                Text("Published \(shown.artifact.published.formatted(date: .long, time: .omitted)).").footnote()
            }
        }
        .page(shown.artifact.title)
    }

    private func share(_ isShared: Bool) {
        guard !isAtWork else { return }
        isAtWork = true
        Task {
            defer { isAtWork = false }
            do { shown = try await app.share(shown, isShared) } catch { app.problem = message(for: error) }
        }
    }

    private func remove() {
        Task {
            do {
                try await app.remove(shown)
                dismiss()
            } catch { app.problem = message(for: error) }
        }
    }
}

/// Which project an artifact belongs to, with the way there unless it is open.
struct ArtifactPlaceSection: View {
    let name: String
    let project: Project?
    @Environment(AppModel.self) private var app

    var body: some View {
        if project == nil || project?.id != app.document?.id {
            Section("Project") {
                if let project {
                    Button(name) {
                        app.reportsInSight = nil
                        Task { await app.visit(project) }
                    }
                    .accessibilityHint("Opens the project")
                } else {
                    Text(name)
                }
            }
        }
    }
}
