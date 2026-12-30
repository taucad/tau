import PhotosUI
import RevZeroCore
import SwiftUI

/// The one place to write in, at the bottom of every screen: tap and talk, or type.
///
/// It is one view everywhere, so asking works the same on the project list, over the parameters, in the room and in a
/// thread, which is a `recipient` (D251). Whatever is added to the card is there in all of them. At rest it is one short row, which it can share with the screen's own buttons. A tap opens it to a card over the whole
/// width, with the words on top and one row below them: a menu for pictures, the design, the kernel and the team, then the model, talk and send.
struct AgentBar: View {
    /// A button of the screen's own, on the same row while the bar is at rest.
    struct Action: Identifiable {
        let title: String
        let symbol: String
        /// What it opens is open. Another tap closes it.
        var isOn = false
        /// Beside an answer or a problem as well, which can stand there unread for as long as the project is open.
        var staysBesideNote = false
        let run: () -> Void
        var id: String { title }
    }

    /// What there is to open about a model.
    static func panels(of app: AppModel) -> [Action] {
        // One in the place of another, or the box to write in would have no room.
        Panel.allCases.filter { $0 != (app.panel == .history ? .parts : .history) }.map { panel in
            // The parameters and the parts are for the hands, whatever the assistant is doing. An answer is a way into the
            // conversation by itself.
            Action(title: panel.title, symbol: panel.symbol, isOn: app.panel == panel, staysBesideNote: panel != .conversation) { app.toggle(panel) }
        }
    }

    /// Whom the words are for, when it is not the project's own assistant.
    struct Recipient {
        let team: Team
        let session: TeamMember
        var id: ObjectIdentifier { ObjectIdentifier(session) }
    }

    enum Source {
        case camera, photos, files
        /// All of the system's photos, with its search and its albums.
        case album
    }

    var placeholder = "Ask for a change"
    var actions: [Action] = []
    /// `nil` for the project's assistant.
    var recipient: Recipient?
    @Environment(AppModel.self) private var app
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.isLow) private var isLow
    @Environment(\.window) private var window
    /// The sheet has no height for the photos as well.
    @Environment(\.isInPanelSheet) private var isInSheet
    @Environment(\.isPanelBeside) private var isPanelBeside
    /// Put away by the person. The title still says that the model is not built.
    @State private var seenFailure: String?
    @State private var photos: [PhotosPickerItem] = []
    /// Chosen, and on their way: one that lies in iCloud takes its time.
    @State private var arriving = 0
    @State private var source: Source?
    @State private var chooser: Chooser?
    @FocusState private var isTyping: Bool

    /// What is written and not sent.
    private var draft: String {
        get { recipient?.session.draft.words ?? app.agent.draft.words }
        nonmutating set { if let recipient { recipient.session.draft.words = newValue } else { app.agent.draft.words = newValue } }
    }
    private var pictures: [Attachment] {
        get { recipient?.session.draft.pictures ?? app.agent.draft.pictures }
        nonmutating set { if let recipient { recipient.session.draft.pictures = newValue } else { app.agent.draft.pictures = newValue } }
    }
    private var strip: Binding<[Attachment]> { Binding(get: { pictures }, set: { pictures = $0 }) }

    /// Whether the one the words are for is at work.
    private var isWorking: Bool { recipient.map { $0.team.isAtWork($0.session.id) } ?? app.agent.isWorking }
    /// The microphone hears for one card at a time, and two can be in sight beside each other.
    private var dictation: Dictation.Phase { app.dictation.phase(for: recipient?.id) }
    /// A spoken conversation is with the project's assistant alone.
    private var isTalking: Bool { recipient == nil && app.conversation.isOn }
    private var isMain: Bool { recipient == nil }

    var body: some View {
        #if DEBUG
        let _ = Stress.laysOut("bar", Self._printChanges)
        #endif
        // In parts, because the compiler takes too long over all of it at once.
        presenting
            .onChange(of: isTyping) {
                if isTyping { prepare() }
                // The keyboard and the photos take the same place.
                if isTyping { closeDrawer() }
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
            .onChange(of: app.asked, initial: true) { if let act = app.asked, answer(act) { app.asked = nil } }
            // A request that began with a tap elsewhere, such as on a starter: the keyboard would hide what is being done.
            .onChange(of: app.agent.isWorking) { if $1, isMain, !isReady { isTyping = false } }
            // Something that was sent came back, to be changed or sent again.
            .onChange(of: app.agent.returns) { if isMain, !app.agent.needsPermission { isTyping = true } }
            // The closed card has Stop while the assistant works, and no room for this.
            .onChange(of: app.dictation.problem(for: recipient?.id)) { if $1 != nil, isWorking { isTyping = true } }
            .onChange(of: app.isDrawerOpen) { if $1 { isTyping = false } }
            // Something else wants the screen.
            .onChange(of: app.isDrawerOpen || isMain && app.isAtSessions || isBusy || chooser != nil) { if $1 { closeDrawer() } }
            .onChange(of: app.wantsPhotos, initial: true) {
                guard isMain, app.wantsPhotos, !isInSheet else { return }
                app.wantsPhotos = false
                openPhotos()
            }
            .onChange(of: app.wantsRequest, initial: true) {
                guard isMain, app.wantsRequest, app.document == nil else { return }
                app.wantsRequest = false
                // The field is not there while a note has its place.
                if note != nil { dismissNote() }
                isTyping = true
            }
            .onDisappear {
                // The page of this thread is gone. What was said so far waits in its draft.
                guard !isMain else { return }
                if dictation == .listening { app.dictation.stop() } else if dictation == .preparing { app.dictation.cancel() }
            }
            #if DEBUG
            .task {
                // For the photographs: the open card over a model, and the two lists.
                guard Demo.writes(toSession: !isMain, hasProject: app.document != nil), let wanted = await Demo.composer() else { return }
                chooser = wanted.chooser
                draft = wanted.draft
                for picture in wanted.pictures { keep(await Attachment.make(from: picture)) }
                isTyping = wanted.chooser == nil && !wanted.showsPhotos
                if wanted.showsPhotos { openPhotos() }
            }
            #endif
    }

    private var row: some View {
        HStack(alignment: isOpen ? .bottom : .center, spacing: Theme.talk.rowGap) {
            if !buttons.isEmpty {
                ButtonGroup {
                    ForEach(buttons) { GroupButton($0.title, symbol: $0.symbol, side: Theme.row, isOn: $0.isOn, action: $0.run) }
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
                .transition(.scale(scale: 0.6).combined(with: .opacity))
            }
            card
                // From the Finder, or from Files beside the app on an iPad.
                .dropDestination(for: URL.self) { files, _ in
                    guard room > 0, !isBusy else { return false }
                    openFiles(.success(files))
                    return true
                }
        }
        .padding(.horizontal, isOpen ? 8 : Theme.pad)
        .bottomRow()
        .frame(maxWidth: Theme.barWidth)
        .animation(Theme.quick, value: isOpen)
        .animation(Theme.quick, value: pictures)
        .animation(Theme.quick, value: arriving)
        .animation(Theme.quick, value: source)
        .animation(Theme.quick, value: dictation)
        .animation(Theme.quick, value: isWorking)
        .animation(Theme.quick, value: app.agent.isPaused)
        .animation(Theme.quick, value: isSaidAbove)
        .animation(Theme.quick, value: app.agent.example?.id)
        .animation(Theme.quick, value: app.conversation.isOn)
        .animation(Theme.quick, value: note?.text)
        .sensoryFeedback(.start, trigger: app.conversation.isLive) { isMain && $1 }
        .sensoryFeedback(.start, trigger: dictation) { $1 == .listening }
        .sensoryFeedback(.success, trigger: app.agent.isWorking) { isMain && $0 && !$1 && app.agent.problem == nil }
    }

    /// With the photos: in a drawer under the words, or on a wide or low screen, which has no room for one, alone.
    private var picking: some View {
        VStack(spacing: 0) {
            row
            // Where the drawer comes to lie. The row's own margin stays between them.
            if source == .photos { Color.clear.frame(height: PhotoDrawer.low(in: window)) }
        }
        .animation(Theme.quick, value: source)
        .onChange(of: source) { old, new in
            if new == .photos {
                withAnimation(Theme.quick) { app.photoTray = tray }
            } else if old == .photos {
                withAnimation(Theme.quick) { app.photoTray = nil }
            }
            if old == .album, new == nil { isTyping = true }
        }
        .onDisappear { if source == .photos { app.photoTray = nil } }
        .photosPicker( // NATIVE
            isPresented: isShowing(.album), selection: $photos, maxSelectionCount: max(1, room), selectionBehavior: .ordered, matching: .images
        )
        .onChange(of: photos) {
            guard !photos.isEmpty else { return }
            add(photos)
            // The next time it opens with nothing chosen.
            photos = []
        }
    }

    /// With everything that can open over it.
    private var presenting: some View {
        picking
            .sheet(isPresented: modelsAsSheet, onDismiss: { isTyping = true }) { models } // NATIVE
            .fileImporter(isPresented: isShowing(.files), allowedContentTypes: [.image], allowsMultipleSelection: true, onCompletion: openFiles) // NATIVE
            #if os(iOS)
            .fullScreenCover(isPresented: isShowing(.camera)) {
                CameraPicker { photo in
                    source = nil
                    if let photo { Task { keep(await Attachment.make(from: photo)) } }
                }
                .ignoresSafeArea()
            }
            #endif
            // All of the question has to be read, and two lines would cut it.
            .alert(PermissionError.question, isPresented: Binding(get: { isMain && app.agent.needsPermission }, set: { _ in })) { // NATIVE
                Button("Not now", role: .cancel) { app.agent.dismiss() }
                if let model = app.agent.standIn {
                    Button("Ask \(app.models.name(of: model)) on this \(ThisDevice.name)") { app.agent.askHere() }
                }
                Button("Allow") { app.agent.allow() }
            } message: {
                Text(permission)
            }
    }

    // MARK: - The models

    private var models: some View { ModelChooser(project: app.document?.id, recipient: recipient, done: closeChooser).environment(app) }

    /// At the button, or over the lower part of a screen that has no room for them there. The core decides.
    private var isModelCard: Bool {
        opensAs(what: .pages, width: UInt32(max(window.width, 0)), height: UInt32(max(window.height, 0)), hasWindows: Host.hasWindows) == .popover
    }
    private var modelCard: CardSize { pagesCard(height: UInt32(max(window.height, 0))) }
    private var modelsAsSheet: Binding<Bool> { Binding(get: { chooser == .model && !isModelCard }, set: { if !$0, chooser == .model { chooser = nil } }) }
    private var modelsAsCard: Binding<Bool> {
        Binding(get: { chooser == .model && isModelCard }, set: { if !$0, chooser == .model { closeChooser() } })
    }

    /// What a yes to the question means.
    private var permission: String {
        let voice = app.conversation.isAvailable ? [Sending.voice] : []
        let parts: [String] = [Sending.request(to: app.agent.recipients)] + voice + ["You can change this in Settings, under Privacy."]
        return parts.joined(separator: "\n\n")
    }

    /// The screen's own buttons that the row has room for now.
    private var buttons: [Action] {
        if isTalking || (isWorking && dictation == .idle && !isOpen) { return actions }
        if isOpen || isBusy { return [] }
        // What is open can always be closed.
        return note == nil ? actions : actions.filter { $0.isOn || $0.staysBesideNote }
    }

    /// The conversation says what is being done, so the bar only invites to add to it.
    private var isSaidAbove: Bool {
        // The page of a thread always ends with what it does.
        (!isMain || app.isActivityInSight) && isWorking && dictation == .idle && !isTalking
    }

    /// The assistant's work does not close the card: more can be said while it goes on.
    private var isBusy: Bool { dictation != .idle || isTalking }
    /// A list or a picker takes the keyboard away and must not close the card beneath it.
    private var isOpen: Bool { !isBusy && !app.agent.isPaused && (isTyping || source != nil || chooser != nil || !pictures.isEmpty || arriving > 0) }

    /// What there is to say. At rest it takes the place of the hint, because a card above the bar would cover the model.
    private var note: AgentNote.Content? {
        // The question has the screen to itself.
        if app.agent.needsPermission { return nil }
        if !isMain {
            // Beside the model the assistant's own bar says what stopped them all, and that they only stand still is said above this one.
            return (app.dictation.problem(for: recipient?.id) ?? (isPanelBeside || app.agent.wasLeftOpen ? nil : app.agent.problem)).map { .init(text: $0, isProblem: true) }
        }
        if let objection = app.agent.objection { return .init(text: objection, isProblem: true) }
        // Only what is in the conversation can be found there.
        let open: (() -> Void)? = app.document == nil ? nil : { [app] in app.showReply() }
        if let problem = app.dictation.problem(for: nil) ?? app.conversation.problem { return .init(text: problem, isProblem: true) }
        // The rest is about a request that is over.
        guard !app.agent.isWorking else { return nil }
        // Nothing went wrong. The conversation shows how far it came and has Go on at its end, so there the bar is free to write in.
        if app.agent.wasLeftOpen, let whole = app.agent.problem { return app.panel == .conversation ? nil : .init(text: "Paused", isProblem: false, whole: whole, open: open) }
        if let problem = app.agent.problem { return .init(text: problem, isProblem: true, open: open) }
        if let failure = app.document?.failure, failure != seenFailure { return .init(text: failure, isProblem: true) }
        guard !app.agent.reply.isEmpty, app.panel != .conversation else { return nil }
        return .init(text: app.agent.reply.opening, isProblem: false, open: open)
    }

    private func dismissNote() {
        guard isMain else {
            if app.dictation.problem(for: recipient?.id) == nil { app.agent.dismiss() } else { app.dictation.problem = nil }
            return
        }
        app.agent.dismissObjection()
        if !app.agent.isWorking {
            seenFailure = app.document?.failure
            app.agent.dismiss()
        }
        app.dictation.problem = nil
        app.conversation.problem = nil
    }

    private var card: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.cardRadius)
        return Group {
            if app.agent.isPaused { PausedRow() } else if isTalking { TalkRow() } else if dictation != .idle { listening } else if let note, !isOpen, !isMain || !isWorking { AgentNote(content: note, dismiss: dismissNote) } else { composer }
        }
        // At rest a disc stands as far from the end of the card as from its top. Open, the row of controls sees to it.
        .padding(.trailing, isOpen ? 0 : Theme.rowInset)
        .frame(maxWidth: .infinity, minHeight: Theme.row)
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
            if !pictures.isEmpty || arriving > 0, !isLow { PictureStrip(pictures: strip, arriving: arriving) }
            HStack(spacing: 0) {
                if isWorkShown {
                    ProgressView().padding(.leading, 14)
                        .accessibilityLabel(app.agent.activity?.words ?? "Working")
                }
                TextField(hint, text: Binding { draft } set: { draft = $0 }, prompt: isOpen ? Text(hint).foregroundStyle(Tone.quiet.color(contrast)) : Text(verbatim: " "), axis: .vertical)
                    .foregroundStyle(isOpen ? Color.primary : .clear)
                    .lineLimit(1...(isOpen ? isLow ? isMain ? 2 : 1 : 6 : 1))
                    // CUSTOM: a field of several lines sets its words almost 2 points too high for the buttons beside it.
                    .overlay(alignment: .leading) { if isWorkShown { activity } else if !isOpen { restingWords } }
                    .styled(.words)
                    // Closed, it is one row among the buttons. Open, it is read in sentences.
                    .surface(isOpen ? .talk : .bar)
                    .focused($isTyping)
                    // At rest its prompt is empty, and VoiceOver would have nothing to call it by.
                    .accessibilityLabel(hint)
                    .submitLabel(.send)
                    .onSubmit(send)
                    .padding(.leading, isWorkShown ? 8 : Theme.pad)
                    .padding(.trailing, isOpen ? Theme.pad : 0)
                    .padding(.top, isOpen ? isLow ? 10 : 14 : 12)
                    .padding(.bottom, isOpen ? isLow ? 2 : 13 : 12)
                    // Longer words scroll, and there the same drag goes back to their start.
                    .simultaneousGesture(pullDown, isEnabled: isTyping && draft.count < 150)
                if !isOpen, isWorking {
                    exampleButton
                    stopButton
                } else if !isOpen {
                    if isReady { sendButton } else { talk }
                    // Where the row is the screen's only one, it has the room.
                    if !isReady, actions.isEmpty, offersTalking { converse }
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
            .styled(draft.isEmpty ? .hint : .words)
            .lineLimit(1)
            // Beside three buttons on a narrow phone.
            .minimumScaleFactor(0.85)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    /// The closed card says what is being done, where the conversation does not.
    private var isWorkShown: Bool { isWorking && !isOpen && !isSaidAbove }

    /// What the assistant is doing, over the field. A tap on it is a tap on the field.
    @ViewBuilder private var activity: some View {
        // Beside an example in large text both would be cut short, and the wheel still shows that the work goes on.
        if app.agent.example == nil || !textSize.isAccessibilitySize {
            // Beside a long name of an example there can be no room for a word, and the wheel says enough.
            ViewThatFits(in: .horizontal) {
                Text([app.agent.activity?.words, waitingWords].compactMap { $0 }.joined(separator: " · "))
                    .styled(.detail)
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
        if isMain, isWorking { return textSize.isAccessibilitySize && !isOpen ? "Add" : "Add to this" }
        return textSize.isAccessibilitySize && !isOpen ? isMain ? "Ask" : "Reply" : placeholder
    }

    private var controls: some View {
        HStack(spacing: 0) {
            addMenu
            // Over the words there is no room for them, and beside them both would be too small.
            if !pictures.isEmpty || arriving > 0, isLow { SmallPictureStrip(pictures: strip, arriving: arriving) }
            // They scroll where long names leave no room, so that one more never pushes the buttons at the end away.
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    pill(ModelScope(app: app, project: app.document?.id, recipient: recipient).title, label: "Model", opens: .model)
                        .popover(isPresented: modelsAsCard) { models.environment(\.isCard, true).frame(width: CGFloat(modelCard.width), height: CGFloat(modelCard.height)) } // NATIVE
                    // Where a new design begins. In a project it is settled, and waits in the menu (D576).
                    if isMain, app.document == nil { pill(app.design.title, label: "Design for", opens: .design) }
                    // Automatic goes without saying.
                    if app.kernel != .auto { pill(app.kernel.title, label: "Kernel", opens: .kernel) }
                }
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            talk
            // With nothing written there is nothing to send, and its place offers to stop or to speak instead.
            if isWorking {
                stopButton
                if isReady { sendButton }
            } else if offersTalking, !isReady { converse } else { sendButton }
        }
        .padding(.horizontal, Theme.rowInset)
        .padding(.bottom, Theme.rowInset)
        // The row has one height. Larger text is held down for a moment to be read.
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    /// What a menu or a key asks of the bar. False when it is for something else on the screen.
    private func answer(_ act: Act) -> Bool {
        switch act {
        case .write: isTyping = true
        case .photos: openPhotos()
        case .files: source = .files
        case .dictate: listen()
        case .model: chooser = .model
        case .kernel: chooser = .kernel
        case .team: chooser = .team
        default: return false
        }
        return true
    }

    /// Back to the words, with the card still open.
    private func closeChooser() {
        chooser = nil
        isTyping = true
    }

    private func takeRoom() {
        guard let picture = app.roomPicture else { return }
        isTyping = true
        Task {
            guard let photo = await picture() else { return keep(nil) }
            keep(await Attachment.make(from: photo))
        }
    }

    /// The system's menu at the button, on every screen (`opens_as`).
    private var addMenu: some View {
        Menu { // NATIVE
            // In the room the camera is already at work, and what it sees is the picture.
            if app.roomPicture != nil {
                Button("What you see now", systemImage: "camera.viewfinder", action: takeRoom).disabled(room == 0)
            } else if CameraPicker.isAvailable, !app.isInRoom {
                Button("Camera", systemImage: "camera") { source = .camera }.disabled(room == 0)
            }
            Button("Photos", systemImage: "photo", action: openPhotos).disabled(room == 0)
            Button("Files", systemImage: "doc") { source = .files }.disabled(room == 0)
            Divider()
            Button { chooser = .design } label: {
                Text("Design for")
                Text(app.design.title)
                Image(systemName: app.design.symbol)
            }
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
        .popover(isPresented: isShowing(.design)) { DesignChooser(done: closeChooser).environment(app) }
        .popover(isPresented: isShowing(.kernel)) { KernelChooser(done: closeChooser).environment(app) }
        .popover(isPresented: isShowing(.team)) { TeamChooser(done: closeChooser).environment(app) }
        .accessibilityLabel("Add pictures and choose how it works")
        .accessibilityShowsLargeContentViewer { Label("Add", systemImage: "plus") }
    }

    private func pill(_ title: String, label: String, opens: Chooser) -> some View {
        Button { chooser = opens } label: {
            Text(title)
                .lineLimit(1)
                .styled(.choice)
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
            // It hears somewhere else already.
            .disabled(app.dictation.phase != .idle || app.conversation.isOn)
            .accessibilityLabel("Talk")
            .accessibilityShowsLargeContentViewer { Label("Talk", systemImage: "mic") }
    }

    /// Not in a thread: what is said there would reach the project's assistant and not the thread.
    private var offersTalking: Bool { isMain && app.conversation.isAvailable }

    private var converse: some View {
        Button {
            isTyping = false
            app.conversation.press()
        } label: { Chip(symbol: "waveform", isMain: true) }
            .buttonStyle(.plain)
            .accessibilityLabel("Start a conversation")
            .accessibilityShowsLargeContentViewer { Label("Start a conversation", systemImage: "waveform") }
    }

    private var sendButton: some View {
        Button(action: send) { Chip(symbol: "arrow.up", isMain: true).opacity(canSend ? 1 : 0.3) }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel("Send")
            .accessibilityShowsLargeContentViewer { Label("Send", systemImage: "arrow.up") }
    }

    /// It gives the black to Send while there is something to send. Two filled buttons would say two things.
    private var stopButton: some View {
        Button {
            if let recipient { recipient.team.stop(recipient.session.id) } else { app.agent.stop() }
        } label: { Chip(symbol: "stop.fill", isMain: !isOpen || !isReady) }
            .buttonStyle(.plain)
            .accessibilityLabel(recipient.map { "Stop this \($0.team.word.one)" } ?? "Stop")
            .accessibilityShowsLargeContentViewer { Label("Stop", systemImage: "stop.fill") }
    }

    private var isReady: Bool { !pictures.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Not without a photo that is still on its way.
    private var canSend: Bool { isReady && arriving == 0 }

    private static func isReturn(from old: String, to new: String) -> Bool {
        guard new.last?.isNewline == true, old.last?.isNewline != true else { return false }
        // The key can correct the last word on its way. Anything more was pasted.
        let (before, after) = (old.split(whereSeparator: \.isWhitespace), new.split(whereSeparator: \.isWhitespace))
        return before.count == after.count && before.dropLast() == after.dropLast()
    }

    /// Whatever will be decided on the device about the words is decided sooner this way.
    private func prepare() {
        if isMain { Router.prepare(measurements: app.measurements) }
    }

    private func listen() {
        prepare()
        if isMain, !app.agent.isWorking { app.agent.dismiss() }
        app.dictation.start(for: recipient?.id) { words, sends in
            // Words said on top of a written request join it. Alone they are the request, once the person has said to send.
            if sends, !isReady, arriving == 0, say(words) { return }
            draft = draft.isEmpty ? words : "\(draft) \(words)"
            isTyping = true
        }
    }

    private func send() {
        guard canSend else { return }
        // Not taken, the words stay to be changed, and the card says why.
        guard say(draft, with: pictures) else { return }
        draft = ""
        pictures = []
        isTyping = false
        closeDrawer()
    }

    /// Whether the words were taken.
    private func say(_ words: String, with pictures: [Attachment] = []) -> Bool {
        guard let recipient else { return app.agent.send(words, pictures: pictures) }
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        recipient.team.say(words.isEmpty ? "Use this picture." : words, pictures: pictures, to: recipient.session.id)
        return true
    }

    // MARK: - Pictures

    private var room: Int { max(0, Attachment.limit - pictures.count - arriving) }

    private func openPhotos() {
        if width == .regular || isLow || Host.hasPointer {
            source = .album
        } else if isInSheet {
            // The words are the same in the bar beneath, which takes over.
            app.panel = nil
            app.wantsPhotos = true
        } else {
            isTyping = false
            source = .photos
        }
    }

    private var tray: PhotoTray {
        PhotoTray(
            room: room, takePicture: CameraPicker.isAvailable && !app.isInRoom ? { source = .camera } : nil,
            search: { source = .album },
            attach: { chosen in
                closeDrawer()
                isTyping = true
                add(chosen)
            },
            close: closeDrawer
        )
    }

    private func closeDrawer() {
        if source == .photos { source = nil }
    }

    private func add(_ chosen: [PhotosPickerItem]) {
        arriving += chosen.count
        Task {
            for item in chosen {
                var picture: Attachment?
                if let data = try? await item.loadTransferable(type: Data.self) { picture = await Attachment.make(from: data) }
                // Its place is free before it takes it.
                arriving -= 1
                keep(picture)
            }
        }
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
            Text(app.dictation.transcript.isEmpty ? (dictation == .listening ? "Listening. Say “send it” when done" : "One moment") : app.dictation.transcript)
                .styled(app.dictation.transcript.isEmpty ? .hint : .words)
                .surface(.bar)
                .lineLimit(2)
                .truncationMode(.head)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
            if dictation == .finishing {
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
        .padding(.leading, Theme.rowInset)
    }

    /// Something finished that already is what was asked for.
    @ViewBuilder private var exampleButton: some View {
        if let example = app.agent.example {
            Button { app.agent.openExample() } label: { Label("Open \(example.name)", systemImage: example.symbol).lineLimit(1) }
                .styled(.action)
                .surface(.talk)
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
            .symbol(in: Theme.chip, isMain ? .filled : .usual)
            .frame(width: Theme.chip, height: Theme.chip)
            .background(isMain ? Theme.accent : isQuiet ? Color.clear : Theme.fill, in: .circle)
            .frame(width: Theme.target, height: Theme.target)
            .contentShape(.rect)
    }
}

/// Takes the place of the words to write while the person has the project paused.
struct PausedRow: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(spacing: Theme.gap) {
            Label("Project paused", systemImage: "pause.fill")
                .styled(.detail)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
            Button("Resume") {
                guard let id = app.document?.id else { return }
                Task { await app.resume(id) }
            }
            .styled(.action)
            .surface(.talk)
            .buttonStyle(.bordered) // NATIVE
            .buttonBorderShape(.capsule)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        }
        .padding(.leading, Theme.pad).padding(.trailing, 8 - Theme.rowInset)
    }
}

/// What the assistant just said or what went wrong, in the row of the bar, until it is dismissed.
///
/// Two lines and one button at most. All of it is a tap away.
struct AgentNote: View {
    struct Content {
        let text: String
        let isProblem: Bool
        /// The sentence that `text` is short for, for VoiceOver. With it the note says that something stands still.
        var whole: String?
        /// Go to it in the conversation.
        var open: (() -> Void)?
    }

    let content: Content
    let dismiss: () -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var isWhole = false
    @State private var isSigningIn = false
    @State private var isAddingCredit = false

    var body: some View {
        HStack(spacing: 0) {
            if content.isProblem {
                Image(systemName: "exclamationmark.triangle.fill")
                    .warningSign(beside: .detail).padding(.trailing, 8)
                    // In large text it would take the room of the words.
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                    .accessibilityLabel("Problem")
            } else if content.whole != nil {
                Image(systemName: "pause.fill").mark(beside: .choice).padding(.trailing, 8).accessibilityHidden(true)
            }
            Text(LocalizedStringKey(content.text.replacing(/\s*\n\s*/, with: " ")))
                .styled(.choice)
                .lineLimit(2)
                // Beside two buttons and one of its own there is no room for a long word in large text.
                .minimumScaleFactor(textSize.isAccessibilitySize ? 0.7 : 1)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                .contentShape(.rect)
                .onTapGesture(perform: open)
                .accessibilityLabel(Text(LocalizedStringKey(content.whole ?? content.text)))
                .accessibilityAddTraits(leadsOn ? .isButton : [])
                .accessibilityHint(content.open != nil ? "Opens the conversation" : leadsOn ? "Shows all of it" : "")
                .accessibilityAction(.default, open)
            help
                .styled(.action)
                .surface(.talk)
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .padding(.leading, 8)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                // On one line, unless larger text beside it needs the room.
                .layoutPriority(textSize <= .large ? 1 : 0)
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
                CreditPage().page("Credit").closes { isAddingCredit = false }
            }
            .environment(app)
        }
    }

    /// That something stands still is never a reason to cover the screen.
    private var leadsOn: Bool { content.open != nil || content.whole == nil }

    private func open() { if let open = content.open { open() } else if leadsOn { isWhole = true } }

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
                Button("Undo", systemImage: "arrow.uturn.backward") { Task { await app.agent.takeBack() } }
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
            Text("Sign in with Tau").styled(.action, .filled).frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.borderedProminent) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(app.account.isSigningIn)
    }
}
