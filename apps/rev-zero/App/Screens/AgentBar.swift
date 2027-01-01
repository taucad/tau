import PhotosUI
import RevZeroCore
import SwiftUI

/// The one place to write in, at the bottom of every screen: tap and talk, or type.
///
/// It is one view everywhere, so asking works the same on the project list, over the parameters, in the room and in a
/// thread, which is a `recipient` (D251). Whatever is added to the card is there in all of them. At rest it is one short row, which it can share with the screen's own buttons. A tap opens it to a card over the whole
/// width, with the words on top and one row below them: a menu for pictures, the design, the kernel and the team, then the model, talk and send.
/// In a wide window the menu and the names stand in the row at rest too, so nothing depends on the focus (D582). What shows
/// when is the core's `composer_form`.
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
        panelButtons(open: app.panel).map { panel in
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
    /// The list was opened from the open card, which stays beneath it and has the keyboard again after it.
    @State private var choseWhileOpen = false
    /// What the app knows of the focus. It can be wrong, so `isWrittenIn` counts as much.
    @FocusState private var isTyping: Bool
    /// What the system says about the field.
    @State private var isWrittenIn = false
    private var isWriting: Bool { isTyping || isWrittenIn }
    /// The width of the row, at rest and open.
    @State private var rowWidth: CGFloat = 0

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
    private var isWorking: Bool { recipient.map { $0.team.offersStop($0.session) } ?? app.agent.isWorking }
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
                if !isWriting, !isReady { draft = "" }
            }
            .onChange(of: draft) { old, new in
                // A field that grows takes Return as a new line, though the key says Send.
                guard isWriting, Self.isReturn(from: old, to: new) else { return }
                draft = new.trimmingCharacters(in: .whitespacesAndNewlines)
                send()
            }
            .onChange(of: app.document?.failure) { if $1 == nil { seenFailure = nil } }
            .onChange(of: app.asked, initial: true) { if let act = app.asked, answer(act) { app.asked = nil } }
            // A request that began with a tap elsewhere, such as on a starter: the keyboard would hide what is being done.
            .onChange(of: app.agent.isWorking) { if $1, isMain, !isReady { stopTyping() } }
            // Something that was sent came back, to be changed or sent again.
            .onChange(of: app.agent.returns) { if isMain, !app.agent.needsPermission { isTyping = true } }
            // The closed card has Stop while the assistant works, and no room for this.
            .onChange(of: app.dictation.problem(for: recipient?.id)) { if $1 != nil, isWorking { isTyping = true } }
            .onChange(of: app.isDrawerOpen) { if $1 { stopTyping() } }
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
                if note != nil { dismissNote(forGood: true) }
                isTyping = true
            }
            .onDisappear {
                // The page of this thread is gone. What was said so far waits in its draft.
                guard !isMain else { return }
                if dictation == .listening { app.dictation.stop() } else if dictation == .preparing { app.dictation.cancel() }
            }
            #if DEBUG
            .onChange(of: form) {
                guard Demo.view == "composer-tapped" || Demo.view == "composer-left" else { return }
                print("composer: focus \(isTyping), writing \(isWrittenIn), open \(form.isOpen), menu \(form.hasMenu), names \(form.names)") // lint: allow read by CI
            }
            .task {
                // For the photographs: the keyboard under what went wrong, the open card over a model, and the two lists.
                if Demo.view == "no-credit-typing", isMain {
                    while Demo.prepared == nil { do { try await Task.sleep(for: .milliseconds(200)) } catch { return } }
                    return isTyping = true
                }
                guard Demo.writes(toSession: !isMain, hasProject: app.document != nil), let wanted = await Demo.composer() else { return }
                if let list = wanted.chooser { choose(list) }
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
                #if os(macOS)
                .pastesPictures(
                    room: isBusy ? 0 : room, isWriting: isWriting, isFirst: isMain,
                    files: { openFiles(.success($0)) }, picture: { data in Task { await read(data) } }
                )
                #endif
        }
        .padding(.horizontal, isOpen ? 8 : Theme.pad)
        .bottomRow()
        .frame(maxWidth: Theme.barWidth)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
            Loops.note("row", "\($0)")
            rowWidth = $0
        }
        .animation(Theme.quick, value: form)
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
            BenchStopOverBar()
            if let remedy {
                RemedyCard(matter: remedy, dismiss: { dismissNote(forGood: true) })
                    .padding(.horizontal, isOpen ? 8 : Theme.pad).padding(.top, Theme.gap)
                    .frame(maxWidth: Theme.barWidth)
                    .transition(.opacity)
            }
            row
            // Where the drawer comes to lie. The row's own margin stays between them.
            if source == .photos { Color.clear.frame(height: PhotoDrawer.low(in: window)) }
        }
        .animation(Theme.quick, value: source)
        .animation(Theme.quick, value: remedy?.headline)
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
            .sheet(isPresented: modelsAsSheet, onDismiss: goOnTyping) { models } // NATIVE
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
            .alert(consentQuestion(), isPresented: Binding(get: { isMain && app.agent.needsPermission }, set: { _ in })) { // NATIVE
                Button("Not now", role: .cancel) { app.agent.putAway() }
                if let model = app.agent.standIn {
                    Button("Ask \(app.models.name(of: model)) on this \(ThisDevice.name)") { app.agent.askHere() }
                }
                Button("Allow") { app.agent.allow() }
            } message: {
                Text(permission)
            }
    }

    // MARK: - The models

    private var models: some View { ModelChooser(project: app.document?.id, recipient: recipient, close: closeChooser).environment(app) }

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
    private var permission: String { consentWords(companies: app.agent.recipients, talks: app.conversation.isAvailable) }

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
    private var isOpen: Bool { form.isOpen }

    /// Whether it is open, and what stands in the row while it is not. The core decides.
    private var form: ComposerForm { composerForm(facts: facts) }
    private var facts: ComposerFacts {
        ComposerFacts(
            window: UInt32(max(window.width, 0)), row: UInt32(max(rowWidth, 0)), buttons: UInt32(actions.count), names: namesDesign ? 2 : 1,
            isTextLarge: textSize.isAccessibilitySize, isWorking: isWorking, hasNote: restsWithNote, isTaken: isBusy || app.agent.isPaused,
            hasFocus: isTyping, isWrittenIn: isWrittenIn, hasPictures: source != nil || !pictures.isEmpty || arriving > 0,
            isChoosing: chooser != nil, choseWhileOpen: choseWhileOpen
        )
    }

    /// Where a new design begins. In a project it is settled, and waits in the menu (D576).
    private var namesDesign: Bool { isMain && app.document == nil }

    /// What went wrong or stands still, for this card.
    private var matter: Matter? {
        // The question has the screen to itself.
        if app.agent.needsPermission { return nil }
        if isMain, let objection = app.agent.objection { return .told(objection) }
        if let problem = app.dictation.problem(for: recipient?.id) { return .told(problem) }
        if isMain, let problem = app.conversation.problem {
            guard app.conversation.needsCredit else { return .told(problem) }
            return Matter(words: problem, trouble: Trouble(cause: .noCredit, waits: false, isShared: false, isCleared: app.credit.topUp == .enough, isComing: app.credit.topUp == .coming, hasOther: false), topUp: TopUpWords(app.credit))
        }
        if let recipient {
            // Beside the model the assistant's own bar says what stopped them all.
            return Matter.thread(recipient.session, of: recipient.team, in: app).flatMap { $0.isFolded || $0.thread == nil && isPanelBeside ? nil : $0 }
        }
        if let matter = Matter.agent(of: app) { return matter.isFolded ? nil : matter }
        // The rest is about a request that is over.
        guard isMain, !app.agent.isWorking, let failure = app.document?.failure, failure != seenFailure else { return nil }
        return Matter(words: failure, trouble: Trouble(cause: .notBuilt, waits: false, isShared: false, isCleared: false, isComing: false, hasOther: false))
    }

    /// In the conversation, or where there is none yet, all of it stands over the bar.
    private var place: TroublePlace { troublePlace(isOpen: !isMain || app.panel == .conversation, hasOne: app.document != nil) }

    private var remedy: Matter? { remedy(whileOpen: isOpen) }
    /// On a phone on its side the keyboard leaves no room for it.
    private func remedy(whileOpen: Bool) -> Matter? { place == .here && !(isLow && whileOpen) ? matter : nil }

    /// What there is to say. At rest it takes the place of the hint, because a card above the bar would cover the model.
    private var note: AgentNote.Content? { note(whileOpen: isOpen) }
    /// Whether it has the row while nothing is written. Asked before it is known whether the card is open.
    private var restsWithNote: Bool { (!isMain || !isWorking) && note(whileOpen: false) != nil }

    private func note(whileOpen: Bool) -> AgentNote.Content? {
        if app.agent.needsPermission || remedy(whileOpen: whileOpen) != nil { return nil }
        if let matter, place == .here || !matter.isRead {
            return .init(text: matter.headline, matter: matter) {
                stopTyping()
                if place == .conversation { app.showReply() }
            }
        }
        guard isMain, !app.agent.isWorking, !app.agent.reply.isEmpty, app.panel != .conversation else { return nil }
        // Only what is in the conversation can be found there.
        return .init(text: saidFirst(words: app.agent.reply), open: app.document == nil ? nil : { [app] in app.showReply() })
    }

    /// Over the model it is put away, and the conversation keeps what can still go on. There it is dismissed `forGood`.
    private func dismissNote(forGood: Bool) {
        let hasSaid = app.dictation.problem(for: recipient?.id) != nil
        app.dictation.problem = nil
        guard isMain || !hasSaid else { return }
        if isMain {
            app.agent.dismissObjection()
            if app.conversation.needsCredit, !app.agent.needsCredit { app.credit.settled() }
            app.conversation.problem = nil
        }
        if let recipient {
            Matter.thread(recipient.session, of: recipient.team, in: app)?.putAway(in: app)
            return
        }
        guard !app.agent.isWorking else { return }
        seenFailure = app.document?.failure
        if forGood { app.agent.fold() } else { app.agent.putAway() }
    }

    private var card: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.cardRadius)
        return Group {
            if app.agent.isPaused { PausedRow() } else if isTalking { TalkRow() } else if dictation != .idle { listening } else if let note, !isOpen, !isMain || !isWorking {
                HStack(spacing: 0) {
                    if form.hasMenu { addMenu.padding(.leading, Theme.rowInset).padding(.trailing, Theme.rowInset - Theme.pad) }
                    AgentNote(content: note) { dismissNote(forGood: false) }
                }
            } else { composer }
        }
        // At rest a disc stands as far from the end of the card as from its top. Open, the row of controls sees to it.
        .padding(.trailing, isOpen ? 0 : Theme.rowInset)
        .frame(maxWidth: .infinity, minHeight: Theme.row)
        // CUSTOM: paper and a hairline, not glass, because it holds words to read and write.
        .background(Theme.card, in: shape)
        .overlay { shape.strokeBorder(Theme.line) }
        // A tap anywhere else puts the keyboard away (D583).
        .background { PressWatch(isOn: isWriting) { if composerLeft(facts: facts, press: $0) { stopTyping() } } }
        .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
    }

    // MARK: - Writing

    private var composer: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Over the words that are being written only a problem is worth the room.
            if isOpen, let note, note.isProblem { AgentNote(content: note) { dismissNote(forGood: false) } }
            if !pictures.isEmpty || arriving > 0, !isLow { PictureStrip(pictures: strip, arriving: arriving) }
            HStack(spacing: 0) {
                if form.hasMenu { addMenu.padding(.leading, Theme.rowInset) }
                if isWorkShown {
                    Wheel().padding(.leading, 14)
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
                    .padding(.leading, isWorkShown ? 8 : form.hasMenu ? Theme.rowInset : Theme.pad)
                    .padding(.trailing, isOpen ? Theme.pad : 0)
                    .padding(.top, isOpen ? isLow ? 10 : 14 : 12)
                    .padding(.bottom, isOpen ? isLow ? 2 : 13 : 12)
                    // Longer words scroll, and there the same drag goes back to their start.
                    .simultaneousGesture(pullDown, isEnabled: isWriting && draft.count < 150)
                if !isOpen, isWorking {
                    exampleButton
                    stopButton
                } else if !isOpen {
                    restingNames
                    if isReady { sendButton } else if form.hasTalk { talk }
                    // Where the row is the screen's only one, it has the room.
                    if !isReady, actions.isEmpty, offersTalking { converse }
                }
            }
            if isOpen { controls.simultaneousGesture(pullDown, isEnabled: isWriting) }
        }
        .contentShape(.rect)
        .onTapGesture { isTyping = true }
        #if os(iOS)
        .background { WritingWatch { isWrittenIn = $0 } }
        #endif
    }

    /// Puts the keyboard away, for a screen that has no list to pull down.
    // CUSTOM: the system follows the finger only from inside something that scrolls.
    private var pullDown: some Gesture {
        DragGesture(minimumDistance: 16).onChanged { drag in
            if drag.translation.height > 24, drag.translation.height > abs(drag.translation.width) { stopTyping() }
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
        let isShort = textSize.isAccessibilitySize && !isOpen || form.isHintShort
        if isMain, isWorking { return isShort ? "Add" : "Add to this" }
        return isShort ? isMain ? "Ask" : "Reply" : placeholder
    }

    private var controls: some View {
        HStack(spacing: 0) {
            addMenu
            // Over the words there is no room for them, and beside them both would be too small.
            if !pictures.isEmpty || arriving > 0, isLow { SmallPictureStrip(pictures: strip, arriving: arriving) }
            // They scroll where long names leave no room, so that one more never pushes the buttons at the end away.
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    modelPill
                    if namesDesign { designPill }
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

    /// The names that the row has room for while nothing is written.
    @ViewBuilder private var restingNames: some View {
        if form.names > 0 { AtMost(width: CGFloat(form.nameWidth)) { modelPill }.dynamicTypeSize(...DynamicTypeSize.xxLarge) }
        if form.names > 1 { AtMost(width: CGFloat(form.nameWidth)) { designPill }.dynamicTypeSize(...DynamicTypeSize.xxLarge) }
    }
    private var modelPill: some View {
        pill(modelName, label: "Model", opens: .model)
            .popover(isPresented: modelsAsCard) { modelsInCard } // NATIVE
    }
    private var designPill: some View { pill(app.design.title, label: "Design for", opens: .design) }
    private var modelName: String { ModelScope(app: app, project: app.document?.id, recipient: recipient).title }
    private var modelsInCard: some View { models.environment(\.isCard, true).frame(width: CGFloat(modelCard.width), height: CGFloat(modelCard.height)) }

    /// What a menu or a key asks of the bar. False when it is for something else on the screen.
    private func answer(_ act: Act) -> Bool {
        switch act {
        case .write: isTyping = true
        case .photos: openPhotos()
        case .files: source = .files
        case .dictate: listen()
        case .model: choose(.model)
        case .kernel: choose(.kernel)
        case .team: choose(.team)
        default: return false
        }
        return true
    }

    private func choose(_ list: Chooser) {
        choseWhileOpen = isOpen
        chooser = list
    }

    /// Back to the words, with the card still open. A row at rest stays at rest.
    private func closeChooser() {
        chooser = nil
        goOnTyping()
    }

    private func goOnTyping() { if choseWhileOpen || !form.hasMenu { isTyping = true } }

    /// Also when the app does not know that the field has the keyboard.
    private func stopTyping() {
        isTyping = false
        if isWrittenIn { Host.endTyping() }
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
        MenuButton {
            // In the room the camera is already at work, and what it sees is the picture.
            if app.roomPicture != nil {
                Button("What you see now", systemImage: "camera.viewfinder", action: takeRoom).disabled(room == 0)
            } else if CameraPicker.isAvailable, !app.isInRoom {
                Button("Camera", systemImage: "camera") { source = .camera }.disabled(room == 0)
            }
            Button("Photos", systemImage: "photo", action: openPhotos).disabled(room == 0)
            Button("Files", systemImage: "doc") { source = .files }.disabled(room == 0)
            Divider()
            // What the row at rest has no room for.
            if form.hasMenu, !form.hasTalk {
                Button("Talk", systemImage: "mic", action: listen).disabled(app.dictation.phase != .idle || app.conversation.isOn)
            }
            if form.hasMenu, form.names == 0 {
                Button { choose(.model) } label: {
                    Text("Model")
                    Text(modelName)
                    Image(systemName: "sparkles")
                }
            }
            Button { choose(.design) } label: {
                Text("Design for")
                Text(app.design.title)
                Image(systemName: app.design.symbol)
            }
            Button { choose(.kernel) } label: {
                Text("Kernel")
                Text(app.kernel.title)
                Image(systemName: app.kernel.symbol)
            }
            Button { choose(.team) } label: {
                Text("Team")
                Text(app.team.title)
                Image(app.team.picture)
            }
        } label: {
            Chip(symbol: "plus", isQuiet: !isOpen)
        }
        .menuOrder(.fixed)
        // With Button Shapes on, the system puts a grey shape of its own behind a menu that has no style.
        .buttonStyle(.plain)
        .popover(isPresented: Binding(get: { form.hasMenu && form.names == 0 && modelsAsCard.wrappedValue }, set: { modelsAsCard.wrappedValue = $0 })) { modelsInCard }
        .popover(isPresented: isShowing(.design)) { DesignChooser(done: closeChooser).environment(app) }
        .popover(isPresented: isShowing(.kernel)) { KernelChooser(done: closeChooser).environment(app) }
        .popover(isPresented: isShowing(.team)) { TeamChooser(done: closeChooser).environment(app) }
        .accessibilityLabel("Add pictures and choose how it works")
        .accessibilityShowsLargeContentViewer { Label("Add", systemImage: "plus") }
    }

    private func pill(_ title: String, label: String, opens: Chooser) -> some View {
        Button { choose(opens) } label: {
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
            stopTyping()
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
        if isMain, !app.agent.isWorking { app.agent.putAway() }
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
        stopTyping()
        closeDrawer()
    }

    /// Whether the words were taken.
    private func say(_ words: String, with pictures: [Attachment] = []) -> Bool {
        guard let recipient else { return app.agent.send(words, pictures: pictures) }
        // Another thread has the work, and the card over this asks which of the two is meant. Until then the words stay here.
        if recipient.team.takenOver(recipient.session) != nil {
            stopTyping()
            return false
        }
        app.say(Draft(words: words, pictures: pictures), to: recipient.session, of: recipient.team)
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
            stopTyping()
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
                Wheel()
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

/// As wide as what it holds wants to be, up to a limit.
// CUSTOM: a frame with a greatest width takes all of it.
private struct AtMost: Layout {
    let width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(.init(width: min(proposal.width ?? width, width), height: proposal.height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: .init(bounds.size))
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

/// Takes the place of the words to write while the person has the project on hold.
struct PausedRow: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(spacing: Theme.gap) {
            Text("Project on hold")
                .styled(.detail)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
            Button("Go on") {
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
/// Two lines and one button at most. A tap leads to the conversation, which has all of it and what can be done about it.
struct AgentNote: View {
    struct Content {
        let text: String
        /// What went wrong or stands still. `nil` for an answer.
        var matter: Matter?
        /// Go to where all of it stands.
        var open: (() -> Void)?

        var isProblem: Bool { matter?.sign == .problem }
    }

    let content: Content
    let dismiss: () -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var isWhole = false

    var body: some View {
        HStack(spacing: 0) {
            if content.isProblem {
                Image(systemName: "exclamationmark.triangle.fill")
                    .warningSign(beside: .detail).padding(.trailing, 8)
                    // In large text it would take the room of the words.
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                    .accessibilityLabel("Problem")
            } else if let sign = content.matter?.sign {
                sign.mark(beside: .choice).padding(.trailing, 8).dynamicTypeSize(...DynamicTypeSize.xxLarge)
            }
            words
                .styled(.choice)
                .lineLimit(2)
                // Beside two buttons and one of its own there is no room for a long word in large text.
                // A formula does not shrink with the words around it, so the largest text is not used with one.
                .minimumScaleFactor(textSize.isAccessibilitySize && formula == nil ? 0.7 : 1)
                .dynamicTypeSize(...(formula == nil ? DynamicTypeSize.accessibility5 : .accessibility2))
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                .contentShape(.rect)
                .onTapGesture(perform: open)
                .accessibilityLabel(formula == nil ? Text(LocalizedStringKey(content.matter?.whole ?? content.text)) : Text(saidAloud(words: content.text)))
                .accessibilityAddTraits(.isButton)
                .accessibilityHint(content.open != nil ? "Opens the conversation" : "Shows all of it")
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
        // Only for an answer that was given where there is no conversation. A problem never covers the screen (D545).
        .alert("Answer", isPresented: $isWhole) {} message: { Text(formulasPlain(words: content.text)) }
    }

    /// The answer when it has a formula in it. What went wrong has none.
    private var formula: AttributedString? { content.matter == nil ? .line(of: content.text) : nil }

    @ViewBuilder private var words: some View {
        if let formula { SaidLine(words: formula) } else { Text(LocalizedStringKey(content.text.replacing(/\s*\n\s*/, with: " "))) }
    }

    private func open() { if let open = content.open { open() } else if content.matter == nil { isWhole = true } }

    /// The one thing to do about it that needs nothing more to be read or chosen. The rest is in the conversation.
    @ViewBuilder private var help: some View {
        if let matter = content.matter {
            // Large words about credit have no room beside the button. A tap on them shows it, in the conversation.
            if matter.remedy.first == .resume, matter.topUp == nil || !textSize.isAccessibilitySize || content.open == nil {
                // Never broken in two, in large text either.
                Button { app.agent.goOn() } label: { Text(matter.trouble.cause == .paused ? "Go on" : "Resume").lineLimit(1).fixedSize() }
            } else if matter.remedy.first != nil {
                Image(systemName: "chevron.right").mark(beside: .choice).accessibilityHidden(true)
            }
        } else if app.agent.canTakeBack {
            // For a change made without the assistant, which can have read the words wrongly.
            Menu("Undo") {
                Button("Undo", systemImage: "arrow.uturn.backward") { Task { await app.agent.takeBack() } }
                Button("Ask the assistant instead", systemImage: "text.bubble") { app.agent.askInstead() }
            }
        } else if app.agent.canAskInstead, !app.agent.isWorking {
            // For an answer or a command, which can have been read wrongly too.
            Menu("Wrong?") {
                Button("Ask the assistant instead", systemImage: "text.bubble") { app.agent.askInstead() }
            }
        }
    }
}

struct SignInButton: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Button {
            Task { await app.signIn() }
        } label: {
            Text("Sign in with Tau").styled(.action, .filled).frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.borderedProminent) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(app.account.isSigningIn)
    }
}
