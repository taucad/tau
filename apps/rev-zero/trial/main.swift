import SwiftUI
import AppKit

final class Seen: @unchecked Sendable { var lines = 0 }
let seen = Seen()
struct Mark: TextAttribute {}
struct Plain: TextRenderer {
    let pad: CGFloat
    var displayPadding: EdgeInsets { EdgeInsets(top: 0, leading: pad, bottom: 0, trailing: pad) }
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        seen.lines = layout.count
        for line in layout { context.draw(line) }
    }
}
struct Bare: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        seen.lines = layout.count
        for line in layout { context.draw(line) }
    }
}
@MainActor func words(_ joiner: String) -> Text {
    func name(_ title: String) -> Text { Text("\(Text("\u{2002}\(joiner)\u{2003}\(joiner)").customAttribute(Mark()))\(Text(title).customAttribute(Mark()))\(Text("\(joiner)\u{2002}\(joiner)").customAttribute(Mark()))") }
    return Text("\(name("The clasp a thumb can open")) is shaped, and the spring behind it comes next. It has to fit \(name("the lid")), so the two go on together.")
}
@MainActor func test(_ label: String, _ make: () -> AnyView) {
    var bad: [String] = []; var count = 0
    var width: CGFloat = 230
    while width < 420 {
        let view = VStack(alignment: .leading, spacing: 8) { HStack(alignment: .firstTextBaseline, spacing: 0) { Text("•").frame(minWidth: 20, alignment: .leading); make() } }
            .frame(maxWidth: .infinity, alignment: .leading).font(.system(size: 16)).frame(width: width)
        let renderer = ImageRenderer(content: view)
        renderer.scale = 3
        guard let image = renderer.nsImage else { print("no image"); return }
        count += 1
        let measured = Int((image.size.height / 19).rounded())
        if measured != seen.lines { bad.append("\((width * 100).rounded() / 100): \(measured) for \(seen.lines)") }
        width += 1.0 / 3
    }
    print("\(label): \(bad.count) of \(count) widths off  \(bad.prefix(8))")
}
MainActor.assumeIsolated {
    let j = "\u{2060}"
    test("joiners, padding 4") { AnyView(words(j).textRenderer(Plain(pad: 4))) }
    test("joiners, padding 0") { AnyView(words(j).textRenderer(Plain(pad: 0))) }
    test("joiners, none given") { AnyView(words(j).textRenderer(Bare())) }
    test("no joiners, none given") { AnyView(words("").textRenderer(Bare())) }
    test("no joiners, padding 4") { AnyView(words("").textRenderer(Plain(pad: 4))) }
    test("joiners, padding 4, height fixed") { AnyView(words(j).textRenderer(Plain(pad: 4)).fixedSize(horizontal: false, vertical: true)) }
    // Which sign is round.
    let signs = HStack(spacing: 30) { ForEach(["bubble", "message", "bubble.left", "ellipsis.bubble"], id: \.self) { name in VStack { Image(systemName: name).font(.system(size: 60)); Text(name) } } }.padding(20).background(.white)
    let renderer = ImageRenderer(content: signs); renderer.scale = 2
    if let tiff = renderer.nsImage?.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) { try? png.write(to: URL(fileURLWithPath: "signs.png")) }
}
