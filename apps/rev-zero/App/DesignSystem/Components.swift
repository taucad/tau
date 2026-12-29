import SwiftUI

/// A round glass button with a symbol, for controls that float over a model or a camera picture.
struct RoundButton: View {
    let title: String
    let symbol: String
    let side: CGFloat
    var isOn = false
    let action: () -> Void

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
                .frame(width: side, height: side)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        // On is the button turned inside out: with one colour, a tinted symbol would not show.
        .glassEffect(isOn ? .regular.tint(Theme.accent).interactive() : .regular.interactive(), in: .circle) // NATIVE: Liquid Glass
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityShowsLargeContentViewer { Label(title, systemImage: symbol) }
        .help(title)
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

private struct ProblemAlert: ViewModifier {
    let isOn: Bool
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.alert(
            "Something went wrong", isPresented: Binding(get: { isOn && app.problem != nil }, set: { if !$0 { app.problem = nil } })
        ) {
        } message: {
            Text(app.problem ?? "")
        }
    }
}

extension View {
    /// Says what went wrong with the whole app. A sheet needs one of its own, because the screen beneath cannot speak
    /// through it.
    func problemAlert(isOn: Bool = true) -> some View { modifier(ProblemAlert(isOn: isOn)) }

    /// A page of rows on the app's own paper.
    func page(_ title: String) -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            #if os(macOS)
            // What iOS does by itself. A sheet does not take it over from the window.
            .formStyle(.grouped)
            .textFieldStyle(.plain)
            #endif
    }
}
