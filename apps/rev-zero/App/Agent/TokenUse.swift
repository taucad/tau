import Foundation

/// Tokens by kind, as Tau's books have them. Each token is in one kind only.
nonisolated struct TokenUse: Hashable, Sendable {
    /// Read in full, neither taken from the provider's cache nor written to it.
    var input = 0
    var output = 0
    var written = 0
    var read = 0

    var total: Int { input + output + written + read }
    /// How much of what the models read came from the cache. `nil` when they read nothing.
    var hit: Double? {
        let all = input + written + read
        return all > 0 ? Double(read) / Double(all) : nil
    }

    static func += (left: inout TokenUse, right: TokenUse) {
        left.input += right.input
        left.output += right.output
        left.written += right.written
        left.read += right.read
    }

    /// "190.7M"
    static func words(_ tokens: Int) -> String { tokens.formatted(.number.notation(.compactName).precision(.fractionLength(0...1))) }
    /// "77%"
    static func share(_ part: Double) -> String { part.formatted(.percent.precision(.fractionLength(0))) }
}

/// What one project has used since it began, added up from Tau's record of each request.
nonisolated struct ProjectUse: Hashable, Sendable {
    /// `nil` when Tau could not say, which is not the same as none.
    var credits: Decimal?
    var tokens = TokenUse()
    /// By the number an agent had when it asked.
    var agents: [UInt32: TokenUse] = [:]
    /// Of requests that do not say who asked: those from before Rev0 told Tau.
    var untold = TokenUse()
    /// Requests that were charged and whose tokens Tau does not know.
    var uncounted = 0

    /// The credits come with the first page of the record. The tokens are whole only after the last one.
    @MainActor static func read(of project: UUID, for account: Account, onCredits: (Decimal?) -> Void) async throws -> ProjectUse {
        let name = Gateway.label(of: project)
        // Tau goes on from a page only when it is asked the same again.
        var query = ["range": "all_time", "projects": name, "pageSize": "100", "collection": "rows"]
        var use = ProjectUse()
        var isFirst = true
        while true {
            let page = try await account.answer(to: "v1/billing/usage", query)
            if isFirst {
                use.credits = Usage.credits(page["totals"]?["netUsedCreditAtoms"])
                onCredits(use.credits)
                isFirst = false
            }
            for row in page["rows"]?["items"]?.array ?? [] { use.add(row, in: name) }
            guard let next = page["rows"]?["nextCursor"]?.string else { return use }
            try Task.checkCancellation()
            query["cursor"] = next
        }
    }

    /// A correction changes credits and has no tokens of its own.
    private mutating func add(_ row: JSONValue, in project: String) {
        guard row["kind"]?.string == "base", let tokens = row["tokens"] else { return }
        func count(_ kind: String) -> Int? { tokens[kind]?.string.flatMap { Int($0) } }
        let counts = [count("uncachedInput"), count("output"), count("cacheWrite"), count("cacheRead")]
        if counts.contains(nil), row["customerState"]?.string == "settled" { uncounted += 1 }
        let use = TokenUse(input: counts[0] ?? 0, output: counts[1] ?? 0, written: counts[2] ?? 0, read: counts[3] ?? 0)
        self.tokens += use
        let hint = row["activity"]?["chatHint"]?.string ?? ""
        if hint.hasPrefix(project + "_"), let agent = UInt32(hint.dropFirst(project.count + 1)) { agents[agent, default: TokenUse()] += use } else { untold += use }
    }
}

/// Who used the tokens of a project: a row for each session, for its main conversation and for what no session has.
nonisolated struct UseBySession: Hashable, Sendable {
    enum Who: Hashable, Sendable {
        case main
        case session(UInt32, String)
        /// Sessions that are gone, and those below the longest list.
        case others
        /// From before Rev0 told Tau who asked.
        case untold
    }

    struct Row: Hashable, Identifiable, Sendable {
        var who: Who
        var tokens: Int
        var id: Who { who }
    }

    private static let most = 10

    /// The most used first, and what no session has last.
    private(set) var rows: [Row] = []
    /// How many sessions there are, without helpers.
    private(set) var count = 0
    /// Whether some of them are threads, which decides what all are called.
    private(set) var hasThreads = false

    init(_ use: ProjectUse, among members: [TeamRecord.Member]) {
        count = members.count { ![.coordinator, .helper].contains($0.role) }
        hasThreads = members.contains { $0.role == .thread }
        var sums: [Who: Int] = [:]
        for (agent, tokens) in use.agents { sums[Self.who(agent, members), default: 0] += tokens.total }
        var others = sums.removeValue(forKey: .others) ?? 0
        let ranked = sums.map { Row(who: $0.key, tokens: $0.value) }.sorted { ($0.tokens, Self.name($1.who)) > ($1.tokens, Self.name($0.who)) }
        rows = Array(ranked.prefix(Self.most))
        others += ranked.dropFirst(Self.most).reduce(0) { $0 + $1.tokens }
        if others > 0 { rows.append(Row(who: .others, tokens: others)) }
        if use.untold.total > 0 { rows.append(Row(who: .untold, tokens: use.untold.total)) }
    }

    /// A helper's work is that of the session it helped.
    private static func who(_ agent: UInt32, _ members: [TeamRecord.Member]) -> Who {
        var number = agent
        // At most once through everybody, whatever the file says.
        for _ in 0...members.count {
            if number == 0 { return .main }
            guard let member = members.first(where: { $0.id == number }) ?? members.first(where: { $0.former?.contains(number) == true }) else { return .others }
            if member.role != .helper { return .session(member.id, member.title) }
            number = member.starter
        }
        return .others
    }

    private static func name(_ who: Who) -> String { if case .session(_, let title) = who { title } else { "" } }
}
