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
        let notes = [isAsked || isOpen ? question?.why : nil, isAsked ? waiting(shown) : nil].compactMap { $0 }
        let hasRows = isAsked ? shown.choices != nil : isOpen || shown.chosen != nil || showsWords(of: shown)
        let end = ending(of: shown)
        let origin = question?.origin.flatMap { $0.conversation == place ? nil : $0 }
        let isAskedElsewhere = isAsked && session != nil && entry.asks != nil
        let isLastARow = isAskedElsewhere || end == nil && (hasRows || origin != nil)
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                if let link = entry.asks { source(found?.session.title ?? link.title, found?.session) }
                head(shown, isAsked: isAsked, below: notes.isEmpty && hasRows ? Theme.talk.bubbleTop : 0)
                if !notes.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(notes, id: \.self) { Text($0).styled(.detail) }
                    }
                    .padding(.top, 4)
                    .padding(.bottom, hasRows ? Theme.talk.bubbleTop : 0)
                }
            }
            .padding(.horizontal, Theme.talk.cardSide)
            if hasRows { answers(to: shown, from: session) }
            if let team, let origin { ForwardedRow(team: team, origin: origin).padding(.top, Theme.talk.optionInset) }
            if let end {
                Text(end).styled(.detail)
                    .padding(.horizontal, Theme.talk.cardSide)
                    .padding(.top, Theme.talk.within)
            }
            if isAskedElsewhere, let session {
                Button { app.open(session) } label: {
                    Text("Write another answer").styled(.hint)
                        .padding(.horizontal, Theme.talk.cardSide)
                        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.top, Theme.talk.optionInset)
                .accessibilityHint("Opens the \(word.one)")
            }
        }
        .surface(.talk)
        // The name of the one that asks brings its own room, because a finger needs it.
        .padding(.top, entry.asks == nil ? Theme.talk.cardSide : 0)
        .padding(.bottom, isLastARow ? Theme.talk.optionInset : Theme.talk.bubbleSide)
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
            Group {
                // What cannot be opened does not look as if it could.
                if session == nil { Text(title).styled(.words, .back) } else { SessionLabel(title: title).styled(.words) }
            }
            .multilineTextAlignment(.leading)
            .padding(.top, Theme.talk.cardSide)
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(session == nil)
        .accessibilityLabel("Question from \(title)")
        .accessibilityHint("Opens the \(word.one)")
    }

    @ViewBuilder private func head(_ shown: ChatEntry, isAsked: Bool, below: CGFloat) -> some View {
        let words = Text(shown.text.withoutSessionLinks).styled(isAsked ? .heading : .words).multilineTextAlignment(.leading)
        if isAsked || shown.choices == nil {
            words.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, below).accessibilityAddTraits(.isHeader)
        } else {
            Button(action: fold) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .styled(.detail)
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                        .frame(minWidth: Theme.talk.mark)
                        .accessibilityHidden(true)
                }
                .padding(.bottom, below)
                .contentShape(.rect)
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
                            row(choice.title, choice.detail, isAdvised: choice.isAdvised == true, isTaken: isTaken, isOffered: true)
                                .overlay { RoundedRectangle(cornerRadius: Theme.talk.optionRadius).strokeBorder(Theme.line) }
                        }
                        .buttonStyle(.plain)
                        .disabled(app.agent.isPaused)
                    } else {
                        row(choice.title, choice.detail, isAdvised: choice.isAdvised == true, isTaken: isTaken)
                    }
                }
            }
            if !isAsked, let words = shown.question?.answer, shown.chosen == nil {
                if showsWords(of: shown) { row(words, nil, isAdvised: false, isTaken: true) }
            } else if !isAsked, !isOpen, let taken = shown.chosen {
                // One place for the finger with the question above it.
                row(taken.title, nil, isAdvised: false, isTaken: true).onTapGesture(perform: fold)
            }
        }
        .padding(.horizontal, Theme.talk.optionInset)
    }

    private func row(_ title: String, _ detail: String?, isAdvised: Bool, isTaken: Bool, isOffered: Bool = false) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                // What was decided is read like the question, and what can be tapped stands out.
                let name = Text(title).styled(isOffered ? .name : .words)
                if isAdvised {
                    ViewThatFits(in: .horizontal) { // NATIVE: large text puts the mark on a line of its own
                        HStack(spacing: 8) { name; Advised() }
                        VStack(alignment: .leading, spacing: 4) { name; Advised() }
                    }
                } else {
                    name.lineLimit(isTaken ? 6 : nil)
                }
                if let detail { Text(detail).styled(.detail) }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            if isTaken {
                Image(systemName: "checkmark").styled(.words, .back)
                    .frame(minWidth: Theme.talk.mark)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, 10)
        .frame(minHeight: Theme.target)
        .background(isTaken ? Theme.fill : .clear, in: .rect(cornerRadius: Theme.talk.optionRadius))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isTaken ? .isSelected : [])
    }

    private func fold() {
        withAnimation(Theme.quick) { isOpen.toggle() }
        isChanging = false
    }

    /// The answer was other words than those on offer. In the conversation they were written in they stand below as well.
    private func showsWords(of shown: ChatEntry) -> Bool {
        guard let question = shown.question, let answer = question.answer, shown.chosen == nil else { return false }
        return entry.asks != nil || question.state.phase != .byPerson || answer == Self.youDecide
    }

    /// Who has it, or how to answer it.
    private func waiting(_ shown: ChatEntry) -> String? {
        guard let question = shown.question else { return nil }
        if !question.isWithPerson { return "\(question.agent ?? "Another \(word.one)") looks into this. You can still answer." }
        return shown.choices == nil && entry.asks == nil ? "Write or say your answer." : nil
    }

    /// How it was settled, and when.
    private func ending(of shown: ChatEntry) -> String? {
        guard let question = shown.question else { return nil }
        let agent = question.agent ?? "another \(word.one)"
        let how: String? = switch question.state.phase {
        case .open: nil
        case .withdrawn: "Not needed any more"
        case .byPerson:
            if shown.chosen != nil || question.answer == Self.youDecide { question.answeredAt == nil ? nil : "Chosen" }
            else { entry.asks == nil ? "You answered in your own words" : "Answered in your own words" }
        // Above stands where they wrote it, unless that is here.
        case .forPerson: question.origin == nil ? "Forwarded from \(agent)" : question.origin?.conversation == place ? "Answered with what you wrote here" : nil
        case .byAgent: "Answered by \(agent)"
        }
        guard let how else { return nil }
        guard let date = question.answeredAt, !question.isWithdrawn else { return how }
        return "\(how) · \(date.formatted(date: Calendar.current.isDateInToday(date) ? .omitted : .abbreviated, time: .shortened))"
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
            .styled(.detail).lineLimit(1)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Theme.fill, in: .capsule)
    }
}
