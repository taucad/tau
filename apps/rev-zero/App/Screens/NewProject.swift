import SwiftUI

/// The start of something new, and all there is before the first project: the name, what to say, what Rev0 can do and the
/// bar to ask in.
struct NewProject: View {
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.isLow) private var isLow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.gap) {
                // At its own size, where every pixel of it is two points, or at half of it. It is this screen's title.
                Wordmark(height: isLow ? Wordmark.large / 2 : Wordmark.large)
                    .padding(.bottom, Theme.gap)
                Text("Describe a thing. Get a model you can turn, resize and build.")
                    .styled(.title)
                Guidance()
            }
            .padding(Theme.pad)
            .frame(maxWidth: 560)
            // One column in the middle of a wide screen.
            .frame(maxWidth: .infinity)
        }
        #if DEBUG
        // Its end, for a photograph.
        .defaultScrollAnchor(Demo.view == "welcome-more" ? .bottom : .top)
        #endif
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.canvas)
        .navigationTitle("")
        .toolbarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?").overPaper() }
    }
}

/// What makes a good request, one that has it all, and what can be asked for. It is only read: nothing in it is a button (D269).
private struct Guidance: View {
    private struct Hint: Identifiable {
        let title: String
        let symbol: String
        let words: String
        var id: String { title }
    }

    private static let asking = [
        Hint(title: "What it is for", symbol: "target", words: "What it does, where it goes, and what it has to hold or fit."),
        Hint(title: "The sizes you know", symbol: "ruler", words: "With their unit, such as 80 mm. Measure what it has to fit."),
        Hint(title: "How it will be made", symbol: "hammer", words: "Bent from sheet metal, milled, 3D printed or built from wood, and in which material."),
        Hint(title: "What moves", symbol: "gearshape.2", words: "What opens, slides, turns or comes apart."),
        Hint(title: "How it should look", symbol: "paintbrush", words: "A style, a colour or a finish. You can add a photo too."),
    ]

    private static let abilities: [Hint] = {
        var all = [
            Hint(title: "Change it as you go", symbol: "slider.horizontal.3", words: "Ask for a change or move a slider. Undo takes back either."),
            Hint(title: "Put parts together", symbol: "square.stack.3d.up", words: "Lids, hinges, gears and screws, each a part of its own."),
            Hint(title: "Test it first", symbol: "checkmark.seal", words: "Ask if it holds a weight, gets too hot or tips over."),
        ]
        #if os(iOS)
        all.append(Hint(title: "Show it in your room", symbol: "arkit", words: "At its true size, through the camera."))
        #endif
        all.append(Hint(title: "Build it", symbol: "wrench.and.screwdriver", words: "Share a file for a machine or a workshop, or see what to buy and make."))
        return all
    }()

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            heading("What to say")
            card(Self.asking)
            VStack(alignment: .leading, spacing: 4) {
                Text("All in one request").styled(.detail)
                Text("“A wall hook for a 5 kg bag with a 40 mm strap. Bent from 3 mm steel, with two holes for 4 mm screws and rounded corners.”").styled(.words)
            }
            .accessibilityElement(children: .combine)
            .padding(.horizontal, Theme.pad)
            .padding(.top, Theme.pad)
            Text("Leave out what you do not know. Rev0 picks a sensible size, and you can change it.")
                .styled(.detail)
                .padding(.horizontal, Theme.pad)
                .padding(.top, Theme.gap)
            heading("What Rev0 can do")
            card(Self.abilities)
        }
        .surface(.rows)
    }

    private func heading(_ title: String) -> some View {
        Text(title)
            .styled(.heading)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, CGFloat(Theme.rows.headingAbove))
            .padding(.bottom, Theme.gap)
    }

    private func card(_ hints: [Hint]) -> some View {
        VStack(alignment: .leading, spacing: Theme.pad) {
            ForEach(hints) { hint in
                MarkedRow {
                    Image(systemName: hint.symbol).styled(.name).accessibilityHidden(true)
                } words: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(hint.title).styled(.name)
                        Text(hint.words).styled(.detail)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .padding(Theme.pad)
        .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
    }
}
