import AVFoundation
import RealityKit
import RevZeroCore
import SwiftUI

/// The model in the room, with the assistant at hand.
struct RoomScreen: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @State private var room = Room()
    @State private var subscription: EventSubscription?
    @State private var isCameraAllowed: Bool?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if isCameraAllowed == true { camera } else if isCameraAllowed == false { refusal }
        }
        .overlay(alignment: .top) { controls }
        .safeAreaInset(edge: .bottom) { AgentBar() }
        // Controls float over a camera picture, whatever the phone's own appearance.
        .environment(\.colorScheme, .dark)
        .statusBarHidden()
        .task { isCameraAllowed = await AVCaptureDevice.requestAccess(for: .video) }
        .onChange(of: document.schedule.shown, initial: true) { room.show(document.scene, selection: document.selection) }
        .onChange(of: document.selection) { room.show(document.scene, selection: document.selection) }
    }

    private var camera: some View {
        // NATIVE: RealityView with the system's spatial tracking.
        RealityView { content in
            content.camera = .spatialTracking
            content.add(room.anchor)
            subscription = content.subscribe(to: SceneEvents.AnchoredStateChanged.self, on: room.anchor) { [room] event in
                room.placed(event.isAnchored)
            }
        }
        .ignoresSafeArea()
        .gesture(DragGesture(minimumDistance: 8).targetedToAnyEntity().onChanged { value in
            if let point = value.unproject(value.location, from: .local, to: .scene, ontoPlane: room.plane) { room.move(to: point) }
        })
        .simultaneousGesture(RotateGesture().onChanged { room.turn(by: Float($0.rotation.radians)) }.onEnded { _ in room.endGesture() })
        .simultaneousGesture(MagnifyGesture().onChanged { room.zoom(by: Float($0.magnification)) }.onEnded { _ in room.endGesture() })
        .simultaneousGesture(SpatialTapGesture().targetedToAnyEntity().onEnded { document.selection = room.statement(of: $0.entity) })
        .accessibilityLabel("Model in your room")
        .accessibilityHint("Drag to move, twist to turn, pinch to resize")
    }

    private var controls: some View {
        VStack(spacing: Theme.gap) {
            HStack {
                RoundButton("Close", symbol: "xmark") { app.isInRoom = false }
                Spacer()
                if room.isPlaced {
                    Button { withAnimation(Theme.quick) { room.lifeSize() } } label: {
                        Text(room.scale == 1 ? "Life size" : "\(Double(room.scale), format: .percent.precision(.fractionLength(0)))")
                            .monospacedDigit().contentTransition(.numericText()).frame(minHeight: 30)
                    }
                    .buttonStyle(.glass) // NATIVE: glass over the camera picture
                    .accessibilityHint("Return to life size")
                }
                Spacer()
                RoundButton("Place again", symbol: "viewfinder") { room.placeAgain() }
            }
            if let hint {
                Text(hint)
                    .font(.subheadline.weight(.medium))
                    .padding(.horizontal, Theme.pad).padding(.vertical, 10)
                    .glassEffect() // NATIVE: glass over the camera picture
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Theme.pad)
        .animation(Theme.quick, value: room.isPlaced)
    }

    private var hint: String? {
        if isCameraAllowed != true { return nil }
        if let problem = room.problem { return problem }
        return room.isPlaced ? nil : "Point your phone at a table or the floor"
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
