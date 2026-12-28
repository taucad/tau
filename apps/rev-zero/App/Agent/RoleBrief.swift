import RevZeroCore

/// What an agent is told about who does what beside it.
///
/// It is written from the core's own topology, which also decides which tools each of them has. So the words and the tools
/// cannot say different things, also not in a team that is added later.
nonisolated extension AgentRole {
    func brief(in topology: Topology) -> String {
        let everyone = Self.reachable(from: [.coordinator, self], in: topology)
        guard everyone.count > 1 else {
            return "You do all the work on the model here: you make, change, look at and check it yourself, with your own tools. \(Self.memory)"
        }
        let lines = everyone.map { role in
            let name = role == self ? "You, \(role.called)," : role.called.prefix(1).uppercased() + String(role.called.dropFirst())
            return "- \(name) \(role.part(in: topology, isReader: role == self))"
        }
        let end = roleLeads(topology: topology, role: rawValue)
            ? "So every look at the model, every measurement and every change, however small, is a task you give to somebody else. Never say that you will do one yourself, never write a model or a part of one in your words to others, and go by their reports: do not state a size or a fault that nobody reported."
            : "You are the one who does it: use your tools, and leave nothing for the one that started you to do."
        return "Who does what in this project. The app holds everyone to it:\n\(lines.joined(separator: "\n"))\n\(end) \(Self.memory)"
    }

    /// The core gives it to every role.
    private static let memory = "You can always read the project memory and write to it. Read what bears on your work before you begin, and save what others will need to know later."

    private var called: String {
        switch self {
        case .coordinator: "the assistant the person talks with"
        case .thread: "a thread"
        case .builder: "a builder"
        case .reader: "a reader"
        case .inspector: "an inspector"
        }
    }

    /// What it does, to follow its name. `isReader` when it is the one that reads this.
    private func part(in topology: Topology, isReader: Bool) -> String {
        let uses = roleUses(topology: topology, role: rawValue)
        func can(_ permission: Permission) -> Bool { permits(grants: uses, needs: permissionBit(permission: permission)) }
        let deeds: [(Permission, String)] = [(.change, "change the model"), (.read, "read its text"), (.look, "look at or measure it")]
        let does = deeds.filter { can($0.0) }.map(\.1)
        guard roleLeads(topology: topology, role: rawValue) else {
            return "\(isReader ? "do the work yourself and start" : "does the work itself and starts") nobody. \(isReader ? "You" : "It") can \(Self.list(does, "and"))."
        }
        let starts = Self.list(started(in: topology).map(\.called), "or")
        let cannot = Self.list(deeds.filter { !can($0.0) }.map(\.1), "or")
        return "only \(isReader ? "lead. You" : "leads. It") can start \(starts), and \(isReader ? "have" : "has") no tool to \(cannot)."
    }

    /// In English whatever language the device has, as all that a model is told.
    private static func list(_ words: [String], _ last: String) -> String {
        words.count < 2 ? words.joined() : "\(words.dropLast().joined(separator: ", ")) \(last) \(words.last ?? "")"
    }

    private func started(in topology: Topology) -> [AgentRole] {
        let starts = topology.roles[Int(rawValue)].starts
        return Self.allCases.filter { starts & (1 << $0.rawValue) != 0 }
    }

    /// These and everyone they can start, in the order of their layers.
    private static func reachable(from first: Set<AgentRole>, in topology: Topology) -> [AgentRole] {
        var all = first
        // An agent starts only roles of a greater layer, and these are in that order.
        for role in allCases where all.contains(role) { all.formUnion(role.started(in: topology)) }
        return allCases.filter(all.contains)
    }
}
