import RevZeroCore
import SwiftUI

/// A question and the answers to it that can be tapped. Once it is settled only the question and its answer stay, and a tap
/// on the question opens the rest. The same card stands in the session that asks and in the main conversation (D231).
// CUSTOM: the system has no card that is asked and answered in place.
struct QuestionCard: View {
    let entry: ChatEntry
    let team: Team?
    /// The conversation it is shown in.
    let place: UInt32
    @Environment(AppModel.self) private var app
    /// The answers that were not taken are in sight.
    @State private var isOpen = false
    /// The person takes another answer than before.
    @State private var isChanging = false

    var body: some View {
        // What became of it is kept with the session that asked, and only there.
        let found = entry.asks.flatMap { team?.question(at: $0) }
        let shown = found?.entry ?? entry
        let session = found?.session ?? (place == 0 ? nil : team?.session(numbered: place))
        let question = shown.question
        let isAsked = question?.isOpen == true
        VStack(alignment: .leading, spacing: Theme.talk.optionInset) {
            VStack(alignment: .leading, spacing: 4) {
                if let link = entry.asks { source(found?.session.title ?? link.title, found?.session) }
                head(shown, isAsked: isAsked)
                if isAsked || isOpen, let why = question?.why { small(why) }
                if let status = status(of: shown) { small(status) }
            }
            .padding(.horizontal, Theme.talk.cardSide)
            .padding(.bottom, (isAsked && shown.choices != nil) || status(of: shown) != nil ? Theme.talk.optionInset : 0)
            answers(to: shown, from: session)
            if let team, let origin = question?.origin, origin.conversation != place { ForwardedRow(team: team, origin: origin) }
            if isAsked, let session, entry.asks != nil {
                Button { app.open(session) } label: {
                    Text("Write another answer").font(.callout).foregroundStyle(.secondary)
                        .padding(.horizontal, Theme.talk.cardSide)
                        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the \(word.one)")
            }
        }
        .padding(.top, entry.asks == nil ? Theme.talk.bubbleTop : Theme.talk.optionInset)
        .padding(.bottom, Theme.talk.optionInset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: .rect(cornerRadius: Theme.talk.cardRadius))
        .overlay { RoundedRectangle(cornerRadius: Theme.talk.cardRadius).strokeBorder(Theme.line) }
        .contentShape(.contextMenuPreview, .rect(cornerRadius: Theme.talk.cardRadius))
        .contextMenu { menu(shown, session) } // NATIVE
        .sensoryFeedback(.selection, trigger: question?.answer) // NATIVE
        .animation(Theme.quick, value: question?.state)
        #if DEBUG
        .onAppear { if Demo.view == "questions-opened" { isOpen = true } }
        #endif
    }

    private static let youDecide = "You decide"
    private var word: TeamWord { team?.word ?? .session }

    /// Which session asks. A tap leads to it.
    private func source(_ title: String, _ session: TeamMember?) -> some View {
        Button { if let session { app.open(session) } } label: {
            Label(title, systemImage: "text.bubble")
                .font(.footnote.weight(.medium)).foregroundStyle(.secondary).lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(session == nil)
        .accessibilityLabel("Question from \(title)")
        .accessibilityHint("Opens the \(word.one)")
    }

    @ViewBuilder private func head(_ shown: ChatEntry, isAsked: Bool) -> some View {
        let words = Text(shown.text.withoutSessionLinks).font(.body.weight(isAsked ? .semibold : .regular)).multilineTextAlignment(.leading)
        if isAsked || shown.choices == nil {
            words.frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
        } else {
            Button {
                withAnimation(Theme.quick) { isOpen.toggle() }
                isChanging = false
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                        .accessibilityHidden(true)
                }
                .frame(minHeight: Theme.target - Theme.talk.bubbleTop)
                .contentShape(Rectangle().inset(by: -6))
            }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? "All answers shown" : "Only the answer shown")
        }
    }

    @ViewBuilder private func answers(to shown: ChatEntry, from session: TeamMember?) -> some View {
        let isAsked = shown.question?.isOpen == true
        VStack(spacing: Theme.talk.optionInset) {
            if isAsked || isOpen {
                ForEach(shown.choices ?? [], id: \.title) { choice in
                    let isTaken = choice.title == shown.question?.answer
                    if isAsked || isChanging {
                        Button { answer(shown, session, with: choice.title) } label: {
                            row(choice.title, choice.detail, isAdvised: choice.isAdvised == true, isTaken: isTaken)
                                .overlay { RoundedRectangle(cornerRadius: Theme.talk.optionRadius).strokeBorder(Theme.line) }
                        }
                        .buttonStyle(.plain)
                        .disabled(app.agent.isPaused)
                    } else {
                        row(choice.title, choice.detail, isAdvised: choice.isAdvised == true, isTaken: isTaken)
                    }
                }
            }
            // Other words than those on offer. In the conversation they were written in they stand below as well.
            if !isAsked, let words = shown.question?.answer, shown.chosen == nil {
                if entry.asks != nil || shown.question?.state.phase != .byPerson || words == Self.youDecide { row(words, nil, isAdvised: false, isTaken: true) }
            } else if !isAsked, !isOpen, let taken = shown.chosen {
                row(taken.title, nil, isAdvised: false, isTaken: true)
            }
        }
        .padding(.horizontal, Theme.talk.optionInset)
    }

    private func row(_ title: String, _ detail: String?, isAdvised: Bool, isTaken: Bool) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                let name = Text(title).font(.callout.weight(.medium))
                if isAdvised {
                    ViewThatFits(in: .horizontal) { // NATIVE: large text puts the mark on a line of its own
                        HStack(spacing: 8) { name; Advised() }
                        VStack(alignment: .leading, spacing: 4) { name; Advised() }
                    }
                } else {
                    name.lineLimit(isTaken ? 6 : nil)
                }
                if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            if isTaken { Image(systemName: "checkmark").font(.callout.weight(.semibold)).accessibilityHidden(true) }
        }
        .padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, 10)
        .frame(minHeight: Theme.target)
        .background(isTaken ? Theme.fill : .clear, in: .rect(cornerRadius: Theme.talk.optionRadius))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isTaken ? .isSelected : [])
    }

    private func small(_ words: String) -> some View { Text(words).font(.footnote).foregroundStyle(.secondary) }

    /// Who has it or who settled it, when that was not simply the person's tap.
    private func status(of shown: ChatEntry) -> String? {
        guard let question = shown.question else { return nil }
        let agent = question.agent ?? "Another \(word.one)"
        switch question.state.phase {
        case .open where !question.isWithPerson: return "\(agent) looks into this. You can still answer."
        case .open: return shown.choices == nil && entry.asks == nil ? "Write or say your answer." : nil
        case .byPerson: return shown.chosen == nil && entry.asks == nil && question.answer != Self.youDecide ? "You answered in your own words." : nil
        // Under the answer stands where they wrote it, unless that is here.
        case .forPerson: return question.origin?.conversation == place ? "Answered with what you wrote here." : question.origin == nil ? "Forwarded from \(agent)" : nil
        case .byAgent: return "Answered by \(agent)."
        case .withdrawn: return "Not needed any more."
        }
    }

    @ViewBuilder private func menu(_ shown: ChatEntry, _ session: TeamMember?) -> some View {
        // A project that is paused takes nothing new, an answer neither.
        if app.agent.isPaused {
            EmptyView()
        } else if shown.question?.isOpen == true {
            Button(Self.youDecide, systemImage: "wand.and.sparkles") { answer(shown, session, with: Self.youDecide) }
            if let team, let session {
                Menu("Ask another \(word.one)", systemImage: "arrowshape.turn.up.right") {
                    Button(app.document?.project.name ?? "The main conversation") { team.pass(shown.id, of: session, to: nil) }
                    ForEach(team.deciders(for: session)) { decider in
                        Button(decider.title) { team.pass(shown.id, of: session, to: decider) }
                    }
                }
            }
        } else if shown.choices != nil, shown.question?.isWithdrawn == false {
            Button("Change the answer", systemImage: "arrow.uturn.backward") {
                withAnimation(Theme.quick) { (isOpen, isChanging) = (true, true) }
            }
        }
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = shown.text }
    }

    private func answer(_ shown: ChatEntry, _ session: TeamMember?, with choice: String) {
        withAnimation(Theme.quick) {
            (isOpen, isChanging) = (false, false)
            if let session { team?.answer(shown.id, of: session, with: choice) } else { app.agent.answer(shown.id, with: choice) }
        }
    }
}

/// The answer that the one who asks would take.
private struct Advised: View {
    var body: some View {
        Text("Recommended")
            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Theme.fill, in: .capsule)
    }
}
