------------------------------ MODULE Threads ------------------------------
(***************************************************************************)
(* The threads of one Rev0 project, the person, the coordinator and the    *)
(* models that answer in their own time. README.md beside this file says   *)
(* what holds and which code performs each action.                         *)
(*                                                                         *)
(* The rules themselves are pure functions in core/src/protocol            *)
(* (switching.rs, resolving.rs, status.rs, agents.rs), proved with Kani    *)
(* for every state. This model covers what Kani cannot see: things that    *)
(* happen in an order nobody chose. The person gives an instruction while  *)
(* a request is under way. The coordinator carries out an older            *)
(* instruction after the person has chosen something else in the menu. A   *)
(* result arrives while the coordinator resolves the thread. The app is    *)
(* ended between writing something down and acting on it.                  *)
(*                                                                         *)
(* Switches. The first value is the design, the second is a mistake that   *)
(* the model has to catch.                                                 *)
(*   Order   "numbered":  an instruction counts only if its number is      *)
(*                        higher than the one in force                     *)
(*           "last":      whatever arrives last counts                     *)
(*   Stamp   "sent":      an answer is marked with the model that its      *)
(*                        request went to                                  *)
(*           "arrival":   with the model in force when it arrives          *)
(*   Check   "apply":     whether the person has seen the result is looked *)
(*                        at when the thread is resolved                   *)
(*           "compose":   when the coordinator decides to resolve it       *)
(*   Late    "dropped":   an answer under an old ticket is dropped         *)
(*           "taken":     it is taken                                      *)
(*   Ack     "saved":     the coordinator is told "switched" after the     *)
(*                        switch is written down                           *)
(*           "first":     before                                           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Threads,
          Models,
          First,        \* the model every thread has at first
          MaxSaid,      \* how many instructions the person gives
          MaxTicket,    \* how many requests one thread sends
          MaxCrashes,   \* how often the app is ended
          MaxResolves,  \* how often somebody sets out to resolve a thread
          Order, Stamp, Check, Late, Ack

None == "none"
NoFlight == [model |-> None, ticket |-> 0]

VARIABLES clock,      \* how many instructions the person has given
          said,       \* what each one says: its model, and the thread it is for, or None for all (kept to compare with)
          calls,      \* tool calls of the coordinator that are on their way
          chosen,     \* the model chosen for each thread
          since,      \* the number of the instruction that it stands on
          only,       \* "use only this", for every thread whose own choice is older
          onlySince,
          work,       \* whether a turn of the thread is under way
          flight,     \* the request under way: the model it went to and its ticket, or NoFlight
          ticket,     \* the next ticket of each thread
          net,        \* requests whose answer is still to come
          made,       \* the mark on the thread's last answer
          maker,      \* the model that really gave it (kept to compare with)
          foreign,    \* a model was sent what another one thought as its own (kept to compare with)
          kept,       \* open or resolved
          by,         \* who resolved it
          news,       \* it said something that the person has not seen
          lateTaken,  \* an answer under an old ticket was taken (kept to compare with)
          high,       \* the highest number of an instruction for the thread that reached the app (kept to compare with)
          acked,      \* the highest number that the coordinator was told is in force
          toAck,      \* switches that are written down and not yet answered: the app finds them again after it was ended
          unsaved,    \* switches that were answered and are not written down yet: lost when the app is ended
          crashes,
          resolves    \* how often somebody set out to resolve a thread

vars == <<clock, said, calls, chosen, since, only, onlySince, work, flight, ticket, net, made, maker, foreign, kept, by, news,
          lateTaken, high, acked, toAck, unsaved, crashes, resolves>>

Max(a, b) == IF a > b THEN a ELSE b

\* The model that the thread's next request goes to, and the number of the instruction that says so.
Force(t) == IF onlySince > since[t] THEN only ELSE chosen[t]
ForceN(t) == Max(since[t], onlySince)

Init ==
  /\ clock = 0
  /\ said = [n \in 1..MaxSaid |-> [model |-> First, for |-> None]]
  /\ calls = {}
  /\ chosen = [t \in Threads |-> First]
  /\ since = [t \in Threads |-> 0]
  /\ only = First
  /\ onlySince = 0
  /\ work = [t \in Threads |-> FALSE]
  /\ flight = [t \in Threads |-> NoFlight]
  /\ ticket = [t \in Threads |-> 1]
  /\ net = {}
  /\ made = [t \in Threads |-> None]
  /\ maker = [t \in Threads |-> None]
  /\ foreign = FALSE
  /\ kept = [t \in Threads |-> "open"]
  /\ by = [t \in Threads |-> None]
  /\ news = [t \in Threads |-> FALSE]
  /\ lateTaken = FALSE
  /\ high = [t \in Threads |-> 0]
  /\ acked = [t \in Threads |-> 0]
  /\ toAck = {}
  /\ unsaved = {}
  /\ crashes = 0
  /\ resolves = 0

\* ---------------------------------------------------------------- models ----

\* Whether an instruction with this number for this thread, or for all, is taken.
Takes(n, t) ==
  \/ Order = "last"
  \/ /\ t # None /\ n > since[t] /\ n >= onlySince
  \/ /\ t = None /\ n > onlySince

\* The switch itself, as switch_step does it. `t` is None for all threads.
Switched(n, t, m) ==
  /\ IF t = None
       THEN /\ only' = m /\ onlySince' = n
            /\ UNCHANGED <<chosen, since>>
       ELSE /\ chosen' = [chosen EXCEPT ![t] = m] /\ since' = [since EXCEPT ![t] = n]
            /\ UNCHANGED <<only, onlySince>>

Reached(n, t) ==
  high' = [u \in Threads |-> IF t = None \/ t = u THEN Max(high[u], n) ELSE high[u]]

\* The person chooses a model in the thread's menu. It is taken at once: it is their newest word.
Menu(t, m) ==
  /\ clock < MaxSaid
  /\ clock' = clock + 1
  /\ said' = [said EXCEPT ![clock + 1] = [model |-> m, for |-> t]]
  /\ Switched(clock + 1, t, m)
  /\ Reached(clock + 1, t)
  /\ UNCHANGED <<calls, work, flight, ticket, net, made, maker, foreign, kept, by, news, lateTaken, acked, toAck, unsaved, crashes, resolves>>

\* The person writes to the coordinator what they want: for one thread, or for all. The coordinator carries it out
\* with its tool, some time later.
Tell(t, m) ==
  /\ clock < MaxSaid
  /\ clock' = clock + 1
  /\ said' = [said EXCEPT ![clock + 1] = [model |-> m, for |-> t]]
  /\ calls' = calls \cup {[kind |-> "switch", for |-> t, model |-> m, n |-> clock + 1, seen |-> FALSE]}
  /\ UNCHANGED <<chosen, since, only, onlySince, work, flight, ticket, net, made, maker, foreign, kept, by, news, lateTaken,
                 high, acked, toAck, unsaved, crashes, resolves>>

Scope(c) == IF c.for = None THEN Threads ELSE {c.for}

\* The coordinator's switch arrives. In the design it is written down, and then answered.
Switch(c) ==
  /\ c \in calls /\ c.kind = "switch" /\ Ack = "saved"
  /\ calls' = calls \ {c}
  /\ Reached(c.n, c.for)
  /\ IF Takes(c.n, c.for)
       THEN Switched(c.n, c.for, c.model) /\ toAck' = toAck \cup {c}
       ELSE UNCHANGED <<chosen, since, only, onlySince, toAck>>
  /\ UNCHANGED <<clock, said, work, flight, ticket, net, made, maker, foreign, kept, by, news, lateTaken, acked, unsaved, crashes, resolves>>

\* The answer to its tool. After the app was ended the call is found without an answer and run again, which changes
\* nothing and answers the same.
Answer(c) ==
  /\ c \in toAck
  /\ toAck' = toAck \ {c}
  /\ acked' = [u \in Threads |-> IF u \in Scope(c) THEN Max(acked[u], c.n) ELSE acked[u]]
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, work, flight, ticket, net, made, maker, foreign, kept, by,
                 news, lateTaken, high, unsaved, crashes, resolves>>

\* The mistake: answered first, written down later.
AnswerFirst(c) ==
  /\ c \in calls /\ c.kind = "switch" /\ Ack = "first"
  /\ calls' = calls \ {c}
  /\ IF Takes(c.n, c.for)
       THEN /\ acked' = [u \in Threads |-> IF u \in Scope(c) THEN Max(acked[u], c.n) ELSE acked[u]]
            /\ unsaved' = unsaved \cup {c}
       ELSE UNCHANGED <<acked, unsaved>>
  /\ UNCHANGED <<clock, said, chosen, since, only, onlySince, work, flight, ticket, net, made, maker, foreign, kept, by, news,
                 lateTaken, high, toAck, crashes, resolves>>

SaveLater(c) ==
  /\ c \in unsaved
  /\ unsaved' = unsaved \ {c}
  /\ Reached(c.n, c.for)
  /\ IF Takes(c.n, c.for)
       THEN Switched(c.n, c.for, c.model)
       ELSE UNCHANGED <<chosen, since, only, onlySince>>
  /\ UNCHANGED <<clock, said, calls, work, flight, ticket, net, made, maker, foreign, kept, by, news, lateTaken, acked, toAck, crashes, resolves>>

\* --------------------------------------------------------------- requests ----

\* A thread at work sends its next request, to the model in force now. What its last answer thought goes back as a
\* thought when the mark on that answer is this model.
Send(t) ==
  /\ work[t] /\ flight[t] = NoFlight /\ ticket[t] <= MaxTicket
  /\ flight' = [flight EXCEPT ![t] = [model |-> Force(t), ticket |-> ticket[t]]]
  /\ net' = net \cup {[thread |-> t, model |-> Force(t), ticket |-> ticket[t]]}
  /\ ticket' = [ticket EXCEPT ![t] = @ + 1]
  /\ foreign' = (foreign \/ (made[t] = Force(t) /\ maker[t] # Force(t)))
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, work, made, maker, kept, by, news, lateTaken, high, acked,
                 toAck, unsaved, crashes, resolves>>

\* An answer arrives. `more`: the turn goes on with another request. `front`: the person is looking at the thread.
Reply(r, more, front) ==
  /\ r \in net
  /\ net' = net \ {r}
  /\ LET t == r.thread
         current == flight[t] # NoFlight /\ flight[t].ticket = r.ticket
     IN IF current \/ Late = "taken"
          THEN /\ made' = [made EXCEPT ![t] = IF Stamp = "sent" THEN r.model ELSE Force(t)]
               /\ maker' = [maker EXCEPT ![t] = r.model]
               /\ lateTaken' = (lateTaken \/ ~current)
               /\ flight' = [flight EXCEPT ![t] = IF current THEN NoFlight ELSE @]
               /\ work' = [work EXCEPT ![t] = IF current THEN more ELSE @]
               /\ news' = [news EXCEPT ![t] = ~front]
          ELSE UNCHANGED <<made, maker, lateTaken, flight, work, news>>
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, ticket, foreign, kept, by, high, acked, toAck, unsaved, crashes, resolves>>

\* The person interrupts the thread: it is idle, and the request under way is void.
Interrupt(t) ==
  /\ work[t]
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ flight' = [flight EXCEPT ![t] = NoFlight]
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, ticket, net, made, maker, foreign, kept, by, news,
                 lateTaken, high, acked, toAck, unsaved, crashes, resolves>>

\* The person writes in the thread, whatever it is doing. A resolved one is opened again. They have seen what is there.
Write(t) ==
  /\ ticket[t] <= MaxTicket
  /\ work' = [work EXCEPT ![t] = TRUE]
  /\ kept' = [kept EXCEPT ![t] = "open"]
  /\ by' = [by EXCEPT ![t] = None]
  /\ news' = [news EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, flight, ticket, net, made, maker, foreign, lateTaken,
                 high, acked, toAck, unsaved, crashes, resolves>>

\* The person opens the thread and reads.
Open(t) ==
  /\ news[t]
  /\ news' = [news EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, work, flight, ticket, net, made, maker, foreign, kept, by,
                 lateTaken, high, acked, toAck, unsaved, crashes, resolves>>

\* -------------------------------------------------------------- resolving ----

Resolved(t, who) ==
  /\ kept' = [kept EXCEPT ![t] = "resolved"]
  /\ by' = [by EXCEPT ![t] = who]
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ flight' = [flight EXCEPT ![t] = NoFlight]

\* The coordinator decides to resolve a thread. `seen` is what it knows then.
Decide(t) ==
  /\ kept[t] = "open" /\ resolves < MaxResolves
  /\ resolves' = resolves + 1
  /\ ~\E c \in calls : c.kind = "resolve" /\ c.for = t
  /\ calls' = calls \cup {[kind |-> "resolve", for |-> t, model |-> First, n |-> 0, seen |-> ~news[t]]}
  /\ UNCHANGED <<clock, said, chosen, since, only, onlySince, work, flight, ticket, net, made, maker, foreign, kept, by, news,
                 lateTaken, high, acked, toAck, unsaved, crashes>>

\* Its tool call arrives. Resolving ends what runs.
Resolve(c) ==
  /\ c \in calls /\ c.kind = "resolve"
  /\ calls' = calls \ {c}
  /\ IF kept[c.for] = "open" /\ (IF Check = "apply" THEN ~news[c.for] ELSE c.seen)
       THEN Resolved(c.for, "agent")
       ELSE UNCHANGED <<kept, by, work, flight>>
  /\ UNCHANGED <<clock, said, chosen, since, only, onlySince, ticket, net, made, maker, foreign, news, lateTaken, high, acked,
                 toAck, unsaved, crashes, resolves>>

\* The person resolves it: always.
PersonResolves(t) ==
  /\ kept[t] = "open" /\ resolves < MaxResolves
  /\ resolves' = resolves + 1
  /\ Resolved(t, "person")
  /\ news' = [news EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, ticket, net, made, maker, foreign, lateTaken, high, acked,
                 toAck, unsaved, crashes>>

\* ------------------------------------------------------------------ the app ----

\* The app is ended and opened again. What was not written down is gone. Every request under way is void, and a
\* thread that was at work sends a new one.
Crash ==
  /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ unsaved' = {}
  /\ flight' = [t \in Threads |-> NoFlight]
  /\ UNCHANGED <<clock, said, calls, chosen, since, only, onlySince, work, ticket, net, made, maker, foreign, kept, by, news,
                 lateTaken, high, acked, toAck, resolves>>

Next ==
  \/ \E t \in Threads, m \in Models : Menu(t, m)
  \/ \E t \in Threads \cup {None}, m \in Models : Tell(t, m)
  \/ \E c \in calls : Switch(c) \/ AnswerFirst(c) \/ Resolve(c)
  \/ \E c \in toAck : Answer(c)
  \/ \E c \in unsaved : SaveLater(c)
  \/ \E t \in Threads : Send(t) \/ Interrupt(t) \/ Write(t) \/ Open(t) \/ Decide(t) \/ PersonResolves(t)
  \/ \E r \in net, more \in BOOLEAN, front \in BOOLEAN : Reply(r, more, front)
  \/ Crash

Spec == Init /\ [][Next]_vars

\* ------------------------------------------------------------- what holds ----

\* The person's newest instruction for a thread is the one in force, in whatever order things arrived: the number in
\* force is the highest that reached the app, and the model is the one that this instruction named.
NewestWins ==
  \A t \in Threads :
    /\ ForceN(t) = high[t]
    /\ ForceN(t) > 0 => Force(t) = said[ForceN(t)].model

\* No model is sent what another model thought as its own thinking.
NoForeignThought == ~foreign

\* The mark on an answer is the model that gave it.
MarkedByItsMaker == \A t \in Threads : made[t] = maker[t]

\* The coordinator never resolves a thread whose result the person has not seen, and none comes to light afterwards.
UnseenNeverResolved == \A t \in Threads : (kept[t] = "resolved" /\ by[t] = "agent") => ~news[t]

\* Nothing that is resolved runs.
ResolvedRunsNothing == \A t \in Threads : kept[t] = "resolved" => (~work[t] /\ flight[t] = NoFlight)

\* An answer to a request that was interrupted, resolved away or lost with the app is never taken.
NothingLateIsTaken == ~lateTaken

\* What the coordinator was told is in force, is: that instruction or a newer one.
ToldIsSaved == \A t \in Threads : unsaved = {} => acked[t] <= ForceN(t)
ToldIsWritten == \A t \in Threads : crashes > 0 => acked[t] <= ForceN(t)

TypeOK ==
  /\ clock \in 0..MaxSaid
  /\ \A t \in Threads : chosen[t] \in Models /\ kept[t] \in {"open", "resolved"} /\ work[t] \in BOOLEAN
  /\ only \in Models
=============================================================================
