-------------------------- MODULE WarehouseDevices --------------------------
(* One project in two places, a library in the app on each, and what each place builds.

   The two places are two devices of one person, or the main line of a project and an idea beside it on one
   device: both are joined by the same rule, called the meet here. The library is a resource of the app, so it
   moves on when the app on that device is updated, and it holds only its newest state. A project holds a copy of
   every package it added.

   The module holds the design the app takes and the designs it refuses side by side, so that they are told
   apart by a check and not by argument. Design is one of:

     "copy"          a project names a package by a pin and holds a copy of exactly what it pinned; a person's
                     own part needs what the project holds; two places meet group by group and are told what
                     the joined scene uses  (the design)
     "pinned"        a project names a package by a pin and reads it from the library when it builds
     "floating"      a project names a package and reads the library's newest when it builds
     "naive-add"     adding a package does not add what it needs
     "naive-update"  adding changes a held package that was not asked for when a need says so
     "naive-older"   a device with an older app may write its older package over a newer one
     "naive-meet"    two places meet package by package
     "blind-meet"    the meet is not told what the joined scene uses
     "own-pinned"    a person's own part has a pin and needs the chip it was made with

   Features says which actions a run has, so that each run stays small: "spoil" (a copy is damaged, and is put
   back), "undo", "own" (the person makes a part theirs), "ownkept" (nobody removes their own part), "meet",
   "scene" (instances are placed and removed) and "apps" (each device has its own version of the app).
   Tracked is the set of packages whose instances the scene follows.

   The content of version v of a package is the number v, and its pin is v too: a pin stands for one content
   (the assumption about SHA-256 that Pins.lean names). The number is also the library's number of that state,
   which only rises. A board needs the radio chip of its own version. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Design, Features, MaxVersion, Tracked

Has(f) == f \in Features

Library == {"pico", "chip", "bolt"}
Names == Library \cup {"own"}        \* "own" is the person's copy of the board, among their own parts
Devices == {"a", "b"}
Other(d) == IF d = "a" THEN "b" ELSE "a"
Versions == 1..MaxVersion
None == 0
Spoiled == MaxVersion + 1            \* a copy that someone changed by hand, or that the disc damaged
Refused == MaxVersion + 2
Question == MaxVersion + 3           \* a package that both places changed, each another way
NoPrev == <<>>

OwnPinned == Design = "own-pinned"

(* Packages that can need each other, straight or through others. The app finds them from the lock files. *)
Groups == IF OwnPinned THEN {{"bolt"}, {"pico", "chip", "own"}} ELSE {{"bolt"}, {"pico", "chip"}, {"own"}}
GroupOf(n) == CHOOSE g \in Groups : n \in g

VARIABLES lib,        \* lib[d][n]: the version of n in the library of the app on device d
          lock,       \* lock[d][n]: the pin in the lock file of the project on d, or None
          held,       \* held[d][n]: what is in the project's folder for n
          base,       \* base[n]: the lock file of the last version that both places have
          prev,       \* on device "a": the lock file, the copies and the instances before its last change
          uses,       \* uses[d]: the tracked packages that the scene on d has an instance of
          sceneBase   \* the same in the last version that both places have
vars == <<lib, lock, held, base, prev, uses, sceneBase>>

Locks == [Names -> Versions \cup {None}]

TypeOK ==
    /\ lib \in [Devices -> [Library -> Versions]]
    /\ lock \in [Devices -> Locks]
    /\ held \in [Devices -> [Names -> Versions \cup {None, Spoiled}]]
    /\ base \in Locks
    /\ uses \in [Devices -> SUBSET Tracked]
    /\ sceneBase \subseteq Tracked

(* What a person's own part needs: the chip, at the version it was made with or at whatever the project holds. *)
NeedsMet(l, n) ==
    CASE n = "pico" -> l["chip"] = l["pico"]
      [] n = "own"  -> IF OwnPinned THEN l["chip"] = l["own"] ELSE l["chip"] # None
      [] OTHER      -> TRUE

ClosedLock(l) == \A n \in Names : l[n] # None => NeedsMet(l, n)

(* What a build on device d gets when it reaches for the package n. *)
Reads(d, n) ==
    IF lock[d][n] = None THEN Refused
    ELSE IF Design \notin {"pinned", "floating"} \/ n = "own"
         THEN (IF held[d][n] = lock[d][n] THEN held[d][n] ELSE Refused)
    ELSE IF Design = "pinned" THEN (IF lib[d][n] = lock[d][n] THEN lock[d][n] ELSE Refused)
    ELSE lib[d][n]

Got(d) == [n \in Names |-> IF Reads(d, n) = Refused THEN None ELSE Reads(d, n)]

(* What building the package n on device d gives: nothing where the project does not hold it, a version, or a
   refusal. *)
Build(d, n) ==
    IF lock[d][n] = None THEN None
    ELSE IF Reads(d, n) = Refused THEN Refused
    ELSE IF NeedsMet(Got(d), n) THEN Reads(d, n)
    ELSE Refused

Init ==
    /\ lib = [d \in Devices |-> [n \in Library |-> 1]]
    /\ lock = [d \in Devices |-> [n \in Names |-> None]]
    /\ held = [d \in Devices |-> [n \in Names |-> None]]
    /\ base = [n \in Names |-> None]
    /\ prev = NoPrev
    /\ uses = [d \in Devices |-> {}]
    /\ sceneBase = {}

Remember(d) == prev' = IF d = "a" /\ Has("undo") THEN <<lock[d], held[d], uses[d]>> ELSE prev
Forget(d) == prev' = IF d = "a" THEN NoPrev ELSE prev

(* The app on a device is updated, and its library holds a new version of n. A package is published after what
   it needs. Without "apps" both devices have the same app. *)
Publish(d, n) ==
    /\ lib[d][n] < MaxVersion
    /\ n = "pico" => lib[d]["chip"] >= lib[d]["pico"] + 1
    /\ lib' = IF Has("apps") THEN [lib EXCEPT ![d][n] = @ + 1]
              ELSE [e \in Devices |-> [lib[d] EXCEPT ![n] = @ + 1]]
    /\ UNCHANGED <<lock, held, base, prev, uses, sceneBase>>

(* The lock file after taking this device's library's state of every package of S: for the first time (add) or
   over an older one (update), with what they need. *)
After(d, S) ==
    [n \in Names |-> IF n \in S THEN lib[d][n]
                     ELSE IF Design # "naive-add" /\ n = "chip" /\ "pico" \in S THEN lib[d]["pico"]
                     ELSE lock[d][n]]

(* Whether an add or an update of S is taken. It is refused when the lock file would not be closed, when a
   package that the project holds and that was not asked for would change, and when it would write a package
   that the project holds from an older library. *)
Allowed(d, S) ==
    LET next == After(d, S)
    IN /\ next # lock[d]
       /\ Design # "naive-add" => ClosedLock(next)
       /\ Design \notin {"naive-add", "naive-update"} =>
            \A n \in Names \ S : next[n] # lock[d][n] => lock[d][n] = None
       /\ Design \notin {"naive-add", "naive-update", "naive-older"} =>
            \A n \in Names : lock[d][n] # None => next[n] >= lock[d][n]

(* An add or an update: one change of the scene, whole or absent. *)
Take(d, S) ==
    /\ Allowed(d, S)
    /\ LET next == After(d, S)
       IN /\ lock' = [lock EXCEPT ![d] = next]
          /\ held' = [held EXCEPT ![d] = [n \in Names |-> IF next[n] # lock[d][n] THEN next[n] ELSE held[d][n]]]
    /\ Remember(d)
    /\ UNCHANGED <<lib, base, uses, sceneBase>>

(* A project stops holding a package. Refused while something it holds needs it, or an instance uses it. *)
Drop(d, n) ==
    /\ lock[d][n] # None
    /\ n \notin uses[d]
    /\ ~(Has("ownkept") /\ n = "own")
    /\ LET next == [lock[d] EXCEPT ![n] = None]
       IN /\ Design # "naive-add" => ClosedLock(next)
          /\ lock' = [lock EXCEPT ![d] = next]
    /\ held' = [held EXCEPT ![d][n] = None]
    /\ Remember(d)
    /\ UNCHANGED <<lib, base, uses, sceneBase>>

(* An instance is placed or removed. *)
Place(d, n) ==
    /\ Has("scene") /\ n \in Tracked /\ n \notin uses[d] /\ lock[d][n] # None
    /\ uses' = [uses EXCEPT ![d] = @ \cup {n}]
    /\ Remember(d)
    /\ UNCHANGED <<lib, lock, held, base, sceneBase>>

Remove(d, n) ==
    /\ Has("scene") /\ n \in uses[d]
    /\ uses' = [uses EXCEPT ![d] = @ \ {n}]
    /\ Remember(d)
    /\ UNCHANGED <<lib, lock, held, base, sceneBase>>

(* The person makes the board theirs: a copy among their own parts, which needs what the board needed. The
   board stays, because other things may use it. *)
MakeYours(d) ==
    /\ Has("own") /\ d = "a"
    /\ lock[d]["pico"] # None /\ held[d]["pico"] = lock[d]["pico"]
    /\ lock[d]["own"] = None
    /\ LET v == IF OwnPinned THEN lock[d]["pico"] ELSE 1
       IN /\ lock' = [lock EXCEPT ![d]["own"] = v]
          /\ held' = [held EXCEPT ![d]["own"] = v]
    /\ Remember(d)
    /\ UNCHANGED <<lib, base, uses, sceneBase>>

(* The last change on device "a" is undone: the lock file, the copies and the scene are again what they were.
   Nothing is read from the library. *)
Undo ==
    /\ Has("undo") /\ prev # NoPrev
    /\ lock' = [lock EXCEPT !["a"] = prev[1]]
    /\ held' = [held EXCEPT !["a"] = prev[2]]
    /\ uses' = [uses EXCEPT !["a"] = prev[3]]
    /\ prev' = NoPrev
    /\ UNCHANGED <<lib, base, sceneBase>>

(* Somebody changes a copy by hand, outside the app. *)
Spoil(d, n) ==
    /\ Has("spoil") /\ n \in Library
    /\ held[d][n] \in Versions
    /\ held' = [held EXCEPT ![d][n] = Spoiled]
    /\ UNCHANGED <<lib, lock, base, prev, uses, sceneBase>>

(* The app puts the pinned content back from what the project itself kept: the scene's record keeps every
   content it ever held. There is no server of old pins and none is needed. *)
PutBack(d, n) ==
    /\ Has("spoil")
    /\ lock[d][n] # None /\ held[d][n] # lock[d][n]
    /\ held' = [held EXCEPT ![d][n] = lock[d][n]]
    /\ UNCHANGED <<lib, lock, base, prev, uses, sceneBase>>

(* What two scenes come to when they are joined as two files are: what both have, and what one side added. *)
Joined(d) ==
    LET o == Other(d)
    IN {n \in Tracked : \/ (n \in uses[d] /\ n \in uses[o])
                        \/ (n \in uses[d] /\ n \notin sceneBase)
                        \/ (n \in uses[o] /\ n \notin sceneBase)}

(* Place d takes in what the other place has. A person's own parts are joined like the project's other files.
   For the packages of the library: package by package the meet takes the side that changed since the version
   both have, and keeps a package that one side dropped when the joined project still uses it. Where that gives
   a group of packages that is not closed, or a package that both changed, one side is taken for the whole
   group: a side that holds everything the joined project uses of the group when there is one, and where both
   do, the side the person chooses. Lock lines and copies go together. *)
Meet(d) ==
    LET o == Other(d)
        m == lock[d]
        t == lock[o]
        By0(n) == IF m[n] = t[n] THEN m[n] ELSE IF m[n] = base[n] THEN t[n] ELSE IF t[n] = base[n] THEN m[n] ELSE Question
        ownJ == IF OwnPinned THEN None ELSE By0("own")
        j == IF Design = "blind-meet" THEN {}
             ELSE Joined(d) \cup (IF ownJ \notin {None, Question} THEN {"chip"} ELSE {})
        By(n) == IF By0(n) = None /\ n \in j THEN (IF m[n] # None THEN m[n] ELSE t[n]) ELSE By0(n)
        Whole(l, g) == \A n \in g : l[n] # None => NeedsMet(l, n)
        Plain(g) == /\ \A n \in g : By(n) # Question
                    /\ Whole([n \in Names |-> By(n)], g)
        HasAll(side, g) == \A n \in g \cap j : side[n] # None
    IN /\ Has("meet")
       /\ \E choice \in [Groups -> {"mine", "theirs"}] :
            /\ \A g \in Groups : ~Plain(g) =>
                 \/ HasAll(IF choice[g] = "mine" THEN m ELSE t, g)
                 \/ (~HasAll(m, g) /\ ~HasAll(t, g))
            /\ LET r == [n \in Names |->
                          IF Design = "naive-meet" THEN (IF By0(n) = Question THEN m[n] ELSE By0(n))
                          ELSE IF Plain(GroupOf(n)) THEN By(n)
                          ELSE IF choice[GroupOf(n)] = "mine" THEN m[n] ELSE t[n]]
               IN /\ lock' = [lock EXCEPT ![d] = r]
                  /\ held' = [held EXCEPT ![d] = [n \in Names |-> IF r[n] = m[n] THEN held[d][n] ELSE held[o][n]]]
       /\ base' = t
       /\ uses' = [uses EXCEPT ![d] = Joined(d)]
       /\ sceneBase' = uses[o]
       /\ Forget(d)
       /\ UNCHANGED lib

Next ==
    \/ \E d \in Devices, n \in Library : Publish(d, n)
    \/ \E d \in Devices, S \in SUBSET Library : Take(d, S)
    \/ \E d \in Devices, n \in Names : Drop(d, n) \/ Spoil(d, n) \/ PutBack(d, n) \/ Place(d, n) \/ Remove(d, n)
    \/ \E d \in Devices : MakeYours(d) \/ Meet(d)
    \/ Undo

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
(* What must hold. None of these mentions how an add, an undo or a meet works. *)

(* The lock file is closed in every place, at every moment. *)
Closed == \A d \in Devices : ClosedLock(lock[d])

(* Nobody spoiled the copy of n or of what it needs. *)
Sound(d, n) == held[d][n] # Spoiled /\ (n \in {"pico", "own"} => held[d]["chip"] # Spoiled)

(* A project builds every package it holds, whose copies nobody spoiled, at the version it pinned: whatever the
   library has become since, after any undo and any meet. *)
WholeBuilds == \A d \in Devices, n \in Names : (lock[d][n] # None /\ Sound(d, n)) => Build(d, n) = lock[d][n]

(* A build gives what was pinned or a refusal, and never anything else. *)
NeverOther == \A d \in Devices, n \in Names : Build(d, n) \in {None, Refused, lock[d][n]}

(* A project's folder holds, for every package, what the lock file pins or a spoiled copy: nothing else. *)
NothingStray == \A d \in Devices, n \in Names : held[d][n] \in {lock[d][n], Spoiled}

(* Every instance is of a package the project holds.
   A bound of this model: it has one need. With one need this holds through every meet. With two parts in use that need
   different versions of a third package it cannot hold: no lock file is closed and keeps both. The meet then asks, names
   the instances that each answer leaves without their part, and those are `missing` after it (the app's WH-K14 and
   WH-I11; review-3/experiments/meet/k14.py counts the inputs). *)
UsedIsHeld == \A d \in Devices : \A n \in uses[d] : lock[d][n] # None

(* An add or an update that is taken changes no package that the project held and that was not asked for. *)
OnlyAsked == \A d \in Devices, S \in SUBSET Library :
                 Allowed(d, S) => \A n \in Names \ S : After(d, S)[n] # lock[d][n] => lock[d][n] = None

(* An add or an update that is taken never writes a held package from an older library. *)
NeverBack == \A d \in Devices, S \in SUBSET Library :
                 Allowed(d, S) => \A n \in Names : lock[d][n] # None => After(d, S)[n] >= lock[d][n]

(* The library moving on changes no build of any project. *)
LibraryMovesNothing == [][(lib' # lib) => \A d \in Devices, n \in Names : Build(d, n)' = Build(d, n)]_vars

(* For runs with "ownkept", in which nobody removes their own part: once there, it stays. *)
OwnStays == [][\A d \in Devices : lock[d]["own"] # None => lock'[d]["own"] # None]_vars

(* Not rules: states the model must be able to reach, so that the rules above are not kept by a model in which
   nothing happens. TLC is expected to find each. *)

(* Place b holds the person's own part, which it got by a meet, and builds it, with a bolt older than its
   library's. *)
NothingHappens ==
    ~(/\ lock["b"]["own"] # None /\ Build("b", "own") # Refused /\ lock["a"]["own"] # None
      /\ lock["b"]["bolt"] = 1 /\ lib["b"]["bolt"] = 2)

(* A meet in which a side had to be chosen: the plain result would not have been closed. *)
NoQuestionEver ==
    ~(/\ lock["a"]["pico"] = 1 /\ lock["a"]["chip"] = 1 /\ lock["b"]["pico"] = None /\ lock["b"]["chip"] = 2
      /\ base["pico"] = None /\ base["chip"] = 1)

(* The chip was updated while the person's own part was there, and the part is still there. *)
OwnFreezesChip ==
    ~(/\ prev # NoPrev /\ prev[1]["own"] # None /\ prev[1]["chip"] = 1
      /\ lock["a"]["own"] # None /\ lock["a"]["chip"] = 2)
=============================================================================
