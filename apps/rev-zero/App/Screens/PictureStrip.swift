import RevZeroCore
import SwiftUI

/// The pictures that go with what is being written, above the words. The bar of the assistant and that of a session show
/// them alike. A tap shows one as large as the screen, and the others are a swipe away.
struct PictureStrip: View {
    @Binding var pictures: [Attachment]
    /// Chosen, and still loading.
    var arriving = 0
    @Environment(AppModel.self) private var app
    @State private var width: CGFloat = 0
    private static let corner: CGFloat = 32

    var body: some View {
        let talk = Theme.talk
        // The core sees to it that the last one in sight is cut when there are more.
        let side = CGFloat(pictureSide(width: UInt32(max(0, width - talk.pictureInset)), count: UInt32(pictures.count + arriving)))
        ScrollViewReader { row in
            ScrollView(.horizontal) {
                HStack(spacing: talk.pictureGap) {
                    ForEach(Array(pictures.enumerated()), id: \.element.id) { place, picture in
                        Button { Task { await app.show($pictures, from: picture) } } label: { PictureTile(picture: picture, side: side, radius: talk.pictureRadius) }
                            .buttonStyle(.plain)
                            .accessibilityLabel(pictures.count == 1 ? "Picture to send" : "Picture \(place + 1) of \(pictures.count)")
                            .accessibilityHint("Shows it larger")
                            .overlay(alignment: .topTrailing) { remove(picture, place) }
                            .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                    ForEach(0..<arriving, id: \.self) { ArrivingTile(side: side, radius: talk.pictureRadius).id("arriving \($0)") }
                }
                .padding(.horizontal, talk.pictureInset)
            }
            .scrollIndicators(.hidden)
            // One that was just added is seen.
            .onChange(of: pictures.count + arriving) { before, now in
                guard now > before else { return }
                withAnimation(Theme.quick) {
                    if arriving > 0 { row.scrollTo("arriving \(arriving - 1)", anchor: .trailing) } else if let last = pictures.last { row.scrollTo(last.id, anchor: .trailing) }
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .padding(.top, talk.pictureInset)
        // What scrolls out goes behind the round corners of the card.
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: talk.cardRadius, topTrailingRadius: talk.cardRadius))
        // The field below has room of its own above its words.
        .padding(.bottom, max(0, talk.pictureWords - 14))
    }

    private func remove(_ picture: Attachment, _ place: Int) -> some View {
        Button { pictures.removeAll { $0.id == picture.id } } label: {
            RemoveMark(size: Theme.talk.remove)
                .padding(Theme.talk.removeInset)
                // Less than a full target, which would reach over the middle of the picture: a tap there shows it.
                .frame(width: Self.corner, height: Self.corner, alignment: .topTrailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(pictures.count == 1 ? "Remove the picture" : "Remove picture \(place + 1)")
    }
}

/// Among the buttons under the words, because over a keyboard a low window has no height for a strip above them. A tap
/// takes one out, because a cross of its own would be too small for a finger, and a long hold offers to show it.
struct SmallPictureStrip: View {
    @Binding var pictures: [Attachment]
    var arriving = 0
    @Environment(AppModel.self) private var app
    /// As high as the buttons beside them look.
    private static let side: CGFloat = 36

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Theme.talk.pictureGap) {
                ForEach(pictures) { picture in
                    Button { pictures.removeAll { $0.id == picture.id } } label: {
                        PictureTile(picture: picture, side: Self.side, radius: Theme.pictureRadius)
                            .overlay(alignment: .topTrailing) { RemoveMark(size: 16).padding(2) }
                            .frame(height: Theme.target)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .contextMenu { // NATIVE
                        Button("Show it larger", systemImage: "arrow.up.left.and.arrow.down.right") { Task { await app.show($pictures, from: picture) } }
                    }
                    .accessibilityLabel("Remove the picture")
                }
                ForEach(0..<arriving, id: \.self) { _ in ArrivingTile(side: Self.side, radius: Theme.pictureRadius) }
            }
        }
        .scrollIndicators(.hidden)
        // Three and a part of the next, so that it shows when there are more.
        .frame(width: min(CGFloat(pictures.count + arriving), 3.5) * (Self.side + Theme.talk.pictureGap))
        .padding(.leading, Theme.talk.within)
    }
}

private struct PictureTile: View {
    let picture: Attachment
    let side: CGFloat
    let radius: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius)
        let image = UIImage(data: picture.preview)
        Group {
            if let image { Image(uiImage: image).resizable().scaledToFill() } else { Theme.fill }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .opens(picture.id.uuidString, as: image, cornerRadius: radius)
        .overlay { shape.strokeBorder(Theme.line) }
        // What is cut off would still take a finger, and lies on the pictures beside it.
        .contentShape(shape)
    }
}

/// The place of a picture that is still loading.
private struct ArrivingTile: View {
    let side: CGFloat
    let radius: CGFloat

    var body: some View {
        ProgressView()
            .frame(width: side, height: side)
            .background(Theme.fill, in: .rect(cornerRadius: radius))
            .accessibilityLabel("A picture is loading")
    }
}

/// A cross on a disc. A thin edge keeps the disc in sight on a picture as dark as itself.
private struct RemoveMark: View {
    let size: CGFloat

    var body: some View {
        Image(systemName: "xmark")
            .symbol(in: size, .filled)
            .frame(width: size, height: size)
            .background(Theme.accent, in: .circle)
            .overlay { Circle().strokeBorder(Theme.onAccent.opacity(0.35)) }
    }
}
