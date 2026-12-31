import Solver
/-!
# What is asked of a model

A question changes nothing in the model. It says where things start, for how long, what is free to choose and what is
to be told. A trial and a study are the same model with different questions.
-/
namespace Phys
open Lean Grind
set_option linter.unusedSectionVars false
variable {K : Type} [Number K] {G : Type}

/-- What a coordinate counts. Most say how something is now: a place, a temperature. Some add up what has passed: the
coordinate of a point of a circuit is its voltage added up over time, and that of a point of a flow is how far the
matter there has moved. A steady current or a steady flow keeps such a coordinate changing. -/
inductive Counts
  | now
  | passed
deriving DecidableEq

/-- Where a question starts: what some measures are at first, and how fast some change. The rest is wherever the model
puts it. -/
structure First (K : Type) (G : Type) where
  values : List (Measure K G × K)
  rates : List (Measure K G × K)

/-- One number that may be chosen, between two others. -/
structure Free (K : Type) where
  least : K
  greatest : K

/-- Something that must not be more than so much. -/
structure Limit (K : Type) (G : Type) where
  of : Signal K G
  most : K

/-- What is asked. `settles`: where the model comes to rest or to a steady flow, near where it starts. `over`: how it goes for so long.
`ways`: the first so many ways in which it swings about where it settles, or, when it `gives` way, the first so many
multiples of what acts on it under which it does. `best`: which values of the free numbers make one signal the least where
the model settles, while others stay within their limits. -/
inductive Asks (K : Type) (G : Type)
  | settles (first : First K G)
  | over (first : First K G) (time : K)
  | ways (count : Nat) (gives : Bool)
  | best (free : List (Free K)) (least : Signal K G) (within : List (Limit K G))

/-- Which of the four a question is. -/
inductive Asked
  | steady
  | overTime
  | ways
  | best
deriving DecidableEq

def Asks.which : Asks K G → Asked
  | .settles _ => .steady
  | .over _ _ => .overTime
  | .ways _ _ => .ways
  | .best _ _ _ => .best

/-- A question, and the signals that it wants to be told. -/
structure Question (K : Type) (G : Type) where
  asks : Asks K G
  tell : List (Signal K G)

/-- Whether a question makes sense by itself: a time is above nought, something is counted, and no number is free in a
range that is empty. -/
def Asks.Sound : Asks K G → Prop
  | .settles _ => True
  | .over _ time => 0 < time
  | .ways count _ => 0 < count
  | .best free _ _ => free ≠ [] ∧ ∀ f ∈ free, f.least ≤ f.greatest

/-- What a question names of the model by its number has to be there, as for the model itself. -/
def Question.Known (q : Question K G) (parts : List (Part K G)) : Prop :=
  let more := match q.asks with
    | .best _ least within => least :: within.map Limit.of
    | _ => []
  ∀ s ∈ q.tell ++ more, ∀ r ∈ s.reads, ∃ p ∈ parts, p.id = r.1 ∧ r.2 < p.k

/-- A moment is where a question starts. -/
def First.At (n : Nat) (first : First K G) (μ : Moment K G) : Prop :=
  (∀ x ∈ first.values, x.1.val μ.see = x.2) ∧ (∀ x ∈ first.rates, x.1.rate n μ.see μ.v = x.2)

/-- **When a model is settled.** It holds. Nothing speeds up. What says how something is now does not change, and what
adds up may go on at its pace. No element is taking up energy or giving any back that it had kept. -/
def Settled (n : Nat) (counts : Nat → Counts) (parts : List (Part K G)) (o : Outside K) (μ : Moment K G) : Prop :=
  Holds n parts o μ ∧ (∀ i, i < n → μ.acc i = 0) ∧ (∀ i, i < n → counts i = .now → μ.v i = 0) ∧
    ∀ el ∈ present n parts o μ, el.keeps n μ = 0

/-- **Settled is not still, but it pays its way.** What comes in at a settled moment is all lost. -/
theorem settled_pays {n : Nat} {counts : Nat → Counts} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G}
    (s : Settled n counts parts o μ) :
    total (present n parts o μ) (fun el => el.brings n μ) = total (present n parts o μ) (fun el => el.loses n μ) := by
  have b := holds_balance s.1
  have none : total (present n parts o μ) (fun el => el.keeps n μ) = 0 := by
    rw [total_same s.2.2.2, total_none]
  grind

/-- A rate where nothing moves is nought. -/
theorem rate_still {n : Nat} {see : G → Seen K} {v : Nat → K} (still : ∀ i, i < n → v i = 0) (m : Measure K G) :
    m.rate n see v = 0 := sum_zero (fun i h => by rw [still i h]; grind)

/-- **Where every coordinate says how something is now, settled is at rest:** a model that holds with nothing moving
and nothing about to move is settled. No account has to be looked at. -/
theorem rest_is_settled {n : Nat} {counts : Nat → Counts} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G}
    (h : Holds n parts o μ) (still : ∀ i, i < n → μ.v i = 0) (stays : ∀ i, i < n → μ.acc i = 0) :
    Settled n counts parts o μ := by
  refine ⟨h, stays, fun i hi _ => still i hi, fun el _ => ?_⟩
  have r : ∀ j, el.r n μ j = 0 := fun j => rate_still still _
  unfold Element.keeps
  split
  · rfl
  · cases el.law <;> simp only [Law.keeps] <;>
      first
        | rfl
        | (unfold dot; rw [sum_zero (fun j _ => by rw [r j]; grind)]; try grind)

/-- **And nothing moves in such a model when it is settled.** -/
theorem settled_is_rest {n : Nat} {counts : Nat → Counts} {parts : List (Part K G)} {o : Outside K} {μ : Moment K G}
    (s : Settled n counts parts o μ) (all : ∀ i, i < n → counts i = .now) (m : Measure K G) : m.rate n μ.see μ.v = 0 :=
  rate_still (fun i h => s.2.2.1 i h (all i h)) m

/-- How a model goes: a moment and what comes from outside, for each time. -/
structure History (K : Type) (G : Type) where
  at_ : K → Moment K G
  outside : K → Outside K

/-- **What an answer to "how does it go" is:** it starts where the question says, the time is the time, and the model
holds at every moment but those at which something lands or lets go, which it names. What happens at those is said in
`Events.lean`. That the rates are the rates of the values is a matter of the real numbers (`mathlib/RealEnergy.lean`). -/
structure Answers (n : Nat) (parts : List (Part K G)) (first : First K G) (time : K) (c : History K G) (events : List K) :
    Prop where
  starts : first.At n (c.at_ 0)
  clock : ∀ t, (c.outside t).time = t
  holds : ∀ t, 0 ≤ t → t ≤ time → t ∉ events → Holds n parts (c.outside t) (c.at_ t)

/-- **How long is asked changes nothing in how it goes.** -/
theorem goes_shorter {n : Nat} {parts : List (Part K G)} {first : First K G} {long short : K} {c : History K G}
    {events : List K} (g : Answers n parts first long c events) (le : short ≤ long) : Answers n parts first short c events :=
  ⟨g.starts, g.clock, fun t a b e => g.holds t a (by grind) e⟩

/-- What is allowed in the choice of the free numbers: each is within its range. -/
def Allowed (free : List (Free K)) (x : Nat → K) : Prop :=
  ∀ i, (h : i < free.length) → free[i].least ≤ x i ∧ x i ≤ free[i].greatest

/-- **What the best is.** `parts x` is the model with the free numbers `x`. The choice is allowed, the model settles
with it within every limit, and no other such choice has less. -/
def Best (n : Nat) (counts : Nat → Counts) (parts : (Nat → K) → List (Part K G)) (o : Outside K) (free : List (Free K))
    (least : Signal K G) (within : List (Limit K G)) (x : Nat → K) (μ : Moment K G) : Prop :=
  let fits := fun y ν => Allowed free y ∧ Settled n counts (parts y) o ν ∧ ∀ l ∈ within, l.of.now n ν o ≤ l.most
  fits x μ ∧ ∀ y ν, fits y ν → least.now n μ o ≤ least.now n ν o

/-- **Two best answers may differ, but not in how good they are.** -/
theorem best_is_one {n : Nat} {counts : Nat → Counts} {parts : (Nat → K) → List (Part K G)} {o : Outside K}
    {free : List (Free K)} {least : Signal K G} {within : List (Limit K G)} {x y : Nat → K} {μ ν : Moment K G}
    (a : Best n counts parts o free least within x μ) (b : Best n counts parts o free least within y ν) :
    least.now n μ o = least.now n ν o := by
  have := a.2 y ν b.1
  have := b.2 x μ a.1
  grind

/-- What a solver may say of a question: that it does not take it, or which parts of the model it does not take. -/
inductive No (K : Type) (G : Type)
  | question
  | parts (left : List (Part K G))

/-- Asking a solver. It gets the model and the question as they were written, or nothing. -/
def ask (s : Solver K G) (takes : Question K G → Bool) (q : Question K G) (model : List (Part K G)) :
    Except (No K G) (Question K G × List (Part K G)) :=
  if takes q then
    match hand s model with
    | .ok given => .ok (q, given)
    | .error left => .error (.parts left)
  else .error .question

/-- **What a solver is asked is what was asked, of the model that was written.** -/
theorem asked_is_all {s : Solver K G} {takes : Question K G → Bool} {q got : Question K G} {model given : List (Part K G)}
    (h : ask s takes q model = .ok (got, given)) : got = q ∧ given = model := by
  unfold ask at h
  split at h
  · split at h
    · rename_i all is
      cases h
      exact ⟨rfl, given_is_all is⟩
    · cases h
  · cases h

#print axioms Phys.settled_pays
#print axioms Phys.rate_still
#print axioms Phys.rest_is_settled
#print axioms Phys.settled_is_rest
#print axioms Phys.goes_shorter
#print axioms Phys.best_is_one
#print axioms Phys.asked_is_all
end Phys
