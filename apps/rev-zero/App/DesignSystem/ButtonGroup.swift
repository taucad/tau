import SwiftUI

/// Buttons that belong together, side by side in one capsule of glass. With one button it is a circle.
///
/// In a navigation bar the system draws the same thing around a `ToolbarItemGroup`. This is for the rows of our own.
struct ButtonGroup<Buttons: View>: View {
    @ViewBuilder let buttons: Buttons

    var body: some View {
        HStack(spacing: 0) { buttons }
            .glassEffect(.regular.interactive(), in: .capsule) // NATIVE: Liquid Glass
    }
}

/// A symbol in a `ButtonGroup`, or in a field that has a shape of its own.
struct GroupButton: View {
    let title: String
    let symbol: String
    let side: CGFloat
    var isOn = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, symbol: String, side: CGFloat = Theme.target, isOn: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.symbol = symbol
        self.side = side
        self.isOn = isOn
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .symbol(in: side, isOn ? .filled : .usual)
                .opacity(isEnabled ? 1 : 0.4)
                .frame(width: side, height: side)
                // On is the button turned inside out, a little smaller than the capsule around it.
                .background { if isOn { Circle().fill(Theme.accent).padding(4).transition(.scale(scale: 0.6).combined(with: .opacity)) } }
                .contentShape(.rect)
                .animation(Theme.quick, value: isOn)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityShowsLargeContentViewer { Label(title, systemImage: symbol) }
        .help(title)
    }
}
