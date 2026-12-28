---------------------------- MODULE SceneDisplay ----------------------------
(***************************************************************************)
(* What is drawn while shapes are still being built, on several surfaces   *)
(* at once. README.md beside this file says what is checked and maps each  *)
(* action to the code to come.                                             *)
(*                                                                         *)
(* A SURFACE draws a scene that is kept up to date: the person's screen,   *)
(* the room in AR, the camera of an agent. Two surfaces may show the same  *)
(* view of the history or different ones. A small picture in a list is     *)
(* drawn from what the screen draws at that moment, and is no surface.     *)
(* The device has one graphics card, which all of them draw from.          *)
(*                                                                         *)
(* A surface WANTS a scene: for each item in it a placement, and a mesh    *)
(* (named by the key of the shape) or none. The placement stands for       *)
(* everything a lane reads as it is, with no look and no build: where the  *)
(* item stands, and its material. An item has no mesh when its script      *)
(* failed, when a shape it names could not be built, or when it is new and *)
(* its first look has not ended. The scene a surface wants is the one its  *)
(* looks have worked out so far; which scene a version of the history      *)
(* gives, and which items are looked at again, is not modelled here:       *)
(* SceneHistory and the Lean files cover it. A surface DRAWS one lane for  *)
(* each item it wants and no other: the mesh it has taken, the meshes that *)
(* are still in its picture while it morphs, and the placement. A morph    *)
(* that is a fade is not broken off: a mesh taken meanwhile waits for its  *)
(* end, on the screen alone. So several earlier meshes can still be seen,  *)
(* and each stays until it has gone. A lane that waits for its             *)
(* mesh keeps drawing the last one it had, and so does a lane whose item   *)
(* has no mesh.                                                            *)
(*                                                                         *)
(* Meshes are built by jobs that cannot be interrupted once started. A     *)
(* finished mesh goes into one store that every surface reads. There is no *)
(* queue of work: what to build next is worked out from what the surfaces  *)
(* want now, so nothing waits for a scene that nobody wants any more.      *)
(* Which job the one worker gets next, and looks that are jobs too, are in *)
(* SceneJobs.                                                              *)
(*                                                                         *)
(* A build can FAIL. Its failure is stored as a mesh is, the shape is not  *)
(* tried again, and in the step in which the job ends every item that      *)
(* wants the shape comes to have no mesh, on every surface. A scene that   *)
(* the looks work out later names no shape whose failure is stored.        *)
(*                                                                         *)
(* A lane changes its mesh at two moments only, each in the same step as   *)
(* its cause. When its surface TURNS, it takes the mesh its item now wants *)
(* if that mesh is built already. When a build ENDS, the mesh goes to      *)
(* every lane whose item wants it now, and also to every lane whose item   *)
(* wanted it at some turn while it was being built and which still draws   *)
(* something older: a finished build is drawn on the way, or a shape that  *)
(* keeps changing faster than it can be built would never be drawn at all. *)
(* "Older" is told by the last turn at which the item wanted each mesh. A  *)
(* lane remembers that turn for the mesh it draws. A job remembers it for  *)
(* each lane, and is told when a surface turns and an item wants its mesh  *)
(* again. So a lane only ever moves forward.                               *)
(*                                                                         *)
(* A picture (for the person's conversation, or for an agent) is taken on  *)
(* a surface of its own, a CAMERA. A camera wants exactly the scene that   *)
(* was asked for and does not turn until the picture is taken. One thing   *)
(* changes what it wants meanwhile: a build of a shape it wants fails, and *)
(* the item then has no mesh. The picture is taken only when every lane    *)
(* draws what the camera wants, so it shows exactly the scene on its       *)
(* label, with no mesh for a shape that could not be built, whatever the   *)
(* person does meanwhile. A camera's lane takes only the mesh its item     *)
(* wants, never one on the way, never morphs, and draws nothing for an     *)
(* item that has no mesh: a picture never shows a shape in between two     *)
(* builds or a shape of another version.                                   *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Match    "key":       a lane belongs to an item                       *)
(*            "position":  a lane belongs to a place in the list of items  *)
(*   Place    "now":       a placement is drawn as soon as it is wanted    *)
(*            "with-mesh": it waits for the item's mesh                    *)
(*   Deliver  "forward":   a finished mesh goes to the lanes that want it  *)
(*                         and to the lanes on its job's list that still   *)
(*                         draw something older. The list holds each lane  *)
(*                         whose item wanted the mesh when the job began   *)
(*                         or at a turn since, with the last such turn     *)
(*            "wanted":    only to the lanes that want it now              *)
(*            "asked":     to the lanes on the list, whatever they draw    *)
(*            "waiting":   to the lanes on the list that do not draw what  *)
(*                         they want, older or not                         *)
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
(*   Reuse    "at-turn":   a lane takes a mesh that is built already in    *)
(*                         the step in which its item comes to want it     *)
(*            "at-build":  a lane takes a mesh only when a build ends      *)
(*   Lanes    "item":      a lane goes when its item leaves the scene      *)
(*            "stay":      it stays, with what it draws                    *)
(*   Queue    "none":      a job is started only for a mesh that an item   *)
(*                         wants now and its lane does not draw            *)
(*            "kept":      also for a mesh that was wanted at some time    *)
(*   Fail     "keep":      a lane whose item has no mesh keeps drawing the *)
(*                         last one it had                                 *)
(*            "blank":     it draws nothing                                *)
(*   Tell     "turn":      a running job is told when a surface turns and  *)
(*                         an item wants its mesh again                    *)
(*            "start":     the list of a job is fixed when it starts       *)
(*   Lens     "exact":     a camera's lane takes only the mesh its item    *)
(*                         wants and draws nothing for an item without one *)
(*            "screen":    a camera's lanes follow the rules of a screen's *)
(*   Fade     "whole":     a lane keeps every mesh that is still in its    *)
(*                         picture                                         *)
(*            "last":      only the one it drew before                     *)
(*   Failure  "told":      when a build fails, every item that wants its   *)
(*                         shape has no mesh from that step on             *)
(*            "camera-waits": a camera with a picture awaited is not told  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Surfaces, Front, Cameras, Items, Keys, Places, Workers,
          MaxTurns, MaxShots, MaxEvictions, MaxMisfits,
          Match, Place, Deliver, Jobs, Free, Shoot, Pin, Serve, Morph, Reuse, Lanes, Queue, Fail,
          Tell, Lens, Failure, Fade,
          Fails     \* the shapes whose build fails

VARIABLES want,     \* the scene each surface wants: item -> placement, and mesh or 0 for none
          age,      \* how many times each surface has turned
          lane,     \* what each surface draws: lane -> mesh, the earlier meshes still in its picture,
                    \* placement, and the last turn at which its item wanted that mesh
          store,    \* the built meshes, shared by every surface
          running,  \* the jobs in progress
          held,     \* the meshes on the graphics card
          asks,     \* pictures asked for and not taken yet
          broken,   \* the shapes whose failure is stored
          left,     \* how many turns, pictures, evictions and shapes that do not fit may still happen
          \* The rest only records what happened, so that the properties can speak of it.
          last,     \* for each item of a surface and each mesh, the last turn at which the item wanted
                    \* it; 0 when it never did
          runs,     \* how often each mesh was built
          evicted,  \* how often each mesh was thrown out of the store
          shots     \* the pictures taken

vars == <<want, age, lane, store, running, held, asks, broken, left, last, runs, evicted, shots>>

Alike == Permutations(Keys \ Fails) \cup Permutations(Fails) \cup Permutations(Places) \cup Permutations(Cameras)
           \cup Permutations(Surfaces \ (Cameras \cup {Front}))

\* Every scene a surface can want: some of the items, each with a placement and a mesh, or 0 for an item
\* that has no mesh.
Scenes == UNION {[D -> [mesh : Keys \cup {0}, place : Places]] : D \in SUBSET Items}

\* Items are numbers, so a list of items has an order.
Rank(i, D) == Cardinality({j \in D : j <= i})
LaneOf(v, i) == IF Match = "key" THEN i ELSE Rank(i, DOMAIN want[v])
Drawn(v, i) == lane[v][LaneOf(v, i)]
Max(S) == CHOOSE x \in S : \A y \in S : y <= x
\* Mesh m is built: in the store, or still on the graphics card.
Ready(m) == m \in store \/ m \in held
\* A lane that takes mesh m morphs from the mesh it drew, unless it belongs to a camera.
Taking(v, l, m, place, at) ==
  [mesh |-> m, place |-> place, at |-> at,
   from |-> IF Morph = "screens" /\ v \in Cameras THEN {}
            ELSE ((IF Fade = "whole" THEN l.from ELSE {}) \cup {l.mesh}) \ {0, m}]

\* Item i of surface v cannot be drawn as wanted until its mesh is built. A shape whose failure is stored
\* is not tried again.
Needs(v, i) == LET m == want[v][i].mesh
               IN m # 0 /\ Drawn(v, i).mesh # m /\ ~Ready(m) /\ m \notin broken
NeededBy(v) == {want[v][i].mesh : i \in {j \in DOMAIN want[v] : Needs(v, j)}}
\* Every lane draws its item where it stands and with the mesh it wants. A lane whose item has no mesh
\* draws the last one it had, except on a camera, where it draws nothing.
Settled(v) == \A i \in DOMAIN want[v] :
                /\ Drawn(v, i).place = want[v][i].place
                /\ Drawn(v, i).mesh = want[v][i].mesh \/ (want[v][i].mesh = 0 /\ v \notin Cameras)
\* Everything the surface draws, lane by lane.
Pixels(v) == [id \in DOMAIN lane[v] |-> [mesh |-> lane[v][id].mesh, place |-> lane[v][id].place]]
\* Scene S with no mesh for each shape in B.
Without(S, B) == [i \in DOMAIN S |-> IF S[i].mesh \in B THEN [mesh |-> 0, place |-> S[i].place] ELSE S[i]]
\* The lane belongs to an item the surface wants.
Owned(v, id) == \E i \in DOMAIN want[v] : LaneOf(v, i) = id
\* The last turn at which the item wanted the mesh its lane draws.
DrawnAge(v, i) == IF Drawn(v, i).mesh = 0 THEN 0 ELSE last[v][i][Drawn(v, i).mesh]
\* A job is told by its mesh and the surface it was started for: a turn may change what else it
\* remembers. These two are the jobs that start and that end in a step.
Began == {x \in running' : ~\E y \in running : y.key = x.key /\ y.by = x.by}
Ended == {x \in running : ~\E y \in running' : y.key = x.key /\ y.by = x.by}

\* The surface turns to another scene: a placement changed, a look ended and named another mesh or none,
\* an item came or went. A lane whose item now wants a mesh that is built already takes it in the same
\* step. A lane whose item has no mesh keeps what it draws; a camera's lane then draws nothing. A job that
\* is running is told of every item that wants its mesh at the new turn. The new scene names no shape whose
\* failure is stored.
Turn(v, S) ==
  /\ left.turns > 0 /\ S # want[v]
  /\ \A i \in DOMAIN S : S[i].mesh \notin broken
  /\ Pin = "held" => \A a \in asks : a.surface # v
  /\ LET D == DOMAIN S
         ids == IF Match = "key" THEN D ELSE 1..Cardinality(D)
         ItemAt(id) == IF Match = "key" THEN id ELSE CHOOSE i \in D : Rank(i, D) = id
         Old(id) == IF id \in DOMAIN lane[v] THEN lane[v][id]
                    ELSE [mesh |-> 0, from |-> {}, place |-> S[ItemAt(id)].place, at |-> 0]
         New(id) == LET w == S[ItemAt(id)]
                        l == Old(id)
                    IN CASE w.mesh = 0 /\ ((v \in Cameras /\ Lens = "exact") \/ Fail = "blank") ->
                              [mesh |-> 0, from |-> {}, place |-> w.place, at |-> age[v] + 1]
                         [] w.mesh # 0 /\ l.mesh # w.mesh /\ Ready(w.mesh) /\ Reuse = "at-turn" ->
                              Taking(v, l, w.mesh, w.place, age[v] + 1)
                         [] OTHER ->
                              [l EXCEPT !.place = IF Place = "now" THEN w.place ELSE @,
                                        !.at = IF w.mesh # 0 /\ l.mesh = w.mesh THEN age[v] + 1 ELSE @]
         \* The mistake "stay": the lane of an item that left the scene keeps drawing what it drew.
         Stays == IF Lanes = "stay" /\ Match = "key"
                  THEN {id \in DOMAIN lane[v] : id \notin D /\ lane[v][id].mesh # 0} ELSE {}
     IN /\ lane' = [lane EXCEPT ![v] = [id \in ids \cup Stays |-> IF id \in ids THEN New(id) ELSE lane[v][id]]]
        /\ held' = held \cup ({New(id).mesh : id \in ids} \ {0})
  /\ want' = [want EXCEPT ![v] = S]
  /\ age' = [age EXCEPT ![v] = @ + 1]
  /\ last' = [last EXCEPT ![v] = [i \in Items |->
                 IF i \in DOMAIN S /\ S[i].mesh # 0 THEN [@[i] EXCEPT ![S[i].mesh] = age[v] + 1] ELSE @[i]]]
  /\ left' = [left EXCEPT !.turns = @ - 1]
  /\ running' = IF Tell = "turn"
                THEN {[j EXCEPT !.for = {t \in @ : ~(t[1] = v /\ t[2] \in DOMAIN S /\ S[t[2]].mesh = j.key)}
                                        \cup {<<v, i, age[v] + 1>> : i \in {x \in DOMAIN S : S[x].mesh = j.key}}]
                       : j \in running}
                ELSE running
  /\ UNCHANGED <<store, asks, broken, runs, evicted, shots>>

\* A free worker starts building a mesh that surface v needs. The job remembers every lane whose item
\* wants the mesh now, and at which turn of its surface. `since` only records the turn every surface was
\* at, so that the properties can speak of it.
Start(v, k) ==
  /\ \/ k \in NeededBy(v)
     \/ Queue = "kept" /\ k \notin store /\ \E i \in Items : last[v][i][k] > 0
  /\ Serve = "front" => v = Front
  /\ Cardinality(running) < Workers
  /\ \A j \in running : j.key = k => Jobs = "per-view" /\ j.by # v
  /\ running' = running \cup
       {[by |-> v, key |-> k, since |-> age,
         for |-> {<<x[1], x[2], age[x[1]]>> :
                    x \in {y \in Surfaces \X Items : y[2] \in DOMAIN want[y[1]] /\ want[y[1]][y[2]].mesh = k}}]}
  /\ runs' = [runs EXCEPT ![k] = @ + 1]
  /\ UNCHANGED <<want, age, lane, store, held, asks, broken, left, last, evicted, shots>>

\* A job ends. Its mesh is stored whether or not anyone still wants it, and goes to its lanes. A camera's
\* lane takes it only when its item wants it now.
Finish(j) ==
  /\ j \in running /\ j.key \notin Fails
  /\ running' = running \ {j}
  /\ store' = store \cup {j.key}
  /\ LET k == j.key
         ItemOf(v, id) == CHOOSE i \in DOMAIN want[v] : LaneOf(v, i) = id
         Wants(v, id) == want[v][ItemOf(v, id)].mesh = k
         \* The last turn at which this lane's item wanted the mesh, from the job's start on, if it did.
         Asked(v, id) == {t[3] : t \in {u \in j.for : u[1] = v /\ u[2] \in DOMAIN want[v] /\ LaneOf(v, u[2]) = id}}
         Gets(v, id) ==
           LET l == lane[v][id]
           IN IF ~Owned(v, id) THEN FALSE
              ELSE IF v \in Cameras /\ Lens = "exact" THEN l.mesh # k /\ Wants(v, id)
              ELSE CASE Deliver = "forward" -> l.mesh # k /\ (Wants(v, id) \/ \E n \in Asked(v, id) : l.at < n)
                     [] Deliver = "wanted" -> l.mesh # k /\ Wants(v, id)
                     [] Deliver = "asked" -> Asked(v, id) # {}
                     [] OTHER -> l.mesh # k /\ (Wants(v, id) \/ (Asked(v, id) # {} /\ l.mesh # want[v][ItemOf(v, id)].mesh))
     IN /\ lane' = [v \in Surfaces |->
                      [id \in DOMAIN lane[v] |->
                         IF Gets(v, id)
                         THEN Taking(v, lane[v][id], k, want[v][ItemOf(v, id)].place,
                                     IF Wants(v, id) THEN age[v] ELSE Max(Asked(v, id)))
                         ELSE lane[v][id]]]
        /\ held' = IF \E v \in Surfaces : \E id \in DOMAIN lane[v] : Gets(v, id) THEN held \cup {k} ELSE held
  /\ UNCHANGED <<want, age, asks, broken, left, last, runs, evicted, shots>>

\* A job ends and its shape could not be built. The failure is stored. Every item that wants the shape has no
\* mesh from this step on, on a camera with a picture awaited too: its lane keeps what it draws, and a
\* camera's lane draws nothing.
GiveUp(j) ==
  /\ j \in running /\ j.key \in Fails
  /\ running' = running \ {j}
  /\ broken' = broken \cup {j.key}
  /\ LET Hit(v) == IF Failure = "camera-waits" /\ \E a \in asks : a.surface = v THEN {}
                   ELSE {i \in DOMAIN want[v] : want[v][i].mesh = j.key}
         Blank(v) == (v \in Cameras /\ Lens = "exact") \/ Fail = "blank"
     IN /\ want' = [v \in Surfaces |-> [i \in DOMAIN want[v] |->
                       IF i \in Hit(v) THEN [want[v][i] EXCEPT !.mesh = 0] ELSE want[v][i]]]
        /\ lane' = [v \in Surfaces |-> [id \in DOMAIN lane[v] |->
                       IF Blank(v) /\ \E i \in Hit(v) : LaneOf(v, i) = id
                       THEN [lane[v][id] EXCEPT !.mesh = 0, !.from = {}] ELSE lane[v][id]]]
  /\ UNCHANGED <<age, store, held, asks, left, last, runs, evicted, shots>>

\* Mesh k did not fit on the graphics card, which shows only after a step in which a lane took it. The lane goes back to
\* the newest mesh that its picture still shows, with the turn that belongs to that one. Every item that wants k has no
\* mesh until it wants another. Nothing is stored, because k is sound. Checked for surfaces that are not cameras.
NoFit(k) ==
  /\ left.misfits > 0
  /\ \E v \in Surfaces : \E id \in DOMAIN lane[v] : lane[v][id].mesh = k
  /\ left' = [left EXCEPT !.misfits = @ - 1]
  /\ want' = [v \in Surfaces |-> [i \in DOMAIN want[v] |->
                 IF want[v][i].mesh = k THEN [want[v][i] EXCEPT !.mesh = 0] ELSE want[v][i]]]
  /\ lane' = [v \in Surfaces |-> [id \in DOMAIN lane[v] |->
                 LET l == lane[v][id]
                     turn(x) == last[v][id][x]
                 IN IF l.mesh # k THEN [l EXCEPT !.from = @ \ {k}]
                    ELSE IF l.from = {} THEN [l EXCEPT !.mesh = 0, !.at = 0]
                    ELSE LET b == CHOOSE x \in l.from : \A y \in l.from : turn(y) <= turn(x)
                         IN [l EXCEPT !.mesh = b, !.from = @ \ {b}, !.at = turn(b)]]]
  \* What the items of such a surface want has changed, so it has turned.
  /\ age' = [v \in Surfaces |-> IF want'[v] # want[v] THEN age[v] + 1 ELSE age[v]]
  /\ UNCHANGED <<store, running, held, asks, broken, last, runs, evicted, shots>>

\* An earlier mesh has gone from a lane's picture, or it waited for the end of a fade and was replaced before it was in.
Morphed(v, id) ==
  /\ id \in DOMAIN lane[v]
  /\ \E k \in lane[v][id].from : lane' = [lane EXCEPT ![v][id].from = @ \ {k}]
  /\ UNCHANGED <<want, age, store, running, held, asks, broken, left, last, runs, evicted, shots>>

\* A mesh that no lane of any surface draws is taken off the graphics card. When that happens is in SceneParts.
Release(k) ==
  /\ k \in held
  /\ \A v \in Surfaces : \A id \in DOMAIN lane[v] :
       lane[v][id].mesh # k /\ (Free = "after" => k \notin lane[v][id].from)
  /\ held' = held \ {k}
  /\ UNCHANGED <<want, age, lane, store, running, asks, broken, left, last, runs, evicted, shots>>

\* Memory runs short and a built mesh is thrown out of the store.
Evict(k) ==
  /\ left.evictions > 0 /\ k \in store
  /\ store' = store \ {k}
  /\ evicted' = [evicted EXCEPT ![k] = @ + 1]
  /\ left' = [left EXCEPT !.evictions = @ - 1]
  /\ UNCHANGED <<want, age, lane, running, held, asks, broken, last, runs, shots>>

\* Someone asks for a picture of what camera v wants now.
Ask(v) ==
  /\ v \in Cameras /\ left.shots > 0
  /\ asks' = asks \cup {[surface |-> v, scene |-> want[v]]}
  /\ left' = [left EXCEPT !.shots = @ - 1]
  /\ UNCHANGED <<want, age, lane, store, running, held, broken, last, runs, evicted, shots>>

Take(a) ==
  /\ a \in asks
  /\ Shoot = "settled" => Settled(a.surface)
  /\ shots' = shots \cup {[label |-> a.scene, pixels |-> Pixels(a.surface), failed |-> broken,
                           morphing |-> \E id \in DOMAIN lane[a.surface] : lane[a.surface][id].from # {}]}
  /\ asks' = asks \ {a}
  /\ UNCHANGED <<want, age, lane, store, running, held, broken, left, last, runs, evicted>>

Init ==
  /\ want = [v \in Surfaces |-> <<>>]
  /\ age = [v \in Surfaces |-> 0]
  /\ lane = [v \in Surfaces |-> <<>>]
  /\ store = {} /\ running = {} /\ asks = {} /\ shots = {} /\ broken = {}
  /\ held = {}
  /\ left = [turns |-> MaxTurns, shots |-> MaxShots, evictions |-> MaxEvictions, misfits |-> MaxMisfits]
  /\ last = [v \in Surfaces |-> [i \in Items |-> [k \in Keys |-> 0]]]
  /\ runs = [k \in Keys |-> 0]
  /\ evicted = [k \in Keys |-> 0]

Next ==
  \/ \E v \in Surfaces, S \in Scenes : Turn(v, S)
  \/ \E v \in Surfaces, k \in Keys : Start(v, k)
  \/ \E k \in Keys : Release(k)
  \/ \E j \in running : Finish(j) \/ GiveUp(j)
  \/ \E v \in Surfaces, i \in Items : Morphed(v, i)
  \/ \E k \in Keys : Evict(k) \/ NoFit(k)
  \/ \E v \in Surfaces : Ask(v)
  \/ \E a \in asks : Take(a)

Spec == Init /\ [][Next]_vars
\* The device keeps working. Nothing is assumed about people or agents.
Fairness ==
  /\ \A v \in Surfaces, k \in Keys : WF_vars(Start(v, k))
  /\ \A k \in Keys : WF_vars(Release(k))
  /\ WF_vars(\E j \in running : Finish(j) \/ GiveUp(j))
  /\ \A v \in Surfaces, i \in Items : WF_vars(Morphed(v, i))
  /\ WF_vars(\E a \in asks : Take(a))
FairSpec == Spec /\ Fairness

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
TypeOK ==
  /\ store \subseteq Keys /\ held \subseteq Keys /\ Fails \subseteq Keys /\ broken \subseteq Fails /\ broken \cap store = {}
  /\ \A j \in running : j.key \in Keys /\ j.by \in Surfaces
  /\ Cardinality(running) <= Workers
  /\ Cameras \subseteq Surfaces /\ \A a \in asks : a.surface \in Cameras
  /\ \A v \in Surfaces : /\ want[v] \in Scenes /\ age[v] \in 0..(MaxTurns + MaxMisfits)
                         /\ \A i \in DOMAIN want[v] : LaneOf(v, i) \in DOMAIN lane[v]
                         /\ \A id \in DOMAIN lane[v] : lane[v][id].at \in 0..age[v]

\* A placement is on screen as soon as it is wanted, whatever is still being built.
PlacementIsCurrent ==
  \A v \in Surfaces : \A i \in DOMAIN want[v] : Drawn(v, i).place = want[v][i].place

\* A surface draws a lane for each item it wants and for nothing else.
NothingElseIsDrawn == \A v \in Surfaces : DOMAIN lane[v] = {LaneOf(v, i) : i \in DOMAIN want[v]}

\* An item is drawn with a mesh it wanted at some time, never with another item's mesh.
LastGoodIsOwn ==
  \A v \in Surfaces : \A i \in DOMAIN want[v] : Drawn(v, i).mesh # 0 => last[v][i][Drawn(v, i).mesh] > 0

\* Whatever a lane draws or morphs from is on the graphics card.
DrawnIsHeld ==
  \A v \in Surfaces : \A id \in DOMAIN lane[v] :
    /\ lane[v][id].mesh # 0 => lane[v][id].mesh \in held
    /\ lane[v][id].from \subseteq held

\* No mesh was refused by the graphics card in this step. A lane that has to give back a mesh goes back by that.
AllFit == left'.misfits = left.misfits

\* What is still in a lane's picture is let go only when it has gone from it, or with the lane itself. A lane that takes
\* a new mesh in the middle of a fade goes on holding all that can be seen.
FadesAreKept ==
  [][(want' # want \/ running' # running) /\ AllFit =>
       \A v \in Surfaces \ Cameras : \A id \in DOMAIN lane[v] \cap DOMAIN lane'[v] :
         (lane[v][id].from \cup {lane[v][id].mesh}) \ {0} \subseteq lane'[v][id].from \cup {lane'[v][id].mesh}]_vars

\* A mesh is built once, however many surfaces want it, unless it was thrown out in between.
BuiltOnce == \A k \in Keys : runs[k] <= 1 + evicted[k]

\* A picture shows exactly the scene that was asked for, which is the scene on its label: every item of
\* it, nothing else, and no shape in between two builds. An item whose shape could not be built is in it
\* with no mesh.
PictureIsExact == \A s \in shots : s.pixels = Without(s.label, s.failed) /\ ~s.morphing

\* A lane draws the mesh its item wants as soon as that mesh is built: nothing built waits to be shown.
ShowsWhatIsBuilt ==
  \A v \in Surfaces : \A i \in DOMAIN want[v] :
    Ready(want[v][i].mesh) => Drawn(v, i).mesh = want[v][i].mesh

\* A build that ends with a mesh is drawn by every lane, of a surface that is not a camera, whose item
\* wanted the mesh when the build began or at a turn since, and which still draws something the item wanted
\* earlier, or nothing: even when the item wants something newer by then. So a shape that keeps changing is
\* still seen to change. This is said of what happened (`last`, `since`), not of what a job remembers.
EveryBuildShows ==
  [][\A j \in {x \in Ended : x.key \notin Fails} : \A v \in Surfaces \ Cameras : \A i \in DOMAIN want[v] :
       (/\ last[v][i][j.key] > 0
        /\ last[v][i][j.key] >= j.since[v]
        /\ DrawnAge(v, i) < last[v][i][j.key]) => Drawn(v, i)'.mesh = j.key]_vars

\* A lane never goes from a mesh its item wanted later to one it wanted earlier, where "wanted" is the
\* last turn at which the item wanted each.
ForwardOnly ==
  [][\A v \in Surfaces : \A i \in DOMAIN want[v] \cap DOMAIN want'[v] :
       (Drawn(v, i).mesh # 0 /\ Drawn(v, i)'.mesh # 0 /\ AllFit) => DrawnAge(v, i)' >= DrawnAge(v, i)]_vars

\* A lane that draws the mesh its item wants keeps drawing it until the item wants something else.
NoStepBack ==
  [][\A v \in Surfaces : \A i \in DOMAIN want[v] :
       (/\ i \in DOMAIN want'[v]
        /\ want[v][i].mesh # 0
        /\ want'[v][i].mesh = want[v][i].mesh
        /\ Drawn(v, i).mesh = want[v][i].mesh) => Drawn(v, i)'.mesh = want'[v][i].mesh]_vars

\* A lane that draws a mesh keeps drawing one for as long as its item is in the scene: an item whose
\* script fails keeps its last good shape, and nothing flickers to empty. A camera's lane is the exception.
KeepsLastGood ==
  [][\A v \in Surfaces \ Cameras : \A i \in DOMAIN want[v] \cap DOMAIN want'[v] :
       (Drawn(v, i).mesh # 0 /\ AllFit) => Drawn(v, i)'.mesh # 0]_vars

\* Nothing is started for a scene that nobody wants any more: a job starts only for a mesh that some item
\* wants now and its lane does not draw.
StartedOnlyIfWanted ==
  [][\A j \in Began : \E v \in Surfaces : \E i \in DOMAIN want[v] :
       want[v][i].mesh = j.key /\ Drawn(v, i).mesh # j.key]_vars

\* When people and agents stop, every surface comes to draw what it wants, every picture asked for is
\* taken, no job runs and nothing is left on the graphics card that no lane draws.
Quiet ==
  /\ running = {} /\ asks = {}
  /\ \A v \in Surfaces : /\ Settled(v)
                         /\ \A id \in DOMAIN lane[v] : lane[v][id].from = {}
  /\ held = UNION {{lane[v][id].mesh : id \in DOMAIN lane[v]} : v \in Surfaces} \ {0}
Settles == <>[]Quiet
=============================================================================
