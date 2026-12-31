import RevZeroCore
import SwiftUI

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

    fileprivate var core: ShownOrder {
        switch self {
        case .changed: .changed
        case .made: .made
        case .name: .name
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

    fileprivate var core: ShownKind {
        switch self {
        case .all: .all
        case .pinned: .pinned
        case .single: .single
        case .assembly: .assembly
        }
    }

    /// The button that opens the choice is filled while something is left out.
    var filterSymbol: String { self == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill" }
}

/// The orders, as the lines of a menu.
struct OrderChoices: View {
    var body: some View { ForEach(ProjectOrder.allCases) { Text($0.title).tag($0) } }
}

/// The store lists them by their last change.
extension [Project] {
    /// Those that are shown there. The core says which, and in what order.
    func shown(_ kind: ProjectKind, by order: ProjectOrder, in place: ShownIn) -> [Project] {
        var names = [Int](repeating: 0, count: count)
        if order == .name {
            let byName = indices.sorted { self[$0].name.localizedStandardCompare(self[$1].name) == .orderedAscending }
            for (name, at) in byName.enumerated() { names[at] = name }
        }
        let projects = zip(self, names).map { project, name in
            ShownProject(
                isPinned: project.isPinned, isAssembly: project.isAssembly,
                made: Int64((project.createdAt.timeIntervalSince1970 * 1_000).rounded()), name: UInt32(name)
            )
        }
        return arrangeProjects(projects: projects, kind: kind.core, order: order.core, place: place).map { self[Int($0)] }
    }

    /// Those whose name has these words in it.
    func named(_ words: String) -> [Project] { filter { $0.name.localizedStandardContains(words) } }
}
