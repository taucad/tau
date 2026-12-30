import RevZeroCore
import SwiftUI

/// The row over the bar while gravity is on. What turns it on is in the menu under the name, and in the menu bar (D335).
struct TrialBar: View {
    let desk: TrialDesk
    /// On a phone on its side the keyboard leaves no height for it.
    @Environment(\.isLow) private var isLow
    @State private var isTyping = false

    var body: some View {
        VStack(spacing: 8) {
            if desk.isOn, !(isLow && isTyping), let words { note(words) }
            if desk.isOn, desk.isSlowed { note("Slowed down") }
            if desk.isOn, !(isLow && isTyping) {
                // The largest letters have no room beside each other.
                ViewThatFits(in: .horizontal) { // NATIVE
                    HStack(spacing: 0) { buttons }
                    VStack(spacing: 0) { buttons }
                }
                .padding(.horizontal, 6)
                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: Theme.target / 2)) // NATIVE: Liquid Glass
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .surface(.bar)
        .padding(.top, desk.isOn ? Theme.gap : 0)
        .animation(Theme.quick, value: desk.isOn)
        .animation(Theme.quick, value: desk.isSlowed)
        .animation(Theme.quick, value: desk.hint)
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        #endif
    }

    @ViewBuilder private var buttons: some View {
        button("Start over", desk.again).disabled(desk.isPreparing).accessibilityHint("Lets it fall again from where it stood")
        button("Put back", desk.stop).accessibilityHint("Turns gravity off, and everything is where it was")
        button("Keep", desk.keep).disabled(!desk.canKeep).accessibilityHint("Turns gravity off and leaves everything where it is now")
    }

    /// What is going on, until somebody has pulled at something.
    private var words: String? {
        switch desk.hint {
        case .none: nil
        case .reading: "Getting ready"
        case .pull: "Gravity is on. Pull a part with \(Host.hand)."
        case .nothingFalls: "Nothing falls. Pull a part with \(Host.hand)."
        }
    }

    private func note(_ words: String) -> some View {
        Text(words)
            // As dark as the buttons: over the camera's picture a quiet grey is hard to read.
            .styled(.choice)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .frame(minHeight: Theme.chip)
            .glassEffect(.regular, in: .rect(cornerRadius: Theme.chip / 2)) // NATIVE: Liquid Glass
            .transition(.opacity)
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
