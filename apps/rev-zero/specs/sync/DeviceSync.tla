----------------------------- MODULE DeviceSync -----------------------------
(***************************************************************************)
(* One Rev0 project on several devices, kept the same through one Git      *)
(* branch on Tau Cloud. README.md beside this file explains the design and *)
(* maps each action to the code that will perform it.                      *)
(*                                                                         *)
(* A model is a few CELLS that change on their own: one parameter's value, *)
(* or one stretch of a file's text. A cell holds the id of the EDIT that   *)
(* last set it, so an edit can be followed wherever it goes. `over` holds  *)
(* the edits a person had in front of them, directly or through earlier    *)
(* edits, when they made a new one: those are replaced on purpose. All     *)
(* others must survive or be shown to the person.                          *)
(*                                                                         *)
(* A device has the model on screen (`shown`), its saved files (`disk`,    *)
(* written cell by cell), its newest commit (`head`), the newest commit it *)
(* knows the cloud has (`seen`), and a note of a landing in progress       *)
(* (`land`). The cloud has the tip of `main`. A push names the tip it      *)
(* expects and is refused when the tip is another one.                     *)
(*                                                                         *)
(* A push whose answer never came stays in `net` and may land at any later *)
(* time or never: the app can be suspended while the system sends it.      *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Landing   "journal":     note the target, write files, move `head`    *)
(*             "files-first": the same without the note                    *)
(*             "ref-first":   move `head`, then write files                *)
(*   LandOver  "saved":  land only when the screen holds nothing unsaved   *)
(*             "any":    land at any time                                  *)
(*   Base      "graph":  what two commits share, read from their ancestors *)
(*             "stored": the last tip this device was told about           *)
(*   Clash     "flag":   the cloud's value stays and the other is flagged  *)
(*             "quiet":  the cloud's value stays                           *)
(*   Refused   "fetch":  after a refusal or a lost answer, fetch first     *)
(*             "resend": push again                                        *)
(*   Cloud     "expect": a push lands only on the tip it names             *)
(*             "force":  every push lands                                  *)
(*   Deleted   "keep":   a device with unsent work keeps the project       *)
(*             "drop":   every device removes it                           *)
(*   Missing   "wait":   "no such project" changes nothing                 *)
(*             "drop":   it is taken for a deletion                        *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Devices, Cells,
          MaxEdits, MaxCrashes, MaxLost, MaxRestores, MaxDeletes, MaxMissing,
          MaxAnswers,  \* how many questions may be answered
          MaxBroken,   \* how many merged models may not work
          Landing, LandOver, Base, Clash, Refused, Cloud, Deleted, Missing

VARIABLES dev,      \* each device
          commits,  \* every commit ever made, by id; the first is shared by all
          edits,    \* every edit ever made, by id
          tip,      \* the cloud's `main`
          gone,     \* the project was deleted from the cloud
          net,      \* pushes the cloud has not decided
          excused,  \* edits and commits a person or a dead device gave up
          left      \* how many of each misfortune may still happen

vars == <<dev, commits, edits, tip, gone, net, excused, left>>

CommitIds == 1..Len(commits)
EditIds == 1..Len(edits)
Val(k) == commits[k].val
Anc(k) == commits[k].anc
CellOf(e) == edits[e].cell
Over(e) == IF e = 0 THEN {} ELSE edits[e].over
Alike == Permutations(Devices) \cup Permutations(Cells)
Set(d, r) == dev' = [dev EXCEPT ![d] = r]
Next1 == Len(commits) + 1

\* Every edit a commit has seen, set aside or not.
Hist(k) == UNION {{Val(j)[c] : c \in Cells} : j \in Anc(k)} \ {0}
SetAside(k) == UNION {commits[j].aside : j \in Anc(k)}
\* What a design that stores its merge base would remember; unused otherwise.
Told(k) == IF Base = "stored" THEN k ELSE 1
Answered(k) == UNION {commits[j].answered : j \in Anc(k)}
\* What the person is still asked about.
Open(k) == SetAside(k) \ Answered(k)

Live(d) == dev[d].phase = "live"
Saved(d) == dev[d].shown = dev[d].disk
OnDevice(d) == ({dev[d].shown[c] : c \in Cells} \cup {dev[d].disk[c] : c \in Cells}
                 \cup Hist(dev[d].head)) \ {0}
\* Half-written files matter only to a crash. Once none is left, a save and a
\* landing are one step each, which leaves out states that nothing can observe.
NoMoreCrashes == left.crash = 0
\* Nothing on this device is waiting to become a commit.
Clean(d) == Saved(d) /\ dev[d].land = 0 /\ dev[d].disk = Val(dev[d].head)

Commit(val, par, aside, answered, whole) ==
  [val |-> val, par |-> par, aside |-> aside, answered |-> answered,
   whole |-> whole,
   anc |-> {Next1} \cup UNION {Anc(p) : p \in par}]

Init ==
  /\ commits = <<[val |-> [c \in Cells |-> 0], par |-> {}, aside |-> {},
                  answered |-> {}, whole |-> FALSE, anc |-> {1}]>>
  /\ edits = <<>>
  /\ dev = [d \in Devices |->
       [shown |-> [c \in Cells |-> 0], disk |-> [c \in Cells |-> 0],
        head |-> 1, seen |-> 1, base |-> 1, land |-> 0, wait |-> 0, stale |-> FALSE,
        phase |-> "live"]]
  /\ tip = 1 /\ gone = FALSE /\ net = {}
  /\ excused = [edits |-> {}, commits |-> {}]
  /\ left = [crash |-> MaxCrashes, lost |-> MaxLost, restore |-> MaxRestores,
             delete |-> MaxDeletes, missing |-> MaxMissing,
             answer |-> MaxAnswers, broken |-> MaxBroken]

(***************************************************************************)
(* The person and the device                                               *)
(***************************************************************************)

Edit(d, c) ==
  /\ Live(d) /\ Len(edits) < MaxEdits
  /\ LET old == dev[d].shown[c] IN
     edits' = Append(edits, [cell |-> c, over |-> ({old} \ {0}) \cup Over(old)])
  /\ Set(d, [dev[d] EXCEPT !.shown[c] = Len(edits) + 1])
  /\ UNCHANGED <<commits, tip, gone, net, excused, left>>

\* Files are written one at a time. A landing holds saving back.
Save(d, c) ==
  /\ Live(d) /\ dev[d].land = 0 /\ dev[d].disk[c] # dev[d].shown[c]
  /\ Set(d, [dev[d] EXCEPT !.disk = IF NoMoreCrashes THEN dev[d].shown
                                    ELSE [@ EXCEPT ![c] = dev[d].shown[c]]])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused, left>>

Record(d) ==
  /\ Live(d) /\ Saved(d) /\ dev[d].land = 0 /\ dev[d].disk # Val(dev[d].head)
  /\ commits' = Append(commits, Commit(dev[d].disk, {dev[d].head}, {}, {}, FALSE))
  /\ Set(d, [dev[d] EXCEPT !.head = Next1])
  /\ UNCHANGED <<edits, tip, gone, net, excused, left>>

StartLanding(d, k, val, told) ==
  IF NoMoreCrashes
  THEN Set(d, [dev[d] EXCEPT !.head = k, !.shown = val, !.disk = val,
                             !.base = Told(told)])
  ELSE Set(d, [dev[d] EXCEPT !.land = k, !.shown = val, !.base = Told(told),
                        !.head = IF Landing = "ref-first" THEN k ELSE @])

\* The person answers one question: keep what is shown, or take the other.
Answer(d, y) ==
  /\ Live(d) /\ Clean(d) /\ y \in Open(dev[d].head) /\ left.answer > 0
  /\ left' = [left EXCEPT !.answer = @ - 1]
  /\ LET h == dev[d].head
         c == CellOf(y)
         x == Val(h)[c]
         new == [Val(h) EXCEPT ![c] = Len(edits) + 1]
     IN \/ /\ commits' = Append(commits, Commit(Val(h), {h}, {}, {y}, FALSE))
           /\ StartLanding(d, Next1, Val(h), dev[d].base)
           /\ UNCHANGED edits
        \/ /\ Len(edits) < MaxEdits
           /\ edits' = Append(edits, [cell |-> c,
                 over |-> ({x, y} \ {0}) \cup Over(x) \cup Over(y)])
           /\ commits' = Append(commits, Commit(new, {h}, {}, {y}, FALSE))
           /\ StartLanding(d, Next1, new, dev[d].base)
  /\ UNCHANGED <<tip, gone, net, excused>>

(***************************************************************************)
(* Bringing the cloud's work in                                            *)
(***************************************************************************)

\* One network call at a time, so an answer is never older than `seen`.
Fetch(d) ==
  /\ Live(d) /\ ~gone /\ dev[d].wait = 0
  /\ dev[d].stale \/ dev[d].seen # tip
  /\ Set(d, [dev[d] EXCEPT !.seen = tip, !.stale = FALSE])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused, left>>

\* The newest commits two histories share: neither is an ancestor of another.
Bases(a, b) ==
  LET both == Anc(a) \cap Anc(b)
  IN {m \in both : \A n \in both \ {m} : m \notin Anc(n)}

\* An id no edit has, for a cell whose shared value is itself in dispute.
Disputed == MaxEdits + 1

\* The shared values of two histories. There is one base, or two after a device
\* came back from a backup: then the two are merged first, as Git does.
RECURSIVE SharedVal(_)
SharedVal(S) ==
  IF Cardinality(S) = 1 THEN Val(CHOOSE m \in S : TRUE)
  ELSE LET p == CHOOSE m \in S : TRUE
           q == CHOOSE m \in S \ {p} : TRUE
           g == SharedVal(Bases(p, q))
       IN [c \in Cells |->
             IF Val(p)[c] = Val(q)[c] \/ Val(q)[c] = g[c] THEN Val(p)[c]
             ELSE IF Val(p)[c] = g[c] THEN Val(q)[c] ELSE Disputed]

BaseVal(d, r) ==
  IF Base = "graph" THEN SharedVal(Bases(dev[d].head, r)) ELSE Val(dev[d].base)

\* `whole` stands for a merged model that does not build, or that the text
\* merge gave up on: then the cloud's version is taken as it is.
Merged(h, r, base, whole) ==
  LET mine(c) == Val(h)[c] # base[c] /\ Val(h)[c] # Val(r)[c]
      both(c) == mine(c) /\ Val(r)[c] # base[c]
      kept(c) == IF whole THEN FALSE ELSE mine(c) /\ ~both(c)
  IN Commit([c \in Cells |-> IF kept(c) THEN Val(h)[c] ELSE Val(r)[c]],
            {h, r},
            IF Clash = "flag"
              THEN {Val(h)[c] : c \in {x \in Cells : mine(x) /\ ~kept(x)}} \ {0}
              ELSE {},
            {}, whole)

BringIn(d) ==
  LET h == dev[d].head
      r == dev[d].seen
  IN /\ Live(d) /\ r \notin Anc(h)
     /\ IF LandOver = "saved" THEN Clean(d)
        ELSE dev[d].land = 0 /\ dev[d].disk = Val(h)
     /\ IF h \in Anc(r)
        THEN StartLanding(d, r, Val(r), r) /\ UNCHANGED <<commits, left>>
        ELSE \E whole \in {FALSE} \cup (IF left.broken > 0 THEN {TRUE} ELSE {}) :
               LET m == Merged(h, r, BaseVal(d, r), whole) IN
               /\ commits' = Append(commits, m)
               /\ StartLanding(d, Next1, m.val, r)
               /\ left' = [left EXCEPT !.broken = IF whole THEN @ - 1 ELSE @]
     /\ UNCHANGED <<edits, tip, gone, net, excused>>

LandFile(d, c) ==
  /\ Live(d) /\ dev[d].land # 0 /\ dev[d].disk[c] # Val(dev[d].land)[c]
  /\ Set(d, [dev[d] EXCEPT !.disk[c] = Val(dev[d].land)[c]])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused, left>>

LandDone(d) ==
  /\ Live(d) /\ dev[d].land # 0 /\ dev[d].disk = Val(dev[d].land)
  /\ Set(d, [dev[d] EXCEPT !.head = dev[d].land, !.land = 0])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused, left>>

(***************************************************************************)
(* Sending                                                                 *)
(***************************************************************************)

Push(d) ==
  /\ Live(d) /\ dev[d].wait = 0 /\ dev[d].land = 0 /\ ~dev[d].stale
  /\ dev[d].head # dev[d].seen
  /\ dev[d].seen \in Anc(dev[d].head) \/ Cloud = "force"
  /\ net' = net \cup {[by |-> d, old |-> dev[d].seen, new |-> dev[d].head]}
  /\ Set(d, [dev[d] EXCEPT !.wait = dev[d].head])
  /\ UNCHANGED <<commits, edits, tip, gone, excused, left>>

\* The cloud decides one push. The device hears of it only while it waits.
Decide(p) ==
  /\ p \in net /\ net' = net \ {p}
  /\ LET lands == ~gone /\ (tip = p.old \/ Cloud = "force")
         told == dev[p.by].wait = p.new
     IN /\ tip' = IF lands THEN p.new ELSE tip
        /\ dev' = IF ~told THEN dev
                  ELSE [dev EXCEPT ![p.by].wait = 0,
                          ![p.by].seen = IF lands THEN p.new ELSE @,
                          ![p.by].base = IF lands THEN Told(p.new) ELSE @,
                          ![p.by].stale = ~lands /\ Refused = "fetch"]
  /\ UNCHANGED <<commits, edits, gone, excused, left>>

LoseAnswer(d) ==
  /\ Live(d) /\ dev[d].wait # 0 /\ left.lost > 0
  /\ left' = [left EXCEPT !.lost = @ - 1]
  /\ Set(d, [dev[d] EXCEPT !.wait = 0, !.stale = Refused = "fetch"])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused>>

(***************************************************************************)
(* Misfortunes                                                             *)
(***************************************************************************)

\* The app is killed and starts again. Only what was never saved is lost.
Crash(d) ==
  /\ Live(d) /\ left.crash > 0
  /\ left' = [left EXCEPT !.crash = @ - 1]
  /\ LET k == IF Landing = "journal" THEN dev[d].land ELSE 0
         back == IF k # 0 THEN Val(k) ELSE dev[d].disk
     IN /\ Set(d, [dev[d] EXCEPT !.shown = back, !.land = k, !.wait = 0,
                                 !.stale = TRUE])
        \* The values of a landing are safe in commits; nothing to excuse.
        /\ excused' = [excused EXCEPT !.edits = @ \cup
             ({dev[d].shown[c] : c \in {x \in Cells : dev[d].shown[x] # back[x]}}
                \ ({0} \cup UNION {Hist(j) : j \in CommitIds}))]
  /\ UNCHANGED <<commits, edits, tip, gone, net>>

\* The device comes back from an old backup, or a new one starts from it.
Restore(d, k) ==
  /\ Live(d) /\ left.restore > 0 /\ dev[d].land = 0
  /\ k \in Anc(dev[d].head) \ {dev[d].head}
  /\ left' = [left EXCEPT !.restore = @ - 1]
  /\ Set(d, [dev[d] EXCEPT !.shown = Val(k), !.disk = Val(k), !.head = k,
                           !.seen = 1, !.base = 1, !.wait = 0, !.stale = TRUE])
  /\ excused' = [edits |-> excused.edits \cup OnDevice(d),
                 commits |-> excused.commits \cup (Anc(dev[d].head) \ Anc(k))]
  /\ UNCHANGED <<commits, edits, tip, gone, net>>

\* The person deletes the project here. It leaves this device's list at once.
Delete(d) ==
  /\ Live(d) /\ left.delete > 0 /\ dev[d].land = 0
  /\ left' = [left EXCEPT !.delete = @ - 1]
  /\ Set(d, [dev[d] EXCEPT !.phase = "deleting", !.wait = 0])
  /\ excused' = [edits |-> excused.edits \cup OnDevice(d),
                 commits |-> excused.commits \cup Anc(dev[d].head)]
  /\ UNCHANGED <<commits, edits, tip, gone, net>>

\* The request is repeated until the cloud answers it.
DeleteLands(d) ==
  /\ dev[d].phase = "deleting"
  /\ gone' = TRUE
  /\ Set(d, [dev[d] EXCEPT !.phase = "removed"])
  /\ UNCHANGED <<commits, edits, tip, net, excused, left>>

\* The cloud says the project was deleted. Work it never got stays here, as a
\* project of its own.
LearnDeleted(d) ==
  /\ Live(d) /\ gone /\ dev[d].land = 0
  /\ Set(d, [dev[d] EXCEPT !.wait = 0, !.stale = FALSE,
        !.phase = IF Deleted = "drop" \/ (Clean(d) /\ dev[d].head \in Anc(dev[d].seen))
                  THEN "removed" ELSE "kept"])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused, left>>

\* "No such project": another account is signed in, or access ended.
HearMissing(d) ==
  /\ Live(d) /\ left.missing > 0 /\ dev[d].land = 0
  /\ left' = [left EXCEPT !.missing = @ - 1]
  /\ Set(d, IF Missing = "drop" THEN [dev[d] EXCEPT !.phase = "removed"] ELSE dev[d])
  /\ UNCHANGED <<commits, edits, tip, gone, net, excused>>

Machine(d) ==
  \/ \E c \in Cells : Save(d, c) \/ LandFile(d, c)
  \/ Record(d) \/ LandDone(d) \/ DeleteLands(d) \/ LearnDeleted(d)

Next ==
  \/ \E d \in Devices :
       \/ Machine(d) \/ Fetch(d) \/ BringIn(d) \/ Push(d)
       \/ LoseAnswer(d) \/ Crash(d) \/ Delete(d) \/ HearMissing(d)
       \/ \E c \in Cells : Edit(d, c)
       \/ \E y \in EditIds : Answer(d, y)
       \/ \E k \in CommitIds : Restore(d, k)
  \/ \E p \in net : Decide(p)

\* People owe nothing: no fairness for an edit, an answer or a deletion.
Fairness ==
  /\ \A d \in Devices :
       /\ WF_vars(Machine(d)) /\ WF_vars(Fetch(d))
       /\ WF_vars(BringIn(d)) /\ WF_vars(Push(d))
       /\ WF_vars(\E p \in net : p.by = d /\ p.new = dev[d].wait /\ Decide(p))

Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ Fairness

(***************************************************************************)
(* What must hold                                                          *)
(***************************************************************************)

Ids(f) == {f[c] : c \in Cells}

TypeOK ==
  /\ tip \in CommitIds /\ gone \in BOOLEAN
  /\ \A d \in Devices :
       /\ dev[d].head \in CommitIds /\ dev[d].seen \in CommitIds
       /\ dev[d].land \in {0} \cup CommitIds /\ dev[d].wait \in {0} \cup CommitIds
       /\ dev[d].phase \in {"live", "deleting", "removed", "kept"}
       /\ Ids(dev[d].shown) \cup Ids(dev[d].disk) \subseteq {0} \cup EditIds

Holding == {d \in Devices : dev[d].phase \in {"live", "kept"}}

\* An edit is somewhere, or a person replaced it, or it was given up.
NoEditVanishes ==
  \A e \in EditIds :
    \/ e \in excused.edits
    \/ e \in Hist(tip)
    \/ \E d \in Holding :
         e \in Ids(dev[d].shown) \cup Ids(dev[d].disk) \cup Hist(dev[d].head)
               \cup (IF dev[d].land = 0 THEN {} ELSE Hist(dev[d].land))
    \/ \E f \in EditIds : e \in Over(f)

\* A person's commit stays reachable, so an earlier version can be reopened.
NoCommitVanishes ==
  \A k \in CommitIds : Cardinality(commits[k].par) < 2 =>
    \/ k \in excused.commits \cup Anc(tip)
    \/ \E d \in Holding :
         k \in Anc(dev[d].head)
               \cup (IF dev[d].land = 0 THEN {} ELSE Anc(dev[d].land))

\* No commit shows a value that an edit in its own past replaced, unless the
\* cloud's whole version was taken and that edit was flagged for the person.
NoSilentUndo ==
  \A k \in CommitIds : \A e \in Hist(k) :
    \/ Val(k)[CellOf(e)] \notin Over(e)
    \/ \E j \in Anc(k) : commits[j].whole /\ e \in commits[j].aside

\* An edit that lost to another device's was flagged for the person.
NoSilentLoss ==
  \A k \in CommitIds : \A e \in Hist(k) :
    \/ Val(k)[CellOf(e)] = e
    \/ e \in SetAside(k)
    \/ \E f \in Hist(k) : e \in Over(f)

\* The person is asked only about a real disagreement.
NoFalseQuestion ==
  \A k \in CommitIds : \A y \in commits[k].aside :
    /\ y # Val(k)[CellOf(y)]
    /\ y \notin Over(Val(k)[CellOf(y)])

\* The point where two histories parted is one commit, so an ordinary three-way
\* merge is enough. Coming back from a backup can make it two, never more.
OneMergeBase ==
  \A d \in Devices : Live(d) => Cardinality(Bases(dev[d].head, dev[d].seen)) = 1
AtMostTwoMergeBases ==
  \A d \in Devices : Live(d) => Cardinality(Bases(dev[d].head, dev[d].seen)) \in 1..2

RemovedOnlyWhenDeleted ==
  \A d \in Devices : dev[d].phase = "removed" => gone

\* The cloud's history only grows, and a deletion is final.
CloudOnlyGrows ==
  [][/\ tip \in commits'[tip'].anc
     /\ gone => (gone' /\ tip' = tip)]_vars

Same(d) == Clean(d) /\ dev[d].head = tip /\ dev[d].wait = 0
Quiet == IF gone \/ \E d \in Devices : dev[d].phase = "deleting"
         THEN \A d \in Devices : dev[d].phase \in {"removed", "kept"}
         ELSE \A d \in Devices : Same(d)

\* When people stop, every device comes to show the same model and stays so.
Settles == <>[]Quiet
=============================================================================
