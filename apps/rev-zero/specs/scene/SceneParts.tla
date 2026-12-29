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
(* A shape is HELD when every mesh on its list is in the store or on the   *)
(* graphics card. The device has one card, which every surface draws from. *)
(* This one test says when a lane takes the shape its item wants and when  *)
(* a lane needs a build.                                                   *)
(*                                                                         *)
(* A build that cannot make one of its meshes fails, but only after it has *)
(* made every other one. Those are in the store all the same, and can      *)
(* complete another shape. The failure is kept under the mesh, so every    *)
(* shape that lists the mesh is LOST: no build is begun for it, and its    *)
(* item keeps what it draws.                                               *)
(*                                                                         *)
(* A build can also fail in PASSING: it was short of memory, or a kernel   *)
(* panicked. That says nothing about the meshes and is not kept. The items *)
(* that want the shape the build was for then GIVE UP, unless it is held:  *)
(* no build is begun for them until their next look, or the device would   *)
(* try without end. An item that wants another shape is not concerned, and *)
(* its own build is still tried. An item that gave up takes its shape as   *)
(* soon as another build completes it.                                     *)
(*                                                                         *)
(* The folder on disk is shared by every project, so a mesh can also ARRIVE *)
(* that another project made. No lane is told. When the next job would be  *)
(* begun for a lane whose shape is held by then, nothing is begun: every   *)
(* lane takes what it wants and is held, and the choice is made again.     *)
(*                                                                         *)
(* The store is what the engine has, in memory or on disk. A mesh that     *)
(* could not be written is given back with the memory and one whose file   *)
(* cannot be read is found missing: both are an Evict here.                *)
(*                                                                         *)
(* What the card has when a job begins stays on it until the job ends. The *)
(* build leaves those meshes out, so without this it could end well and    *)
(* its own lane could not take the shape. Everything else that no lane     *)
(* draws goes in the step in which it is not drawn any more.               *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS Lanes,        \* a set of numbers
          Second,       \* the lanes that are on a second surface
          Shapes,       \* the shapes an item can want, each a set of meshes
          Broken,       \* the meshes that cannot be made
          MaxTurns,     \* how often an item comes to want another shape
          MaxEvictions, \* how many meshes are thrown out of the store
          MaxPassing,   \* how many builds fail in passing
          Cards,        \* "one": all surfaces draw from one graphics card
                        \* "each": every surface has a card of its own
          Frees,        \* "at once": what nothing needs leaves the card in the step in which that becomes so
                        \* "later": in a step of its own, which can come after the next job has begun
          Told,         \* "shape": the items that want the shape the build was for give it up
                        \* "mesh": every item whose shape lacks one of the meshes that were not made
          GiveUp,       \* "until held": an item that gave up takes its shape when it is held again
                        \* "until a look": it wants none until its next look
          Handout,      \* "held": a build that ends gives every lane the shape it wants if that is held now
                        \* "own": only the lanes that want the shape the build was for
          AfterFailure, \* "held": a build that fails hands out like any other
                        \* "nothing": it hands out nothing
          Blame,        \* "mesh": a failure is kept under the mesh that could not be made
                        \* "shape": under the shape the build was for
          Makes,        \* "lacking": a build makes the meshes that are neither in the store nor on the card
                        \* "unstored": those that are not in the store
          AtFailure,    \* "goes on": a build makes every other mesh after one that it cannot make
                        \* "stops": it ends there
          Keeps,        \* "for the job": what the card has when a job begins stays until the job ends
                        \* "what is drawn": a mesh leaves the card as soon as no lane draws it
          MaxArrivals,  \* how many meshes come into the store from elsewhere
          Arrived,      \* "taken": a lane whose shape came from elsewhere takes it when a job would be begun for it
                        \* "left": no job is begun for it, and nothing else happens
          Need          \* "held": a lane needs a build when the shape its item wants is not held
                        \* "drawn": when the lane does not draw it

VARIABLES wants,    \* wants[l]: the shape lane l's item wants
          draws,    \* draws[l]: the shape lane l draws, {} for nothing yet
          store,    \* the meshes in the store
          job,      \* 0, or the lane a build runs for
          target,   \* the shape that build is for
          made,     \* the meshes it makes
          kept,     \* what the card of its surface had when it began
          failed,   \* the shapes known to be lost, by what each failure is kept under
          gaveUp,   \* the lanes whose item gave up its shape after a failure in passing
          stays,    \* what stays on the card beyond what is drawn and what the job needs
          again,    \* whether a build was begun for a mesh that had failed before
          order,    \* the lanes, the one for which a job was begun longest ago first
          turns, evictions, passing,
          arrivals, \* how many meshes came from elsewhere
          came      \* those of them that the lanes have not been told of

vars == <<wants, draws, store, job, target, made, kept, failed, gaveUp, stays, again, order, turns, evictions, passing, arrivals, came>>

Meshes == UNION Shapes
Together(l, m) == Cards = "one" \/ (l \in Second) = (m \in Second)
Card(l) == UNION {draws[m] : m \in {k \in Lanes : Together(l, k)}}
             \cup (IF job # 0 /\ Together(l, job) THEN kept ELSE {}) \cup stays
Held(l, shape, inStore) == shape \subseteq (inStore \cup Card(l))

\* failed.mesh holds what could not be made, failed.shape the shapes whose build failed.
Lost(shape) == IF Blame = "mesh" THEN shape \cap failed.mesh # {} ELSE shape \in failed.shape

NeedsBuild(l) == ~Lost(wants[l]) /\ l \notin gaveUp /\ IF Need = "held" THEN ~Held(l, wants[l], store) ELSE draws[l] # wants[l]

Init ==
  /\ wants \in [Lanes -> Shapes]
  /\ draws = [l \in Lanes |-> {}]
  /\ store = {} /\ job = 0 /\ target = {} /\ made = {} /\ kept = {}
  /\ failed = [mesh |-> {}, shape |-> {}] /\ again = FALSE /\ gaveUp = {} /\ stays = {}
  /\ order \in {s \in [1..Cardinality(Lanes) -> Lanes] : {s[i] : i \in 1..Cardinality(Lanes)} = Lanes}
  /\ turns = 0 /\ evictions = 0 /\ passing = 0
  /\ arrivals = 0 /\ came = {}

\* What was on the card and is drawn no more. With "at once" it is gone in this step.
Lingers == stays' = IF Frees = "at once" THEN {}
                    ELSE (stays \cup UNION {draws[l] : l \in Lanes}) \ UNION {draws'[l] : l \in Lanes}

\* A look that was taken names another shape. The lane takes it in the same step when it is held.
Turn(l, shape) ==
  /\ turns < MaxTurns /\ shape # wants[l]
  /\ turns' = turns + 1
  /\ wants' = [wants EXCEPT ![l] = shape]
  /\ draws' = IF Held(l, shape, store) THEN [draws EXCEPT ![l] = shape] ELSE draws
  /\ gaveUp' = gaveUp \ {l}
  /\ Lingers
  /\ UNCHANGED <<store, job, target, made, kept, failed, again, order, evictions, passing, arrivals, came>>

\* What a build for lane l has to make.
Lacks(l) == wants[l] \ (IF Makes = "lacking" THEN store \cup Card(l) ELSE store)

\* The free worker builds for the lane that has waited longest among those that need a build.
Start ==
  /\ job = 0
  /\ \E i \in 1..Len(order) :
       LET l == order[i] IN
       /\ NeedsBuild(l)
       /\ \A j \in 1..(i - 1) : ~NeedsBuild(order[j])
       /\ job' = l /\ target' = wants[l] /\ made' = Lacks(l)
       /\ kept' = IF Keeps = "for the job" THEN Card(l) ELSE {}
       /\ again' = (again \/ Lacks(l) \cap failed.mesh # {})
       /\ order' = Append(SelectSeq(order, LAMBDA x : x # l), l)
  /\ UNCHANGED <<wants, draws, store, failed, gaveUp, stays, turns, evictions, passing, arrivals, came>>

\* Every lane whose item wants a shape that is held now takes it. An item that gave up and takes its shape has it again.
HandOut(inStore) ==
  LET gets(l) == /\ Held(l, wants[l], inStore)
                 /\ Handout = "held" \/ wants[l] = target
                 /\ GiveUp = "until held" \/ l \notin gaveUp
  IN /\ draws' = [l \in Lanes |-> IF gets(l) THEN wants[l] ELSE draws[l]]
     /\ gaveUp' = {l \in gaveUp : ~gets(l)}
     /\ Lingers

End ==
  /\ job # 0 /\ made \cap Broken = {}
  /\ store' = store \cup made
  /\ HandOut(store')
  /\ job' = 0 /\ target' = {} /\ made' = {} /\ kept' = {}
  /\ UNCHANGED <<wants, failed, again, order, turns, evictions, passing, arrivals>> /\ came' = {}

\* A build that meets meshes it cannot make. One that stops at the first may have made any of the others before that.
Fail ==
  /\ job # 0 /\ made \cap Broken # {}
  /\ \E lost \in SUBSET (made \cap Broken) \ {{}}, good \in SUBSET (made \ Broken) :
       /\ IF AtFailure = "goes on" THEN lost = made \cap Broken /\ good = made \ Broken ELSE Cardinality(lost) = 1
       /\ store' = store \cup good
       /\ failed' = [mesh |-> failed.mesh \cup lost, shape |-> failed.shape \cup {target}]
  /\ IF AfterFailure = "held" THEN HandOut(store') ELSE UNCHANGED <<draws, gaveUp, stays>>
  /\ job' = 0 /\ target' = {} /\ made' = {} /\ kept' = {}
  /\ UNCHANGED <<wants, again, order, turns, evictions, passing, arrivals>> /\ came' = {}

\* A build that fails in passing. It may have made any of its meshes. Every item that wants the shape it was for gives it
\* up, on every surface, unless the shape is held.
FailInPassing ==
  /\ job # 0 /\ passing < MaxPassing
  /\ passing' = passing + 1
  /\ \E good \in SUBSET (made \ Broken) :
       LET lost == made \ good
           told(l) == (IF Told = "shape" THEN wants[l] = target ELSE wants[l] \cap lost # {}) /\ ~Held(l, wants[l], store \cup good)
       IN /\ lost # {}
          /\ store' = store \cup good
          /\ draws' = [l \in Lanes |-> IF Held(l, wants[l], store \cup good) THEN wants[l] ELSE draws[l]]
          /\ gaveUp' = {l \in Lanes : told(l) \/ (l \in gaveUp /\ ~Held(l, wants[l], store \cup good))}
  /\ Lingers
  /\ job' = 0 /\ target' = {} /\ made' = {} /\ kept' = {}
  /\ UNCHANGED <<wants, failed, again, order, turns, evictions, arrivals>> /\ came' = {}

\* A mesh that somebody else made is in the store from now on.
Arrive(m) ==
  /\ arrivals < MaxArrivals /\ m \notin store /\ m \notin Broken
  /\ arrivals' = arrivals + 1 /\ store' = store \cup {m} /\ came' = came \cup {m}
  /\ UNCHANGED <<wants, draws, job, target, made, kept, failed, gaveUp, stays, again, order, turns, evictions, passing>>

\* A lane that waits is found to have its shape when a job would be begun for it. Every lane is told.
Take ==
  /\ Arrived = "taken" /\ job = 0 /\ came # {}
  /\ \E l \in Lanes : ~Lost(wants[l]) /\ l \notin gaveUp /\ draws[l] # wants[l] /\ Held(l, wants[l], store)
  /\ HandOut(store) /\ came' = {}
  /\ UNCHANGED <<wants, store, job, target, made, kept, failed, again, order, turns, evictions, passing, arrivals>>

\* The mistake "later": what is drawn no more leaves the card in a step of its own, unless a job may need it.
Free(m) ==
  /\ m \in stays \ kept
  /\ stays' = stays \ {m}
  /\ UNCHANGED <<wants, draws, store, job, target, made, kept, failed, gaveUp, again, order, turns, evictions, passing, arrivals, came>>

\* Between two jobs any mesh can be thrown out of the store. What is drawn stays on its graphics card.
Evict(m) ==
  /\ job = 0 /\ evictions < MaxEvictions /\ m \in store
  /\ store' = store \ {m} /\ evictions' = evictions + 1
  /\ UNCHANGED <<wants, draws, job, target, made, kept, failed, gaveUp, stays, again, order, turns, passing, arrivals, came>>

Next ==
  \/ \E l \in Lanes, s \in Shapes : Turn(l, s)
  \/ Start
  \/ End
  \/ Fail
  \/ FailInPassing
  \/ \E m \in Meshes : Free(m)
  \/ \E m \in Meshes : Evict(m)
  \/ \E m \in Meshes : Arrive(m)
  \/ Take

Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Start) /\ WF_vars(End) /\ WF_vars(Fail) /\ WF_vars(Take)

TypeOK ==
  /\ wants \in [Lanes -> Shapes] /\ draws \in [Lanes -> Shapes \cup {{}}]
  /\ gaveUp \subseteq Lanes /\ stays \subseteq Meshes
  /\ failed.mesh \subseteq Broken /\ failed.shape \subseteq Shapes /\ again \in BOOLEAN
  /\ came \subseteq Meshes
  /\ store \subseteq Meshes \ Broken /\ made \subseteq Meshes /\ kept \subseteq Meshes /\ job \in Lanes \cup {0}

\* Nothing held waits to be shown, whichever build completed it, except for what came from elsewhere until that is noticed.
ShowsWhatIsHeld == \A l \in Lanes : Held(l, wants[l], store) /\ wants[l] \cap came = {} => draws[l] = wants[l]

\* A build that is begun has a mesh to make.
NoEmptyBuild == job # 0 => made # {}

\* A mesh that any surface draws is not made again, unless it came from elsewhere while it was being made.
MakesNothingDrawn == job # 0 => made \cap UNION {draws[l] : l \in Lanes} \subseteq came

\* The card holds what is drawn and, while a job runs, what it held when that began, so it does not grow with the length
\* of a drag. Between two jobs it holds what is drawn and nothing else.
CardIsLean == stays \subseteq kept

\* Every mesh of a shape whose build failed is there or known to fail while nothing was thrown out. So the run that named
\* the shape still counts, and no script runs again for it.
FailedRunCounts == evictions = 0 => \A s \in failed.shape : s \subseteq store \cup failed.mesh \cup UNION {Card(l) : l \in Lanes}

\* A mesh that could not be made is not tried again, whatever shape lists it.
FailedIsKnown == ~again

\* A build that ends well shows its shape on the lane it was begun for, if the item there still wants it.
JobShows == [][job # 0 /\ job' = 0 /\ failed' = failed /\ passing' = passing /\ wants[job] = target => draws'[job] = target]_vars

\* An item gives its shape up only in the step in which a build of that shape failed.
OwnBuildFailed == [][\A l \in Lanes : l \in gaveUp' \ gaveUp => wants[l] = target]_vars

\* When the items stop changing, the worker rests and every lane draws what its item wants, or the shape
\* is lost or was given up.
AllDrawn == <>[](job = 0 /\ \A l \in Lanes : draws[l] = wants[l] \/ Lost(wants[l]) \/ l \in gaveUp)
=============================================================================
