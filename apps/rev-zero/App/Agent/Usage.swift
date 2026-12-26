import Foundation

/// What the assistant has used, and what is left, as Tau's own books have it.
///
/// Tau counts in ten-thousandths of a credit and sends them as text, because they can outgrow a number.
nonisolated struct Usage: Hashable, Sendable {
    struct Share: Hashable, Identifiable, Sendable {
        var id: String
        /// Missing for a model Tau has no name for any more.
        var name: String?
        var credits: Decimal
    }

    struct Balance: Hashable, Sendable {
        var monthly: Decimal
        var bought: Decimal
        var given: Decimal
        var owed: Decimal
        /// What can be spent now. Nothing can while something is owed.
        var left: Decimal { owed > 0 ? 0 : monthly + bought + given }
    }

    /// `nil` when Tau could not say, which is not the same as none.
    var used: Decimal?
    var requests = 0
    /// The most used first.
    var models: [Share] = []
    /// For the whole account only.
    var balance: Balance?
    var plan: String?

    /// Of the whole account in the last 30 days, or of one project since it began.
    @MainActor static func read(of project: UUID?, for account: Account) async throws -> Usage {
        guard let project else {
            async let spent = account.answer(to: "v1/billing/usage", ["range": "last_30_days", "timezone": TimeZone.current.identifier])
            async let credits = account.answer(to: "v1/billing/credits", ["pageSize": "1"])
            async let rights = account.answer(to: "v1/billing/entitlements")
            var usage = try await Usage(spent)
            // One of these that fails takes only its own lines away.
            usage.balance = (try? await credits).flatMap(Balance.init)
            usage.plan = (try? await rights)?["tier"]?.string?.capitalized
            return usage
        }
        return try await Usage(account.answer(to: "v1/billing/usage", ["range": "all_time", "projects": Gateway.label(of: project)]))
    }

    init(_ answer: JSONValue) {
        guard let totals = answer["totals"], let used = Self.credits(totals["netUsedCreditAtoms"]) else { return }
        self.used = used
        requests = totals["eventCount"]?.string.flatMap { Int($0) } ?? 0
        models = (answer["models"]?["items"]?.array ?? []).compactMap { item in
            guard let id = item["modelId"]?.string, let credits = Self.credits(item["netUsedCreditAtoms"]), credits > 0 else { return nil }
            return Share(id: id, name: item["modelDisplayName"]?.string, credits: credits)
        }
        .sorted { $0.credits > $1.credits }
    }

    fileprivate static func credits(_ atoms: JSONValue?) -> Decimal? { atoms?.string.flatMap { Decimal(string: $0) }.map { $0 / 10_000 } }

    /// Whole credits, as Tau's website writes them. A little is never shown as nothing.
    static func words(_ credits: Decimal) -> String {
        credits > 0 && credits < 1 ? "Less than 1" : credits.formatted(.number.precision(.fractionLength(0)))
    }
}

private nonisolated extension Usage.Balance {
    init?(_ answer: JSONValue) {
        guard let balance = answer["balance"], let monthly = Usage.credits(balance["planGrantCreditAtoms"]),
              let bought = Usage.credits(balance["purchasedCreditAtoms"])
        else { return nil }
        self.init(
            monthly: monthly, bought: bought,
            given: Usage.credits(balance["promoGrantCreditAtoms"]) ?? 0, owed: Usage.credits(balance["debtCreditAtoms"]) ?? 0
        )
    }
}
