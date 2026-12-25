import AVFoundation
import RealityKit
import RevZeroCore
import SwiftUI

/// The model in the room, with the assistant at hand.
struct RoomScreen: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @State private var room = Room()
    @State private var camera: RoomCamera?
    @State private var isRefused = false
    /// From the finger to the model's foot on the picture, while it is dragged.
    @State private var grip: CGSize?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let camera { picture(camera) } else if isRefused { refusal }
        }
        .overlay(alignment: .top) { controls }
        .safeAreaInset(edge: .bottom) { AgentBar() }
        // Controls float over a camera picture, whatever the phone's own appearance.
        .environment(\.colorScheme, .dark)
        .statusBarHidden()
        .task {
            guard camera == nil else { return }
            guard await AVCaptureDevice.requestAccess(for: .video) else { return isRefused = true }
            camera = RoomCamera(showing: room.anchor) { [room] camera in
                guard !room.isPlaced, let sight = camera.sight else { return }
                room.hang(in: sight)
                if !room.isShaping, let surface = camera.steadySurface() { room.land(on: surface, in: sight) }
            }
        }
        .onChange(of: document.schedule.shown, initial: true) { room.show(document.scene, selection: document.selection) }
        .onChange(of: document.selection) { room.show(document.scene, selection: document.selection) }
    }

    private func picture(_ camera: RoomCamera) -> some View {
        ZStack {
            RoomPicture(camera: camera)
            // Touches are read above the camera picture, in the same coordinates.
            Color.clear.contentShape(.rect)
                .gesture(DragGesture(minimumDistance: 8).onChanged { drag($0, camera) }.onEnded { _ in grip = nil })
                .simultaneousGesture(RotateGesture().onChanged { room.turn(by: Float($0.rotation.radians)) }.onEnded { _ in room.endGesture() })
                .simultaneousGesture(MagnifyGesture().onChanged { room.zoom(by: Float($0.magnification)) }.onEnded { _ in room.endGesture() })
                .simultaneousGesture(SpatialTapGesture().onEnded { tap($0.location, camera) })
                .accessibilityElement()
                .accessibilityLabel("Model in your room")
                .accessibilityHint(room.isPlaced ? "Drag to move, twist to turn, pinch to resize" : "Tap to set it down here")
                .accessibilityAction { room.setDown() }
        }
        .ignoresSafeArea()
    }

    /// Slide the model's foot over the surfaces under it, without a jump to the finger.
    private func drag(_ value: DragGesture.Value, _ camera: RoomCamera) {
        guard room.isPlaced, !room.isShaping else { return grip = nil }
        if grip == nil, let foot = camera.place(of: room.foot) {
            grip = CGSize(width: foot.x - value.location.x, height: foot.y - value.location.y)
        }
        guard let grip else { return }
        let place = CGPoint(x: value.location.x + grip.width, y: value.location.y + grip.height)
        if let point = camera.point(at: place, height: room.foot.y) { room.move(to: point) }
    }

    private func tap(_ place: CGPoint, _ camera: RoomCamera) {
        guard room.isPlaced else { return room.setDown() }
        if let entity = camera.entity(at: place) { document.selection = room.statement(of: entity) }
    }

    private var controls: some View {
        VStack(spacing: Theme.gap) {
            HStack {
                RoundButton("Close", symbol: "xmark") { app.isInRoom = false }
                Spacer()
                if room.isPlaced || room.scale != 1 {
                    Button { withAnimation(Theme.quick) { room.lifeSize() } } label: {
                        Text(room.scale == 1 ? "Life size" : "\(Double(room.scale), format: .percent.precision(.fractionLength(0)))")
                            .monospacedDigit().contentTransition(.numericText()).frame(minHeight: 30)
                    }
                    .buttonStyle(.glass) // NATIVE: glass over the camera picture
                    .accessibilityHint("Return to life size")
                }
                Spacer()
                RoundButton("Place again", symbol: "viewfinder") {
                    room.placeAgain()
                    camera?.start()
                }
            }
            if let hint {
                Text(hint)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 10)
                    .glassEffect() // NATIVE: glass over the camera picture
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Theme.pad)
        .animation(Theme.quick, value: room.isPlaced)
    }

    private var hint: String? {
        guard let camera else { return nil }
        if let problem = room.problem { return problem }
        if camera.isBlind { return "The camera is not giving a picture. Close this and open it again." }
        return room.isPlaced ? nil : "Move your phone over a surface, or tap to place it here"
    }

    private var refusal: some View {
        ContentUnavailableView {
            Label("Camera is off", systemImage: "camera")
        } description: {
            Text("Allow the camera in Settings to see your model in the room.")
        } actions: {
            if let settings = URL(string: UIApplication.openSettingsURLString) { Link("Open Settings", destination: settings) }
        }
    }
}
