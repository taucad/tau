import Foundation
import Observation
import os
import RevZeroCore

/// Opens a model from one of the person's repositories as a project, and sends what they changed back.
///
/// Everything goes between this device and github.com. What is sent is made in the core from the repository's own
/// folders, so what the project does not use stays as it is, and `sendStep` says when a branch may be moved.
@Observable
final class GitHubProjects {
    /// A repository with more than one model, of which the person picks.
    struct Choice: Identifiable {
        var repository: GitHub.Repository
        var main: Branch
        var models: [RepositoryModel]
        var id: Int { repository.id }
    }

    /// The repository that is being read.
    private(set) var opening: GitHub.Repository.ID?
    var choice: Choice?
    private(set) var problem: String?

    /// The project whose changes are on their way.
    private(set) var sending: UUID?
    /// How sending each project went last, in words.
    private(set) var outcomes: [UUID: String] = [:]

    @ObservationIgnored private var leases: [Lease: (token: String, ends: Date)] = [:]
    @ObservationIgnored private let gitHub: GitHub
    @ObservationIgnored private let account: Account
    /// What signs for a GitHub account, or nothing where signing is off.
    @ObservationIgnored var signer: @MainActor (GitHub.Connection.ID) async -> GitHubKeys.Signer? = { _ in nil }
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "github")

    private struct Lease: Hashable {
        var connection: String
        var repository: Int
        var operation: String
    }

    init(gitHub: GitHub, account: Account) { (self.gitHub, self.account) = (gitHub, account) }

    // MARK: - Opening

    /// Look for models in a repository. The only one opens at once.
    func open(_ repository: GitHub.Repository, in app: AppModel) async {
        await work(on: repository) {
            let place = self.place(of: repository)
            let found = try await Self.look(in: place)
            guard found.models.count != 1, !found.models.isEmpty else {
                guard let model = found.models.first else { throw GitHubProjectError.noModels }
                return try await self.open(model, of: repository, at: found.main, in: app)
            }
            self.choice = Choice(repository: repository, main: found.main, models: found.models)
        }
    }

    /// Open one of the models that were found.
    func open(_ model: RepositoryModel, from choice: Choice, in app: AppModel) async {
        await work(on: choice.repository) {
            try await self.open(model, of: choice.repository, at: choice.main, in: app)
        }
    }

    private func work(on repository: GitHub.Repository, _ body: () async throws -> Void) async {
        guard opening == nil else { return }
        opening = repository.id
        defer { opening = nil }
        problem = nil
        do { try await body() } catch {
            log.notice("A repository was not opened: \(error, privacy: .public)")
            problem = Self.words(for: error)
        }
    }

    private func open(_ model: RepositoryModel, of repository: GitHub.Repository, at main: Branch, in app: AppModel) async throws {
        // It is here already, with whatever was changed in it.
        if let known = app.projects.first(where: { $0.source?.repository == repository.id && $0.source?.folder == model.folder && $0.source?.picked == model.entry }) {
            leave(app)
            return try await app.open(known)
        }
        let opened = try await Self.read(model, at: main.version, from: place(of: repository))
        var project = Project(name: opened.start.name ?? model.title(in: repository.name))
        project.start = opened.entry
        project.overrides = opened.start.overrides
        let person = gitHub.connections.first { $0.id == repository.connection }
        project.source = GitHubSource(
            repository: repository.id, owner: repository.owner, name: repository.name, connection: repository.connection,
            login: person?.login ?? "", subject: person?.subject, canChange: repository.offer == .change,
            folder: model.folder, picked: model.entry, entry: opened.entry, version: main.version,
            main: GitHubSource.Stand(name: main.name, version: main.version)
        )
        leave(app)
        try await app.open(LinkedProject(project: project, files: opened.files))
    }

    private func leave(_ app: AppModel) {
        choice = nil
        app.showsSettings = false
    }

    @concurrent private nonisolated static func look(in place: GitHubVersion) async throws -> (main: Branch, models: [RepositoryModel]) {
        guard let main = try readBranches(answer: try await place.answer(to: branchesRequest(also: nil))).main else { throw GitHubProjectError.empty }
        return (main, try findModels(version: main.version, answer: try await place.answer(to: try foldersRequest(version: main.version))))
    }

    private nonisolated struct Opened: Sendable {
        var start: VersionStart
        var entry: String
        var files: [ProjectFile]
    }

    @concurrent private nonisolated static func read(_ model: RepositoryModel, at version: String, from place: GitHubVersion) async throws -> Opened {
        let reader = try await place.read(version, folder: model.folder)
        if let finding = reader.tree()?.findings.first { throw GitHubProjectError.obstructed(finding) }
        let start = try reader.start(picked: model.entry)
        guard let entry = start.entry else { throw GitHubProjectError.noModels }
        return Opened(start: start, entry: entry, files: try reader.files())
    }

    // MARK: - Sending

    /// Send what changed in a project to its repository.
    func send(_ id: UUID, in app: AppModel) async {
        guard sending == nil, var source = app.project(id)?.source else { return }
        sending = id
        defer { sending = nil }
        outcomes[id] = nil
        do {
            if app.document?.id == id { await app.document?.saveNow() }
            for session in app.behind where session.document?.id == id { await session.document?.saveNow() }
            guard let project = app.filed(id) else { return }
            let changed = ChangedProject(
                name: project.name, files: try await app.store.files(of: project), entry: project.start,
                isEntryNew: project.start != source.entry, overrides: project.overrides
            )
            outcomes[id] = try await send(changed, to: &source) { source in await app.note(id) { $0.source = source } }
        } catch {
            log.notice("Changes were not sent: \(error, privacy: .public)")
            outcomes[id] = Self.words(for: error)
        }
    }

    /// Returns what to say about it. `keep` writes down where things stand before and after each try.
    private func send(_ project: ChangedProject, to source: inout GitHubSource, keep: (GitHubSource) async -> Void) async throws -> String {
        let token: GitHubVersion.Token = { [source] in try await self.token(for: source.repository, by: source.connection, operation: "write") }
        // By its number, because it may have another name by now.
        let place = try await GitHubVersion.find("\(source.repository)", token: token)
        var hasArrived = false
        let connection = source.connection
        async let mark = signer(connection)
        for _ in 0..<4 {
            let branches = try readBranches(answer: try await place.answer(to: branchesRequest(also: source.main.name)))
            let isShared = source.sendsToMain == true
            let names = branches.others.map(\.name)
            let attempt = source.attempt.flatMap { ($0.name == source.main.name) == isShared ? $0 : nil }
            let known = isShared ? source.main : source.own
            let name = known?.name ?? attempt?.name ?? ownBranch(project: project.name, taken: names)
            let tip = branches.others.first { $0.name == name }?.version
            let step = sendStep(branch: BranchFacts(
                isThere: tip != nil, isShared: isShared, isKnown: known != nil,
                isUnmoved: tip != nil && tip == known?.version, isAttempt: tip != nil && tip == attempt?.version
            ))
            switch step {
            case .changed: throw GitHubProjectError.changed(name)
            case .gone: throw GitHubProjectError.gone(name)
            case .rename:
                (source.own, source.attempt) = (nil, nil)
                continue
            case .arrived:
                source.settle(name, at: tip ?? source.version)
                await keep(source)
                hasArrived = true
                continue
            case .create, .move: break
            }

            let change = try await Self.make(project, from: source, at: place, signer: await mark)
            let version = change?.version ?? source.version
            // The branch may still lack what went to the other one before.
            guard change != nil || (tip != nil && tip != version) else { return hasArrived ? source.sentWords(name) : "The repository has all of it already." }
            source.attempt = GitHubSource.Stand(name: name, version: version)
            await keep(source)
            let request = try pushRequest(branch: name, from: tip, to: version, change: change?.pack)
            switch try readPush(answer: try await place.answer(to: request, from: "git-receive-pack")) {
            case .moved:
                source.settle(name, at: version)
                source.entry = project.entry
                await keep(source)
                return source.sentWords(name)
            // Look again at what is there now.
            case .late: continue
            case .refused(let reason): throw GitHubProjectError.refused(reason)
            }
        }
        throw GitHubProjectError.unsettled
    }

    @concurrent private nonisolated static func make(_ project: ChangedProject, from source: GitHubSource, at place: GitHubVersion, signer: GitHubKeys.Signer?) async throws -> PreparedChange? {
        let maker = try ChangeMaker(version: source.version, folder: source.folder)
        while let request = maker.request() {
            try maker.receive(answer: try await place.answer(to: request))
        }
        let author = ChangeAuthor(
            name: signer?.name ?? source.login, mail: signer?.mail ?? source.mail, time: UInt64(max(0, Date.now.timeIntervalSince1970)), zone: Int16(clamping: TimeZone.current.secondsFromGMT() / 60)
        )
        guard let change = try maker.make(project: project, author: author, message: "Change \(project.name)\n\nSent from Rev0.\n") else { return nil }
        let content = change.content()
        // Sending never waits on the signature: without one GitHub only shows no mark.
        return try change.finish(content: (try? signer?.sign(content)) ?? content)
    }

    // MARK: - Access

    private func place(of repository: GitHub.Repository) -> GitHubVersion {
        GitHubVersion(address: GitHubVersion.Address(owner: repository.owner, name: repository.name)) {
            try await self.token(for: repository.id, by: repository.connection, operation: "read")
        }
    }

    /// What each of the person's accounts has to open a repository with, to try one after the other.
    func ways(into repository: String) async -> [GitHubVersion.Token] {
        guard let number = Int(repository), let connections = try? await account.answer(to: "v1/github/connections").array else { return [] }
        return connections.compactMap { $0["id"]?.string }.map { connection -> GitHubVersion.Token in
            { try await self.token(for: number, by: connection, operation: "read") }
        }
    }

    /// Opens this one repository, for a few hours at most. It is never written down.
    private func token(for repository: Int, by connection: String, operation: String) async throws -> String? {
        let lease = Lease(connection: connection, repository: repository, operation: operation)
        if let known = leases[lease], known.ends > .now.addingTimeInterval(300) { return known.token }
        let path = "v1/github/connections/\(connection)"
        let wish: JSONValue = ["repositoryId": .number(Double(repository)), "operation": .string(operation)]
        let answer: JSONValue
        do {
            answer = try await account.answer(to: "\(path)/token", sending: wish)
        } catch AccountError.failed("GITHUB_REPOSITORY_WRITE_DISABLED") {
            // Tau asks for this once for each repository. Whoever presses Send means it.
            _ = try await account.answer(to: "\(path)/repositories/\(repository)/write", sending: ["enabled": true])
            answer = try await account.answer(to: "\(path)/token", sending: wish)
        }
        guard let token = answer["accessToken"]?.string else { return nil }
        leases[lease] = (token, answer["expiresAt"]?.string.flatMap { try? Date($0, strategy: .iso8601) } ?? .now)
        return token
    }

    /// Whoever signs out takes their access with them.
    func forget() { (leases, choice, problem, outcomes) = ([:], nil, nil, [:]) }

    // MARK: - Words

    private nonisolated static func words(for error: any Error) -> String {
        switch error {
        case VersionError.Missing, LinkError.missing: "GitHub does not have this version any more, or Tau may not see the repository."
        case VersionError.Damaged: "What arrived from GitHub was damaged. Try again."
        case VersionError.TooLarge: "This repository is too large to open here."
        case VersionError.NoFolder: "The project’s folder is not in the repository any more."
        case VersionError.Obstructed: "The repository holds something here that Rev0 cannot keep as it is, so nothing was changed."
        case LinkError.busy: "GitHub has had too many requests. Try again in a few minutes."
        case LinkError.unreachable, is URLError: "GitHub could not be reached. Try again."
        case AccountError.failed: GitHub.words(for: error)
        default: message(for: error)
        }
    }
}

/// Where a project came from on GitHub, and where its changes go.
nonisolated struct GitHubSource: Codable, Hashable, Sendable {
    /// A branch, and the last version of it that the project's own work contains.
    struct Stand: Codable, Hashable, Sendable {
        var name: String
        var version: String
    }

    /// GitHub's number for it, which stays when it is renamed.
    var repository: Int
    var owner: String
    var name: String
    var connection: String
    /// The GitHub account that sends, as GitHub calls it and by its number.
    var login: String
    var subject: Int?
    var canChange: Bool
    /// The project's folder in the repository. Empty for the repository's own.
    var folder: String
    /// The file the person picked to start in, where the folder does not say.
    var picked: String?
    /// The file the model starts in, as the repository has it.
    var entry: String
    /// What the next change is made from: the version that was opened, or the last one that was sent.
    var version: String
    var main: Stand
    /// Rev0's own branch, once there is one.
    var own: Stand?
    /// Changes go straight into the main branch. Missing means no.
    var sendsToMain: Bool?
    /// What was being sent, until GitHub says that it has it.
    var attempt: Stand?

    /// GitHub's own address for the account, which shows nothing private.
    var mail: String { gitHubMail(of: login, subject: subject) }

    /// The page of what was sent last to Rev0's own branch.
    var page: URL? {
        own.flatMap { own in
            URL(string: "https://github.com")?.appending(components: owner, name, "tree").appending(path: own.name)
        }
    }

    /// Opens the version that was opened or sent last, for whoever may see the repository. Nothing where the person had
    /// to pick the model, because a link names a folder and not a file in it.
    var link: URL? {
        guard picked == nil, let path = versionLinkPath(link: VersionLink(host: .gitHub, repository: "\(repository)", version: version, folder: folder)) else { return nil }
        return URL(string: path, relativeTo: Configuration.web)?.absoluteURL
    }

    mutating func settle(_ branch: String, at version: String) {
        self.version = version
        attempt = nil
        if branch == main.name { main.version = version } else { own = Stand(name: branch, version: version) }
    }

    func sentWords(_ branch: String) -> String { "Sent to \(branch)." }
}

nonisolated extension RepositoryModel {
    /// What to call it: its file, or its folder where that says where it starts.
    func title(in repository: String) -> String {
        entry ?? folder.split(separator: "/").last.map(String.init) ?? repository
    }
}

nonisolated enum GitHubProjectError: LocalizedError {
    case empty, noModels, obstructed(VersionFinding), changed(String), gone(String), refused(String), unsettled

    var errorDescription: String? {
        switch self {
        case .empty: "There is nothing in this repository yet."
        case .noModels: "Rev0 found no model here that it can open."
        case .changed(let branch): "Somebody else changed \(branch) meanwhile, so nothing was sent. You can send to a branch of the project’s own instead."
        case .gone(let branch): "The branch \(branch) is not there any more, so nothing was sent."
        case .refused(let reason): "GitHub did not take the changes: \(reason)"
        case .unsettled: "The repository kept changing while this was sent. Try again."
        case .obstructed(let finding):
            switch finding.obstacle {
            case .otherRepository: "“\(finding.path)” belongs to another repository, and Rev0 could not keep it as it is. Nothing was changed."
            case .pointer: "“\(finding.path)” only points at another file, and Rev0 could not keep it as it is. Nothing was changed."
            case .largeFile: "“\(finding.path)” is kept outside the repository, where Rev0 cannot read it yet."
            case .name: "“\(finding.path)” has a name that cannot be used on this device."
            case .sameName: "Two files have the name “\(finding.path)” but for capital letters, which this device cannot keep apart."
            case .tooMany: "There are too many files in this model’s folder to open here."
            }
        }
    }
}
