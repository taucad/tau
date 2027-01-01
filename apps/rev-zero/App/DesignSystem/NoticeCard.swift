import RevZeroCore
import SwiftUI

/// A card over the bar that says something and offers what can be done about it: words, a cross that puts it away, and
/// buttons. Every such card is this one, so the room inside its edge is the same for all, above the words as beside and
/// below them (`CARD_PAD` in the core, D790).
struct NoticeCard<Words: View, Below: View>: View {
    /// `nil` for what cannot be put away.
    var dismiss: (() -> Void)?
    /// What the cross is called for somebody who cannot see it.
    var dismissal = "Dismiss"
    @ViewBuilder let words: () -> Words
    @ViewBuilder let below: () -> Below

    private var pad: CGFloat { CGFloat(Theme.rows.cardPad) }
    private var close: CGFloat { CGFloat(Theme.rows.cardClose) }

    var body: some View {
        VStack(alignment: .leading, spacing: CGFloat(Theme.rows.cardBetween)) {
            words()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, dismiss == nil ? 0 : close + Theme.target - pad)
            below()
        }
        .padding(pad)
        // In the corner and not in the row, where its target would push the buttons away from the words.
        .overlay(alignment: .topTrailing) {
            if let dismiss {
                Button(action: dismiss) { Chip(symbol: "xmark", isQuiet: true) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(dismissal)
                    .accessibilityShowsLargeContentViewer { Label(dismissal, systemImage: "xmark") }
                    .padding(close)
            }
        }
        .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
        .overlay { RoundedRectangle(cornerRadius: Theme.cardRadius).strokeBorder(Theme.line) }
        .accessibilityElement(children: .contain)
    }
}
