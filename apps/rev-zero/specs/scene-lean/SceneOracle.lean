import SceneMachine
import SceneSaved

/-!
Oracle for the scene machine: replays a trace and prints what the proved definitions decide, one line per query.

What exists today is this file, the traces under `corpus/` and the output each must give (`*.expected`). The
runner replays every trace and compares, so a change to a definition that changes an answer is seen. The Rust core
does not exist yet. Its build writes a replayer that reads the same traces and prints the same lines; until then
nothing here says anything about Rust.

Lists are comma separated; `-` is the empty list or an absent value. A scope is `*` (everything), `actor=<n>`,
`request=<n>` or `task=<n>`. `<allowed>` and `<closed>` are `0` or `1`. A trailing `hand=<keys>` on a line that
prints `Q` gives the registers the person's hand is on in that view; for `TAKEIN` that view is the target, and
`sourcehand=<keys>` gives the registers the hand is on in the alternative. A trailing `formed=0` on `TAKEIN` says
that the ask could never be right: the main view taken in. A trailing `care=0` on `TAKEIN` is the person's taking
in regardless of a conflict.

History
- `T <name>`                                   start a case with an empty world; prints `T <name>`
- `C <id> <depth> <actor> <step> <parents> <k=v,…> [reads=<keys>] [view=<n>] [request=<n>] [task=<n>]`
                                               declare a change, with the registers it was worked out from, the
                                               view it landed in, and the request and task it serves
- `M <id> <depth> <actor> <step> <parents> <target:len,…> [view=<n>] [request=<n>]`
                                               declare a mark (one press of Undo or Redo)
- `SET <name> <ids>`                           name a set of events
- `VALID <set>`                                `OK 0|1`
- `VALUE <set> <key>`                          `V <key> <value|->`
- `READ <set> <key>`                           `G <key> <value>` what the register reads as (0 when unset)
- `VISIBLE <set> <id>`                         `S <id> 0|1`
- `UNDOLEN <set> <id>`                         `L <id> <n>`
- `WINNER <set> <key>`                         `W <key> <id|->`
- `HEADS <set>`                                `H <ids>`
- `TIPS <set> <key>`                           `P <ids>`
- `FLAGGED <set> <key>`                        `J <key> 0|1` whether the register was written apart with
                                               different values
- `ANC <a> <b>`                                `A 0|1`
- `STEP <set> <request> <fresh>`               `F <step>` the step the device gives a change of that request that
                                               lands on the set, where `fresh` is an unused name
- `UNDO <set> <scope>`                         `U <target:len,…>` the mark the Undo button makes
- `REDO <set> <scope>`                         `R <target:len,…>` the mark the Redo button makes
- `RESTORE <set> <version>`                    `X <k=v,…> reads=<keys>` the writes of the change that goes back to
                                               that version, and the reads it keeps: what the changes that gave
                                               those values were worked out from
- `BACK <set> <base> <version> <allowed> <closed> [hand=<keys>]`   `Q <answer>` the answer to an agent's going
                                               back to a version of its own view, when it names `base` as the
                                               version it has seen
- `ADOPT <target> <alternative> <start>`       `Y <k=v,…> conflicts=<keys> reads=<keys>` the writes that take the
                                               alternative in, the registers that stop it when it is taken in with
                                               care, and the reads the one change keeps: what the alternative's
                                               events since its start read, and what the change that gives each
                                               register it changed its value there read
- `TAKEIN <target> <alternative> <start> <allowed> <closed> [hand=<keys>] [sourcehand=<keys>] [formed=0] [care=0]`
                                               `Q <answer>` the answer to taking in, with care unless `care=0`
- `DECIDE <set> <base> <k=v,…> <k=v,…> <allowed> <closed> [hand=<keys>]`   `Q <answer>` the answer to a proposal
                                               that writes the first list and says it read each register of the
                                               second as the value given. Each register written must be among those
                                               read. `base` must be a version of the view and decides nothing else
- `TOUCHED <set> <base>`                       `K <keys>` the registers touched by the events beyond `base`, which
                                               every answer to a call that names a base carries
- `BETWEEN <a> <b>`                            `K <keys>` the registers touched by an event that only one of the two
                                               versions has: all that can read differently between them
- `VIEW <name> <held> <start> <n>`             name the version of view `n` on a device that holds the events
                                               `held`, where the view started from `start`; prints `I <ids>`

An answer is `lands`, `unchanged`, `malformed`, `not-allowed`, `closed`, `held <keys>`, `out-of-date <keys>` or
`conflict <keys>`. For `TAKEIN` with the hand in the alternative, the answer that holds it is
`held-in-source <keys>`.

Saved scene
- `WORKIN <ids>`                               work those events into the saved scene, in that order, repeats and
                                               all; prints `O <n>`, the number of events worked in so far
- `SAVEDWIN <key>`                             `SW <key> <id|->` the winner the saved scene holds
- `SAVEDLEN <id>`                              `SL <id> <n>` the undo length the saved scene holds

Builder
- `TASK <key> CONST <v>` | `TASK <key> SUM <keys>` | `TASK <key> SEL <c> <a> <b>` (reads `c`, then `a` if even else `b`)
- `INPUT <key> <value>`                        set one input
- `INPUTS <set>`                               inputs are the registers of that set (`inpOf`)
- `BUILD <key>`                                `B <key> <value> ran=<keys> hit=<keys> input=<keys> facts=<n>`: the
                                               tasks that ran, the tasks that did not run and were answered from a
                                               stored fact, and the inputs read, each as a set, so the line is the
                                               same whether or not the builder remembers a key within the build;
                                               or `B <key> ! cycle` when a task needs itself
- `EVICT <n>`                                  keep the newest `n` facts; prints `E <n>`

Screen
- `SHOWN <k=v,…>`                              set what is on screen
- `PRESENT <k=v,…>`                            `D <+k=v|-k,…>` the patches, then `N <k=v,…>` the screen after them

One surface of the machine
- `ITEM <key> <register>`                      the item `key` is there in a reading when the register reads other
                                               than 0
- `LOOK <set> [hand=<k=v,…>]`                  the surface turns to that version, with those values under the hand
                                               over it (none when left out); prints `LT gone=<keys> look=<keys>`: the
                                               items that left the surface, and the items to look at now (`toLook`)
- `HAND <k=v,…>`                               the values under the hand change and the version stays; prints as
                                               `LOOK` does
- `TOLOOK`                                     `LL <keys>` the items to look at now
- `BEGIN <item>`                               a look at the item begins, for what the surface reads now; prints
                                               `LB <item>`, or `LB <item> ! not to look at` when the step is not allowed
- `END <item>`                                 the look in progress ends, built through the store for the reading it
                                               began for. Taken: `LE <item> taken <value> ran=<keys> hit=<keys>
                                               under=<k=v,…>` with what is recorded under the item, then `D` and
                                               `N` as above. Not taken: `LE <item> lapsed ran=<keys> hit=<keys>`.
                                               `LE <item> ! cycle` when a task needs itself: the look stays in
                                               progress and no other item is touched
- `SETTLE`                                     begin every look there is to begin and end every look in progress,
                                               until neither is left: `PS look=<items, in the order their looks
                                               ended> ran=<keys> hit=<keys> stuck=<items>`, then `D` and `N`
-/
open Scene

inductive TaskSpec where
  | const (v : Nat)
  | sum (ds : List Nat)
  | sel (c a b : Nat)

def sumTask : List Nat → Nat → Task
  | [], acc => .done acc
  | d :: ds, acc => .need d (fun x => sumTask ds (acc + x))

def TaskSpec.toTask : TaskSpec → Task
  | .const v => .done v
  | .sum ds => sumTask ds 0
  | .sel c a b =>
    .need c (fun x => if x % 2 == 0 then .need a (fun y => .done y) else .need b (fun y => .done y))

structure St where
  events : List (Nat × Event) := []
  sets : List (String × List Nat) := []
  tasks : List (Nat × TaskSpec) := []
  inputs : List (Nat × Nat) := []
  inputSet : Option (List Nat) := none
  store : List Fact := []
  shown : Shown := []
  saved : Saved := emptySaved
  /-- Each item and the register that says whether it is there. -/
  items : List (Nat × Nat) := []
  /-- The version the surface has turned to, and the values under the hand over it. -/
  version : List Nat := []
  draft : List (Nat × Nat) := []
  /-- For each item on the surface, the registers its last look read, each with its value. -/
  under : List (Nat × List (Nat × Nat)) := []
  /-- For each item with a look in progress, the reading the look began for. -/
  pending : List (Nat × (List Nat × List (Nat × Nat))) := []

def St.U (s : St) : Id → Event := fun i =>
  match s.events.lookup i with
  | some e => e
  | none => { parents := [], depth := 0, origin := { actor := 0, step := 0 }, body := .change [] }

def St.T (s : St) : Tasks := fun k => (s.tasks.lookup k).map TaskSpec.toTask

def St.inp (s : St) : Key → Val :=
  match s.inputSet with
  | some V => inpOf s.U V
  | none => fun k => (s.inputs.lookup k).getD 0

def St.set (s : St) (name : String) : List Nat := (s.sets.lookup name).getD []

def num (t : String) : Nat := t.toNat!

def nums (t : String) : List Nat := if t == "-" then [] else (t.splitOn ",").map num

def pairs (t : String) : List (Nat × Nat) :=
  if t == "-" then []
  else (t.splitOn ",").map (fun p => match p.splitOn "=" with
    | [a, b] => (num a, num b)
    | _ => (0, 0))

def lens (t : String) : List (Nat × Nat) :=
  if t == "-" then []
  else (t.splitOn ",").map (fun p => match p.splitOn ":" with
    | [a, b] => (num a, num b)
    | _ => (0, 0))

def sorted (l : List Nat) : List Nat := l.mergeSort (fun a b => decide (a ≤ b))

/-- A list as a set: each member once, in order. -/
def asSet (l : List Nat) : List Nat := sorted (dedup l)

def showNums (l : List Nat) : String :=
  if l.isEmpty then "-" else ",".intercalate (l.map toString)

def showOpt : Option Nat → String
  | none => "-"
  | some v => toString v

def showPairs (l : List (Nat × Nat)) : String :=
  if l.isEmpty then "-" else ",".intercalate (l.map (fun p => s!"{p.1}={p.2}"))

def showMarks (s : St) (S : List Nat) (ts : List Nat) : String :=
  let ts := sorted ts
  if ts.isEmpty then "-" else ",".intercalate (ts.map (fun t => s!"{t}:{undoLen s.U S t + 1}"))

def scopeOf (t : String) : Origin → Bool :=
  if t == "*" then fun _ => true
  else match t.splitOn "=" with
    | ["actor", n] => fun o => o.actor == num n
    | ["request", n] => fun o => o.request == num n
    | ["task", n] => fun o => o.task == num n
    | _ => fun _ => false

def bit (b : Bool) : String := if b then "1" else "0"

def sortPairs (l : List (Nat × Nat)) : List (Nat × Nat) := l.mergeSort (fun a b => decide (a.1 ≤ b.1))

def normal (s : Shown) (ks : List Nat) : List (Nat × Nat) :=
  ks.filterMap (fun k => (get s k).map (fun v => (k, v)))

def showPatch : Patch → String
  | .set k v => s!"+{k}={v}"
  | .remove k => s!"-{k}"

def showPatches (ps : List Patch) : String := if ps.isEmpty then "-" else ",".intercalate (ps.map showPatch)

def showVerdict : Verdict → String
  | .lands => "lands"
  | .unchanged => "unchanged"
  | .malformed => "malformed"
  | .notAllowed => "not-allowed"
  | .closed => "closed"
  | .held registers => s!"held {showNums (asSet registers)}"
  | .outOfDate changed => s!"out-of-date {showNums (asSet changed)}"
  | .conflict registers => s!"conflict {showNums (asSet registers)}"

/-- The value of a trailing `name=value` token, if it is there. -/
def opt (name : String) (opts : List String) : Option String :=
  opts.findSome? (fun t => match t.splitOn "=" with
    | [n, v] => if n == name then some v else none
    | _ => none)

/-- The registers the person's hand is on: a trailing `hand=<keys>`, or none. -/
def handOf (opts : List String) : List Nat :=
  match opt "hand" opts with
  | some v => nums v
  | none => []

/-- `formed=0` at the end of a line says that the ask could never be right: the main view taken in. -/
def formedOf (opts : List String) : Bool :=
  match opt "formed" opts with
  | some v => v != "0"
  | none => true

def mkEvent (parents depth actor st : String) (body : Body) (opts : List String) : Event :=
  { parents := nums parents, depth := num depth,
    origin := { actor := num actor, step := num st, request := ((opt "request" opts).map num).getD 0,
                task := ((opt "task" opts).map num).getD 0 },
    body := body, view := ((opt "view" opts).map num).getD 0, reads := ((opt "reads" opts).map nums).getD [] }

/-- Enough fuel for every table without a cycle: a chain of needs longer than the number of tasks repeats one. -/
def St.fuel (s : St) : Nat := s.tasks.length + 1

/-- The items of a reading. -/
def St.roster (s : St) (inp : Key → Val) : List Nat :=
  sorted ((s.items.filter (fun p => inp p.2 != 0)).map (·.1))

def keysOfKind (log : Log) (kind : Kind) : List Nat := asSet ((log.filter (fun e => e.2 == kind)).map (·.1))

def kindOf (log : Log) (kind : Kind) : String := showNums (keysOfKind log kind)

/-- The tasks of a build that did not run and were answered from a stored fact. A key that ran and was asked for
again in the same build is not among them, so the set is the same whether or not the builder remembers it. -/
def hitKeys (log : Log) : List Nat := (keysOfKind log .hit).filter (fun k => !(keysOfKind log .ran).contains k)

/-- Pairs as a set, in order of key. -/
def pairSet (l : List (Nat × Nat)) : List (Nat × Nat) :=
  sortPairs (l.foldl (fun acc p => if acc.contains p then acc else acc ++ [p]) [])

/-- The lines after a patch: the patches, and the whole surface. -/
def screenLines (s : St) (ps : List Patch) (after : Shown) : String :=
  s!"D {showPatches ps}\nN {showPairs (sortPairs (normal after (asSet (s.items.map (·.1)))))}"

/-- What the surface reads now (`seen`). -/
def St.seen (s : St) : Key → Val := reading s.U s.version s.draft

def St.underOf (s : St) : Key → List (Key × Val) := fun j => (s.under.lookup j).getD []

/-- The surface as a view of the machine. -/
def St.view (s : St) : View :=
  { version := s.version, draft := s.draft, shown := s.shown, under := s.underOf,
    pending := fun j => s.pending.lookup j }

/-- The items to look at now (`toLook`). -/
def St.toLook (s : St) : List Nat := Scene.toLook s.U s.roster s.view

/-- The step `look`: the surface comes to read something else, and the items it no longer reads leave. -/
def turn (s : St) (V : List Nat) (d : List (Nat × Nat)) : St × Option String :=
  let out := gone (s.roster s.seen) (s.roster (reading s.U V d))
  let after := applyAll (diff s.shown [] out) s.shown
  let s' := { s with version := V, draft := d, shown := after }
  (s', some s!"LT gone={showNums (sorted out)} look={showNums s'.toLook}")

/-- How a look ended. -/
inductive Ended where
  | none
  | cycle
  | taken (val : Nat) (log : Log) (ps : List Patch) (rs : List (Nat × Nat))
  | lapsed (log : Log)

/-- The steps `finish` and `lapse`: the look in progress at item `j` ends. -/
def endLook (s : St) (j : Nat) : St × Ended :=
  match s.pending.lookup j with
  | none => (s, .none)
  | some (W, d) =>
    let inp := reading s.U W d
    match buildKey inp s.T s.fuel s.store j with
    | none => (s, .cycle)
    | some (val, σ, log) =>
      let rest := s.pending.filter (fun p => p.1 != j)
      if (s.roster s.seen).contains j && stale s.seen s.shown s.underOf j then
        let ps := diff s.shown [(j, val)] [j]
        let rs := readsOf inp log
        ({ s with store := σ, shown := applyAll ps s.shown, pending := rest,
                  under := (j, rs) :: s.under.filter (fun p => p.1 != j) }, .taken val log ps rs)
      else ({ s with store := σ, pending := rest }, .lapsed log)

/-- What `SETTLE` gathers. -/
structure Settling where
  st : St
  looked : List Nat := []
  ran : List Nat := []
  hit : List Nat := []
  patches : List Patch := []
  stuck : List Nat := []

/-- Begin every look there is to begin, then end every look in progress, in order of item. -/
def settleRound (a : Settling) : Settling :=
  let s := a.st
  let s := { s with pending := s.pending ++ s.toLook.map (fun j => (j, (s.version, s.draft))) }
  (sorted (s.pending.map (·.1))).foldl (fun a j =>
    match endLook a.st j with
    | (_, .none) => a
    | (_, .cycle) => { a with stuck := a.stuck ++ [j] }
    | (st, .taken _ log ps _) =>
      { a with st := st, looked := a.looked ++ [j], ran := a.ran ++ keysOfKind log .ran,
               hit := a.hit ++ hitKeys log, patches := a.patches ++ ps }
    | (st, .lapsed log) =>
      { a with st := st, looked := a.looked ++ [j], ran := a.ran ++ keysOfKind log .ran,
               hit := a.hit ++ hitKeys log }) { a with st := s, stuck := [] }

def settle : Nat → Settling → Settling
  | 0, a => a
  | n + 1, a =>
    let a := settleRound a
    if a.st.toLook.isEmpty && a.st.pending.all (fun p => a.stuck.contains p.1) then a else settle n a

def step (s : St) (line : String) : St × Option String :=
  match (line.splitOn " ").filter (fun t => t != "") with
  | ["T", name] => ({}, some s!"T {name}")
  | "C" :: id :: depth :: actor :: st :: parents :: writes :: opts =>
    ({ s with events := (num id, mkEvent parents depth actor st (.change (pairs writes)) opts) :: s.events }, none)
  | "M" :: id :: depth :: actor :: st :: parents :: ls :: opts =>
    ({ s with events := (num id, mkEvent parents depth actor st (.mark (lens ls)) opts) :: s.events }, none)
  | ["SET", name, ids] => ({ s with sets := (name, nums ids) :: s.sets }, none)
  | ["VALID", name] => (s, some s!"OK {bit (validB s.U (s.set name))}")
  | ["VALUE", name, key] => (s, some s!"V {key} {showOpt (value s.U (s.set name) (num key))}")
  | ["VISIBLE", name, id] => (s, some s!"S {id} {bit (visible s.U (s.set name) (num id))}")
  | ["UNDOLEN", name, id] => (s, some s!"L {id} {undoLen s.U (s.set name) (num id)}")
  | ["WINNER", name, key] => (s, some s!"W {key} {showOpt (winner s.U (s.set name) (num key))}")
  | ["HEADS", name] => (s, some s!"H {showNums (asSet (heads s.U (s.set name)))}")
  | ["TIPS", name, key] => (s, some s!"P {showNums (asSet (tips s.U (s.set name) (num key)))}")
  | ["FLAGGED", name, key] => (s, some s!"J {key} {bit (flagged s.U (s.set name) (num key))}")
  | ["ANC", a, b] => (s, some s!"A {bit (ancB s.U (s.U (num b)).depth (num a) (num b))}")
  | ["STEP", name, request, fresh] =>
    (s, some s!"F {stepFor s.U (s.set name) (num request) (num fresh)}")
  | ["UNDO", name, scope] =>
    (s, some s!"U {showMarks s (s.set name) (undoTargets s.U (s.set name) (scopeOf scope))}")
  | ["REDO", name, scope] =>
    (s, some s!"R {showMarks s (s.set name) (redoTargets s.U (s.set name) (scopeOf scope))}")
  | ["READ", name, key] => (s, some s!"G {key} {read s.U (s.set name) (num key)}")
  | ["RESTORE", name, version] =>
    let S := s.set name
    let V := s.set version
    let ks := asSet (keysOf s.U S ++ keysOf s.U V)
    (s, some s!"X {showPairs (restoreWrites s.U S V ks)} reads={showNums (asSet (restoreReads s.U S V ks))}")
  | "BACK" :: name :: base :: version :: allowed :: closed :: opts =>
    let hand := handOf opts
    (s, some s!"Q {showVerdict (withHand hand hand (backVerdict s.U (allowed == "1") (closed == "1") (s.set name)
      (s.set base) (s.set version)))}")
  | ["ADOPT", target, alt, start] =>
    let M := s.set target
    let A := s.set alt
    let F := s.set start
    let ks := asSet (keysOf s.U M ++ keysOf s.U A ++ keysOf s.U F)
    let rs := asSet (adoptReads s.U A F ks)
    let stops := asSet (adoptConflicts s.U M A F ks rs)
    (s, some s!"Y {showPairs (adoptWrites s.U M A F ks)} conflicts={showNums stops} reads={showNums rs}")
  | "TAKEIN" :: target :: alt :: start :: allowed :: closed :: opts =>
    let M := s.set target
    let A := s.set alt
    let F := s.set start
    let ks := asSet (keysOf s.U M ++ keysOf s.U A ++ keysOf s.U F)
    let rs := asSet (adoptReads s.U A F ks)
    -- Without care the conflicts are not asked for: only the person's taking in comes this way.
    let stops := if opt "care" opts == some "0" then [] else adoptConflicts s.U M A F ks rs
    let answer := careVerdict (formedOf opts) (allowed == "1") (closed == "1") stops (adoptWrites s.U M A F ks)
    -- A hand anywhere in the alternative holds the ask; a hand in the target holds it on what it depends on.
    let inSource := ((opt "sourcehand" opts).map nums).getD []
    let line := match withHand inSource inSource answer with
      | .held registers => s!"held-in-source {showNums (asSet registers)}"
      | _ => showVerdict (withHand (handOf opts) (adoptDepends s.U A F ks rs) answer)
    (s, some s!"Q {line}")
  | "DECIDE" :: name :: base :: writes :: reads :: allowed :: closed :: opts =>
    let S := s.set name
    let B := s.set base
    let touched := (pairs reads).map Prod.fst
    (s, some s!"Q {showVerdict (withHand (handOf opts) touched
      (decideProposal s.U (allowed == "1") (closed == "1") S B (pairs reads) (pairs writes)))}")
  | ["TOUCHED", name, base] =>
    (s, some s!"K {showNums (asSet (touchedSince s.U (s.set name) (s.set base)))}")
  | ["BETWEEN", a, b] =>
    (s, some s!"K {showNums (asSet (touchedSince s.U (s.set a) (s.set b) ++ touchedSince s.U (s.set b) (s.set a)))}")
  | ["VIEW", name, held, start, v] =>
    let V := asSet (viewVersion s.U (s.set held) (s.set start) (num v))
    ({ s with sets := (name, V) :: s.sets }, some s!"I {showNums V}")
  | ["WORKIN", ids] =>
    let saved := (nums ids).foldl (applyEvent s.U) s.saved
    ({ s with saved := saved }, some s!"O {saved.of.length}")
  | ["SAVEDWIN", key] => (s, some s!"SW {key} {showOpt (s.saved.win (num key))}")
  | ["SAVEDLEN", id] => (s, some s!"SL {id} {s.saved.len (num id)}")
  | ["TASK", key, "CONST", v] => ({ s with tasks := (num key, .const (num v)) :: s.tasks }, none)
  | ["TASK", key, "SUM", ds] => ({ s with tasks := (num key, .sum (nums ds)) :: s.tasks }, none)
  | ["TASK", key, "SEL", c, a, b] => ({ s with tasks := (num key, .sel (num c) (num a) (num b)) :: s.tasks }, none)
  | ["INPUT", key, v] => ({ s with inputs := (num key, num v) :: s.inputs, inputSet := none }, none)
  | ["INPUTS", name] => ({ s with inputSet := some (s.set name) }, none)
  | ["BUILD", key] =>
    match buildKey s.inp s.T s.fuel s.store (num key) with
    | none => (s, some s!"B {key} ! cycle")
    | some (v, σ, log) =>
      ({ s with store := σ },
        some s!"B {key} {v} ran={kindOf log .ran} hit={showNums (hitKeys log)} input={kindOf log .input} facts={σ.length}")
  | ["EVICT", n] => ({ s with store := s.store.take (num n) }, some s!"E {num n}")
  | ["SHOWN", items] => ({ s with shown := pairs items }, none)
  | ["PRESENT", items] =>
    let target : Shown := pairs items
    let ks := asSet (s.shown.map (·.1) ++ target.map (·.1))
    let ps := diff s.shown target ks
    let after := applyAll ps s.shown
    ({ s with shown := after }, some s!"D {showPatches ps}\nN {showPairs (sortPairs (normal after ks))}")
  | ["ITEM", key, register] => ({ s with items := (num key, num register) :: s.items }, none)
  | "LOOK" :: name :: opts => turn s (s.set name) (((opt "hand" opts).map pairs).getD [])
  | ["HAND", values] => turn s s.version (pairs values)
  | ["TOLOOK"] => (s, some s!"LL {showNums s.toLook}")
  | ["BEGIN", item] =>
    let j := num item
    if s.toLook.contains j then ({ s with pending := (j, (s.version, s.draft)) :: s.pending }, some s!"LB {j}")
    else (s, some s!"LB {j} ! not to look at")
  | ["END", item] =>
    let j := num item
    match endLook s j with
    | (_, .none) => (s, some s!"LE {j} ! no look in progress")
    | (_, .cycle) => (s, some s!"LE {j} ! cycle")
    | (s', .taken val log ps rs) =>
      (s', some (s!"LE {j} taken {val} ran={kindOf log .ran} hit={showNums (hitKeys log)} " ++
        s!"under={showPairs (pairSet rs)}\n{screenLines s ps s'.shown}"))
    | (s', .lapsed log) => (s', some s!"LE {j} lapsed ran={kindOf log .ran} hit={showNums (hitKeys log)}")
  | ["SETTLE"] =>
    let a := settle (2 * s.items.length + 4) { st := s }
    (a.st, some (s!"PS look={showNums a.looked} ran={showNums (asSet a.ran)} hit={showNums (asSet a.hit)} " ++
      s!"stuck={showNums (asSet a.stuck)}\n{screenLines s a.patches a.st.shown}"))
  | [] => (s, none)
  | _ => (s, some s!"? {line}")

def main (args : List String) : IO Unit := do
  match args with
  | [path] =>
    let lines ← IO.FS.lines path
    let mut s : St := {}
    for line in lines do
      if line.startsWith "#" then continue
      let (s', out) := step s line
      s := s'
      match out with
      | some text => IO.println text
      | none => pure ()
  | _ => IO.eprintln "usage: lean --run SceneOracle.lean <trace>"
