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
- **Added**, with a tick, how much came and how much there is. When nothing was added and there is enough all the same, because credit that was set aside came back, it says "There is enough credit now". Resume is then the main button. The page for buying closes by itself, and the note over the model comes back if it was put away, because this is news.

**Tau's number decides, not the purchase.** A refusal says what the request would have set aside. The app keeps that number, also when it is closed, and compares it with what can be spent. That makes credit from the web count, and a purchase that is too small not. Until the number has been read, a purchase that was added is still "on its way". It is the price of the request that was refused. Threads that go on together can need more, and then they take turns (D458).

**When Tau is asked.** At once, when the app comes to the front, after every purchase, and in between after 5 seconds and then less and less often, up to once a minute, for about half an hour. `top_up` and `next_credit_look` in `core/src/protocol/credit.rs` decide both, with proofs that enough is never said too early and always seen, that money that was taken is never passed over, and that the asking slows down and ends.

**What stays.** Only a tap resumes (D172), also once there is enough.

## D458: Requests that Tau is paid for stand in one line. One that is refused waits while another is out, and stops nobody

The owner added credit, pressed Resume, saw "Not enough Tau credit." and then "Credit added" again, round and round, with more than a thousand credits left and no thread going on.

**Why it went round.** Tau sets the highest price of a request aside until it is over, and refuses one that the rest does not cover. Several threads that go on at once can need more than there is although each could be paid. The app took one refusal for news about the account: it paused all agents and broke off the requests that Tau had taken. What those had set aside came back, so the card said that there was enough, and Resume sent all of them again.

**What there is now.** `PaidRequests` holds every request of the app that goes to Tau, of every project. `credit_line_step` and `credit_returns` in `core/src/protocol/credit.rs` decide:

- **A request that is refused while another is out waits**, before those that were not sent yet. Whoever asks after it waits too. When a request ends, up to two of those that wait are sent.
- **One that is refused with nothing else out** has the account read. When what is left and what is still set aside cover it, it is sent again after 1 to 32 seconds, six times at most while no request ends, because another device may be at work and Tau gives credit back a moment late.
- **Otherwise there is too little**, and only then does work stop, with the price of that request on the card.

**What is proved.** With Kani, for every state: nobody waits for nothing, no request is lost or counted twice, and work stops only for a request that is refused alone. With TLC, in `specs/credit`, with an account that sets aside and gives back: every request comes to its end when there is enough for each, and the card never says "enough" again after a Resume that did nothing. The rule from before fails both.

**What stays.** Only a tap resumes (D172). There is no limit on how many requests are out while credit is no trouble. A request that waits for its turn shows as thinking. A costly request that is refused alone also stops cheaper ones that wait with it; after the next Resume those can go first.

## D459: To go on is no request, so nobody owes an answer for it

After Resume the conversation said "I did nothing for this. Ask me again in other words." No model said that. The app says it when a request ends without words and nothing was done, and it took the tap on Resume for a request. The coordinator only waited for its threads, so it had nothing to say.

`untold_resumed` in `core/src/protocol/closing.rs` decides what is owed when work goes on. A session that was in the middle of its turn still owes what it owed. One that waits for others or rests owes nothing, and what it said before is not said again. When its threads report, that is news, and it is told as always. Proved: going on by itself never makes the model or the app say something, and a turn that was under way still ends with words.
