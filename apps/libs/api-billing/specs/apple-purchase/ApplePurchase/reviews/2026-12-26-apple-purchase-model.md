First review of the code against the model, with its first version.

`applyApplePurchase` is `Applies` and `Apply`: one record per transaction, the newest signing time wins, the ledger
moves the difference, and a refund that arrives before its purchase is recorded. `accountFor` is `CreditNamedAccount`:
the recorded account first, then the one the purchase names. The caller's account is looked up only when neither
exists. `receiveNotification` is `FromApple`: a failure a repeat can cure is thrown, so Apple sends the message again.

Outside the model: every modelled purchase names its account. A purchase that names none, made outside the app, is
credited to its first caller. Until then Apple's news of it is answered 503 and repeated. If nobody redeems it before
Apple gives up, and the copy redeemed later is older than the refund, the refund is missed.
`billing-apple.foundation.test.ts` covers the repeat, a closed account, a partial refund and the Sandbox list.

```sha256
4a6926856a666f5098d6fecf4e8535a36d1215da255e51da5618d03932438450  src/billing-apple.service.ts#accountFor
1fe0c5becba1d9b880f0e925ab07f3d3bef3abc0c446b39c8c2e98606f3dc8f7  src/billing-apple.service.ts#receiveNotification
322d99186c1f0ab8e17ef2652ff7b3cffb18aef480869a7d2b1b0b4d67843d43  src/credit-ledger.service.ts#applyApplePurchase
```
