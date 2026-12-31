import Question
import Units
/-!
# What may stand together

A measure is a sum, and what is added has to count the same thing. Four of the laws have one number for all of their
components: a mass, a most, the two bounds. A size of effort is a sum of squares too. All of these mean something
only when every component counts the same. So a push and a twist are never judged in one.
-/
namespace Phys
open Lean Grind
set_option linter.unusedSectionVars false
variable {K : Type} [Number K] {G : Type}

/-- A measure as it is written. A factor says what it counts, because it often counts something: the thread of a screw is
so many metres to a radian, and without that no slide could follow a turn. -/
inductive Term (K : Type) (G : Type)
  | prim (g : G)
  | times (c : K) (counts : Dim) (m : Term K G)
  | plus (a b : Term K G)

/-- The measure that is meant. -/
def Term.plain : Term K G → Measure K G
  | .prim g => .prim g
  | .times c _ m => .times c m.plain
  | .plus a b => .plus a.plain b.plain

/-- The same measure as it is written in other units. -/
noncomputable def Term.inUnits (s : Units K) : Term K G → Measure K G
  | .prim g => .prim g
  | .times c counts m => .times (s.of counts * c) (m.inUnits s)
  | .plus a b => .plus (a.inUnits s) (b.inUnits s)

/-- What a measure counts, if all that it adds counts the same. -/
def Term.dim (of : G → Dim) : Term K G → Option Dim
  | .prim g => some (of g)
  | .times _ counts m => (m.dim of).map counts.mul
  | .plus a b => match a.dim of, b.dim of with
    | some x, some y => if x = y then some x else none
    | _, _ => none

/-- What geometry sees after a change of units: each primitive by the factor of what it counts. -/
noncomputable def seenIn (s : Units K) (of : G → Dim) (see : G → Seen K) : G → Seen K := fun g =>
  ⟨s.of (of g) * (see g).val, fun i => s.of (of g) * (see g).row i, s.of (of g) * (see g).drift⟩

/-- **A measure that counts one thing changes with the units as that thing does.** -/
theorem measure_scales (s : Units K) (of : G → Dim) (see : G → Seen K) (m : Term K G) (d : Dim)
    (fits : m.dim of = some d) : (m.inUnits s).val (seenIn s of see) = s.of d * m.plain.val see := by
  induction m generalizing d with
  | prim g => simp only [Term.dim, Option.some.injEq] at fits; subst fits; rfl
  | times c counts m ih =>
      simp only [Term.dim, Option.map_eq_some_iff] at fits
      obtain ⟨x, hx, rfl⟩ := fits
      simp only [Term.inUnits, Term.plain, Measure.val, ih x hx, of_mul]; grind
  | plus a b iha ihb =>
      simp only [Term.dim] at fits
      split at fits
      · rename_i x y hx hy
        split at fits
        · rename_i same
          cases fits; subst same
          simp only [Term.inUnits, Term.plain, Measure.val, iha _ hx, ihb _ hy]; grind
        · cases fits
      · cases fits

/-- Whether a law has one number that all of its components share. -/
def Shape.shares : Shape K G → Bool
  | .carries _ | .rubs _ | .bounds _ _ => true
  | _ => false

/-- **When a part may be read, as far as units go.** Every measure counts one thing. Where a number is shared by all
components, or there is a size of effort at which the part lets go, they all count the same. -/
structure Part.Fits (of : G → Dim) (p : Part K G) (terms : Nat → Term K G) : Prop where
  means : ∀ j, j < p.k → (terms j).plain = p.measure j
  each : ∀ j, j < p.k → (terms j).dim of ≠ none
  same : p.shape.shares = true ∨ p.most ≠ none → ∀ i j, i < p.k → j < p.k → (terms i).dim of = (terms j).dim of

/-- What the effort of a measure counts: energy over what the measure counts. -/
def Dim.effort (d : Dim) : Dim := Dim.ofEnergy.mul d.inv

/-- **Where the parts fit, "within its most" means the same in all units.** The efforts and the most change by one factor,
so what was within it stays within it. -/
theorem most_in_units (s : Units K) (of : G → Dim) (p : Part K G) (terms : Nat → Term K G)
    (fits : p.Fits of terms) (most : K) (is : p.most = some most)
    (e : Nat → K) (dims : Nat → Dim) (known : ∀ j, j < p.k → (terms j).dim of = some (dims j)) (some_ : 0 < p.k) :
    dot p.k (fun j => s.of (dims j).effort * e j) (fun j => s.of (dims j).effort * e j)
        ≤ (s.of (dims 0).effort * most) * (s.of (dims 0).effort * most) ↔ dot p.k e e ≤ most * most := by
  have same : ∀ j, j < p.k → dims j = dims 0 := fun j h => by
    have := fits.same (.inr (by rw [is]; exact fun x => nomatch x)) j 0 h some_
    rw [known j h, known 0 some_] at this
    exact Option.some.inj this
  have pos := of_pos s (dims 0).effort
  have sq : 0 < s.of (dims 0).effort * s.of (dims 0).effort := OrderedRing.mul_pos pos pos
  have left : dot p.k (fun j => s.of (dims j).effort * e j) (fun j => s.of (dims j).effort * e j)
      = (s.of (dims 0).effort * s.of (dims 0).effort) * dot p.k e e := by
    unfold dot
    rw [← sum_times]
    exact sum_same (fun j h => by simp only [same j h]; grind)
  have right : (s.of (dims 0).effort * most) * (s.of (dims 0).effort * most)
      = (s.of (dims 0).effort * s.of (dims 0).effort) * (most * most) := by grind
  rw [left, right]
  exact scale_le sq

/-- **And where they do not fit it does not.** Read a push of `a` N and a twist of `b` N·m as one size with the most 5. In
millimetres the twist is `1000 * b`. If the most stays 5, a pair that was within it is not any more, and if it becomes
5000, a pair that was beyond it is within. -/
theorem mixed_means_nothing :
    (∃ a b : Rat, a * a + b * b ≤ 5 * 5 ∧ ¬ a * a + (1000 * b) * (1000 * b) ≤ 5 * 5) ∧
    (∃ a b : Rat, ¬ a * a + b * b ≤ 5 * 5 ∧ a * a + (1000 * b) * (1000 * b) ≤ 5000 * 5000) :=
  ⟨⟨3, 4, by grind, by grind⟩, ⟨30, 0, by grind, by grind⟩⟩

#print axioms Phys.measure_scales
#print axioms Phys.most_in_units
#print axioms Phys.mixed_means_nothing
end Phys
