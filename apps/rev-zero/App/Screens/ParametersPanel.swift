import RevZeroCore
import SwiftUI

/// The sizes and choices the model offers, in its own groups.
struct ParametersPanel: View {
    let document: ModelDocument
    @Environment(\.isPanelBeside) private var isPanelBeside

    var body: some View {
        // What was worked out and the rules are rows too, also of a model without parameters.
        let count = document.parameters.count + document.facts.worked.count + document.facts.rules.count
        Filled(pageFill(rows: UInt32(clamping: count), isLooking: false), or: Vacancy("No parameters yet", symbol: "slider.horizontal.3", words: "Ask for a size you want to change.")) { rows }
            // Beside the model it lies on the same paper as the head above it. A list has a grey of the system's.
            .scrollContentBackground(isPanelBeside ? .hidden : .automatic)
    }

    private var rows: some View {
        List { // NATIVE
            ForEach(groups, id: \.name) { group in
                #if os(macOS)
                // A heading of the system's stands on a field of its own here, as high as a row, over the first group.
                if !group.name.isEmpty { Text(group.name).styled(.detail).padding(.top, 8).listRowSeparator(.hidden).accessibilityAddTraits(.isHeader) }
                ForEach(group.parameters, id: \.name) { ParameterRow(document: document, parameter: $0) }
                #else
                Section(group.name) {
                    ForEach(group.parameters, id: \.name) { ParameterRow(document: document, parameter: $0) }
                }
                #endif
            }
            if !document.facts.worked.isEmpty {
                Section("Worked out") {
                    ForEach(document.facts.worked, id: \.name) { worked in
                        let words = workedWords(worked: worked, point: NumberRow.point)
                        LabeledContent(worked.name, value: words.text).monospacedDigit().accessibilityValue(words.spoken)
                    }
                }
            }
            if !document.facts.rules.isEmpty {
                Section("Rules") {
                    ForEach(document.facts.rules, id: \.name) { rule in
                        Label(rule.name, systemImage: rule.holds ? "checkmark" : "exclamationmark.triangle")
                            .styled(.words, rule.holds ? .back : .problem)
                            .accessibilityValue(rule.holds ? "Holds" : "Does not hold")
                    }
                }
            }
        }
        #if os(macOS)
        .plainRows(underBar: false)
        #endif
    }

    /// In the order the model lists them, which a dictionary would lose.
    private var groups: [(name: String, parameters: [Parameter])] {
        var groups: [(name: String, parameters: [Parameter])] = []
        for parameter in document.parameters {
            if let index = groups.firstIndex(where: { $0.name == parameter.group }) {
                groups[index].parameters.append(parameter)
            } else {
                groups.append((parameter.group, [parameter]))
            }
        }
        return groups
    }
}

struct ParameterRow: View {
    let document: ModelDocument
    let parameter: Parameter

    var body: some View {
        ValueControl(
            title: parameter.title ?? parameterTitle(name: parameter.name), detail: parameter.summary, unit: parameter.unit, shownIn: parameter.shownIn,
            limits: document.facts.limits.filter { $0.parameter == parameter.name }, control: parameter.control,
            literal: document.literal(of: parameter), original: parameter.literal,
            set: { document.set(parameter, to: $0, gesture: "parameter \(parameter.name)") }, end: document.endGesture
        )
        .swipeActions(edge: .trailing) {
            if document.isChanged(parameter) { Button("Reset", systemImage: "arrow.counterclockwise") { document.reset(parameter) } }
        }
        .holdMenu {
            if document.isChanged(parameter) {
                Button("Reset to \(parameter.literal)", systemImage: "arrow.counterclockwise") { document.reset(parameter) }
            }
        }
    }
}

/// One value and the control that suits it. Used by the parameters and by every value in the tree.
struct ValueControl: View {
    let title: String
    var detail: String?
    /// What its numbers count, when the model says so.
    var unit: ModelUnit?
    /// The unit the author wrote them in, when the model works in another.
    var shownIn: ModelUnit?
    /// How far the model's rules let it go now.
    var limits: [ValueLimit] = []
    let control: ParameterControl
    let literal: String
    /// What the model was written with; it anchors a slider that has no range of its own.
    let original: String
    let set: (String) -> Void
    let end: () -> Void
    @FocusState private var isTyping: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            row
            if let detail, !detail.isEmpty { Text(detail).styled(.detail) }
        }
        .systemWords(on: .page)
        .padding(.vertical, 4)
    }

    @ViewBuilder private var row: some View {
        switch control {
        case .toggle:
            Toggle(title, isOn: Binding(get: { literal == "true" }, set: { commit($0 ? "true" : "false") }))
                .tint(Theme.switchOn)
        case .choice(let options):
            Picker(title, selection: Binding(get: { literal }, set: commit)) {
                ForEach(options, id: \.literal) { Text($0.label).tag($0.literal) }
                // A value set by the assistant may be none of them.
                if !options.contains(where: { $0.literal == literal }) { Text(literal).tag(literal) }
            }
        case .text:
            LabeledContent(title) {
                TextField(title, text: Binding(get: { literalText(literal: literal) ?? literal }, set: { set(writtenText(text: $0)) }))
                    .multilineTextAlignment(.trailing)
                    .focused($isTyping)
                    .onSubmit(end)
                    // What is typed is one change when they pause or leave the field. Until then nobody else can change it.
                    .onChange(of: isTyping) { if !isTyping { end() } }
                    .onDisappear(perform: end)
                    .task(id: literal) {
                        guard isTyping else { return }
                        do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
                        end()
                    }
            }
        case .slider(let min, let max, let step):
            NumberRow(
                title: title, value: literalNumber(literal: literal) ?? min, unit: unit, shownIn: shownIn, limits: limits,
                scale: valueScaleBetween(least: min, most: Swift.max(max, min + 0.001), step: step, unit: unit, shownIn: shownIn), step: step,
                set: { set(writtenNumber(number: $0)) }, end: end
            )
        case .number: number(title: title, literal: literal, original: original) { set($0) }
        case .vector: vector
        }
    }

    @ViewBuilder private var vector: some View {
        if let values = literalNumbers(literal: literal), let originals = literalNumbers(literal: original), values.count == originals.count {
            VStack(alignment: .leading, spacing: 8) {
                Text(title)
                ForEach(values.indices, id: \.self) { index in
                    number(
                        title: values.count <= 3 ? ["Width", "Depth", "Height"][index] : "\(index + 1)",
                        literal: writtenNumber(number: values[index]), original: writtenNumber(number: originals[index])
                    ) { changed in
                        var next = values
                        next[index] = literalNumber(literal: changed) ?? values[index]
                        set(writtenNumbers(numbers: next))
                    }
                }
            }
        } else {
            LabeledContent(title, value: "Set by the model")
        }
    }

    @ViewBuilder private func number(title: String, literal: String, original: String, set: @escaping (String) -> Void) -> some View {
        if let value = literalNumber(literal: literal) {
            NumberRow(
                title: title, value: value, unit: unit, shownIn: shownIn, limits: limits,
                scale: valueScale(written: literalNumber(literal: original) ?? value, now: value, unit: unit, shownIn: shownIn), step: nil,
                set: { set(writtenNumber(number: $0)) }, end: end
            )
        } else {
            LabeledContent(title, value: "Set by the model")
        }
    }

    private func commit(_ literal: String) {
        set(literal)
        end()
    }
}

/// A slider with its number beside it. The number can be typed with a unit of its own, past the slider's ends if need be.
struct NumberRow: View {
    let title: String
    let value: Double
    var unit: ModelUnit?
    var shownIn: ModelUnit?
    var limits: [ValueLimit] = []
    /// Without the model's rules.
    let scale: ValueScale
    /// The model's own step.
    let step: Double?
    let set: (Double) -> Void
    let end: () -> Void
    /// The scale when a drag began. A tree value's own text changes under the finger; the scale must not.
    @State private var held: ValueScale?
    /// What is being typed, until it is a value. Words that are none stay, with the reason under them.
    @State private var typed: String?
    @State private var slip: String?
    @FocusState private var isTyping: Bool
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let scale = held ?? kept, words = words
        VStack(alignment: .leading, spacing: 2) {
            // Side by side, the largest text sizes leave no room for either.
            let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            row {
                Text(title).frame(maxWidth: .infinity, alignment: .leading)
                    // The field and the slider both say it.
                    .accessibilityHidden(true)
                TextField(title, text: Binding(get: { typed ?? words.text }, set: { typed = $0 }))
                    .keyboardType(.numbersAndPunctuation)
                    .focused($isTyping)
                    .onSubmit(settle)
                    .onChange(of: isTyping) { if isTyping { slip = nil } else { settle() } }
                    .accessibilityLabel(title)
                    .accessibilityValue(typed ?? words.spoken)
                    .multilineTextAlignment(textSize.isAccessibilitySize ? .leading : .trailing)
                    .monospacedDigit()
                    .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 112)
                    .styled(.words, .back)
            }
            if let slip { Text(slip).styled(.detail, .problem) }
            Slider( // NATIVE
                value: Binding(get: { min(max(value, scale.least), scale.most) }, set: { slide(to: valueSnapped(value: $0, scale: scale)) }),
                in: scale.least...scale.most
            ) { Text(title) } onEditingChanged: { isEditing in
                held = isEditing ? kept : nil
                if !isEditing { end() }
            }
            // A Mac writes it beside the slider, where the row has it already.
            .labelsHidden()
            // The system would say how far along it is, in percent.
            .accessibilityValue(words.spoken)
            // Under the slider, so that it does not move away from the finger.
            if let stop = valueStopped(value: value, own: self.scale, kept: scale, limits: limits) { Text(stop).styled(.detail) }
        }
        .sensoryFeedback(.selection, trigger: step == nil ? 0 : value)
        // Another change, such as the assistant's, is the value now.
        .onChange(of: value) { if !isTyping { (typed, slip) = (nil, nil) } }
    }

    private var kept: ValueScale { limits.isEmpty ? scale : valueScaleKept(scale: scale, limits: limits) }

    static var point: String { Locale.current.decimalSeparator ?? "." }

    private var words: ValueWords { valueWords(value: value, unit: unit, shownIn: shownIn, least: scale.least, step: step, point: Self.point) }

    private func slide(to next: Double) {
        (typed, slip) = (nil, nil)
        set(next)
    }

    private func settle() {
        guard let typed else { return }
        switch valueEntered(text: typed, before: words.text, now: value, unit: unit, shownIn: shownIn, point: Self.point) {
        case .same: (self.typed, slip) = (nil, nil)
        case .set(let next):
            slide(to: next)
            end()
        case .slipped(let reason):
            slip = reason
            AccessibilityNotification.Announcement(reason).post()
        }
    }
}
