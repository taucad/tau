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
            let slidesNow = stack.transitionCoordinator != nil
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

    private static func find(in controller: UIViewController) -> UINavigationController? {
        if let stack = controller as? UINavigationController { return stack }
        for child in controller.children { if let stack = find(in: child) { return stack } }
        return nil
    }
}
#endif
