----------------------------- MODULE CreditLine -----------------------------
(***************************************************************************)
(* The requests of one Rev0 app that Tau is paid for, and the account that *)
(* pays for them. README.md beside this file says what holds and which     *)
(* code performs each action.                                              *)
(*                                                                         *)
(* Tau sets the highest PRICE of a request aside when it takes it, and     *)
(* refuses it when too little is left. A request that is over costs less   *)
(* than that. The rest comes back a moment later (`back`), so requests     *)
(* that go out together can need more than there is although each of them  *)
(* could be paid.                                                          *)
(*                                                                         *)
(* Switch. The first value is the design, the second is what the app did   *)
(* before.                                                                 *)
(*   Refusal "line": a refused request waits while another one is out.     *)
(*                   Work stops only for one that is refused alone and     *)
(*                   that all there is does not cover                      *)
(*           "stop": one refusal stops all work, also requests that Tau    *)
(*                   has taken                                             *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Requests,
          Costly,       \* those with the higher price
          Credit,       \* what there is at first
          MaxTries,     \* how often one is sent again by itself for credit that comes back
          MaxTopUps,    \* how often the person buys more
          MaxGivenUp,   \* how many requests the person stops
          MaxOther,     \* how many requests another device sends
          Refusal

VARIABLES at,      \* where each request is
          queue,   \* those that wait, in order
          tries,   \* how often one was sent again by itself since the last request ended
          left,    \* what can be spent
          held,    \* what is set aside for each request
          back,    \* set aside for requests that are over, and on its way back
          other,   \* set aside for the other device
          paused,  \* all work stands still for want of credit
          needs,   \* the price of the request that stopped it
          gain,    \* since the person resumed a request was finished or given up, or credit was added
          may      \* how many top-ups, stops and requests of others are still to come

vars == <<at, queue, tries, left, held, back, other, paused, needs, gain, may>>

Price(r) == IF r \in Costly THEN 3 ELSE 2
Cost == 1

RECURSIVE Sum(_, _)
Sum(f, S) == IF S = {} THEN 0 ELSE LET r == CHOOSE r \in S : TRUE IN f[r] + Sum(f, S \ {r})

\* `asks` wants to go out, `sent` is on its way to Tau, `short` and `covered` were judged by the account as it was read.
Places == {"owed", "asks", "waits", "sent", "refused", "short", "covered", "taken", "over"}
IsOut(r) == at[r] \in {"sent", "refused", "short", "covered", "taken"}
Out == {r \in Requests : IsOut(r)}
Over == \A r \in Requests : at[r] = "over"

Init ==
  /\ at = [r \in Requests |-> "asks"]
  /\ queue = <<>>
  /\ tries = 0
  /\ left = Credit
  /\ held = [r \in Requests |-> 0]
  /\ back = 0
  /\ other = 0
  /\ paused = FALSE
  /\ needs = 0
  /\ gain = TRUE
  /\ may = [topUp |-> MaxTopUps, giveUp |-> MaxGivenUp, other |-> MaxOther]

(* ------------------------------ The account ----------------------------- *)

Decide(r) ==
  /\ at[r] = "sent"
  /\ IF left >= Price(r)
       THEN /\ at' = [at EXCEPT ![r] = "taken"]
            /\ left' = left - Price(r)
            /\ held' = [held EXCEPT ![r] = Price(r)]
       ELSE /\ at' = [at EXCEPT ![r] = "refused"]
            /\ UNCHANGED <<left, held>>
  /\ UNCHANGED <<queue, tries, back, other, paused, needs, gain, may>>

ComesBack ==
  /\ back > 0
  /\ left' = left + back
  /\ back' = 0
  /\ UNCHANGED <<at, queue, tries, held, other, paused, needs, gain, may>>

OtherTakes ==
  /\ may.other > 0 /\ other = 0 /\ left >= 2
  /\ left' = left - 2
  /\ other' = 2
  /\ may' = [may EXCEPT !.other = @ - 1]
  /\ UNCHANGED <<at, queue, tries, held, back, paused, needs, gain>>

OtherEnds ==
  /\ other > 0
  /\ other' = 0
  /\ back' = back + other - Cost
  /\ UNCHANGED <<at, queue, tries, left, held, paused, needs, gain, may>>

(* -------------------------------- The app ------------------------------- *)

\* One that was out is over. Up to two of those that wait are sent (`LetGo`).
Ends(r, spent) ==
  LET count == IF Len(queue) < 2 THEN Len(queue) ELSE 2
      goes  == {queue[i] : i \in 1..count}
  IN /\ at' = [q \in Requests |-> IF q = r THEN "over" ELSE IF q \in goes THEN "sent" ELSE at[q]]
     /\ queue' = SubSeq(queue, count + 1, Len(queue))
     /\ back' = back + held[r] - spent
     /\ held' = [held EXCEPT ![r] = 0]
     /\ gain' = TRUE
     /\ tries' = 0

Ask(r) ==
  /\ at[r] = "asks" /\ ~paused
  /\ IF Refusal = "line" /\ queue # <<>>
       THEN at' = [at EXCEPT ![r] = "waits"] /\ queue' = Append(queue, r)
       ELSE at' = [at EXCEPT ![r] = "sent"] /\ UNCHANGED queue
  /\ UNCHANGED <<tries, left, held, back, other, paused, needs, gain, may>>

\* All work stands still. What was taken ends before it said anything, so it costs nothing.
StopsAll(r) ==
  /\ at' = [q \in Requests |-> IF at[q] = "over" THEN "over" ELSE "owed"]
  /\ queue' = <<>>
  /\ back' = back + Sum(held, Requests)
  /\ held' = [q \in Requests |-> 0]
  /\ paused' = TRUE
  /\ needs' = Price(r)
  /\ tries' = 0
  /\ UNCHANGED <<left, other, gain, may>>

Waits(r) ==
  /\ at' = [at EXCEPT ![r] = "waits"]
  /\ queue' = <<r>> \o queue
  /\ UNCHANGED <<tries, left, held, back, other, paused, needs, gain, may>>

Refused(r) ==
  /\ at[r] = "refused"
  /\ IF Refusal = "stop" THEN StopsAll(r)
     ELSE IF Out # {r} THEN Waits(r)
     ELSE \* Nothing else is out, so the account is read. It can be another one by the time the answer is used.
       /\ at' = [at EXCEPT ![r] = IF tries < MaxTries /\ left + back + other >= Price(r) THEN "covered" ELSE "short"]
       /\ UNCHANGED <<queue, tries, left, held, back, other, paused, needs, gain, may>>

Judged(r) ==
  /\ at[r] \in {"short", "covered"}
  /\ IF Out # {r} THEN Waits(r)
     ELSE IF at[r] = "short" THEN StopsAll(r)
     ELSE /\ at' = [at EXCEPT ![r] = "sent"]
          /\ tries' = tries + 1
          /\ UNCHANGED <<queue, left, held, back, other, paused, needs, gain, may>>

Finish(r) ==
  /\ at[r] = "taken"
  /\ Ends(r, Cost)
  /\ UNCHANGED <<left, other, paused, needs, may>>

(* ------------------------------ The person ------------------------------ *)

\* The card says that there is enough.
Enough == left >= needs

Resume ==
  /\ paused /\ Enough
  /\ paused' = FALSE
  /\ gain' = FALSE
  /\ at' = [r \in Requests |-> IF at[r] = "owed" THEN "asks" ELSE at[r]]
  /\ UNCHANGED <<tries, queue, left, held, back, other, needs, may>>

TopUp ==
  /\ paused /\ ~Enough /\ back = 0 /\ other = 0 /\ may.topUp > 0
  /\ left' = left + 3
  /\ gain' = TRUE
  /\ may' = [may EXCEPT !.topUp = @ - 1]
  /\ UNCHANGED <<at, queue, tries, held, back, other, paused, needs>>

GiveUp(r) ==
  /\ may.giveUp > 0 /\ at[r] # "over"
  /\ may' = [may EXCEPT !.giveUp = @ - 1]
  /\ IF IsOut(r) THEN Ends(r, 0)
     ELSE /\ at' = [at EXCEPT ![r] = "over"]
          /\ queue' = SelectSeq(queue, LAMBDA q : q # r)
          /\ gain' = TRUE
          /\ UNCHANGED <<tries, held, back>>
  /\ UNCHANGED <<left, other, paused, needs>>

App(r) == Ask(r) \/ Decide(r) \/ Refused(r) \/ Judged(r) \/ Finish(r)

Next == ComesBack \/ OtherTakes \/ OtherEnds \/ Resume \/ TopUp \/ \E r \in Requests : App(r) \/ GiveUp(r)

Spec == Init /\ [][Next]_vars

\* Nobody has to stop a request, and no other device has to send one. A person who wants the work done resumes when the card
\* says that there is enough.
FairSpec ==
  /\ Spec
  /\ \A r \in Requests : WF_vars(App(r))
  /\ WF_vars(ComesBack) /\ WF_vars(OtherEnds) /\ WF_vars(Resume) /\ WF_vars(TopUp)

(* ------------------------------ What holds ------------------------------ *)

TypeOK ==
  /\ \A r \in Requests : at[r] \in Places
  /\ tries \in 0..MaxTries
  /\ left \in Nat /\ back \in Nat /\ needs \in 0..3
  /\ \A i, j \in 1..Len(queue) : i # j => queue[i] # queue[j]
  /\ \A r \in Requests : (at[r] = "waits") <=> \E i \in 1..Len(queue) : queue[i] = r

\* Whoever waits, waits for a request that will end.
NobodyWaitsForNothing == queue # <<>> => Out # {}

\* A Resume that the card called enough gets somewhere before work stops again, or it stops for a request that costs more
\* than all there is. So the card never says once more that there is enough after a Resume that did nothing.
NobodyResumesInVain == paused /\ ~gain => left + back + other < needs

\* Every request comes to its end.
AllEnd == <>[]Over
=============================================================================
