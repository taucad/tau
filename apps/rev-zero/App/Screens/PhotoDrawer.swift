import PhotosUI
import SwiftUI

/// The person's photos in a drawer: under the words at first, where the keyboard was, and over them once it is pulled up.
///
/// The picker runs outside the app, which sees only what is chosen. It takes no touch while its opacity is less than
/// full, not even during a fade, and a simulator does not show that. So the system's own sheet brings it here, and nothing
/// may fade or dim it. Buttons that lie on it do no harm.
struct PhotoDrawer: View {
    /// How far it is pulled up, and how the words above make room for it.
    struct Heights {
        let low, tall: CGFloat

        /// Low, the photos stay three in a row, which the system changes in a wider shape. Tall, it ends under the top row.
        init(window: CGSize) {
            low = window.height > 0 ? min(window.height * 0.42, 313) : 313
            tall = max(window.height - Theme.target - Theme.pad, low + 1)
        }
    }

    @Binding var photos: [PhotosPickerItem]
    let room: Int
    let heights: Heights
    /// None where there is no camera, or it is in use.
    let takePicture: (() -> Void)?
    let search: () -> Void
    let attach: () -> Void
    let close: () -> Void
    @State private var detent: PresentationDetent

    init(
        photos: Binding<[PhotosPickerItem]>, room: Int, heights: Heights, takePicture: (() -> Void)?,
        search: @escaping () -> Void, attach: @escaping () -> Void, close: @escaping () -> Void
    ) {
        _photos = photos
        self.room = room
        self.heights = heights
        self.takePicture = takePicture
        self.search = search
        self.attach = attach
        self.close = close
        _detent = State(initialValue: .height(heights.low))
    }

    private var low: PresentationDetent { .height(heights.low) }
    private var tall: PresentationDetent { .height(heights.tall) }

    var body: some View {
        PhotosPicker( // NATIVE
            selection: $photos, maxSelectionCount: max(1, room), selectionBehavior: .continuousAndOrdered, matching: .images
        ) { Text("Photos") }
            .photosPickerStyle(.inline)
            .photosPickerDisabledCapabilities([.search, .collectionNavigation, .stagingArea, .selectionActions])
            .photosPickerAccessoryVisibility(.hidden, edges: .all)
            .ignoresSafeArea()
            .overlay(alignment: .top) { handle }
            .overlay(alignment: .topLeading) { closeButton.padding(Theme.pad) }
            .overlay(alignment: .bottom) { actions.padding(.horizontal, 24).padding(.bottom, 24).ignoresSafeArea() }
            .animation(Theme.quick, value: photos.count)
            .presentationDetents([low, tall], selection: $detent)
            .presentationDragIndicator(.hidden)
            .presentationBackground(Theme.card)
            // The words above can be read, written and sent.
            .presentationBackgroundInteraction(.enabled)
    }

    // CUSTOM: the system's handle is too small to take hold of here, because the photos beneath it take every other touch.
    private var handle: some View {
        Capsule().fill(.white).frame(width: 56, height: 5)
            .shadow(color: .black.opacity(0.4), radius: 2)
            .padding(.top, 8)
            .frame(width: 160, height: Theme.target, alignment: .top)
            .contentShape(.rect)
            .onTapGesture { detent = detent == low ? tall : low }
            .accessibilityElement()
            .accessibilityLabel("Height of the photos")
            .accessibilityValue(detent == low ? "Low" : "Tall")
            .accessibilityAdjustableAction { detent = $0 == .increment ? tall : low }
    }

    private var closeButton: some View {
        Button(action: close) {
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
            if let takePicture { RoundButton("Camera", symbol: "camera", action: takePicture) }
            Spacer(minLength: Theme.gap)
            if photos.isEmpty {
                RoundButton("Search all photos", symbol: "magnifyingglass", action: search)
            } else {
                Button(action: attach) {
                    Text(photos.count == 1 ? "Attach 1 photo" : "Attach \(photos.count) photos")
                        .font(.body.weight(.medium)).foregroundStyle(Theme.onAccent)
                        .monospacedDigit().contentTransition(.numericText())
                        .padding(.horizontal, 20).frame(minHeight: Theme.target)
                        .background(Theme.accent, in: .capsule)
                }
                .buttonStyle(.plain)
            }
        }
    }
}
