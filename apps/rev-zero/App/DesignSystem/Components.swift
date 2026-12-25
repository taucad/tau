import SwiftUI

/// A round glass button with a symbol, for controls that float over a model or a camera picture.
struct RoundButton: View {
    let title: String
    let symbol: String
    var isOn = false
    let action: () -> Void

    init(_ title: String, symbol: String, isOn: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.symbol = symbol
        self.isOn = isOn
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(isOn ? Theme.onAccent : .primary)
                .frame(width: Theme.target, height: Theme.target)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        // On is the button turned inside out: with one colour, a tinted symbol would not show.
        .glassEffect(isOn ? .regular.tint(Theme.accent).interactive() : .regular.interactive(), in: .circle) // NATIVE: Liquid Glass
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// Bars that follow the voice.
// CUSTOM: there is no system level meter.
struct VoiceBars: View {
    let level: Float

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<5) { index in
                let weight: CGFloat = [0.45, 0.8, 1, 0.7, 0.5][index]
                Capsule()
                    .frame(width: 3, height: 5 + 17 * weight * CGFloat(level))
            }
        }
        .foregroundStyle(Theme.accent)
        .frame(width: 30, height: 24)
        .animation(.easeOut(duration: 0.12), value: level)
        .accessibilityHidden(true)
    }
}
