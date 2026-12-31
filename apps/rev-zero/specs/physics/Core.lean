import Phys
/-!
# The core: measures, laws, elements and what a model means at one moment

Nothing here names a thing or a solver. A model is a list of elements. An element is a short list of measures of
where things are, with one law that says which efforts answer the values of those measures, their rates and their
second rates. The model means: every law is kept, and at every coordinate the efforts cancel.

The primitives of geometry are a type `G` that this file never looks into. So nothing below can depend on what they
are.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K] {G : Type}

/-- What geometry says of one primitive measure at a moment: its value, how it changes with each coordinate, and the
part of its second rate that the speeds alone make. -/
structure Seen (K : Type) where
  val : K
  row : Nat → K
  drift : K

/-- A measure: a primitive of geometry, a multiple of a measure, or the sum of two. -/
inductive Measure (K : Type) (G : Type)
  | prim (g : G)
  | times (c : K) (m : Measure K G)
  | plus (a b : Measure K G)

def Measure.val (see : G → Seen K) : Measure K G → K
  | .prim g => (see g).val
  | .times c m => c * m.val see
  | .plus a b => a.val see + b.val see

def Measure.row (see : G → Seen K) : Measure K G → Nat → K
  | .prim g => (see g).row
  | .times c m => fun i => c * m.row see i
  | .plus a b => fun i => a.row see i + b.row see i

def Measure.drift (see : G → Seen K) : Measure K G → K
  | .prim g => (see g).drift
  | .times c m => c * m.drift see
  | .plus a b => a.drift see + b.drift see

/-- How fast a measure changes when the coordinates move at `v`. -/
def Measure.rate (n : Nat) (see : G → Seen K) (v : Nat → K) (m : Measure K G) : K := sum n (fun i => m.row see i * v i)

/-- Its second rate, when the coordinates speed up by `acc`. -/
def Measure.gain (n : Nat) (see : G → Seen K) (acc : Nat → K) (m : Measure K G) : K :=
  sum n (fun i => m.row see i * acc i) + m.drift see

theorem rate_times (n : Nat) (see : G → Seen K) (v : Nat → K) (c : K) (m : Measure K G) :
    (Measure.times c m).rate n see v = c * m.rate n see v := by
  simp only [Measure.rate, Measure.row]
  rw [← sum_times]
  exact sum_same (fun i _ => by grind)

theorem rate_plus (n : Nat) (see : G → Seen K) (v : Nat → K) (a b : Measure K G) :
    (Measure.plus a b).rate n see v = a.rate n see v + b.rate n see v := by
  simp only [Measure.rate, Measure.row]
  rw [← sum_add]
  exact sum_same (fun i _ => by grind)

open Classical in
/-- The size of a number, whichever way it points. -/
noncomputable def size (x : K) : K := if 0 ≤ x then x else -x

theorem size_nonneg (x : K) : 0 ≤ size x := by
  unfold size; split <;> grind

/-- What a bound asks of one component: the value is within, at a bound nothing points through it, the effort pushes
away from a bound that is met and is nothing otherwise, and it does no work. -/
def Bounded (lo hi : Option K) (h r a e : K) : Prop :=
  (∀ x, lo = some x → x ≤ h ∧ (h = x → 0 ≤ r ∧ (r = 0 → 0 ≤ a))) ∧
  (∀ y, hi = some y → h ≤ y ∧ (h = y → r ≤ 0 ∧ (r = 0 → a ≤ 0))) ∧
  ((∀ y, hi = some y → h < y) → e ≤ 0) ∧ ((∀ x, lo = some x → x < h) → 0 ≤ e) ∧
  e * r = 0 ∧ (r = 0 → e * a = 0)

/-- A law: which efforts `e` answer the values `h` of the measures of an element, their rates `r` and their second
rates `a`. Each is a list with one number for each component.

* `responds held still answer`: the efforts are `answer h r`. At rest they are `still h`, which is the slope of the
  energy `held h` that it keeps.
* `carries m`: each effort is `m` times the second rate. It keeps energy by how fast the measures change.
* `rubs most`: any efforts that together are within `most`, against the motion, or against the motion that is about
  to begin, and as hard against it as efforts within `most` can be.
* `bounds lo hi`: each value stays at or above `lo` and at or below `hi`, where there is one.
* `passes w`: each effort is made of the rates of the other components by the table `w`. With a table that changes
  its sign when it is turned over, it does no work in all: it passes power from one measure to another.
* `gives u`: efforts from outside.
* `sets g dg ddg`: the values, their rates and their second rates are given from outside. -/
inductive Law (K : Type)
  | responds (held : (Nat → K) → K) (still : (Nat → K) → Nat → K) (answer : (Nat → K) → (Nat → K) → Nat → K)
  | carries (m : K)
  | rubs (most : K)
  | bounds (lo hi : Option K)
  | passes (w : Nat → Nat → K)
  | gives (u : Nat → K)
  | sets (g dg ddg : Nat → K)

/-- Whether the efforts `e` answer a law of `k` components. -/
def Law.admits (k : Nat) : Law K → (h r a e : Nat → K) → Prop
  | .responds _ _ answer, h, r, _, e => ∀ j, j < k → e j = answer h r j
  | .carries m, _, _, a, e => ∀ j, j < k → e j = m * a j
  | .rubs most, _, r, a, e =>
      dot k e e ≤ most * most ∧ 0 ≤ dot k e r ∧ dot k e r * dot k e r = most * most * dot k r r ∧
        ((∀ j, j < k → r j = 0) → 0 ≤ dot k e a ∧ dot k e a * dot k e a = most * most * dot k a a)
  | .bounds lo hi, h, r, a, e => ∀ j, j < k → Bounded lo hi (h j) (r j) (a j) (e j)
  | .passes w, _, r, _, e => ∀ j, j < k → e j = sum k (fun i => w j i * r i)
  | .gives u, _, _, _, e => ∀ j, j < k → e j = -u j
  | .sets g dg ddg, h, r, a, _ => ∀ j, j < k → h j = g j ∧ r j = dg j ∧ a j = ddg j

/-- When a law of `k` components is well formed: it cannot make energy. -/
def Law.Sound (k : Nat) : Law K → Prop
  | .responds held still answer =>
      (∀ x y, held x + sum k (fun j => still x j * (y j - x j)) ≤ held y) ∧
        (∀ h r, 0 ≤ sum k (fun j => (answer h r j - still h j) * r j))
  | .carries m => 0 ≤ m
  | .rubs most => 0 ≤ most
  | .bounds lo hi => ∀ x y, lo = some x → hi = some y → x ≤ y
  | .passes w => ∀ i j, i < k → j < k → w i j = -w j i
  | .gives _ => True
  | .sets _ _ _ => True

/-- A responding law with all of it a number `s` times as strong: its energy, its slope and its answer. Other laws are
left as they are. -/
def Law.scaled (s : K) : Law K → Law K
  | .responds held still answer =>
      .responds (fun x => s * held x) (fun x j => s * still x j) (fun x r j => s * answer x r j)
  | law => law

/-- Whether a law has nothing to do with the outside. -/
def Law.Closed : Law K → Prop
  | .gives _ => False
  | .sets _ _ _ => False
  | _ => True

/-- The energy a law keeps. -/
def Law.held (k : Nat) : Law K → (h r : Nat → K) → K
  | .responds held _ _, h, _ => held h
  | .carries m, _, r => m * dot k r r / 2
  | _, _, _ => 0

/-- The rate at which the energy it keeps grows. -/
def Law.keeps (k : Nat) : Law K → (h r a : Nat → K) → K
  | .responds _ still _, h, r, _ => dot k (still h) r
  | .carries m, _, r, a => m * dot k a r
  | _, _, _, _ => 0

/-- The power it turns into heat. For a law that passes it is what the law takes up in all, which is nothing when
the law is well formed. -/
def Law.loses (k : Nat) : Law K → (h r e : Nat → K) → K
  | .responds _ still answer, h, r, _ => sum k (fun j => (answer h r j - still h j) * r j)
  | .rubs _, _, r, e => dot k e r
  | .passes _, _, r, e => dot k e r
  | _, _, _, _ => 0

/-- The power it brings in from outside. -/
def Law.brings (k : Nat) : Law K → (r e : Nat → K) → K
  | .gives u, r, _ => dot k u r
  | .sets _ dg _, _, e => -dot k e dg
  | _, _, _ => 0

/-- One element of a model: `k` measures and one law. `most` is the size of effort beyond which it does not hold. The
elements of one `group` let go together and for good, when one of them would have to bear more than its `most`. An
element without a group never lets go. `back` is for a bound: the share of its speed with which a thing comes back
from it. -/
structure Element (K : Type) (G : Type) where
  id : Nat
  k : Nat
  measure : Nat → Measure K G
  law : Law K
  most : Option K := none
  group : Option Nat := none
  back : Option K := none

/-- An element of one measure. -/
def Element.one (id : Nat) (m : Measure K G) (law : Law K) : Element K G :=
  { id := id, k := 1, measure := fun _ => m, law := law }

/-- One moment: what geometry sees, how fast the coordinates move and speed up, the efforts of each element by its
`id` and component, and which groups have let go. -/
structure Moment (K : Type) (G : Type) where
  see : G → Seen K
  v : Nat → K
  acc : Nat → K
  eff : Nat → Nat → K
  gone : Nat → Bool

def Element.h (el : Element K G) (μ : Moment K G) : Nat → K := fun j => (el.measure j).val μ.see
def Element.r (n : Nat) (el : Element K G) (μ : Moment K G) : Nat → K := fun j => (el.measure j).rate n μ.see μ.v
def Element.a (n : Nat) (el : Element K G) (μ : Moment K G) : Nat → K := fun j => (el.measure j).gain n μ.see μ.acc
def Element.e (el : Element K G) (μ : Moment K G) : Nat → K := μ.eff el.id

/-- Whether the efforts are ones that the element still holds at: their size, all components together, is within its
most. -/
def Element.Bears (el : Element K G) (e : Nat → K) : Prop :=
  match el.most with
  | none => True
  | some most => dot el.k e e ≤ most * most

/-- Whether an element has let go. Only one of a group can. -/
def Element.off (el : Element K G) (μ : Moment K G) : Bool :=
  match el.group with
  | none => false
  | some g => μ.gone g

/-- An element is kept at a moment: it has let go and answers nothing, or its law is kept and it bears the efforts. -/
def Element.Kept (n : Nat) (el : Element K G) (μ : Moment K G) : Prop :=
  if el.off μ = true then ∀ j, j < el.k → el.e μ j = 0
  else el.law.admits el.k (el.h μ) (el.r n μ) (el.a n μ) (el.e μ) ∧ el.Bears (el.e μ)

/-- What one element pushes with at coordinate `i`. -/
def Element.push (el : Element K G) (μ : Moment K G) (i : Nat) : K :=
  sum el.k (fun j => (el.measure j).row μ.see i * el.e μ j)

/-- What the elements together push with at coordinate `i`. -/
def push (model : List (Element K G)) (μ : Moment K G) (i : Nat) : K := total model (fun el => el.push μ i)

/-- **What a model means at a moment.** Every element is kept, and at each of the `n` coordinates the efforts cancel. -/
def Solves (n : Nat) (model : List (Element K G)) (μ : Moment K G) : Prop :=
  (∀ el ∈ model, el.Kept n μ) ∧ (∀ i, i < n → push model μ i = 0)

/-- The power an element takes up. -/
def Element.power (n : Nat) (el : Element K G) (μ : Moment K G) : K := dot el.k (el.e μ) (el.r n μ)

/-- The energy an element keeps at a moment. One that has let go keeps none. -/
def Element.holds (n : Nat) (el : Element K G) (μ : Moment K G) : K :=
  if el.off μ = true then 0 else el.law.held el.k (el.h μ) (el.r n μ)

/-- The energy a model keeps at a moment. -/
def energy (n : Nat) (model : List (Element K G)) (μ : Moment K G) : K := total model (fun el => el.holds n μ)

/-- The accounts of one element at a moment. One that has let go has none. -/
def Element.keeps (n : Nat) (el : Element K G) (μ : Moment K G) : K :=
  if el.off μ = true then 0 else el.law.keeps el.k (el.h μ) (el.r n μ) (el.a n μ)
def Element.loses (n : Nat) (el : Element K G) (μ : Moment K G) : K :=
  if el.off μ = true then 0 else el.law.loses el.k (el.h μ) (el.r n μ) (el.e μ)
def Element.brings (n : Nat) (el : Element K G) (μ : Moment K G) : K :=
  if el.off μ = true then 0 else el.law.brings el.k (el.r n μ) (el.e μ)

/-- **What has no group never lets go,** whatever a moment says has. -/
theorem no_group_holds {n : Nat} {el : Element K G} {μ : Moment K G} (none : el.group = none) (kept : el.Kept n μ) :
    el.law.admits el.k (el.h μ) (el.r n μ) (el.a n μ) (el.e μ) := by
  simp only [Element.Kept, Element.off, none, Bool.false_eq_true, ite_false] at kept
  exact kept.1

#print axioms Phys.rate_times
#print axioms Phys.no_group_holds
#print axioms Phys.rate_plus
#print axioms Phys.size_nonneg
end Phys
