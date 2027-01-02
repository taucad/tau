---------------------------- MODULE LinkDelivery ----------------------------
(***************************************************************************)
(* What crosses the link between one computer and its devices, through a   *)
(* relay that nobody has to trust (Rev0 linked computers charter, LC-I1 to *)
(* LC-I5; LC-I6 is in RelayHolder.tla).                                    *)
(*                                                                         *)
(* The computer keeps one log for each thread. `kept[t]` rows of it are on *)
(* disk; the rest is memory and a crash loses it. A device keeps on its    *)
(* disk: its outbox, the rows it holds, and the calls it has started. Its  *)
(* session and the call it is running are memory.                          *)
(*                                                                         *)
(* The relay. Everything ever sent in a session stays in `sess`, so the    *)
(* relay can hand it over late, again or never. A record that is refused   *)
(* closes the session, which here is the same as a cut. A record is sent   *)
(* the moment it exists: "not sent yet" and "held by the relay" look the   *)
(* same to the other side.                                                 *)
(*                                                                         *)
(* Opening a session takes four steps: the device says hello, the computer *)
(* answers, the device takes the answer, and the computer takes the        *)
(* device's first record, which names the device's last rows. Only then is *)
(* the session open at the computer. The relay may repeat an old hello.    *)
(*                                                                         *)
(* Calls. A call is a row that asks one device to run one tool. The        *)
(* device writes "started" before the effect and "done" after it. The      *)
(* computer may give up on a call at its deadline.                         *)
(*                                                                         *)
(* Extends the contract of packages/agent-host/specs/SeamDelivery.tla.     *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Devices, Threads,  \* sets of numbers
  MaxCmd,            \* commands each device issues
  MaxCall,           \* calls the computer makes
  MaxCuts,           \* times a connection fails at a device
  MaxComputerCrash, MaxDeviceCrash,
  MaxReplay,         \* times the relay repeats a hello the computer has seen
  MaxGone,           \* devices that are removed, or lost for good
  KeepOld,           \* keep also the records that no rule could take any more
  \* One switch for each guard of the design.
  Keyed,       \* the computer adds no second row for a key it has
  Strict,      \* a record counts only as the next one of its session
  OwnSession,  \* a record of an older session is refused
  DurableRow,  \* a row is sent only after it is on disk
  Resend,      \* a device sends its unanswered rows again in a new session
  DoneAfter,   \* "done" is written only after the effect
  StartedMark, \* "started" is on the device's disk before the effect
  Addressed,   \* only the device that a call names runs it
  Deadline     \* what the computer writes at the deadline:
               \*   "none"     it never gives up
               \*   "away"     "the device is away", as the charter says
               \*   "unknown"  "unknown", always
               \*   "claim"    the device first claims the call in the log;
               \*              "away" if it has not, "unknown" if it has

VARIABLES
  log, kept,       \* log[t]: rows as the process sees them; kept[t] on disk
  issued,          \* issued[d]: the thread of each command, in order
  outbox,          \* outbox[d]: rows wanted and not yet seen in the log
  proj,            \* proj[d][t]: the rows the device holds
  started,         \* started[d]: numbers of the calls marked "started"
  running,         \* running[d]: the call in hand, as <<row, effect done>>
  asked,           \* calls made so far
  effects,         \* effects[c]: how often the effect of call c happened
  sess,            \* sess[d][c]: the hello it answers, whether the device took
                   \* the answer, its last rows then, the records up and down
  hello,           \* hello[d]: hellos sent so far
  waiting,         \* waiting[d]: the last hello has no answer yet
  ds, drecv,       \* session the device is in (0: none), rows taken in it
  pend,            \* session answered by the computer and not open yet
  cs, crecv,       \* session open at the computer, records taken in it
  gone,            \* devices removed or lost for good
  cuts, ccrash, dcrash, replays

logV  == <<log, kept>>
devV  == <<issued, outbox, proj>>
callV == <<started, running, effects>>
linkV == <<hello, waiting, ds, drecv, pend, cs, crecv>>
budV  == <<gone, cuts, ccrash, dcrash, replays>>
vars  == <<logV, devV, callV, asked, sess, linkV, budV>>

Calls == 1..MaxCall
Range(s) == {s[i] : i \in DOMAIN s}
Prefix(a, b) == Len(a) <= Len(b) /\ SubSeq(b, 1, Len(a)) = a
RECURSIVE Join(_, _)
Join(f, S) == IF S = {} THEN <<>>
              ELSE LET t == CHOOSE x \in S : \A y \in S : x <= y
                   IN f[t] \o Join(f, S \ {t})

\* k: "cmd", "call", "claim" or "res". d: who issued the command, or whom the
\* call names. i: the number of the command or of the call. o: the outcome.
Row(k, d, i, t, o) == [k |-> k, d |-> d, i |-> i, t |-> t, o |-> o]
SameKey(a, b) == a.k = b.k /\ a.i = b.i /\ (a.k = "cmd" => a.d = b.d)
Has(s, r) == \E j \in DOMAIN s : SameKey(s[j], r)
Settled(s, r) == \E j \in DOMAIN s : s[j].k = "res" /\ s[j].i = r.i
Claimed(s, r) == \E j \in DOMAIN s : s[j].k = "claim" /\ s[j].i = r.i
Disk(t) == SubSeq(log[t], 1, kept[t])

Init ==
  /\ log = [t \in Threads |-> <<>>] /\ kept = [t \in Threads |-> 0]
  /\ issued = [d \in Devices |-> <<>>] /\ outbox = [d \in Devices |-> <<>>]
  /\ proj = [d \in Devices |-> [t \in Threads |-> <<>>]]
  /\ started = [d \in Devices |-> {}] /\ running = [d \in Devices |-> <<>>]
  /\ asked = 0 /\ effects = [c \in Calls |-> 0]
  /\ sess = [d \in Devices |-> <<>>]
  /\ hello = [d \in Devices |-> 0] /\ waiting = [d \in Devices |-> FALSE]
  /\ ds = [d \in Devices |-> 0] /\ drecv = [d \in Devices |-> 0]
  /\ pend = [d \in Devices |-> 0]
  /\ cs = [d \in Devices |-> 0] /\ crecv = [d \in Devices |-> 0]
  /\ gone = {} /\ cuts = 0 /\ ccrash = 0 /\ dcrash = 0 /\ replays = 0

\* Every action sets `sess` last, through Put. With KeepOld the relay holds
\* every record for ever. Without it, records are blanked once the switches
\* Strict and OwnSession make sure that nobody can take them: records of a
\* session the receiver is not in, and records it has counted already. This
\* only saves states. `old-records` checks the same design with KeepOld, and
\* every mistake that switches Strict or OwnSession off uses KeepOld.
ASSUME KeepOld \/ (Strict /\ OwnSession)
NoRow == Row("", 0, 0, 0, "")
Blank(s, n) == [j \in DOMAIN s |-> IF j <= n THEN NoRow ELSE s[j]]
Put(S) == sess' = IF KeepOld THEN S ELSE
  [d \in Devices |-> [c \in DOMAIN S[d] |->
    LET x == S[d][c] first == c = pend'[d] IN
    [h    |-> IF x.h = hello'[d] THEN x.h ELSE 0,
     said |-> x.said /\ first,
     cur  |-> IF first THEN x.cur ELSE [t \in Threads |-> 0],
     up   |-> IF first THEN x.up
              ELSE IF c = cs'[d] THEN Blank(x.up, crecv'[d]) ELSE <<>>,
     down |-> IF c = ds'[d] THEN Blank(x.down, drecv'[d]) ELSE <<>>]]]

---------------------------------------------------------------------------
(* Opening a session *)

Hello(d) ==
  /\ d \notin gone /\ ds[d] = 0 /\ ~waiting[d]
  /\ hello' = [hello EXCEPT ![d] = @ + 1]
  /\ waiting' = [waiting EXCEPT ![d] = TRUE]
  /\ UNCHANGED <<logV, devV, callV, asked, ds, drecv, pend, cs, crecv, budV>>
  /\ Put(sess)

Seen(d, h) == \E c \in DOMAIN sess[d] : sess[d][c].h = h

\* The computer answers a hello. It changes nothing but the pending session:
\* a session that is open stays open until the new one has a valid record.
Answer(d, h) ==
  /\ pend' = [pend EXCEPT ![d] = Len(sess[d]) + 1]
  /\ UNCHANGED <<logV, devV, callV, asked, hello, waiting, ds, drecv, cs, crecv,
                 gone, cuts, ccrash, dcrash>>
  /\ Put([sess EXCEPT ![d] =
           Append(@, [h |-> h, said |-> FALSE, cur |-> [t \in Threads |-> 0],
                      up |-> <<>>, down |-> <<>>])])

AnswerNew(d) ==
  /\ waiting[d] /\ ~Seen(d, hello[d]) /\ Answer(d, hello[d]) /\ UNCHANGED replays

AnswerOld(d, h) ==                 \* the relay repeats, or hands over late
  /\ d \notin gone /\ replays < MaxReplay /\ replays' = replays + 1 /\ Answer(d, h)

\* The device takes an answer to its last hello. What it has to say in this
\* session is its first record (its last rows) and then its whole outbox.
TakeAnswer(d, c) ==
  /\ d \notin gone /\ waiting[d] /\ sess[d][c].h = hello[d]
  /\ waiting' = [waiting EXCEPT ![d] = FALSE]
  /\ ds' = [ds EXCEPT ![d] = c] /\ drecv' = [drecv EXCEPT ![d] = 0]
  /\ UNCHANGED <<logV, devV, callV, asked, hello, pend, cs, crecv, budV>>
  /\ Put([sess EXCEPT ![d][c].said = TRUE, ![d][c].up = IF Resend THEN outbox[d] ELSE <<>>,
                      ![d][c].cur = [t \in Threads |-> Len(proj[d][t])]])

\* The computer takes the first record, which exists only if the device took
\* the answer. It may come late, from a session the device has left. The rows after the named ones are sent.
Open(d) ==
  LET c == pend[d]
      last(t) == IF DurableRow THEN kept[t] ELSE Len(log[t])
      rows == [t \in Threads |-> SubSeq(log[t], sess[d][c].cur[t] + 1, last(t))]
  IN
  /\ c # 0 /\ d \notin gone
  /\ sess[d][c].said
  /\ pend' = [pend EXCEPT ![d] = 0]
  /\ cs' = [cs EXCEPT ![d] = c] /\ crecv' = [crecv EXCEPT ![d] = 0]
  /\ UNCHANGED <<logV, devV, callV, asked, hello, waiting, ds, drecv, budV>>
  /\ Put([sess EXCEPT ![d][c].down = Join(rows, Threads)])

\* The device sees that nobody answers in its session, and starts again.
Notice(d) ==
  /\ d \notin gone /\ ds[d] # 0 /\ ds[d] # pend[d] /\ ds[d] # cs[d]
  /\ ds' = [ds EXCEPT ![d] = 0] /\ drecv' = [drecv EXCEPT ![d] = 0]
  /\ UNCHANGED <<logV, devV, callV, asked, hello, waiting, pend, cs, crecv, budV>>
  /\ Put(sess)

---------------------------------------------------------------------------
(* Records *)

\* Put a row in the device's outbox, on disk, and send it if there is a session.
Enqueue(d, r) ==
  /\ outbox' = [outbox EXCEPT ![d] = Append(@, r)]
  /\ Put(IF ds[d] = 0 THEN sess
         ELSE [sess EXCEPT ![d][ds[d]].up = Append(@, r)])

Push(r) ==                         \* send a row in every open session
  Put([d \in Devices |-> IF cs[d] = 0 THEN sess[d]
         ELSE [sess[d] EXCEPT ![cs[d]].down = Append(@, r)]])

AddRow(r) ==
  /\ log' = [log EXCEPT ![r.t] = Append(@, r)]
  /\ IF DurableRow THEN Put(sess) ELSE Push(r)

Issue(d, t) ==
  /\ d \notin gone /\ Len(issued[d]) < MaxCmd
  /\ issued' = [issued EXCEPT ![d] = Append(@, t)]
  /\ UNCHANGED <<logV, proj, callV, asked, linkV, budV>>
  /\ Enqueue(d, Row("cmd", d, Len(issued[d]) + 1, t, ""))

\* The computer takes record n of session c. A claim or a result for a call
\* that is settled already adds nothing: the row that settled it answers it.
Take(d, c, n) ==
  LET r == sess[d][c].up[n] IN
  /\ cs[d] # 0 /\ d \notin gone
  /\ IF OwnSession THEN c = cs[d] ELSE c <= cs[d]
  /\ Strict => n = crecv[d] + 1
  /\ crecv' = [crecv EXCEPT ![d] = IF n > @ THEN n ELSE @]
  /\ UNCHANGED <<kept, devV, callV, asked, hello, waiting, ds, drecv, pend, cs, budV>>
  /\ IF \/ Keyed /\ Has(log[r.t], r)
        \/ r.k \in {"claim", "res"} /\ Settled(log[r.t], r)
       THEN UNCHANGED log /\ Put(sess)
       ELSE AddRow(r)

Flush(t) ==
  /\ kept[t] < Len(log[t]) /\ kept' = [kept EXCEPT ![t] = @ + 1]
  /\ UNCHANGED <<log, devV, callV, asked, linkV, budV>>
  /\ IF DurableRow THEN Push(log[t][kept[t] + 1]) ELSE Put(sess)

\* The device takes a row and writes it, in one step. A row answers the item
\* of the outbox with the same key; an outcome also answers a claim.
TakeRow(d, c, n) ==
  LET r == sess[d][c].down[n]
      waits(x) == ~SameKey(x, r) /\ ~(r.k = "res" /\ x.k = "claim" /\ x.i = r.i)
  IN
  /\ d \notin gone /\ ds[d] # 0
  /\ IF OwnSession THEN c = ds[d] ELSE c <= ds[d]
  /\ Strict => n = drecv[d] + 1
  /\ drecv' = [drecv EXCEPT ![d] = IF n > @ THEN n ELSE @]
  /\ proj' = [proj EXCEPT ![d][r.t] = Append(@, r)]
  /\ outbox' = [outbox EXCEPT ![d] = SelectSeq(@, waits)]
  /\ UNCHANGED <<logV, issued, callV, asked, hello, waiting, ds, pend, cs,
                 crecv, budV>>
  /\ Put(sess)

---------------------------------------------------------------------------
(* Calls from the computer to a device *)

\* Any device may be named: the rule that picks it does not matter here.
Ask(d, t) ==
  /\ asked < MaxCall /\ asked' = asked + 1
  /\ UNCHANGED <<kept, devV, callV, linkV, budV>>
  /\ AddRow(Row("call", d, asked + 1, t, ""))

Outcome(r, o) == Row("res", r.d, r.i, r.t, o)

\* A call that device d holds and may still act on.
Mine(d, r) ==
  /\ r \in Range(proj[d][r.t]) /\ r.k = "call"
  /\ Addressed => r.d = d
  /\ ~Settled(proj[d][r.t], r) /\ ~Settled(outbox[d], r)

Claim(d, r) ==
  /\ Deadline = "claim" /\ d \notin gone /\ Mine(d, r)
  /\ ~Claimed(proj[d][r.t], r) /\ ~Claimed(outbox[d], r)
  /\ UNCHANGED <<logV, issued, proj, callV, asked, linkV, budV>>
  /\ Enqueue(d, Row("claim", r.d, r.i, r.t, ""))

Start(d, r) ==
  /\ d \notin gone /\ Mine(d, r) /\ running[d] = <<>> /\ r.i \notin started[d]
  /\ Deadline = "claim" => Claimed(proj[d][r.t], r)
  /\ started' = IF StartedMark THEN [started EXCEPT ![d] = @ \cup {r.i}] ELSE started
  /\ running' = [running EXCEPT ![d] = <<r, FALSE>>]
  /\ UNCHANGED <<logV, devV, effects, asked, linkV, budV>>
  /\ Put(sess)

Effect(d) ==
  /\ d \notin gone /\ running[d] # <<>> /\ ~running[d][2]
  /\ running' = [running EXCEPT ![d][2] = TRUE]
  /\ effects' = [effects EXCEPT ![running[d][1].i] = @ + 1]
  /\ UNCHANGED <<logV, devV, started, asked, linkV, budV>>
  /\ Put(sess)

Finish(d) ==
  /\ d \notin gone /\ running[d] # <<>> /\ (DoneAfter => running[d][2])
  /\ running' = [running EXCEPT ![d] = <<>>]
  /\ UNCHANGED <<logV, issued, proj, started, effects, asked, linkV, budV>>
  /\ Enqueue(d, Outcome(running[d][1], "done"))

\* After a restart: started, no result, and nothing in hand.
Unsure(d, r) ==
  /\ d \notin gone /\ Mine(d, r) /\ running[d] = <<>> /\ r.i \in started[d]
  /\ UNCHANGED <<logV, issued, proj, callV, asked, linkV, budV>>
  /\ Enqueue(d, Outcome(r, "unknown"))

GiveUp(r) ==                       \* the deadline passes at the computer
  /\ Deadline # "none" /\ r.k = "call" /\ ~Settled(log[r.t], r)
  /\ UNCHANGED <<kept, devV, callV, asked, linkV, budV>>
  /\ AddRow(Outcome(r, IF Deadline = "away" THEN "away"
                       ELSE IF Deadline = "unknown" THEN "unknown"
                       ELSE IF Claimed(log[r.t], r) THEN "unknown" ELSE "away"))

---------------------------------------------------------------------------
(* What goes wrong *)

Cut(d) ==                          \* sleep, a new network, a relay restart
  /\ cuts < MaxCuts /\ (ds[d] # 0 \/ waiting[d]) /\ cuts' = cuts + 1
  /\ ds' = [ds EXCEPT ![d] = 0] /\ waiting' = [waiting EXCEPT ![d] = FALSE]
  /\ drecv' = [drecv EXCEPT ![d] = 0]
  /\ UNCHANGED <<logV, devV, callV, asked, hello, pend, cs, crecv,
                 gone, ccrash, dcrash, replays>>
  /\ Put(sess)

ComputerCrash ==
  /\ ccrash < MaxComputerCrash /\ ccrash' = ccrash + 1
  /\ log' = [t \in Threads |-> Disk(t)]
  /\ pend' = [d \in Devices |-> 0] /\ cs' = [d \in Devices |-> 0]
  /\ crecv' = [d \in Devices |-> 0]
  /\ UNCHANGED <<kept, devV, callV, asked, hello, waiting, ds, drecv, gone,
                 cuts, dcrash, replays>>
  /\ Put(sess)

DeviceCrash(d) ==
  /\ d \notin gone /\ dcrash < MaxDeviceCrash /\ dcrash' = dcrash + 1
  /\ ds' = [ds EXCEPT ![d] = 0] /\ waiting' = [waiting EXCEPT ![d] = FALSE]
  /\ drecv' = [drecv EXCEPT ![d] = 0]
  /\ running' = [running EXCEPT ![d] = <<>>]
  /\ UNCHANGED <<logV, devV, started, effects, asked, hello, pend, cs,
                 crecv, gone, cuts, ccrash, replays>>
  /\ Put(sess)

Leave(d) ==
  /\ d \notin gone /\ Cardinality(gone) < MaxGone /\ gone' = gone \cup {d}
  /\ ds' = [ds EXCEPT ![d] = 0] /\ waiting' = [waiting EXCEPT ![d] = FALSE]
  /\ drecv' = [drecv EXCEPT ![d] = 0]
  /\ crecv' = [crecv EXCEPT ![d] = 0]
  /\ cs' = [cs EXCEPT ![d] = 0] /\ pend' = [pend EXCEPT ![d] = 0]
  /\ UNCHANGED <<logV, devV, callV, asked, hello, cuts, ccrash,
                 dcrash, replays>>
  /\ Put(sess)

---------------------------------------------------------------------------
DeviceCalls(d) == UNION {Range(proj[d][t]) : t \in Threads}
LogRows == UNION {Range(log[t]) : t \in Threads}

TakeAny(d)     == \E c \in DOMAIN sess[d] : \E n \in DOMAIN sess[d][c].up : Take(d, c, n)
TakeRowAny(d)  == \E c \in DOMAIN sess[d] : \E n \in DOMAIN sess[d][c].down : TakeRow(d, c, n)
TakeAnswerAny(d) == \E c \in DOMAIN sess[d] : TakeAnswer(d, c)
ClaimAny(d)    == \E r \in DeviceCalls(d) : Claim(d, r)
StartAny(d)    == \E r \in DeviceCalls(d) : Start(d, r)
UnsureAny(d)   == \E r \in DeviceCalls(d) : Unsure(d, r)
GiveUpAny      == \E r \in LogRows : GiveUp(r)

Next ==
  \/ \E d \in Devices :
       \/ Hello(d) \/ AnswerNew(d) \/ TakeAnswerAny(d) \/ Open(d) \/ Notice(d)
       \/ \E h \in 1..hello[d] : AnswerOld(d, h)
       \/ TakeAny(d) \/ TakeRowAny(d)
       \/ ClaimAny(d) \/ StartAny(d) \/ Effect(d) \/ Finish(d) \/ UnsureAny(d)
       \/ Cut(d) \/ DeviceCrash(d) \/ Leave(d)
       \/ \E t \in Threads : Issue(d, t) \/ Ask(d, t)
  \/ \E t \in Threads : Flush(t)
  \/ GiveUpAny \/ ComputerCrash

Spec == Init /\ [][Next]_vars

\* Only what a running process does by itself is fair. Nobody has to issue a
\* command or make a call. Failures are never fair, and each is bounded: that
\* is "connections stop failing". A device that is gone has no enabled action.
Fairness ==
  /\ \A d \in Devices :
       /\ WF_vars(Hello(d)) /\ WF_vars(AnswerNew(d)) /\ WF_vars(TakeAnswerAny(d))
       /\ WF_vars(Open(d)) /\ WF_vars(Notice(d))
       /\ WF_vars(TakeAny(d)) /\ WF_vars(TakeRowAny(d))
       /\ WF_vars(ClaimAny(d)) /\ WF_vars(StartAny(d)) /\ WF_vars(Effect(d))
       /\ WF_vars(Finish(d)) /\ WF_vars(UnsureAny(d))
  /\ \A t \in Threads : WF_vars(Flush(t))
  /\ WF_vars(GiveUpAny)
FairSpec == Spec /\ Fairness

---------------------------------------------------------------------------
(* Properties *)

TypeOK ==
  /\ \A t \in Threads : kept[t] \in 0..Len(log[t])
  /\ gone \subseteq Devices /\ asked \in 0..MaxCall
  /\ \A d \in Devices :
       /\ ds[d] \in 0..Len(sess[d]) /\ pend[d] \in 0..Len(sess[d])
       /\ cs[d] \in 0..Len(sess[d]) /\ started[d] \subseteq Calls
       /\ waiting[d] => ds[d] = 0

\* LC-I1. One row for each key: a command, a call, a claim, an outcome.
AtMostOneEffectPerKey ==
  \A t \in Threads : \A i, j \in DOMAIN log[t] :
    SameKey(log[t][i], log[t][j]) => i = j

\* LC-I2. In each thread, the rows of one device's commands are the first
\* commands it issued there, in its order, with none left out.
CommandsInOrder ==
  \A t \in Threads, d \in Devices :
    LET mine(r) == r.k = "cmd" /\ r.d = d
        rows == SelectSeq(log[t], mine)
        here(i) == issued[d][i] = t
        want == SelectSeq([i \in DOMAIN issued[d] |-> i], here)
    IN Prefix([i \in DOMAIN rows |-> rows[i].i], want)

\* LC-I3. What a device holds is the beginning of the log on disk.
ProjectionIsPrefix ==
  \A d \in Devices, t \in Threads : Prefix(proj[d][t], Disk(t))

\* LC-I3. A command that has left the outbox has its row on disk.
AnswerAfterDurable ==
  \A d \in Devices : \A i \in DOMAIN issued[d] :
    LET r == Row("cmd", d, i, issued[d][i], "") IN
    Has(outbox[d], r) \/ Has(Disk(r.t), r)

\* LC-I4. The effect of a call happens at most once.
CallRunsAtMostOnce == \A c \in Calls : effects[c] <= 1

\* LC-I4. An effect has its call on disk, and the device it names ran it.
EffectHasItsCall ==
  \A c \in Calls : effects[c] > 0 =>
    \E t \in Threads : \E r \in Range(Disk(t)) :
      r.k = "call" /\ r.i = c /\ c \in started[r.d]

Outcomes(o) == {r \in LogRows : r.k = "res" /\ r.o = o}

\* LC-I4. "Done" is said only of an effect that happened.
DoneMeansRan == \A r \in Outcomes("done") : effects[r.i] = 1

\* Not in the charter. "The device is away" is said only of a call that has
\* not run and never will. The log keeps the row, so "never" is this
\* invariant in every later state.
AwayMeansNeverRan == \A r \in Outcomes("away") : effects[r.i] = 0

\* Two statements that the design does NOT keep, with witnesses that show it.
\* A call that the log has closed as "unknown" may still run afterwards: the
\* device had it in hand, or had not yet heard.
NoEffectAfterClosed ==
  [][\A c \in Calls : effects'[c] > effects[c] =>
       ~\E t \in Threads : \E r \in Range(Disk(t)) : r.k = "res" /\ r.i = c]_vars
\* No call is ever done. Its witness shows that the good path is reached.
NeverDone == \A t \in Threads : \A r \in Range(Disk(t)) : r.k = "res" => r.o # "done"

\* LC-I5. Quiescence: Quiet, no unanswered command and no unsettled call.
Answered(d, i) == d \in gone \/ ~Has(outbox[d], Row("cmd", d, i, issued[d][i], ""))
AllAnswered == \A d \in Devices : \A i \in DOMAIN issued[d] : Answered(d, i)
AllSettled ==
  \A t \in Threads : \A r \in Range(Disk(t)) : r.k = "call" => Settled(Disk(t), r)
Quiet == AllAnswered /\ AllSettled

Resolved == \A d \in Devices, i \in 1..MaxCmd :
  (i \in DOMAIN issued[d]) ~> (i \in DOMAIN issued[d] /\ Answered(d, i))
CallsSettle == \A c \in Calls :
  (\E t \in Threads : \E r \in Range(Disk(t)) : r.k = "call" /\ r.i = c)
    ~> (\E t \in Threads : \E r \in Range(Disk(t)) : r.k = "res" /\ r.i = c)
ComesToRest == <>[]Quiet
=============================================================================
