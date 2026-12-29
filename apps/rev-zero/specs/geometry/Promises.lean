import Steps
/-!
What can be promised about a model that is a formula, and why a promise that passes the check is kept.

A promise names a region: a box, a rod, a tube or a ball, whose numbers may follow the model's sliders. It says that the
region is free of material, that it is full of it, or that the whole model lies inside it. It is about every position of the
sliders it is checked for. `F` is the language of the model, `Region` that of the person.
-/
namespace Geo
open Lean Grind
attribute [local instance] Ring.intCast
variable {K : Type}

/-- Along an axis: 0, 1 or 2. The others follow in order. -/
def across1 (d : Nat) : Nat := if d = 0 then 1 else 0
def across2 (d : Nat) : Nat := if d = 2 then 1 else 2

inductive Region
  | box (x0 x1 y0 y1 z0 z1 : F)
  /-- Round: along `d`, about the line through `u`, `v`, with radius `r`, from `lo` to `hi`. -/
  | rod (d : Nat) (u v r lo hi : F)
  /-- A rod with a rod taken out of it: the wall around a hole. -/
  | tube (d : Nat) (u v r s lo hi : F)
  | ball (x y z r : F)
deriving Repr

def layer (i : Nat) (lo hi : F) : F := .max (F.less lo (.ax i)) (F.less (.ax i) hi)
/-- The distance to a line, as `norm` in a model's text gives it. -/
def spread (i j : Nat) (u v : F) : F := .sqrt (.add (.mul (F.less (.ax i) u) (F.less (.ax i) u)) (.mul (F.less (.ax j) v) (F.less (.ax j) v)))
/-- Below zero inside the region. -/
def Region.form : Region → F
  | .box x0 x1 y0 y1 z0 z1 => .max (.max (layer 0 x0 x1) (layer 1 y0 y1)) (layer 2 z0 z1)
  | .rod d u v r lo hi => .max (F.less (spread (across1 d) (across2 d) u v) r) (layer d lo hi)
  | .tube d u v r s lo hi =>
    .max (.max (F.less (spread (across1 d) (across2 d) u v) r) (F.less s (spread (across1 d) (across2 d) u v))) (layer d lo hi)
  | .ball x y z r => F.less (.sqrt (.add (.add (.mul (F.less (.ax 0) x) (F.less (.ax 0) x)) (.mul (F.less (.ax 1) y) (F.less (.ax 1) y)))
      (.mul (F.less (.ax 2) z) (F.less (.ax 2) z)))) r

/-- `hi` is above `lo` at every position of the sliders. Both may follow the same slider, so what they share cancels. -/
def above (w : Box) (lo hi : F) : Bool :=
  let gap := F.less hi lo
  match gap.range w, (gap.norm false).range w with
  | some a, some b => 0 < a.lo || 0 < b.lo
  | some a, none => 0 < a.lo
  | none, _ => false
/-- From the least that `lo` can be to the most that `hi` can be. It fails when `hi` might not be above `lo`: such a region
would hold nothing, and everything is true of nothing. -/
def fromTo (w : Box) (lo hi : F) : Option I :=
  (lo.range w).bind fun a => (hi.range w).bind fun b => if above w lo hi then some ⟨a.lo, b.hi⟩ else none
def about (w : Box) (c r : F) : Option I :=
  (c.range w).bind fun a => (r.range w).bind fun b => if 0 < b.lo then some ⟨a.lo - b.hi, a.hi + b.hi⟩ else none
def three (d : Nat) (l u v : I) : List I := if d = 0 then [l, u, v] else if d = 1 then [u, l, v] else [u, v, l]
/-- A box around the region, for every position of the sliders. -/
def Region.around (w : Box) : Region → Option (List I)
  | .box x0 x1 y0 y1 z0 z1 =>
    (fromTo w x0 x1).bind fun a => (fromTo w y0 y1).bind fun b => (fromTo w z0 z1).map fun c => [a, b, c]
  | .rod d u v r lo hi =>
    (fromTo w lo hi).bind fun a => (about w u r).bind fun b => (about w v r).map fun c => three d a b c
  | .tube d u v r s lo hi =>
    (fromTo w s r).bind fun _ => (fromTo w lo hi).bind fun a => (about w u r).bind fun b => (about w v r).map fun c => three d a b c
  | .ball x y z r => (about w x r).bind fun a => (about w y r).bind fun b => (about w z r).map fun c => [a, b, c]

/-- A model: a formula, and the box it is cut off at. -/
structure Model where
  field : F
  x0 : F
  x1 : F
  y0 : F
  y1 : F
  z0 : F
  z1 : F
def Model.edge (m : Model) : Region := .box m.x0 m.x1 m.y0 m.y1 m.z0 m.z1
/-- What the model fills, its skin included. -/
def Model.full [Curves K] (m : Model) (p : Nat → K) : Prop := m.edge.form.eval p ≤ 0 ∧ m.field.ok p ∧ m.field.eval p ≤ 0
/-- The same without the skin. -/
def Model.deep [Curves K] (m : Model) (p : Nat → K) : Prop := m.edge.form.eval p < 0 ∧ m.field.ok p ∧ m.field.eval p < 0

inductive Kind | free | solid | within
deriving Repr, DecidableEq

/-- No promise is about more than a kilometre from the origin. -/
def reach : Int := 4503599627370496
/-- All of space, and the sliders where they may be. -/
def world (sliders : Box) : Box := #[⟨-reach, reach⟩, ⟨-reach, reach⟩, ⟨-reach, reach⟩] ++ sliders

/-- **What a promise says.** Skins may touch: a rod of 5 mm goes through a hole of 5 mm. -/
def Kind.means [Curves K] (k : Kind) (m : Model) (r : Region) (sliders : Box) : Prop :=
  ∀ p : Nat → K, (world sliders).holds p →
    match k with
    | .free => r.form.eval p < 0 → ¬ m.deep p
    | .solid => r.form.eval p < 0 → m.full p
    | .within => m.deep p → r.form.eval p ≤ 0

/-- At most zero just where one of the two is. The sum adds nothing, but in it equal parts cancel. -/
def orElse (a b : F) : F := .min (.min a b) (.add a b)
def orElseParts (a b : F) : T :=
  let x := a.norm true; let y := b.norm true
  if x.size * y.size ≤ mostPieces then x.orElse y else (orElse a b).alone
/-- The part of the first box that is in the second. -/
def meetAll (a b : List I) : List I := List.zipWith (fun i j => ⟨Max.max i.lo j.lo, Min.min i.hi j.hi⟩) a b
/-- No point is in it: one side ends before it begins. -/
def hollow (l : List I) : Bool := l.any fun i => i.hi < i.lo
def Kind.check (k : Kind) (m : Model) (r : Region) (sliders : Box) (s t : Tree) : Bool :=
  let w := world sliders
  match r.around w, m.edge.around w with
  | some a, some b =>
    let inside := F.neg r.form; let edge := m.edge.form; let outside := F.neg (.max edge m.field)
    match k with
    | .free =>  hollow (meetAll a b) || covers (orElse inside outside) (orElseParts inside outside) t ((meetAll a b).toArray ++ sliders)
    | .solid =>
      covers (orElse inside edge) (orElseParts inside edge) s (a.toArray ++ sliders) &&
      covers (orElse inside m.field) (orElseParts inside m.field) t (a.toArray ++ sliders)
    | .within =>
      covers (orElse r.form edge.neg) (orElseParts r.form edge.neg) s (b.toArray ++ sliders) ||
      covers (orElse r.form outside) (orElseParts r.form outside) t (b.toArray ++ sliders)
  | _, _ => false

section
variable [Curves K]
theorem orElse_eval (p : Nat → K) (a b : F) (h : (orElse a b).eval p ≤ 0) : a.eval p ≤ 0 ∨ b.eval p ≤ 0 := by
  simp only [orElse, F.eval, lesser_at_most] at h; grind
theorem parts_same (a b : F) (p : Nat → K) : (orElseParts a b).eval p = (orElse a b).eval p := by
  unfold orElseParts; simp only; split
  · rw [orElse_same, taken_eval, taken_eval]; rfl
  · exact alone_eval p _
theorem layer_eval (p : Nat → K) (i : Nat) (lo hi : F) : (layer i lo hi).eval p < 0 ↔ lo.eval p < p i ∧ p i < hi.eval p := by
  simp only [layer, F.eval, greater_lt, less_means]; grind
theorem spread_square (p : Nat → K) (i j : Nat) (u v : F) : 0 ≤ (spread i j u v).eval p ∧
    (spread i j u v).eval p * (spread i j u v).eval p = (p i - u.eval p) * (p i - u.eval p) + (p j - v.eval p) * (p j - v.eval p) := by
  simp only [spread, F.eval, less_means]
  exact ⟨Number.sqrt_nonneg _, Number.sqrt_sq _ (by have := square_nonneg (p i - u.eval p); have := square_nonneg (p j - v.eval p); grind)⟩
theorem side_of {d r a : K} (r0 : 0 < r) (h : a * a ≤ d) (g : d ≤ r * r) : -r ≤ a ∧ a ≤ r := by
  constructor
  · have := le_of_sq_le (a := -a) (b := r) (by grind) (by grind); grind
  · exact le_of_sq_le (by grind) (by grind)
theorem below_of {r : I} {x : K} (h : r.holds x) (q : 0 < r.lo) : 0 < x := by
  have := cast_pos (K := K) q
  by_cases c : 0 < x
  · exact c
  · have := times_le (show 0 ≤ (one : K) by have := one_cast_pos (K := K); grind) (show x ≤ 0 by grind); have := h.1; grind
/-- Where `above` says yes, there is something between the two at every position. -/
theorem above_means {w : Box} {lo hi : F} (h : above w lo hi = true) (p : Nat → K) (g : w.holds p) : lo.eval p < hi.eval p := by
  have : 0 < (F.less hi lo).eval p := by
    unfold above at h; simp only at h; split at h
    · rename_i a b da db; simp only [Bool.or_eq_true, decide_eq_true_eq] at h
      rcases h with h | h
      · exact below_of (F.range_holds _ w p g a da).2 h
      · have := T.range_holds _ w p g b db; rw [taken_eval] at this; exact below_of this h
    · rename_i a da _; exact below_of (F.range_holds _ w p g a da).2 (of_decide_eq_true h)
    · cases h
  rw [less_means] at this; grind
theorem fromTo_holds {w : Box} {lo hi : F} {i : I} (d : fromTo w lo hi = some i) (p : Nat → K) (h : w.holds p) {x : K}
    (a : lo.eval p < x) (b : x < hi.eval p) : i.holds x := by
  simp only [fromTo, Option.bind_eq_some_iff] at d
  obtain ⟨u, du, v, dv, d⟩ := d; split at d <;> cases d
  have s := one_cast_pos (K := K)
  have l := (lo.range_holds w p h u du).2.1; have m := (hi.range_holds w p h v dv).2.2
  have := times_le (show 0 ≤ (one : K) by grind) (show lo.eval p ≤ x by grind)
  have := times_le (show 0 ≤ (one : K) by grind) (show x ≤ hi.eval p by grind)
  constructor <;> simp only <;> grind
theorem about_holds {w : Box} {c r : F} {i : I} (d : about w c r = some i) (p : Nat → K) (h : w.holds p) {x : K}
    (a : 0 < r.eval p → -r.eval p ≤ x - c.eval p ∧ x - c.eval p ≤ r.eval p) : i.holds x := by
  simp only [about, Option.bind_eq_some_iff] at d
  obtain ⟨u, du, v, dv, d⟩ := d; split at d <;> cases d
  rename_i q
  have s := one_cast_pos (K := K)
  have l := (c.range_holds w p h u du).2; have m := (r.range_holds w p h v dv).2
  have a := a (below_of m q)
  have := times_le (show 0 ≤ (one : K) by grind) a.1; have := times_le (show 0 ≤ (one : K) by grind) a.2
  have := l.1; have := l.2; have := m.2
  constructor <;> simp only [cast_sub, cast_add] <;> grind
/-- The three sides of space hold the point. -/
def Around (l : List I) (p : Nat → K) : Prop := ∃ a b c, l = [a, b, c] ∧ a.holds (p 0) ∧ b.holds (p 1) ∧ c.holds (p 2)
theorem three_around {d : Nat} {l u v : I} {p : Nat → K} (hd : l.holds (p d)) (d3 : d < 3) (hu : u.holds (p (across1 d))) (hv : v.holds (p (across2 d))) :
    Around (three d l u v) p := by
  have : d = 0 ∨ d = 1 ∨ d = 2 := by omega
  rcases this with rfl | rfl | rfl
  · exact ⟨_, _, _, rfl, hd, hu, hv⟩
  · exact ⟨_, _, _, rfl, hu, hd, hv⟩
  · exact ⟨_, _, _, rfl, hu, hv, hd⟩
/-- Axis 0, 1 or 2 is what a person can name. -/
def Region.sane : Region → Prop
  | .rod d .. | .tube d .. => d < 3
  | _ => True
theorem around_holds {r : Region} (z : r.sane) {w : Box} {l : List I} (d : r.around w = some l) (p : Nat → K) (h : w.holds p)
    (q : r.form.eval p < 0) : Around l p := by
  cases r with
  | box x0 x1 y0 y1 z0 z1 =>
    simp only [Region.around, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨a, da, b, db, c, dc, d⟩ := d; subst d
    simp only [Region.form, F.eval, greater_lt] at q
    have q0 := (layer_eval p 0 x0 x1).1 q.1.1; have q1 := (layer_eval p 1 y0 y1).1 q.1.2; have q2 := (layer_eval p 2 z0 z1).1 q.2
    exact ⟨_, _, _, rfl, fromTo_holds da p h q0.1 q0.2, fromTo_holds db p h q1.1 q1.2, fromTo_holds dc p h q2.1 q2.2⟩
  | rod d u v r lo hi =>
    simp only [Region.around, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨a, da, b, db, c, dc, d⟩ := d; subst d
    simp only [Region.form, F.eval, greater_lt, less_means] at q
    have q0 := (layer_eval p d lo hi).1 q.2; have s := spread_square p (across1 d) (across2 d) u v
    have t := sq_le s.1 (show (spread (across1 d) (across2 d) u v).eval p ≤ r.eval p by grind)
    have n1 := square_nonneg (p (across1 d) - u.eval p); have n2 := square_nonneg (p (across2 d) - v.eval p)
    exact three_around (fromTo_holds da p h q0.1 q0.2) z
      (about_holds db p h fun r0 => side_of r0 (show _ ≤ (spread (across1 d) (across2 d) u v).eval p * (spread (across1 d) (across2 d) u v).eval p by grind) t)
      (about_holds dc p h fun r0 => side_of r0 (show _ ≤ (spread (across1 d) (across2 d) u v).eval p * (spread (across1 d) (across2 d) u v).eval p by grind) t)
  | tube d u v r s' lo hi =>
    simp only [Region.around, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨_, _, a, da, b, db, c, dc, d⟩ := d; subst d
    simp only [Region.form, F.eval, greater_lt, less_means] at q
    have q0 := (layer_eval p d lo hi).1 q.2; have s := spread_square p (across1 d) (across2 d) u v
    have t := sq_le s.1 (show (spread (across1 d) (across2 d) u v).eval p ≤ r.eval p by grind)
    have n1 := square_nonneg (p (across1 d) - u.eval p); have n2 := square_nonneg (p (across2 d) - v.eval p)
    exact three_around (fromTo_holds da p h q0.1 q0.2) z
      (about_holds db p h fun r0 => side_of r0 (show _ ≤ (spread (across1 d) (across2 d) u v).eval p * (spread (across1 d) (across2 d) u v).eval p by grind) t)
      (about_holds dc p h fun r0 => side_of r0 (show _ ≤ (spread (across1 d) (across2 d) u v).eval p * (spread (across1 d) (across2 d) u v).eval p by grind) t)
  | ball x y z' r =>
    simp only [Region.around, Option.bind_eq_some_iff, Option.map_eq_some_iff] at d
    obtain ⟨a, da, b, db, c, dc, d⟩ := d; subst d
    simp only [Region.form, F.eval, less_means] at q
    have n1 := square_nonneg (p 0 - x.eval p); have n2 := square_nonneg (p 1 - y.eval p); have n3 := square_nonneg (p 2 - z'.eval p)
    have s := Number.sqrt_sq ((p 0 - x.eval p) * (p 0 - x.eval p) + (p 1 - y.eval p) * (p 1 - y.eval p) + (p 2 - z'.eval p) * (p 2 - z'.eval p)) (by grind)
    have t := sq_le (Number.sqrt_nonneg _) (show Number.sqrt ((p 0 - x.eval p) * (p 0 - x.eval p) + (p 1 - y.eval p) * (p 1 - y.eval p) + (p 2 - z'.eval p) * (p 2 - z'.eval p)) ≤ r.eval p by grind)
    rw [s] at t
    exact ⟨_, _, _, rfl, about_holds da p h fun r0 => side_of r0 (by grind) t, about_holds db p h fun r0 => side_of r0 (by grind) t,
      about_holds dc p h fun r0 => side_of r0 (by grind) t⟩

theorem at_three (a b c : I) (s : Box) (i : Nat) :
    Box.at ([a, b, c].toArray ++ s) i = if i = 0 then a else if i = 1 then b else if i = 2 then c else s.at (i - 3) := by
  unfold Box.at
  match i with
  | 0 => simp [Array.getElem?_append]
  | 1 => simp [Array.getElem?_append]
  | 2 => simp [Array.getElem?_append]
  | i + 3 => simp [Array.getElem?_append, show ¬ i + 3 < 3 by omega]
/-- A point that three sides hold, at a position the sliders may be in, is in the box that is cut into pieces. -/
theorem placed {l : List I} {s : Box} {p : Nat → K} (h : Around l p) (w : (world s).holds p) : Box.holds (l.toArray ++ s) p := by
  obtain ⟨a, b, c, rfl, ha, hb, hc⟩ := h
  intro i; have := w i; unfold world at this
  rw [show (#[⟨-reach, reach⟩, ⟨-reach, reach⟩, ⟨-reach, reach⟩] : Box) = [⟨-reach, reach⟩, ⟨-reach, reach⟩, ⟨-reach, reach⟩].toArray from rfl, at_three] at this
  rw [at_three]
  split
  · rename_i e; subst e; exact ha
  · split
    · rename_i e; subst e; exact hb
    · split
      · rename_i e; subst e; exact hc
      · rename_i e0 e1 e2; rw [ite_eq_right e0, ite_eq_right e1, ite_eq_right e2] at this; exact this
theorem meet_one {i j : I} {x : K} (h : i.holds x) (g : j.holds x) : I.holds ⟨Max.max i.lo j.lo, Min.min i.hi j.hi⟩ x := by
  have := h.1; have := h.2; have := g.1; have := g.2
  constructor <;> simp only
  · rcases Int.le_total i.lo j.lo with q | q
    · rw [Int.max_eq_right q]; assumption
    · rw [Int.max_eq_left q]; assumption
  · rcases Int.le_total i.hi j.hi with q | q
    · rw [Int.min_eq_left q]; assumption
    · rw [Int.min_eq_right q]; assumption
theorem meet_around {l m : List I} {p : Nat → K} (h : Around l p) (g : Around m p) : Around (meetAll l m) p := by
  obtain ⟨a, b, c, rfl, ha, hb, hc⟩ := h; obtain ⟨a', b', c', rfl, ha', hb', hc'⟩ := g
  exact ⟨_, _, _, rfl, meet_one ha ha', meet_one hb hb', meet_one hc hc'⟩

theorem not_hollow {l : List I} {p : Nat → K} (h : Around l p) : ¬ hollow l = true := by
  obtain ⟨a, b, c, rfl, ha, hb, hc⟩ := h
  have := holds_order ha; have := holds_order hb; have := holds_order hc
  simp [hollow]; omega

/-- **A promise that passes is kept**, at every point and every position of the sliders, however the box was cut up. -/
theorem promise_kept (k : Kind) (m : Model) (r : Region) (z : r.sane) (sliders : Box) (s t : Tree)
    (h : k.check m r sliders s t = true) : k.means (K := K) m r sliders := by
  intro p w
  unfold Kind.check at h; simp only at h; split at h
  · rename_i a b da db
    cases k with
    | free =>
      intro q ⟨e, _, f⟩
      simp only [Bool.or_eq_true] at h
      have near := meet_around (around_holds z da p w q) (around_holds (show m.edge.sane from trivial) db p w e)
      have h := h.resolve_left (not_hollow near)
      have c := covers_holds _ (parts_same _ _) t _ h p (placed near w)
      have o := orElse_eval p _ _ c.2; have both := (greater_lt (m.edge.form.eval p) (m.field.eval p) 0).2 ⟨e, f⟩
      simp only [neg_means] at o; simp only [show ∀ x y : F, (F.max x y).eval p = greater (x.eval p) (y.eval p) from fun _ _ => rfl] at o
      clear c near; grind
    | solid =>
      intro q; simp only [Bool.and_eq_true] at h
      have at' := placed (around_holds z da p w q) w
      have c := covers_holds _ (parts_same _ _) s _ h.1 p at'; have d := covers_holds _ (parts_same _ _) t _ h.2 p at'
      have c' := orElse_eval p _ _ c.2; have d' := orElse_eval p _ _ d.2; simp only [neg_means] at c' d'
      have ok := d.1; simp only [orElse, F.ok] at ok
      exact ⟨by grind, ok.1.2, by grind⟩
    | within =>
      intro ⟨e, _, f⟩; simp only [Bool.or_eq_true] at h
      have at' := placed (around_holds (show m.edge.sane from trivial) db p w e) w
      rcases h with h | h
      · have := orElse_eval p _ _ (covers_holds _ (parts_same _ _) s _ h p at').2; simp only [neg_means] at this; grind
      · have o := orElse_eval p _ _ (covers_holds _ (parts_same _ _) t _ h p at').2
        have both := (greater_lt (m.edge.form.eval p) (m.field.eval p) 0).2 ⟨e, f⟩
        simp only [neg_means] at o; simp only [show ∀ x y : F, (F.max x y).eval p = greater (x.eval p) (y.eval p) from fun _ _ => rfl] at o
        clear h at'; grind
  · cases h

/-! ## A promise that is broken -/
def sign? (e : F) (b : Box) : Option Bool := -- `true` below zero, `false` above it
  (e.range b).bind fun r => if r.hi < 0 then some true else if 0 < r.lo then some false else none
/-- `q` is one point and one position of the sliders. The bounds there show that the promise fails. -/
def Kind.broken (k : Kind) (m : Model) (r : Region) (sliders : Box) (q : Array Int) : Bool :=
  let b : Box := q.map exactly
  q.size = 3 + sliders.size && (List.range q.size).all (fun i => ((world sliders).at i).lo ≤ q.getD i 0 && q.getD i 0 ≤ ((world sliders).at i).hi) &&
  let region := sign? r.form b; let field := sign? m.field b; let edge := sign? m.edge.form b
  match k with
  | .free => region = some true && field = some true && edge = some true
  | .solid => region = some true && (field = some false || edge = some false)
  | .within => region = some false && field = some true && edge = some true
theorem sign_below {e : F} {b : Box} (h : sign? e b = some true) (p : Nat → K) (g : b.holds p) : e.ok p ∧ e.eval p < 0 := by
  simp only [sign?, Option.bind_eq_some_iff] at h; obtain ⟨r, d, h⟩ := h
  have a := e.range_holds b p g r d
  split at h
  · rename_i q; have := cast_lt (K := K) q; rw [cast_zero] at this
    refine ⟨a.1, ?_⟩
    by_cases c : e.eval p < 0
    · exact c
    · have := times_nonneg (show 0 ≤ e.eval p by grind) (show 0 ≤ (one : K) by have := one_cast_pos (K := K); grind); have := a.2.2; grind
  · split at h <;> cases h
theorem sign_above {e : F} {b : Box} (h : sign? e b = some false) (p : Nat → K) (g : b.holds p) : 0 < e.eval p := by
  simp only [sign?, Option.bind_eq_some_iff] at h; obtain ⟨r, d, h⟩ := h
  have a := e.range_holds b p g r d
  split at h
  · cases h
  · split at h
    · exact below_of a.2 (by assumption)
    · cases h
/-- **A promise that is called broken is not kept**: here is the point. -/
theorem promise_broken (k : Kind) (m : Model) (r : Region) (sliders : Box) (q : Array Int) (h : k.broken m r sliders q = true) :
    ¬ k.means (K := K) m r sliders := by
  intro all
  simp only [Kind.broken, Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true, List.mem_range] at h
  obtain ⟨⟨n, inside⟩, h⟩ := h
  let p : Nat → K := fun i => ((q.getD i 0 : Int) : K) / (one : K)
  have e : ∀ i, p i * (one : K) = ((q.getD i 0 : Int) : K) := by intro i; have := one_cast_pos (K := K); simp only [p]; grind
  have here : Box.holds (q.map exactly) p := by
    intro i; have : Box.at (q.map exactly) i = exactly (q.getD i 0) := by
      unfold Box.at; simp only [Array.getD_eq_getD_getElem?, Array.getElem?_map]; cases q[i]? <;> rfl
    rw [this]; exact holds_exactly (e i)
  have w : (world sliders).holds p := by
    intro i; by_cases c : i < q.size
    · have := inside i c
      exact ⟨by rw [e]; exact cast_le this.1, by rw [e]; exact cast_le this.2⟩
    · have a : (world sliders).at i = ⟨0, 0⟩ := by
        unfold Box.at; rw [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none]
        · rfl
        · simp only [world, Array.size_append]; simp; omega
      have b : q.getD i 0 = 0 := by rw [Array.getD_eq_getD_getElem?, Array.getElem?_eq_none (by omega)]; rfl
      rw [a]; constructor <;> rw [e, b] <;> grind
  have all := all p w
  cases k with
  | free =>
    simp only [Bool.and_eq_true, decide_eq_true_eq] at h
    have a := sign_below h.1.1 p here; have b := sign_below h.1.2 p here; have c := sign_below h.2 p here
    exact all a.2 ⟨c.2, b.1, b.2⟩
  | solid =>
    simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq] at h
    have f := all (sign_below h.1 p here).2
    rcases h.2 with g | g
    · have := sign_above g p here; have := f.2.2; grind
    · have := sign_above g p here; have := f.1; grind
  | within =>
    simp only [Bool.and_eq_true, decide_eq_true_eq] at h
    have a := sign_above h.1.1 p here; have b := sign_below h.1.2 p here; have c := sign_below h.2 p here
    have := all ⟨c.2, b.1, b.2⟩; grind
/-- A model that keeps a promise of being free everywhere would be nothing at all. So a model is something once such a promise
is broken. -/
theorem something (m : Model) (r : Region) (sliders : Box) (q : Array Int) (h : Kind.free.broken m r sliders q = true) :
    ∃ p : Nat → K, m.deep p := by
  have := promise_broken (K := K) .free m r sliders q h
  simp only [Kind.means] at this
  false_or_by_contra; rename_i c
  exact this fun p _ _ d => c ⟨p, d⟩
end
end Geo
#print axioms Geo.orElse_eval
#print axioms Geo.parts_same
#print axioms Geo.layer_eval
#print axioms Geo.spread_square
#print axioms Geo.side_of
#print axioms Geo.below_of
#print axioms Geo.above_means
#print axioms Geo.fromTo_holds
#print axioms Geo.about_holds
#print axioms Geo.three_around
#print axioms Geo.around_holds
#print axioms Geo.at_three
#print axioms Geo.placed
#print axioms Geo.meet_one
#print axioms Geo.meet_around
#print axioms Geo.not_hollow
#print axioms Geo.promise_kept
#print axioms Geo.sign_below
#print axioms Geo.sign_above
#print axioms Geo.promise_broken
#print axioms Geo.something
