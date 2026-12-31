import RevZeroCore
import SwiftUI

/// The doors to everything a person can do. The list, the names, the keys and what is offered now are the core's
/// (`action.rs`); this says what is so now, and carries out what was chosen.
extension AppModel {
    var actFacts: ActFacts {
        let document = document
        return ActFacts(
            device: ActDevice(seesRoom: RoomCamera.isSupported, hears: true, checks: ChecksDesk.makeSource != nil),
            hasProjects: !projects.isEmpty,
            hasProject: document != nil,
            hasModel: document?.hasModel == true,
            isBuilding: document?.isBuilding == true,
            isSharing: isSharing,
            canUndo: document?.canUndo == true,
            canRedo: document?.canRedo == true,
            hasParameters: document?.parameters.isEmpty == false,
            hasChangedParameters: document?.hasChangedParameters == true,
            hasCircuit: document?.bench.isCircuit == true,
            isApart: document?.isolated.isEmpty == false,
            isInRoom: isInRoom,
            isFixed: document?.isFixed == true || document?.keeper.question != nil,
            isFalling: document?.trial.isOn == true,
            hasStudies: document?.check.isOffered == true,
            isChecking: document?.check.isOn == true,
            fitsList: true,
            picturesLeft: UInt32(max(0, Attachment.limit - agent.draft.pictures.count)),
            isWorking: agent.isWorking,
            isHearing: dictation.phase != .idle || conversation.isOn,
            hasVoice: conversation.isAvailable
        )
    }

    func perform(_ act: Act) {
        guard case .offered = actStands(act: act, facts: actFacts) else { return }
        switch act {
        case .newProject: Task { await startNew() }
        case .projects: Task { await showProjects() }
        case .examples: Task { await showExamples() }
        case .artifacts: Task { await showArtifacts() }
        #if os(iOS)
        // On a narrow screen it is a drawer.
        case .list: asked = act
        #else
        case .list: showsProjects.toggle()
        #endif
        case .settings: showsSettings = true
        case .undo: Task { await document?.undo() }
        case .redo: Task { await document?.redo() }
        case .parameters: toggle(.parameters)
        case .parts: toggle(.parts)
        case .catalogue:
            // It lies over the parts, where what is added is seen.
            if panel != .parts || isAtSessions { toggle(.parts) }
            showsCatalogue = true
        case .conversation: toggle(.conversation)
        case .history: toggle(.history)
        case .checks: document?.checks.open()
        case .bench: toggle(.bench)
        case .room: isInRoom.toggle()
        case .whole: document?.showWhole()
        case .lines: showsLines.toggle()
        case .grid: showsGrid.toggle()
        case .gravity:
            // The conversation covers the model.
            if panel == .conversation { panel = nil }
            document?.turnOnGravity()
        case .check: check(nil)
        case .projectSettings: projectInSettings = document?.about
        case .talk: conversation.press()
        case .stop: agent.stop()
        #if os(iOS)
        case .findProject:
            asked = act
            Task { await showProjects() }
        #else
        case .findProject: asked = act
        #endif
        // The screen that has the words, the pictures or the view takes these.
        case .fit, .rename, .share, .resetParameters, .write, .photos, .files, .dictate, .model, .kernel, .team: asked = act
        }
    }

    /// Answers one of the questions that the project has about its model. Without one it is the last that was asked, or the first.
    func check(_ study: ProjectStudy.ID?) {
        guard case .offered = actStands(act: .check, facts: actFacts) else { return }
        // The conversation covers the model.
        if panel == .conversation { panel = nil }
        document?.check.ask(study)
    }

    /// What is on or off, for a tick in a menu.
    func isOn(_ act: Act) -> Bool? {
        switch act {
        case .lines: showsLines
        case .grid: showsGrid
        case .list: isListShown
        case .parameters: panel == .parameters
        case .parts: panel == .parts
        case .conversation: panel == .conversation
        case .history: panel == .history
        case .bench: panel == .bench
        case .room: isInRoom
        default: nil
        }
    }
}

extension Act {
    var title: String { actTitle(act: self) }

    var keys: KeyboardShortcut? {
        guard let shortcut = actShortcut(act: self) else { return nil }
        var held: EventModifiers = .command
        if shortcut.shift { held.insert(.shift) }
        if shortcut.option { held.insert(.option) }
        return KeyboardShortcut(KeyEquivalent(Character(UnicodeScalar(shortcut.key))), modifiers: held)
    }
}

/// One entry in a menu, with its key and its tick.
struct ActItem: View {
    let act: Act
    let app: AppModel

    var body: some View {
        let stands = actStands(act: act, facts: app.actFacts)
        if stands != .absent {
            Group {
                if let isOn = app.isOn(act) {
                    Toggle(act.title, isOn: Binding(get: { isOn }, set: { _ in app.perform(act) }))
                } else {
                    Button(act.title) { app.perform(act) }
                }
            }
            .keyboardShortcut(act.keys)
            .disabled(stands != .offered)
        }
    }
}

/// The entries of one menu, in the core's order.
struct ActItems: View {
    let menu: ActMenu
    var without: [Act] = []
    let app: AppModel

    var body: some View {
        ForEach(acts().filter { actMenu(act: $0) == menu && !without.contains($0) }, id: \.self) { ActItem(act: $0, app: app) }
    }
}

/// What a tooltip says: the name and the key.
func tip(_ act: Act) -> String {
    guard let shortcut = actShortcut(act: act) else { return act.title }
    let key = Character(UnicodeScalar(shortcut.key)).uppercased()
    return "\(act.title) (\(shortcut.option ? "⌥" : "")\(shortcut.shift ? "⇧" : "")⌘\(key))"
}
