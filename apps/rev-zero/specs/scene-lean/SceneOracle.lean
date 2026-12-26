import SceneMachine

/-!
Oracle for the scene machine: replays a trace and prints what the model decides, one line per query. The Rust
core will be run on the same traces and must print the same lines (the conformance harness planned for the build).

Lists are comma separated; `-` is the empty list or an absent value.

History
- `T <name>`                                   start a case with an empty world; prints `T <name>`
- `C <id> <depth> <actor> <step> <parents> <k=v,…> [reads=<keys>] [view=<n>]`   declare a change, with the
                                               registers it was worked out from and the view it landed in
- `M <id> <depth> <actor> <step> <parents> <target:len,…> [view=<n>]`   declare a mark (one press of Undo or Redo)
- `SET <name> <ids>`                           name a set of events
- `VALID <set>`                                `OK 0|1`
- `VALUE <set> <key>`                          `V <key> <value|->`
- `READ <set> <key>`                           `G <key> <value>` what the register reads as (0 when unset)
- `VISIBLE <set> <id>`                         `S <id> 0|1`
- `UNDOLEN <set> <id>`                         `L <id> <n>`
- `WINNER <set> <key>`                         `W <key> <id|->`
- `HEADS <set>`                                `H <ids>`
- `TIPS <set> <key>`                           `P <ids>`
- `ANC <a> <b>`                                `A 0|1`
- `UNDO <set> <actor|*>`                       `U <target:len,…>` the mark the Undo button makes
- `REDO <set> <actor|*>`                       `R <target:len,…>` the mark the Redo button makes
- `RESTORE <set> <version>`                    `X <k=v,…>` the writes of the change that goes back to that version
- `ADOPT <target> <alternative> <start>`       `Y <k=v,…> conflicts=<keys> reads=<keys>` the writes that take the
                                               alternative in, the registers that stop it when it is taken in with
                                               care, and the reads the one change keeps: what the alternative's
                                               events since its start were worked out from
- `DECIDE <set> <k=v,…> <allowed> <closed>`    `Q lands|not-allowed|closed|out-of-date <keys>` the answer to a
                                               proposal that read each register `k` as the value `v`
- `TOUCHED <set> <base>`                       `K <keys>` the registers touched by the events beyond `base`, which
                                               every answer carries
- `VIEW <name> <held> <start> <n>`             name the version of view `n` on a device that holds the events
                                               `held`, where the view started from `start`; prints `I <ids>`

Builder
- `TASK <key> CONST <v>` | `TASK <key> SUM <keys>` | `TASK <key> SEL <c> <a> <b>` (reads `c`, then `a` if even else `b`)
- `INPUT <key> <value>`                        set one input
- `INPUTS <set>`                               inputs are the registers of that set (`inpOf`)
- `BUILD <key>`                                `B <key> <value> ran=<keys> hit=<keys> input=<keys> facts=<n>`
- `EVICT <n>`                                  keep the newest `n` facts; prints `E <n>`

Screen
- `SHOWN <k=v,…>`                              set what is on screen
- `PRESENT <k=v,…>`                            `D <+k=v|-k,…>` the patches, then `N <k=v,…>` the screen after them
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

def St.U (s : St) : Id → Event := fun i =>
  match s.events.lookup i with
  | some e => e
  | none => { parents := [], depth := 0, origin := ⟨0, 0⟩, body := .change [] }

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

def scopeOf (t : String) : Origin → Bool := if t == "*" then fun _ => true else fun o => o.actor == num t

def bit (b : Bool) : String := if b then "1" else "0"

def sortPairs (l : List (Nat × Nat)) : List (Nat × Nat) := l.mergeSort (fun a b => decide (a.1 ≤ b.1))

def normal (s : Shown) (ks : List Nat) : List (Nat × Nat) :=
  ks.filterMap (fun k => (get s k).map (fun v => (k, v)))

def showPatch : Patch → String
  | .set k v => s!"+{k}={v}"
  | .remove k => s!"-{k}"

/-- The value of a trailing `name=value` token, if it is there. -/
def opt (name : String) (opts : List String) : Option String :=
  opts.findSome? (fun t => match t.splitOn "=" with
    | [n, v] => if n == name then some v else none
    | _ => none)

def mkEvent (parents depth actor st : String) (body : Body) (opts : List String) : Event :=
  { parents := nums parents, depth := num depth, origin := ⟨num actor, num st⟩, body := body,
    view := ((opt "view" opts).map num).getD 0, reads := ((opt "reads" opts).map nums).getD [] }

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
  | ["HEADS", name] => (s, some s!"H {showNums (sorted (dedup (heads s.U (s.set name))))}")
  | ["TIPS", name, key] => (s, some s!"P {showNums (sorted (dedup (tips s.U (s.set name) (num key))))}")
  | ["ANC", a, b] => (s, some s!"A {bit (ancB s.U (s.U (num b)).depth (num a) (num b))}")
  | ["UNDO", name, scope] =>
    (s, some s!"U {showMarks s (s.set name) (undoTargets s.U (s.set name) (scopeOf scope))}")
  | ["REDO", name, scope] =>
    (s, some s!"R {showMarks s (s.set name) (redoTargets s.U (s.set name) (scopeOf scope))}")
  | ["READ", name, key] => (s, some s!"G {key} {read s.U (s.set name) (num key)}")
  | ["RESTORE", name, version] =>
    let S := s.set name
    let V := s.set version
    let ks := sorted (dedup (keysOf s.U S ++ keysOf s.U V))
    (s, some s!"X {showPairs (restoreWrites s.U S V ks)}")
  | ["ADOPT", target, alt, start] =>
    let M := s.set target
    let A := s.set alt
    let F := s.set start
    let ks := sorted (dedup (keysOf s.U M ++ keysOf s.U A ++ keysOf s.U F))
    let rs := sorted (dedup (readsSince s.U A F))
    let stops := sorted (dedup (adoptConflicts s.U M A F ks rs))
    (s, some s!"Y {showPairs (adoptWrites s.U M A F ks)} conflicts={showNums stops} reads={showNums rs}")
  | ["DECIDE", name, reads, allowed, closed] =>
    let answer :=
      match verdict (read s.U) (allowed == "1") (closed == "1") (s.set name) (pairs reads) with
      | .lands => "lands"
      | .notAllowed => "not-allowed"
      | .closed => "closed"
      | .outOfDate changed => s!"out-of-date {showNums (sorted (dedup changed))}"
    (s, some s!"Q {answer}")
  | ["TOUCHED", name, base] =>
    (s, some s!"K {showNums (sorted (dedup (touchedSince s.U (s.set name) (s.set base))))}")
  | ["VIEW", name, held, start, v] =>
    let V := sorted (dedup (viewVersion s.U (s.set held) (s.set start) (num v)))
    ({ s with sets := (name, V) :: s.sets }, some s!"I {showNums V}")
  | ["TASK", key, "CONST", v] => ({ s with tasks := (num key, .const (num v)) :: s.tasks }, none)
  | ["TASK", key, "SUM", ds] => ({ s with tasks := (num key, .sum (nums ds)) :: s.tasks }, none)
  | ["TASK", key, "SEL", c, a, b] => ({ s with tasks := (num key, .sel (num c) (num a) (num b)) :: s.tasks }, none)
  | ["INPUT", key, v] => ({ s with inputs := (num key, num v) :: s.inputs, inputSet := none }, none)
  | ["INPUTS", name] => ({ s with inputSet := some (s.set name) }, none)
  | ["BUILD", key] =>
    match buildKey s.inp s.T 64 s.store (num key) with
    | none => (s, some s!"B {key} ! out of fuel")
    | some (v, σ, log) =>
      let of (kind : Kind) := showNums (sorted ((log.filter (fun e => e.2 == kind)).map (·.1)))
      ({ s with store := σ },
        some s!"B {key} {v} ran={of .ran} hit={of .hit} input={of .input} facts={σ.length}")
  | ["EVICT", n] => ({ s with store := s.store.take (num n) }, some s!"E {num n}")
  | ["SHOWN", items] => ({ s with shown := pairs items }, none)
  | ["PRESENT", items] =>
    let target : Shown := pairs items
    let ks := sorted (dedup (s.shown.map (·.1) ++ target.map (·.1)))
    let ps := diff s.shown target ks
    let after := applyAll ps s.shown
    let shownPatches := if ps.isEmpty then "-" else ",".intercalate (ps.map showPatch)
    ({ s with shown := after }, some s!"D {shownPatches}\nN {showPairs (sortPairs (normal after ks))}")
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
