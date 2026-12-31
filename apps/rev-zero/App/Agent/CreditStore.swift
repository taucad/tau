import Foundation
import Observation
import os
import RevZeroCore
import StoreKit

/// Credit for the assistant, sold by Apple and kept by Tau.
///
/// Apple takes the money and gives the app a signed purchase. The app brings it to Tau, which adds the credit, and only
/// then tells Apple that it was delivered. Until then Apple keeps the purchase and offers it again. What to do when is
/// decided by `purchaseStep`, which is proved in `core/proofs`; this class only performs the effects.
@Observable
final class CreditStore {
    struct Pack: Identifiable {
        var id: String
        var credits: Int64
        /// In the person's own money, as Apple writes it.
        var price: String
        /// Missing only in a demonstration.
        var product: Product?
    }

    private(set) var packs: [Pack] = []
    /// What can be spent now. `nil` until Tau has said.
    private(set) var left: Int64?
    /// What a refund took back after it was spent. The next credit settles it.
    private(set) var owed: Int64 = 0
    private(set) var isLoaded = false
    /// The pack that is being bought.
    private(set) var buying: Pack.ID?
    /// Credit that came in since this was last forgotten.
    private(set) var added: Int64?
    /// Something to know that is no failure.
    private(set) var notice: String?
    private(set) var problem: String?
    /// Purchases that were paid for and that Tau has not added yet.
    private(set) var waiting: Set<UInt64> = []
    /// The request that was refused last, until it goes on or is dismissed.
    private(set) var refusal: Refusal?
    /// Tau is being asked because the person wants to know now.
    private(set) var isLooking = false

    /// What has happened since a request was refused for want of credit.
    struct Refusal {
        /// What Tau would have set aside for it.
        var needs: Int64?
        /// Read since. What was there before says nothing, because it was not enough.
        var left: Int64?
        var added: Int64 = 0
        /// A purchase waits for somebody's approval.
        var isAsked = false
    }

    /// How far the credit is that the refused request waits for. The core decides.
    var topUp: TopUp {
        guard let refusal else { return .missing }
        return RevZeroCore.topUp(news: CreditNews(
            needs: refusal.needs, left: refusal.left, wasAdded: refusal.added > 0, isPaid: !sending.isEmpty || !waiting.isEmpty, isAsked: refusal.isAsked
        ))
    }

    /// Every request that Tau is paid for goes through here.
    @ObservationIgnored private(set) lazy var line = PaidRequests { [weak self] in try? await self?.standing() }

    /// Called when there is enough for the refused request.
    @ObservationIgnored var onEnough: () -> Void = {}
    @ObservationIgnored private var refusals = 0
    @ObservationIgnored private var looks: Task<Void, Never>?
    /// On their way to Tau now.
    private var sending: Set<UInt64> = []
    @ObservationIgnored private var states: [UInt64: PurchaseState] = [:]
    @ObservationIgnored private var updates: Task<Void, Never>?
    @ObservationIgnored private let account: Account
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "credit")

    init(account: Account) { self.account = account }

    /// Listen for purchases that end outside the page: approved by a parent, made on another device, or left open when
    /// the app last stopped.
    func start() {
        guard updates == nil else { return }
        updates = Task { [weak self] in
            await self?.offerOpen()
            for await result in Transaction.updates { await self?.offer(result) }
        }
    }

    /// Bring every purchase to Tau that Apple still has open.
    func offerOpen() async {
        guard account.isSignedIn else { return }
        for await result in Transaction.unfinished { await offer(result) }
    }

    /// The app is in front again. The person may have paid somewhere else meanwhile.
    func returned() async {
        if refusal != nil { look() }
        await offerOpen()
    }

    // MARK: - After a refusal

    /// A request was refused for want of credit. From here on Tau is asked now and then whether there is enough.
    func refused(needs: Int64?) {
        refusals += 1
        refusal = Refusal(needs: needs)
        UserDefaults.standard.set(needs.map(Int.init(clamping:)), forKey: Self.neededKey)
        look()
    }

    /// The same for a request that was refused before the app was closed.
    func recallRefusal() {
        refusals += 1
        refusal = Refusal(needs: (UserDefaults.standard.object(forKey: Self.neededKey) as? Int).map(Int64.init))
        look()
    }

    #if DEBUG
    /// As when Apple has taken a payment that Tau has not added, and as when it has.
    func pretend(paid: Bool, added credits: Int64 = 0) {
        if paid { waiting.insert(1) } else { waiting.remove(1) }
        if credits > 0 { learn { $0.added += credits } }
        look()
    }
    #endif

    /// The request goes on, or was dismissed.
    func settled() {
        looks?.cancel()
        (looks, refusal) = (nil, nil)
    }

    /// The person wants to know now.
    func check() async {
        guard !isLooking else { return }
        isLooking = true
        defer { isLooking = false }
        await offerOpen()
        await readBalance()
        look()
    }

    private static let neededKey = "creditNeeded"

    /// Ask at once, and then less and less often, until there is enough.
    private func look() {
        looks?.cancel()
        guard refusal != nil, topUp != .enough else { return }
        looks = Task { [weak self] in
            var count: UInt32 = 0
            while !Task.isCancelled {
                await self?.readBalance()
                guard let self, !Task.isCancelled, refusal != nil, topUp != .enough else { return }
                if !waiting.isEmpty { await offerOpen() }
                guard topUp != .enough, let pause = nextCreditLook(looks: count, isComing: topUp == .coming) else { return }
                count += 1
                do { try await Task.sleep(for: .seconds(Int(pause))) } catch { return }
            }
        }
    }

    /// Something was learned about the account.
    private func learn(_ change: (inout Refusal) -> Void) {
        guard var news = refusal else { return }
        let before = topUp
        change(&news)
        refusal = news
        if before != .enough, topUp == .enough { onEnough() }
    }

    // MARK: - The page

    func load() async {
        #if DEBUG
        if Demo.view == "credit" {
            (packs, left, isLoaded) = (Demo.packs, 1_200_000, true)
            return
        }
        #endif
        (added, notice, problem) = (nil, nil, nil)
        guard account.isSignedIn else {
            (packs, left, owed, isLoaded) = ([], nil, 0, false)
            return
        }
        await readBalance()
        do {
            let credits = try await offers().credits
            packs = try await Product.products(for: credits.keys).compactMap { product in
                credits[product.id].map { Pack(id: product.id, credits: $0, price: product.displayPrice, product: product) }
            }
            .sorted { $0.credits < $1.credits }
        } catch {
            if !Task.isCancelled { problem = message(for: error) }
        }
        isLoaded = true
        // On its own, so that closing the page does not break off a purchase on its way to Tau.
        await Task { await offerOpen() }.value
    }

    /// `confirm` shows Apple's own sheet.
    func buy(_ pack: Pack, confirm: @MainActor (Product, Set<Product.PurchaseOption>) async throws -> Product.PurchaseResult) async {
        guard buying == nil, let product = pack.product else { return }
        buying = pack.id
        defer { buying = nil }
        (added, notice, problem) = (nil, nil, nil)
        do {
            // Asked again each time: nobody pays while Tau is away, and the credit goes to whoever is signed in now.
            guard let owner = try await offers().owner else { throw AccountError.unreachable }
            switch try await confirm(product, [.appAccountToken(owner)]) {
            case .success(let result): await offer(result)
            case .pending:
                learn { $0.isAsked = true }
                notice = "This purchase waits for approval. The credit is added when it is approved."
            case .userCancelled: break
            @unknown default: break
            }
        } catch StoreKitError.userCancelled {
        } catch {
            problem = message(for: error)
        }
    }

    // MARK: - Tau

    /// What Tau sells through Apple, and whom a purchase is for.
    private func offers() async throws -> (owner: UUID?, credits: [String: Int64]) {
        let offers = readCreditOffers(answer: try await account.text(at: "v1/billing/apple/products"))
        return (offers.owner.flatMap { UUID(uuidString: $0) }, Dictionary(offers.packs.map { ($0.product, $0.atoms) }) { _, last in last })
    }

    private func standing() async throws -> CreditStanding {
        readCreditStanding(answer: try await account.text(at: "v1/billing/credits", ["pageSize": "1"]))
    }

    /// Whether Tau said.
    @discardableResult private func readBalance() async -> Bool {
        let asked = refusals
        do {
            let standing = try await standing()
            (left, owed) = (standing.left, standing.owed)
            // An answer to a question from before the refusal is from before it too.
            if asked == refusals { learn { $0.left = standing.left ?? $0.left } }
            return standing.left != nil
        } catch {
            log.notice("Balance not read: \(error, privacy: .public)")
            return false
        }
    }

    private func offer(_ result: VerificationResult<Transaction>) async {
        // Tau checks Apple's signature itself, and nothing is given here, so the app's own check would add nothing.
        let transaction = result.unsafePayloadValue
        guard account.isSignedIn, step(transaction.id, .offered) == .send else { return }
        sending.insert(transaction.id)
        // Until its credit has been read too, so that it is never spoken of as missing in between.
        defer { sending.remove(transaction.id) }
        var credits: Int64?
        do {
            let answer = try await account.text(at: "v1/billing/apple/transactions", sending: ["signedTransaction": .string(result.jwsRepresentation)])
            credits = readCreditAdded(answer: answer)
        } catch {
            log.error("Purchase \(transaction.id) not added: \(error, privacy: .public)")
        }
        guard step(transaction.id, .answered(added: credits != nil)) == .finish, let credits else {
            waiting.insert(transaction.id)
            return
        }
        await transaction.finish()
        waiting.remove(transaction.id)
        // Nothing is left of a purchase that was refunded.
        if credits > 0 { added = (added ?? 0) + credits }
        let isRead = await readBalance()
        guard credits > 0 else { return }
        learn { news in
            (news.added, news.isAsked) = (news.added + credits, false)
            // What was read before it says nothing any more.
            if !isRead { news.left = nil }
        }
        look()
    }

    private func step(_ id: UInt64, _ event: PurchaseEvent) -> PurchaseEffect {
        let result = purchaseStep(state: states[id] ?? .open, event: event)
        states[id] = result.next == .open ? nil : result.next
        return result.effect
    }
}

/// The requests that Tau is paid for, of every project, in one line (D458).
///
/// Tau sets the highest price of a request aside while it runs, so some of those that go out together can be refused
/// although there is enough for each. Such a one waits until another has ended, and disturbs nobody. Only one that is
/// refused with nothing else out, and that all there is does not cover, fails for want of credit. What happens when is
/// decided by `creditLineStep` and `creditReturns`, which are proved; this class only performs the effects.
final class PaidRequests {
    private struct Waiter {
        let id: UUID
        let goes: CheckedContinuation<Void, any Error>
    }

    /// How many are out and how many wait.
    private(set) var line = CreditLine(out: 0, waiting: 0, tries: 0)
    private var waiters: [Waiter] = []
    /// What the account holds now. `nil` when Tau does not say.
    private let standing: () async -> CreditStanding?

    init(standing: @escaping () async -> CreditStanding?) { self.standing = standing }

    /// Sends a request when it is its turn, and again after a refusal that says nothing about the account. `ask` has shown
    /// nothing to anybody when it throws `GatewayError.credit`.
    func send<Answer>(_ ask: () async throws -> Answer) async throws -> Answer {
        if take(.asks) == .wait { try await wait(inFront: false) }
        while true {
            do {
                let answer = try await ask()
                take(.ended)
                return answer
            } catch GatewayError.credit(let needs) {
                switch take(.refused) {
                case .wait: try await wait(inFront: true)
                case .judge: try await judge(needs: needs)
                default: throw GatewayError.credit(needs: needs)
                }
            } catch {
                take(.ended)
                throw error
            }
        }
    }

    /// It was refused with nothing else out. Returns when it is to be sent again.
    private func judge(needs: Int64?) async throws {
        let standing = await standing()
        // It was stopped while the account was read.
        guard !Task.isCancelled else {
            take(.ended)
            throw CancellationError()
        }
        let pause = creditReturns(needs: needs, left: standing?.left, held: standing?.held, tries: line.tries)
        switch take(.judged(returns: pause != nil), needs: needs) {
        case .wait: try await wait(inFront: true)
        case .go:
            do { try await Task.sleep(for: .seconds(Int(pause ?? 1))) } catch {
                take(.ended)
                throw error
            }
        default: throw GatewayError.credit(needs: needs)
        }
    }

    @discardableResult
    private func take(_ event: LineEvent, needs: Int64? = nil) -> LineEffect {
        let step = creditLineStep(line: line, event: event)
        line = step.next
        switch step.effect {
        case .letGo(let count):
            let first = waiters.prefix(Int(count))
            waiters.removeFirst(first.count)
            for waiter in first { waiter.goes.resume() }
        case .stop:
            let all = waiters
            waiters = []
            // They would be refused as well. The person is told what the one needs that was.
            for waiter in all { waiter.goes.resume(throwing: GatewayError.credit(needs: needs)) }
        case .none, .go, .wait, .judge: break
        }
        return step.effect
    }

    /// The line counts it already. Nothing is awaited between that and its place here, so the two agree.
    private func wait(inFront: Bool) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { goes in
                waiters.insert(Waiter(id: id, goes: goes), at: inFront ? 0 : waiters.endIndex)
                if Task.isCancelled { leave(id) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.leave(id) }
        }
    }

    /// It is not wanted any more. One that was let go meanwhile is out, and ends there.
    private func leave(_ id: UUID) {
        guard let place = waiters.firstIndex(where: { $0.id == id }) else { return }
        let waiter = waiters.remove(at: place)
        take(.left)
        waiter.goes.resume(throwing: CancellationError())
    }
}
