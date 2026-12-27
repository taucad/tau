----------------------------- MODULE SceneJobs -----------------------------
(***************************************************************************)
(* Which job the one worker gets next, when looks and builds both take the *)
(* worker and what a surface reads keeps changing. README.md beside this   *)
(* file says what is checked and maps each action to the code to come.     *)
(*                                                                         *)
(* A LANE is one item on one surface. What the surface READS for the item  *)
(* is one value here; it stands for every register under the item. The     *)
(* item NEEDS A LOOK when the lane shows nothing for it yet or the value   *)
(* is another than at its last look that was taken. A look names the       *)
(* item's shape, or none when the script fails. Each value has a shape of  *)
(* its own here, which is the worst case: no look is saved because two     *)
(* values give one shape.                                                  *)
(*                                                                         *)
(* A JOB is an item's look and then, with nothing between, the build of    *)
(* the shape the item then wants, where that is not built. That is the one *)
(* the look named, unless the look lapsed or the store then answered a     *)
(* newer one. What a look worked out is at hand only then: a shape's name  *)
(* alone is nothing to build from. The model has the two PARTS of a job,   *)
(* because the surfaces turn between them. One job runs at a time and is   *)
(* not interrupted. Every step of the model is one step of the device:     *)
(* first its cause (the value changes, or a part ends), then the looks     *)
(* that the store answers with no job, then, when no job runs, the choice  *)
(* of the next one. The store itself is not modelled: whether it answers a *)
(* look, and whether the shape a look names is built already, is left open *)
(* at every step, so every store is covered. It can answer a look and lack *)
(* a mesh of the shape it names: names are kept longer than meshes.        *)
(*                                                                         *)
(* THE CHOICE. Among the lanes that need a job, the one for which a job    *)
(* was begun longest ago goes first. So a value that keeps changing faster *)
(* than a look takes still brings a new shape to the screen with every job *)
(* of its lane.                                                            *)
(*                                                                         *)
(* A build can FAIL. The item then wants no shape, and the shape is not    *)
(* tried again.                                                            *)
(*                                                                         *)
(* The model keeps no values. A lane only ever compares what it reads now  *)
(* with what its last look read and with what its job in progress was      *)
(* begun for, and the shape it draws with the shape its item wants, so the *)
(* model keeps those comparisons and nothing else. A change of the value   *)
(* is to one never read before, or back to the one the last look read.     *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Follow  "build":   the build follows its look in the same job         *)
(*           "taken":   the build follows only a look that was taken       *)
(*           "look":    the look is a job of its own, and a lane that      *)
(*                      needs a look again gets that first                 *)
(*   Pick    "longest": the lane for which a job was begun longest ago     *)
(*           "lowest":  the first lane in a fixed order                    *)
(*   Failed  "kept":    a shape whose build failed is not wanted any more  *)
(*           "again":   it stays wanted, and is built again                *)
(*   Hand    "endless": the values may change for ever                     *)
(*           "bounded": they change MaxMoves times at most                 *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Lanes,     \* 1..n
          MaxMoves, Hand, Follow, Pick, Failed

VARIABLES need,   \* the item needs a look: nothing is shown for it yet, or what its surface reads is another
                  \* value than at its last look that was taken
          first,  \* no look of the item was taken yet
          has,    \* the item wants a shape. It wants none before its first look, when its script failed
                  \* and when the build of its shape failed
          draws,  \* what the lane draws: "none", "wanted" (the shape its item wants) or "older" (a shape
                  \* the item wanted earlier)
          job,    \* the one job in progress, or none. For a look, `a` says that the value changed since it
                  \* began. For a build, `a` says that the item still wants its shape and `b` that the lane
                  \* still draws what it drew when the build began. `n` flips whenever a job begins
          order,  \* the lanes, the one for which a job was begun longest ago first
          left,   \* how often a value may still change, when the hand is bounded
          \* The last two only record what happened, so that the properties can speak of it.
          beat,   \* flips whenever the lane takes a shape or a build for it fails
          pass    \* for each lane and each other lane: how many jobs of the other were begun while the
                  \* first needed one, since the first last got one; counted up to 2

vars == <<need, first, has, draws, job, order, left, beat, pass>>

Idle(n) == [kind |-> "none", lane |-> 0, a |-> FALSE, b |-> FALSE, n |-> n]

\* The item wants a shape that its lane does not draw.
NeedsBuild(h, d, l) == h[l] /\ d[l] # "wanted"
NeedsJob(ne, h, d, l) == ne[l] \/ NeedsBuild(h, d, l)

Min(x, y) == IF x < y THEN x ELSE y
Without(s, l) == SelectSeq(s, LAMBDA x : x # l)
\* What a lane draws once its item wants another shape than the lane draws, or none.
Aged(d) == IF d = "none" THEN "none" ELSE "older"

\* The job of lane l.
JobOf(ne, h, d, l, n) ==
  LET look == [kind |-> "look", lane |-> l, a |-> FALSE, b |-> FALSE, n |-> n]
      build == [kind |-> "build", lane |-> l, a |-> TRUE, b |-> TRUE, n |-> n]
  IN IF ne[l] THEN look ELSE build

\* The second and third parts of every step, after its cause has given ne1, fi1, h1, d1, bt1 and job1.
\* The looks that the store answers: for any of the items that need a look and have none in progress, the
\* look is taken at once and names a shape that is built ("built", and the lane takes it in the same step), one
\* that is not ("unbuilt") or none ("none"). Then the build that belongs to the look that ended, or, when no job runs, the next job.
\* `ended` is the lane whose look ended, or 0.
Settle(ne1, fi1, h1, d1, bt1, job1, ended) ==
  \E ans \in [Lanes -> {"no", "built", "unbuilt", "none"}] :
    LET can(l) == ne1[l] /\ ~(job1.kind = "look" /\ job1.lane = l)
        hit(l) == can(l) /\ ans[l] # "no"
        ne2 == [l \in Lanes |-> ne1[l] /\ ~hit(l)]
        fi2 == [l \in Lanes |-> fi1[l] /\ ~hit(l)]
        h2 == [l \in Lanes |-> IF hit(l) THEN ans[l] # "none" ELSE h1[l]]
        d2 == [l \in Lanes |-> IF hit(l) THEN (IF ans[l] = "built" THEN "wanted" ELSE Aged(d1[l])) ELSE d1[l]]
        bt2 == [l \in Lanes |-> IF hit(l) /\ ans[l] = "built" THEN ~bt1[l] ELSE bt1[l]]
        \* A build in progress for a lane whose look was answered: its item wants another shape now.
        job2 == IF job1.kind = "build" /\ hit(job1.lane)
                THEN [job1 EXCEPT !.a = FALSE, !.b = @ /\ ans[job1.lane] # "built"] ELSE job1
        W == {l \in Lanes : NeedsJob(ne2, h2, d2, l)}
        follows == Follow # "look" /\ ended # 0 /\ NeedsBuild(h2, d2, ended)
        next == IF Pick = "longest"
                THEN order[CHOOSE i \in 1..Len(order) : order[i] \in W /\ \A j \in 1..(i - 1) : order[j] \notin W]
                ELSE CHOOSE l \in W : \A m \in W : l <= m
    IN /\ \A l \in Lanes : ~can(l) => ans[l] = "no"
       /\ need' = ne2 /\ first' = fi2 /\ has' = h2 /\ draws' = d2 /\ beat' = bt2
       /\ IF follows
          THEN /\ job' = [kind |-> "build", lane |-> ended, a |-> TRUE, b |-> TRUE, n |-> 1 - job2.n]
               /\ UNCHANGED <<order, pass>>
          ELSE IF job2.kind = "none" /\ W # {}
          THEN /\ job' = JobOf(ne2, h2, d2, next, 1 - job2.n)
               /\ order' = Append(Without(order, next), next)
               /\ pass' = [l \in Lanes |->
                             IF l = next THEN [o \in Lanes |-> 0]
                             ELSE IF l \in W THEN [pass[l] EXCEPT ![next] = Min(2, @ + 1)]
                             ELSE pass[l]]
          ELSE job' = job2 /\ UNCHANGED <<order, pass>>

\* What the surface reads for the item of lane l changes: to a value never read before (`back` is FALSE), or
\* back to the value its last look was made for, as after an Undo. A look in progress for the item was
\* begun for another value than the new one either way.
Move(l, back) ==
  /\ back => need[l] /\ ~first[l]
  /\ Hand = "bounded" => left > 0
  /\ left' = IF Hand = "bounded" THEN left - 1 ELSE left
  /\ Settle([need EXCEPT ![l] = ~back], first, has, draws, beat,
            IF job.kind = "look" /\ job.lane = l THEN [job EXCEPT !.a = TRUE] ELSE job, 0)

\* A look ends. It is taken exactly when its item still needs a look: it then names a shape that is not
\* built, one that is, or none, and the item needs a look again when the value changed meanwhile. Otherwise
\* it lapses and nothing changes. The build of the shape the item wants follows either way.
LookEnds(how) ==
  /\ job.kind = "look"
  /\ LET l == job.lane
         taken == need[l]
     IN Settle(IF taken THEN [need EXCEPT ![l] = job.a] ELSE need,
               IF taken THEN [first EXCEPT ![l] = FALSE] ELSE first,
               IF taken THEN [has EXCEPT ![l] = how # "none"] ELSE has,
               IF taken THEN [draws EXCEPT ![l] = IF how = "built" THEN "wanted" ELSE Aged(@)] ELSE draws,
               IF taken /\ how = "built" THEN [beat EXCEPT ![l] = ~@] ELSE beat,
               Idle(job.n), IF taken \/ Follow # "taken" THEN l ELSE 0)
  /\ UNCHANGED left

\* A build ends. With a mesh: the lane takes it when its item wants it now, or when the lane still draws
\* what it drew when the build began, which is older. Without: the item wants no shape any more, unless a
\* look that was answered meanwhile named another.
BuildEnds(ok) ==
  /\ job.kind = "build"
  /\ LET l == job.lane
         takes == ok /\ (job.a \/ job.b)
     IN Settle(need, first,
               IF ~ok /\ Failed = "kept" /\ job.a THEN [has EXCEPT ![l] = FALSE] ELSE has,
               IF takes THEN [draws EXCEPT ![l] = IF job.a THEN "wanted" ELSE "older"] ELSE draws,
               IF takes \/ ~ok THEN [beat EXCEPT ![l] = ~@] ELSE beat,
               Idle(job.n), 0)
  /\ UNCHANGED left

Init ==
  /\ need = [l \in Lanes |-> TRUE] /\ first = [l \in Lanes |-> TRUE]
  /\ has = [l \in Lanes |-> FALSE] /\ draws = [l \in Lanes |-> "none"] /\ beat = [l \in Lanes |-> FALSE]
  \* Every lane is new and needs a look; the first one has the worker.
  /\ job = [kind |-> "look", lane |-> 1, a |-> FALSE, b |-> FALSE, n |-> 1]
  /\ order = [i \in 1..Cardinality(Lanes) |-> IF i = Cardinality(Lanes) THEN 1 ELSE i + 1]
  /\ left = MaxMoves
  /\ pass = [l \in Lanes |-> [o \in Lanes |-> IF l # 1 /\ o = 1 THEN 1 ELSE 0]]

Next ==
  \/ \E l \in Lanes, back \in BOOLEAN : Move(l, back)
  \/ \E how \in {"shape", "built", "none"} : LookEnds(how)
  \/ \E ok \in BOOLEAN : BuildEnds(ok)

Spec == Init /\ [][Next]_vars
\* The device keeps working: a job that runs ends. Nothing is assumed of what changes the values.
FairSpec == Spec /\ WF_vars(\E how \in {"shape", "built", "none"} : LookEnds(how))
                 /\ WF_vars(\E ok \in BOOLEAN : BuildEnds(ok))

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
\* Where the item of a look wants a shape that is not built when the look ends, its build begins in that step.
BuildFollowsItsLook ==
  [][(job.kind = "look" /\ job'.n # job.n /\ NeedsBuild(has', draws', job.lane)) =>
       (job'.kind = "build" /\ job'.lane = job.lane)]_vars

TypeOK ==
  /\ Lanes = 1..Cardinality(Lanes)
  /\ need \in [Lanes -> BOOLEAN] /\ first \in [Lanes -> BOOLEAN] /\ has \in [Lanes -> BOOLEAN]
  /\ draws \in [Lanes -> {"none", "wanted", "older"}]
  /\ \A l \in Lanes : (first[l] => need[l] /\ ~has[l] /\ draws[l] = "none") /\ (draws[l] = "wanted" => has[l])
  /\ job.kind \in {"none", "look", "build"} /\ (job.kind # "none" => job.lane \in Lanes)
  /\ Len(order) = Cardinality(Lanes) /\ {order[i] : i \in 1..Len(order)} = Lanes

\* The worker is never idle while an item needs a look or wants a shape that its lane does not draw.
WorksWhenNeeded == job.kind = "none" => \A l \in Lanes : ~NeedsJob(need, has, draws, l)

\* A look is begun only for an item that needs one, and a build only for a shape that its item wants and its
\* lane does not draw.
StartedOnlyIfNeeded ==
  [][job'.n # job.n =>
       IF job'.kind = "look" THEN need'[job'.lane] ELSE NeedsBuild(has', draws', job'.lane)]_vars

\* A lane that needs a job is passed over at most once by each other lane, whatever keeps changing.
PassedOverOnce == \A l \in Lanes, o \in Lanes : pass[l][o] <= 1

\* A lane whose item keeps wanting a shape that the lane does not draw keeps being given one, or told that
\* one could not be built: a value that changes faster than a look takes is still seen to change.
KeepsShowing ==
  \A l \in Lanes : (<>[]NeedsBuild(has, draws, l)) => []<><<beat'[l] # beat[l]>>_vars

\* When the values stop changing, the worker comes to rest with nothing left to do.
Rests == <>[](job.kind = "none" /\ \A l \in Lanes : ~NeedsJob(need, has, draws, l))
=============================================================================
