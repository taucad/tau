/-!
# What may be said of a tone

`stiff x y` is `x · K y`, what the grid's springs do, and `heavy x y` is `x · M y`, what stands against them: its mass, or
for buckling what the load presses with. A mode is a shape that both treat alike but for a number, its size. All of it is
about exact fractions and says nothing of rounding, nor of the search that finds the shapes.
-/
namespace Modes

structure Part (V : Type) where
  zero : V
  add : V → V → V
  scale : Rat → V → V
  stiff : V → V → Rat
  heavy : V → V → Rat
  stiff_symm : ∀ x y, stiff x y = stiff y x
  heavy_symm : ∀ x y, heavy x y = heavy y x
  heavy_zero : ∀ y, heavy zero y = 0
  heavy_add : ∀ x y z, heavy (add x y) z = heavy x z + heavy y z
  heavy_scale : ∀ c x z, heavy (scale c x) z = c * heavy x z

variable {V : Type} (P : Part V)

/-- Moving in this shape, every bit of the part is drawn back `size` times as hard as it is heavy. -/
def IsMode (size : Rat) (x : V) : Prop := ∀ y, P.stiff x y = size * P.heavy x y

/-! ## What the search may claim -/

/-- A size read off any shape at all is never under the lowest one. So a search that is stopped early gives a tone that is too
high, never one that is too low. -/
theorem never_under {lowest size : Rat} (h : ∀ y, lowest * P.heavy y y ≤ P.stiff y y) {x : V}
    (moves : 0 < P.heavy x x) (read : P.stiff x x = size * P.heavy x x) : lowest ≤ size := by
  have := h x
  rw [read] at this
  exact Rat.le_of_mul_le_mul_right this moves

/-- What nothing holds is drawn back by `pull` times its own mass, so that it can be solved. That adds `pull` to the size of
every mode and changes no shape, so taking it off again is exact. -/
theorem pulled_back (pull size : Rat) (x : V) :
    (∀ y, P.stiff x y + pull * P.heavy x y = size * P.heavy x y) ↔ IsMode P (size - pull) x := by
  constructor <;> intro h y <;> have := h y <;> grind

/-- Two modes of different size have no mass in common. So each answers a shake by itself. -/
theorem apart {s t : Rat} (ne : s ≠ t) {x y : V} (hx : IsMode P s x) (hy : IsMode P t y) : P.heavy x y = 0 := by
  have h1 := hx y
  have h2 := hy x
  have h3 := P.stiff_symm x y
  have h4 := P.heavy_symm x y
  have h5 : (s - t) * P.heavy x y = 0 := by grind
  rcases Rat.mul_eq_zero.mp h5 with h | h
  · exact absurd (by grind) ne
  · exact h

/-- Moving as a whole, which bends nothing, has no mass in common with any tone. So it may be taken out of every shape that is
tried, and no tone is lost by it. -/
theorem whole_apart {s : Rat} (ne : s ≠ 0) {x whole : V} (hx : IsMode P s x) (bends : ∀ y, P.stiff whole y = 0) :
    P.heavy x whole = 0 :=
  apart P ne hx (fun y => by rw [bends y]; grind)

/-- For buckling. A part that stands against `most` times its load stands against every smaller one, whichever way it
could give way. -/
theorem stands {most times : Rat} (h : ∀ y, most * P.heavy y y ≤ P.stiff y y) (bends : ∀ y, 0 ≤ P.stiff y y)
    (from_zero : 0 ≤ times) (less : times ≤ most) (y : V) : times * P.heavy y y ≤ P.stiff y y := by
  by_cases pressed : 0 ≤ P.heavy y y
  · exact Rat.le_trans (Rat.mul_le_mul_of_nonneg_right less pressed) (h y)
  · have h1 : 0 ≤ times * -P.heavy y y := Rat.mul_nonneg from_zero (by grind)
    have h2 := bends y
    grind

/-! ## Shaking -/

/-- Shapes that weigh 1 each and have nothing in common. -/
def Sorted : List V → Prop
  | [] => True
  | x :: rest => P.heavy x x = 1 ∧ (∀ y ∈ rest, P.heavy x y = 0) ∧ Sorted rest

/-- What the modes have of a movement: each shape as often as it is in it. -/
def shared (way : V) : List V → V
  | [] => P.zero
  | x :: rest => P.add (P.scale (P.heavy x way) x) (shared way rest)

/-- The mass that goes with the modes, `Modes::carried`. -/
def carried (way : V) : List V → Rat
  | [] => 0
  | x :: rest => P.heavy x way ^ 2 + carried way rest

theorem shared_apart {x : V} (way : V) : ∀ modes : List V, (∀ y ∈ modes, P.heavy x y = 0) → P.heavy x (shared P way modes) = 0
  | [], _ => by rw [shared, P.heavy_symm, P.heavy_zero]
  | y :: rest, h => by
    have h1 := h y (by simp)
    have h2 := shared_apart way rest (fun z hz => h z (by simp [hz]))
    rw [P.heavy_symm] at h1 h2
    rw [shared, P.heavy_symm, P.heavy_add, P.heavy_scale, h1, h2]; grind

theorem shared_way (way : V) : ∀ modes, P.heavy (shared P way modes) way = carried P way modes
  | [] => by rw [shared, carried, P.heavy_zero]
  | x :: rest => by rw [shared, carried, P.heavy_add, P.heavy_scale, shared_way way rest]; grind

theorem shared_self (way : V) : ∀ modes, Sorted P modes → P.heavy (shared P way modes) (shared P way modes) = carried P way modes
  | [], _ => by rw [shared, carried, P.heavy_zero]
  | x :: rest, ⟨one, others, sorted⟩ => by
    have h1 := shared_apart P way rest others
    have h2 := shared_self way rest sorted
    have h3 := P.heavy_symm (shared P way rest) x
    have split (z : V) : P.heavy (shared P way (x :: rest)) z = P.heavy x way * P.heavy x z + P.heavy (shared P way rest) z := by
      rw [shared, P.heavy_add, P.heavy_scale]
    rw [split, P.heavy_symm x (shared P way (x :: rest)), P.heavy_symm (shared P way rest) (shared P way (x :: rest)), split, split, carried]
    grind

/-- Any modes together carry at most the whole mass, so what they are said to leave out is never less than nothing. -/
theorem at_most_all (heavy_pos : ∀ x, 0 ≤ P.heavy x x) (way : V) {modes : List V} (h : Sorted P modes) :
    carried P way modes ≤ P.heavy way way := by
  let part := shared P way modes
  have h1 := heavy_pos (P.add way (P.scale (-1) part))
  have h2 : P.heavy part way = carried P way modes := shared_way P way modes
  have h3 : P.heavy part part = carried P way modes := shared_self P way modes h
  have h4 := P.heavy_symm way part
  have split (z : V) : P.heavy (P.add way (P.scale (-1) part)) z = P.heavy way z - P.heavy part z := by
    rw [P.heavy_add, P.heavy_scale]; grind
  rw [split, P.heavy_symm way (P.add _ _), P.heavy_symm part (P.add _ _), split, split] at h1
  grind

/-- `Modes::shaken`. `in_time` swings with the push and `behind` a quarter turn after it. Put into the equation of one mass on
one spring, with `stiff` its size less the square of the shaking's speed and `slow` what the damping takes, what swings in time
adds up to the push, and what does not to nothing. -/
theorem shaken {push stiff slow : Rat} (ne : stiff * stiff + slow * slow ≠ 0) :
    let in_time := push * stiff / (stiff * stiff + slow * slow)
    let behind := push * slow / (stiff * stiff + slow * slow)
    stiff * in_time + slow * behind = push ∧ stiff * behind - slow * in_time = 0 := by
  constructor <;> grind

/-! ## The load at one moment

A study of shaking looks at the worst moment as at a part at rest under a load: `study/shake.rs`. `still` is how the part
hangs when what holds it is pushed for ever, `pull` what its mass weighs then against any shape. Each tone stands for `more`
than its share of that. -/

/-- Each tone so many times on top of a movement. -/
def onTop (still : V) : List (Rat × Rat × V) → V
  | [] => still
  | (more, _, x) :: rest => P.add (P.scale more x) (onTop still rest)

/-- What its mass pulls with then: as much as it did, and for each tone its size times what is on top. -/
def pulls (pull : V → Rat) : List (Rat × Rat × V) → V → Rat
  | [], y => pull y
  | (more, size, x) :: rest, y => more * (size * P.heavy x y) + pulls pull rest y

/-- With that load and no other, the part at rest has just the shape that it swings through at this moment. So the stress of
one is the stress of the other, also of the tones that were not looked for, as far as they follow at once. -/
theorem as_a_load (stiff_add : ∀ x y z, P.stiff (P.add x y) z = P.stiff x z + P.stiff y z)
    (stiff_scale : ∀ c x z, P.stiff (P.scale c x) z = c * P.stiff x z) {pull : V → Rat} {still : V}
    (hangs : ∀ y, P.stiff still y = pull y) :
    ∀ tones : List (Rat × Rat × V), (∀ t ∈ tones, IsMode P t.2.1 t.2.2) → ∀ y, P.stiff (onTop P still tones) y = pulls P pull tones y
  | [], _, y => hangs y
  | (more, size, x) :: rest, modes, y => by
    have h1 : P.stiff x y = size * P.heavy x y := modes (more, size, x) (by simp) y
    have h2 := as_a_load stiff_add stiff_scale hangs rest (fun t ht => modes t (by simp [ht])) y
    rw [onTop, pulls, stiff_add, stiff_scale, h1, h2]

end Modes

#print axioms Modes.never_under
#print axioms Modes.pulled_back
#print axioms Modes.apart
#print axioms Modes.whole_apart
#print axioms Modes.stands
#print axioms Modes.shared_apart
#print axioms Modes.shared_way
#print axioms Modes.shared_self
#print axioms Modes.at_most_all
#print axioms Modes.shaken
#print axioms Modes.as_a_load
