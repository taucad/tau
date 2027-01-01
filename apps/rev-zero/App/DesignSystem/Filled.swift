import RevZeroCore
import SwiftUI

/// What a page says when it has nothing to show. It is no view, so it cannot be laid over anything: only ``Filled`` draws it,
/// and that draws it in place of the rows (D790).
struct Vacancy {
    let title: String
    /// Without one it is a quiet sentence, for a search or a filter that finds nothing.
    var symbol: String?
    var words: String?
    var action: (title: String, run: () -> Void)?
    /// A model is in sight behind the page. Then they are a bubble at its end, clear of the model.
    var isOverModel = false

    init(_ title: String, symbol: String? = nil, words: String? = nil, action: (title: String, run: () -> Void)? = nil, isOverModel: Bool = false) {
        (self.title, self.symbol, self.words, self.action, self.isOverModel) = (title, symbol, words, action, isOverModel)
    }
}

/// A page that can be empty: its rows, or a wheel, or the words for an empty page, and never two of them. The core says which
/// (`page_fill`). `scripts/lint.sh` refuses such words anywhere else.
struct Filled<Rows: View>: View {
    let fill: PageFill
    let vacancy: Vacancy
    /// It can be pulled down, to look again or to put the keyboard away, also while there is nothing.
    let pulls: Bool
    /// What it waits for, where that can take a while.
    let looking: String?
    let rows: () -> Rows

    init(_ fill: PageFill, or vacancy: Vacancy, pulls: Bool = false, looking: String? = nil, @ViewBuilder rows: @escaping () -> Rows) {
        (self.fill, self.vacancy, self.pulls, self.looking, self.rows) = (fill, vacancy, pulls, looking, rows)
    }

    var body: some View {
        switch fill {
        case .rows: rows()
        case .looking: alone { LateWheel(words: looking) }
        case .nothing: alone { VacancyWords(vacancy: vacancy) }
        }
    }

    @ViewBuilder private func alone(@ViewBuilder _ content: () -> some View) -> some View {
        if pulls {
            ScrollView { content().frame(maxWidth: .infinity).containerRelativeFrame(.vertical) }
        } else {
            content().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

private struct VacancyWords: View {
    let vacancy: Vacancy

    var body: some View {
        if vacancy.isOverModel {
            VStack(alignment: .leading, spacing: 2) {
                Text(vacancy.title).styled(.heading)
                if let words = vacancy.words { Text(words).styled(.words) }
            }
            .bubble(Theme.assistantBubble)
            .surface(.talk)
            .accessibilityElement(children: .combine)
            .padding(Theme.talk.margin)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
        } else if let symbol = vacancy.symbol {
            ContentUnavailableView { // NATIVE
                Label(vacancy.title, systemImage: symbol)
            } description: {
                if let words = vacancy.words { Text(words) }
            } actions: {
                button
            }
        } else {
            VStack(spacing: Theme.gap) {
                Text(vacancy.title)
                button
            }
            .styled(.words, .back)
            .multilineTextAlignment(.center)
            .padding(Theme.pad)
        }
    }

    @ViewBuilder private var button: some View {
        if let action = vacancy.action { Button(action.title, action: action.run).styled(.action).frame(minHeight: Theme.target) }
    }
}

/// Most is found at once, and a wheel would only flash. So it comes after a second.
private struct LateWheel: View {
    let words: String?
    @State private var isLate = false

    var body: some View {
        VStack(spacing: Theme.gap) {
            Wheel()
            if let words { Text(words).styled(.words, .back).multilineTextAlignment(.center) }
        }
        .opacity(isLate ? 1 : 0)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words ?? "One moment")
        .task {
            guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            withAnimation(Theme.quick) { isLate = true }
        }
    }
}

/// The wheel that turns while something goes on. It is the only one in the app.
///
/// The system's has no letters, so in a row that is aligned to a line of words it would stand on that line, and too high. This
/// one has its middle in the middle of the line (`LINE_MIDDLE` in the core).
struct Wheel: View {
    var size = ControlSize.regular
    /// The words of the line it stands in.
    var role = TextRole.words
    @Environment(\.surface) private var surface
    @Environment(\.dynamicTypeSize) private var setting

    var body: some View {
        let middle = Styles.of(role, on: surface, .usual).size.points(at: setting) * CGFloat(Theme.rows.lineMiddle)
        ProgressView() // NATIVE // lint: allow this is the one place
            .controlSize(size)
            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + middle }
            .alignmentGuide(.lastTextBaseline) { $0[VerticalAlignment.center] + middle }
    }
}

/// One row of a list: a mark level with the first line of its words, and what is at its end in the middle, where the system
/// has its arrow. Every list of what goes on uses this, so nothing in such a row has a place of its own. CI measures both
/// (`off_by` in the core).
struct MarkedRow<Mark: View, Words: View, End: View>: View {
    /// What the first line of the words is.
    var role = TextRole.name
    @ViewBuilder let mark: () -> Mark
    @ViewBuilder let words: () -> Words
    @ViewBuilder let end: () -> End
    /// As wide for every mark, so that all words begin at one line.
    @ScaledMetric(relativeTo: .subheadline) private var side = 24
    @State private var row = UUID()

    var body: some View {
        HStack(spacing: Theme.talk.markWords) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.talk.markWords) {
                MarkInLine(side: side, role: role) { mark().ruled(.mark, in: row) }
                words()
                    .background(alignment: .top) { Text(verbatim: " ").styled(role).hidden().ruled(.line, in: row) }
                    // A list would begin its line at the first text, and the one that holds the mark has no words.
                    .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            }
            Spacer(minLength: 0)
            end().ruled(.end, in: row)
        }
        .ruled(.row, in: row)
        .coordinateSpace(.named(row))
    }
}

extension MarkedRow where End == EmptyView {
    init(role: TextRole = .name, @ViewBuilder mark: @escaping () -> Mark, @ViewBuilder words: @escaping () -> Words) {
        self.init(role: role, mark: mark, words: words, end: { EmptyView() })
    }
}

/// A mark in the middle of the first line of the words beside it, in a row that is aligned to `.firstTextBaseline`. A line has
/// another height on a phone, on a Mac and in large text, so the mark stands on a line of its own that has no words, and not
/// at the top of the row.
struct MarkInLine<Mark: View>: View {
    let side: CGFloat
    var role = TextRole.words
    @ViewBuilder let mark: () -> Mark

    var body: some View {
        Text(verbatim: " ")
            .styled(role)
            .hidden()
            .frame(width: side)
            .frame(minHeight: side)
            // Over the line, so that the row takes the baseline of that and not of a symbol.
            .overlay { mark().frame(width: side, height: side) }
    }
}

extension View {
    /// A list whose rows lie on the page itself and not on cards. `underBar` is whether its first row comes right
    /// under a bar, and then it keeps the distance from it that groups have from each other. `scripts/lint.sh` refuses such a
    /// list without this.
    @ViewBuilder func plainRows(underBar: Bool) -> some View {
        let list = listStyle(.plain) // lint: allow this is the one place
        if underBar { list.contentMargins(.top, CGFloat(Theme.rows.pageTop), for: .scrollContent) } else { list }
    }
}
