#if DEBUG
import UIKit

/// A long hold on a row that shows a conversation. The simulator has no finger, so the system is asked for the menu by the
/// name it has inside UIKit. No build that people get has this file.
enum DemoHold {
    /// Where each row with such a menu is on the screen, by its name.
    static var places: [String: CGRect] = [:]

    static func run(on name: String) async throws {
        guard let place = places[name], let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else {
            return print("demo failed: \(name) has no row to hold") // lint: allow read by CI
        }
        let point = CGPoint(x: place.midX, y: place.midY)
        var view = window.hitTest(point, with: nil)
        while let here = view {
            for case let interaction as UIContextMenuInteraction in here.interactions where present(interaction, at: here.convert(point, from: window)) {
                try await Task.sleep(for: .seconds(2))
                let isShown = shows(window) || window.windowScene?.windows.contains(where: shows) == true
                print("hold: \(name), menu shown: \(isShown)") // lint: allow read by CI
                if !isShown { print("demo failed: no menu for \(name)") } // lint: allow read by CI
                return
            }
            view = here.superview
        }
        print("demo failed: \(name) has no menu") // lint: allow read by CI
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
