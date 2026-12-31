import RevZeroCore
import SwiftUI

/// The row over the bar while physics is on. What turns it on is in the menu under the name, and in the menu bar (D335).
struct TrialBar: View {
    let desk: TrialDesk
    /// On a phone on its side the keyboard leaves no height for it.
    @Environment(\.isLow) private var isLow
    @State private var isTyping = false

    var body: some View {
        VStack(spacing: 8) {
            if desk.isOn, !(isLow && isTyping), let words { note(words) }
            if !desk.isOn, desk.teaches { note("Hold a part to move it") }
            if desk.isOn, !(isLow && isTyping), let says = desk.says { note(says) }
            if desk.isOn, desk.isSlowed { note("Slowed down") }
            if desk.isOn, !(isLow && isTyping) {
                // The largest letters have no room beside each other.
                ViewThatFits(in: .horizontal) { // NATIVE
                    HStack(spacing: 0) { buttons }
                    VStack(spacing: 0) { buttons }
                }
                .padding(.horizontal, 6)
                .glass(.regular.interactive(), in: .rect(cornerRadius: Theme.target / 2))
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .surface(.bar)
        .padding(.top, desk.isOn || desk.teaches ? Theme.gap : 0)
        .animation(Theme.quick, value: desk.isOn)
        .animation(Theme.quick, value: desk.isSlowed)
        .animation(Theme.quick, value: desk.says)
        .animation(Theme.quick, value: desk.teaches)
        .animation(Theme.quick, value: desk.hint)
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        #endif
    }

    @ViewBuilder private var buttons: some View {
        button("Start over", desk.again).disabled(desk.isPreparing).accessibilityHint("Lets it fall again from where it stood")
        button("Put back", desk.stop).accessibilityHint("Turns physics off, and everything is where it was")
        button("Keep", desk.keep).disabled(!desk.canKeep).accessibilityHint("Turns physics off and leaves everything where it is now")
    }

    /// What is going on, until somebody has pulled at something.
    private var words: String? {
        switch desk.hint {
        case .none: nil
        case .reading: "Getting ready"
        case .pull: "Physics is on. Pull a part with \(Host.hand)."
        case .nothingFalls: "Nothing moves by itself. Pull a part with \(Host.hand)."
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
            .glass(in: .rect(cornerRadius: Theme.chip / 2))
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

/// The name and the value of what is in a hand, beside the finger.
struct HandWords: View {
    let desk: TrialDesk
    @State private var size = CGSize.zero

    var body: some View {
        GeometryReader { view in
            if let grip = desk.grip, let words = Self.words(of: grip) {
                Text(words)
                    .styled(.choice)
                    .monospacedDigit()
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(minHeight: Theme.chip)
                    .glass(in: .capsule)
                    .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
                    .frame(maxWidth: max(view.size.width - 2 * Theme.pad, 0))
                    .position(place(of: grip, in: view.size))
                    .transition(.opacity)
            }
        }
        .surface(.bar)
        .animation(Theme.quick, value: desk.grip == nil)
        .accessibilityHidden(true)
    }

    /// Never under the finger, off the screen or under the top row (`touch_chip`).
    private func place(of grip: TrialDesk.Grip, in view: CGSize) -> CGPoint {
        func tenths(_ length: CGFloat) -> Int32 { Int32(clamping: Int((length * 10).rounded())) }
        let at = touchChip(
            finger: TouchSpot(across: tenths(grip.finger.x), down: tenths(grip.finger.y)), width: tenths(size.width), height: tenths(size.height),
            viewWidth: tenths(view.width), viewHeight: tenths(view.height), top: tenths(grip.top)
        )
        return CGPoint(x: CGFloat(at.across) / 10, y: CGFloat(at.down) / 10)
    }

    private static func words(of grip: TrialDesk.Grip) -> String? {
        let words = [grip.name, grip.amount].compactMap(\.self)
        return words.isEmpty ? nil : words.joined(separator: " · ")
    }
}
