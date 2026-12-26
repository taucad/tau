import SwiftUI

/// Every project by name and turning model: the pinned ones, then the rest. It also holds
/// the way to the account and to a new project.
struct ProjectList: View {
    /// Beside the model on a wide screen, and not underneath it on a phone.
    let isBeside: Bool
    @Environment(AppModel.self) private var app
    @AppStorage("pinnedAreShown") private var showsPinned = true
    @AppStorage("projectOrder") private var order = Order.changed
    @AppStorage("projectKind") private var kind = Kind.all
    @State private var showsAll = false
    @State private var showsAllPinned = false
    @State private var isSearching = false
    @State private var words = ""
    @State private var doomed: Project?
    @FocusState private var isTyping: Bool

    private enum Order: String, CaseIterable, Identifiable {
        case changed, made, name
        var id: String { rawValue }
        var title: String {
            switch self {
            case .changed: "Last changed"
            case .made: "Newest"
            case .name: "Name"
            }
        }
    }

    private enum Kind: String, CaseIterable, Identifiable {
        case all, single, assembly
        var id: String { rawValue }
        var title: String {
            switch self {
            case .all: "All projects"
            case .single: "Single models"
            case .assembly: "Assemblies"
            }
        }
    }

    /// Enough to find what was made lately. The rest is one tap away.
    private var few: Int { isBeside ? 12 : 8 }
    private var fewPinned: Int { isBeside ? 10 : 5 }

    var body: some View {
        List { // NATIVE
            if wanted.isEmpty {
                examples
                pinned
                recents
            } else {
                results
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, Theme.target)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .top) { // NATIVE: blurs the rows that scroll beneath
            VStack(spacing: 8) {
                header
                if isSearching { searchField }
            }
            .padding(.horizontal, Theme.pad)
            .padding(.bottom, 8)
        }
        .safeAreaBar(edge: .bottom) { footer }
        .animation(Theme.quick, value: isSearching)
        .animation(Theme.quick, value: showsPinned)
        .animation(Theme.quick, value: showsAll)
        .animation(Theme.quick, value: showsAllPinned)
        .confirmationDialog(
            "Delete “\(doomed?.name ?? "")”?", isPresented: Binding(get: { doomed != nil }, set: { if !$0 { doomed = nil } }),
            titleVisibility: .visible, presenting: doomed
        ) { project in
            Button("Delete project", role: .destructive) { Task { await app.delete(project) } }
        } message: { _ in
            Text("It exists only on this device, so this cannot be undone.")
        }
    }

    // MARK: - Around the list

    private var header: some View {
        HStack(spacing: 0) {
            Text("Rev0").font(.title2.weight(.bold)).accessibilityAddTraits(.isHeader)
            Spacer()
            HStack(spacing: 0) {
                iconButton("Search projects", symbol: "magnifyingglass", action: search)
                // On a phone the rest of the open screen is the way back.
                if isBeside { iconButton("Hide projects", symbol: "sidebar.left") { app.showsProjects = false } }
            }
            .glassEffect(.regular.interactive(), in: .capsule) // NATIVE: Liquid Glass
        }
        .padding(.top, 8)
    }

    private func iconButton(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .frame(width: Theme.target, height: Theme.target)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityShowsLargeContentViewer { Label(title, systemImage: symbol) }
    }

    private var footer: some View {
        HStack {
            Button { app.showsSettings = true } label: {
                Group {
                    if let initials { Text(initials).font(.system(size: 15, weight: .semibold)) } else { Image(systemName: "person") }
                }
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
                        Image(systemName: "square.and.pencil").font(.system(size: 17, weight: .medium)).frame(width: Theme.target)
                    } else {
                        Label("New project", systemImage: "plus").fontWeight(.medium).padding(.horizontal, 20)
                    }
                }
                .foregroundStyle(Theme.onAccent)
                .frame(minHeight: isBeside ? Theme.target : 52)
                .background(Theme.accent, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New project")
            .accessibilityShowsLargeContentViewer { Label("New project", systemImage: "square.and.pencil") }
        }
        .padding(.horizontal, Theme.pad)
        .padding(.vertical, 8)
        // The row has one height. Larger text is held down for a moment to be read.
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    /// Of the person who is signed in.
    private var initials: String? {
        guard app.account.isSignedIn, let name = app.account.name else { return nil }
        let letters = name.split(separator: " ").prefix(2).compactMap(\.first)
        return letters.isEmpty ? nil : String(letters).uppercased()
    }

    // CUSTOM: the system puts its field at the bottom, where the bar to ask in is.
    private var searchField: some View {
        HStack(spacing: 0) {
            TextField("Search projects", text: $words)
                .focused($isTyping)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .padding(.leading, Theme.pad)
            iconButton("Close search", symbol: "xmark") {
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

    private var examples: some View {
        Button { app.showsExamples = true } label: {
            HStack(spacing: Theme.gap) {
                Image(systemName: "books.vertical").frame(width: Theme.picture)
                Text("Examples")
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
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
            Menu { // NATIVE
                Picker("Sort by", selection: $order) { ForEach(Order.allCases) { Text($0.title).tag($0) } }
                Picker("Show", selection: $kind) { ForEach(Kind.allCases) { Text($0.title).tag($0) } }
            } label: {
                Image(systemName: kind == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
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
        let found = app.projects.filter { $0.name.localizedStandardContains(wanted) }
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
        Text(text).font(.subheadline).foregroundStyle(.secondary).padding(.horizontal, 8).plainRow()
    }

    /// The store lists them by their last change.
    private var recent: [Project] {
        let projects = app.projects.filter { !$0.isPinned && (kind == .all || $0.isAssembly == (kind == .assembly)) }
        return switch order {
        case .changed: projects
        case .made: projects.sorted { $0.createdAt > $1.createdAt }
        case .name: projects.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
    }

    // MARK: - A project

    private func row(_ project: Project) -> some View {
        let isOpen = project.id == (app.opening ?? app.document?.id)
        return Button { Task { await app.visit(project) } } label: {
            HStack(spacing: Theme.gap) {
                TurningPicture(project: project.id, store: app.store, version: app.pictures[project.id, default: 0], open: app.document?.id)
                Text(project.name).lineLimit(2)
                Spacer(minLength: 0)
                // The assistant works in the open project only.
                if isOpen, app.agent.isWorking { ProgressView().accessibilityLabel("The assistant is working") }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(isOpen ? Theme.fill : .clear, in: .rect(cornerRadius: 14))
            .contentShape(.rect(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityValue(Text(project.updatedAt, format: .relative(presentation: .named)))
        .accessibilityAddTraits(isOpen ? .isSelected : [])
        .swipeActions(edge: .leading) { pinButton(project).tint(.gray) }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            // Not marked destructive, or the row would leave before the question is answered.
            Button("Delete", systemImage: "trash") { doomed = project }.tint(Theme.warning)
        }
        .contextMenu {
            pinButton(project)
            Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
        }
        .plainRow()
    }

    private func pinButton(_ project: Project) -> some View {
        Button(project.isPinned ? "Unpin" : "Pin", systemImage: project.isPinned ? "pin.slash" : "pin") {
            Task {
                await app.pin(project, !project.isPinned)
            }
        }
    }
}

private extension View {
    /// Without the list's own lines, colours and margins.
    func plainRow() -> some View {
        listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }

    func sectionTitle() -> some View {
        font(.subheadline).foregroundStyle(.secondary).padding(.leading, 8).frame(minHeight: Theme.target)
    }
}
