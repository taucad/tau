----------------------------- MODULE SceneParts -----------------------------
(***************************************************************************)
(* Shapes that share meshes: what one build does for several lanes.        *)
(*                                                                         *)
(* A shape is a list of parts, and here a set of meshes. Two shapes can    *)
(* list the same mesh, so the end of one build can complete a shape that   *)
(* the build was not for. SceneDisplay has one mesh for a shape and cannot *)
(* say this; everything else about lanes is there, and the choice between  *)
(* looks and builds is in SceneJobs. Every look here has been taken.       *)
(*                                                                         *)
(* A shape is HELD, for a surface, when every mesh on its list is in the   *)
(* store or on that surface's graphics card. This one test says when a     *)
(* lane takes the shape its item wants and when a lane needs a build.      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS Lanes,        \* a set of numbers
          Second,       \* the lanes that are on a second surface, with a graphics card of its own
          Shapes,       \* the shapes an item can want, each a set of meshes
          MaxTurns,     \* how often an item comes to want another shape
          MaxEvictions, \* how many meshes are thrown out of the store
          Handout,      \* "held": a build that ends gives every lane the shape it wants if that is held now
                        \* "own": only the lanes that want the shape the build was for
          Need          \* "held": a lane needs a build when the shape its item wants is not held
                        \* "drawn": when the lane does not draw it

VARIABLES wants,    \* wants[l]: the shape lane l's item wants
          draws,    \* draws[l]: the shape lane l draws, {} for nothing yet
          store,    \* the meshes in the store
          job,      \* 0, or the lane a build runs for
          target,   \* the shape that build is for
          made,     \* the meshes it makes
          order,    \* the lanes, the one for which a job was begun longest ago first
          turns, evictions

vars == <<wants, draws, store, job, target, made, order, turns, evictions>>

Meshes == UNION Shapes
Together(l, m) == (l \in Second) = (m \in Second)
Card(l) == UNION {draws[m] : m \in {k \in Lanes : Together(l, k)}}
Held(l, shape, inStore) == shape \subseteq (inStore \cup Card(l))

NeedsBuild(l) == IF Need = "held" THEN ~Held(l, wants[l], store) ELSE draws[l] # wants[l]

Init ==
  /\ wants \in [Lanes -> Shapes]
  /\ draws = [l \in Lanes |-> {}]
  /\ store = {} /\ job = 0 /\ target = {} /\ made = {}
  /\ order \in {s \in [1..Cardinality(Lanes) -> Lanes] : {s[i] : i \in 1..Cardinality(Lanes)} = Lanes}
  /\ turns = 0 /\ evictions = 0

\* A look that was taken names another shape. The lane takes it in the same step when it is held.
Turn(l, shape) ==
  /\ turns < MaxTurns /\ shape # wants[l]
  /\ turns' = turns + 1
  /\ wants' = [wants EXCEPT ![l] = shape]
  /\ draws' = IF Held(l, shape, store) THEN [draws EXCEPT ![l] = shape] ELSE draws
  /\ UNCHANGED <<store, job, target, made, order, evictions>>

\* The free worker builds for the lane that has waited longest among those that need a build.
Start ==
  /\ job = 0
  /\ \E i \in 1..Len(order) :
       LET l == order[i] IN
       /\ NeedsBuild(l)
       /\ \A j \in 1..(i - 1) : ~NeedsBuild(order[j])
       /\ job' = l /\ target' = wants[l] /\ made' = wants[l] \ store
       /\ order' = Append(SelectSeq(order, LAMBDA x : x # l), l)
  /\ UNCHANGED <<wants, draws, store, turns, evictions>>

End ==
  /\ job # 0
  /\ store' = store \cup made
  /\ draws' = [l \in Lanes |->
                 IF /\ Held(l, wants[l], store')
                    /\ Handout = "held" \/ wants[l] = target
                 THEN wants[l] ELSE draws[l]]
  /\ job' = 0 /\ target' = {} /\ made' = {}
  /\ UNCHANGED <<wants, order, turns, evictions>>

\* Between two jobs any mesh can be thrown out of the store. What is drawn stays on its graphics card.
Evict(m) ==
  /\ job = 0 /\ evictions < MaxEvictions /\ m \in store
  /\ store' = store \ {m} /\ evictions' = evictions + 1
  /\ UNCHANGED <<wants, draws, job, target, made, order, turns>>

Next ==
  \/ \E l \in Lanes, s \in Shapes : Turn(l, s)
  \/ Start
  \/ End
  \/ \E m \in Meshes : Evict(m)

Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Start) /\ WF_vars(End)

TypeOK ==
  /\ wants \in [Lanes -> Shapes] /\ draws \in [Lanes -> Shapes \cup {{}}]
  /\ store \subseteq Meshes /\ made \subseteq Meshes /\ job \in Lanes \cup {0}

\* Nothing held waits to be shown, whichever build completed it.
ShowsWhatIsHeld == \A l \in Lanes : Held(l, wants[l], store) => draws[l] = wants[l]

\* A build that is begun has a mesh to make.
NoEmptyBuild == job # 0 => made # {}

\* When the items stop changing, every lane comes to draw what its item wants and the worker rests.
AllDrawn == <>[](job = 0 /\ \A l \in Lanes : draws[l] = wants[l])
=============================================================================
