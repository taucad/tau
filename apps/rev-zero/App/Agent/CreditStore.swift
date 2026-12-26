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
        var credits: Decimal
        /// In the person's own money, as Apple writes it.
        var price: String
        /// Missing only in a demonstration.
        var product: Product?
    }

    private(set) var packs: [Pack] = []
    /// What can be spent now. `nil` until Tau has said.
    private(set) var left: Decimal?
    /// What a refund took back after it was spent. The next credit settles it.
    private(set) var owed: Decimal = 0
    private(set) var isLoaded = false
    /// The pack that is being bought.
    private(set) var buying: Pack.ID?
    /// Credit that came in since this was last forgotten.
    private(set) var added: Decimal?
    /// Something to know that is no failure.
    private(set) var notice: String?
    private(set) var problem: String?
    /// Purchases that were paid for and that Tau has not added yet.
    private(set) var waiting: Set<UInt64> = []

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

    // MARK: - The page

    func load() async {
        #if DEBUG
        if Demo.view == "credit" {
            (packs, left, isLoaded) = (Demo.packs, 120, true)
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
            case .pending: notice = "This purchase waits for approval. The credit is added when it is approved."
            case .userCancelled: break
            @unknown default: break
            }
        } catch StoreKitError.userCancelled {
        } catch {
            problem = message(for: error)
        }
    }

    func forgetAdded() { added = nil }

    // MARK: - Tau

    /// What Tau sells through Apple, and whom a purchase is for.
    private func offers() async throws -> (owner: UUID?, credits: [String: Decimal]) {
        let answer = try await account.answer(to: "v1/billing/apple/products")
        var credits: [String: Decimal] = [:]
        for product in answer["products"]?.array ?? [] {
            if let id = product["productId"]?.string { credits[id] = Self.credits(product["creditAtoms"]) }
        }
        return (answer["accountToken"]?.string.flatMap { UUID(uuidString: $0) }, credits)
    }

    private func readBalance() async {
        do {
            let balance = try await account.answer(to: "v1/billing/credits", ["pageSize": "1"])["balance"]
            left = Self.credits(balance?["eligibleAvailableCreditAtoms"])
            owed = Self.credits(balance?["debtCreditAtoms"]) ?? 0
        } catch {
            log.notice("Balance not read: \(error, privacy: .public)")
        }
    }

    private func offer(_ result: VerificationResult<Transaction>) async {
        // Tau checks Apple's signature itself, and nothing is given here, so the app's own check would add nothing.
        let transaction = result.unsafePayloadValue
        guard account.isSignedIn, step(transaction.id, .offered) == .send else { return }
        var credits: Decimal?
        do {
            let answer = try await account.answer(to: "v1/billing/apple/transactions", sending: ["signedTransaction": .string(result.jwsRepresentation)])
            credits = Self.credits(answer["netCreditAtoms"])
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
        await readBalance()
    }

    private func step(_ id: UInt64, _ event: PurchaseEvent) -> PurchaseEffect {
        let result = purchaseStep(state: states[id] ?? .open, event: event)
        states[id] = result.next == .open ? nil : result.next
        return result.effect
    }

    /// Tau counts in ten-thousandths of a credit and sends them as text, because they can outgrow a number.
    private static func credits(_ atoms: JSONValue?) -> Decimal? { atoms?.string.flatMap { Decimal(string: $0) }.map { $0 / 10_000 } }

    /// Whole credits. A little is never shown as nothing.
    static func words(_ credits: Decimal) -> String {
        credits > 0 && credits < 1 ? "Less than 1" : credits.formatted(.number.precision(.fractionLength(0)).rounded(rule: .down))
    }
}
