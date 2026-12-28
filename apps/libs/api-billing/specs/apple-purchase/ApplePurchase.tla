---------------------------- MODULE ApplePurchase ----------------------------
(* Credit sold as an Apple purchase, across the phone, Apple and Tau.        *)
(*                                                                          *)
(* The buyer pays Apple. Apple signs an observation of the transaction: who *)
(* it is for (`appAccountToken`), when it was signed, and whether it is     *)
(* refunded. The phone brings Tau its copy and keeps the transaction open   *)
(* until Tau answers. Apple also tells Tau directly about the purchase, a   *)
(* refund and a reversed refund. Every message can be lost, repeated, late  *)
(* or overtaken, and whoever is signed in on the phone may carry another    *)
(* account's purchase.                                                      *)
(*                                                                          *)
(* Tau keeps one record per transaction: the signing time it last applied   *)
(* and the credit the transaction now stands for. It moves the difference.  *)
(*                                                                          *)
(* Abstractions: a purchase is worth 1. A signing time is the number of     *)
(* times Apple changed the transaction. One application is one database     *)
(* transaction under the account's row lock, so it is one step. A closed    *)
(* account and a partial refund are not modelled.                           *)
EXTENDS Integers, FiniteSets

CONSTANTS
    Txs,            \* Apple transactions
    Accounts,       \* Tau accounts
    MaxChanges,     \* refunds and reversals Apple makes per transaction
    \* Design knobs. All TRUE is the design; each FALSE is a mistake that must be caught.
    FinishAfterCredit,   \* the phone closes a transaction only on Tau's answer
    OncePerTransaction,  \* a repeated observation moves no credit
    NewestWins,          \* an observation signed earlier than the applied one changes nothing
    CreditNamedAccount,  \* credit goes to the account Apple names, not to the caller
    KeepEarlyRefund,     \* a refund of a transaction Tau has not seen is recorded
    PhoneOffersAgain     \* fairness: an open transaction is offered until it is answered

ASSUME MaxChanges \in Nat /\ Cardinality(Accounts) >= 1

VARIABLES
    apple,      \* [Txs -> [owner, at, refunded]]: Apple's own state; owner "none" before purchase
    phone,      \* [Txs -> {"none", "open", "closed"}]
    copy,       \* [Txs -> -1..MaxChanges]: signing time of the phone's copy
    sent,       \* set of signed observations in flight or delivered; never shrinks (repeats)
    told,       \* [Txs -> -1..MaxChanges]: newest change whose notification Tau accepted
    record,     \* [Txs -> [at, net]]: Tau's record; at = -1 when there is none
    credit,     \* [Accounts -> Int]: the ledger's purchased credit
    moves,      \* [Txs -> Int]: the sum of the ledger movements that name the transaction
    answered    \* set of transactions the phone holds Tau's answer for

vars == <<apple, phone, copy, sent, told, record, credit, moves, answered>>

None == "none"
Observation == [tx: Txs, owner: Accounts, at: 0..MaxChanges, refunded: BOOLEAN]
Signed(t) == [tx |-> t, owner |-> apple[t].owner, at |-> apple[t].at, refunded |-> apple[t].refunded]

\* Refunds and reversals alternate, so the signing time fixes the state it was signed in.
RefundedAt(at) == at % 2 = 1

Init ==
    /\ apple = [t \in Txs |-> [owner |-> None, at |-> 0, refunded |-> FALSE]]
    /\ phone = [t \in Txs |-> "none"]
    /\ copy = [t \in Txs |-> -1]
    /\ sent = {}
    /\ told = [t \in Txs |-> -1]
    /\ record = [t \in Txs |-> [at |-> -1, net |-> 0]]
    /\ credit = [a \in Accounts |-> 0]
    /\ moves = [t \in Txs |-> 0]
    /\ answered = {}

--------------------------------------------------------------------------------
(* The buyer, the phone and Apple *)

Buy(t, a) ==
    /\ apple[t].owner = None
    /\ apple' = [apple EXCEPT ![t].owner = a]
    /\ phone' = [phone EXCEPT ![t] = "open"]
    /\ copy' = [copy EXCEPT ![t] = 0]
    /\ UNCHANGED <<sent, told, record, credit, moves, answered>>

\* StoreKit hands the phone Apple's current view of a transaction it still holds open.
PhoneSync(t) ==
    /\ phone[t] = "open" /\ copy[t] < apple[t].at
    /\ copy' = [copy EXCEPT ![t] = apple[t].at]
    /\ UNCHANGED <<apple, phone, sent, told, record, credit, moves, answered>>

PhoneSend(t) ==
    /\ phone[t] = "open"
    /\ sent' = sent \cup
         {[tx |-> t, owner |-> apple[t].owner, at |-> copy[t], refunded |-> RefundedAt(copy[t])]}
    /\ phone' = IF FinishAfterCredit THEN phone ELSE [phone EXCEPT ![t] = "closed"]
    /\ UNCHANGED <<apple, copy, told, record, credit, moves, answered>>

PhoneClose(t) ==
    /\ phone[t] = "open" /\ t \in answered
    /\ phone' = [phone EXCEPT ![t] = "closed"]
    /\ UNCHANGED <<apple, copy, sent, told, record, credit, moves, answered>>

\* A refund, or Apple reversing one.
AppleChanges(t) ==
    /\ apple[t].owner # None /\ apple[t].at < MaxChanges
    /\ apple' = [apple EXCEPT ![t].at = @ + 1, ![t].refunded = ~@]
    /\ UNCHANGED <<phone, copy, sent, told, record, credit, moves, answered>>

--------------------------------------------------------------------------------
(* Tau *)

Applies(m) ==
    /\ KeepEarlyRefund \/ record[m.tx].at # -1 \/ ~m.refunded
    /\ \/ m.at > record[m.tx].at
       \/ ~NewestWins /\ m.at < record[m.tx].at
       \/ ~OncePerTransaction /\ m.at = record[m.tx].at

\* `caller` is the account whose session carries the observation.
Apply(m, caller) ==
    LET net == IF m.refunded THEN 0 ELSE 1
        again == ~OncePerTransaction /\ m.at = record[m.tx].at
        delta == IF again THEN net ELSE net - record[m.tx].net
        account == IF CreditNamedAccount THEN m.owner ELSE caller
    IN IF Applies(m)
       THEN /\ record' = [record EXCEPT ![m.tx] = [at |-> m.at, net |-> net]]
            /\ credit' = [credit EXCEPT ![account] = @ + delta]
            /\ moves' = [moves EXCEPT ![m.tx] = @ + delta]
       ELSE UNCHANGED <<record, credit, moves>>

\* The phone's request arrives. The answer may be lost, and then nothing is remembered on the phone.
FromPhone(m, caller) ==
    /\ m \in sent
    /\ Apply(m, caller)
    /\ \E heard \in BOOLEAN : answered' = IF heard THEN answered \cup {m.tx} ELSE answered
    /\ UNCHANGED <<apple, phone, copy, sent, told>>

\* Apple's notification carries its view when it signed; an accepted one is not sent again.
\* An older one that is still in flight may arrive afterwards.
FromApple(t, at) ==
    /\ apple[t].owner # None /\ at \in 0..apple[t].at
    /\ LET m == [tx |-> t, owner |-> apple[t].owner, at |-> at, refunded |-> RefundedAt(at)]
       IN Apply(m, m.owner)
    /\ told' = [told EXCEPT ![t] = IF at > @ THEN at ELSE @]
    /\ UNCHANGED <<apple, phone, copy, sent, answered>>

\* The notification of the newest change, which Apple repeats until Tau accepts it.
AppleTells(t) == told[t] < apple[t].at /\ FromApple(t, apple[t].at)

Next ==
    \/ \E t \in Txs :
         \/ \E a \in Accounts : Buy(t, a)
         \/ PhoneSync(t) \/ PhoneSend(t) \/ PhoneClose(t) \/ AppleChanges(t)
         \/ \E at \in 0..MaxChanges : FromApple(t, at)
    \/ \E m \in sent, caller \in Accounts : FromPhone(m, caller)

\* One request that reaches Tau and whose answer reaches the phone.
Heard(t) ==
    \E m \in sent, caller \in Accounts :
        /\ m.tx = t /\ FromPhone(m, caller) /\ t \in answered'

Fairness ==
    \A t \in Txs :
        /\ PhoneOffersAgain => WF_vars(PhoneSend(t)) /\ WF_vars(t \notin answered /\ Heard(t))
        /\ WF_vars(PhoneClose(t))

Spec == Init /\ [][Next]_vars /\ Fairness
\* Apple repeats a notification only a few times. This adds that one of them arrives.
SpecTold == Spec /\ \A t \in Txs : WF_vars(AppleTells(t))

--------------------------------------------------------------------------------
(* Safety *)

RECURSIVE Sum(_, _)
Sum(f, S) == IF S = {} THEN 0 ELSE LET x == CHOOSE x \in S : TRUE IN f[x] + Sum(f, S \ {x})

TypeOK ==
    /\ \A t \in Txs : apple[t].owner \in Accounts \cup {None} /\ apple[t].at \in 0..MaxChanges
    /\ phone \in [Txs -> {"none", "open", "closed"}]
    /\ copy \in [Txs -> -1..MaxChanges]
    /\ sent \subseteq Observation
    /\ told \in [Txs -> -1..MaxChanges]
    /\ \A t \in Txs : record[t].at \in -1..MaxChanges /\ record[t].net \in 0..1
    /\ answered \subseteq Txs

\* The phone never closes a transaction whose credit does not exist, unless Apple refunded it.
ClosedMeansRecorded ==
    \A t \in Txs : phone[t] = "closed" => record[t].at >= 0

\* A transaction's ledger movements sum to 0 or to what was paid, never more.
CreditedAtMostOnce == \A t \in Txs : moves[t] \in 0..1

\* The ledger agrees with the newest observation Tau has applied.
LedgerMatchesRecord ==
    \A t \in Txs : moves[t] = record[t].net /\ (record[t].at >= 0 => record[t].net = IF RefundedAt(record[t].at) THEN 0 ELSE 1)

\* Each account holds the credit of its own purchases and nothing else.
OnlyOwnPurchases ==
    \A a \in Accounts : credit[a] = Sum(moves, {t \in Txs : apple[t].owner = a})

\* A late copy never undoes a newer one.
NeverGoesBack == [][\A t \in Txs : record'[t].at >= record[t].at]_vars

--------------------------------------------------------------------------------
(* Liveness. Quiescence: Apple has made its last change (at stays put) and nothing is open. *)

\* A paid purchase is recorded and the phone lets go of it, even if no notification arrives.
EveryPurchaseRecorded ==
    \A t \in Txs : (apple[t].owner # None) ~> (record[t].at >= 0 /\ phone[t] = "closed")

\* Once a notification of the last change arrives, credit agrees with Apple for good.
CreditSettles ==
    \A t \in Txs : <>[](apple[t].owner = None \/ record[t].net = IF apple[t].refunded THEN 0 ELSE 1)
==============================================================================
