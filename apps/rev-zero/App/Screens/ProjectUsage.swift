import SwiftUI

/// What one project has used: its totals, its tokens by kind, and who used them.
struct ProjectUseSections: View {
    let id: UUID
    let use: ProjectUse
    /// `nil` while the tokens are being added up.
    let sessions: UseBySession?
    /// Not when Tau failed to send them.
    let isCounting: Bool
    @Environment(AppModel.self) private var app
    @ScaledMetric(relativeTo: .body) private var dot = 8
    @ScaledMetric(relativeTo: .body) private var shareWidth = 48

    private struct Kind: Identifiable {
        let name: String
        let tokens: Int
        let color: Color
        var id: String { name }
    }

    var body: some View {
        let word = TeamWord(for: app.project(id)?.team ?? app.usualTeam, hasThreads: sessions?.hasThreads == true)
        Section {
            if let sessions {
                row(word.titles, sessions.count.formatted())
                row("Total tokens", TokenUse.words(use.tokens.total))
                if let hit = use.tokens.hit { row("Cache hit", TokenUse.share(hit)) }
            } else if isCounting {
                LabeledContent("Total tokens") { ProgressView().accessibilityLabel("Adding up") }
            }
            row("Credits used", use.credits.map(Usage.words) ?? "Tau cannot say just now")
        } footer: {
            // Without a session there is no list below to say it under.
            if sessions?.count == 0 { Text(note(word)) }
        }
        if let sessions, use.tokens.total > 0 {
            Section("Breakdown") { breakdown }
            if sessions.count > 0 {
                Section {
                    ForEach(sessions.rows) { row in
                        LabeledContent {
                            HStack(spacing: 0) {
                                Text(TokenUse.words(row.tokens))
                                Text(TokenUse.share(Double(row.tokens) / Double(use.tokens.total))).frame(minWidth: shareWidth, alignment: .trailing)
                            }
                            .monospacedDigit()
                        } label: {
                            Text(name(of: row.who, word)).lineLimit(1)
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Top \(word.many)")
                } footer: {
                    Text(note(word))
                }
            }
        }
    }

    private func row(_ title: String, _ value: String) -> some View {
        LabeledContent(title) { Text(value).monospacedDigit() }
    }

    private var kinds: [Kind] {
        [
            Kind(name: "Input", tokens: use.tokens.input, color: Theme.tokensInput),
            Kind(name: "Output", tokens: use.tokens.output, color: Theme.tokensOutput),
            Kind(name: "Cache write", tokens: use.tokens.written, color: Theme.tokensWritten),
            Kind(name: "Cache read", tokens: use.tokens.read, color: Theme.tokensRead),
        ]
    }

    private var breakdown: some View {
        VStack(spacing: Theme.gap) {
            GeometryReader { room in
                HStack(spacing: 0) {
                    ForEach(kinds) { kind in
                        kind.color.frame(width: room.size.width * CGFloat(kind.tokens) / CGFloat(max(1, use.tokens.total)))
                    }
                }
            }
            .frame(height: 8)
            .clipShape(.capsule)
            .accessibilityHidden(true)
            ForEach(kinds) { kind in
                LabeledContent {
                    Text(TokenUse.words(kind.tokens)).monospacedDigit()
                } label: {
                    HStack(spacing: 6) {
                        Circle().fill(kind.color).frame(width: dot, height: dot).accessibilityHidden(true)
                        Text(kind.name)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.vertical, 6)
    }

    private func name(of who: UseBySession.Who, _ word: TeamWord) -> String {
        switch who {
        case .main: "Main conversation"
        case .session(_, let title): title.isEmpty ? word.title : title
        case .others: "Others"
        case .untold: "Not counted by \(word.one)"
        }
    }

    /// What the numbers leave out.
    private func note(_ word: TeamWord) -> String {
        var words: [String] = []
        if let sessions, sessions.count > 0, use.untold.total > 0 { words.append("Rev0 did not always count by \(word.one). What came before that is one row.") }
        if use.uncounted > 0 { words.append("Tau has no token count for \(use.uncounted == 1 ? "1 request" : "\(use.uncounted.formatted()) requests").") }
        words.append("A request that starts a new project is counted for the account only, until the project is there.")
        return words.joined(separator: " ")
    }
}
