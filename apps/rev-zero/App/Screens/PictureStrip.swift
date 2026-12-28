import RevZeroCore
import SwiftUI

/// The pictures that go with what is being written, above the words. The bar of the assistant and that of a session show
/// them alike.
struct PictureStrip: View {
    @Binding var pictures: [Attachment]
    @State private var width: CGFloat = 0

    var body: some View {
        let talk = Theme.talk
        // The core sees to it that the last one in sight is cut when there are more.
        let side = CGFloat(pictureSide(width: UInt32(max(0, width - talk.pictureInset)), count: UInt32(pictures.count)))
        ScrollViewReader { row in
            ScrollView(.horizontal) {
                HStack(spacing: talk.pictureGap) {
                    ForEach(Array(pictures.enumerated()), id: \.element.id) { place, picture in
                        PictureTile(picture: picture, side: side, radius: talk.pictureRadius)
                            .accessibilityLabel(pictures.count == 1 ? "Picture to send" : "Picture \(place + 1) of \(pictures.count)")
                            .overlay(alignment: .topTrailing) { remove(picture, place) }
                            .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                }
                .padding(.horizontal, talk.pictureInset)
            }
            .scrollIndicators(.hidden)
            // One that was just added is seen.
            .onChange(of: pictures.count) { before, now in
                if now > before, let last = pictures.last { withAnimation(Theme.quick) { row.scrollTo(last.id, anchor: .trailing) } }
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
                .frame(width: Theme.target, height: Theme.target, alignment: .topTrailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(pictures.count == 1 ? "Remove the picture" : "Remove picture \(place + 1)")
    }
}

/// Beside the words, because over a keyboard a low window has no height for a strip above them. A tap takes one out.
struct SmallPictureStrip: View {
    @Binding var pictures: [Attachment]

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Theme.talk.pictureGap) {
                ForEach(pictures) { picture in
                    Button { pictures.removeAll { $0.id == picture.id } } label: {
                        PictureTile(picture: picture, side: Theme.target, radius: 10)
                            .overlay(alignment: .topTrailing) { RemoveMark(size: 16).padding(2) }
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove the picture")
                }
            }
        }
        .scrollIndicators(.hidden)
        // Three side by side, and the rest a pull away.
        .frame(width: CGFloat(min(pictures.count, 3)) * (Theme.target + CGFloat(Theme.talk.pictureGap)))
        .padding(.leading, 12)
        .padding(.top, 8)
    }
}

private struct PictureTile: View {
    let picture: Attachment
    let side: CGFloat
    let radius: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius)
        Group {
            if let image = UIImage(data: picture.preview) { Image(uiImage: image).resizable().scaledToFill() } else { Theme.fill }
        }
        .frame(width: side, height: side)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Theme.line) }
    }
}

/// A cross on a disc. A thin edge keeps the disc in sight on a picture as dark as itself.
private struct RemoveMark: View {
    let size: CGFloat

    var body: some View {
        Image(systemName: "xmark")
            .font(.system(size: size * 0.46, weight: .bold))
            .foregroundStyle(Theme.onAccent)
            .frame(width: size, height: size)
            .background(Theme.accent, in: .circle)
            .overlay { Circle().strokeBorder(Theme.onAccent.opacity(0.35)) }
    }
}
