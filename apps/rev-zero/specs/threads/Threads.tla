------------------------------ MODULE Threads ------------------------------
(***************************************************************************)
(* The threads of one Rev0 project, the person, the coordinator and the    *)
(* models that answer in their own time. README.md beside this file says   *)
(* what holds and which code performs each action.                         *)
(*                                                                         *)
(* The rules themselves are pure functions in core/src/protocol            *)
(* (switching.rs, resolving.rs, status.rs, gathered.rs, agents.rs), proved *)
(* with Kani for every state. This model covers what Kani cannot see:      *)
(* things that happen in an order nobody chose, and that work comes to an  *)
(* end. The person gives an instruction while a request is under way. The  *)
(* coordinator carries out an older instruction after the person has       *)
(* chosen something else in the menu. A result arrives while the           *)
(* coordinator resolves the thread. A model refuses for good. The app is   *)
(* ended in the middle of the work. A thread reports after the person      *)
(* pressed Stop. The person writes in a thread while every seat is taken.  *)
(*                                                                         *)
(* Switches. The first value is the design, the second is a mistake that   *)
(* the model has to catch, or what the app did before.                     *)
(*   Order    "numbered": an instruction counts only if its number is      *)
(*                        higher than the one in force                     *)
(*            "last":     whatever arrives last counts                     *)
(*   Lookup   "named":    an agent's call has the number of the message    *)
(*                        that the person wrote, and the app checks the    *)
(*                        words in that message                            *)
(*            "newest":   the newest message that holds the words counts   *)
(*   Stamp    "sent":     an answer is marked with the model that its      *)
(*                        request went to                                  *)
(*            "arrival":  with the model in force when it arrives          *)
(*   Check    "apply":    whether the person has seen the result is looked *)
(*                        at when the thread is resolved                   *)
(*            "compose":  when the coordinator decides to resolve it       *)
(*   Quote    "newest":   the message that the coordinator names when it    *)
(*                        says that the person asked counts only while it  *)
(*                        is their newest word on the thread               *)
(*            "any":      it counts however old it is                      *)
(*   Late     "dropped":  an answer under an old ticket is dropped         *)
(*            "taken":    it is taken                                      *)
(*   Ack      "saved":    the coordinator is told "switched" after the     *)
(*                        switch is written down                           *)
(*            "first":    before                                           *)
(*   Refusal  "ends":     a model that refuses for good ends the thread's  *)
(*                        work as failed, unless the next request goes to  *)
(*                        another model, because the person has chosen one *)
(*                        since. Then the work goes on                     *)
(*            "blind":    it ends the work whatever they have chosen since *)
(*            "again":    the request is sent again (before)               *)
(*   Relaunch "offer":    work that the app left has one offer to go on    *)
(*            "silent":   it waits until the person writes somewhere, and  *)
(*                        nothing says so (before)                         *)
(*   Halt     "holds":    after Stop in the project's own conversation a   *)
(*                        report waits unread, and so does one that came   *)
(*                        just before the stop                             *)
(*            "wakes":    it wakes the coordinator (before)                *)
(*            "forgets":  what was unread at the stop is gone              *)
(*   Copy     "waits":    a copy of what the person writes in a thread     *)
(*                        waits with the reports after Stop                *)
(*            "wakes":    it is taken for their word to the coordinator    *)
(*                        and wakes it                                     *)
(*   Seating  "moving":   a thread gets a seat only while the project      *)
(*                        moves                                            *)
(*            "always":   also after the app was ended. The words that go  *)
(*                        to the seat then set everybody going             *)
(*   NoSeat   "waits":    words written in a thread that has no seat wait  *)
(*                        in it for the next free one                      *)
(*            "dropped":  they are dropped when every seat is taken        *)
(*                        (before)                                         *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Threads,
          Models,
          First,        \* the model of the project at first
          Out,          \* the models that refuse every request for good
          Seats,        \* how many threads have a seat at once
          MaxSaid,      \* how many instructions the person gives
          MaxTicket,    \* how many requests one thread sends
          MaxTries,     \* how often a request that got no answer is sent again
          MaxWrites,    \* how often the person writes in a conversation
          MaxCrashes,   \* how often the app is ended
          MaxResolves,  \* how often somebody sets out to resolve a thread
          Order, Lookup, Stamp, Check, Quote, Late, Ack, Refusal, Relaunch, Halt, Copy, Seating, NoSeat

None == "none"
NoFlight == [model |-> None, ticket |-> 0]

VARIABLES clock,      \* how many instructions the person has given
          said,       \* what each one says (kept to compare with)
          calls,      \* tool calls of the coordinator that are on their way
          chosen,     \* the own choice of each thread, or None: as in the project
          since,      \* the number of the instruction that it stands on
          usual,      \* the project's model
          usualSince,
          only,       \* "use only this", for every thread whose own choice is older. None: no such word holds
          onlySince,
          reached,    \* the numbers of the instructions that are written down
          acked,      \* the numbers that the coordinator was told are written down
          toAck,      \* switches that are written down and not yet answered: the app finds them again after it was ended
          unsaved,    \* switches that were answered and are not written down yet: lost when the app is ended
          work,       \* whether a turn of the thread is under way, or its words wait for a seat
          flight,     \* the request under way: the model it went to and its ticket, or NoFlight
          ticket,     \* the next ticket of each thread
          tries,      \* how often its request was sent again
          net,        \* requests whose answer is still to come
          made,       \* the mark on the thread's last answer
          maker,      \* the model that really gave it (kept to compare with)
          foreign,    \* a model was sent what another one thought as its own (kept to compare with)
          lateTaken,  \* an answer under an old ticket was taken (kept to compare with)
          failed,     \* its work ended because the model refused or did not answer
          blamed,     \* it ended so for a model that the next request would not have gone to (kept to compare with)
          kept,       \* open or resolved
          by,         \* who resolved it
          news,       \* a turn of it ended, or it failed, and the person has not seen it
          seated,     \* the threads that have a seat
          queued,     \* the person's words wait in it for a seat
          dropped,    \* words of the person's led to nothing (kept to compare with)
          coord,      \* the coordinator: "rest", "work", or "stopped" by the person
          unread,     \* the threads of which a report or a copy waits for the coordinator, until an answer to it is taken
          lost,       \* something that waited for the coordinator was thrown away (kept to compare with)
          woke,       \* a stopped coordinator went to work without a word of the person's (kept to compare with)
          suspended,  \* the app was ended in the middle of the work, and nobody has said to go on
          offered,    \* the offer to go on is shown
          unasked,    \* work that the app left went on without the person's word (kept to compare with)
          written,    \* how often the person has written in each thread
          overruled,  \* an agent resolved a thread over words that the person wrote in it afterwards (kept to compare with)
          writes, crashes, resolves

models == <<clock, said, calls, chosen, since, usual, usualSince, only, onlySince, reached, acked, toAck, unsaved>>
runs == <<work, flight, ticket, tries, net, made, maker, foreign, lateTaken, failed, blamed>>
shelf == <<kept, by, news>>
room == <<seated, queued, dropped>>
lead == <<coord, unread, lost, woke>>
app == <<suspended, offered, unasked>>
counts == <<written, overruled, writes, crashes, resolves>>
vars == <<models, runs, shelf, room, lead, app, counts>>

Max(S) == IF S = {} THEN 0 ELSE CHOOSE n \in S : \A o \in S : o <= n

\* The model that the thread's next request goes to, as model_in_force says: "only this" where the person said so
\* after the thread's own choice, otherwise its own choice, otherwise the project's model.
Limited(t) == only # None /\ onlySince > since[t]
Force(t) == IF Limited(t) THEN only ELSE IF chosen[t] # None THEN chosen[t] ELSE usual

Init ==
  /\ clock = 0
  /\ said = [n \in 1..MaxSaid |-> [k |-> "none", model |-> First, for |-> None]]
  /\ calls = {}
  /\ chosen = [t \in Threads |-> None]
  /\ since = [t \in Threads |-> 0]
  /\ usual = First /\ usualSince = 0
  /\ only = None /\ onlySince = 0
  /\ reached = {} /\ acked = {} /\ toAck = {} /\ unsaved = {}
  /\ work = [t \in Threads |-> FALSE]
  /\ flight = [t \in Threads |-> NoFlight]
  /\ ticket = [t \in Threads |-> 1]
  /\ tries = [t \in Threads |-> 0]
  /\ net = {}
  /\ made = [t \in Threads |-> None]
  /\ maker = [t \in Threads |-> None]
  /\ foreign = FALSE
  /\ lateTaken = FALSE
  /\ failed = [t \in Threads |-> FALSE]
  /\ blamed = FALSE
  /\ kept = [t \in Threads |-> "open"]
  /\ by = [t \in Threads |-> None]
  /\ news = [t \in Threads |-> FALSE]
  /\ seated = {}
  /\ queued = [t \in Threads |-> FALSE]
  /\ dropped = FALSE
  /\ coord = "rest" /\ unread = {} /\ lost = FALSE /\ woke = FALSE
  /\ suspended = FALSE /\ offered = FALSE /\ unasked = FALSE
  /\ written = [t \in Threads |-> 0] /\ overruled = FALSE
  /\ writes = 0 /\ crashes = 0 /\ resolves = 0

\* ---------------------------------------------------------------- models ----

Kinds == {"one", "new", "all", "lift"}

\* Whether a number is newer than the one in force.
Newer(n, s) == Order = "last" \/ n > s

\* Whether an instruction changes what is in force for its own scope (SwitchMeets::Switched or Waits).
Takes(n, k, t) ==
  CASE k = "one" -> Newer(n, since[t])
    [] k = "new" -> Newer(n, usualSince)
    [] OTHER -> Newer(n, onlySince) \/ (k = "all" /\ Newer(n, usualSince))

\* The switch itself, as switch_step does it.
\*   "one":  the thread's own choice.
\*   "new":  the project's model. It lifts "only this" from before.
\*   "all":  "use only this", which is the project's model too. After the word that lifted it, it is only that.
\*   "lift": "any model again". Every thread has its own choice back.
Switched(n, k, t, m) ==
  CASE k = "one" ->
         /\ IF Newer(n, since[t])
              THEN chosen' = [chosen EXCEPT ![t] = m] /\ since' = [since EXCEPT ![t] = n]
              ELSE UNCHANGED <<chosen, since>>
         /\ UNCHANGED <<usual, usualSince, only, onlySince>>
    [] k = "new" ->
         /\ IF Newer(n, usualSince)
              THEN /\ usual' = m /\ usualSince' = n
                   /\ IF onlySince < n THEN only' = None /\ onlySince' = n ELSE UNCHANGED <<only, onlySince>>
              ELSE UNCHANGED <<usual, usualSince, only, onlySince>>
         /\ UNCHANGED <<chosen, since>>
    [] k = "all" ->
         /\ IF Newer(n, onlySince)
              THEN only' = m /\ onlySince' = n /\ usual' = m /\ usualSince' = n
              ELSE IF Newer(n, usualSince)
                     THEN usual' = m /\ usualSince' = n /\ UNCHANGED <<only, onlySince>>
                     ELSE UNCHANGED <<usual, usualSince, only, onlySince>>
         /\ UNCHANGED <<chosen, since>>
    [] OTHER ->
         /\ IF Newer(n, onlySince) THEN only' = None /\ onlySince' = n ELSE UNCHANGED <<only, onlySince>>
         /\ UNCHANGED <<chosen, since, usual, usualSince>>

Instruction(k, t, m) == [k |-> k, model |-> m, for |-> t]

\* The person's own hand: a model in a thread's menu ("one"), in the project's settings ("new"), or "only this" and its
\* lifting there. It has the next number and is taken at once: it is their newest word.
Hand(k, t, m) ==
  /\ clock < MaxSaid
  /\ (k = "one") = (t # None)
  /\ clock' = clock + 1
  /\ said' = [said EXCEPT ![clock + 1] = Instruction(k, t, m)]
  /\ Switched(clock + 1, k, t, m)
  /\ reached' = reached \cup {clock + 1}
  /\ UNCHANGED <<calls, acked, toAck, unsaved, runs, shelf, room, lead, app, counts>>

\* The person writes to the coordinator what they want. The coordinator carries it out with its tool, some time later.
\* The message has its number, and the coordinator reads it with the message.
Tell(k, t, m) ==
  /\ clock < MaxSaid
  /\ (k = "one") = (t # None)
  /\ clock' = clock + 1
  /\ said' = [said EXCEPT ![clock + 1] = Instruction(k, t, m)]
  /\ calls' = calls \cup {[kind |-> "switch", k |-> k, for |-> t, model |-> m, n |-> clock + 1, seen |-> FALSE, asked |-> FALSE]}
  /\ UNCHANGED <<chosen, since, usual, usualSince, only, onlySince, reached, acked, toAck, unsaved, runs, shelf, room, lead, app, counts>>

\* The numbers that a call may be given: the one it names, or (the mistake) that of any later message, which may hold
\* the same words.
Numbers(c) == IF Lookup = "named" THEN {c.n} ELSE c.n..clock

\* The coordinator's switch arrives. In the design it is written down, and then answered. One that is refused changes
\* nothing. The coordinator is told so and asks the person in its reply, and what they write then is a new instruction
\* (Tell).
Switch(c) ==
  /\ c \in calls /\ c.kind = "switch" /\ Ack = "saved"
  /\ calls' = calls \ {c}
  /\ \E n \in Numbers(c) :
       /\ Switched(n, c.k, c.for, c.model)
       /\ toAck' = IF Takes(n, c.k, c.for) THEN toAck \cup {c} ELSE toAck
  /\ reached' = reached \cup {c.n}
  /\ UNCHANGED <<clock, said, acked, unsaved, runs, shelf, room, lead, app, counts>>

\* The answer to its tool. After the app was ended the call is found without an answer and run again, which changes
\* nothing and answers the same.
Answer(c) ==
  /\ c \in toAck
  /\ toAck' = toAck \ {c}
  /\ acked' = acked \cup {c.n}
  /\ UNCHANGED <<clock, said, calls, chosen, since, usual, usualSince, only, onlySince, reached, unsaved, runs, shelf, room, lead, app, counts>>

\* The mistake: answered first, written down later.
AnswerFirst(c) ==
  /\ c \in calls /\ c.kind = "switch" /\ Ack = "first"
  /\ calls' = calls \ {c}
  /\ acked' = acked \cup {c.n}
  /\ unsaved' = unsaved \cup {c}
  /\ UNCHANGED <<clock, said, chosen, since, usual, usualSince, only, onlySince, reached, toAck, runs, shelf, room, lead, app, counts>>

SaveLater(c) ==
  /\ c \in unsaved
  /\ unsaved' = unsaved \ {c}
  /\ Switched(c.n, c.k, c.for, c.model)
  /\ reached' = reached \cup {c.n}
  /\ UNCHANGED <<clock, said, calls, acked, toAck, runs, shelf, room, lead, app, counts>>

\* ------------------------------------------------------------------ seats ----

HasRoom == Cardinality(seated) < Seats \/ \E u \in seated : ~work[u]

\* The seats when `t` gets one: a free one, or that of a thread at rest, which is set aside.
SeatedWith(t) ==
  IF Cardinality(seated) < Seats THEN seated \cup {t}
  ELSE (seated \ {CHOOSE u \in seated : ~work[u]}) \cup {t}

\* A thread whose words wait is seated as soon as there is room, and its words go to it. While the project was left that
\* would set everybody going, so it waits for the person's word with all the others.
Seat(t) ==
  /\ queued[t] /\ HasRoom /\ (suspended => Seating = "always")
  /\ seated' = SeatedWith(t)
  /\ queued' = [queued EXCEPT ![t] = FALSE]
  /\ suspended' = FALSE /\ offered' = FALSE
  /\ unasked' = (unasked \/ suspended)
  /\ UNCHANGED <<models, runs, shelf, dropped, lead, counts>>

\* ------------------------------------------------------------ coordinator ----

\* Something for the coordinator: a report, when a thread's work ended, well or not, or a copy of what the person wrote in a
\* thread. At rest it goes to work for it. At work it reads it at its next step. One that the person stopped stays as it
\* is, and what came waits.
Hears(t, wakes) ==
  /\ UNCHANGED lost
  /\ IF coord = "stopped" /\ ~wakes
       THEN unread' = unread \cup {t} /\ UNCHANGED <<coord, woke>>
       ELSE IF coord = "work"
              THEN unread' = unread \cup {t} /\ UNCHANGED <<coord, woke>>
              ELSE coord' = "work" /\ woke' = (woke \/ coord = "stopped") /\ unread' = unread \cup {t}
Reports(t) == Hears(t, Halt = "wakes")

\* A request that carried what arrived is answered. Before that nothing of it is read, also when the request is under way.
CoordReads ==
  /\ coord = "work" /\ ~suspended /\ unread # {}
  /\ unread' = {}
  /\ UNCHANGED <<models, runs, shelf, room, coord, lost, woke, app, counts>>

\* It ends only when it has read everything.
CoordEnds ==
  /\ coord = "work" /\ ~suspended /\ unread = {}
  /\ coord' = "rest"
  /\ UNCHANGED <<models, runs, shelf, room, unread, lost, woke, app, counts>>

\* Stop in the project's own conversation, or a failure of the coordinator's own model: it rests alike. The threads go on,
\* and what it has not read stays unread, what the request under way carried too.
StopCoord ==
  /\ coord = "work"
  /\ coord' = "stopped"
  /\ IF Halt = "forgets" THEN unread' = {} /\ lost' = (lost \/ unread # {}) ELSE UNCHANGED <<unread, lost>>
  /\ UNCHANGED <<models, runs, shelf, room, woke, app, counts>>

\* The person writes there. Its next request carries what waited too, and work that the app left goes on.
WriteMain ==
  /\ writes < MaxWrites
  /\ writes' = writes + 1
  /\ coord' = "work"
  /\ suspended' = FALSE /\ offered' = FALSE
  /\ UNCHANGED <<models, runs, shelf, room, unread, lost, woke, unasked, written, overruled, crashes, resolves>>

\* --------------------------------------------------------------- requests ----

\* A thread at work sends its next request, to the model in force now. What its last answer thought goes back as a
\* thought when the mark on that answer is this model.
Send(t) ==
  /\ work[t] /\ t \in seated /\ ~suspended /\ flight[t] = NoFlight /\ ticket[t] <= MaxTicket
  /\ flight' = [flight EXCEPT ![t] = [model |-> Force(t), ticket |-> ticket[t]]]
  /\ net' = net \cup {[thread |-> t, model |-> Force(t), ticket |-> ticket[t]]}
  /\ ticket' = [ticket EXCEPT ![t] = @ + 1]
  /\ foreign' = (foreign \/ (made[t] = Force(t) /\ maker[t] # Force(t)))
  /\ UNCHANGED <<models, work, tries, made, maker, lateTaken, failed, blamed, shelf, room, lead, app, counts>>

Current(r) == flight[r.thread] # NoFlight /\ flight[r.thread].ticket = r.ticket

\* An answer arrives. `more`: the turn goes on with another request, while the model has any left. `front`: the person
\* is looking at the thread. Only the end of a turn is news, not words on the way.
Reply(r, more, front) ==
  /\ r \in net /\ r.model \notin Out
  /\ net' = net \ {r}
  /\ LET t == r.thread
         on == more /\ ticket[t] <= MaxTicket
     IN IF Current(r)
          THEN /\ made' = [made EXCEPT ![t] = IF Stamp = "sent" THEN r.model ELSE Force(t)]
               /\ maker' = [maker EXCEPT ![t] = r.model]
               /\ flight' = [flight EXCEPT ![t] = NoFlight]
               /\ tries' = [tries EXCEPT ![t] = 0]
               /\ work' = [work EXCEPT ![t] = on]
               /\ news' = [news EXCEPT ![t] = IF on THEN @ ELSE ~front]
               /\ IF on THEN UNCHANGED lead ELSE Reports(t)
               /\ UNCHANGED lateTaken
          ELSE IF Late = "taken"
                 THEN /\ made' = [made EXCEPT ![t] = IF Stamp = "sent" THEN r.model ELSE Force(t)]
                      /\ maker' = [maker EXCEPT ![t] = r.model]
                      /\ lateTaken' = TRUE
                      /\ UNCHANGED <<flight, tries, work, news, lead>>
                 ELSE UNCHANGED <<made, maker, lateTaken, flight, tries, work, news, lead>>
  /\ UNCHANGED <<models, ticket, foreign, failed, blamed, kept, by, room, app, counts>>

\* The work of a thread ends as failed. That is news, and its starter hears.
Fails(t) ==
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ failed' = [failed EXCEPT ![t] = TRUE]
  /\ tries' = [tries EXCEPT ![t] = 0]
  /\ news' = [news EXCEPT ![t] = TRUE]
  /\ Reports(t)

\* The request is sent again a limited number of times, and then the work ends as failed.
Retries(t) ==
  IF tries[t] < MaxTries
    THEN tries' = [tries EXCEPT ![t] = @ + 1] /\ UNCHANGED <<work, failed, news, lead>>
    ELSE Fails(t)

\* A model that is out refuses, for good. In the design that ends the thread's work as failed, and nothing is sent
\* until the person says. Where they have chosen another model since, the next request goes to that one, so the work
\* goes on, as often as after a request that got no answer. Before, the same request went out again.
Refuse(r) ==
  /\ r \in net /\ r.model \in Out
  /\ net' = net \ {r}
  /\ LET t == r.thread
     IN IF ~Current(r)
          THEN UNCHANGED <<work, flight, ticket, tries, failed, blamed, news, lead>>
          ELSE /\ flight' = [flight EXCEPT ![t] = NoFlight]
               /\ CASE Refusal = "again" -> ticket' = [ticket EXCEPT ![t] = @ - 1] /\ UNCHANGED <<work, tries, failed, blamed, news, lead>>
                    [] Refusal = "ends" /\ Force(t) # r.model -> Retries(t) /\ UNCHANGED <<ticket, blamed>>
                    [] OTHER -> Fails(t) /\ blamed' = (blamed \/ Force(t) # r.model) /\ UNCHANGED ticket
  /\ UNCHANGED <<models, made, maker, foreign, lateTaken, kept, by, room, app, counts>>

\* No answer comes.
Lost(r) ==
  /\ r \in net
  /\ net' = net \ {r}
  /\ LET t == r.thread
     IN IF ~Current(r)
          THEN UNCHANGED <<work, flight, tries, failed, news, lead>>
          ELSE flight' = [flight EXCEPT ![t] = NoFlight] /\ Retries(t)
  /\ UNCHANGED <<models, ticket, made, maker, foreign, lateTaken, blamed, kept, by, room, app, counts>>

\* The bound of this model: a thread that has used up its requests ends its turn.
Spent(t) ==
  /\ work[t] /\ t \in seated /\ ~suspended /\ flight[t] = NoFlight /\ ticket[t] > MaxTicket
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ news' = [news EXCEPT ![t] = TRUE]
  /\ Reports(t)
  /\ UNCHANGED <<models, flight, ticket, tries, net, made, maker, foreign, lateTaken, failed, blamed, kept, by, room, app, counts>>

\* The person interrupts the thread: it is idle, the request under way is void, and words that waited for a seat
\* stay in it as they are.
Interrupt(t) ==
  /\ work[t]
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ flight' = [flight EXCEPT ![t] = NoFlight]
  /\ queued' = [queued EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<models, ticket, tries, net, made, maker, foreign, lateTaken, failed, blamed, shelf, seated, dropped, lead, app, counts>>

\* The person writes in the thread, whatever it is doing. A resolved one is opened again. They have seen what is
\* there, an error is gone, and work that the app left goes on. A thread without a seat gets one, or its words wait. The
\* coordinator gets a copy.
Write(t) ==
  /\ writes < MaxWrites /\ ticket[t] <= MaxTicket
  /\ writes' = writes + 1
  /\ written' = [written EXCEPT ![t] = @ + 1]
  /\ kept' = [kept EXCEPT ![t] = "open"]
  /\ by' = [by EXCEPT ![t] = None]
  /\ news' = [news EXCEPT ![t] = FALSE]
  /\ failed' = [failed EXCEPT ![t] = FALSE]
  /\ suspended' = FALSE /\ offered' = FALSE
  /\ IF t \in seated
       THEN work' = [work EXCEPT ![t] = TRUE] /\ UNCHANGED room
       ELSE IF HasRoom
              THEN work' = [work EXCEPT ![t] = TRUE] /\ seated' = SeatedWith(t) /\ UNCHANGED <<queued, dropped>>
              ELSE IF NoSeat = "waits"
                     THEN work' = [work EXCEPT ![t] = TRUE] /\ queued' = [queued EXCEPT ![t] = TRUE] /\ UNCHANGED <<seated, dropped>>
                     ELSE dropped' = TRUE /\ UNCHANGED <<work, seated, queued>>
  /\ Hears(t, Copy = "wakes")
  /\ UNCHANGED <<models, flight, ticket, tries, net, made, maker, foreign, lateTaken, blamed, unasked, overruled, crashes, resolves>>

\* The person opens the thread and reads.
Open(t) ==
  /\ news[t]
  /\ news' = [news EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<models, runs, kept, by, room, lead, app, counts>>

\* -------------------------------------------------------------- resolving ----

Resolved(t, who) ==
  /\ kept' = [kept EXCEPT ![t] = "resolved"]
  /\ by' = [by EXCEPT ![t] = who]
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ flight' = [flight EXCEPT ![t] = NoFlight]
  /\ seated' = seated \ {t}
  /\ queued' = [queued EXCEPT ![t] = FALSE]

\* The coordinator decides to resolve a thread. `seen` is what it knows then. `asked`: the person told it to, and the
\* call names their message. `n`: how often they had written in the thread by then. It may be an old message.
Decide(t, asked, n) ==
  /\ kept[t] = "open" /\ resolves < MaxResolves /\ (asked \/ n = written[t])
  /\ resolves' = resolves + 1
  /\ ~\E c \in calls : c.kind = "resolve" /\ c.for = t
  /\ calls' = calls \cup {[kind |-> "resolve", k |-> "none", for |-> t, model |-> First, n |-> n, seen |-> ~news[t], asked |-> asked]}
  /\ UNCHANGED <<clock, said, chosen, since, usual, usualSince, only, onlySince, reached, acked, toAck, unsaved, runs, shelf, room, lead, app,
                 written, overruled, writes, crashes>>

\* Its tool call arrives. Resolving ends what runs, also in the middle of a turn. With the person's word it is their
\* own resolve, unless they have written in the thread since. Without, it is refused while something is unseen.
Resolve(c) ==
  /\ c \in calls /\ c.kind = "resolve"
  /\ calls' = calls \ {c}
  /\ LET holds == c.asked /\ (Quote = "any" \/ c.n = written[c.for])
     IN IF kept[c.for] = "open" /\ (holds \/ (IF Check = "apply" THEN ~news[c.for] ELSE c.seen))
          THEN Resolved(c.for, IF holds THEN "person" ELSE "agent") /\ overruled' = (overruled \/ (holds /\ c.n < written[c.for]))
          ELSE UNCHANGED <<kept, by, work, flight, seated, queued, overruled>>
  /\ UNCHANGED <<clock, said, chosen, since, usual, usualSince, only, onlySince, reached, acked, toAck, unsaved, ticket, tries, net, made, maker,
                 foreign, lateTaken, failed, blamed, news, dropped, lead, app, written, writes, crashes, resolves>>

\* The person resolves it: always.
PersonResolves(t) ==
  /\ kept[t] = "open" /\ resolves < MaxResolves
  /\ resolves' = resolves + 1
  /\ Resolved(t, "person")
  /\ news' = [news EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<models, ticket, tries, net, made, maker, foreign, lateTaken, failed, blamed, dropped, lead, app, written, overruled, writes, crashes>>

\* ------------------------------------------------------------------ the app ----

AtWork == (\E t \in Threads : work[t]) \/ coord = "work"

\* The app is ended and opened again. What was not written down is gone, and every request under way is void. Work
\* that was under way stands still, and in the design the project's own conversation offers to go on with it.
Crash ==
  /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1
  /\ unsaved' = {}
  /\ flight' = [t \in Threads |-> NoFlight]
  /\ suspended' = (suspended \/ AtWork)
  /\ offered' = IF Relaunch = "offer" THEN (suspended \/ AtWork) ELSE offered
  /\ UNCHANGED <<clock, said, calls, chosen, since, usual, usualSince, only, onlySince, reached, acked, toAck, work, ticket, tries, net, made,
                 maker, foreign, lateTaken, failed, blamed, shelf, room, lead, unasked, written, overruled, writes, resolves>>

\* The person taps "Go on".
GoOn ==
  /\ suspended /\ offered
  /\ suspended' = FALSE /\ offered' = FALSE
  /\ UNCHANGED <<models, runs, shelf, room, lead, unasked, counts>>

Answered(r) == (\E more \in BOOLEAN, front \in BOOLEAN : Reply(r, more, front)) \/ Refuse(r) \/ Lost(r)

Next ==
  \/ \E k \in Kinds, t \in Threads \cup {None}, m \in Models : Hand(k, t, m) \/ Tell(k, t, m)
  \/ \E c \in calls : Switch(c) \/ AnswerFirst(c) \/ Resolve(c)
  \/ \E c \in toAck : Answer(c)
  \/ \E c \in unsaved : SaveLater(c)
  \/ \E t \in Threads : Send(t) \/ Spent(t) \/ Seat(t) \/ Interrupt(t) \/ Write(t) \/ Open(t) \/ PersonResolves(t)
  \/ \E t \in Threads, asked \in BOOLEAN : \E n \in 0..written[t] : Decide(t, asked, n)
  \/ \E r \in net : Answered(r)
  \/ CoordReads \/ CoordEnds \/ StopCoord \/ WriteMain
  \/ Crash \/ GoOn

Spec == Init /\ [][Next]_vars

\* What is assumed of the world: an agent that can take its next step takes it, and every request is answered,
\* refused or lost in the end (the clock of `due_step` sees to that in the app). Nothing is assumed of the person.
Fair ==
  /\ \A t \in Threads : WF_vars(Send(t)) /\ WF_vars(Spent(t)) /\ WF_vars(Seat(t))
  /\ \A t \in Threads : WF_vars(\E r \in net : r.thread = t /\ Answered(r))
  /\ WF_vars(CoordReads) /\ WF_vars(CoordEnds)

FairSpec == Spec /\ Fair

\* ------------------------------------------------------------- what holds ----

\* What the person's instructions say, by their numbers alone, of those that are written down.
Level == {n \in reached : said[n].k \in {"new", "all", "lift"}}
Named == {n \in reached : said[n].k \in {"new", "all"}}
Own(t) == {n \in reached : said[n].k = "one" /\ said[n].for = t}
Meant(t) ==
  IF Max(Level) > Max(Own(t)) /\ said[Max(Level)].k = "all" THEN said[Max(Level)].model
  ELSE IF Own(t) # {} THEN said[Max(Own(t))].model
  ELSE IF Named # {} THEN said[Max(Named)].model
  ELSE First

\* The person's newest instruction for a thread is the one in force, in whatever order things arrived: "only this"
\* while it is their newest word for all, otherwise the thread's own choice, otherwise the project's model.
NewestWins == \A t \in Threads : Force(t) = Meant(t)

\* No model is sent what another model thought as its own thinking.
NoForeignThought == ~foreign

\* The mark on an answer is the model that gave it.
MarkedByItsMaker == \A t \in Threads : made[t] = maker[t]

\* The coordinator never resolves, of its own accord, a thread with something the person has not seen, and nothing
\* unseen comes to light in it afterwards.
UnseenNeverResolved == \A t \in Threads : (kept[t] = "resolved" /\ by[t] = "agent") => ~news[t]

\* An agent never resolves a thread with an older word of the person's over what they have written in it since.
NewerWordsStand == ~overruled

\* Nothing that is resolved runs, has a seat or waits for one.
ResolvedRunsNothing == \A t \in Threads : kept[t] = "resolved" => (~work[t] /\ flight[t] = NoFlight /\ t \notin seated /\ ~queued[t])

\* An answer to a request that was interrupted, resolved away or lost with the app is never taken.
NothingLateIsTaken == ~lateTaken

\* What the coordinator was told is written down, is.
ToldIsSaved == unsaved = {} => acked \subseteq reached
ToldIsWritten == crashes > 0 => acked \subseteq reached

\* After Stop in the project's own conversation nothing but the person's words there sets the coordinator to work: no
\* report, and not what they write in a thread.
StopHolds == ~woke

\* Nothing that waits for the coordinator is thrown away. It is read, or it waits.
NoReportIsLost == ~lost

\* A model that the person has left fails no thread: the work goes on with the one they chose.
NoModelTheyLeftFails == ~blamed

\* Work that the app left goes on only by the person's word.
OnlyThePersonGoesOn == ~unasked

\* Words of the person's always lead to work, at once or when a seat is free.
NothingWrittenIsDropped == ~dropped

\* Work that the app left always has its offer to go on.
SuspendedWorkIsOffered == (suspended /\ AtWork) => offered

\* Whatever is at work has something coming: an answer that is still to arrive, a step that it can take now, a seat
\* that it gets when work that is under way elsewhere has ended, or the offer to go on. Nothing is at work that nobody
\* will continue.
Owed(t) ==
  \/ suspended /\ offered
  \/ queued[t] /\ ~suspended /\ (HasRoom \/ \E u \in seated : work[u])
  \/ /\ t \in seated /\ ~suspended
     /\ \/ flight[t] = NoFlight
        \/ \E r \in net : r.thread = t /\ r.ticket = flight[t].ticket
WorkIsOwed == \A t \in Threads : work[t] => Owed(t)

\* Work comes to an end, or rests with the offer to go on. So does all of it together, for good, once the person
\* has said all they have to say.
Rests(t) == ~work[t] \/ (suspended /\ offered)
WorkEnds == \A t \in Threads : work[t] ~> Rests(t)
Quiet == (\A t \in Threads : Rests(t)) /\ (coord # "work" \/ (suspended /\ offered))
AllEnd == <>[]Quiet

\* A thread whose words wait for a seat gets one, unless it is resolved or interrupted first, or the app was ended
\* meanwhile and everything rests with the offer to go on.
SeatComes == \A t \in Threads : queued[t] ~> (~queued[t] \/ (suspended /\ offered))

TypeOK ==
  /\ clock \in 0..MaxSaid
  /\ \A t \in Threads : chosen[t] \in Models \cup {None} /\ kept[t] \in {"open", "resolved"} /\ work[t] \in BOOLEAN
  /\ only \in Models \cup {None} /\ usual \in Models
  /\ usualSince <= onlySince \/ Order = "last"
  /\ Cardinality(seated) <= Seats
  /\ \A t \in Threads : work[t] => (t \in seated \/ queued[t])
  /\ coord \in {"rest", "work", "stopped"}
=============================================================================
