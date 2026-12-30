#if DEBUG
import UIKit

/// A long hold on a row that shows a conversation. The simulator has no finger, so the system is asked for the menu by the
/// name it has inside UIKit. No build that people get has this file.
enum DemoHold {
    /// Where each row with such a menu is on the screen, by its name.
    static var places: [String: CGRect] = [:]

    static func run(on name: String) async throws {
        // A busy machine is still placing the rows when the page is there, so it looks again for up to ten seconds.
        var under = "nothing"
        for turn in 0..<40 {
            if let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
               // With large text a row can reach below the screen.
               let place = places[name]?.intersection(window.bounds), !place.isEmpty {
                let point = CGPoint(x: place.midX, y: place.midY)
                var view = window.hitTest(point, with: nil)
                under = "\(view.map { String(describing: type(of: $0)) } ?? "no view") at \(point)"
                while let here = view {
                    for case let interaction as UIContextMenuInteraction in here.interactions where present(interaction, at: here.convert(point, from: window)) {
                        return try await waitForMenu(of: name, in: window)
                    }
                    view = here.superview
                }
            }
            // A list makes only the rows near the screen, and with large text not even the first may be one.
            if turn >= 8 { scroll(to: places[name]) }
            try await Task.sleep(for: .milliseconds(250))
        }
        print("demo failed: \(name) has no menu, but \(under)") // lint: allow read by CI
    }

    /// Moves the list in the middle of the screen on by a little, and not beyond its end, until the row is on the screen.
    private static func scroll(to place: CGRect?) {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
              place?.intersects(window.bounds) != true else { return }
        var view = window.hitTest(CGPoint(x: window.bounds.midX, y: window.bounds.midY), with: nil)
        while let here = view, !(here is UIScrollView) { view = here.superview }
        guard let list = view as? UIScrollView else { return }
        let end = max(list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height, list.contentOffset.y)
        list.contentOffset.y = min(list.contentOffset.y + 120, end)
    }

    private static func waitForMenu(of name: String, in window: UIWindow) async throws {
        var isShown = false
        for _ in 0..<40 where !isShown {
            try await Task.sleep(for: .milliseconds(250))
            isShown = shows(window) || window.windowScene?.windows.contains(where: shows) == true
        }
        // It grows out of the row.
        try await Task.sleep(for: .seconds(2))
        print("hold: \(name), menu shown: \(isShown)") // lint: allow read by CI
        if !isShown { print("demo failed: no menu for \(name)") } // lint: allow read by CI
    }

    private static func present(_ interaction: UIContextMenuInteraction, at point: CGPoint) -> Bool {
        let selector = NSSelectorFromString("_presentMenuAtLocation:")
        guard let method = class_getInstanceMethod(UIContextMenuInteraction.self, selector) else { return false }
        typealias Present = @convention(c) (AnyObject, Selector, CGPoint) -> Void
        unsafeBitCast(method_getImplementation(method), to: Present.self)(interaction, selector, point)
        return true
    }

    private static func shows(_ view: UIView) -> Bool {
        String(describing: type(of: view)).contains("ContextMenuContainer") || view.subviews.contains(where: shows)
    }
}
#endif
