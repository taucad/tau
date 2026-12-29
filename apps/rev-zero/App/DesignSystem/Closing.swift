import SwiftUI

/// The way out of a sheet or a panel. It stands at the top left on every one of them, so nobody has to look for it, and
/// the right side is left to what acts on the content.
///
/// These two are the only places that draw it. `scripts/lint.sh` refuses any other, so a new sheet cannot put it
/// elsewhere.
extension View {
    /// For what has the system's bar: a sheet with a `NavigationStack`.
    func closes(_ close: @escaping () -> Void) -> some View {
        toolbar {
            #if os(macOS)
            // A Mac has it at the foot of a sheet, in words, and Escape does the same.
            ToolbarItem(placement: .cancellationAction) { Button("Done", action: close) } // lint: allow this is the one place
            #else
            ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark", action: close) } // lint: allow this is the one place
            #endif
        }
        #if os(macOS)
        // The bars at its head and its foot are the same paper (D427).
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        .scrollEdgeEffectStyle(.soft, for: .all)
        .presentationBackground(Theme.canvas)
        #endif
    }
}

/// The top row of a panel that stands beside the model, which has no bar of the system's: the way out, the title, and at the
/// right what acts on everything in the panel.
struct PanelHeader<Title: View, Actions: View>: View {
    let close: () -> Void
    @ViewBuilder let title: Title
    @ViewBuilder let actions: Actions

    var body: some View {
        HStack(spacing: 8) {
            RoundButton("Close", symbol: "xmark", action: close) // lint: allow this is the one place
            title
            Spacer(minLength: 0)
            actions
        }
        .padding(.horizontal, Theme.pad)
    }
}

extension PanelHeader where Title == PanelTitle {
    init(_ title: String, close: @escaping () -> Void, @ViewBuilder actions: () -> Actions) {
        self.init(close: close, title: { PanelTitle(words: title) }, actions: actions)
    }
}

struct PanelTitle: View {
    let words: String

    var body: some View {
        Text(words).styled(.heading).surface(.page).lineLimit(1).padding(.leading, 4).accessibilityAddTraits(.isHeader)
    }
}
