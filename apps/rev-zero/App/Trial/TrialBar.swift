import RevZeroCore
import SwiftUI

/// The row over the bar that turns gravity on, and what there is to do while it is.
struct TrialBar: View {
    let desk: TrialDesk
    /// On a phone on its side the keyboard leaves no height for it.
    @Environment(\.isLow) private var isLow
    @State private var isTyping = false

    var body: some View {
        VStack(spacing: 8) {
            if desk.isSlowed {
                Text("Slowed down")
                    .styled(.detail)
                    .padding(.horizontal, 12)
                    .frame(minHeight: Theme.chip)
                    .glassEffect(.regular, in: .capsule) // NATIVE: Liquid Glass
                    .transition(.opacity)
            }
            if !(isLow && isTyping) {
                HStack(spacing: 0) {
                    if desk.isOn {
                        button("Again", desk.again).disabled(desk.isPreparing)
                        button("Stop", desk.stop)
                        button("Keep", desk.keep).disabled(!desk.canKeep)
                    } else {
                        button("Try it", desk.start).accessibilityHint("Turns gravity on")
                    }
                }
                .padding(.horizontal, 6)
                .glassEffect(.regular.interactive(), in: .capsule) // NATIVE: Liquid Glass
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .surface(.bar)
        .padding(.top, Theme.gap)
        .animation(Theme.quick, value: desk.isOn)
        .animation(Theme.quick, value: desk.isSlowed)
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        #endif
    }

    private func button(_ title: String, _ action: @escaping () -> Void) -> some View { TrialButton(title: title, action: action) }
}

private struct TrialButton: View {
    let title: String
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .styled(.action)
                .lineLimit(1)
                .padding(.horizontal, 14)
                .frame(minWidth: Theme.target, minHeight: Theme.target)
                .opacity(isEnabled ? 1 : 0.4)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// How hard the finger pulls, beside it.
struct TrialForce: View {
    let desk: TrialDesk

    var body: some View {
        if let pull = desk.pull, let force = pull.force {
            Text("\(force, format: .number.precision(.significantDigits(2))) N")
                .styled(.count)
                .padding(.horizontal, 10)
                .frame(minHeight: Theme.chip)
                .glassEffect(.regular, in: .capsule) // NATIVE: Liquid Glass
                .fixedSize()
                // Above the finger, which would hide it.
                .position(x: pull.finger.x, y: max(pull.finger.y - 56, 24))
                .accessibilityLabel("Pulls with \(force, format: .number.precision(.significantDigits(2))) newtons")
        }
    }
}
