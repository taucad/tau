import RevZeroCore
import SwiftUI

/// Two devices, or this one and somebody on GitHub, changed the same thing, so only one of them is shown. The card has a picture of each, and a tap on one is
/// the answer. Nothing waits for it.
struct OtherVersionCard: View {
    let document: ModelDocument
    let question: OtherVersion
    @Environment(AppModel.self) private var app
    @State private var pictures: (shown: UIImage?, other: UIImage?)?
    @State private var isAway = false
    /// The parts that it is about.
    @State private var parts: [PartsAsked] = []

    var body: some View {
        if !isAway {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 0) {
                    Text("This was also changed somewhere else.")
                        .styled(.words)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button { isAway = true } label: {
                        Image(systemName: "xmark").styled(.action, .back).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Decide later")
                }
                if !parts.isEmpty { about }
                HStack(spacing: Theme.gap) {
                    choice("Keep this", pictures?.shown) { choose(other: false) }
                    choice("Use the other", pictures?.other) { choose(other: true) }
                }
                .padding(.trailing, Theme.pad)
            }
            .surface(.rows)
            .padding([.leading, .bottom], Theme.pad)
            .padding(.top, 4)
            .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
            .overlay { RoundedRectangle(cornerRadius: Theme.cardRadius).strokeBorder(Theme.line) }
            .frame(maxWidth: Theme.barWidth)
            .padding(.horizontal, Theme.pad)
            .padding(.bottom, 8)
            .transition(.opacity)
            .task(id: question.version) {
                parts = await document.partQuestions(of: question)
                pictures = await app.pictures(of: question, in: document)
            }
            .onAppear { AccessibilityNotification.Announcement("This was also changed somewhere else.").post() }
        }
    }

    /// A picture does not show that a screw is of another state, so these are named, with what would be left without its part.
    private var about: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("Both have other states of \(parts.map { "“\($0.title)”" }.formatted(.list(type: .and))).").styled(.detail)
            ForEach(parts, id: \.self) { asked in
                if let mine = asked.mine { Text("If you keep this: \(mine)").styled(.detail) }
                if let theirs = asked.theirs { Text("If you use the other: \(theirs)").styled(.detail) }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.trailing, Theme.pad)
    }

    private func choice(_ title: String, _ picture: UIImage?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                ZStack {
                    if let picture {
                        Image(uiImage: picture).resizable().scaledToFit()
                    } else if pictures == nil {
                        ProgressView()
                    } else {
                        Image(systemName: "cube").placeholder(in: 96)
                    }
                }
                .frame(maxWidth: .infinity)
                .frame(height: 96)
                .accessibilityHidden(true)
                Text(title).styled(.action)
            }
            .padding(8)
            .frame(minHeight: Theme.target)
            .background(Theme.fill, in: .rect(cornerRadius: Theme.pictureRadius))
            .contentShape(.rect(cornerRadius: Theme.pictureRadius))
        }
        .buttonStyle(.plain)
    }

    private func choose(other: Bool) {
        isAway = true
        Task {
            do { try await document.choose(question, takesOther: other) } catch {
                app.problem = message(for: error)
                isAway = false
            }
        }
    }
}
