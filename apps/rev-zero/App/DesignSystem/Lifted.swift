import RevZeroCore
import SwiftUI

/// Glass, and what the system lifts from the page to open a menu.
///
/// The system shows a picture of a menu's button while the menu opens and closes, and cuts that picture where it likes.
/// Glass in it lost its edge (D579). So glass stands under a button that opens a menu, and never in it:
///
///     MenuButton { Button("Rename") { … } } label: { Text(name).padding(12) }
///         .glass(in: .capsule)
///
/// There is no other way to draw glass, or to open a menu from a label of our own: `scripts/lint.sh` refuses it. Glass
/// inside the label is not drawn at all, so it is missing in every photograph and not only while a menu closes.
extension View {
    /// Liquid Glass in a shape.
    func glass(_ kind: Glass = .regular, in shape: some Shape) -> some View { modifier(OnGlass(kind: kind, shape: shape)) }

    /// What a long hold opens a menu on. `shape` is where the thing ends: the system lifts exactly that. Without one it is
    /// the system's own, for the rows it draws.
    func holdMenu(@ViewBuilder _ items: () -> some View) -> some View {
        lifted().contextMenu(menuItems: items) // NATIVE
    }

    func holdMenu(in shape: some Shape, @ViewBuilder _ items: () -> some View) -> some View {
        lifted(in: shape).contextMenu(menuItems: items) // NATIVE
    }

    /// The same with something to look at above the menu.
    func holdMenu(in shape: some Shape, @ViewBuilder _ items: () -> some View, @ViewBuilder preview: () -> some View) -> some View {
        lifted(in: shape).contextMenu(menuItems: items, preview: preview) // NATIVE
    }

    /// `holdMenu` has this in it. It stands alone only where the menu itself is still the system's.
    func lifted(in shape: some Shape) -> some View { lifted().contentShape(Host.menuShape, shape) }

    private func lifted() -> some View { environment(\.isLifted, true) }
}

/// A button with a face of our own that opens the system's menu.
struct MenuButton<Items: View, Face: View>: View {
    @ViewBuilder let items: Items
    @ViewBuilder let label: Face

    var body: some View {
        Menu { items } label: { label.environment(\.isLifted, true) } // NATIVE
    }
}

private struct OnGlass<S: Shape>: ViewModifier {
    let kind: Glass
    let shape: S
    @Environment(\.isLifted) private var isLifted

    func body(content: Content) -> some View {
        if drawsGlass(isLifted: isLifted) {
            content.glassEffect(kind, in: shape) // NATIVE: Liquid Glass
        } else {
            content
        }
    }
}

private extension EnvironmentValues {
    /// In what the system lifts from the page.
    @Entry var isLifted = false
}
