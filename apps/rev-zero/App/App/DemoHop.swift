#if DEBUG
import UIKit

/// A way to a session, past several screens or in place of the page of all: it slides once, and the way back never leads to that
/// page.
enum DemoHop {
    static func run(in app: AppModel, jump: () -> Void) async {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard let root = scene?.keyWindow?.rootViewController, let stack = find(in: root) else {
            return print("demo failed: no stack") // lint: allow read by CI
        }
        var (depths, slides, isSliding) = ([stack.viewControllers.count], 0, false)
        jump()
        for _ in 0..<250 {
            try? await Task.sleep(for: .milliseconds(8))
            if depths.last != stack.viewControllers.count { depths.append(stack.viewControllers.count) }
            // What takes the place of a screen is moved by the app and not by the stack.
            let slidesNow = stack.transitionCoordinator != nil || depths.count == 1 && isComingIn(to: stack.view)
            if slidesNow, !isSliding { slides += 1 }
            isSliding = slidesNow
        }
        var back: [String] = []
        for _ in app.sessionScreens {
            // As the button at the top left does it.
            stack.popViewController(animated: true)
            try? await Task.sleep(for: .seconds(1))
            back.append(app.session?.title ?? (app.isAtSessions ? "all" : "the project"))
        }
        print("hop: screens \(depths.map(String.init).joined(separator: ", ")), slides \(slides), back to \(back.joined(separator: ", "))") // lint: allow read by CI
    }

    /// Something that scrolls and is as wide as the screen is on its way in from the right.
    private static func isComingIn(to screen: UIView) -> Bool {
        guard let front = screen.layer.presentation() else { return false }
        func comes(_ view: UIView) -> Bool {
            if view is UIScrollView, let layer = view.layer.presentation(), layer.bounds.width > front.bounds.width * 0.9 {
                let left = layer.convert(layer.bounds, to: front).minX
                if left > 1, left < front.bounds.width - 1 { return true }
            }
            return view.subviews.contains(where: comes)
        }
        return comes(screen)
    }

    private static func find(in controller: UIViewController) -> UINavigationController? {
        if let stack = controller as? UINavigationController { return stack }
        for child in controller.children { if let stack = find(in: child) { return stack } }
        return nil
    }
}
#endif
