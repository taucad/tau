import Foundation
import ImageIO
import RevZeroCore
#if os(iOS)
import UIKit
#endif
import UniformTypeIdentifiers

/// A picture that goes to the assistant with a request. It is written afresh, so where and when it was taken stay behind.
nonisolated struct Attachment: Identifiable, Hashable, Sendable {
    /// How many go with one request.
    static let limit = 16

    let id = UUID()
    /// As it is sent. No more than a model looks at, so a photo of 48 megapixels is never held.
    let data: Data
    /// For the composer.
    let preview: Data

    /// From the camera, which gives a picture and no file.
    @concurrent static func make(from photo: UIImage) async -> Attachment? {
        guard let data = photo.jpegData(compressionQuality: 0.9) else { return nil }
        return await make(from: data)
    }

    @concurrent static func make(from data: Data) async -> Attachment? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let picture = jpeg(source, side: 1_280), let preview = jpeg(source, side: previewSide(of: source))
        else { return nil }
        return Attachment(data: picture, preview: preview)
    }

    /// The composer fills a square with it, so the shorter side has to be sharp: a picture of a phone's screen is twice as
    /// long as it is wide.
    private static func previewSide(of source: CGImageSource) -> Int {
        let short = 3 * Int(Theme.talk.pictureMost)
        let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        guard let width = facts?[kCGImagePropertyPixelWidth] as? Int, let height = facts?[kCGImagePropertyPixelHeight] as? Int, min(width, height) > 0
        else { return short }
        return min(1_280, short * max(width, height) / min(width, height))
    }

    private static func jpeg(_ source: CGImageSource, side: Int) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ]
        let data = NSMutableData()
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let file = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }

    var block: JSONValue { Self.block(of: data) }

    static func block(of data: Data) -> JSONValue {
        ["type": "image", "source": ["type": "base64", "media_type": "image/jpeg", "data": .string(data.base64EncodedString())]]
    }
}

nonisolated extension ChatEntry {
    /// What the person sent.
    init(_ words: String, with pictures: [Attachment], staysHere: Bool? = nil, answers: ChatEntry.ID? = nil, number: UInt64? = nil, tapped: String? = nil) {
        self.init(role: .person, text: words, pictures: pictures.isEmpty ? nil : pictures.count, shown: pictures.isEmpty ? nil : pictures.map(\.id), staysHere: staysHere, answers: answers, number: number, tapped: tapped)
    }
}

/// Something the person sent while the assistant works, until it goes in.
nonisolated struct FollowUp: Identifiable, Equatable {
    let id = UUID()
    let words: String
    let pictures: [Attachment]
    /// The question it answers with a tap.
    var answers: ChatEntry.ID?
    /// The title of the choice, when it is one.
    var tapped: String?
    /// Its place on the project's one count of what the person says.
    var number: UInt64?
    /// What the assistant has to know of the screen that it was written at.
    var aside: String?
    /// The project's agents have it, and read it when their coordinator is next asked. It cannot be taken back.
    var isHanded = false

    /// As the assistant gets it, in the middle of its work.
    var blocks: [JSONValue] {
        [["type": "text", "text": .string(meanwhileWords(text: ChatEntry.told(words, number: number), aside: aside))]] + pictures.map(\.block)
    }
}

/// What is written in the bar and not sent. There is one bar at a time, and one of these for all of them, so words
/// outlive the screen they were begun on while the assistant goes from one to the next.
nonisolated struct Draft: Equatable {
    var words = ""
    var pictures: [Attachment] = []
    var isEmpty: Bool { pictures.isEmpty && words.allSatisfy(\.isWhitespace) }

    /// Put something that was sent back before what is written now.
    mutating func take(back message: FollowUp) {
        words = takenBack(sent: message.words, written: words)
        pictures = Array((message.pictures + pictures).prefix(Attachment.limit))
    }
}
