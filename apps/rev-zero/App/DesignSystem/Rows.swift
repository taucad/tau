import RevZeroCore
import SwiftUI

/// The two rows of buttons on every screen, one at the top and one at the bottom.
///
/// The system places the buttons of a navigation bar, and nothing can move them. So every row of our own takes the
/// system's measures from here, and a button on one screen is level with those on the screen beside or beneath it. A
/// row must not add space of its own above or below.
extension View {
    /// Level with the buttons of a navigation bar: they begin at the safe area, and the bar goes on for 10 points.
    func topRow() -> some View { modifier(TopRow()) }

    /// The one row of a column of our own, over what scrolls in it (D1110). `isShown` is false where the keyboard leaves no room for
    /// it.
    func headed(isShown: Bool = true, @ViewBuilder by row: () -> some View) -> some View {
        #if os(macOS)
        // The window's own bar stands over the column there, and the system would draw a line under ours.
        VStack(spacing: 0) {
            if isShown { row().padding(.top, 8).padding(.bottom, Theme.gap) }
            self
        }
        #else
        safeAreaBar(edge: .top) { if isShown { row().topRow() } } // NATIVE: blurs what scrolls beneath
        #endif
    }

    /// The row above the bottom edge. At rest it is as high as one line in the card to write in, and its buttons with it; the bar to ask in grows upwards from there.
    func bottomRow() -> some View {
        frame(minHeight: Theme.row).padding(.top, Theme.gap).padding(.bottom, 8)
    }
}

private struct TopRow: ViewModifier {
    @Environment(\.isAtTop) private var isAtTop

    func body(content: Content) -> some View {
        content
            .frame(height: Theme.target)
            .background { RowMark() }
            .padding(.bottom, 10)
            // The system keeps its bar this far from the very top of a phone on its side.
            .padding(.top, isAtTop ? 24 : 0)
    }
}

/// The title of a page in the top row: the project, a session, or all of them. It is a pill as high as the buttons beside it,
/// and looks the same on every one of these pages (D252).
extension View {
    /// Puts a title of our own into the system's bar, between the buttons it has at both sides. It has to be on what is as
    /// wide as the bar. A title never gets wider than those buttons leave (`title_room` in the core), so it cannot go on
    /// beneath one. `scripts/lint.sh` refuses any other way.
    func barTitle(between left: BarSide, and right: BarSide, @ViewBuilder title: () -> some View) -> some View {
        modifier(TitleInBar(left: left, right: right, title: title()))
    }

    /// `answers` is for one that is a button, and gives under the finger as the others do.
    func titlePill(answers: Bool = false) -> some View { titleRoom().titleGlass(answers: answers) }

    /// The two halves of it, for a title that opens a menu: its words with the room around them are the button, and the
    /// glass stands under that. A button that opens a menu is as wide in the bar as these words are and takes no notice of a
    /// frame around it, so it is the words that keep to the room.
    func titleRoom() -> some View {
        surface(.bar)
            .padding(.horizontal, 12)
            .modifier(InTitleRoom())
            .frame(minHeight: Theme.target)
            .contentShape(.capsule)
    }

    /// The system gives a button in its bar less height than the others beside it have, so the glass takes its own.
    func titleGlass(answers: Bool = false) -> some View {
        frame(minHeight: Theme.target).glass(.regular.interactive(answers), in: .capsule).background { TitleMark() }
    }
}

extension BarSide {
    /// The way back, the list or the way out, which every page has at the left.
    static var one: BarSide { BarSide(ones: 1, pairs: 0, wides: 0) }
    static var none: BarSide { BarSide(ones: 0, pairs: 0, wides: 0) }
}

private struct TitleInBar<Title: View>: ViewModifier {
    let left: BarSide
    let right: BarSide
    let title: Title
    /// Until it is measured, that of the narrowest window.
    @State private var width: CGFloat = 320

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
                Loops.note("title bar", "\($0)")
                width = $0
            }
            .toolbar {
                ToolbarItem(placement: .principal) { // lint: allow this is the one place
                    title.environment(\.titleRoom, CGFloat(titleRoom(bar: UInt32(max(width, 0)), left: left, right: right)))
                }
            }
    }
}

private struct InTitleRoom: ViewModifier {
    @Environment(\.titleRoom) private var room

    func body(content: Content) -> some View { NoWider(most: room) { content } }
}

/// As wide as what is in it, up to a limit, also where the system asks how wide it would like to be.
private nonisolated struct NoWider: Layout {
    let most: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(limited(proposal)) ?? .zero
        return CGSize(width: min(size.width, most), height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: ProposedViewSize(bounds.size))
    }

    private func limited(_ proposal: ProposedViewSize) -> ProposedViewSize {
        ProposedViewSize(width: min(proposal.width ?? most, most), height: proposal.height)
    }
}

private extension EnvironmentValues {
    /// The widest that a title may be here. A row of our own gives its title what its buttons leave, so it needs none.
    @Entry var titleRoom = CGFloat.infinity
}

/// Lets CI find the title in the bar and measure it against the buttons (`DemoBar`). Nothing in the app that people get.
private struct TitleMark: View {
    var body: some View {
        #if DEBUG && os(iOS)
        DemoBar.Mark().accessibilityHidden(true)
        #endif
    }
}

/// And a row of our own, to measure it against the bar beside it (`DemoRows`).
private struct RowMark: View {
    var body: some View {
        #if DEBUG && os(iOS)
        DemoRows.Mark().accessibilityHidden(true)
        #endif
    }
}

/// The pill of a page that has nothing to say but its name.
struct PageTitle: View {
    let words: String

    var body: some View {
        Text(words).styled(.title).lineLimit(1).titlePill().accessibilityAddTraits(.isHeader)
    }
}

/// The name as our own raised letters: wherever it stands for the app and there is room for a wide mark.
///
/// It is written by the generator of the R0 mark (`rev0-logo` in Tau's examples) from the same pixels. Its own size is
/// 312 by 96 points, where a pixel of it is two points.
struct Wordmark: View {
    /// A third of its own size, which keeps its pixels whole on a phone.
    static let small: CGFloat = 32
    static let large: CGFloat = 96

    var height = Wordmark.small

    var body: some View {
        Image("Wordmark")
            .resizable()
            .scaledToFit()
            .frame(height: height)
            .accessibilityLabel("Rev0")
            .accessibilityAddTraits(.isHeader)
    }
}
