import SwiftUI

/// The way out of a sheet or a panel. It stands at the top left on every one of them, so nobody has to look for it, and
/// the right side is left to what acts on the content.
///
/// These two are the only places that draw it. `scripts/lint.sh` refuses any other, so a new sheet cannot put it
/// elsewhere.
extension View {
    /// For what has the system's bar: a sheet with a `NavigationStack`.
    func closes(_ close: @escaping () -> Void) -> some View {
        #if os(macOS)
        // A Mac has it at the foot of a sheet, in words, and Escape does the same. The system's own bars there have a colour
        // and a line of their own, so both are the page's (D427).
        safeAreaInset(edge: .bottom, spacing: 0) {
            HStack {
                Spacer()
                Button("Done", action: close).keyboardShortcut(.cancelAction) // lint: allow this is the one place
            }
            .padding(.horizontal, Theme.pad).padding(.vertical, 12)
            .overPaper()
        }
        .environment(\.isCard, true)
        .systemWordsInside(on: .page)
        .presentationBackground(Theme.canvas)
        #else
        toolbar {
            ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark", action: close) } // lint: allow this is the one place
        }
        #endif
    }

    /// For a bar at the foot of a page that scrolls. The system blurs what is beneath it, and on a Mac it would draw a line
    /// there, so the page fades into its own paper.
    func overPaper() -> some View {
        #if os(macOS)
        frame(maxWidth: .infinity)
            .background(Theme.canvas)
            .overlay(alignment: .top) { PaperFade(to: .top).frame(height: PaperFade.height).offset(y: -PaperFade.height) }
        #else
        self
        #endif
    }

    /// What a page of a sheet, a card or a window is called. `isFirst` is whether there is none before it.
    func titled(_ title: String, isFirst: Bool = true) -> some View { modifier(PageName(title: title, isFirst: isFirst)) }
}

private struct PageName: ViewModifier {
    let title: String
    let isFirst: Bool
    @Environment(\.isCard) private var isCard

    func body(content: Content) -> some View {
        #if os(macOS)
        // The window would take the title of a card for its own, and a sheet would draw a bar for it.
        if isCard {
            content.navigationBarBackButtonHidden().safeAreaInset(edge: .top, spacing: 0) { CardTitle(title: title, isFirst: isFirst) }
        } else {
            content.navigationTitle(title)
        }
        #else
        content.navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

#if os(macOS)
/// A card or a sheet on a Mac has no bar of the system's, and so no way back.
private struct CardTitle: View {
    let title: String
    let isFirst: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        HStack(spacing: 8) {
            if !isFirst { Button("Back", systemImage: "chevron.left") { dismiss() }.labelStyle(.iconOnly).keyboardShortcut("[") }
            Text(title).styled(.heading).accessibilityAddTraits(.isHeader)
            Spacer()
        }
        .padding(.horizontal, Theme.pad).padding(.vertical, 10)
        .background(Theme.canvas)
        .overlay(alignment: .bottom) { PaperFade(to: .bottom).frame(height: PaperFade.height).offset(y: PaperFade.height) }
    }
}

/// What scrolls beneath a head or a foot goes into the paper, and is not cut off by a line. `to` is where it is clear.
struct PaperFade: View {
    static let height: CGFloat = 12
    let to: UnitPoint

    var body: some View {
        LinearGradient(colors: [Theme.canvas, Theme.canvas.opacity(0)], startPoint: to == .top ? .bottom : .top, endPoint: to)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
#endif

/// The top row of a panel that stands beside the model, which has no bar of the system's: the way out, the title, and at the
/// right what acts on everything in the panel.
struct PanelHeader<Title: View, Actions: View>: View {
    /// Where something lies beneath, one step back stands in the place of the cross, as in Apple's own sheets.
    var back: (words: String, go: () -> Void)?
    let close: () -> Void
    @ViewBuilder let title: Title
    @ViewBuilder let actions: Actions

    var body: some View {
        HStack(spacing: 8) {
            if let back {
                RoundButton(back.words, symbol: "chevron.left", action: back.go)
            } else {
                RoundButton("Close", symbol: "xmark", action: close) // lint: allow this is the one place
            }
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
