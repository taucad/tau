-------------------------- MODULE WarehouseDevices --------------------------
(* A library that moves on, one project on two devices, and what each device builds.

   The library is part of the app (a resource in its bundle), so it moves on when the app is updated and holds
   only its newest state. A project holds a copy of every package it brought.

   The module holds the design the charter takes and the designs it refuses side by side, so that they are told
   apart by a check and not by argument. Design is one of:

     "copy"          a project names a package by a pin and holds a copy of exactly what it pinned; a bring is
                     planned, staged and then moved in; two devices meet group by group  (the design)
     "pinned"        a project names a package by a pin and reads it from the library when it builds
     "floating"      a project names a package and reads the library's newest when it builds
     "naive-bring"   a bring does not bring what the package needs
     "naive-update"  a bring changes a held package that was not asked for when a need says so
     "lock-first"    a bring writes the lock file first and the copies afterwards, with no plan kept
     "naive-meet"    two devices meet package by package

   Features says which actions a run has, so that each run stays small: "spoil" (a copy is damaged, and is
   restored), "steps" (a bring moves its copies in one at a time, and can stop between any two), "undo", "own"
   (the person makes a part theirs) and "meet" (the two devices bring their work together).

   The content of version v of a package is the number v, and its pin is v too: a pin stands for one content
   (the assumption about SHA-256 that Pins.lean names). A board needs the radio chip of its own version, and so
   does the person's own copy of the board. *)
EXTENDS Naturals, FiniteSets

CONSTANTS Design, Features, MaxVersion

Has(f) == f \in Features

Library == {"pico", "chip", "bolt"}
Names == Library \cup {"own"}        \* "own" is the person's copy of the board, in the library of their own parts
Devices == {"a", "b"}
Other(d) == IF d = "a" THEN "b" ELSE "a"
Versions == 1..MaxVersion
None == 0
Spoiled == MaxVersion + 1            \* a copy that someone changed by hand, or that the disc damaged
Refused == MaxVersion + 2
Question == MaxVersion + 3           \* a package that both devices changed, each another way
NoPrev == <<>>

Needs(n, v) == IF n \in {"pico", "own"} THEN {<<"chip", v>>} ELSE {}

(* Packages that can need each other, straight or through others. The app finds them from the lock files. *)
Groups == {{"bolt"}, {"pico", "chip", "own"}}
GroupOf(n) == CHOOSE g \in Groups : n \in g

VARIABLES lib,     \* lib[n]: the version of n in the app's library
          lock,    \* lock[d][n]: the pin in the lock file of the project on device d, or None
          held,    \* held[d][n]: what is in the project's folder for n
          base,    \* base[n]: the lock file of the last saved version that both devices have
          plan,    \* plan[d]: the lock file that a bring under way will write; lock[d] when none is under way
          asked,   \* asked[d]: the packages that the bring under way was asked for
          prev     \* prev: on device "a", the lock file and the copies before its last change, or NoPrev
vars == <<lib, lock, held, base, plan, asked, prev>>

Locks == [Names -> Versions \cup {None}]

TypeOK ==
    /\ lib \in [Library -> Versions]
    /\ lock \in [Devices -> Locks]
    /\ held \in [Devices -> [Names -> Versions \cup {None, Spoiled}]]
    /\ base \in Locks
    /\ plan \in [Devices -> Locks]
    /\ asked \in [Devices -> SUBSET Library]
    /\ prev = NoPrev \/ prev \in Locks \X [Names -> Versions \cup {None, Spoiled}]

Busy(d) == plan[d] # lock[d]

(* What a build on device d gets when it reaches for the package n. *)
Reads(d, n) ==
    IF lock[d][n] = None THEN Refused
    ELSE IF Design \notin {"pinned", "floating"} \/ n = "own"
         THEN (IF held[d][n] = lock[d][n] THEN held[d][n] ELSE Refused)
    ELSE IF Design = "pinned" THEN (IF lib[n] = lock[d][n] THEN lock[d][n] ELSE Refused)
    ELSE lib[n]

(* What building the package n on device d gives: nothing where the project does not use it, a version, or a
   refusal. A project with a bring under way is settled before anything is built; Design "lock-first" has no
   plan and so nothing to settle. *)
Build(d, n) ==
    IF lock[d][n] = None THEN None
    ELSE IF Busy(d) \/ Reads(d, n) = Refused THEN Refused
    ELSE IF \A w \in Needs(n, Reads(d, n)) : Reads(d, w[1]) = w[2] THEN Reads(d, n)
    ELSE Refused

ClosedLock(l) == \A n \in Names : l[n] # None => \A w \in Needs(n, l[n]) : l[w[1]] = w[2]

Init ==
    /\ lib = [n \in Library |-> 1]
    /\ lock = [d \in Devices |-> [n \in Names |-> None]]
    /\ held = [d \in Devices |-> [n \in Names |-> None]]
    /\ base = [n \in Names |-> None]
    /\ plan = [d \in Devices |-> [n \in Names |-> None]]
    /\ asked = [d \in Devices |-> {}]
    /\ prev = NoPrev

Remember(d) == prev' = IF d = "a" /\ Has("undo") THEN <<lock[d], held[d]>> ELSE prev
Forget(d) == prev' = IF d = "a" THEN NoPrev ELSE prev

(* The app is updated, and its library holds a new version of n. A package is published after what it needs. *)
Publish(n) ==
    /\ lib[n] < MaxVersion
    /\ \A w \in Needs(n, lib[n] + 1) : lib[w[1]] >= w[2]
    /\ lib' = [lib EXCEPT ![n] = @ + 1]
    /\ UNCHANGED <<lock, held, base, plan, asked, prev>>

(* The versions that the packages of S need of n, as the library has them now. *)
Needed(S, n) == {w[2] : w \in {x \in UNION {Needs(m, lib[m]) : m \in S} : x[1] = n}}

(* The lock file after taking the library's state of every package of S: for the first time (bring) or over an
   older one (update), with what they need. *)
After(d, S) ==
    [n \in Names |-> IF n \in S THEN lib[n]
                     ELSE IF Design # "naive-bring" /\ Needed(S, n) # {} THEN CHOOSE v \in Needed(S, n) : TRUE
                     ELSE lock[d][n]]

(* A bring or an update is asked for. It is refused when the lock file would not be closed, and when a package
   that the project holds and that was not asked for would change. Then it is planned, and its copies are staged
   beside the project: nothing that a build reads has changed yet. *)
Begin(d, S) ==
    /\ ~Busy(d)
    /\ \A n \in Names : Cardinality(Needed(S, n)) <= 1
    /\ LET next == After(d, S)
       IN /\ next # lock[d]
          /\ Design # "naive-bring" => ClosedLock(next)
          /\ Design \notin {"naive-bring", "naive-update"} =>
               \A n \in Names \ S : next[n] # lock[d][n] => lock[d][n] = None
          /\ IF Design = "lock-first"
             THEN /\ lock' = [lock EXCEPT ![d] = next]
                  /\ plan' = [plan EXCEPT ![d] = next]
                  /\ asked' = asked
             ELSE /\ plan' = [plan EXCEPT ![d] = next]
                  /\ asked' = [asked EXCEPT ![d] = S]
                  /\ lock' = lock
    /\ Remember(d)
    /\ UNCHANGED <<lib, held, base>>

(* One staged copy is moved into place. The app can stop before or after any of these; when the project is next
   opened it goes on from the plan, which it kept. *)
Move(d, n) ==
    /\ Busy(d) \/ Design = "lock-first"
    /\ plan[d][n] # None /\ held[d][n] # plan[d][n]
    /\ plan[d][n] # lock[d][n] \/ Design = "lock-first"
    /\ Design = "lock-first" => held[d][n] # Spoiled
    /\ held' = [held EXCEPT ![d][n] = plan[d][n]]
    /\ UNCHANGED <<lib, lock, base, plan, asked, prev>>

Moved(d) == \A n \in Names : plan[d][n] # lock[d][n] => held[d][n] = plan[d][n]

(* Every copy is in place: the lock file is written, and the bring is over. *)
Finish(d) ==
    /\ Busy(d) /\ Moved(d)
    /\ lock' = [lock EXCEPT ![d] = plan[d]]
    /\ asked' = [asked EXCEPT ![d] = {}]
    /\ UNCHANGED <<lib, held, base, plan, prev>>

(* Without "steps", the copies and the lock file are written in one step. *)
Complete(d) ==
    /\ Busy(d)
    /\ held' = [held EXCEPT ![d] = [n \in Names |-> IF plan[d][n] # lock[d][n] THEN plan[d][n] ELSE held[d][n]]]
    /\ lock' = [lock EXCEPT ![d] = plan[d]]
    /\ asked' = [asked EXCEPT ![d] = {}]
    /\ UNCHANGED <<lib, base, plan, prev>>

(* A project stops using a package. Refused while another package it holds needs it. *)
Drop(d, n) ==
    /\ ~Busy(d)
    /\ lock[d][n] # None
    /\ LET next == [lock[d] EXCEPT ![n] = None]
       IN /\ Design # "naive-bring" => ClosedLock(next)
          /\ lock' = [lock EXCEPT ![d] = next]
          /\ plan' = [plan EXCEPT ![d] = next]
    /\ held' = [held EXCEPT ![d][n] = None]
    /\ Remember(d)
    /\ UNCHANGED <<lib, base, asked>>

(* The person makes the board theirs: a copy under their own library, which needs what the board needed. The
   board stays, because other things may use it. *)
MakeYours(d) ==
    /\ Has("own") /\ d = "a" /\ ~Busy(d)
    /\ lock[d]["pico"] # None /\ held[d]["pico"] = lock[d]["pico"]
    /\ lock[d]["own"] = None
    /\ lock' = [lock EXCEPT ![d]["own"] = lock[d]["pico"]]
    /\ plan' = [plan EXCEPT ![d]["own"] = lock[d]["pico"]]
    /\ held' = [held EXCEPT ![d]["own"] = held[d]["pico"]]
    /\ Remember(d)
    /\ UNCHANGED <<lib, base, asked>>

(* The last change on device "a" is undone: the lock file and the copies are again what they were. Nothing is
   read from the library. *)
Undo ==
    /\ Has("undo") /\ ~Busy("a") /\ prev # NoPrev
    /\ lock' = [lock EXCEPT !["a"] = prev[1]]
    /\ plan' = [plan EXCEPT !["a"] = prev[1]]
    /\ held' = [held EXCEPT !["a"] = prev[2]]
    /\ prev' = NoPrev
    /\ UNCHANGED <<lib, base, asked>>

(* Somebody changes a brought copy by hand, outside the app. *)
Spoil(d, n) ==
    /\ Has("spoil")
    /\ held[d][n] \in Versions
    /\ held' = [held EXCEPT ![d][n] = Spoiled]
    /\ UNCHANGED <<lib, lock, base, plan, asked, prev>>

(* The app puts the pinned content back: from its library when that still has this pin, or from the last saved
   version that both devices have. There is no server of old pins. *)
Restore(d, n) ==
    /\ Has("spoil") /\ ~Busy(d)
    /\ lock[d][n] # None /\ held[d][n] # lock[d][n]
    /\ (n \in Library /\ lib[n] = lock[d][n]) \/ base[n] = lock[d][n]
    /\ held' = [held EXCEPT ![d][n] = lock[d][n]]
    /\ UNCHANGED <<lib, lock, base, plan, asked, prev>>

(* Device d brings in what the other device saved. Package by package it takes the side that changed since the
   version both have; where that gives a group of packages that is not closed, or a package that both changed,
   the person chooses one side for the whole group. Lock lines and copies go together. *)
Meet(d) ==
    LET o == Other(d)
        m == lock[d]
        t == lock[o]
        By(n) == IF m[n] = t[n] THEN m[n] ELSE IF m[n] = base[n] THEN t[n] ELSE IF t[n] = base[n] THEN m[n] ELSE Question
        Plain(g) == /\ \A n \in g : By(n) # Question
                    /\ \A n \in g : By(n) # None => \A w \in Needs(n, By(n)) : By(w[1]) = w[2]
    IN /\ Has("meet") /\ ~Busy(d) /\ ~Busy(o)
       /\ \E choice \in [Groups -> {"mine", "theirs"}] :
            LET r == [n \in Names |->
                       IF Design = "naive-meet" THEN (IF By(n) = Question THEN m[n] ELSE By(n))
                       ELSE IF Plain(GroupOf(n)) THEN By(n)
                       ELSE IF choice[GroupOf(n)] = "mine" THEN m[n] ELSE t[n]]
            IN /\ lock' = [lock EXCEPT ![d] = r]
               /\ plan' = [plan EXCEPT ![d] = r]
               /\ held' = [held EXCEPT ![d] = [n \in Names |-> IF r[n] = m[n] THEN held[d][n] ELSE held[o][n]]]
       /\ base' = t
       /\ Forget(d)
       /\ UNCHANGED <<lib, asked>>

Next ==
    \/ \E n \in Library : Publish(n)
    \/ \E d \in Devices, S \in SUBSET Library : Begin(d, S)
    \/ \E d \in Devices : IF Has("steps") THEN Finish(d) \/ \E n \in Names : Move(d, n) ELSE Complete(d)
    \/ \E d \in Devices, n \in Names : Drop(d, n) \/ Spoil(d, n) \/ Restore(d, n)
    \/ \E d \in Devices : MakeYours(d) \/ Meet(d)
    \/ Undo

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
(* What must hold. None of these mentions how a bring, an undo or a meet works. *)

(* The lock file is closed on every device, at every moment. *)
Closed == \A d \in Devices : ClosedLock(lock[d])

(* What a bring under way will write is closed too, so that settling it ends in a closed lock file. *)
PlanClosed == \A d \in Devices : ClosedLock(plan[d])

(* Nobody spoiled the copy of n or of what it needs. *)
Sound(d, n) == held[d][n] # Spoiled /\ \A w \in Needs(n, lock[d][n]) : held[d][w[1]] # Spoiled

(* A settled project builds every package it uses, whose copies nobody spoiled, at the version it pinned:
   whatever the library has become since, after any bring that stopped halfway, any undo and any meet. *)
WholeBuilds == \A d \in Devices, n \in Names : (lock[d][n] # None /\ ~Busy(d) /\ Sound(d, n)) => Build(d, n) = lock[d][n]

(* A build gives what was pinned or a refusal, and never anything else. *)
NeverOther == \A d \in Devices, n \in Names : Build(d, n) \in {None, Refused, lock[d][n]}

(* A project's folder holds, for every package, what the lock file pins, what a bring under way will pin, or a
   spoiled copy: nothing else is ever written there. *)
NothingStray == \A d \in Devices, n \in Names : held[d][n] \in {lock[d][n], plan[d][n], Spoiled}

(* A bring changes no package that the project held and that was not asked for. *)
OnlyAsked == \A d \in Devices : Busy(d) => \A n \in Names \ asked[d] : plan[d][n] # lock[d][n] => lock[d][n] = None

(* A bring never moves a held package back to an older version. *)
NeverBack == [][\A d \in Devices, n \in Names :
                  (Busy(d) /\ lock'[d] = plan[d] /\ lock[d][n] # None) => lock'[d][n] >= lock[d][n]]_vars

(* The library moving on changes no build of any project. *)
LibraryMovesNothing == [][(lib' # lib) => \A d \in Devices, n \in Names : Build(d, n)' = Build(d, n)]_vars

(* Not rules: states the model must be able to reach, so that the rules above are not kept by a model in which
   nothing happens. TLC is expected to find each. *)

(* Device b holds the person's own copy of the second board, which it got by a meet, and builds it, with a
   bolt older than the library's. *)
NothingHappens ==
    ~(/\ lock["b"]["own"] = 2 /\ Build("b", "own") = 2
      /\ lock["b"]["bolt"] = 1 /\ lib["bolt"] = 2)

(* A meet in which the person had to choose a side: the plain result would not have been closed. *)
NoQuestionEver ==
    ~(/\ lock["a"]["pico"] = 1 /\ lock["a"]["chip"] = 1 /\ lock["b"]["pico"] = None /\ lock["b"]["chip"] = 2
      /\ base["pico"] = None /\ base["chip"] = 1)
=============================================================================
