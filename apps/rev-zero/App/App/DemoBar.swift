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

    /// What `report` says, once the page is there. On a busy Mac the way to it takes more than two seconds: the bar then still has the
    /// titles of both pages, or no button at the right yet. What is not there after 15 more is said as it is.
    static func reportAtRest(withRight: Bool) async throws {
        try await Task.sleep(for: .seconds(2))
        for _ in 0 ..< 60 where !isAtRest(withRight: withRight) { try await Task.sleep(for: .milliseconds(250)) }
        report()
    }

    private static func isAtRest(withRight: Bool) -> Bool {
        guard let bar = bars.first, bars.count == 1, faults.isEmpty else { return false }
        return !withRight || bar.buttons.contains { $0.midX > bar.title.midX }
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

    private struct Bar {
        let title: CGRect
        let buttons: [CGRect]
        let width: CGFloat
    }

    /// Every bar on the screen with a title of ours. The places come from the views, so none is from an earlier page.
    private static var bars: [Bar] {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.flatMap(views).compactMap { $0 as? UINavigationBar }.filter { $0.window != nil && !$0.isHidden }.flatMap { bar -> [Bar] in
            let inside = views(in: bar).filter { !$0.bounds.isEmpty && isSeen($0, in: bar) }
            func place(_ view: UIView) -> CGRect { view.convert(view.bounds, to: bar) }
            return inside.filter { $0 is Mark.Place }.map(place).map { title in
                // The title may be a button itself, and that stands in the middle of it.
                let buttons = inside.filter { $0 is UIControl }.map(place).filter { abs($0.midX - title.midX) > 2 }
                return Bar(title: title, buttons: buttons.sorted { $0.minX < $1.minX }, width: bar.bounds.width)
            }
        }
    }

    private static func views(in view: UIView) -> [UIView] { [view] + view.subviews.flatMap(views) }

    private static func isSeen(_ view: UIView, in bar: UIView) -> Bool {
        sequence(first: view) { $0 === bar ? nil : $0.superview }.allSatisfy { !$0.isHidden && $0.alpha > 0.1 }
    }
}
#endif
