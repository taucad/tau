#if DEBUG
import RevZeroCore
import SwiftUI
import UIKit

/// Measures the rows of the columns against each other and against the system's bar (D1110). The core shares out the window and
/// says what stands in each row, and this looks at what was really drawn: all rows are level, and none reaches over its
/// neighbour. No build that people get has this file.
enum DemoRows {
    /// Behind a row of our own, as wide and as high as its buttons.
    struct Mark: UIViewRepresentable {
        final class Place: UIView {}

        func makeUIView(context: Context) -> Place {
            let place = Place()
            place.isUserInteractionEnabled = false
            return place
        }

        func updateUIView(_ place: Place, context: Context) {}
    }

    /// Waits until no row has moved for a second, because a column slides in and one that is on its way is not measured.
    static func rest() async {
        var (seen, still) = ([CGRect](), 0)
        for _ in 0 ..< 60 where still < 4 {
            try? await Task.sleep(for: .milliseconds(250))
            let now = windows.flatMap { window in views(in: window).filter { $0 is Mark.Place }.map { $0.convert($0.bounds, to: window) } }
            (seen, still) = (now, now == seen ? still + 1 : 0)
        }
    }

    private static var windows: [UIWindow] { UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow } }

    /// How many rows were last measured against the bar, because nothing is off either where nothing was looked at.
    private(set) static var count = 0

    static var faults: [String] {
        count = 0
        guard let window = windows.first, window.rootViewController?.presentedViewController == nil else { return [] }
        let all = views(in: window).filter { !$0.bounds.isEmpty && isSeen($0) }
        func place(_ view: UIView) -> CGRect { view.convert(view.bounds, to: window) }
        // What has been moved aside to show the list beneath it is no column beside it.
        let rows = all.filter { $0 is Mark.Place }.map(place).filter { window.bounds.contains($0) }.sorted { $0.minX < $1.minX }
        let bars = all.filter { $0 is UINavigationBar }
        guard !rows.isEmpty, bars.count == 1, let bar = bars.first.map(place), window.bounds.insetBy(dx: -1, dy: -1).contains(bar) else { return [] }
        let titles = all.filter { $0 is DemoBar.Mark.Place }.map(place).filter { bar.contains(CGPoint(x: $0.midX, y: $0.midY)) }
        count = titles.isEmpty ? 0 : rows.count
        return rows.flatMap { row -> [String] in
            var faults: [String] = []
            if row.minX < bar.maxX - 1, bar.minX < row.maxX - 1 { faults.append("the bar from \(ends(bar)) reaches over the row of a column from \(ends(row))") }
            for title in titles where abs(title.midY - row.midY) > 1 { faults.append("the row of a column is at \(row.midY) and the bar beside it at \(title.midY)") }
            return faults
        }
    }

    private static func ends(_ frame: CGRect) -> String { "\(Int(frame.minX.rounded())) to \(Int(frame.maxX.rounded()))" }
    private static func views(in view: UIView) -> [UIView] { [view] + view.subviews.flatMap(views) }
    private static func isSeen(_ view: UIView) -> Bool { sequence(first: view) { $0.superview }.allSatisfy { !$0.isHidden && $0.alpha > 0.1 } }
}
#endif
