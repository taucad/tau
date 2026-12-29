import Rules
import Space
/-! From a claim about a formula to a fact about whatever stands for it, such as its mesh. Core Lean only. -/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast Semiring.natCast
variable {K : Type} [Number K]

/-- Proved solid, so solid in the mesh but for a layer of `e` at the rim of the region. -/
theorem solid_carries (w : Box) (t : Tree) (a : E) (h : (Claim.solid a).check w t = true) (s : Nat → K) {M : V K → Prop} {e : K}
    (m : Represents M (a.space s) e) (v : V K) (b : ∀ u, dist v u ≤ e*e → w.has (glue u s)) : M v :=
  m.within.2 v fun u l => claim_sound w t _ h _ (b u l)
theorem empty_carries (w : Box) (t : Tree) (a : E) (h : (Claim.empty a).check w t = true) (s : Nat → K) {M : V K → Prop} {e : K}
    (m : Represents M (a.space s) e) (v : V K) (b : ∀ u, dist v u ≤ e*e → w.has (glue u s)) : ¬ M v := fun hv => by
  obtain ⟨u, a, l⟩ := m.filled v hv; exact claim_sound w t _ h _ (b u l) a
/-- A gap proved between two formulas is there between their meshes, less what each may be off. -/
theorem clear_carries (w : Box) (t : Tree) (a b : E) (g : Nat) (h : (Claim.clear a b g).check w t = true) (s : Nat → K)
    (ha : ∀ v, a.space s v → w.has (glue v s)) (hb : ∀ v, b.space s v → w.has (glue v s)) {M N : V K → Prop} {e f d : K}
    (m : Represents M (a.space s) e) (n : Represents N (b.space s) f) (hd : 0 ≤ d) (l : d + e + f = ((g : Int) : K)) : Apart d M N := by
  refine m.apart n hd fun v u hv hu => ?_
  have := claim_sound w t _ h _ _ (ha v hv) (hb u hu) (fun i hi => ?_) hv hu
  · rw [dist_glue] at this; rw [l]; exact this
  · match i with
    | 0 | 1 | 2 => simp at hi
    | i + 3 => rfl
end Geo

#print axioms Geo.solid_carries
#print axioms Geo.empty_carries
#print axioms Geo.clear_carries
