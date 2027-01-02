import RealityKit
import RevZeroCore
import SwiftUI

/// The camera's picture with the model in it, and the hands on the model.
struct RoomLayer: View {
    let visit: RoomVisit
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    /// Points covered by the bar or a panel's sheet.
    var bottomInset: CGFloat = 0
    /// The parts list is open, and marks what is selected.
    var listsParts = false
    private var room: Room { visit.room }

    var body: some View {
        ZStack {
            Color.black
            if let camera = visit.camera {
                picture(camera).onChange(of: bottomInset, initial: true) { camera.bottomInset = bottomInset }
                    .onChange(of: brightness, initial: true) { camera.brighten(by: brightness) }
            }
        }
        .ignoresSafeArea()
        .onChange(of: document.id, initial: true) {
            (room.trial.desk, room.hand.desk) = (document.trial, document.trial)
            document.trial.roomHand = room.hand
        }
        .onChange(of: listsParts, initial: true) { room.hand.listsParts = listsParts }
        .onChange(of: document.scene?.id, initial: true) { show() }
        .onChange(of: document.selection) { show() }
        .onChange(of: document.parts) { show() }
        .onChange(of: document.isolated) { show() }
        .sensoryFeedback(.impact, trigger: room.phase) { $1 == .standing && $0 != .held }
        .sensoryFeedback(.selection, trigger: room.percent == 100) { $1 && !room.holdsSize }
    }

    /// Without the flag nobody could take it back.
    private var brightness: Double { app.flags.contains(.debugging) ? app.roomBrightness : 0 }

    private func show() { visit.show(document.shown, selection: document.marked.selection, parts: document.marked.parts) }

    // MARK: - Hands

    private func picture(_ camera: RoomCamera) -> some View {
        ZStack {
            RoomPicture(camera: camera)
            // Touches are read above the camera picture, in the same coordinates.
            RoomTouch(room: room)
                .accessibilityElement()
                .accessibilityLabel("Model in your room")
                .accessibilityHint(gestureHint)
                .accessibilityAction { if !room.isPlaced { room.setDown(with: camera) } }
            // Over a camera's picture all controls are dark.
            HandWords(desk: document.trial).environment(\.colorScheme, .dark).allowsHitTesting(false)
            PartNameTag(desk: document.trial, listsParts: listsParts).environment(\.colorScheme, .dark).allowsHitTesting(false)
        }
        .ignoresSafeArea()
    }

    private var gestureHint: String {
        guard room.isPlaced else { return "Tap to set it down here" }
        return room.holdsSize ? "Drag to move, twist to turn, tap a part to select it" : "Drag to move, twist to turn, pinch to resize, tap a part to select it"
    }
}

/// The fingers on the model in the room: one works its parts or slides it, two turn it and change its size.
// CUSTOM: one rule in the core tells a tap, a hold, a pull and a slide apart (FingerRecognizer), so SwiftUI's own gestures cannot.
private struct RoomTouch: UIViewRepresentable {
    let room: Room

    func makeCoordinator() -> Fingers { Fingers(room) }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        let (room, fingers) = (room, context.coordinator)
        let finger = FingerRecognizer(room.hand) { [weak view] point, radius, _ in
            view?.window?.endEditing(true)
            room.above = view?.window?.safeAreaInsets.top ?? 0
            room.hand.landed(at: point, radius: radius)
        }
        let turn = UIRotationGestureRecognizer(target: fingers, action: #selector(Fingers.turn(_:)))
        let pinch = UIPinchGestureRecognizer(target: fingers, action: #selector(Fingers.pinch(_:)))
        for recognizer in [finger, turn, pinch] {
            recognizer.delegate = fingers
            view.addGestureRecognizer(recognizer)
        }
        view.addGestureRecognizer(UIHoverGestureRecognizer(target: room.hand, action: #selector(ModelHand.hover(_:))))
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {}

    static func dismantleUIView(_ view: UIView, coordinator: Fingers) { coordinator.room.hand.left(isLost: true) }

    final class Fingers: NSObject, UIGestureRecognizerDelegate {
        let room: Room

        init(_ room: Room) { self.room = room }

        @objc func turn(_ recognizer: UIRotationGestureRecognizer) {
            switch recognizer.state {
            case .began, .changed: room.turn(by: Float(recognizer.rotation))
            default: room.endTurn()
            }
        }

        @objc func pinch(_ recognizer: UIPinchGestureRecognizer) {
            switch recognizer.state {
            case .began, .changed: room.zoom(by: Float(recognizer.scale))
            default: room.endZoom()
            }
        }

        /// Two fingers turn the model, but not while one of them has a part.
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool { recognizer is FingerRecognizer || room.hand.touch.stage != .held }

        func gestureRecognizer(_ one: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { one.view === other.view }
    }
}
