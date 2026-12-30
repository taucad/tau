# Decisions: credit

## D170: Credit is bought in the app as Apple purchases, from a page of its own and where a request ran out of it

The owner's choice of 26 December 2026. Apple asks for its own way of paying in every country, and a page on the web would not pass there.

## D171: Tau adds the credit, and only then does the app finish the purchase. What is open goes out again when the app starts, comes to the front or shows the page

Apple forgets a finished purchase. Tau adds each one once however often it arrives, so repeating is safe and losing one is not.

## D172: The assistant sees that the page is open and has no tool for it. A request that ran out is asked again only by a tap

Only a person spends money.

## D581: The card sees by itself when credit has come in, and says so before the person resumes

The owner asked for the card "Not enough Tau credit." to notice that a top-up was processed, and to show it, so that the person can be sure that they can resume.

Until now the card changed only after a purchase in the app, on the word that something was added. It said nothing while the payment was on its way, nothing about credit from the web, and it said the same when the purchase was too small.

**What it says now**

- **On its way**, with something turning: Apple has taken the payment and Tau is adding it. "Add credit" gives way to "Check again", so that nobody pays twice.
- **Waiting for approval**, where somebody else has to say yes. It may never come, so "Add credit" stays.
- **Not enough yet**, with what there is and what the request needs.
- **Added**, with a tick, how much came and how much there is. Resume is then the main button. The page for buying closes by itself, and the note over the model comes back if it was put away, because this is news.

**Tau's number decides, not the purchase.** A refusal says what the request would have set aside. The app keeps that number, also when it is closed, and compares it with what can be spent. That makes credit from the web count, and a purchase that is too small not. Until the number has been read, a purchase that was added is still "on its way". It is the price of the request that was refused: threads that go on together can need more, and then the card says so again.

**When Tau is asked.** At once, when the app comes to the front, after every purchase, and in between after 5 seconds and then less and less often, up to once a minute, for about half an hour. `top_up` and `next_credit_look` in `core/src/protocol/credit.rs` decide both, with proofs that enough is never said too early and always seen, that money that was taken is never passed over, and that the asking slows down and ends.

**What stays.** Only a tap resumes (D172), also once there is enough.
