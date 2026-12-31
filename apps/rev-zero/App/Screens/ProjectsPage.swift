import SwiftUI

/// Every project as a picture, and one place to ask for the next. The app opens here.
struct ProjectsPage: View {
    /// The list stands beside it and carries the name already.
    let isBesideList: Bool
    @Environment(AppModel.self) private var app
    @AppStorage("projectOrder") private var order = ProjectOrder.changed
    @State private var isSearching = false
    @State private var words = ""
    /// The projects that are picked, while projects are being picked.
    @State private var picked: Set<UUID>?
    @FocusState private var isTyping: Bool

    var body: some View {
        PiecePage {
            ForEach(projects) { project in
                PieceTile(.project(project), pick: picked.map { picked in PieceTile.Pick(isPicked: picked.contains(project.id)) { toggle(project) } })
            }
        } bar: {
            ZStack {
                if picked != nil {
                    PickedBar(projects: app.projects.filter { picked?.contains($0.id) == true }) { picked = nil }.transition(.opacity)
                } else if isSearching {
                    SearchBar(hint: "Search projects", words: $words, isTyping: $isTyping, close: endSearch).transition(.opacity)
                } else {
                    PageBar().transition(.opacity)
                }
            }
            .animation(Theme.quick, value: isSearching)
            .animation(Theme.quick, value: picked == nil)
        }
        .onChange(of: projects.map(\.id), initial: true) { app.stills.expect($1.compactMap { app.still(of: .project($0)) }) }
        .overlay { if projects.isEmpty { nothing } }
        .navigationTitle(isBesideList ? "Projects" : "")
        .toolbar {
            if !isBesideList {
                ToolbarItem(placement: .principal) { Wordmark() } // lint: allow a picture of one width, which fits everywhere (`WORDMARK` in bar.rs)
            }
            // While some are picked nothing may take them out of sight.
            if picked == nil {
                ToolbarItemGroup(placement: .topBarTrailing) { // NATIVE: the system puts both in one capsule
                    Button("Search projects", systemImage: "magnifyingglass", action: search)
                        // The voice has the place of the search.
                        .disabled(app.conversation.isOn || app.dictation.phase != .idle)
                    choices
                }
            }
        }
        .onChange(of: app.isDrawerOpen) { if $1 { isTyping = false } }
        #if os(iOS)
        // A Mac searches in its sidebar.
        .onChange(of: app.asked, initial: true) {
            guard app.asked == .findProject else { return }
            app.asked = nil
            if !isSearching { search() }
        }
        #endif
        #if DEBUG
        .task { await Demo.arrange(search: { isSearching = true; words = $0 }, pick: { picked = Set(projects.prefix($0).map(\.id)) }) }
        #endif
    }

    private var choices: some View {
        @Bindable var app = app
        return MenuButton {
            Picker("Show", selection: $app.projectKind) {
                ForEach(ProjectKind.allCases) { Label($0.title, systemImage: $0.symbol).tag($0) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
            Picker("Sort by", systemImage: "arrow.up.arrow.down", selection: $order) { ForEach(ProjectOrder.allCases) { Text($0.title).tag($0) } }
                .pickerStyle(.menu)
            Section {
                Button("Select projects", systemImage: "checkmark.circle") {
                    endSearch()
                    picked = []
                }
            }
        } label: {
            Label("Sort and filter", systemImage: app.projectKind.filterSymbol)
        }
        .menuOrder(.fixed)
        .accessibilityValue("\(order.title), \(app.projectKind.title)")
    }

    // MARK: - What is shown

    private var wanted: String { isSearching ? words.trimmingCharacters(in: .whitespacesAndNewlines) : "" }

    /// Pinned ones first, as in the list. A search looks through all of them, whatever is left out otherwise.
    private var projects: [Project] {
        let found = wanted.isEmpty ? app.projects.filter(app.projectKind.holds) : app.projects.named(wanted)
        let sorted = order.sorted(found)
        return sorted.filter(\.isPinned) + sorted.filter { !$0.isPinned }
    }

    private var nothing: some View {
        VStack(spacing: Theme.gap) {
            if !wanted.isEmpty {
                Text("No project is called that.")
            } else {
                Text(app.projectKind == .pinned ? "Nothing is pinned. \(ThisDevice.hold) a project to pin it." : "None of this kind.")
                Button("Show all projects") { app.projectKind = .all }.styled(.action).frame(minHeight: Theme.target)
            }
        }
        .styled(.words, .back)
        .multilineTextAlignment(.center)
        .padding(Theme.pad)
    }

    // MARK: - Searching and picking

    private func search() {
        isSearching = true
        // The field takes the keyboard when it appears, and here when it is there already.
        isTyping = true
    }

    private func endSearch() {
        isTyping = false
        isSearching = false
        words = ""
    }

    private func toggle(_ project: Project) {
        if picked?.remove(project.id) == nil { picked?.insert(project.id) }
    }
}

/// The field to search in, where the bar to ask in was, with the way back to it.
// CUSTOM: the system's field would stand in a row above that bar.
struct SearchBar: View {
    let hint: String
    @Binding var words: String
    let isTyping: FocusState<Bool>.Binding
    let close: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").symbol(in: Theme.target).accessibilityHidden(true)
                TextField(hint, text: $words)
                    .focused(isTyping)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
            }
            .padding(.horizontal, 14)
            .frame(minHeight: Theme.row)
            .background(Theme.card, in: .capsule)
            .overlay { Capsule().strokeBorder(Theme.line) }
            .contentShape(.capsule)
            .onTapGesture { isTyping.wrappedValue = true }
            RoundButton("Close search", symbol: "xmark", side: Theme.row, action: close) // lint: allow it ends the row at the bottom
        }
        .padding(.horizontal, Theme.pad)
        .bottomRow()
        .frame(maxWidth: Theme.barWidth)
        .onAppear { isTyping.wrappedValue = true }
        .accessibilityAction(.escape, close)
    }
}

/// What can be done to the projects that are picked.
private struct PickedBar: View {
    let projects: [Project]
    let done: () -> Void
    @Environment(AppModel.self) private var app
    @State private var isAsking = false

    /// With one that is not pinned among them, all are pinned.
    private var pins: Bool { !projects.allSatisfy(\.isPinned) || projects.isEmpty }

    var body: some View {
        HStack(spacing: 8) {
            ButtonGroup {
                GroupButton(pins ? "Pin" : "Unpin", symbol: pins ? "pin" : "pin.slash", side: Theme.row, action: pin)
                GroupButton("Delete", symbol: "trash", side: Theme.row) { isAsking = true }
                    .confirmationDialog(projects.count == 1 ? "Delete 1 project?" : "Delete \(projects.count) projects?", isPresented: $isAsking, titleVisibility: .visible) { // NATIVE
                        Button(projects.count == 1 ? "Delete project" : "Delete projects", role: .destructive, action: delete)
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text(app.loss(of: projects))
                    }
            }
            .disabled(projects.isEmpty)
            Text(projects.isEmpty ? "Select projects" : "\(projects.count) selected")
                .styled(.words)
                .surface(.bar)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(maxWidth: .infinity)
            RoundButton("Done", symbol: "xmark", side: Theme.row, action: done) // lint: allow it ends the row at the bottom
        }
        .padding(.horizontal, Theme.pad)
        .bottomRow()
        .frame(maxWidth: Theme.barWidth)
        .accessibilityAction(.escape, done)
    }

    private func pin() {
        let pins = self.pins
        Task { [app, projects] in for project in projects { await app.pin(project, pins) } }
        done()
    }

    private func delete() {
        Task { [app, projects] in for project in projects { await app.delete(project) } }
        done()
    }
}
