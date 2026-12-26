---------------------------- MODULE SceneDisplay ----------------------------
(***************************************************************************)
(* What is drawn while shapes are still being built, on several surfaces   *)
(* at once. README.md beside this file says what is checked and maps each  *)
(* action to the code to come.                                             *)
(*                                                                         *)
(* A SURFACE is anything that draws a scene: the person's screen, the room *)
(* in AR, the camera of an agent, a small picture in a list. Two surfaces  *)
(* may show the same view of the history or different ones.                *)
(*                                                                         *)
(* A surface WANTS a scene: for each item in it, a mesh (named by the key  *)
(* of the shape) and a placement. Which scene a version of the history     *)
(* gives is not modelled here; SceneHistory and the Lean files cover it. A *)
(* surface DRAWS one lane for each item: the mesh on screen, the mesh it   *)
(* is still morphing away from, and the placement. A lane that waits for   *)
(* its mesh keeps drawing the last one it had.                             *)
(*                                                                         *)
(* Meshes are built by jobs that cannot be interrupted once started. A     *)
(* finished mesh goes into one store that every surface reads. There is no *)
(* queue of work: what to build next is worked out from what the surfaces  *)
(* want now, so nothing waits for a scene that nobody wants any more.      *)
(*                                                                         *)
(* A picture (for the person's conversation, or for an agent) is taken on  *)
(* a surface of its own, a CAMERA. A camera wants exactly the scene that   *)
(* was asked for and does not turn until the picture is taken. The picture *)
(* is taken only when every lane draws what the camera wants, so it shows  *)
(* exactly the scene on its label, whatever the person does meanwhile. A   *)
(* camera's lanes never morph: a picture never shows a shape in between    *)
(* two builds.                                                             *)
(*                                                                         *)
(* A build that fails is a result like any other here: the mesh an item    *)
(* wants then names the failure. How a lane draws that (the last good      *)
(* shape dimmed on the screen, a marked box in a picture) is below this    *)
(* model.                                                                  *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Match    "key":       a lane belongs to an item                       *)
(*            "position":  a lane belongs to a place in the list of items  *)
(*   Place    "now":       a placement is drawn as soon as it is wanted    *)
(*            "with-mesh": it waits for the item's mesh                    *)
(*   Deliver  "wanted":    a finished mesh goes to the lanes that want it  *)
(*            "asked":     it goes to the lanes that wanted it when the    *)
(*                         job started                                     *)
(*   Jobs     "shared":    one job for a mesh, whoever wants it            *)
(*            "per-view":  each surface starts its own                     *)
(*   Free     "after":     a mesh is freed when no lane draws it or morphs *)
(*                         from it                                         *)
(*            "eager":     it is freed when no lane draws it               *)
(*   Shoot    "settled":   a picture waits until the camera is settled     *)
(*            "at-once":   it is taken when asked for                      *)
(*   Pin      "held":      a camera does not turn while a picture of it is *)
(*                         awaited                                         *)
(*            "loose":     it may turn, as the person's screen does        *)
(*   Serve    "all":       jobs are started for every surface              *)
(*            "front":     only for the person's screen                    *)
(*   Morph    "screens":   a camera's lane takes its mesh at once; only    *)
(*                         the other surfaces morph from the mesh before   *)
(*            "all":       a camera's lanes morph too                      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Surfaces, Front, Cameras, Items, Keys, Places, Workers,
          MaxTurns, MaxShots, MaxEvictions,
          Match, Place, Deliver, Jobs, Free, Shoot, Pin, Serve, Morph

VARIABLES want,     \* the scene each surface wants: item -> mesh and placement
          lane,     \* what each surface draws: lane -> mesh, the mesh it morphs from, placement
          store,    \* the built meshes, shared by every surface
          running,  \* the jobs in progress
          held,     \* the meshes each surface has on the graphics card
          asks,     \* pictures asked for and not taken yet
          left,     \* how many turns, pictures and evictions may still happen
          \* The rest only records what happened, so that the properties can speak of it.
          had,      \* every mesh an item of a surface ever wanted
          runs,     \* how often each mesh was built
          evicted,  \* how often each mesh was thrown out of the store
          shots     \* the pictures taken

vars == <<want, lane, store, running, held, asks, left, had, runs, evicted, shots>>

Alike == Permutations(Keys) \cup Permutations(Places) \cup Permutations(Cameras)
           \cup Permutations(Surfaces \ (Cameras \cup {Front}))

\* Every scene a surface can want: some of the items, each with a mesh and a placement.
Scenes == UNION {[D -> [mesh : Keys, place : Places]] : D \in SUBSET Items}

\* Items are numbers, so a list of items has an order.
Rank(i, D) == Cardinality({j \in D : j <= i})
LaneOf(v, i) == IF Match = "key" THEN i ELSE Rank(i, DOMAIN want[v])
Drawn(v, i) == lane[v][LaneOf(v, i)]

\* Item i of surface v cannot be drawn as wanted until its mesh is built.
Needs(v, i) == LET m == want[v][i].mesh
               IN Drawn(v, i).mesh # m /\ m \notin store /\ m \notin held[v]
NeededBy(v) == {want[v][i].mesh : i \in {j \in DOMAIN want[v] : Needs(v, j)}}
Settled(v) == \A i \in DOMAIN want[v] :
                Drawn(v, i).mesh = want[v][i].mesh /\ Drawn(v, i).place = want[v][i].place
Pixels(v) == [i \in DOMAIN want[v] |-> [mesh |-> Drawn(v, i).mesh, place |-> Drawn(v, i).place]]

\* The surface turns to another scene: a new version, an undo, an alternative.
Turn(v, S) ==
  /\ left.turns > 0 /\ S # want[v]
  /\ Pin = "held" => \A a \in asks : a.surface # v
  /\ LET D == DOMAIN S
         ids == IF Match = "key" THEN D ELSE 1..Cardinality(D)
         ItemAt(id) == IF Match = "key" THEN id ELSE CHOOSE i \in D : Rank(i, D) = id
     IN lane' = [lane EXCEPT ![v] =
                   [id \in ids |->
                      IF id \in DOMAIN lane[v]
                      THEN [lane[v][id] EXCEPT !.place = IF Place = "now" THEN S[ItemAt(id)].place ELSE @]
                      ELSE [mesh |-> 0, from |-> 0, place |-> S[ItemAt(id)].place]]]
  /\ want' = [want EXCEPT ![v] = S]
  /\ had' = [had EXCEPT ![v] = [i \in Items |-> IF i \in DOMAIN S THEN @[i] \cup {S[i].mesh} ELSE @[i]]]
  /\ left' = [left EXCEPT !.turns = @ - 1]
  /\ UNCHANGED <<store, running, held, asks, runs, evicted, shots>>

\* A free worker starts building a mesh that surface v needs.
Start(v, k) ==
  /\ k \in NeededBy(v)
  /\ Serve = "front" => v = Front
  /\ Cardinality(running) < Workers
  /\ \A j \in running : j.key = k => Jobs = "per-view" /\ j.by # v
  /\ running' = running \cup
       {[by |-> v, key |-> k,
         for |-> IF Deliver = "asked"
                 THEN {<<u, i>> \in Surfaces \X Items : i \in DOMAIN want[u] /\ want[u][i].mesh = k}
                 ELSE {}]}
  /\ runs' = [runs EXCEPT ![k] = @ + 1]
  /\ UNCHANGED <<want, lane, store, held, asks, left, had, evicted, shots>>

\* A job ends. Its mesh is stored whether or not anyone still wants it.
Finish(j) ==
  /\ j \in running
  /\ running' = running \ {j}
  /\ store' = store \cup {j.key}
  /\ IF Deliver = "wanted"
     THEN UNCHANGED <<lane, held>>
     ELSE /\ lane' = [v \in Surfaces |->
                        [id \in DOMAIN lane[v] |->
                           IF \E i \in DOMAIN want[v] : <<v, i>> \in j.for /\ LaneOf(v, i) = id
                           THEN [lane[v][id] EXCEPT !.mesh = j.key, !.from = lane[v][id].mesh]
                           ELSE lane[v][id]]]
          /\ held' = [v \in Surfaces |->
                        IF \E i \in DOMAIN want[v] : <<v, i>> \in j.for THEN held[v] \cup {j.key} ELSE held[v]]
  /\ UNCHANGED <<want, asks, left, had, runs, evicted, shots>>

\* A lane takes the mesh its item wants, from the store or from what the surface already has on the card.
Show(v, i) ==
  /\ i \in DOMAIN want[v]
  /\ LET m == want[v][i].mesh
         id == LaneOf(v, i)
     IN /\ lane[v][id].mesh # m
        /\ m \in store \/ m \in held[v]
        /\ lane' = [lane EXCEPT ![v][id] =
                       [mesh |-> m,
                        from |-> IF Morph = "screens" /\ v \in Cameras THEN 0 ELSE @.mesh,
                        place |-> want[v][i].place]]
        /\ held' = [held EXCEPT ![v] = @ \cup {m}]
  /\ UNCHANGED <<want, store, running, asks, left, had, runs, evicted, shots>>

\* A lane has finished morphing from its earlier mesh.
Morphed(v, id) ==
  /\ id \in DOMAIN lane[v] /\ lane[v][id].from # 0
  /\ lane' = [lane EXCEPT ![v][id].from = 0]
  /\ UNCHANGED <<want, store, running, held, asks, left, had, runs, evicted, shots>>

\* A mesh nobody draws is taken off the graphics card.
Release(v, k) ==
  /\ k \in held[v]
  /\ \A id \in DOMAIN lane[v] : lane[v][id].mesh # k /\ (Free = "after" => lane[v][id].from # k)
  /\ held' = [held EXCEPT ![v] = @ \ {k}]
  /\ UNCHANGED <<want, lane, store, running, asks, left, had, runs, evicted, shots>>

\* Memory runs short and a built mesh is thrown out of the store.
Evict(k) ==
  /\ left.evictions > 0 /\ k \in store
  /\ store' = store \ {k}
  /\ evicted' = [evicted EXCEPT ![k] = @ + 1]
  /\ left' = [left EXCEPT !.evictions = @ - 1]
  /\ UNCHANGED <<want, lane, running, held, asks, had, runs, shots>>

\* Someone asks for a picture of what camera v wants now.
Ask(v) ==
  /\ v \in Cameras /\ left.shots > 0
  /\ asks' = asks \cup {[surface |-> v, scene |-> want[v]]}
  /\ left' = [left EXCEPT !.shots = @ - 1]
  /\ UNCHANGED <<want, lane, store, running, held, had, runs, evicted, shots>>

Take(a) ==
  /\ a \in asks
  /\ Shoot = "settled" => Settled(a.surface)
  /\ shots' = shots \cup {[label |-> a.scene, pixels |-> Pixels(a.surface),
                           morphing |-> \E id \in DOMAIN lane[a.surface] : lane[a.surface][id].from # 0]}
  /\ asks' = asks \ {a}
  /\ UNCHANGED <<want, lane, store, running, held, left, had, runs, evicted>>

Init ==
  /\ want = [v \in Surfaces |-> <<>>]
  /\ lane = [v \in Surfaces |-> <<>>]
  /\ store = {} /\ running = {} /\ asks = {} /\ shots = {}
  /\ held = [v \in Surfaces |-> {}]
  /\ left = [turns |-> MaxTurns, shots |-> MaxShots, evictions |-> MaxEvictions]
  /\ had = [v \in Surfaces |-> [i \in Items |-> {}]]
  /\ runs = [k \in Keys |-> 0]
  /\ evicted = [k \in Keys |-> 0]

Next ==
  \/ \E v \in Surfaces, S \in Scenes : Turn(v, S)
  \/ \E v \in Surfaces, k \in Keys : Start(v, k) \/ Release(v, k)
  \/ \E j \in running : Finish(j)
  \/ \E v \in Surfaces, i \in Items : Show(v, i) \/ Morphed(v, i)
  \/ \E k \in Keys : Evict(k)
  \/ \E v \in Surfaces : Ask(v)
  \/ \E a \in asks : Take(a)

Spec == Init /\ [][Next]_vars
\* The device keeps working. Nothing is assumed about people or agents.
Fairness ==
  /\ \A v \in Surfaces, k \in Keys : WF_vars(Start(v, k)) /\ WF_vars(Release(v, k))
  /\ WF_vars(\E j \in running : Finish(j))
  /\ \A v \in Surfaces, i \in Items : WF_vars(Show(v, i)) /\ WF_vars(Morphed(v, i))
  /\ WF_vars(\E a \in asks : Take(a))
FairSpec == Spec /\ Fairness

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
TypeOK ==
  /\ store \subseteq Keys
  /\ \A j \in running : j.key \in Keys /\ j.by \in Surfaces
  /\ Cardinality(running) <= Workers
  /\ Cameras \subseteq Surfaces /\ \A a \in asks : a.surface \in Cameras
  /\ \A v \in Surfaces : /\ want[v] \in Scenes /\ held[v] \subseteq Keys
                         /\ \A i \in DOMAIN want[v] : LaneOf(v, i) \in DOMAIN lane[v]

\* A placement is on screen as soon as it is wanted, whatever is still being built.
PlacementIsCurrent ==
  \A v \in Surfaces : \A i \in DOMAIN want[v] : Drawn(v, i).place = want[v][i].place

\* An item is drawn with a mesh it wanted at some time, never with another item's mesh.
LastGoodIsOwn ==
  \A v \in Surfaces : \A i \in DOMAIN want[v] : Drawn(v, i).mesh \in had[v][i] \cup {0}

\* Whatever a lane draws or morphs from is on the graphics card.
DrawnIsHeld ==
  \A v \in Surfaces : \A id \in DOMAIN lane[v] :
    /\ lane[v][id].mesh # 0 => lane[v][id].mesh \in held[v]
    /\ lane[v][id].from # 0 => lane[v][id].from \in held[v]

\* A mesh is built once, however many surfaces want it, unless it was thrown out in between.
BuiltOnce == \A k \in Keys : runs[k] <= 1 + evicted[k]

\* A picture shows exactly the scene that was asked for, which is the scene on its label, and no shape
\* in between two builds.
PictureIsExact == \A s \in shots : s.pixels = s.label /\ ~s.morphing

\* A lane that draws what its item wants keeps drawing it until the item wants something else.
NoStepBack ==
  [][\A v \in Surfaces : \A i \in DOMAIN want[v] :
       (/\ i \in DOMAIN want'[v]
        /\ want'[v][i].mesh = want[v][i].mesh
        /\ Drawn(v, i).mesh = want[v][i].mesh) => Drawn(v, i)'.mesh = want'[v][i].mesh]_vars

\* When people and agents stop, every surface comes to draw what it wants, every picture asked for is
\* taken, no job runs and nothing is left on the graphics card that no lane draws.
Quiet ==
  /\ running = {} /\ asks = {}
  /\ \A v \in Surfaces : /\ Settled(v)
                         /\ \A id \in DOMAIN lane[v] : lane[v][id].from = 0
                         /\ held[v] = {lane[v][id].mesh : id \in DOMAIN lane[v]}
Settles == <>[]Quiet
=============================================================================
