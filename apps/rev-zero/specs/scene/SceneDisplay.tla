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
(* A lane changes its mesh at two moments only, each in the same step as   *)
(* its cause. When its surface TURNS, it takes the mesh its item now wants *)
(* if that mesh is built already. When a build ENDS, the mesh goes to      *)
(* every lane whose item wants it now, and also to every lane whose item   *)
(* wanted it when the build started and which still draws something older: *)
(* a finished build is drawn on the way, or a shape that keeps changing    *)
(* faster than it can be built would never be drawn at all. "Older" is     *)
(* told by the turn at which the item wanted the mesh, which each lane and *)
(* each build remembers, so a lane only ever moves forward.                *)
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
(*   Deliver  "forward":   a finished mesh goes to the lanes that want it  *)
(*                         and to those it was started for that still draw *)
(*                         something older                                 *)
(*            "wanted":    only to the lanes that want it now              *)
(*            "asked":     to the lanes it was started for, whatever they  *)
(*                         draw                                            *)
(*            "waiting":   to the lanes it was started for that do not     *)
(*                         draw what they want, older or not               *)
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
          age,      \* how many times each surface has turned
          lane,     \* what each surface draws: lane -> mesh, the mesh it morphs from, placement, and the
                    \* turn at which its item wanted that mesh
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

vars == <<want, age, lane, store, running, held, asks, left, had, runs, evicted, shots>>

Alike == Permutations(Keys) \cup Permutations(Places) \cup Permutations(Cameras)
           \cup Permutations(Surfaces \ (Cameras \cup {Front}))

\* Every scene a surface can want: some of the items, each with a mesh and a placement.
Scenes == UNION {[D -> [mesh : Keys, place : Places]] : D \in SUBSET Items}

\* Items are numbers, so a list of items has an order.
Rank(i, D) == Cardinality({j \in D : j <= i})
LaneOf(v, i) == IF Match = "key" THEN i ELSE Rank(i, DOMAIN want[v])
Drawn(v, i) == lane[v][LaneOf(v, i)]
Max(S) == CHOOSE x \in S : \A y \in S : y <= x
\* Mesh m is built and within reach of surface v: in the store, or still on its graphics card.
Ready(v, m) == m \in store \/ m \in held[v]
\* A lane that takes mesh m morphs from the mesh it drew, unless it belongs to a camera.
Taking(v, l, m, place, at) ==
  [mesh |-> m, from |-> IF Morph = "screens" /\ v \in Cameras THEN 0 ELSE l.mesh, place |-> place, at |-> at]

\* Item i of surface v cannot be drawn as wanted until its mesh is built.
Needs(v, i) == LET m == want[v][i].mesh
               IN Drawn(v, i).mesh # m /\ m \notin store /\ m \notin held[v]
NeededBy(v) == {want[v][i].mesh : i \in {j \in DOMAIN want[v] : Needs(v, j)}}
Settled(v) == \A i \in DOMAIN want[v] :
                Drawn(v, i).mesh = want[v][i].mesh /\ Drawn(v, i).place = want[v][i].place
Pixels(v) == [i \in DOMAIN want[v] |-> [mesh |-> Drawn(v, i).mesh, place |-> Drawn(v, i).place]]

\* The surface turns to another scene: a new version, an undo, an alternative. A lane whose item now
\* wants a mesh that is built already takes it in the same step.
Turn(v, S) ==
  /\ left.turns > 0 /\ S # want[v]
  /\ Pin = "held" => \A a \in asks : a.surface # v
  /\ LET D == DOMAIN S
         ids == IF Match = "key" THEN D ELSE 1..Cardinality(D)
         ItemAt(id) == IF Match = "key" THEN id ELSE CHOOSE i \in D : Rank(i, D) = id
         Old(id) == IF id \in DOMAIN lane[v] THEN lane[v][id]
                    ELSE [mesh |-> 0, from |-> 0, place |-> S[ItemAt(id)].place, at |-> 0]
         New(id) == LET w == S[ItemAt(id)]
                        l == Old(id)
                    IN IF l.mesh # w.mesh /\ Ready(v, w.mesh)
                       THEN Taking(v, l, w.mesh, w.place, age[v] + 1)
                       ELSE [l EXCEPT !.place = IF Place = "now" THEN w.place ELSE @,
                                      !.at = IF l.mesh = w.mesh THEN age[v] + 1 ELSE @]
     IN /\ lane' = [lane EXCEPT ![v] = [id \in ids |-> New(id)]]
        /\ held' = [held EXCEPT ![v] = @ \cup ({New(id).mesh : id \in ids} \ {0})]
  /\ want' = [want EXCEPT ![v] = S]
  /\ age' = [age EXCEPT ![v] = @ + 1]
  /\ had' = [had EXCEPT ![v] = [i \in Items |-> IF i \in DOMAIN S THEN @[i] \cup {S[i].mesh} ELSE @[i]]]
  /\ left' = [left EXCEPT !.turns = @ - 1]
  /\ UNCHANGED <<store, running, asks, runs, evicted, shots>>

\* A free worker starts building a mesh that surface v needs. The job remembers every lane whose item
\* wants the mesh now, and at which turn of its surface.
Start(v, k) ==
  /\ k \in NeededBy(v)
  /\ Serve = "front" => v = Front
  /\ Cardinality(running) < Workers
  /\ \A j \in running : j.key = k => Jobs = "per-view" /\ j.by # v
  /\ running' = running \cup
       {[by |-> v, key |-> k,
         for |-> {<<x[1], x[2], age[x[1]]>> :
                    x \in {y \in Surfaces \X Items : y[2] \in DOMAIN want[y[1]] /\ want[y[1]][y[2]].mesh = k}}]}
  /\ runs' = [runs EXCEPT ![k] = @ + 1]
  /\ UNCHANGED <<want, age, lane, store, held, asks, left, had, evicted, shots>>

\* A job ends. Its mesh is stored whether or not anyone still wants it, and goes to its lanes.
Finish(j) ==
  /\ j \in running
  /\ running' = running \ {j}
  /\ store' = store \cup {j.key}
  /\ LET k == j.key
         ItemOf(v, id) == CHOOSE i \in DOMAIN want[v] : LaneOf(v, i) = id
         Wants(v, id) == want[v][ItemOf(v, id)].mesh = k
         \* The turn at which the job was started for this lane, if it was.
         Asked(v, id) == {t[3] : t \in {u \in j.for : u[1] = v /\ u[2] \in DOMAIN want[v] /\ LaneOf(v, u[2]) = id}}
         Gets(v, id) ==
           LET l == lane[v][id]
           IN CASE Deliver = "forward" -> l.mesh # k /\ (Wants(v, id) \/ \E n \in Asked(v, id) : l.at < n)
                [] Deliver = "wanted" -> l.mesh # k /\ Wants(v, id)
                [] Deliver = "asked" -> Asked(v, id) # {}
                [] OTHER -> l.mesh # k /\ (Wants(v, id) \/ (Asked(v, id) # {} /\ l.mesh # want[v][ItemOf(v, id)].mesh))
     IN /\ lane' = [v \in Surfaces |->
                      [id \in DOMAIN lane[v] |->
                         IF Gets(v, id)
                         THEN Taking(v, lane[v][id], k, want[v][ItemOf(v, id)].place,
                                     IF Wants(v, id) THEN age[v] ELSE Max(Asked(v, id)))
                         ELSE lane[v][id]]]
        /\ held' = [v \in Surfaces |-> IF \E id \in DOMAIN lane[v] : Gets(v, id) THEN held[v] \cup {k} ELSE held[v]]
  /\ UNCHANGED <<want, age, asks, left, had, runs, evicted, shots>>

\* A lane has finished morphing from its earlier mesh.
Morphed(v, id) ==
  /\ id \in DOMAIN lane[v] /\ lane[v][id].from # 0
  /\ lane' = [lane EXCEPT ![v][id].from = 0]
  /\ UNCHANGED <<want, age, store, running, held, asks, left, had, runs, evicted, shots>>

\* A mesh nobody draws is taken off the graphics card.
Release(v, k) ==
  /\ k \in held[v]
  /\ \A id \in DOMAIN lane[v] : lane[v][id].mesh # k /\ (Free = "after" => lane[v][id].from # k)
  /\ held' = [held EXCEPT ![v] = @ \ {k}]
  /\ UNCHANGED <<want, age, lane, store, running, asks, left, had, runs, evicted, shots>>

\* Memory runs short and a built mesh is thrown out of the store.
Evict(k) ==
  /\ left.evictions > 0 /\ k \in store
  /\ store' = store \ {k}
  /\ evicted' = [evicted EXCEPT ![k] = @ + 1]
  /\ left' = [left EXCEPT !.evictions = @ - 1]
  /\ UNCHANGED <<want, age, lane, running, held, asks, had, runs, shots>>

\* Someone asks for a picture of what camera v wants now.
Ask(v) ==
  /\ v \in Cameras /\ left.shots > 0
  /\ asks' = asks \cup {[surface |-> v, scene |-> want[v]]}
  /\ left' = [left EXCEPT !.shots = @ - 1]
  /\ UNCHANGED <<want, age, lane, store, running, held, had, runs, evicted, shots>>

Take(a) ==
  /\ a \in asks
  /\ Shoot = "settled" => Settled(a.surface)
  /\ shots' = shots \cup {[label |-> a.scene, pixels |-> Pixels(a.surface),
                           morphing |-> \E id \in DOMAIN lane[a.surface] : lane[a.surface][id].from # 0]}
  /\ asks' = asks \ {a}
  /\ UNCHANGED <<want, age, lane, store, running, held, left, had, runs, evicted>>

Init ==
  /\ want = [v \in Surfaces |-> <<>>]
  /\ age = [v \in Surfaces |-> 0]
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
  \/ \E v \in Surfaces, i \in Items : Morphed(v, i)
  \/ \E k \in Keys : Evict(k)
  \/ \E v \in Surfaces : Ask(v)
  \/ \E a \in asks : Take(a)

Spec == Init /\ [][Next]_vars
\* The device keeps working. Nothing is assumed about people or agents.
Fairness ==
  /\ \A v \in Surfaces, k \in Keys : WF_vars(Start(v, k)) /\ WF_vars(Release(v, k))
  /\ WF_vars(\E j \in running : Finish(j))
  /\ \A v \in Surfaces, i \in Items : WF_vars(Morphed(v, i))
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
  /\ \A v \in Surfaces : /\ want[v] \in Scenes /\ held[v] \subseteq Keys /\ age[v] \in 0..MaxTurns
                         /\ \A i \in DOMAIN want[v] : LaneOf(v, i) \in DOMAIN lane[v]
                         /\ \A id \in DOMAIN lane[v] : lane[v][id].at \in 0..age[v]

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

\* A lane draws the mesh its item wants as soon as that mesh is built: nothing built waits to be shown.
ShowsWhatIsBuilt ==
  \A v \in Surfaces : \A i \in DOMAIN want[v] :
    Ready(v, want[v][i].mesh) => Drawn(v, i).mesh = want[v][i].mesh

\* A build that ends is drawn by every lane it was started for that still draws something older, even
\* when the item wants something newer by then. So a shape that keeps changing is still seen to change.
EveryBuildShows ==
  [][\A j \in running \ running' : \A t \in j.for :
       (t[2] \in DOMAIN want[t[1]] /\ Drawn(t[1], t[2]).at < t[3]) => Drawn(t[1], t[2])'.mesh = j.key]_vars

\* A lane never goes from a mesh its item wanted later to one it wanted earlier.
ForwardOnly ==
  [][\A v \in Surfaces : \A id \in DOMAIN lane[v] \cap DOMAIN lane'[v] :
       lane'[v][id].at >= lane[v][id].at]_vars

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
