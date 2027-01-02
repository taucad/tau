---------------------------- MODULE LinkPairing ----------------------------
(* How a device is paired with a computer, how it opens a session, and how  *)
(* it is removed. Written from LC-D8 to LC-D10 and LC-I9 to LC-I12 of the   *)
(* charter docs/research/rev0-linked-computers-charter.md.                  *)
(*                                                                          *)
(* One computer, the person's own devices, and an attacker's device that    *)
(* may have photographed the code. Everything passes a relay that may drop, *)
(* hold, repeat and reorder it. A dropped message is a step that is never   *)
(* taken, so the relay needs no step of its own for it. A message stays     *)
(* available after it is used, so a repeat needs none either.               *)
(*                                                                          *)
(* Each switch turns one rule of the design off when it is FALSE. Every     *)
(* switch is TRUE in the design.                                            *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Own, Attackers,      \* the person's devices, and the attacker's
  ListedFirst,         \* the devices on the account's first list
  Limit,               \* the greatest age of a list that the computer accepts
  Life,                \* how long a pairing secret is good for
  MaxNow, MaxOffers, MaxSess, MaxLists, MaxCrashes,   \* bounds
  Hostile,             \* the relay repeats first messages and cuts connections; the person may refuse
  RelayDelivers,       \* liveness only: the relay hands over the newest list in the end
  SecretOnce,          \* a secret is used up by its first attempt
  RefusalUsesUp,       \* a refused secret stays used up
  EndChecked,          \* nothing is stored after the secret's end
  ConfirmAtComputer,   \* the person confirms at the computer before a device is stored
  CodeFromHandshake,   \* the short code belongs to one handshake, and a phone shows it only after the computer's answer
  OwnListCheck,        \* the computer reads the list itself and does not ask the relay who is removed
  HigherNumberOnly,    \* only a list with a higher number is taken
  ListOnDisk,          \* the newest list survives a restart of the computer
  CloseOnRemoval,      \* taking a list closes the sessions of devices that are not on it
  AgeLimit,            \* no session opens under a list older than Limit
  AgeOnEveryRecord,    \* the same limit holds for every command and every row in an open session
  AgeFromIssue,        \* the age runs from the time the account signed, not from the time the list arrived
  RefreshRaisesNumber, \* signing the list again, unchanged, gives it a higher number
  OpenOnRecord,        \* a session opens at the first valid record, not at the first handshake message
  OwnSession           \* a record is accepted only in its own session

VARIABLES
  now,        \* the clock
  lists,      \* every list the account has signed; a list's number is its place here
  held,       \* computer, on disk: the number of the list it holds (0: none)
  heldAt,     \* computer, on disk: the time that list's age runs from
  gone,       \* ghost: devices whose removal the computer has taken in at some time
  ends,       \* the time at which each secret ends
  offer,      \* computer, in memory only: the secret on the screen and who has used it
  knows,      \* <<secret, device>>: the device has the secret
  codes,      \* <<secret, device>>: the computer's answer reached the device, which shows the code
  refused,    \* ghost: secrets the person refused
  confirmed,  \* ghost: <<secret, device>> the person confirmed at the computer
  pairs,      \* computer, on disk: stored devices, each with its secret and time
  sess,       \* computer, in memory: what it holds for each session
  sent,       \* sessions in which the device has sent records: its first one, and commands after it
  log,        \* computer, on disk: [in, of], a command made in session `of` and accepted in `in`
  rows,       \* sessions into which the computer has sent a row
  crashes

vars == <<now, lists, held, heldAt, gone, ends, offer, knows, codes, refused,
          confirmed, pairs, sess, sent, log, rows, crashes>>
pairVars == <<ends, offer, knows, codes, refused, confirmed, pairs>>
listVars == <<lists, held, heldAt, gone>>
sessVars == <<sess, sent, log, rows>>

Devices == Own \cup Attackers
Secrets == 1..MaxOffers
Sessions == 1..MaxSess
None == "none"
NoOffer == [k |-> 0, st |-> "idle", d |-> None]
Unused == [d |-> None, st |-> "unused"]

Init ==
  /\ now = 0
  /\ lists = <<[at |-> 0, st |-> [d \in Devices |-> IF d \in ListedFirst THEN "Listed" ELSE "Absent"]]>>
  /\ held = 0 /\ heldAt = 0 /\ gone = {}
  /\ ends = <<>> /\ offer = NoOffer /\ knows = {} /\ codes = {}
  /\ refused = {} /\ confirmed = {} /\ pairs = {}
  /\ sess = [s \in Sessions |-> Unused] /\ sent = {}
  /\ log = {} /\ rows = {} /\ crashes = 0

Newest == lists[Len(lists)]
Stored == {p.d : p \in pairs}

\* What the computer can say about a device. A relay that is asked in its place answers "not removed".
OnList(d) == ~OwnListCheck \/ (held > 0 /\ lists[held].st[d] = "Listed")
Fresh == held > 0 /\ now <= heldAt + Limit
MayOpen(d) == d \in Stored /\ OnList(d) /\ (AgeLimit => Fresh)
MayGoOn == AgeOnEveryRecord => Fresh

------------------------------------------------------------- \* time and the account

Tick == now < MaxNow /\ now' = now + 1 /\ UNCHANGED <<pairVars, listVars, sessVars, crashes>>

Sign(st) == /\ Len(lists) < MaxLists
            /\ lists' = Append(lists, [at |-> now, st |-> st])
            /\ UNCHANGED <<now, held, heldAt, gone, pairVars, sessVars, crashes>>

\* Anyone with the person's sign-in can add a device, the attacker too. Pairing must still hold.
AddDevice(d) == Newest.st[d] = "Absent" /\ Sign([Newest.st EXCEPT ![d] = "Listed"])
\* Removed is for good: no step leads away from it.
RemoveDevice(d) == Newest.st[d] = "Listed" /\ Sign([Newest.st EXCEPT ![d] = "Removed"])
\* The account signs the same list again so that it does not grow old.
Refresh ==
  /\ Newest.at < now
  /\ IF RefreshRaisesNumber THEN Sign(Newest.st)
     ELSE /\ lists' = [lists EXCEPT ![Len(lists)].at = now]
          /\ UNCHANGED <<now, held, heldAt, gone, pairVars, sessVars, crashes>>

\* The relay hands over any list that was ever signed.
TakeList(n) ==
  /\ n \in DOMAIN lists /\ n # held /\ (HigherNumberOnly => n > held)
  /\ held' = n /\ heldAt' = IF AgeFromIssue THEN lists[n].at ELSE now
  /\ gone' = gone \cup {d \in Devices : lists[n].st[d] = "Removed"}
  /\ sess' = [s \in Sessions |->
       IF /\ OwnListCheck /\ CloseOnRemoval /\ sess[s].st \in {"half", "open"}
          /\ lists[n].st[sess[s].d] # "Listed"
       THEN [sess[s] EXCEPT !.st = "closed"] ELSE sess[s]]
  /\ UNCHANGED <<now, lists, pairVars, sent, log, rows, crashes>>

------------------------------------------------------------- \* pairing

ShowCode ==
  /\ Len(ends) < MaxOffers /\ ends' = Append(ends, now + Life)
  /\ offer' = [k |-> Len(ends) + 1, st |-> "shown", d |-> None]
  /\ UNCHANGED <<now, listVars, knows, codes, refused, confirmed, pairs, sessVars, crashes>>

\* A phone scans the screen, or the attacker photographs it.
Scan(d) ==
  /\ offer.st = "shown" /\ <<offer.k, d>> \notin knows
  /\ knows' = knows \cup {<<offer.k, d>>}
  /\ UNCHANGED <<now, listVars, ends, offer, codes, refused, confirmed, pairs, sessVars, crashes>>

Store(k, d) == pairs' = pairs \cup {[k |-> k, d |-> d, at |-> now]}

\* A device that has the secret reaches the computer. This is the secret's one attempt.
Attempt(d) ==
  /\ offer.st = "shown" /\ <<offer.k, d>> \in knows /\ now < ends[offer.k]
  /\ IF ConfirmAtComputer THEN /\ offer' = [offer EXCEPT !.st = "started", !.d = d] /\ UNCHANGED pairs
     ELSE offer' = [offer EXCEPT !.st = "used", !.d = d] /\ Store(offer.k, d)
  /\ UNCHANGED <<now, listVars, ends, knows, codes, refused, confirmed, sessVars, crashes>>

\* The computer's answer reaches the device. One that comes after the offer is over changes nothing.
TakeAnswer(d) ==
  /\ offer.st = "started" /\ offer.d = d /\ <<offer.k, d>> \notin codes
  /\ codes' = codes \cup {<<offer.k, d>>}
  /\ UNCHANGED <<now, listVars, ends, offer, knows, refused, confirmed, pairs, sessVars, crashes>>

\* With a code made from the two lasting keys alone, a phone can show it as soon as it has scanned, and an
\* attacker, who knows both public keys, can try keys of its own until one gives the same short code.
PhoneShows(p, k) == IF CodeFromHandshake THEN <<k, p>> \in codes ELSE <<k, p>> \in knows
SameCode(p, d) == p = d \/ (~CodeFromHandshake /\ d \in Attackers)

\* The person looks at their own phone and at the computer, sees one code on both, and confirms.
Confirm ==
  LET k == offer.k d == offer.d IN
  /\ offer.st = "started" /\ (EndChecked => now < ends[k])
  /\ \E p \in Own : PhoneShows(p, k) /\ SameCode(p, d)
  /\ OnList(d) /\ (AgeLimit => Fresh)
  /\ Store(k, d) /\ confirmed' = confirmed \cup {<<k, d>>}
  /\ offer' = IF SecretOnce THEN [offer EXCEPT !.st = "used"] ELSE [offer EXCEPT !.st = "shown", !.d = None]
  /\ UNCHANGED <<now, listVars, ends, knows, codes, refused, sessVars, crashes>>

Refuse ==
  /\ Hostile /\ offer.st = "started" /\ refused' = refused \cup {offer.k}
  /\ offer' = IF RefusalUsesUp THEN [offer EXCEPT !.st = "used"] ELSE [offer EXCEPT !.st = "shown", !.d = None]
  /\ UNCHANGED <<now, listVars, ends, knows, codes, confirmed, pairs, sessVars, crashes>>

------------------------------------------------------------- \* sessions

\* The first handshake message of a stored device, new or repeated. The computer answers with a number and
\* keys of its own for this session. It knows nothing yet about who sent the message.
Hello(d) ==
  /\ d \in Stored
  /\ Hostile \/ ~\E s \in Sessions : sess[s].d = d /\ sess[s].st \in {"half", "open"}
  /\ \E s \in Sessions :
       /\ sess[s] = Unused /\ \A t \in 1..(s - 1) : sess[t] # Unused
       /\ sess' = [sess EXCEPT ![s] = [d |-> d, st |-> IF ~OpenOnRecord /\ MayOpen(d) THEN "open" ELSE "half"]]
  /\ UNCHANGED <<now, listVars, pairVars, sent, log, rows, crashes>>

\* The device takes the answer and sends records that only it can make: the first, and commands after it. The relay
\* hands each over when it likes. A device is not trusted to stop by itself: a removed one goes on sending.
Send(s) ==
  /\ sess[s] # Unused /\ s \notin sent /\ sent' = sent \cup {s}
  /\ UNCHANGED <<now, listVars, pairVars, sess, log, rows, crashes>>

Open(s) ==
  /\ sess[s].st = "half" /\ s \in sent /\ MayOpen(sess[s].d)
  /\ sess' = [sess EXCEPT ![s].st = "open"]
  /\ UNCHANGED <<now, listVars, pairVars, sent, log, rows, crashes>>

Accept(s, r) ==
  /\ sess[s].st = "open" /\ r \in sent /\ (OwnSession => r = s) /\ MayGoOn
  /\ [in |-> s, of |-> r] \notin log
  /\ log' = log \cup {[in |-> s, of |-> r]}
  /\ UNCHANGED <<now, listVars, pairVars, sess, sent, rows, crashes>>

SendRow(s) ==
  /\ sess[s].st = "open" /\ s \notin rows /\ MayGoOn /\ rows' = rows \cup {s}
  /\ UNCHANGED <<now, listVars, pairVars, sess, sent, log, crashes>>

\* A connection ends. The relay can do this at any time; an honest one does it on a removal.
Cut(s) ==
  /\ Hostile /\ sess[s].st \in {"half", "open"} /\ sess' = [sess EXCEPT ![s].st = "closed"]
  /\ UNCHANGED <<now, listVars, pairVars, sent, log, rows, crashes>>

\* The computer restarts. Only what was on disk is left. A restart of a device needs no step: it is silent
\* and then sends a new first message.
Crash ==
  /\ crashes < MaxCrashes /\ crashes' = crashes + 1 /\ offer' = NoOffer
  /\ sess' = [s \in Sessions |-> IF sess[s] = Unused THEN Unused ELSE [sess[s] EXCEPT !.st = "closed"]]
  /\ held' = IF ListOnDisk THEN held ELSE 0
  /\ heldAt' = IF ListOnDisk THEN heldAt ELSE 0
  /\ UNCHANGED <<now, lists, gone, ends, knows, codes, refused, confirmed, pairs, sent, log, rows>>

Next ==
  \/ Tick \/ Refresh \/ ShowCode \/ Confirm \/ Refuse \/ Crash
  \/ \E d \in Devices : AddDevice(d) \/ RemoveDevice(d) \/ Scan(d) \/ Attempt(d) \/ TakeAnswer(d) \/ Hello(d)
  \/ \E n \in 1..MaxLists : TakeList(n)
  \/ \E s \in Sessions : Send(s) \/ Open(s) \/ SendRow(s) \/ Cut(s)
  \/ \E s, r \in Sessions : Accept(s, r)

Spec == Init /\ [][Next]_vars

\* Fairness is only on what a running phone, a running computer and an honest relay do by themselves. There is
\* none on the clock, on a restart, on showing a code, or on adding or removing a device. A restart is over at once, so
\* the computer is always running.
Live ==
  /\ Spec /\ WF_vars(Refresh) /\ WF_vars(Confirm)
  /\ RelayDelivers => WF_vars(TakeList(Len(lists)))
  /\ \A d \in Own : WF_vars(Scan(d)) /\ WF_vars(Attempt(d)) /\ WF_vars(TakeAnswer(d)) /\ WF_vars(Hello(d))
  /\ \A s \in Sessions : WF_vars(Send(s)) /\ WF_vars(Open(s)) /\ WF_vars(Accept(s, s))

------------------------------------------------------------- \* LC-I9

OneDevicePerSecret == \A p, q \in pairs : p.k = q.k => p.d = q.d
NoneAfterEnd == \A p \in pairs : p.at < ends[p.k]
NoneAfterRefusal == \A p \in pairs : p.k \notin refused
OnlyConfirmed == \A p \in pairs : <<p.k, p.d>> \in confirmed
\* The confirmation was for the device in the person's hand.
OnlyOwnDevices == Stored \subseteq Own

------------------------------------------------------------- \* LC-I10

RowAddedBy(d) == \E e \in log' \ log : sess[e.in].d = d
RowSentTo(d) == \E s \in rows' \ rows : sess[s].d = d
Opens(s) == sess'[s].st = "open" /\ sess[s].st # "open"
OpensFor(d) == \E s \in Sessions : Opens(s) /\ sess'[s].d = d
StoredNow(d) == \E p \in pairs' \ pairs : p.d = d

NothingAfterRemoval == [][\A d \in gone : ~RowAddedBy(d) /\ ~RowSentTo(d)]_vars
NeverBack == [][\A d \in gone : ~OpensFor(d) /\ ~StoredNow(d)]_vars

------------------------------------------------------------- \* LC-I11 and the bound that follows

\* The true age: from the time the account signed.
TrulyFresh == held > 0 /\ now <= lists[held].at + Limit
NoSessionUnderOldList == [][(\E s \in Sessions : Opens(s)) => TrulyFresh]_vars

RemovedLongAgo(d) == \E n \in DOMAIN lists : lists[n].st[d] = "Removed" /\ now > lists[n].at + Limit
\* A removed device is served for at most Limit after the removal, also if the relay never passes the removal on.
ServedAtMostLimit ==
  [][\A d \in Devices : RemovedLongAgo(d) => ~RowAddedBy(d) /\ ~RowSentTo(d) /\ ~OpensFor(d)]_vars

------------------------------------------------------------- \* LC-I12

OnlyInOwnSession == \A e \in log : e.in = e.of
OpenNeedsRecord == \A s \in Sessions : sess[s].st = "open" => s \in sent
\* Taking a first message, new or repeated, leaves every session that was there, every row and every pairing as it was.
FirstMessageChangesNothing ==
  [][(\E s \in Sessions : sess[s] = Unused /\ sess'[s] # Unused)
     => /\ \A s \in Sessions : sess[s] # Unused => sess'[s] = sess[s]
        /\ \A s \in Sessions : sess'[s].st = "open" => sess[s].st = "open"
        /\ UNCHANGED <<pairVars, listVars, log, rows>>]_vars

------------------------------------------------------------- \* liveness, each with its rest

\* Rest: the phone is stored, or the secret's time is over, or the account has removed the phone. Nobody disturbs: one
\* phone, no attacker, no refusal, no restart, an honest relay.
PairingAtRest(d) == d \in Stored \/ Newest.st[d] = "Removed" \/ (Len(ends) > 0 /\ now >= ends[Len(ends)])
PairingCompletes == \A d \in Own : (offer.st = "shown") ~> PairingAtRest(d)

\* Rest: the device has a row in the log, or the account has removed it.
ServedAtRest(d) == (\E e \in log : sess[e.in].d = d) \/ Newest.st[d] = "Removed"
StoredDeviceIsServed == \A d \in Own : (d \in Stored) ~> ServedAtRest(d)

\* Rest: the computer has taken the removal in, and holds no open session of the device.
RemovalAtRest(d) == d \in gone /\ \A s \in Sessions : sess[s].d = d => sess[s].st # "open"
RemovalReaches == \A d \in Own : (Newest.st[d] = "Removed") ~> [](RemovalAtRest(d))
=============================================================================
