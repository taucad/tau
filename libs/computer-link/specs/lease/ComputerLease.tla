---- MODULE ComputerLease ----
\* One cloud computer of one person and one project: who may wake it, what keeps it awake, how it sleeps, how it is
\* removed, where the sign-in rests and what the person is charged. Written from LC-D23 to LC-D25 and LC-I31 to LC-I35.
\*
\* The parties. The device asks through a relay that may drop, repeat and delay. The manager is our service: every step
\* of it is one write to its disk, so a crash between two steps loses nothing. The supplier runs the machine. It is slow,
\* may do a call again long after it was sent, may lose the image a sleeping machine was saved in, and may freeze a
\* machine that no lease of ours holds. The machine may crash, and nothing it says is believed.
\*
\* Every constant that is TRUE or FALSE is one guard of the design. TRUE is the design.
\* FALSE is the mistake that one witness configuration shows.
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  LeaseLength,      \* seconds a lease lasts when it is not renewed
  GrantLength,      \* seconds a grant lasts
  Cap,              \* seconds awake the person may be charged for
  MaxWakes,         \* how many wakes the manager accepts in one run of the model
  RequireGrant,     \* a request without a grant is refused
  MatchPerson,      \* a grant of another person is refused
  MatchProject,     \* a grant for another project is refused
  CheckEnd,         \* a grant that has ended is refused
  OneLeaseOnly,     \* a wake under a live lease opens no second lease
  SuspendWaits,     \* no suspend is sent while a lease is live
  AskBeforeLease,   \* a record that says "awake" is not believed: the supplier is asked before a lease is given
  WaitOutSuspend,   \* no lease is given while a suspend is on its way: a newer start call is answered first
  FenceCalls,       \* calls to the supplier are numbered, and it refuses one older than the newest it has done
  ColdPath,         \* a machine whose saved image is lost is started from cold
  LeaseEnds,        \* a lease that is not renewed ends by time
  SleepAfterLease,  \* the manager itself sends the suspend after a lease has ended
  RemovalEndsLease, \* recording a removal ends the lease in the same write
  RemovalIsFinal,   \* a removed computer is never made again, also by a wake that was on its way
  ConfirmRemoval,   \* the person is told "removed" only after the supplier has confirmed it
  WipeDisk,         \* removal deletes the sign-in disk
  MachineFirst,     \* removal deletes the machine first and its sign-in disk second
  CopyLeavesOut,    \* a copy or checkpoint leaves out the sign-in disk
  ImageStaysHome,   \* a copy or checkpoint leaves out the image a sleeping machine was saved in
  TemplateNever,    \* a template is made only of a machine that was never signed in, not of one that is signed out now
  ClipLease,        \* a lease is never longer than what is left below the cap
  TailIsOurs,       \* awake seconds after the lease has ended are not charged to the person
  CountOnce,        \* each second has its own number in the bill, so that writing it again changes nothing
  MeterFromLease    \* seconds are counted from the manager's lease, never from what the machine says

VARIABLES
  rec,        \* the manager's record of the machine
  sent,       \* every call ever sent to the supplier, in order; the place is the call's number
  seen,       \* the highest number the supplier has done
  vm,         \* what the machine really is, at the supplier
  live,       \* the live leases: the number of the start that opened each, and the seconds left
  wakes,      \* wakes accepted so far
  grant,      \* seconds left of this person's grant for this project
  ticket,     \* a turn given to the machine and not begun yet: the number of its lease, or 0
  work,       \* the turn that runs in the machine: the number of its lease, or 0
  removed,    \* the manager has recorded the removal
  told,       \* the person has been told that the computer is removed
  disk,       \* the sign-in disk holds a sign-in
  ever,       \* this machine has been signed in at some time
  used,       \* seconds the manager has counted
  real,       \* only watches: seconds that were truly awake under a lease
  posted,     \* seconds written into the person's bill
  ungranted, givenLate, beganLate, copied, tainted   \* only watch: a forbidden thing has happened

machine == <<rec, sent, seen, vm, live, wakes>>
turns   == <<ticket, work>>
gone    == <<removed, told>>
signin  == <<disk, ever, copied, tainted>>
bill    == <<used, real, posted>>
watch   == <<ungranted, givenLate, beganLate>>
vars    == <<machine, grant, turns, gone, signin, bill, watch>>

Min(a, b) == IF a < b THEN a ELSE b
Num == Len(sent)

\* A grant names a person and a project. This computer is p1's for project a. The second machine is p2's for project b.
NoGrant  == [person |-> "none", project |-> "none"]
Grants   == [person : {"p1", "p2"}, project : {"a", "b"}] \cup {NoGrant}
This     == [person |-> "p1", project |-> "a"]
Other    == [person |-> "p2", project |-> "b"]
\* Only the grant for this computer has a clock. The others never end, which is the worst case.
InTime(g) == g = This => grant > 0
\* The truth, used only by what watches.
Good(g, m) == g = m /\ InTime(g)
\* What the manager checks.
Passes(g, m) ==
  IF g = NoGrant THEN ~RequireGrant
  ELSE /\ (g.person = m.person \/ ~MatchPerson)
       /\ (g.project = m.project \/ ~MatchProject)
       /\ (InTime(g) \/ ~CheckEnd)

Init ==
  /\ rec = "absent" /\ sent = << >> /\ seen = 0 /\ vm = "absent" /\ live = {} /\ wakes = 0
  /\ grant = GrantLength /\ ticket = 0 /\ work = 0
  /\ removed = FALSE /\ told = FALSE
  /\ disk = FALSE /\ ever = FALSE /\ copied = FALSE /\ tainted = FALSE
  /\ used = 0 /\ real = 0 /\ posted = 0
  /\ ungranted = FALSE /\ givenLate = FALSE /\ beganLate = FALSE

TypeOK ==
  /\ rec \in {"absent", "starting", "awake", "suspending", "asleep", "deleting", "wiping", "deleted"}
  /\ vm \in {"absent", "cold", "running", "suspended", "deleted"}
  /\ seen \in 0..Num /\ \A i \in 1..Num : sent[i] \in {"start", "suspend", "delete", "wipe"}
  /\ \A l \in live : l.num \in 1..Num /\ l.left \in 1..LeaseLength
  /\ wakes \in 0..MaxWakes /\ grant \in 0..GrantLength /\ ticket \in 0..Num /\ work \in 0..Num
  /\ used \in 0..(Cap + 1) /\ real \in 0..(Cap + 1) /\ posted \in 0..(Cap + 1)
  /\ {removed, told, disk, ever, copied, tainted, ungranted, givenLate, beganLate} \subseteq BOOLEAN

\* ---------------- the person and the directory ----------------
\* The directory gives a new grant while the computer is not removed. One given before stays good until its own end.
FreshGrant ==
  /\ ~removed /\ grant = 0 /\ grant' = GrantLength
  /\ UNCHANGED <<machine, turns, gone, signin, bill, watch>>

\* The person removes the computer, or the directory does because the device that owns it was removed.
Remove ==
  /\ ~removed /\ removed' = TRUE
  /\ live' = IF RemovalEndsLease THEN {} ELSE live
  /\ sent' = Append(sent, IF MachineFirst THEN "delete" ELSE "wipe")
  /\ rec' = IF MachineFirst THEN "deleting" ELSE "wiping"
  /\ told' = ~ConfirmRemoval
  /\ UNCHANGED <<seen, vm, wakes, grant, turns, signin, bill, watch>>

\* ---------------- the manager ----------------
NewLease(n) == [num |-> n, left |-> IF ClipLease THEN Min(LeaseLength, Cap - used) ELSE LeaseLength]

\* A wake arrives, with any grant at all, and as often as the relay likes. It is accepted below the cap. The lease's
\* time and the bill begin only when the supplier has answered (LearnStart).
Wake(g) ==
  /\ Passes(g, This) /\ used < Cap /\ wakes < MaxWakes
  /\ ~removed \/ ~RemovalIsFinal
  /\ rec # "starting" /\ (live = {} \/ ~OneLeaseOnly)
  /\ wakes' = wakes + 1
  /\ ungranted' = (ungranted \/ ~Good(g, This))
  /\ IF \/ rec = "awake" /\ live = {} /\ ~AskBeforeLease
        \/ rec = "suspending" /\ ~WaitOutSuspend
       THEN rec' = "awake" /\ live' = live \cup {NewLease(Num)} /\ UNCHANGED sent
       ELSE rec' = "starting" /\ sent' = Append(sent, "start") /\ UNCHANGED live
  /\ UNCHANGED <<seen, vm, grant, turns, gone, signin, bill, givenLate, beganLate>>

\* The same request for the second machine, which has an owner of its own.
WakeOther(g) ==
  /\ Passes(g, Other) /\ ungranted' = (ungranted \/ ~Good(g, Other))
  /\ UNCHANGED <<machine, grant, turns, gone, signin, bill, givenLate, beganLate>>

\* The manager learns that its newest call was done. An answer that was lost is asked for again, which is the same step.
LearnStart ==
  /\ rec = "starting" /\ seen = Num
  /\ rec' = "awake" /\ live' = live \cup {NewLease(Num)}
  /\ UNCHANGED <<sent, seen, vm, wakes, grant, turns, gone, signin, bill, watch>>

SendSuspend ==
  /\ rec = "awake" /\ SleepAfterLease /\ (live = {} \/ ~SuspendWaits)
  /\ rec' = "suspending" /\ sent' = Append(sent, "suspend")
  /\ UNCHANGED <<seen, vm, live, wakes, grant, turns, gone, signin, bill, watch>>

LearnSuspend ==
  /\ rec = "suspending" /\ seen = Num /\ rec' = "asleep"
  /\ UNCHANGED <<sent, seen, vm, live, wakes, grant, turns, gone, signin, bill, watch>>

\* Removal is two calls, one after the other: the machine, then the disk that holds the sign-in.
SecondCall ==
  /\ seen = Num
  /\ \/ MachineFirst /\ WipeDisk /\ rec = "deleting" /\ rec' = "wiping" /\ sent' = Append(sent, "wipe")
     \/ ~MachineFirst /\ rec = "wiping" /\ rec' = "deleting" /\ sent' = Append(sent, "delete")
  /\ UNCHANGED <<seen, vm, live, wakes, grant, turns, gone, signin, bill, watch>>
LearnRemoved ==
  /\ seen = Num
  /\ rec = IF MachineFirst /\ WipeDisk THEN "wiping" ELSE "deleting"
  /\ rec' = "deleted" /\ told' = TRUE
  /\ UNCHANGED <<sent, seen, vm, live, wakes, grant, turns, removed, signin, bill, watch>>

\* A turn or a push is asked for, with any grant. A turn starts when the manager gives it the lease. The machine hears
\* of it later, or never.
GiveTurn(g) ==
  /\ Passes(g, This) /\ live # {} /\ ticket # Num /\ work # Num
  /\ ticket' = Num
  /\ ungranted' = (ungranted \/ ~Good(g, This)) /\ givenLate' = (givenLate \/ removed)
  /\ UNCHANGED <<machine, grant, work, gone, signin, bill, beganLate>>
Push(g) ==
  /\ Passes(g, This) /\ vm = "running" /\ ungranted' = (ungranted \/ ~Good(g, This))
  /\ UNCHANGED <<machine, grant, turns, gone, signin, bill, givenLate, beganLate>>

\* A running turn renews its own lease and no other.
Renew ==
  /\ vm = "running" /\ work # 0
  /\ \E l \in live :
       /\ l.num = work /\ NewLease(work).left > l.left
       /\ live' = (live \ {l}) \cup {NewLease(work)}
  /\ UNCHANGED <<rec, sent, seen, vm, wakes, grant, turns, gone, signin, bill, watch>>

\* One second of the lease goes into the bill. Writing it again is what a lost answer leads to.
Post ==
  /\ posted < used /\ posted' = posted + 1
  /\ UNCHANGED <<machine, grant, turns, gone, signin, used, real, watch>>
PostAgain ==
  /\ posted > 0 /\ ~CountOnce /\ posted' = Min(posted + 1, Cap + 1)
  /\ UNCHANGED <<machine, grant, turns, gone, signin, used, real, watch>>

\* ---------------- the clock ----------------
\* `says` is what the machine reports for this second. Only the mistake listens to it.
Counted(says) ==
  IF ~MeterFromLease THEN (IF vm = "running" THEN says ELSE 0)
  ELSE IF live # {} \/ (~TailIsOurs /\ rec \in {"awake", "suspending"}) THEN 1 ELSE 0
Tick ==
  /\ \E says \in (IF MeterFromLease THEN {0} ELSE 0..2) : used' = Min(used + Counted(says), Cap + 1)
  /\ real' = IF live # {} /\ vm = "running" THEN Min(real + 1, Cap + 1) ELSE real
  /\ live' = IF LeaseEnds THEN {[l EXCEPT !.left = @ - 1] : l \in {k \in live : k.left > 1}} ELSE live
  /\ grant' = IF grant > 0 THEN grant - 1 ELSE 0
  /\ UNCHANGED <<rec, sent, seen, vm, wakes, turns, gone, signin, posted, watch>>

\* ---------------- the supplier ----------------
\* Call n arrives. Any call ever sent may arrive at any time and any number of times. With numbers, one that is not
\* newer than the newest done is refused, and a refusal changes nothing, so it is no step here.
Arrive(n) ==
  /\ n \in 1..Num /\ (FenceCalls => n > seen)
  /\ seen' = IF n > seen THEN n ELSE seen
  /\ CASE sent[n] = "start" ->
            /\ ColdPath \/ vm # "cold"
            /\ vm' = "running"
            /\ IF vm \in {"running", "suspended"} THEN UNCHANGED turns ELSE ticket' = 0 /\ work' = 0
            /\ UNCHANGED disk
       [] sent[n] = "suspend" ->
            /\ vm' = IF vm = "running" THEN "suspended" ELSE vm
            /\ UNCHANGED <<turns, disk>>
       [] sent[n] = "delete" ->
            /\ vm' = "deleted" /\ ticket' = 0 /\ work' = 0 /\ UNCHANGED disk
       [] sent[n] = "wipe" ->
            /\ disk' = FALSE /\ UNCHANGED <<vm, turns>>
  /\ UNCHANGED <<rec, sent, live, wakes, grant, gone, ever, copied, tainted, bill, watch>>

\* The supplier saves and stops a machine by itself when nothing of ours holds it. The hold begins when the
\* start call is done there, not when it is sent, and lasts as long as the lease it opens.
Held == live # {} \/ (rec = "starting" /\ seen = Num)
Freeze ==
  /\ vm = "running" /\ ~Held /\ vm' = "suspended"
  /\ UNCHANGED <<rec, sent, seen, live, wakes, grant, turns, gone, signin, bill, watch>>
LoseImage ==
  /\ vm = "suspended" /\ vm' = "cold" /\ ticket' = 0 /\ work' = 0
  /\ UNCHANGED <<rec, sent, seen, live, wakes, grant, gone, signin, bill, watch>>

\* ---------------- the machine ----------------
Begin ==
  /\ vm = "running" /\ ticket # 0 /\ work' = ticket /\ ticket' = 0
  /\ beganLate' = (beganLate \/ told)
  /\ UNCHANGED <<machine, grant, gone, signin, bill, ungranted, givenLate>>
\* The turn ends, or the program crashes and forgets it, or the message that gave the turn is lost.
StopWork ==
  /\ ticket # 0 \/ (work # 0 /\ vm = "running")
  /\ ticket' = 0 /\ work' = IF vm = "running" THEN 0 ELSE work
  /\ UNCHANGED <<machine, grant, gone, signin, bill, watch>>

\* The person signs in inside the vendor's program. That works as long as the machine runs, also while it is being removed.
SignIn ==
  /\ vm = "running" /\ ~disk /\ disk' = TRUE /\ ever' = TRUE
  /\ UNCHANGED <<machine, grant, turns, gone, copied, tainted, bill, watch>>
\* Signing out a sleeping machine throws its saved image away too, because the sign-in was in its memory.
SignOut ==
  /\ disk /\ vm \in {"running", "suspended", "cold"} /\ disk' = FALSE
  /\ vm' = IF vm = "suspended" THEN "cold" ELSE vm
  /\ IF vm = "suspended" THEN ticket' = 0 /\ work' = 0 ELSE UNCHANGED turns
  /\ UNCHANGED <<rec, sent, seen, live, wakes, grant, gone, ever, copied, tainted, bill, watch>>

\* ---------------- copies ----------------
ImageHoldsSignIn == vm = "suspended" /\ disk
Copy ==
  /\ vm \in {"running", "suspended", "cold"}
  /\ copied' = (copied \/ (~CopyLeavesOut /\ disk) \/ (~ImageStaysHome /\ ImageHoldsSignIn))
  /\ UNCHANGED <<machine, grant, turns, gone, disk, ever, tainted, bill, watch>>
Template ==
  /\ vm \in {"running", "suspended", "cold"} /\ ~disk /\ (~ever \/ ~TemplateNever)
  /\ tainted' = (tainted \/ ever)
  /\ UNCHANGED <<machine, grant, turns, gone, disk, ever, copied, bill, watch>>

Next ==
  \/ FreshGrant \/ Remove
  \/ \E g \in Grants : Wake(g) \/ WakeOther(g) \/ GiveTurn(g) \/ Push(g)
  \/ LearnStart \/ SendSuspend \/ LearnSuspend \/ SecondCall \/ LearnRemoved
  \/ Renew \/ Post \/ PostAgain \/ Tick
  \/ (\E n \in 1..Num : Arrive(n)) \/ Freeze \/ LoseImage
  \/ Begin \/ StopWork \/ SignIn \/ SignOut \/ Copy \/ Template

Spec == Init /\ [][Next]_vars

\* Time passes, the manager goes on with what it owes, and the supplier does the newest call in the end. Nothing is
\* assumed of the person, the relay, the turn or the machine.
LiveSpec ==
  /\ Spec
  /\ WF_vars(Tick) /\ WF_vars(Post)
  /\ WF_vars(LearnStart) /\ WF_vars(SendSuspend) /\ WF_vars(LearnSuspend)
  /\ WF_vars(SecondCall) /\ WF_vars(LearnRemoved)
  /\ WF_vars(Num > 0 /\ Arrive(Num))

\* ---------------- what must always hold ----------------
\* LC-I31. A wake, a turn and a push were each accepted only under a grant for that person and project, still in time.
NothingWithoutGrant == ~ungranted
\* LC-I32.
OneLiveLease == Cardinality(live) <= 1
NeverAsleepUnderLease == live # {} => vm = "running"
\* LC-I33. From the moment the removal is recorded, no turn is given.
NoTurnAfterRemoval == ~givenLate
\* LC-I33. From the moment the person is told "removed", nothing begins there, the machine is gone for good, and no
\* sign-in is left.
NoWorkOnceTold == ~beganLate
RemovedStaysGone == told => vm = "deleted"
RemovedLeavesNoSignIn == told => ~disk
\* LC-I34.
NoCopyHoldsSignIn == ~copied
TemplateNeverSignedIn == ~tainted
\* LC-I35. What is counted is what was awake under a lease, and the bill never holds more than that, nor more than the cap.
ChargedOnce == used = real /\ posted <= used
NeverAboveCap == used <= Cap /\ posted <= Cap

\* LC-D25 as the charter words it: the sign-in rests only on its own disk. This is false in every design that lets a
\* signed-in machine sleep with its memory saved.
SignInOnlyOnItsDisk == ~ImageHoldsSignIn

\* ---------------- what the model must be able to reach ----------------
\* Each of these is false on purpose. Its counterexample shows that the corrected design really gets there, so that the
\* properties above are not true only because nothing happens.
NeverWorksAgain == ~(live # {} /\ wakes = 2 /\ ever /\ work = Num /\ "suspend" \in {sent[i] : i \in 1..Num})
NeverToldAfterSignIn == ~(told /\ ever /\ wakes = 2 /\ grant > 0)
NeverAtCap == ~(posted = Cap /\ rec = "asleep")

\* ---------------- what must come ----------------
\* At rest: no lease is live, no call is on its way, and the machine is suspended, stopped, deleted or absent.
Rest == live = {} /\ rec \in {"absent", "asleep", "deleted"} /\ vm # "running"
\* LC-I32. Whatever happens, the computer comes to rest. At rest when: Rest.
ComesToRest == []<>Rest
\* LC-I32. An ended lease leads to sleep, unless a new wake is accepted first. At rest when: Rest.
EndedLeaseSleeps == (rec = "awake" /\ live = {}) ~> (vm # "running" \/ rec = "starting")
\* LC-D24. An accepted wake leads to an awake machine under a lease, also after its image was lost. At rest when: no
\* wake is unanswered (rec is not "starting").
WakeLeadsToAwake == (rec = "starting") ~> ((vm = "running" /\ live # {}) \/ removed)
\* LC-I33. A removal is finished in the end. At rest when: told, or nothing was removed.
RemovalEnds == removed ~> told
\* LC-I35. Every counted second reaches the bill. At rest when: posted = used.
EverySecondPosted == (posted < used) ~> (posted = used)
====
