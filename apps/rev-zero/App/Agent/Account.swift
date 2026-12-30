import AuthenticationServices
import CryptoKit
import Foundation
import Observation
import os
import RevZeroCore
#if os(iOS)
import UIKit
#endif

nonisolated struct Tokens: Codable, Sendable {
    var access: String
    var refresh: String
    var expiresAt: Date
}

nonisolated enum AccountError: LocalizedError {
    case signedOut
    case refused(String)
    case unreachable
    /// Tau answered with a refusal, under this name.
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .signedOut: "Sign in to ask Tau’s models, or pick a model on this device."
        case .refused(let reason): reason
        case .unreachable, .failed: "Tau could not be reached. Check your connection and try again."
        }
    }
}

/// Sign-in with a Tau account, through the browser sheet, and custody of the resulting tokens.
///
/// A refresh token works once. When to send it and what a late answer may do is decided by
/// `sessionStep`, which is proved in `core/proofs`; this class only performs the effects.
@Observable
final class Account {
    private(set) var name: String?
    private(set) var email: String?
    /// Tau's own name for the account.
    private(set) var id: String?
    private(set) var isSigningIn = false
    private var state: SessionState

    @ObservationIgnored private var tokens: Tokens?
    @ObservationIgnored private var refreshing: Task<Void, Never>?
    /// Whether the Keychain has the newest sign-in (`keep_step`).
    @ObservationIgnored private var keeping = keepInitial()
    @ObservationIgnored private var keepingAgain: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "account")
    /// The sheet closes if nobody holds these.
    @ObservationIgnored private var browser: (session: ASWebAuthenticationSession, window: PresentationWindow)?

    var isSignedIn: Bool { state.signedIn }

    /// Someone signed in to the other service is signed out here, and signed in again if the app moves back.
    private static let nameKey = TauService.current.key("accountName")
    private static let emailKey = TauService.current.key("accountEmail")
    private static let idKey = TauService.current.key("accountId")
    private static let client = "rev0"
    /// Only the sign-in sheet this app opened can receive an address with this scheme.
    private static let scheme = "com.taucad.revzero"
    private static let redirect = "\(scheme):/signed-in"
    private static let scopes = "openid profile email offline_access"

    init() {
        let stored = Keychain.read()
        tokens = stored
        state = SessionState(epoch: 0, signedIn: stored != nil, refreshing: false)
        name = UserDefaults.standard.string(forKey: Self.nameKey)
        email = UserDefaults.standard.string(forKey: Self.emailKey)
        id = UserDefaults.standard.string(forKey: Self.idKey)
    }

    /// For the round button that stands for the person.
    var initials: String? {
        guard isSignedIn, let name else { return nil }
        let letters = name.split(separator: " ").prefix(2).compactMap(\.first)
        return letters.isEmpty ? nil : String(letters).uppercased()
    }

    // MARK: - Tokens

    /// An access token good for at least another minute.
    func accessToken() async throws -> String {
        for _ in 0..<2 {
            guard state.signedIn, let tokens else { throw AccountError.signedOut }
            if tokens.expiresAt.timeIntervalSinceNow > 60 { return tokens.access }
            // Everyone who needs a token waits for the same exchange.
            step(.tokenNeeded)
            await refreshing?.value
        }
        throw state.signedIn ? AccountError.unreachable : AccountError.signedOut
    }

    /// The API refused this token before its time; ask for a new one next time.
    func reject(_ access: String) {
        if tokens?.access == access { tokens?.expiresAt = .distantPast }
    }

    private func step(_ event: SessionEvent, arrived: Tokens? = nil) {
        let result = sessionStep(state: state, event: event)
        state = result.next
        switch result.effect {
        case .none: break
        case .store:
            tokens = arrived
            if let arrived { keep(arrived) }
        case .erase:
            tokens = nil
            _ = keepAfter(.gone)
            name = nil
            email = nil
            id = nil
            Keychain.erase()
            UserDefaults.standard.removeObject(forKey: Self.nameKey)
            UserDefaults.standard.removeObject(forKey: Self.emailKey)
            UserDefaults.standard.removeObject(forKey: Self.idKey)
        case .refresh(let epoch):
            guard let token = tokens?.refresh else { return step(.signedOut) }
            refreshing = Task { await refresh(token, epoch: epoch) }
        }
    }

    /// The Keychain gets the sign-in, now or later. Each has its own refresh token and ends the one before, so one that is not
    /// kept would sign the person out with the next start.
    private func keep(_ arrived: Tokens) {
        var event = KeepEvent.asked
        while true {
            switch keepAfter(event) {
            case .letGo: return
            case .write:
                do {
                    // The newest there is by now.
                    try Keychain.write(tokens ?? arrived)
                    event = .written
                } catch {
                    log.error("The sign-in was not kept yet: \(error, privacy: .public)")
                    event = .refused
                }
            case .wait(let seconds):
                keepingAgain = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                    self?.keepAgain()
                }
                return
            }
        }
    }

    private func keepAgain() { if keeping.owed, let tokens { keep(tokens) } }

    private func keepAfter(_ event: KeepEvent) -> KeepEffect {
        let step = keepStep(state: keeping, event: event)
        keeping = step.next
        keepingAgain?.cancel()
        return step.effect
    }

    private func refresh(_ token: String, epoch: UInt64) async {
        do {
            let fresh = try await exchange(["grant_type": "refresh_token", "refresh_token": token, "client_id": Self.client])
            step(.refreshEnded(epoch: epoch, outcome: .renewed), arrived: fresh)
        } catch AccountError.refused {
            step(.refreshEnded(epoch: epoch, outcome: .refused))
        } catch {
            log.notice("Refresh did not finish: \(error, privacy: .public)")
            step(.refreshEnded(epoch: epoch, outcome: .unreachable))
        }
    }

    // MARK: - Signing in and out

    func signIn() async throws {
        guard !isSigningIn else { return }
        isSigningIn = true
        defer { isSigningIn = false }

        let verifier = Self.random()
        let state = Self.random()
        let query = [
            "response_type": "code", "client_id": Self.client, "redirect_uri": Self.redirect, "scope": Self.scopes,
            "state": state, "code_challenge_method": "S256", "prompt": "consent",
            "code_challenge": Data(SHA256.hash(data: Data(verifier.utf8))).base64URL,
        ]
        let page = Configuration.api.appending(path: "v1/auth/oauth2/authorize")
            .appending(queryItems: query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) })

        let callback = try await browse(to: page)
        let answer = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { answer.first { $0.name == name }?.value }
        let code = value("code") ?? ""
        switch signInAnswer(isOurs: value("state") == state, hasCode: !code.isEmpty, hasError: value("error") != nil) {
        case .exchange: break
        case .foreign: throw AccountError.refused("That sign-in answer was not for this app. Try again.")
        case .declined: throw AccountError.refused(value("error_description") ?? "Sign-in was not completed.")
        }

        let fresh = try await exchange([
            "grant_type": "authorization_code", "code": code, "code_verifier": verifier,
            "redirect_uri": Self.redirect, "client_id": Self.client,
        ])
        step(.signedIn, arrived: fresh)
        await loadName()
    }

    func signOut() async {
        let token = tokens?.refresh
        step(.signedOut)
        guard let token else { return }
        // Best effort: the phone has already forgotten the token.
        _ = try? await URLSession.shared.data(for: Self.form("v1/auth/oauth2/revoke", ["token": token, "client_id": Self.client]))
    }

    /// Show a page that ends by coming back to this app, and hand over the address it came back with.
    func browse(to page: URL) async throws -> URL {
        #if os(iOS)
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.keyWindow
        #else
        let window = NSApp.keyWindow ?? NSApp.mainWindow
        #endif
        guard let window else {
            throw AccountError.refused("The sign-in page could not be shown.")
        }
        let presenter = PresentationWindow(window)
        defer { browser = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: page, callback: .customScheme(Self.scheme)) { @Sendable url, error in
                if let url { continuation.resume(returning: url) } else { continuation.resume(throwing: error ?? AccountError.unreachable) }
            }
            session.presentationContextProvider = presenter
            browser = (session, presenter)
            if !session.start() { continuation.resume(throwing: AccountError.refused("The sign-in page could not be shown.")) }
        }
    }

    func loadName() async {
        do {
            let user = try await answer(to: "v1/account/session")["user"]
            // Someone may have signed out while it was on its way.
            guard isSignedIn, let user else { return }
            id = user["id"]?.string
            email = user["email"]?.string
            name = user["name"]?.string ?? email
            UserDefaults.standard.set(name, forKey: Self.nameKey)
            UserDefaults.standard.set(email, forKey: Self.emailKey)
            UserDefaults.standard.set(id, forKey: Self.idKey)
        } catch {
            log.notice("Account name not loaded: \(error, privacy: .public)")
        }
    }

    // MARK: - Wire

    private nonisolated struct TokenAnswer: Decodable {
        var access_token: String
        var refresh_token: String
        var expires_in: Double
    }

    private func exchange(_ fields: [String: String]) async throws -> Tokens {
        let (data, response) = try await URLSession.shared.data(for: Self.form("v1/auth/oauth2/token", fields))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        switch status {
        case 200:
            let answer = try JSONDecoder().decode(TokenAnswer.self, from: data)
            return Tokens(access: answer.access_token, refresh: answer.refresh_token, expiresAt: .now.addingTimeInterval(answer.expires_in))
        case 400, 401: throw AccountError.refused("Your sign-in has ended. Sign in again.")
        default: throw AccountError.unreachable
        }
    }

    /// Ask Tau for something of this account's, or send it something.
    func answer(to path: String, _ query: [String: String] = [:], sending body: JSONValue? = nil, method: String? = nil) async throws -> JSONValue {
        #if DEBUG
        if let scripted = Demo.answer(to: path, query) { return scripted }
        #endif
        let address = Configuration.api.appending(path: path)
        let items = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        var request = URLRequest(url: items.isEmpty ? address : address.appending(queryItems: items))
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        if let method { request.httpMethod = method }
        // One retry, for an access token that ended early.
        for attempt in 0..<2 {
            let token = try await accessToken()
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 204 { return .null }
            if (200..<300).contains(status) { return try JSONDecoder().decode(JSONValue.self, from: data) }
            // GitHub's own sign-in can end too. That says nothing about this token.
            if let refusal = (try? JSONDecoder().decode(JSONValue.self, from: data))?["code"]?.string, refusal.hasPrefix("GITHUB_") {
                throw AccountError.failed(refusal)
            }
            guard status == 401, attempt == 0 else { throw AccountError.unreachable }
            reject(token)
        }
        throw AccountError.unreachable
    }

    private static func form(_ path: String, _ fields: [String: String]) -> URLRequest {
        var request = URLRequest(url: Configuration.api.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        // Everything outside the unreserved set is escaped: `+` and `&` mean something in a form.
        let safe = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        request.httpBody = Data(fields.sorted { $0.key < $1.key }.map { key, value in
            "\(key)=\(value.addingPercentEncoding(withAllowedCharacters: safe) ?? "")"
        }.joined(separator: "&").utf8)
        return request
    }

    private static func random() -> String {
        Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }).base64URL
    }
}

/// Tau's books, asked for here and read by the core (`books.rs`). Every amount is in atoms, as Tau counts.
extension Account {
    /// Of the whole account in the last 30 days.
    func usage() async throws -> Usage {
        async let spent = text(at: "v1/billing/usage", ["range": "last_30_days", "timezone": TimeZone.current.identifier])
        async let credits = text(at: "v1/billing/credits", ["pageSize": "1"])
        async let rights = text(at: "v1/billing/entitlements")
        return try await readUsage(usage: spent, credits: try? await credits, rights: try? await rights)
    }

    /// Of one project since it began. `onBegun` gets what the first page has: all of the credits, but not yet all tokens.
    func use(of project: UUID, onBegun: (ProjectUse) -> Void) async throws -> ProjectUse {
        let label = projectLabel(id: project.uuidString)
        let reader = UseReader(label: label)
        // Tau goes on from a page only when it is asked the same again.
        var query = ["range": "all_time", "projects": label, "pageSize": "100", "collection": "rows"]
        while true {
            let next = reader.take(page: try await text(at: "v1/billing/usage", query))
            if query["cursor"] == nil { onBegun(reader.sum()) }
            guard let next else { return reader.sum() }
            try Task.checkCancellation()
            query["cursor"] = next
        }
    }

    /// An answer of Tau's as it came, for the core to read.
    func text(at path: String, _ query: [String: String] = [:], sending body: JSONValue? = nil) async throws -> String {
        String(decoding: try JSONEncoder().encode(await answer(to: path, query, sending: body)), as: UTF8.self)
    }
}

nonisolated extension Data {
    var base64URL: String {
        base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
    }
}

private final class PresentationWindow: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let window: ASPresentationAnchor
    init(_ window: ASPresentationAnchor) { self.window = window }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }
}

/// The stored secrets: the sign-in, and the keys of `SigningKeys`. They never leave this device and are unreadable while
/// the phone is locked after a restart.
nonisolated enum Keychain {
    private static var query: [CFString: Any] { query(TauService.current.key("tokens")) }

    private static func query(_ name: String) -> [CFString: Any] {
        // A Mac has an older keychain too, which asks the person for their password.
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.taucad.revzero", kSecAttrAccount: name, kSecUseDataProtectionKeychain: true]
    }

    /// What is kept under a name. Throws when it cannot be read now, which is not the same as there being nothing.
    static func kept(_ name: String) throws -> Data? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query(name).merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 } as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return data
    }

    /// The one before stays until this one is in its place (`secret_write`).
    static func keep(_ data: Data, as name: String) throws { try put(data, query(name)) }

    private static func put(_ data: Data, _ query: [CFString: Any]) throws {
        let new: [CFString: Any] = [kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var wasMissing: Bool?, status = errSecSuccess
        while true {
            switch secretWrite(wasMissing: wasMissing) {
            case .replace:
                status = SecItemUpdate(query as CFDictionary, new as CFDictionary)
                if status == errSecSuccess { return }
                wasMissing = status == errSecItemNotFound
            case .add:
                status = SecItemAdd(query.merging(new) { $1 } as CFDictionary, nil)
                if status == errSecSuccess { return }
                wasMissing = false
            case .giveUp: throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
            }
        }
    }

    static func erase(_ name: String) { SecItemDelete(query(name) as CFDictionary) }

    static func read() -> Tokens? {
        var result: CFTypeRef?
        let search = query.merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 }
        guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Tokens.self, from: data)
    }

    static func write(_ tokens: Tokens) throws { try put(JSONEncoder().encode(tokens), query) }

    static func erase() { SecItemDelete(query as CFDictionary) }
}
