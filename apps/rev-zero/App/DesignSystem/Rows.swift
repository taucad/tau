import SwiftUI

/// The two rows of buttons on every screen, one at the top and one at the bottom.
///
/// The system places the buttons of a navigation bar, and nothing can move them. So every row of our own takes the
/// system's measures from here, and a button on one screen is level with those on the screen beside or beneath it. A
/// row must not add space of its own above or below.
extension View {
    /// Level with the buttons of a navigation bar: they begin at the safe area, and the bar goes on for 10 points.
    func topRow() -> some View { modifier(TopRow()) }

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
            .padding(.bottom, 10)
            // The system keeps its bar this far from the very top of a phone on its side.
            .padding(.top, isAtTop ? 24 : 0)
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
