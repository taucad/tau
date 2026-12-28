#if DEBUG
import RevZeroCore
import SwiftUI

/// Every role on some surfaces, one below the other, for the photographs of CI: `--demo styles` and `--demo styles-more`.
struct Specimen: View {
    let surfaces: [TextPlace]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                ForEach(surfaces, id: \.self) { surface in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(String(describing: surface).capitalized).styled(.detail)
                        roles
                    }
                    .surface(surface)
                }
            }
            .padding(Theme.pad)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Theme.canvas)
    }

    @ViewBuilder private var roles: some View {
        Text("Title, where you are").styled(.title)
        Text("Heading of a group").styled(.heading)
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text("Name of one thing").styled(.name)
                Text("Detail about it").styled(.detail)
            }
            Spacer()
            Text("4/6").styled(.count)
            Image(systemName: "chevron.right").mark(beside: .name)
        }
        Text("Words to be read, on their own").styled(.words)
        Text("Words that stand back").styled(.words, .back)
        Text("Words about a problem").styled(.words, .problem)
        Text("Hint of what to write").styled(.hint)
        HStack(spacing: Theme.gap) {
            Text("Action").styled(.action)
            Text("Main action").styled(.action, .filled).padding(.horizontal, 12).padding(.vertical, 6).background(Theme.accent, in: .capsule)
            Text("Choice").styled(.choice).padding(.horizontal, 12).padding(.vertical, 6).background(Theme.fill, in: .capsule)
        }
        HStack(spacing: Theme.gap) {
            RoundButton("Symbol on a button", symbol: "plus") {}
            RoundButton("Symbol on a button that is on", symbol: "plus", isOn: true) {}
            Image(systemName: "plus").symbol(in: Theme.chip).frame(width: Theme.chip, height: Theme.chip).background(Theme.fill, in: .circle)
            Image(systemName: "xmark").symbol(in: 24, .filled).frame(width: 24, height: 24).background(Theme.accent, in: .circle)
            Image(systemName: "cube").placeholder(in: Theme.picture).frame(width: Theme.picture, height: Theme.picture)
                .background(Theme.fill, in: .rect(cornerRadius: Theme.pictureRadius))
        }
    }

    /// Holds the core's table of sizes against the system, which the proofs rest on.
    static func measure() {
        let settings: [UIContentSizeCategory] = [
            .extraSmall, .small, .medium, .large, .extraLarge, .extraExtraLarge, .extraExtraExtraLarge,
            .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge,
        ]
        let sizes: [(TextSize, UIFont.TextStyle)] = [
            (.mark, .caption2), (.small, .footnote), (.compact, .subheadline), (.reading, .callout), (.body, .body), (.large, .title2), (.figure, .title1),
        ]
        var (count, off) = (0, 0)
        for (size, style) in sizes {
            for (setting, wanted) in zip(settings, points(size: size)) {
                let drawn = UIFont.preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: setting)).pointSize
                count += 1
                if abs(drawn - CGFloat(wanted)) > 0.1 {
                    off += 1
                    print("styles: \(size) at \(setting.rawValue) is \(drawn), not \(wanted)") // lint: allow read by CI
                }
            }
        }
        print("styles: \(count) sizes, \(off) off") // lint: allow read by CI
    }
}
#endif
