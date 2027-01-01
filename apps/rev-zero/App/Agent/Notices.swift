import Foundation
import Observation
import os
import RevZeroCore
import UserNotifications
#if os(iOS)
import UIKit
#endif

/// Tells the person outside the app that the work in a project has ended, stands still or waits for their answer. The core
/// says when (`notice_step`): only while they are away, once, and a question before everything else.
///
/// The notices are made on this device and go nowhere else. The system lets an app show quiet ones without asking first, in
/// its Notification Center. The person can have them on the Lock Screen too, in the settings.
@Observable
final class Notices {
    /// What one says.
    nonisolated struct Words: Sendable {
        /// The project.
        var title: String
        /// The thread it is about, with its one number, if it is not the project's own conversation.
        var session: (number: UInt32, title: String)?
        var text: String
    }

    /// How far the system lets them be seen.
    nonisolated enum Reach: Sendable { case unknown, quiet, full, none }

    var isOn = UserDefaults.standard.object(forKey: "notices") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(isOn, forKey: "notices")
            if !isOn { returned() }
        }
    }
    private(set) var reach = Reach.unknown
    /// Those that are shown, by their project.
    @ObservationIgnored private(set) var shown: [UUID: (state: NoticeState, words: Words)] = [:]
    /// Since when the person is away. `nil` while they are here.
    @ObservationIgnored private(set) var leftAt: Date?
    @ObservationIgnored private var isPrepared = false
    @ObservationIgnored private var doing: Task<Void, Never>?
    /// The system keeps no hold on it.
    @ObservationIgnored private let taps = NoticeTaps()
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "notices")

    /// Before the app has started, or a tap that started it would be lost.
    init(onTap: @escaping (_ project: UUID, _ session: UInt32?) -> Void) {
        taps.onTap = onTap
        UNUserNotificationCenter.current().delegate = taps
    }

    // MARK: - What happens

    func left() { leftAt = .now }

    func returned() {
        leftAt = nil
        for project in Array(shown.keys) { step(project, .returned) }
        // Those of an app that was closed since.
        inTurn { UNUserNotificationCenter.current().removeAllDeliveredNotifications() }
    }

    /// Somebody works on a project. The first time the system is told that there will be notices, which asks the person nothing.
    /// `thread` is the number of the one that does, and 0 the project's own conversation.
    func goesOn(_ project: UUID, _ thread: UInt32 = 0) {
        step(project, .goesOn(about: thread))
        guard isOn, !isPrepared, leftAt == nil else { return }
        isPrepared = true
        Task { await ask([.alert, .sound, .provisional]) }
    }

    func news(_ notice: Notice, of project: UUID, _ words: Words) {
        guard isOn else { return }
        step(project, .news(notice: notice, about: words.session?.number ?? 0), words)
    }

    /// Whether what is shown of a project is about one of its threads.
    func isAboutThread(in project: UUID) -> Bool { (shown[project]?.state.about ?? 0) != 0 }

    private func step(_ project: UUID, _ event: NoticeEvent, _ words: Words? = nil) {
        let before = shown[project]
        let step = noticeStep(state: before?.state ?? noticeInitial(isAway: leftAt != nil), event: event)
        if let words = words ?? before?.words, step.next.shown != nil { shown[project] = (step.next, words) } else { shown[project] = nil }
        switch step.effect {
        case .nothing: break
        case .takeBack: inTurn { Self.takeBack(project) }
        case .show(let notice):
            guard let words else { return }
            inTurn { [log] in
                do { try await Self.show(notice, words, of: project) } catch { log.notice("A notice was not shown: \(error, privacy: .public)") }
            }
        }
    }

    /// One after the other, or a notice could come after it was taken back. The app is not suspended before it is done.
    private func inTurn(_ work: @escaping @MainActor () async -> Void) {
        #if os(iOS)
        let hold = UIApplication.shared.beginBackgroundTask()
        #endif
        doing = Task { [doing] in
            await doing?.value
            await work()
            #if os(iOS)
            UIApplication.shared.endBackgroundTask(hold)
            #endif
        }
    }

    // MARK: - The system

    private static func takeBack(_ project: UUID) {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [project.uuidString])
    }

    /// Under the project's name, so that a new one takes the place of the one before.
    @concurrent private nonisolated static func show(_ notice: Notice, _ words: Words, of project: UUID) async throws {
        let content = UNMutableNotificationContent()
        content.title = words.title
        content.subtitle = [words.session?.title, notice.heading].compactMap(\.self).joined(separator: " · ")
        content.body = words.text
        content.threadIdentifier = project.uuidString
        // What is done can wait.
        content.sound = notice == .done ? nil : .default
        if let session = words.session { content.userInfo = [NoticeTaps.session: Int(session.number)] }
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: project.uuidString, content: content, trigger: nil))
    }

    /// Also on the Lock Screen and with a sound. The system asks the person, once.
    func askForMore() async { await ask([.alert, .sound]) }

    private func ask(_ options: UNAuthorizationOptions) async {
        await Self.request(options)
        await look()
    }

    /// What the person allows can change while the app is away.
    func look() async { reach = await Self.allowed() }

    @concurrent private nonisolated static func request(_ options: UNAuthorizationOptions) async {
        // A refusal is seen in what is allowed.
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: options)
    }

    @concurrent private nonisolated static func allowed() async -> Reach {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .ephemeral: .full
        case .provisional: .quiet
        case .denied: .none
        case .notDetermined: .unknown
        @unknown default: .unknown
        }
    }
}

private nonisolated extension Notice {
    var heading: String {
        switch self {
        case .done: "Finished"
        case .stopped: "Failed"
        case .asks: "Needs you"
        }
    }
}

/// Hears of a tap on a notice. The system calls it on the main thread.
private final class NoticeTaps: NSObject, UNUserNotificationCenterDelegate {
    nonisolated static let session = "session"
    var onTap: ((UUID, UInt32?) -> Void)?

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let content = response.notification.request
        if let project = UUID(uuidString: content.identifier) {
            let session = (content.content.userInfo[Self.session] as? Int).flatMap { UInt32(exactly: $0) }
            Task { @MainActor [weak self] in self?.onTap?(project, session) }
        }
        done()
    }
}

extension AppModel {
    /// The work of a project has come to rest, or stands still. What a thread needs or failed at is told by itself.
    func tellOfRest(_ session: AgentSession) {
        guard let leftAt = notices.leftAt, !session.isAtWork, let document = session.document else { return }
        let project = document.about
        func tell(_ notice: Notice, _ text: String) { notices.news(notice, of: project.id, .init(title: project.name, text: Self.short(text))) }
        if let problem = session.problem { return tell(.stopped, problem) }
        func last(_ chat: [ChatEntry]) -> ChatEntry? { chat.last { $0.role != .person && $0.modelLine == nil } }
        // Whoever spoke last, and not what the person has read before they left.
        let said = ([last(project.chat)] + (session.team?.threads ?? []).map { last($0.chat) }).compactMap(\.self)
        guard !notices.isAboutThread(in: project.id), let entry = said.max(by: { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }),
              let at = entry.at, at > leftAt, entry.asks == nil, session.team?.counted ?? 0 == 0
        else { return }
        // A question of the assistant's own stands in the project's conversation.
        tell(entry.question?.isOpen == true ? .asks : .done, entry.text)
    }

    /// A thread stands in another way than before. The core says whether the person is told (`status_notice`).
    func tell(of member: TeamMember, _ standing: ThreadStands, _ line: String, in project: Project) {
        guard let notice = statusNotice(isThread: member.role == .thread, standing: standing) else { return }
        notices.news(notice, of: project.id, .init(title: project.name, session: (member.number, member.title), text: Self.short(line)))
    }

    private static func short(_ text: String) -> String {
        let plain = formulasPlain(words: text.withoutSessionLinks).replacing(/[*`#]/, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        return plain.count > 240 ? plain.prefix(240) + " …" : plain
    }

    /// The person tapped a notice: its project opens, at the session or the answer it was about.
    func open(fromNotice id: UUID, session number: UInt32?) async {
        // The tap may have started the app.
        for _ in 0..<200 where !isLoaded { try? await Task.sleep(for: .milliseconds(50)) }
        guard let project = project(id) else { return }
        (showsSettings, projectInSettings, drawer, isInRoom) = (false, nil, nil, false)
        if document?.id != id {
            do { try await open(project) } catch {
                problem = message(for: error)
                return
            }
        }
        guard document?.id == id else { return }
        if let number, let session = agent.team?.session(numbered: number) { open(session) } else {
            closeSessions()
            showReply()
        }
    }
}
