import RevZeroCore
import SwiftUI

/// Every project by name and turning model: the pinned ones, then the rest. It also holds
/// the way to the account and to a new project.
struct ProjectList: View {
    /// Beside the model on a wide screen, and not underneath it on a phone.
    let isBeside: Bool
    @Environment(AppModel.self) private var app
    @AppStorage("pinnedAreShown") private var showsPinned = true
    @AppStorage("projectOrder") private var order = ProjectOrder.changed
    @AppStorage("projectKind") private var kind = ProjectKind.all
    @State private var showsAll = false
    @State private var showsAllPinned = false
    @State private var isSearching = false
    @State private var words = ""
    @State private var doomed: Project?
    @FocusState private var isTyping: Bool

    /// Enough to find what was made lately. The rest is one tap away.
    private var few: Int { isBeside ? 12 : 8 }
    private var fewPinned: Int { isBeside ? 10 : 5 }

    var body: some View {
        List { // NATIVE
            if wanted.isEmpty {
                home
                examples
                artifacts
                pinned
                recents
            } else {
                results
            }
        }
        .plainRows(underBar: false)
        // The first row is as far from the bar as from the side.
        .contentMargins(.top, rowEdge, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, Theme.target)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .top) { // NATIVE: blurs the rows that scroll beneath
            VStack(spacing: 0) {
                header
                if isSearching { searchField.padding(.bottom, 8) }
            }
            .padding(.horizontal, Theme.pad)
        }
        .safeAreaBar(edge: .bottom) { footer }
        .animation(Theme.quick, value: isSearching)
        .animation(Theme.quick, value: showsPinned)
        .animation(Theme.quick, value: showsAll)
        .animation(Theme.quick, value: showsAllPinned)
        .deletesProject($doomed)
    }

    // MARK: - Around the list

    private var header: some View {
        HStack(spacing: 0) {
            Wordmark()
            Spacer()
            ButtonGroup {
                GroupButton("Search projects", symbol: "magnifyingglass", action: search)
                // On a phone the rest of the open screen is the way back.
                if isBeside { GroupButton("Hide projects", symbol: "sidebar.left") { app.showsProjects = false } }
            }
        }
        .topRow()
    }

    private var footer: some View {
        HStack {
            Button { app.showsSettings = true } label: {
                Group {
                    if let initials = app.account.initials { Text(initials) } else { Image(systemName: "person") }
                }
                .symbol(in: Theme.target)
                .frame(width: Theme.target, height: Theme.target)
                .background(Theme.card, in: .circle)
                .overlay { Circle().strokeBorder(Theme.line) }
                .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Account and settings")
            .accessibilityShowsLargeContentViewer { Label("Account and settings", systemImage: "person") }
            Spacer()
            Button { Task { await app.startNew() } } label: {
                Group {
                    if isBeside {
                        Image(systemName: "square.and.pencil").symbol(in: Theme.target, .filled).frame(width: Theme.target)
                    } else {
                        Label("New project", systemImage: "plus").styled(.action, .filled).padding(.horizontal, 20)
                    }
                }
                .frame(height: Theme.target)
                .background(Theme.accent, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New project")
            .accessibilityShowsLargeContentViewer { Label("New project", systemImage: "square.and.pencil") }
        }
        .padding(.horizontal, Theme.pad)
        .bottomRow()
        // The row has one height. Larger text is held down for a moment to be read.
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    // CUSTOM: the system puts its field at the bottom, where the bar to ask in is.
    private var searchField: some View {
        HStack(spacing: 0) {
            TextField("Search projects", text: $words)
                .focused($isTyping)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .padding(.leading, Theme.pad)
            GroupButton("Close search", symbol: "xmark") {
                words = ""
                isSearching = false
            }
        }
        .background(Theme.card, in: .capsule)
        .overlay { Capsule().strokeBorder(Theme.line) }
        .onAppear { isTyping = true }
    }

    private func search() {
        words = ""
        isSearching.toggle()
    }

    // MARK: - Sections

    private var wanted: String { isSearching ? words.trimmingCharacters(in: .whitespacesAndNewlines) : "" }

    /// The page of all of them.
    private var home: some View {
        place("Projects", symbol: "square.grid.2x2", isOpen: app.isAtProjects) { Task { await app.showProjects() } }
    }

    /// The page of finished models.
    private var examples: some View {
        place("Examples", symbol: "books.vertical", isOpen: app.isAtExamples) { Task { await app.showExamples() } }
    }

    /// The page of everything that was written down in any project, and who can see it.
    private var artifacts: some View {
        place("Artifacts", symbol: "doc.richtext", isOpen: app.isAtArtifacts) { Task { await app.showArtifacts() } }
    }

    private func place(_ title: String, symbol: String, isOpen: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: Theme.gap) {
                Image(systemName: symbol).frame(width: Theme.picture)
                Text(title).styled(.name)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .frame(minHeight: Theme.target)
            .background(isOpen ? Theme.fill : .clear, in: .rect(cornerRadius: Theme.rowRadius))
            .contentShape(.rect(cornerRadius: Theme.rowRadius))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOpen ? .isSelected : [])
        .plainRow()
    }

    @ViewBuilder private var pinned: some View {
        let projects = app.projects.filter(\.isPinned)
        if !projects.isEmpty {
            Button { showsPinned.toggle() } label: {
                HStack {
                    Text("Pinned")
                    Spacer()
                    Image(systemName: "chevron.up").rotationEffect(.degrees(showsPinned ? 0 : 180)).frame(width: Theme.target)
                }
                .sectionTitle()
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isHeader)
            .accessibilityValue(showsPinned ? "Expanded" : "Collapsed")
            .plainRow()
            if showsPinned {
                ForEach(showsAllPinned ? projects : Array(projects.prefix(fewPinned))) { row($0) }
                if projects.count > fewPinned {
                    more(showsAllPinned ? "Show fewer" : "Show all \(projects.count)", symbol: showsAllPinned ? "chevron.up" : "chevron.down") {
                        showsAllPinned.toggle()
                    }
                }
            }
        }
    }

    @ViewBuilder private var recents: some View {
        let projects = recent
        HStack {
            Text("Recents").accessibilityAddTraits(.isHeader)
            Spacer()
            MenuButton {
                Picker("Sort by", selection: $order) { OrderChoices() }
                Picker("Show", selection: $kind) { ForEach(ProjectKind.inList) { Text($0.title).tag($0) } }
            } label: {
                Image(systemName: kind.filterSymbol)
                    .frame(width: Theme.target, height: Theme.target)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Sort and filter")
            .accessibilityValue("\(order.title), \(kind.title)")
        }
        .sectionTitle()
        .plainRow()
        ForEach(showsAll ? projects : Array(projects.prefix(few))) { row($0) }
        if projects.count > few {
            more(showsAll ? "Show fewer" : "View all", symbol: showsAll ? "chevron.up" : "chevron.down") { showsAll.toggle() }
        } else if projects.isEmpty, app.isLoaded {
            note(app.projects.isEmpty ? "What you make will be here." : kind == .all ? "Everything is pinned." : "None of this kind.")
        }
    }

    @ViewBuilder private var results: some View {
        let found = app.projects.named(wanted)
        ForEach(found) { row($0) }
        if found.isEmpty { note("No project is called that.") }
    }

    private func more(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                Image(systemName: symbol).imageScale(.small)
                Spacer(minLength: 0)
            }
            .sectionTitle()
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .plainRow()
    }

    private func note(_ text: String) -> some View {
        Text(text).styled(.words, .back).surface(.rows).padding(.horizontal, 8).plainRow()
    }

    private var recent: [Project] { app.projects.shown(kind, by: order, in: .recents) }

    // MARK: - A project

    private func row(_ project: Project) -> some View {
        let isOpen = project.id == app.goal
        let activity = app.activity(in: project.id)
        let isArriving = app.opening == project.id && app.elsewhere[project.id] != nil
        let state = activity?.words ?? (project.isPaused ? "On hold" : nil) ?? app.news(in: project.id)?.words ?? (isArriving ? "Downloading" : nil)
        return Button { app.choose(.project(project)) } label: {
            HStack(spacing: Theme.gap) {
                TurningPicture(project: project.id, store: app.store, version: app.pictures[project.id, default: 0], away: app.elsewhere[project.id] == nil ? nil : app.still(of: .project(project.id)), open: app.document?.id)
                VStack(alignment: .leading, spacing: 2) {
                    Text(project.name).styled(.name).lineLimit(state == nil ? 2 : 1)
                    if let state {
                        Text(state).styled(.detail).lineLimit(1)
                            .contentTransition(.opacity).transition(.opacity)
                    }
                }
                Spacer(minLength: 0)
                if activity != nil || isArriving { Wheel().accessibilityHidden(true) }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(isOpen ? Theme.fill : .clear, in: .rect(cornerRadius: Theme.rowRadius))
            .contentShape(.rect(cornerRadius: Theme.rowRadius))
            .animation(Theme.quick, value: state)
        }
        .buttonStyle(.plain)
        .accessibilityValue(state.map { Text($0) } ?? Text(project.updatedAt, format: .relative(presentation: .named)))
        .accessibilityAddTraits(isOpen ? .isSelected : [])
        .swipeActions(edge: .leading) { PinButton(project: project).tint(.gray) }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            // Not marked destructive, or the row would leave before the question is answered.
            Button("Delete", systemImage: "trash") { doomed = project }.tint(Theme.warning)
        }
        .picksUp(.project(project.id), in: .list)
        .plainRow()
    }
}

/// From the edge of the list to what is drawn behind an open row.
private let rowEdge: CGFloat = 8

private extension View {
    /// Without the list's own lines, colours and margins.
    func plainRow() -> some View {
        listRowInsets(EdgeInsets(top: 0, leading: rowEdge, bottom: 0, trailing: rowEdge))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }

    func sectionTitle() -> some View {
        styled(.words, .back).surface(.rows).padding(.leading, 8).frame(minHeight: Theme.target)
    }
}
