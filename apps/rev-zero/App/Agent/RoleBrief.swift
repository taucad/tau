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
        return "Who does what in this project. The app holds everyone to it:\n\(lines.joined(separator: "\n"))\n\(end(in: topology)) \(isHelper(in: topology) ? Self.reading : Self.memory)"
    }

    private static let memory = "You can always read the project memory and write to it. Read what bears on your work before you begin, and save what others will need to know later."
    private static let reading = "You can always read the project memory. Put what is worth keeping for later into your report, and the one that started you saves it."

    private var called: String {
        switch self {
        case .coordinator: "the assistant the person talks with"
        case .thread: "a thread"
        case .worker: "a worker"
        case .helper: "a helper"
        }
    }

    private func can(_ permission: Permission, in topology: Topology) -> Bool {
        permits(grants: roleUses(topology: topology, role: rawValue), needs: permissionBit(permission: permission))
    }

    private func leads(in topology: Topology) -> Bool { roleLeads(topology: topology, role: rawValue) }

    /// Whether it only finds things out.
    private func isHelper(in topology: Topology) -> Bool { !leads(in: topology) && !can(.change, in: topology) }

    /// Which work is whose, for the one that reads this.
    private func end(in topology: Topology) -> String {
        let starts = starts(in: topology)
        let does = Self.list(starts.filter { !$0.isHelper(in: topology) }.map(\.called), "or")
        if leads(in: topology) {
            return "Every change to the model, however small, is work for \(does). Read, measure and look yourself when that answers the person or tells you whose work something is. Do not do it to check each report again."
        }
        if isHelper(in: topology) { return "You were asked to find something out. Answer that, and leave what follows from it to the one that started you." }
        let help = starts.contains { $0.isHelper(in: topology) }
            ? " A helper is only for finding something out, when that would take long or can be done beside your own work. Never give it a part of the work, and never wait for one to do what you can do now."
            : ""
        return "You are the one who does the work: use your tools, and leave nothing for the one that started you to do.\(help)"
    }

    /// What it does, to follow its name. `isReader` when it is the one that reads this.
    private func part(in topology: Topology, isReader: Bool) -> String {
        let deeds: [(Permission, String)] = [(.change, "change the model"), (.read, "read the model's text"), (.read, "measure it"), (.look, "look at it")]
        let does = Self.list(deeds.filter { can($0.0, in: topology) }.map(\.1), "and")
        let starts = Self.list(starts(in: topology).map(\.called), "or")
        let start = starts.isEmpty ? "\(isReader ? "start" : "starts") nobody" : "can start \(starts)"
        let (it, own) = isReader ? ("You", "yourself") : ("It", "itself")
        if leads(in: topology) {
            return "\(isReader ? "hand" : "hands") the work out and \(start). \(it) can \(does), and \(isReader ? "have" : "has") no tool to change the model."
        }
        if isHelper(in: topology) {
            return "\(isReader ? "find" : "finds") things out and \(isReader ? "report" : "reports"), \(isReader ? "change" : "changes") nothing and \(start). \(it) can \(does)."
        }
        return "\(isReader ? "do" : "does") the work \(own) and \(start). \(it) can \(does)."
    }

    /// In English whatever language the device has, as all that a model is told.
    private static func list(_ words: [String], _ last: String) -> String {
        words.count < 2 ? words.joined() : "\(words.dropLast().joined(separator: ", ")) \(last) \(words.last ?? "")"
    }

    /// These and everyone they can start, in the order of their layers.
    private static func reachable(from first: Set<AgentRole>, in topology: Topology) -> [AgentRole] {
        var all = first
        // An agent starts only roles of a greater layer, and these are in that order.
        for role in allCases where all.contains(role) { all.formUnion(role.starts(in: topology)) }
        return allCases.filter(all.contains)
    }
}
