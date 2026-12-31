----------------------------- MODULE KernelLane -----------------------------
(***************************************************************************)
(* Who has the modelling kernel, for how long, and who is told what, when  *)
(* a job in it may never end and may never ask whether to stop. README.md  *)
(* beside this file says what is checked and maps each action to the code. *)
(*                                                                         *)
(* A HOLDER is whoever can want kernel work: the person (what the screen   *)
(* shows) and each thread of agents. A holder takes one STEP at a time (a  *)
(* tool, or the check at the end of a turn). A step that needs the kernel  *)
(* asks for a KEY, which stands for everything that goes into the work:    *)
(* the kind of question and every byte it reads. Two asks with one key are *)
(* equal questions.                                                        *)
(*                                                                         *)
(* A JOB is the work for one key. It has the holders that want it, the     *)
(* time it may take (its budget) and the time it has had. One job at a     *)
(* time is in the LANE, which is the one thread that may be inside the     *)
(* kernel. A holder goes on wanting the job after its step was answered    *)
(* "not finished": only its stop, another ask of its own, or the job's end *)
(* takes it out.                                                           *)
(*                                                                         *)
(* THE KERNEL is not trusted. A job needs Takes ticks, or never ends when  *)
(* its key is in Endless. When that time has passed the kernel may say so  *)
(* (Ends), at any later moment or never. Asked to stop, a job whose key is *)
(* not in Deaf may give the lane back (Heeds), at any later moment or      *)
(* never. A job whose key is in Deaf never does. No fairness is assumed of *)
(* either action in any configuration.                                     *)
(*                                                                         *)
(* THE CLOCK is the action Tick: one unit of the app's running time. The   *)
(* machine counts in ticks and never reads a time of day. Everything the   *)
(* machine does on its own it does in the step of the event that causes    *)
(* it, as the pure function in core/src/protocol/lane.rs does.             *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch. Today's app is all of the      *)
(* second values of Due, Budget, Leave, Pick, Memory, Flight and Drop.     *)
(*   Due     "kept":    a step is answered when its time is over           *)
(*           "none":    a step waits until the job ends                    *)
(*   Budget  "kept":    a job that has had its time is told to stop        *)
(*           "none":    a job runs for as long as the kernel likes         *)
(*   Leave   "park":    a job that does not give the lane back within      *)
(*                      Grace ticks of a stop is left behind on its thread *)
(*                      and the lane goes on with a new one                *)
(*           "trust":   the lane waits for the kernel to heed the stop     *)
(*   Pick    "person":  the person's job goes first and takes the lane     *)
(*                      from an agent's                                    *)
(*           "fifo":    first come, first served                           *)
(*   Memory  "budget":  how long a key ran without ending is remembered,   *)
(*                      also over a restart, and an ask that allows no     *)
(*                      more time is answered from that at once            *)
(*           "none":    nothing is remembered                              *)
(*           "forever": a key that once took too long is never run again   *)
(*   Flight  "one":     an ask joins the job its key has                   *)
(*           "each":    every ask gets a job of its own                    *)
(*   Tell    "all":     the end of a job answers every step that waits for *)
(*                      its key                                            *)
(*           "asker":   it answers one of them                             *)
(*   Drop    "last":    a job ends when the last holder that wants it goes *)
(*           "none":    it goes on, in front of everybody                  *)
(*           "any":     it ends when any holder that wants it goes         *)
(*   Start   "returned": the next job starts when the kernel has given the *)
(*                      lane back, or the thread was left behind           *)
(*           "asked":   it starts as soon as the stop was asked            *)
(*   Wait    "step":    the end of a step's time ends the step only        *)
(*           "job":     the holder then wants the job no more              *)
(*   Way     "once":    a job makes way for the person one time            *)
(*           "always":  as often as the person asks for something          *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Holders,     \* the person and the threads
          Person,      \* which of them is the person
          Keys,
          Takes,       \* the ticks a job needs that ends
          Endless,     \* the keys whose job never ends
          Deaf,        \* the keys whose job never asks whether to stop
          Within,      \* the ticks a step waits
          Budgets,     \* the times a job may be allowed, in ticks
          Grace,       \* the ticks between a stop and leaving the thread behind
          MaxLeft,     \* threads that may be left behind; one more and the kernel is gone until a restart
          MaxPerson, MaxDrops, MaxRestarts,
          Due, Budget, Leave, Pick, Memory, Flight, Tell, Drop, Start, Wait, Way

VARIABLES wait,     \* for each holder its step that waits: the key, the time it allows the job, and its age
          queue,    \* the jobs that wait for the lane, the next one first
          cur,      \* the job in the lane, or NoJob
          olds,     \* jobs that are still inside the kernel although the lane was given to another
          slow,     \* what is remembered: for each key the ticks it ran without ending, on disk
          done,     \* the keys whose answer is at hand
          behind,   \* threads left behind since the app started
          gone,     \* the kernel takes no more work until a restart
          \* The rest only records what happened, so that the properties can speak of it.
          proven,   \* for each key the most ticks it really ran without ending
          bad,      \* what went wrong, by name
          counts    \* how often the person asked, a holder was dropped and the app restarted

vars == <<wait, queue, cur, olds, slow, done, behind, gone, proven, bad, counts>>

NoWait == [k |-> "-", b |-> 0, age |-> 0]
NoJob == [k |-> "-", b |-> 0, ran |-> 0, for |-> {}, way |-> FALSE, st |-> "-", why |-> "-", since |-> 0]
On(w) == w.k # "-"
Max(x, y) == IF x > y THEN x ELSE y
Min(x, y) == IF x < y THEN x ELSE y
Least(S) == CHOOSE x \in S : \A y \in S : x <= y
Most(S) == CHOOSE x \in S : \A y \in S : x >= y
\* No count needs to go beyond this to be told apart.
Cap == Most(Budgets) + Grace + 2
\* The ticks a job needs. An endless one needs more than it can ever have.
Need == [k \in Keys |-> IF k \in Endless THEN Cap + 1 ELSE Takes]

Without(q, i) == [j \in 1..(Len(q) - 1) |-> IF j < i THEN q[j] ELSE q[j + 1]]
\* A queue without some holders. A job that nobody wants is taken out, unless jobs go on without anybody.
Stripped(q, hs) ==
  LET less == [i \in 1..Len(q) |-> [q[i] EXCEPT !.for = @ \ hs]]
  IN IF Drop = "none" THEN less ELSE SelectSeq(less, LAMBDA j : j.for # {})
PersonAt(q) == {i \in 1..Len(q) : Person \in q[i].for}
NextIndex(q) == IF Pick = "person" /\ PersonAt(q) # {} THEN Least(PersonAt(q)) ELSE 1
Running(j) == [k |-> j.k, b |-> j.b, ran |-> j.ran, for |-> j.for, way |-> j.way, st |-> "running", why |-> "-", since |-> 0]
Queued(c) == [k |-> c.k, b |-> c.b, ran |-> c.ran, for |-> c.for, way |-> c.way]

\* What is remembered of a key that ran for `ran` ticks without ending.
Remembered(sl, k, ran) == IF Memory = "none" THEN sl ELSE [sl EXCEPT ![k] = Max(@, ran)]
\* The steps that this answers: those that wait for the key and allow it no more time than it had.
Settled(w, k, ran) == IF Memory = "none" THEN {} ELSE {h \in Holders : w[h].k = k /\ w[h].b <= ran}
\* A queue without the jobs that this answers.
Unasked(q, k, ran) == IF Memory = "none" THEN q ELSE SelectSeq(q, LAMBDA j : ~(j.k = k /\ j.b <= ran))

\* What the machine does on its own after any event: it stops the job in the lane when nobody wants it, when it has
\* had its time or when the person waits, and it gives a free lane to the next job. `q`, `c`, `o`, `bd`, `sl` and
\* `pv` are the queue, the lane, the jobs beside it, what went wrong, what is remembered and what is true, as the
\* event left them. That a job had its time and did not end is written down when the stop is asked, not when the
\* kernel heeds it: the app can be ended in between.
RECURSIVE Settle(_, _, _, _, _, _, _)
Settle(q, c, o, bd, sl, pv, g) ==
  LET same == [q |-> q, c |-> c, o |-> o, bd |-> bd, sl |-> sl, pv |-> pv]
      stopFor(why) ==
        LET sl1 == IF why = "budget" THEN Remembered(sl, c.k, c.ran) ELSE sl
            pv1 == IF why = "budget" THEN [pv EXCEPT ![c.k] = Max(@, c.ran)] ELSE pv
        IN IF Start = "asked"
           THEN Settle(q, NoJob, o + 1, bd, sl1, pv1, g)
           ELSE [q |-> q, c |-> [c EXCEPT !.st = "stopping", !.why = why, !.since = 0], o |-> o,
                 bd |-> IF why = "person" /\ c.way THEN bd \cup {"way twice"} ELSE bd, sl |-> sl1, pv |-> pv1]
  IN IF g THEN same
     ELSE IF c = NoJob
     THEN IF q = <<>> THEN same
          ELSE LET i == NextIndex(q)
                   j == q[i]
               IN Settle(Without(q, i), Running(j), o,
                         bd \cup (IF j.b <= pv[j.k] THEN {"ran again"} ELSE {})
                            \cup (IF Person \notin j.for /\ PersonAt(q) # {} THEN {"agent first"} ELSE {}), sl, pv, g)
     ELSE IF c.st # "running" THEN same
     ELSE IF c.for = {} /\ Drop # "none" THEN stopFor("nobody")
     ELSE IF Budget = "kept" /\ c.ran >= c.b THEN stopFor("budget")
     ELSE IF Pick = "person" /\ Person \notin c.for /\ PersonAt(q) # {} /\ (~c.way \/ Way = "always") THEN stopFor("person")
     ELSE same

Becomes(s) == queue' = s.q /\ cur' = s.c /\ olds' = s.o /\ bad' = s.bd /\ slow' = s.sl /\ proven' = s.pv

\* A holder begins a step that needs the kernel for key k and allows the job b ticks.
Ask(h, k, b) ==
  /\ ~gone /\ ~On(wait[h]) /\ k \notin done
  /\ h = Person => counts.person < MaxPerson
  /\ LET refused == (Memory = "budget" /\ slow[k] >= b) \/ (Memory = "forever" /\ slow[k] > 0)
         \* It wants this now, and nothing else.
         others == [i \in 1..Len(queue) |-> IF queue[i].k # k THEN [queue[i] EXCEPT !.for = @ \ {h}] ELSE queue[i]]
         q1 == IF Drop = "none" THEN others ELSE SelectSeq(others, LAMBDA j : j.for # {})
         c1 == IF cur # NoJob /\ cur.k # k THEN [cur EXCEPT !.for = @ \ {h}] ELSE cur
         \* A job that only makes way for the person goes on afterwards, so it is joined too.
         inLane == Flight = "one" /\ c1 # NoJob /\ c1.k = k /\ (c1.st = "running" \/ c1.why = "person")
         at == {i \in 1..Len(q1) : q1[i].k = k}
         inQueue == Flight = "one" /\ ~inLane /\ at # {}
         c2 == IF inLane THEN [c1 EXCEPT !.for = @ \cup {h}, !.b = Max(@, b)] ELSE c1
         q2 == IF inLane THEN q1
               ELSE IF inQueue THEN [q1 EXCEPT ![Least(at)] = [@ EXCEPT !.for = @ \cup {h}, !.b = Max(@, b)]]
               ELSE Append(q1, [k |-> k, b |-> b, ran |-> 0, for |-> {h}, way |-> FALSE])
     IN IF refused
        THEN \* Answered at once from what is remembered. Nothing begins.
             /\ bad' = bad \cup (IF b > proven[k] THEN {"refused untried"} ELSE {})
             /\ UNCHANGED <<wait, queue, cur, olds, slow, proven, counts>>
        ELSE /\ wait' = [wait EXCEPT ![h] = [k |-> k, b |-> b, age |-> 0]]
             /\ counts' = IF h = Person THEN [counts EXCEPT !.person = @ + 1] ELSE counts
             /\ Becomes(Settle(q2, c2, olds, bad, slow, proven, gone))
  /\ UNCHANGED <<done, behind, gone>>

\* One unit of running time passes. Steps whose time is over are answered, and a job that did not give the lane back
\* in time is left behind.
Tick ==
  LET aged == [h \in Holders |-> IF On(wait[h]) THEN [wait[h] EXCEPT !.age = Min(@ + 1, Within + 1)] ELSE wait[h]]
      late == IF Due = "kept" THEN {h \in Holders : On(aged[h]) /\ aged[h].age >= Within} ELSE {}
      w1 == [h \in Holders |-> IF h \in late THEN NoWait ELSE aged[h]]
      leaving == IF Wait = "job" THEN late ELSE {}
      q1 == Stripped(queue, leaving)
      c1 == IF cur = NoJob THEN cur
            ELSE [cur EXCEPT !.ran = Min(@ + 1, Cap), !.for = @ \ leaving,
                             !.since = IF cur.st = "stopping" THEN Min(@ + 1, Grace + 1) ELSE @]
      leaves == c1 # NoJob /\ c1.st = "stopping" /\ c1.since >= Grace /\ Leave = "park"
      isGone == leaves /\ behind + 1 > MaxLeft
      \* Whoever wanted the job that is left behind is told so, and so is whoever asks for no more time than it had.
      told == IF leaves THEN {h \in Holders : h \in c1.for} \cup Settled(w1, c1.k, c1.ran) ELSE {}
      w2 == [h \in Holders |-> IF isGone \/ (h \in told /\ w1[h].k = c1.k) THEN NoWait ELSE w1[h]]
      q2 == IF isGone THEN <<>> ELSE IF leaves THEN Unasked(q1, c1.k, c1.ran) ELSE q1
      \* A job that has had its time is written down at that moment, whatever it is stopping for.
      had == c1 # NoJob /\ Budget = "kept" /\ c1.ran >= c1.b
      sl1 == IF leaves \/ had THEN Remembered(slow, c1.k, c1.ran) ELSE slow
      pv1 == IF leaves \/ had THEN [proven EXCEPT ![c1.k] = Max(@, c1.ran)] ELSE proven
  IN /\ wait' = w2
     /\ behind' = IF leaves THEN behind + 1 ELSE behind
     /\ gone' = (gone \/ isGone)
     /\ Becomes(Settle(q2, IF leaves THEN NoJob ELSE c1, olds, bad, sl1, pv1, gone \/ isGone))
     /\ UNCHANGED <<done, counts>>

\* The kernel says that the job in the lane is finished.
Ends ==
  /\ cur # NoJob /\ cur.ran >= Need[cur.k]
  /\ LET k == cur.k
         waiting == {h \in Holders : On(wait[h]) /\ wait[h].k = k}
         told == IF Tell = "all" \/ waiting = {} THEN waiting ELSE {CHOOSE h \in waiting : TRUE}
         \* The answer is at hand, so no other job for the key is needed.
         q1 == IF Flight = "one" THEN SelectSeq(queue, LAMBDA j : j.k # k) ELSE queue
     IN /\ wait' = [h \in Holders |-> IF h \in told THEN NoWait ELSE wait[h]]
        /\ done' = done \cup {k}
        /\ Becomes(Settle(q1, NoJob, olds, bad, slow, proven, gone))
  /\ UNCHANGED <<behind, gone, counts>>

\* The kernel gives the lane back because it was asked to stop. How long the job ran without ending is true whatever
\* it was stopped for, so it is remembered, and answers whoever allows it no more time than that.
Heeds ==
  /\ cur # NoJob /\ cur.st = "stopping" /\ cur.k \notin Deaf /\ cur.ran < Need[cur.k]
  /\ LET k == cur.k
         \* It may have had its time while it was stopping for another reason.
         over == cur.why = "budget" \/ (Budget = "kept" /\ cur.ran >= cur.b)
         told == Settled(wait, k, cur.ran) \cup (IF over THEN {h \in Holders : h \in cur.for /\ wait[h].k = k} ELSE {})
         q0 == Unasked(queue, k, cur.ran)
         \* A job that made way for the person is the next after the person's, and begins again: the kernel keeps
         \* nothing of a job it left, and the time a job is allowed is time in one piece.
         q1 == IF cur.why = "person" /\ ~over /\ cur.for # {} THEN <<[Queued(cur) EXCEPT !.ran = 0, !.way = TRUE]>> \o q0 ELSE q0
     IN /\ wait' = [h \in Holders |-> IF h \in told THEN NoWait ELSE wait[h]]
        /\ Becomes(Settle(q1, NoJob, olds, bad, Remembered(slow, k, cur.ran), [proven EXCEPT ![k] = Max(@, cur.ran)], gone))
  /\ UNCHANGED <<done, behind, gone, counts>>

\* A job beside the lane leaves the kernel at last.
OldReturns == olds > 0 /\ olds' = olds - 1 /\ UNCHANGED <<wait, queue, cur, slow, done, behind, gone, proven, bad, counts>>

\* A holder is stopped: a thread by the person or by its starter, everybody when the project is paused or closed.
Dropped(h) ==
  /\ counts.drops < MaxDrops
  /\ On(wait[h]) \/ (cur # NoJob /\ h \in cur.for) \/ (\E i \in 1..Len(queue) : h \in queue[i].for)
  /\ LET shared(j) == h \in j.for /\ j.for # {h}
         cutQueue == {i \in 1..Len(queue) : shared(queue[i])}
         cutLane == cur # NoJob /\ cur.st = "running" /\ shared(cur)
         q1 == IF Drop = "any" THEN SelectSeq(queue, LAMBDA j : h \notin j.for) ELSE Stripped(queue, {h})
         c1 == IF cur = NoJob \/ h \notin cur.for THEN cur
               ELSE IF Drop = "any" THEN [cur EXCEPT !.for = {}] ELSE [cur EXCEPT !.for = @ \ {h}]
         cut == Drop = "any" /\ (cutQueue # {} \/ cutLane)
         \* Whoever waited for a job that was cut with the holder gets no answer from it.
         lost == IF Drop # "any" THEN {}
                 ELSE UNION ({queue[i].for : i \in cutQueue} \cup (IF cutLane THEN {cur.for} ELSE {}))
     IN /\ wait' = [x \in Holders |-> IF x = h \/ x \in lost THEN NoWait ELSE wait[x]]
        /\ Becomes(Settle(q1, c1, olds, bad \cup (IF cut THEN {"cut shared"} ELSE {}), slow, proven, gone))
  /\ counts' = [counts EXCEPT !.drops = @ + 1]
  /\ UNCHANGED <<done, behind, gone>>

\* The app is closed and opened, or the phone ends it. Only what is on disk is left.
Restart ==
  /\ counts.restarts < MaxRestarts
  /\ wait' = [h \in Holders |-> NoWait] /\ queue' = <<>> /\ cur' = NoJob /\ olds' = 0
  /\ done' = {} /\ behind' = 0 /\ gone' = FALSE
  \* A job that had all the time it was allowed and did not end is known to take longer, whether or not the app
  \* had written that down. One that was cut short by the restart is not: it had not had its time.
  /\ proven' = IF cur # NoJob /\ cur.ran >= cur.b THEN [proven EXCEPT ![cur.k] = Max(@, cur.ran)] ELSE proven
  /\ counts' = [counts EXCEPT !.restarts = @ + 1]
  /\ UNCHANGED <<slow, bad>>

Init ==
  /\ wait = [h \in Holders |-> NoWait] /\ queue = <<>> /\ cur = NoJob /\ olds = 0
  /\ slow = [k \in Keys |-> 0] /\ done = {} /\ behind = 0 /\ gone = FALSE
  /\ proven = [k \in Keys |-> 0] /\ bad = {}
  /\ counts = [person |-> 0, drops |-> 0, restarts |-> 0]

Next ==
  \/ \E h \in Holders, k \in Keys, b \in Budgets : Ask(h, k, b)
  \/ Tick \/ Ends \/ Heeds \/ OldReturns
  \/ \E h \in Holders : Dropped(h)
  \/ Restart

Spec == Init /\ [][Next]_vars
\* The clock runs. Nothing is assumed of the kernel, of the person or of the agents.
ClockSpec == Spec /\ WF_vars(Tick)

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
Jobs == {queue[i] : i \in 1..Len(queue)}

TypeOK ==
  /\ \A h \in Holders : wait[h] = NoWait \/ (wait[h].k \in Keys /\ wait[h].b \in Budgets /\ wait[h].age \in 0..(Within + 1))
  /\ \A j \in Jobs : j.k \in Keys /\ j.b \in Budgets /\ j.ran \in 0..Cap /\ j.for \subseteq Holders
  /\ cur = NoJob \/ (cur.k \in Keys /\ cur.b \in Budgets /\ cur.ran \in 0..Cap /\ cur.for \subseteq Holders
                     /\ cur.st \in {"running", "stopping"} /\ cur.since \in 0..(Grace + 1))
  /\ olds \in Nat /\ behind \in 0..(MaxLeft + 1) /\ gone \in BOOLEAN /\ done \subseteq Keys
  /\ gone => cur = NoJob /\ queue = <<>> /\ \A h \in Holders : ~On(wait[h])

\* 1. A step is answered within the time that was known when it began, whatever the kernel does.
AnsweredInTime == \A h \in Holders : On(wait[h]) => wait[h].age < Within

\* The standstill of 31 December 2026, as one state: a job that never ends had the lane for all the time it was
\* allowed, the app was closed and opened, and the same job has the lane again, and every holder, the person too,
\* has waited for longer than a step may, one of them for a job that would end. AnsweredInTime says more; this
\* names the incident.
StoodStill ==
  /\ counts.restarts > 0 /\ cur # NoJob /\ cur.k \in Endless /\ proven[cur.k] >= cur.b
  /\ \A h \in Holders : On(wait[h]) /\ wait[h].age >= Within
  /\ \E h \in Holders : wait[h].k \notin Endless
NeverStandsStill == ~StoodStill

\* A step that waits always has a job to wait for.
EveryWaitHasAJob ==
  \A h \in Holders : On(wait[h]) =>
    \/ cur # NoJob /\ cur.k = wait[h].k /\ h \in cur.for
    \/ \E j \in Jobs : j.k = wait[h].k /\ h \in j.for

\* 2. The person's job never waits behind an agent's that still has the lane to itself, unless that one made way for the
\* person before. It does so once, or a person who works on could keep it from ever coming to its end.
PersonNeverBehind == PersonAt(queue) # {} => cur = NoJob \/ Person \in cur.for \/ cur.st = "stopping" \/ cur.way
PersonFirst == "agent first" \notin bad
\* 2. And no job makes way for the person more than once.
WayOnce == "way twice" \notin bad

\* 2. A job has the lane to itself for no longer than it was allowed.
WithinBudget == cur # NoJob /\ cur.st = "running" => cur.ran < cur.b

\* 3. The lane is given back within Grace ticks of a stop, by the kernel or without it.
GivenBack == cur # NoJob /\ cur.st = "stopping" => cur.since < Grace
\* 3. Never two threads at work inside the kernel.
OneInKernel == olds = 0

\* 4. What ran for some time without ending is not run again with no more time than that, by whoever asks, also
\* after a restart.
NotRunAgain == "ran again" \notin bad
\* 4. And it is run again when more time is allowed than it ever had.
TriedAgain == "refused untried" \notin bad

\* 5. Equal questions have one job.
OneJobPerKey ==
  /\ \A i, j \in 1..Len(queue) : queue[i].k = queue[j].k => i = j
  /\ cur # NoJob /\ cur.st = "running" => \A j \in Jobs : j.k # cur.k

\* 6. Nothing runs that nobody wants, and nothing waits for the lane that nobody wants.
NobodyNothing == (cur # NoJob /\ cur.st = "running" => cur.for # {}) /\ \A j \in Jobs : j.for # {}
\* 6. And a job that somebody else still wants is not ended with a holder.
SharedSurvives == "cut shared" \notin bad

\* With a running clock every step is answered, and every job gets the lane or is no longer wanted.
Quiet == cur = NoJob /\ queue = <<>> /\ \A h \in Holders : ~On(wait[h])
EveryStepIsAnswered == \A h \in Holders : [](On(wait[h]) => <>~On(wait[h]))
EveryJobGetsTheLane == \A k \in Keys : []((\E j \in Jobs : j.k = k) => <>(\A j \in Jobs : j.k # k))
\* A job that needs longer than a step waits still comes to an end while its holder goes on wanting it: its answer,
\* or the knowledge that it ran for all the time the step allowed it and did not end. (Checked where no holder is
\* stopped and the app is not restarted: either ends the work, as it should.)
ComesToAnEnd ==
  \A k \in Keys, b \in Budgets :
    []((\E h \in Holders : On(wait[h]) /\ wait[h].k = k /\ wait[h].b = b) => <>(k \in done \/ slow[k] >= b \/ gone))
=============================================================================
