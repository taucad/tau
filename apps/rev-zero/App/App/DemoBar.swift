#if DEBUG
import RevZeroCore
import SwiftUI
import UIKit

/// Measures the title in the system's bar against the buttons at both sides of it (D579). The core proves that it stands
/// between them, for buttons of the sizes that it counts with, and this looks at those the system really drew. No build that
/// people get has this file.
enum DemoBar {
    /// As wide as the title is drawn, whatever width it was offered.
    struct Mark: UIViewRepresentable {
        final class Place: UIView {}

        func makeUIView(context: Context) -> Place {
            let place = Place()
            place.isUserInteractionEnabled = false
            return place
        }

        func updateUIView(_ place: Place, context: Context) {}
    }

    /// Titles that a button of their bar covers.
    static var faults: [String] {
        bars.flatMap { bar in
            bar.buttons.filter { $0.minX < bar.title.maxX - 0.5 && bar.title.minX + 0.5 < $0.maxX }.map { "the title from \(ends(bar.title)) is beneath a button from \(ends($0))" }
        }
    }

    /// For a page that has just opened and has buttons at both sides. On a slow Mac they can take longer than the page, and
    /// while it slides in, the bar has the titles of both pages. So this waits until there is one, and nothing has moved
    /// since the last look. What never comes to that is told of by `report`, and that check fails.
    static func waitForBothSides() async {
        var last: [Bar] = []
        for _ in 0 ..< 60 {
            let now = bars
            let hasBoth = now.contains { bar in bar.buttons.contains { $0.midX < bar.title.midX } && bar.buttons.contains { $0.midX > bar.title.midX } }
            if hasBoth, now == last, now.allSatisfy(\.isAlone) { return }
            last = now
            try? await Task.sleep(for: .milliseconds(250))
        }
    }

    /// Says what stands where, for a title that is longer than its room.
    static func report() {
        for bar in bars {
            let left = bar.buttons.filter { $0.midX < bar.title.midX }.map(\.maxX).max()
            let right = bar.buttons.filter { $0.midX > bar.title.midX }.map(\.minX).min()
            let isClear = (left.map { $0 + CGFloat(titleAir()) <= bar.title.minX + 0.5 } ?? true) && (right.map { bar.title.maxX + CGFloat(titleAir()) <= $0 + 0.5 } ?? true)
            print("title: from \(ends(bar.title)) of \(Int(bar.width)), buttons at the left: \(left != nil), at the right: \(right != nil), clear of them: \(isClear)") // lint: allow read by CI
            print("title: buttons from \(bar.buttons.map(ends).joined(separator: ", "))") // lint: allow read by CI
        }
        if bars.isEmpty { print("demo failed: there is no title in a bar") } // lint: allow read by CI
    }

    private static func ends(_ frame: CGRect) -> String { "\(Int(frame.minX.rounded())) to \(Int(frame.maxX.rounded()))" }

    private struct Bar: Equatable {
        let title: CGRect
        let buttons: [CGRect]
        let width: CGFloat
        /// No other page has its title in the same bar.
        let isAlone: Bool
    }

    /// Every bar on the screen with a title of ours. The places come from the views, so none is from an earlier page.
    private static var bars: [Bar] {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.flatMap(views).compactMap { $0 as? UINavigationBar }.filter { $0.window != nil && !$0.isHidden }.flatMap { bar -> [Bar] in
            let inside = views(in: bar).filter { !$0.bounds.isEmpty && isSeen($0, in: bar) }
            func place(_ view: UIView) -> CGRect { view.convert(view.bounds, to: bar) }
            let titles = inside.filter { $0 is Mark.Place }.map(place)
            return titles.map { title in
                // The title may be a button itself, and that stands in the middle of it.
                let buttons = inside.filter { $0 is UIControl }.map(place).filter { abs($0.midX - title.midX) > 2 }
                return Bar(title: title, buttons: buttons.sorted { $0.minX < $1.minX }, width: bar.bounds.width, isAlone: titles.count == 1)
            }
        }
    }

    private static func views(in view: UIView) -> [UIView] { [view] + view.subviews.flatMap(views) }

    private static func isSeen(_ view: UIView, in bar: UIView) -> Bool {
        sequence(first: view) { $0 === bar ? nil : $0.superview }.allSatisfy { !$0.isHidden && $0.alpha > 0.1 }
    }
}
#endif
