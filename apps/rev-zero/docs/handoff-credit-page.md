# Handoff: the page that sells credit

Written on 26 December 2026, when work on this branch stopped. Delete this file when the page lands.

## State

- **Finished as text, never compiled.** The Swift was written without a Swift compiler. The first macOS build is the first check of it, so expect build errors. No photograph of the page exists yet.
- **Based on `rev-zero` at `a04bf783df`.** The trunk has moved. A trial merge with `a1832a3865` conflicts in `Demo.swift`, `RevZeroApp.swift`, `AgentBar.swift`, `core/proofs/src/lib.rs`, `core/src/protocol.rs`, `docs/charter.md` and `scripts/screens.sh`. I did not look into them.
- **The API part is in `main`**: #4071, merged as `11015b8038`. It is not released to production. I did not check whether staging runs it.
- No pull request is open for this branch.

## Decided, and why

- D170: credit is bought as Apple purchases, on a page of its own and where a request ran out of it. The owner chose this on 26 December 2026.
- D171: Tau adds the credit, and only then does the app finish the purchase. Apple forgets a finished purchase, and Tau adds each one once however often it arrives. Open purchases go out again when the app starts, comes to the front or shows the page.
- D172: the assistant sees that the page is open and has no tool for it. A request that ran out is asked again only by a tap.
- The credit belongs to the account the purchase names (`appAccountToken`, from `GET /v1/billing/apple/products`), whoever is signed in.
- The products are `com.taucad.revzero.credits.500`, `.1000` and `.2500`. The API fixes their credit; Apple shows the price. While Apple knows none of them, the page says that there is nothing to buy.

## Machine-checked

- `purchase_step` in `core/src/protocol.rs`: Kani verified the three new proofs in `core/proofs/src/lib.rs`. A purchase is finished only after Tau answered, is never sent twice at once, and goes out again until its credit is in.
- `apps/libs/api-billing/specs/apple-purchase/ApplePurchase.tla` in `main`: TLC passed four target configurations and caught each of seven weakened ones. The model leaves out purchases that name no account, partial refunds and closed accounts.
- The API against PostgreSQL 17: 27 tests in `billing-apple.foundation.test.ts`, with certificates made for the tests.
- `scripts/lint.sh` passed for this commit, on its old base.

## Only stated

- That the Swift compiles, that `CreditStore` follows `purchase_step`, and that the page looks right.
- That StoreKit offers unfinished purchases again as described, and that Apple accepts this page. No real Apple purchase was made, not even in Sandbox, and the products do not exist at Apple.
- That Apple repeats a failed notification five times over about a week in production, and never in Sandbox. That comes from Apple's documentation.

## Known limits

- A refund is missed if every notification about it fails. Asking Apple's API for missed refunds is not built.
- A purchase that names no account, made outside the app, has its notifications answered 503 until someone redeems it. A refund nobody claims in that week, followed by redeeming an older copy, is missed too. The review thread about this on #4071 was left open for the maintainer.

## Where it touches other work

- `AgentBar.swift`, `SettingsScreen.swift` and `screens.sh` are shared files. This branch adds one line to each of the first two.
- #4058 gives the settings pages. If it lands first, make this page a case of `SettingsPage`. Both branches add a helper named `answer(to:)` in the account code; join them.
- Decision numbers D170 to D174 are kept for this work. D173 and D174 are unused.

## Files

New: `App/Agent/CreditStore.swift`, `App/Screens/CreditScreen.swift`. Changed: `Account.swift`, `AgentSession.swift`, `Gateway.swift`, `AppModel.swift`, `RevZeroApp.swift`, `Demo.swift`, `AgentBar.swift`, `SettingsScreen.swift`, `PrivacyInfo.xcprivacy`, `protocol.rs`, `proofs/src/lib.rs`, `charter.md`, `screens.sh`.

## Next steps

1. Merge the trunk into this branch and settle the conflicts. Run the Kani proofs and `scripts/lint.sh` again.
2. Open the pull request into `rev-zero` and fix the Swift build errors.
3. Look at the photographs `credit`, `no-credit` and `settings`, in light, dark, large text and on iPad.
4. After it lands: a Sandbox purchase and refund against staging.

## Read before writing this

`AGENTS.md`, `DESIGN.md` and `docs/charter.md` here; `docs/policy/formal-verification-policy.md`; Apple's StoreKit 2 and App Store Server Notifications documentation; App Review Guidelines 3.1.1, 5.1.1 and 5.1.2.
