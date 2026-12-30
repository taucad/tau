import RevZeroCore
import SwiftUI

/// The row over the bar that asks for a check, and what there is to do with its result. While nothing goes on, "Try it"
/// stands beside it. While one of the two is on, it has the row to itself.
struct CheckRow: View {
    let check: CheckDesk
    /// The model with gravity on, where that is offered.
    let trial: TrialDesk?
    @Environment(AppModel.self) private var app

    /// What the scale and the row cover of the model.
    static let height: CGFloat = 150

    var body: some View {
        HStack(spacing: 8) {
            if let trial, !check.isOn { TrialBar(desk: trial) }
            if trial?.isOn != true { CheckBar(desk: check) }
        }
        .padding(.horizontal, Theme.pad)
        .onChange(of: check.problem) {
            guard let problem = check.problem else { return }
            app.problem = problem
            check.problem = nil
        }
        .sheet(isPresented: Binding(get: { check.showsFindings }, set: { check.showsFindings = $0 })) {
            CheckFindings(desk: check).environment(app).preferredColorScheme(app.appearance.scheme)
        }
    }
}

struct CheckBar: View {
    let desk: CheckDesk
    /// On a phone on its side the keyboard leaves no height for it.
    @Environment(\.isLow) private var isLow
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var isTyping = false

    var body: some View {
        VStack(spacing: 8) {
            if !(isLow && isTyping) {
                if desk.isShown { CheckScale(desk: desk).transition(.opacity) }
                // The largest letters leave no room for it beside the buttons.
                if desk.isShown, desk.fields.count > 1, textSize.isAccessibilitySize {
                    fields.padding(.horizontal, 6).glassEffect(.regular.interactive(), in: .capsule) // NATIVE: Liquid Glass
                }
                HStack(spacing: 0) {
                    switch desk.stage {
                    case .off:
                        CheckButton(title: desk.isOutdated ? "Check again" : "Check it", action: desk.ask)
                            .accessibilityHint("Works out how the model does under load, heat or flow")
                    case .working:
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("Checking").styled(.detail)
                        }
                        .padding(.leading, 14)
                        .accessibilityElement(children: .combine)
                        CheckButton(title: "Stop", action: desk.close)
                    case .shown:
                        if desk.fields.count > 1, !textSize.isAccessibilitySize { fields }
                        // Without its cut there would be nothing to see of what goes on around the model.
                        if !desk.look.needsCut { CheckButton(title: "Cut", isOn: desk.isCut, action: desk.toggleCut).disabled(desk.paint == nil) }
                        CheckButton(title: "Results") { desk.showsFindings = true }
                        CheckButton(title: "Done", action: desk.close)
                    }
                }
                .padding(.horizontal, 6)
                .glassEffect(.regular.interactive(), in: .capsule) // NATIVE: Liquid Glass
            }
        }
        .surface(.bar)
        .padding(.top, Theme.gap)
        .animation(Theme.quick, value: desk.stage)
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        #endif
    }

    private var fields: some View {
        Menu { // NATIVE
            Picker("Shown on the model", selection: Binding(get: { desk.place }, set: { desk.show($0) })) {
                ForEach(desk.fields.indices, id: \.self) { Text(desk.fields[$0].name).tag($0) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(desk.field?.name ?? "").styled(.action).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").mark(beside: .action)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Shown on the model: \(desk.field?.name ?? "")")
    }
}

private struct CheckButton: View {
    let title: String
    var isOn = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .styled(.action, isOn ? .filled : .usual)
                .lineLimit(1)
                .padding(.horizontal, 14)
                .frame(minWidth: Theme.target, minHeight: Theme.target)
                .background { if isOn { Capsule().fill(Theme.accent).padding(.vertical, 4) } }
                .opacity(isEnabled ? 1 : 0.4)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// What the colours mean: the quantity, its unit and the numbers at the lines on the model.
// CUSTOM: the system has no scale of colours. `Gauge` has one value and no lines.
private struct CheckScale: View {
    let desk: CheckDesk

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).styled(.name)
                Spacer(minLength: 8)
                if let paint = desk.paint, paint.bends, paint.enlarged > 1 { bending(paint) }
            }
            if let paint = desk.paint { CheckBands(paint: paint) }
            if desk.isCut { cut }
        }
        .surface(.rows)
        .padding(.horizontal, Theme.pad)
        .padding(.vertical, 10)
        .background(Theme.card, in: .rect(cornerRadius: Theme.rowRadius))
        .overlay { RoundedRectangle(cornerRadius: Theme.rowRadius).strokeBorder(Theme.line) }
        .frame(maxWidth: Theme.barWidth)
    }

    private var title: String {
        guard let field = desk.field else { return "Nothing to show on the model" }
        return "\(field.name), \(field.unit)"
    }

    /// Bending is drawn larger than it is, and this says so. A tap shows it as it is.
    private func bending(_ paint: FieldPaint) -> some View {
        Button { desk.enlarge() } label: {
            Text(desk.isCut || !desk.look.isEnlarged ? "Bending at real size" : "Bending drawn \(Int(paint.enlarged), format: .number)×")
                .styled(.choice)
                .frame(minHeight: Theme.target)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, -12)
        .disabled(desk.isCut)
        .accessibilityHint(desk.isCut ? "" : "Changes between real size and larger")
    }

    private var cut: some View {
        HStack(spacing: Theme.gap) {
            Slider(value: Binding(get: { desk.look.cut?.share ?? 0.5 }, set: { desk.moveCut(to: $0) }), in: 0...1) { Text("Where it is cut") } // NATIVE
            Button(action: desk.turnCut) {
                Image(systemName: "rotate.3d").symbol(in: Theme.chip).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cut from another side")
        }
        .frame(height: Theme.target)
    }
}

/// The bands and the numbers at their ends, on the screen and on a picture.
struct CheckBands: View {
    let paint: FieldPaint
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let bands = Int(paint.legend.bands)
        // As many numbers as there is room for, evenly spread, and always both ends.
        let most = textSize.isAccessibilitySize ? 1 : textSize > .large ? 4 : 7
        let every = (1...bands).first { bands % $0 == 0 && bands / $0 <= most } ?? bands
        return VStack(spacing: 2) {
            HStack(spacing: 0) {
                ForEach(0..<bands, id: \.self) { band in
                    Rectangle()
                        .fill(Color(band: band, of: bands))
                        .overlay(alignment: .leading) { if band > 0 { Rectangle().fill(.black.opacity(0.75)).frame(width: 1) } }
                }
            }
            .frame(height: 12)
            .clipShape(.capsule)
            GeometryReader { room in
                let width = room.size.width
                ForEach(Array(stride(from: 0, through: bands, by: every)), id: \.self) { line in
                    Text(number(line))
                        .styled(.count)
                        .fixedSize()
                        // The ends stand inside the card, and the others under their line.
                        .alignmentGuide(HorizontalAlignment.leading) { $0.width * Double(line) / Double(bands) - width * Double(line) / Double(bands) }
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .frame(height: Self.numbers(textSize))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(paint.field.name): from \(number(0)) to \(number(bands)) \(paint.field.unit)\(paint.field.top == nil ? "" : " and more"), light to dark")
    }

    private static func numbers(_ size: DynamicTypeSize) -> CGFloat { size.isAccessibilitySize ? 34 : size > .large ? 24 : 18 }

    private func number(_ line: Int) -> String {
        // The step has one digit that is not nothing, and then two zeros or three.
        let digits = max(0, -(Int(paint.legend.tens) + (paint.legend.step >= 1_000 ? 3 : 2)))
        let isOpen = line == Int(paint.legend.bands) && paint.field.top != nil
        return paint.line(line).formatted(.number.precision(.fractionLength(digits))) + (isOpen ? "+" : "")
    }
}

private extension Color {
    init(band: Int, of bands: Int) {
        let shade = legendShade(band: UInt32(band), bands: UInt32(bands))
        self.init(red: Double(shade >> 16 & 0xFF) / 255, green: Double(shade >> 8 & 0xFF) / 255, blue: Double(shade & 0xFF) / 255)
    }
}

/// The value at the marked spot: the worst one, or the one under the last tap.
struct CheckMark: View {
    let desk: CheckDesk

    var body: some View {
        if desk.isShown, let mark = desk.mark, let place = desk.markPlace, let field = desk.field {
            let amount = field.amount(mark.value), isHidden = desk.isMarkHidden
            // The worst spot says so, or it would look like the value of whatever is in front of it.
            let words = desk.tapped != nil ? (isHidden ? "Behind: \(amount)" : amount) : isHidden ? "Most, behind: \(amount)" : "Most: \(amount)"
            CheckSpot(words: words, place: place, isHidden: isHidden)
        }
    }
}

/// A ring at a point, and its words above it, or below where the top is near. They stay whole at the sides.
struct CheckSpot: View {
    let words: String
    let place: CGPoint
    var isHidden = false
    @State private var size = CGSize(width: 150, height: 36)

    var body: some View {
        GeometryReader { room in
            let half = size.width / 2 + 8, width = room.size.width, isLow = place.y - size.height - 16 < room.safeAreaInsets.top
            Circle()
                .strokeBorder(.black, style: StrokeStyle(lineWidth: 2, dash: isHidden ? [2.5, 2.5] : []))
                .background { Circle().strokeBorder(.white, lineWidth: 4).padding(-1) }
                .frame(width: 12, height: 12)
                .position(place)
            Text(words)
                .styled(.count)
                .padding(.horizontal, 10)
                .frame(minHeight: Theme.chip)
                // Not glass, which would take the colour beneath it and be hard to read.
                .background(Theme.card, in: .capsule)
                .overlay { Capsule().strokeBorder(Theme.line) }
                .fixedSize()
                .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
                .position(x: min(max(place.x, half), max(half, width - half)), y: place.y + (isLow ? 1 : -1) * (size.height / 2 + 16))
        }
        .surface(.bar)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words)
    }
}
