import PhotosUI
import SwiftUI

/// What the bar shows of the person's photos, and what it does with them. The drawer lies above the whole screen, because
/// pulled up it covers more than the bar has.
@Observable
final class PhotoTray {
    /// Picked, in their order, and not attached yet.
    var picked: [PhotosPickerItem] = []
    let room: Int
    /// None where there is no camera, or it is in use.
    @ObservationIgnored let takePicture: (() -> Void)?
    @ObservationIgnored let search: () -> Void
    @ObservationIgnored let attach: ([PhotosPickerItem]) -> Void
    @ObservationIgnored let close: () -> Void

    init(
        room: Int, takePicture: (() -> Void)?, search: @escaping () -> Void,
        attach: @escaping ([PhotosPickerItem]) -> Void, close: @escaping () -> Void
    ) {
        self.room = room
        self.takePicture = takePicture
        self.search = search
        self.attach = attach
        self.close = close
    }
}

/// The person's photos under the words, where the keyboard was. Pulled up, they fill the screen up to its top row.
///
/// The picker runs outside the app, which sees only what is chosen. It takes no touch while its opacity is less than full,
/// not even in a fade, and a simulator does not show that. So nothing here fades it: it slides in. What lies on it does no
/// harm.
// CUSTOM: in a sheet of the system's the picker makes that sheet as tall as the screen, whatever height it was given.
struct PhotoDrawer: View {
    let tray: PhotoTray
    /// How far its top is above the lower margin of the screen, and none before the handle was moved.
    @State private var pulled: CGFloat?
    @State private var isPlaced = false
    /// The same when the finger took hold of the handle.
    @State private var start: CGFloat?

    /// What the bar leaves free for it, above the lower margin of the screen. Three photos in a row and a part of a third
    /// row, and never so much that the words above have no room.
    static func low(in window: CGSize) -> CGFloat { window.height > 0 ? min(window.height * 0.42, 313) : 313 }
    private static let edge: CGFloat = 8

    var body: some View {
        GeometryReader { space in
            let low = Self.low(in: space.size)
            let tall = max(space.size.height - Theme.target - Self.edge, low + 1)
            let top = min(max(pulled ?? low, 120), tall)
            // It leaves the edges of the screen on the way up, and meets them there.
            let margin = Self.edge * (1 - min(max((top - low) / (tall - low), 0), 1))
            let shape = RoundedRectangle(cornerRadius: 40, style: .continuous)
            ZStack {
                if PhotoLook.name == "Late" {
                    if isPlaced { photos } else { Color.clear }
                } else if PhotoLook.name == "Fixed" {
                    photos.frame(width: max(space.size.width - 16, 0), height: 340)
                } else if PhotoLook.name == "Strip" {
                    photos.padding(.top, 28)
                } else if PhotoLook.name == "Big" || PhotoLook.name == "Grow" {
                    Color.clear.overlay(alignment: .top) { photos.frame(height: PhotoLook.name == "Grow" && isPlaced ? 339 : 760) }
                } else {
                    photos
                }
                VStack(spacing: 0) {
                    ZStack(alignment: .top) {
                        handle(low: low, tall: tall, top: top)
                        closeButton.padding(Theme.pad).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    Spacer(minLength: 0)
                    actions.padding(.horizontal, 24).padding(.bottom, 24)
                }
            }
            .frame(width: max(space.size.width - 2 * margin, 0), height: max(top + space.safeAreaInsets.bottom - margin, 0))
            .background(Theme.card)
            .clipShape(PhotoLook.name == "NoClip" ? AnyShape(Rectangle()) : AnyShape(shape))
            .overlay { shape.strokeBorder(Theme.line).allowsHitTesting(false) }
            .position(x: space.size.width / 2, y: space.size.height - top + (top + space.safeAreaInsets.bottom - margin) / 2)
        }
        .ignoresSafeArea(.keyboard)
        .task {
            try? await Task.sleep(for: .milliseconds(PhotoLook.name == "Grow" ? 2000 : 400))
            isPlaced = true
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(.escape, tray.close)
    }

    private var photos: some View {
        @Bindable var tray = tray
        return PhotosPicker( // NATIVE
            selection: $tray.picked, maxSelectionCount: max(1, tray.room), selectionBehavior: .continuousAndOrdered, matching: .images
        ) { Text("Photos") }
            .photosPickerStyle(.inline)
            .photosPickerDisabledCapabilities([.search, .collectionNavigation, .stagingArea, .selectionActions])
            .photosPickerAccessoryVisibility(.hidden, edges: .all)
    }

    // CUSTOM: only a sheet has the system's handle.
    private func handle(low: CGFloat, tall: CGFloat, top: CGFloat) -> some View {
        Capsule().fill(.white).frame(width: 56, height: 5)
            .shadow(color: .black.opacity(0.4), radius: 2)
            .padding(.top, 8)
            .frame(width: 180, height: Theme.target, alignment: .top)
            .overlay {
                Grip { pull in
                    switch pull {
                    case .moved(let up):
                        let from = start ?? top
                        start = from
                        pulled = from + up
                    case .ended(let up, let speed):
                        // Where it would come to rest by itself.
                        let end = (start ?? top) + up + speed * 0.2
                        start = nil
                        if end < low * 0.6 { return tray.close() }
                        withAnimation(Theme.quick) { pulled = end > (low + tall) / 2 ? tall : nil }
                    case .tapped:
                        withAnimation(Theme.quick) { pulled = pulled == nil ? tall : nil }
                    }
                }
            }
            .accessibilityElement()
            .accessibilityLabel("Height of the photos")
            .accessibilityValue(pulled == nil ? "Low" : "Tall")
            .accessibilityAdjustableAction { direction in
                withAnimation(Theme.quick) { pulled = direction == .increment ? tall : nil }
            }
    }

    private var closeButton: some View {
        Button(action: tray.close) {
            Image(systemName: "xmark")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.onAccent)
                .frame(width: Theme.target, height: Theme.target)
                .background(Theme.accent, in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Close the photos")
    }

    private var actions: some View {
        HStack {
            if let takePicture = tray.takePicture { RoundButton("Camera", symbol: "camera", action: takePicture) }
            Spacer(minLength: Theme.gap)
            if tray.picked.isEmpty {
                RoundButton("Search all photos", symbol: "magnifyingglass", action: tray.search)
            } else {
                Button { tray.attach(tray.picked) } label: {
                    Text(tray.picked.count == 1 ? "Attach 1 photo" : "Attach \(tray.picked.count) photos")
                        .font(.body.weight(.medium)).foregroundStyle(Theme.onAccent)
                        .monospacedDigit().contentTransition(.numericText())
                        .padding(.horizontal, 20).frame(minHeight: Theme.target)
                        .background(Theme.accent, in: .capsule)
                }
                .buttonStyle(.plain)
            }
        }
        .animation(Theme.quick, value: tray.picked.count)
    }
}

enum PhotoLook { static let name = ProcessInfo.processInfo.environment["TRIAL"] ?? "Base" }

/// Takes hold of the drawer.
// CUSTOM: a view of its own, because a drag that begins on a drawing over the photos goes to the photos.
private struct Grip: UIViewRepresentable {
    enum Pull {
        case moved(up: CGFloat), ended(up: CGFloat, speed: CGFloat), tapped
    }

    let action: (Pull) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(action: action) }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        switch PhotoLook.name {
        case "Faint": view.backgroundColor = UIColor(white: 0, alpha: 0.01)
        case "Shade": view.backgroundColor = UIColor(white: 0, alpha: 0.1)
        case "Half": view.backgroundColor = UIColor(white: 0, alpha: 0.5)
        case "Solid": view.backgroundColor = .black
        default: break
        }
        view.addGestureRecognizer(UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.pan)))
        view.addGestureRecognizer(UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap)))
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { context.coordinator.action = action }

    final class Coordinator: NSObject {
        var action: (Pull) -> Void

        init(action: @escaping (Pull) -> Void) { self.action = action }

        @objc func pan(_ pan: UIPanGestureRecognizer) {
            // Measured in the window, because the handle moves with the drawer.
            let window = pan.view?.window
            let up = -pan.translation(in: window).y
            switch pan.state {
            case .began, .changed: action(.moved(up: up))
            case .ended: action(.ended(up: up, speed: -pan.velocity(in: window).y))
            case .cancelled, .failed: action(.ended(up: up, speed: 0))
            default: break
            }
        }

        @objc func tap() { action(.tapped) }
    }
}
