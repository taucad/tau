import Foundation

/// How projects are sorted, in the list and on the page.
enum ProjectOrder: String, CaseIterable, Identifiable {
    case changed, made, name
    var id: String { rawValue }
    var title: String {
        switch self {
        case .changed: "Last changed"
        case .made: "Newest"
        case .name: "Name"
        }
    }

    /// The store lists them by their last change.
    func sorted(_ projects: [Project]) -> [Project] {
        switch self {
        case .changed: projects
        case .made: projects.sorted { $0.createdAt > $1.createdAt }
        case .name: projects.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
    }
}

/// Which projects are shown.
enum ProjectKind: String, CaseIterable, Identifiable {
    case all, pinned, single, assembly
    /// The list has the pinned ones in a part of their own.
    static let inList: [ProjectKind] = [.all, .single, .assembly]

    var id: String { rawValue }
    var title: String {
        switch self {
        case .all: "All projects"
        case .pinned: "Pinned"
        case .single: "Single models"
        case .assembly: "Assemblies"
        }
    }
    var symbol: String {
        switch self {
        case .all: "square.grid.2x2"
        case .pinned: "pin"
        case .single: "cube"
        case .assembly: "square.stack.3d.up"
        }
    }

    func holds(_ project: Project) -> Bool {
        switch self {
        case .all: true
        case .pinned: project.isPinned
        case .single: !project.isAssembly
        case .assembly: project.isAssembly
        }
    }

    /// The button that opens the choice is filled while something is left out.
    var filterSymbol: String { self == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill" }
}

extension [Project] {
    /// Those whose name has these words in it.
    func named(_ words: String) -> [Project] { filter { $0.name.localizedStandardContains(words) } }
}
