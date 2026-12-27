import PhotosUI
import SwiftUI

/// The assistant, at the bottom of every screen: tap and talk, or type.
///
/// It is one view everywhere, so asking works the same on the project list, over the parameters and in the room. At
/// rest it is one short row, which it can share with the screen's own buttons. A tap opens it to a card over the whole
/// width, with the words on top and one row below them: add pictures or pick the kernel, the model, talk and send.
struct AgentBar: View {
    /// A button of the screen's own, on the same row while the bar is at rest.
    struct Action: Identifiable {
        let title: String
        let symbol: String
        /// What it opens is open. Another tap closes it.
        var isOn = false
        var stays = Stay.atRest
        let run: () -> Void
        var id: String { title }
    }

    /// How long a button keeps its place on the row while the card is closed.
    enum Stay {
        case atRest
        /// While the assistant works or talks too.
        case atWork
        /// Beside an answer or a problem as well, which can stand there unread for as long as the project is open.
        case always
    }

    /// What there is to open about a model.
    static func panels(of app: AppModel) -> [Action] {
        Panel.allCases.map { panel in
            // The conversation covers the model, so work, which can take minutes, needs a way in and out of it. An answer
            // is a way in by itself. The parameters are for the hands, whatever the assistant is doing.
            let stays: Stay = switch panel {
            case .parameters: .always
            case .conversation: .atWork
            case .parts: .atRest
            }
            return Action(title: panel.title, symbol: panel.symbol, isOn: app.panel == panel, stays: stays) { app.toggle(panel) }
        }
    }

    enum Source {
        case camera, photos, files
        /// What the camera of the room sees now.
        case room
    }

    var placeholder = "Ask for a change"
    var actions: [Action] = []
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.window) private var window
    @Environment(\.isLow) private var isLow
    /// Put away by the person. The title still says that the model is not built.
    @State private var seenFailure: String?
    @State private var photos: [PhotosPickerItem] = []
    @State private var source: Source?
    /// None before the handle was moved.
    @State private var libraryPulled: CGFloat?
    /// Its height when the finger took hold of the handle.
    @State private var libraryStart: CGFloat?
    @State private var chooser: Chooser?
    /// Picked in a sheet, and opened when the sheet is gone.
    @State private var next: Source?
    @FocusState private var isTyping: Bool

    /// What is written and not sent.
    private var draft: String {
        get { app.agent.draft.words }
        nonmutating set { app.agent.draft.words = newValue }
    }
    private var pictures: [Attachment] {
        get { app.agent.draft.pictures }
        nonmutating set { app.agent.draft.pictures = newValue }
    }

    var body: some View {
        // In three parts, because the compiler takes too long over all of it at once.
        presenting
            .onChange(of: isTyping) {
                // The keyboard and the photos take the same place.
                if isTyping, source == .photos { closeLibrary() }
                if isTyping { prepare() }
                // Blank lines alone would hide the hint and offer to send nothing.
                if !isTyping, !isReady { draft = "" }
            }
            .onChange(of: draft) { old, new in
                // A field that grows takes Return as a new line, though the key says Send.
                guard isTyping, Self.isReturn(from: old, to: new) else { return }
                draft = new.trimmingCharacters(in: .whitespacesAndNewlines)
                send()
            }
            .onChange(of: app.document?.failure) { if $1 == nil { seenFailure = nil } }
            // A request that began with a tap elsewhere, such as on a starter: the keyboard would hide what is being done.
            .onChange(of: app.agent.isWorking) { if $1, !isReady { isTyping = false } }
            // Something that was sent came back, to be changed or sent again.
            .onChange(of: app.agent.returns) { if !app.agent.needsPermission { isTyping = true } }
            // The closed card has Stop while the assistant works, and no room for this.
            .onChange(of: app.dictation.problem) { if $1 != nil, app.agent.isWorking { isTyping = true } }
            .onChange(of: app.isDrawerOpen) { if $1 { isTyping = false } }
            .onChange(of: app.wantsRequest, initial: true) {
                guard app.wantsRequest, app.document == nil else { return }
                app.wantsRequest = false
                // The field is not there while a note has its place.
                if note != nil { dismissNote() }
                isTyping = true
            }
            #if DEBUG
            .task {
                // For the photographs: the open card over a model, and the two lists.
                guard ["composer", "photos", "working-typing"].contains(Demo.view) == (app.document != nil), let wanted = await Demo.composer() else { return }
                chooser = wanted.chooser
                draft = wanted.draft
                if let picture = wanted.picture { keep(await Attachment.make(from: picture)) }
                isTyping = wanted.chooser == nil && !wanted.showsPhotos
                if wanted.showsPhotos { source = .photos }
            }
            #endif
    }

    /// The row and the photos under it.
    private var row: some View {
        VStack(spacing: Theme.gap) {
            HStack(alignment: isOpen ? .bottom : .center, spacing: 8) {
                if !buttons.isEmpty {
                    ButtonGroup {
                        ForEach(buttons) { GroupButton($0.title, symbol: $0.symbol, isOn: $0.isOn, action: $0.run) }
                            .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                    .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
                card
            }
            .padding(.horizontal, isOpen ? 8 : Theme.pad)
            if source == .photos { library.padding(.horizontal, 8).transition(.move(edge: .bottom).combined(with: .opacity)) }
        }
        .bottomRow()
        .frame(maxWidth: Theme.barWidth)
        .animation(Theme.quick, value: isOpen)
        .animation(Theme.quick, value: pictures)
        .animation(Theme.quick, value: source)
        .animation(Theme.quick, value: app.dictation.phase)
        .animation(Theme.quick, value: app.agent.isWorking)
        .animation(Theme.quick, value: isSaidAbove)
        .animation(Theme.quick, value: app.agent.example?.id)
        .animation(Theme.quick, value: app.conversation.isOn)
        .animation(Theme.quick, value: note?.text)
        .sensoryFeedback(.start, trigger: app.conversation.isLive) { $1 }
        .sensoryFeedback(.start, trigger: app.dictation.phase) { $1 == .listening }
        .sensoryFeedback(.success, trigger: app.agent.isWorking) { $0 && !$1 && app.agent.problem == nil }
    }

    /// With everything that can open over it.
    private var presenting: some View {
        row
            .sheet(isPresented: isShowing(.model), onDismiss: { isTyping = true }) { ModelChooser(done: closeChooser).environment(app) } // NATIVE
            .sheet(isPresented: isShowing(.context), onDismiss: openNext) { // NATIVE
                ContextSheet(canAdd: room > 0, pick: { next = $0; chooser = nil }, done: closeChooser)
                    .environment(app)
            }
            .fileImporter(isPresented: isShowing(.files), allowedContentTypes: [.image], allowsMultipleSelection: true, onCompletion: openFiles) // NATIVE
            .fullScreenCover(isPresented: isShowing(.camera)) {
                CameraPicker { photo in
                    source = nil
                    if let photo { Task { keep(await Attachment.make(from: photo)) } }
                }
                .ignoresSafeArea()
            }
            // All of the question has to be read, and two lines would cut it.
            .alert(PermissionError.question, isPresented: Binding(get: { app.agent.needsPermission }, set: { _ in })) { // NATIVE
                Button("Not now", role: .cancel) { app.agent.dismiss() }
                if let model = app.agent.standIn {
                    Button("Ask \(app.models.name(of: model)) on this \(ThisDevice.name)") { app.agent.askHere() }
                }
                Button("Allow") { app.agent.allow() }
            } message: {
                Text(permission)
            }
    }

    /// What a yes to the question means.
    private var permission: String {
        let voice = app.conversation.isAvailable ? [Sending.voice] : []
        let parts: [String] = [Sending.request(to: app.agent.recipients)] + voice + ["You can change this in Settings, under Privacy."]
        return parts.joined(separator: "\n\n")
    }

    /// The screen's own buttons that the row has room for now.
    private var buttons: [Action] {
        if app.conversation.isOn || (app.agent.isWorking && app.dictation.phase == .idle && !isOpen) { return actions.filter { $0.stays != .atRest } }
        if isOpen || isBusy { return [] }
        // What is open can always be closed.
        return note == nil ? actions : actions.filter { $0.isOn || $0.stays == .always }
    }

    /// The conversation says what is being done, so the bar only invites to add to it.
    private var isSaidAbove: Bool {
        app.isActivityInSight && app.agent.isWorking && app.dictation.phase == .idle && !app.conversation.isOn
    }

    /// The assistant's work does not close the card: more can be said while it goes on.
    private var isBusy: Bool { app.dictation.phase != .idle || app.conversation.isOn }
    /// A list or a picker takes the keyboard away and must not close the card beneath it.
    private var isOpen: Bool { !isBusy && (isTyping || source != nil || next != nil || chooser != nil || !pictures.isEmpty) }

    /// What there is to say. At rest it takes the place of the hint, because a card above the bar would cover the model.
    private var note: AgentNote.Content? {
        // The question has the screen to itself.
        if app.agent.needsPermission { return nil }
        if let objection = app.agent.objection { return .init(text: objection, isProblem: true) }
        // Only what is in the conversation can be found there.
        let open: (() -> Void)? = app.document == nil ? nil : { [app] in app.showReply() }
        if let problem = app.dictation.problem ?? app.conversation.problem { return .init(text: problem, isProblem: true) }
        // The rest is about a request that is over.
        guard !app.agent.isWorking else { return nil }
        if let problem = app.agent.problem { return .init(text: problem, isProblem: true, open: open) }
        if let failure = app.document?.failure, failure != seenFailure { return .init(text: failure, isProblem: true) }
        guard !app.agent.reply.isEmpty, app.panel != .conversation else { return nil }
        return .init(text: app.agent.reply, isProblem: false, open: open)
    }

    private func dismissNote() {
        app.agent.dismissObjection()
        if !app.agent.isWorking {
            seenFailure = app.document?.failure
            app.agent.dismiss()
        }
        app.dictation.problem = nil
        app.conversation.problem = nil
    }

    private var card: some View {
        let shape = RoundedRectangle(cornerRadius: isOpen ? Theme.cardRadius : Theme.target / 2)
        return Group {
            if app.conversation.isOn { TalkRow() } else if app.dictation.phase != .idle { listening } else if let note, !isOpen, !app.agent.isWorking { AgentNote(content: note, dismiss: dismissNote) } else { composer }
        }
        .frame(maxWidth: .infinity, minHeight: Theme.target)
        // CUSTOM: paper and a hairline, not glass, because it holds words to read and write.
        .background(Theme.card, in: shape)
        .overlay { shape.strokeBorder(Theme.line) }
        .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
    }

    // MARK: - Writing

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Over the words that are being written only a problem is worth the room.
            if isOpen, let note, note.isProblem { AgentNote(content: note, dismiss: dismissNote) }
            if !pictures.isEmpty, !isLow { strip }
            HStack(spacing: 0) {
                if !pictures.isEmpty, isLow { smallStrip }
                if isWorkShown {
                    ProgressView().padding(.leading, 14)
                        .accessibilityLabel(app.agent.activity?.words ?? "Working")
                }
                TextField(hint, text: Binding { draft } set: { draft = $0 }, prompt: isOpen ? nil : Text(verbatim: " "), axis: .vertical)
                    .foregroundStyle(isOpen ? Color.primary : .clear)
                    .lineLimit(1...(isOpen ? isLow ? 2 : 6 : 1))
                    // CUSTOM: a field of several lines sets its words almost 2 points too high for the buttons beside it.
                    .overlay(alignment: .leading) { if isWorkShown { activity } else if !isOpen { restingWords } }
                    .font(isOpen ? .callout : .subheadline)
                    .focused($isTyping)
                    // At rest its prompt is empty, and VoiceOver would have nothing to call it by.
                    .accessibilityLabel(hint)
                    .submitLabel(.send)
                    .onSubmit(send)
                    .padding(.leading, isWorkShown ? 8 : Theme.pad)
                    .padding(.trailing, isOpen ? Theme.pad : 0)
                    .padding(.top, isOpen ? 14 : 12)
                    .padding(.bottom, isOpen ? 6 : 12)
                    // Longer words scroll, and there the same drag goes back to their start.
                    .simultaneousGesture(pullDown, isEnabled: isTyping && draft.count < 150)
                if !isOpen, app.agent.isWorking {
                    exampleButton
                    stopButton
                } else if !isOpen {
                    if isReady { sendButton } else { talk }
                    // Where the row is the screen's only one, it has the room.
                    if !isReady, actions.isEmpty, app.conversation.isAvailable { converse }
                }
            }
            if isOpen { controls.simultaneousGesture(pullDown, isEnabled: isTyping) }
        }
        .contentShape(.rect)
        .onTapGesture { isTyping = true }
    }

    /// Puts the keyboard away, for a screen that has no list to pull down.
    // CUSTOM: the system follows the finger only from inside something that scrolls.
    private var pullDown: some Gesture {
        DragGesture(minimumDistance: 16).onChanged { drag in
            if drag.translation.height > 24, drag.translation.height > abs(drag.translation.width) { isTyping = false }
        }
    }

    /// What the closed card says, in the middle of its height like the buttons. The field itself speaks for VoiceOver.
    private var restingWords: some View {
        Text(draft.isEmpty ? hint : draft)
            .foregroundStyle(draft.isEmpty ? Color(uiColor: .placeholderText) : .primary)
            .lineLimit(1)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    /// The closed card says what is being done, where the conversation does not.
    private var isWorkShown: Bool { app.agent.isWorking && !isOpen && !isSaidAbove }

    /// What the assistant is doing, over the field. A tap on it is a tap on the field.
    @ViewBuilder private var activity: some View {
        // Beside an example in large text both would be cut short, and the wheel still shows that the work goes on.
        if app.agent.example == nil || !textSize.isAccessibilitySize {
            // Beside a long name of an example there can be no room for a word, and the wheel says enough.
            ViewThatFits(in: .horizontal) {
                Text([app.agent.activity?.words, waitingWords].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(textSize.isAccessibilitySize ? 1 : 2)
                    .minimumScaleFactor(0.8)
                    .contentTransition(.opacity)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minWidth: 56, idealWidth: 56, maxWidth: .infinity, alignment: .leading)
                Color.clear.frame(height: 1)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .animation(Theme.quick, value: app.agent.activity)
        }
    }

    private var waitingWords: String? {
        let count = app.agent.waiting.count
        return count == 0 ? nil : count == 1 ? "1 message waiting" : "\(count) messages waiting"
    }

    private var hint: String {
        if app.agent.isWorking { return textSize.isAccessibilitySize && !isOpen ? "Add" : "Add to this" }
        return textSize.isAccessibilitySize && !isOpen ? "Ask" : placeholder
    }

    private var controls: some View {
        HStack(spacing: 0) {
            addButton
            pill(app.models.choice(app.content.pack).map(app.models.name(of:)) ?? "Auto", label: "Model", opens: .model)
                .layoutPriority(2)
            // Automatic goes without saying.
            if app.kernel != .auto {
                pill(app.kernel.title, symbol: app.kernel.symbol, label: "Kernel", opens: .kernel).layoutPriority(1)
            }
            Spacer(minLength: 0)
            talk
            // With nothing written there is nothing to send, and its place offers to stop or to speak instead.
            if app.agent.isWorking {
                stopButton
                if isReady { sendButton }
            } else if app.conversation.isAvailable, !isReady { converse } else { sendButton }
        }
        .padding(.horizontal, 4)
        .padding(.bottom, 4)
        // The row has one height. Larger text is held down for a moment to be read.
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    /// Back to the words, with the card still open.
    private func closeChooser() {
        chooser = nil
        isTyping = true
    }

    private func openNext() {
        if next == nil { isTyping = true }
        if next == .room { takeRoom() } else { source = next }
        next = nil
    }

    private func takeRoom() {
        guard let picture = app.roomPicture else { return }
        isTyping = true
        Task {
            guard let photo = await picture() else { return keep(nil) }
            keep(await Attachment.make(from: photo))
        }
    }

    @ViewBuilder private var addButton: some View {
        if width == .regular {
            Button { chooser = .context } label: { Chip(symbol: "plus") }
                .buttonStyle(.plain)
                .accessibilityLabel("Add context")
                .accessibilityShowsLargeContentViewer { Label("Add context", systemImage: "plus") }
                .popover(isPresented: isShowing(.kernel)) { KernelChooser(done: closeChooser).environment(app) }
                .popover(isPresented: isShowing(.team)) { TeamChooser(done: closeChooser).environment(app) }
        } else {
            addMenu
        }
    }

    private var addMenu: some View {
        Menu { // NATIVE
            // In the room the camera is already at work, and what it sees is the picture.
            if app.roomPicture != nil {
                Button("What you see now", systemImage: "camera.viewfinder", action: takeRoom).disabled(room == 0)
            } else if CameraPicker.isAvailable, !app.isInRoom {
                Button("Camera", systemImage: "camera") { source = .camera }.disabled(room == 0)
            }
            Button("Photos", systemImage: "photo") {
                source = .photos
                isTyping = false
            }
            .disabled(room == 0)
            Button("Files", systemImage: "doc") { source = .files }.disabled(room == 0)
            Divider()
            Button { chooser = .kernel } label: {
                Text("Kernel")
                Text(app.kernel.title)
                Image(systemName: app.kernel.symbol)
            }
            Button { chooser = .team } label: {
                Text("Team")
                Text(app.team.title)
                Image(app.team.picture)
            }
        } label: {
            Chip(symbol: "plus")
        }
        .menuOrder(.fixed)
        // With Button Shapes on, the system puts a grey shape of its own behind a menu that has no style.
        .buttonStyle(.plain)
        .popover(isPresented: isShowing(.kernel)) { KernelChooser(done: closeChooser).environment(app) }
        .popover(isPresented: isShowing(.team)) { TeamChooser(done: closeChooser).environment(app) }
        .accessibilityLabel("Add pictures and choose how it works")
        .accessibilityShowsLargeContentViewer { Label("Add", systemImage: "plus") }
    }

    private func pill(_ title: String, symbol: String? = nil, label: String, opens: Chooser) -> some View {
        Button { chooser = opens } label: {
            // Where a long name leaves no room, the symbol stands for the words.
            ViewThatFits(in: .horizontal) {
                Text(title).lineLimit(1).fixedSize()
                if let symbol { Image(systemName: symbol) } else { Text(title).lineLimit(1) }
            }
            .font(.subheadline)
            .padding(.horizontal, 12)
            .frame(height: Theme.chip)
            .background(Theme.fill, in: .capsule)
            .padding(.horizontal, 4)
            .frame(height: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(title)
        .accessibilityShowsLargeContentViewer { Text(title) }
    }

    private var talk: some View {
        Button(action: listen) { Chip(symbol: "mic", isQuiet: !isOpen) }
            .buttonStyle(.plain)
            .accessibilityLabel("Talk")
            .accessibilityShowsLargeContentViewer { Label("Talk", systemImage: "mic") }
    }

    private var converse: some View {
        Button {
            isTyping = false
            closeLibrary()
            app.conversation.press()
        } label: { Chip(symbol: "waveform", isMain: true) }
            .buttonStyle(.plain)
            .accessibilityLabel("Start a conversation")
            .accessibilityShowsLargeContentViewer { Label("Start a conversation", systemImage: "waveform") }
    }

    private var sendButton: some View {
        Button(action: send) { Chip(symbol: "arrow.up", isMain: true).opacity(isReady ? 1 : 0.3) }
            .buttonStyle(.plain)
            .disabled(!isReady)
            .accessibilityLabel("Send")
            .accessibilityShowsLargeContentViewer { Label("Send", systemImage: "arrow.up") }
    }

    /// It gives the black to Send while there is something to send. Two filled buttons would say two things.
    private var stopButton: some View {
        Button { app.agent.stop() } label: { Chip(symbol: "stop.fill", isMain: !isOpen || !isReady) }
            .buttonStyle(.plain)
            .accessibilityLabel("Stop")
            .accessibilityShowsLargeContentViewer { Label("Stop", systemImage: "stop.fill") }
    }

    private var isReady: Bool { !pictures.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private static func isReturn(from old: String, to new: String) -> Bool {
        guard new.last?.isNewline == true, old.last?.isNewline != true else { return false }
        // The key can correct the last word on its way. Anything more was pasted.
        let (before, after) = (old.split(whereSeparator: \.isWhitespace), new.split(whereSeparator: \.isWhitespace))
        return before.count == after.count && before.dropLast() == after.dropLast()
    }

    /// Whatever will be decided on the device about the words is decided sooner this way.
    private func prepare() {
        Router.prepare(measurements: app.measurements)
    }

    private func listen() {
        prepare()
        if !app.agent.isWorking { app.agent.dismiss() }
        app.dictation.start { [app] words, isWhole in
            // Words said on top of a written request join it, and so do those that may lack an end. Alone they are the request.
            if isWhole, !isReady, app.agent.send(words) { return }
            draft = draft.isEmpty ? words : "\(draft) \(words)"
            isTyping = true
        }
    }

    private func send() {
        guard isReady else { return }
        // Not taken, the words stay to be changed, and the card says why.
        guard app.agent.send(draft, pictures: pictures) else { return }
        draft = ""
        pictures = []
        isTyping = false
        closeLibrary()
    }

    // MARK: - Pictures

    private var room: Int { max(0, Attachment.limit - pictures.count) }

    /// The person's photos where the keyboard was, with the request still in sight.
    private var library: some View {
        VStack(spacing: 0) {
            // Above the photos and never over them: the system explains there, the first time, that the app sees only
            // what is chosen. That card is the system's own, and an app can neither move it nor leave it out.
            ZStack {
                handle
                Button(action: closeLibrary) { Chip(symbol: "xmark") }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close the photos")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 6)
            }
            .frame(height: Self.libraryHead)
            PhotosPicker( // NATIVE: runs outside the app, which sees only what is chosen
                selection: $photos, maxSelectionCount: max(1, room), selectionBehavior: .continuousAndOrdered, matching: .images
            ) { Text("Photos") }
                .photosPickerStyle(.inline)
                .photosPickerDisabledCapabilities([.search, .collectionNavigation, .stagingArea, .selectionActions])
                .photosPickerAccessoryVisibility(.hidden, edges: .all)
                .frame(height: libraryHeight)
        }
        .background(Theme.card)
        .clipShape(.rect(cornerRadius: Theme.cardRadius))
        .overlay { RoundedRectangle(cornerRadius: Theme.cardRadius).strokeBorder(Theme.line).allowsHitTesting(false) }
        .overlay(alignment: .bottomTrailing) {
            if !photos.isEmpty {
                Button(action: addPhotos) {
                    Text(photos.count == 1 ? "Attach 1 item" : "Attach \(photos.count) items")
                        .font(.body.weight(.medium)).foregroundStyle(Theme.onAccent)
                        .monospacedDigit().contentTransition(.numericText())
                        .padding(.horizontal, 24).frame(minHeight: 52)
                        .background(Theme.accent, in: .capsule)
                }
                .buttonStyle(.plain)
                .padding(Theme.pad)
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .animation(Theme.quick, value: photos.count)
    }

    // CUSTOM: only a sheet has the system's handle, and a sheet would cover the words.
    private var handle: some View {
        Capsule().fill(.tertiary).frame(width: 40, height: 5)
            .padding(.top, 6)
            .frame(width: 140, height: Self.libraryHead, alignment: .top)
            .contentShape(.rect)
            .gesture(
                // Measured on the screen, because the handle moves with the panel.
                DragGesture(minimumDistance: 2, coordinateSpace: .global)
                    .onChanged { drag in
                        let start = libraryStart ?? libraryHeight
                        libraryStart = start
                        libraryPulled = min(max(start - drag.translation.height, 120), libraryTall)
                    }
                    .onEnded { drag in
                        let end = (libraryStart ?? libraryHeight) - drag.predictedEndTranslation.height
                        libraryStart = nil
                        withAnimation(Theme.quick) {
                            if end < libraryShort * 0.6 { closeLibrary() }
                            libraryPulled = end > (libraryShort + libraryTall) / 2 ? libraryTall : nil
                        }
                    }
            )
            .accessibilityElement()
            .accessibilityLabel("Height of the photos")
            .accessibilityValue(libraryHeight > libraryShort ? "Tall" : "Short")
            .accessibilityAdjustableAction { direction in
                withAnimation(Theme.quick) { libraryPulled = direction == .increment ? libraryTall : nil }
            }
    }

    /// The row with the handle and the way to close it.
    private static let libraryHead: CGFloat = 52
    /// With the row above, about the keyboard it stands in for, and most of a phone. A low window keeps its top row and
    /// the words in sight.
    private var libraryRoom: CGFloat { window.height > 0 ? max(window.height - 250, 110) : 470 }
    private var libraryShort: CGFloat { min(290, libraryRoom) }
    private var libraryTall: CGFloat { min(470, libraryRoom) }
    private var libraryHeight: CGFloat { min(libraryPulled ?? libraryShort, libraryTall) }

    private func closeLibrary() {
        photos = []
        if source == .photos { source = nil }
    }

    private func addPhotos() {
        let chosen = photos
        closeLibrary()
        isTyping = true
        Task { for item in chosen { await read(try? await item.loadTransferable(type: Data.self)) } }
    }

    private var strip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(pictures) { picture in
                    if let image = UIImage(data: picture.preview) {
                        Image(uiImage: image).resizable().scaledToFill()
                            .frame(width: 72, height: 72)
                            .clipShape(.rect(cornerRadius: 14))
                            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line) }
                            .accessibilityLabel("Picture to send")
                            .overlay(alignment: .topTrailing) {
                                Button { pictures.removeAll { $0.id == picture.id } } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 10, weight: .bold))
                                        .foregroundStyle(Theme.onAccent)
                                        .frame(width: 22, height: 22)
                                        .background(Theme.accent, in: .circle)
                                        .padding(4)
                                        .frame(width: Theme.target, height: Theme.target, alignment: .topTrailing)
                                        .contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Remove the picture")
                            }
                    }
                }
            }
            .padding(.horizontal, 12)
        }
        .scrollIndicators(.hidden)
        .padding(.top, 12)
    }

    /// Beside the words, because over a keyboard a low window has no height for a strip above them. A tap takes one out.
    private var smallStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(pictures) { picture in
                    if let image = UIImage(data: picture.preview) {
                        Button { pictures.removeAll { $0.id == picture.id } } label: {
                            Image(uiImage: image).resizable().scaledToFill()
                                .frame(width: Theme.target, height: Theme.target)
                                .clipShape(.rect(cornerRadius: 10))
                                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line) }
                                .overlay(alignment: .topTrailing) {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 8, weight: .bold))
                                        .foregroundStyle(Theme.onAccent)
                                        .frame(width: 16, height: 16)
                                        .background(Theme.accent, in: .circle)
                                        .padding(2)
                                }
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Remove the picture")
                    }
                }
            }
        }
        .scrollIndicators(.hidden)
        // Three side by side, and the rest a pull away.
        .frame(width: CGFloat(min(pictures.count, 3)) * (Theme.target + 6))
        .padding(.leading, 12)
        .padding(.top, 8)
    }

    private func isShowing(_ picker: Source) -> Binding<Bool> {
        Binding(get: { source == picker }, set: { if !$0, source == picker { source = nil } })
    }

    private func isShowing(_ list: Chooser) -> Binding<Bool> {
        Binding(get: { chooser == list }, set: { if !$0, chooser == list { chooser = nil } })
    }

    private func openFiles(_ result: Result<[URL], any Error>) {
        guard case .success(let files) = result else { return }
        Task {
            for file in files {
                let isGranted = file.startAccessingSecurityScopedResource()
                let data = await Self.contents(of: file)
                if isGranted { file.stopAccessingSecurityScopedResource() }
                await read(data)
            }
        }
    }

    @concurrent private nonisolated static func contents(of file: URL) async -> Data? {
        try? Data(contentsOf: file, options: .mappedIfSafe)
    }

    private func read(_ data: Data?) async {
        guard let data else { return keep(nil) }
        keep(await Attachment.make(from: data))
    }

    private func keep(_ picture: Attachment?) {
        guard let picture else { return app.problem = "That picture could not be read." }
        if room > 0 { pictures.append(picture) }
    }

    // MARK: - Listening and working

    private var listening: some View {
        HStack(spacing: 0) {
            Button { app.dictation.cancel() } label: { Chip(symbol: "xmark", isQuiet: true) }
                .buttonStyle(.plain)
                .accessibilityLabel("Cancel")
            Text(app.dictation.transcript.isEmpty ? (app.dictation.phase == .listening ? "Listening" : "One moment") : app.dictation.transcript)
                .font(.subheadline)
                .foregroundStyle(app.dictation.transcript.isEmpty ? .secondary : .primary)
                .lineLimit(2)
                .truncationMode(.head)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
            if app.dictation.phase == .finishing {
                // The last words are still being written down, and then it goes by itself.
                ProgressView()
                    .frame(width: Theme.target, height: Theme.target)
                    .accessibilityLabel("Finishing your words")
            } else {
                VoiceBars(level: app.dictation.level)
                Button { app.dictation.finish() } label: { Chip(symbol: "arrow.up", isMain: true) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Send")
            }
        }
    }

    /// Something finished that already is what was asked for.
    @ViewBuilder private var exampleButton: some View {
        if let example = app.agent.example {
            Button { app.agent.openExample() } label: { Label("Open \(example.name)", systemImage: example.symbol).lineLimit(1) }
                .font(.footnote.weight(.medium))
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .accessibilityLabel("Open the example \(example.name) instead")
                // The name is never cut short; what the work is at can take two lines.
                .layoutPriority(1)
                .transition(.opacity)
        }
    }
}

/// A small round button face inside the bar, with room for a finger around it.
// CUSTOM: the system's round buttons are glass, or larger than the row.
struct Chip: View {
    let symbol: String
    /// The one main action.
    var isMain = false
    /// Without a disc.
    var isQuiet = false

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 16, weight: isMain ? .semibold : .regular))
            .foregroundStyle(isMain ? Theme.onAccent : .primary)
            .frame(width: Theme.chip, height: Theme.chip)
            .background(isMain ? Theme.accent : isQuiet ? Color.clear : Theme.fill, in: .circle)
            .frame(width: Theme.target, height: Theme.target)
            .contentShape(.rect)
    }
}

/// What the assistant just said or what went wrong, in the row of the bar, until it is dismissed.
///
/// Two lines and one button at most. All of it is a tap away.
struct AgentNote: View {
    struct Content {
        let text: String
        let isProblem: Bool
        /// Go to it in the conversation.
        var open: (() -> Void)?
    }

    let content: Content
    let dismiss: () -> Void
    @Environment(AppModel.self) private var app
    @State private var isWhole = false
    @State private var isSigningIn = false
    @State private var isAddingCredit = false

    var body: some View {
        HStack(spacing: 0) {
            if content.isProblem {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.footnote).foregroundStyle(Theme.warning).padding(.trailing, 8)
                    .accessibilityLabel("Problem")
            }
            Text(LocalizedStringKey(content.text.replacing(/\s*\n\s*/, with: " ")))
                .font(.footnote)
                .lineLimit(2)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                .contentShape(.rect)
                .onTapGesture(perform: open)
                .accessibilityAddTraits(.isButton)
                .accessibilityHint(content.open == nil ? "Shows all of it" : "Opens the conversation")
                .accessibilityAction(.default, open)
            help
                .font(.footnote.weight(.medium))
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .padding(.leading, 8)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            Button(action: dismiss) { Chip(symbol: "xmark", isQuiet: true) }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
                .accessibilityShowsLargeContentViewer { Label("Dismiss", systemImage: "xmark") }
        }
        .padding(.leading, Theme.pad)
        .alert(content.isProblem ? "What went wrong" : "Answer", isPresented: $isWhole) {} message: { Text(content.text) }
        .sheet(isPresented: Binding(get: { isSigningIn && app.agent.needsSignIn }, set: { isSigningIn = $0 })) { // NATIVE
            SignInButton().padding(Theme.pad * 2).presentationDetents([.medium]).environment(app)
        }
        .sheet(isPresented: $isAddingCredit) { // NATIVE
            NavigationStack {
                CreditPage().page("Credit").toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { isAddingCredit = false } } }
            }
            .environment(app)
        }
    }

    private func open() { if let open = content.open { open() } else { isWhole = true } }

    /// The one thing to do about it.
    @ViewBuilder private var help: some View {
        if app.agent.needsSignIn {
            goOn("Sign in", symbol: "person") { isSigningIn = true }
        } else if app.agent.canGoOn {
            Button("Go on") { app.agent.goOn() }
        } else if app.agent.needsCredit {
            // First a way to add some, then a way to ask again.
            if app.credit.added == nil {
                goOn("Add credit", symbol: "plus") { isAddingCredit = true }
            } else {
                goOn("Ask again", symbol: "arrow.clockwise") { app.agent.askAgain() }
            }
        } else if app.conversation.needsCredit {
            goOn("Add credit", symbol: "plus") { isAddingCredit = true }
        } else if app.agent.canTakeBack, !content.isProblem {
            // For a change made without the assistant, which can have read the words wrongly.
            Menu("Undo") {
                Button("Undo", systemImage: "arrow.uturn.backward") { app.agent.takeBack() }
                Button("Ask the assistant instead", systemImage: "text.bubble") { app.agent.askInstead() }
            }
        } else if app.agent.canAskInstead, !app.agent.isWorking, !content.isProblem {
            // For an answer or a command, which can have been read wrongly too.
            Menu("Wrong?") {
                Button("Ask the assistant instead", systemImage: "text.bubble") { app.agent.askInstead() }
            }
        } else if app.agent.alternative != nil || app.agent.standIn != nil {
            Menu("Try again") {
                if let other = app.agent.alternative { Button("With \(app.models.name(of: other))") { app.agent.retry() } }
                askHere
            }
        }
    }

    /// What Tau needs first, beside asking a model on this device when there is one.
    @ViewBuilder private func goOn(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        if app.agent.standIn == nil {
            Button(title, action: action)
        } else {
            Menu("Go on") {
                Button(title, systemImage: symbol, action: action)
                askHere
            }
        }
    }

    @ViewBuilder private var askHere: some View {
        if let model = app.agent.standIn {
            Button("Ask \(app.models.name(of: model)) on this \(ThisDevice.name)", systemImage: "cpu") { app.agent.askHere() }
        }
    }
}

struct SignInButton: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Button {
            Task {
                do {
                    try await app.account.signIn()
                    app.agent.dismiss()
                } catch {
                    // Closing the sheet is a choice, not a fault.
                    if (error as NSError).domain != "com.apple.AuthenticationServices.WebAuthenticationSession" { app.problem = message(for: error) }
                }
            }
        } label: {
            Text("Sign in with Tau").fontWeight(.semibold).foregroundStyle(Theme.onAccent).frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.borderedProminent) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(app.account.isSigningIn)
    }
}
