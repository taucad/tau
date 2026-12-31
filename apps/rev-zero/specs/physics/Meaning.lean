import Everyday
import Coordinates
import Motion
/-!
# What each everyday word means, and that its parts mean it

For each word of `Everyday.lean` this file states the meaning on its own, in the terms in which a person or a
textbook would state it, and proves that the parts written for the word have that meaning. Where a meaning needs
geometry, the theorem takes what geometry gives as given and says so.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

/-! ## Tools -/

/-- Geometry at its plainest: the primitive `own i` is the coordinate `i` itself, and nothing else is seen. -/
def plain (q : Nat → K) : Prim → Seen K
  | .own i => ⟨q i, fun j => if j = i then 1 else 0, 0⟩
  | _ => ⟨0, fun _ => 0, 0⟩

def at_ (q v acc : Nat → K) (eff : Nat → Nat → K) : Moment K Prim := ⟨plain q, v, acc, eff, fun _ => false⟩

theorem plainShape_now (n : Nat) (μ : Moment K Prim) (o : Outside K) (law : Law K) :
    (plainShape law).now n μ o = law := by
  cases law with
  | responds held still answer =>
    simp only [plainShape, Shape.now, Signal.now, Law.scaled]
    congr 1
    · funext x; grind
    · funext x j; grind
    · funext x r j; grind
  | _ => rfl

/-- A responding law of one component, written as a shape, answers with its answer. -/
theorem oneShape_admits (o : One K) (n : Nat) (μ : Moment K Prim) (out : Outside K) (h r a e : Nat → K) :
    ((oneShape o).now n μ out).admits 1 h r a e ↔ e 0 = o.answer (h 0) (r 0) := by
  unfold oneShape; rw [plainShape_now]; exact one_admits o h r a e

theorem all_one {p : Nat → Prop} : (∀ j, j < 1 → p j) ↔ p 0 :=
  ⟨fun h => h 0 (by omega), fun h j hj => by have : j = 0 := by omega
                                             subst this; exact h⟩

/-- **A lock holds.** A bound whose two sides are the same value keeps the measure there, at rest. -/
theorem lock_means {c h r a e : K} (ok : Bounded (some c) (some c) h r a e) : h = c ∧ r = 0 ∧ a = 0 := by
  obtain ⟨lo, hi, _⟩ := ok
  have l := lo c rfl
  have u := hi c rfl
  have hc : h = c := by grind
  have r0 : r = 0 := by have := l.2 hc; have := u.2 hc; grind
  exact ⟨hc, r0, by have := (l.2 hc).2 r0; have := (u.2 hc).2 r0; grind⟩

/-- Whether one of the parts of a joint or a tie, whose first part is `id`, holds a way of two frames at nought. -/
def Locks (parts : List (P K)) (id a b w : Nat) : Prop :=
  ∃ p ∈ parts, p.id ≤ id + 1 ∧ p.shape = .bounds (some 0) (some 0) ∧ ∃ j, j < p.k ∧ p.measure j = .prim (.apart a b w)

theorem lockWays_mean (ways : List Nat) (id a b w : Nat) :
    (∃ p ∈ (lockWays id a b ways : List (P K)), ∃ j, j < p.k ∧ p.measure j = .prim (.apart a b w)) ↔ w ∈ ways := by
  cases ways with
  | nil => simp [lockWays]
  | cons way more =>
    simp only [lockWays, List.mem_cons, List.not_mem_nil, or_false, exists_eq_left]
    constructor
    · intro ⟨j, hj, e⟩
      have : (way :: more).getD j 0 = w := by injection e with e; injection e
      rw [← this, List.getD_eq_getElem?_getD, List.getElem?_eq_getElem (by simpa using hj)]
      exact List.mem_cons.1 (List.getElem_mem (l := way :: more) (n := j) (by simpa using hj))
    · intro m
      have m' : w ∈ way :: more := by simpa using m
      obtain ⟨j, hj, e⟩ := List.getElem_of_mem m'
      refine ⟨j, by simpa using hj, ?_⟩
      rw [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem hj, e]; rfl

theorem lockWays_are (ways : List Nat) (id a b : Nat) :
    ∀ p ∈ (lockWays id a b ways : List (P K)), p.id = id ∧ p.shape = .bounds (some 0) (some 0) := by
  intro p m
  cases ways with
  | nil => exact nomatch m
  | cons way more =>
    simp only [lockWays, List.mem_cons, List.not_mem_nil, or_false] at m
    subst m; exact ⟨rfl, rfl⟩

/-- The locks of a joint hold the ways that they are given, and what follows with a later number holds none. -/
theorem locks_mean (id a b w : Nat) (shifts turns : List Nat) (rest : List (P K)) (later : ∀ p ∈ rest, id + 1 < p.id) :
    Locks (locks id a b shifts turns ++ rest) id a b w ↔ w ∈ shifts ∨ w ∈ turns := by
  have s := lockWays_mean (K := K) shifts id a b w
  have t := lockWays_mean (K := K) turns (id + 1) a b w
  rw [← s, ← t]
  constructor
  · intro ⟨p, m, early, _, held⟩
    simp only [locks, List.mem_append] at m
    rcases m with (m | m) | m
    · exact Or.inl ⟨p, m, held⟩
    · exact Or.inr ⟨p, m, held⟩
    · have := later p m; omega
  · rintro (⟨p, m, held⟩ | ⟨p, m, held⟩)
    · have := lockWays_are shifts id a b p m
      exact ⟨p, by simp only [locks, List.mem_append]; exact Or.inl (Or.inl m), by omega, this.2, held⟩
    · have := lockWays_are turns (id + 1) a b p m
      exact ⟨p, by simp only [locks, List.mem_append]; exact Or.inl (Or.inr m), by omega, this.2, held⟩

/-! ## Bodies -/

/-- **A fixed body does not move.** Each of its six ways has a part, and that part keeps the way where it was at the
start. -/
theorem fixed_means (id world body n : Nat) (place : Nat → K) (μ : Moment K Prim) (o : Outside K) :
    ∀ w, w < 6 → ∃ p ∈ (Kind.Fixed.parts id world body place : List (P K)), p.measure 0 = .prim (.apart world body w) ∧
      ∀ h r a e : Nat → K, (p.shape.now n μ o).admits 1 h r a e → h 0 = place w ∧ r 0 = 0 ∧ a 0 = 0 := by
  intro w hw
  refine ⟨one (id + w) (.prim (.apart world body w)) (sets1 (.steady (place w)) (.steady 0) (.steady 0)), ?_, rfl,
    fun h r a e ok => ?_⟩
  · simp only [Kind.parts, List.mem_map]
    exact ⟨w, by simp only [List.mem_cons, List.not_mem_nil, or_false]; omega, rfl⟩
  · simp only [one, sets1, Shape.now, Signal.now, Law.admits] at ok
    exact ok 0 (by omega)

/-- **A body that its file moves is where the file says, whatever pushes on it.** At each moment every one of its six ways
has the place, the speed and the change of speed of its course. No effort is named, so none changes that. -/
theorem moved_means (id world body n : Nat) (place : Nat → K) (course : Nat → Course K) (μ : Moment K Prim) (o : Outside K) :
    ∀ w, w < 6 → ∃ p ∈ ((Kind.Moved course).parts id world body place : List (P K)),
      p.measure 0 = .prim (.apart world body w) ∧
      ∀ h r a e : Nat → K, (p.shape.now n μ o).admits 1 h r a e ↔
        h 0 = (course w).sum o.time ∧ r 0 = (course w).value o.time ∧ a 0 = (course w).slope o.time := by
  intro w hw
  refine ⟨one (id + w) (.prim (.apart world body w))
    (sets1 (.clock (course w).sum) (.clock (course w).value) (.clock (course w).slope)), ?_, rfl, fun h r a e => ?_⟩
  · simp only [Kind.parts, List.mem_map]
    exact ⟨w, by simp only [List.mem_cons, List.not_mem_nil, or_false]; omega, rfl⟩
  · simp only [one, sets1, Shape.now, Signal.now, Law.admits]
    exact ⟨fun ok => ok 0 (by omega), fun ok i hi => by rw [show i = 0 by omega]; exact ok⟩

/-- **A rigid body carries as six points do.** Take a body of mass `m` that moves at `(vx, vy, vz)` and turns at
`(wx, wy, wz)` about its own axes. Six points, two on each axis at the distances `dx`, `dy` and `dz` from its
centre, each with a sixth of the mass, have together twice the energy of motion that the body has with the
moments of inertia `m (dy² + dz²) / 3`, `m (dx² + dz²) / 3` and `m (dx² + dy²) / 3`. So the mass, the centre and the
inertia of a body are one way to store `carries` on eighteen measures. -/
theorem six_points_carry (m vx vy vz wx wy wz dx dy dz : K) :
    m / 6 * ((vx * vx + (vy + wz * dx) * (vy + wz * dx) + (vz - wy * dx) * (vz - wy * dx))
      + (vx * vx + (vy - wz * dx) * (vy - wz * dx) + (vz + wy * dx) * (vz + wy * dx))
      + ((vx - wz * dy) * (vx - wz * dy) + vy * vy + (vz + wx * dy) * (vz + wx * dy))
      + ((vx + wz * dy) * (vx + wz * dy) + vy * vy + (vz - wx * dy) * (vz - wx * dy))
      + ((vx + wy * dz) * (vx + wy * dz) + (vy - wx * dz) * (vy - wx * dz) + vz * vz)
      + ((vx - wy * dz) * (vx - wy * dz) + (vy + wx * dz) * (vy + wx * dz) + vz * vz))
    = m * (vx * vx + vy * vy + vz * vz) + m * (dy * dy + dz * dz) / 3 * (wx * wx)
      + m * (dx * dx + dz * dz) / 3 * (wy * wy) + m * (dx * dx + dy * dy) / 3 * (wz * wz) := by
  grind

/-- **Points that move as one count only by how much there is, about where, and how far out.** So two sets of points with the
same mass, the same first and the same second moments carry the same, however they move. The program tells by this whether two
bodies are the same. -/
theorem points_carry (n : Nat) (m x y z : Nat → K) (vx vy vz wx wy wz : K) :
    sum n (fun p => m p * ((vx + (wy * z p - wz * y p)) * (vx + (wy * z p - wz * y p))
      + (vy + (wz * x p - wx * z p)) * (vy + (wz * x p - wx * z p))
      + (vz + (wx * y p - wy * x p)) * (vz + (wx * y p - wy * x p))))
    = (vx * vx + vy * vy + vz * vz) * sum n m
      + 2 * ((vy * wz - vz * wy) * sum n (fun p => m p * x p) + (vz * wx - vx * wz) * sum n (fun p => m p * y p)
        + (vx * wy - vy * wx) * sum n (fun p => m p * z p))
      + (wy * wy + wz * wz) * sum n (fun p => m p * (x p * x p)) + (wx * wx + wz * wz) * sum n (fun p => m p * (y p * y p))
      + (wx * wx + wy * wy) * sum n (fun p => m p * (z p * z p))
      - 2 * (wx * wy * sum n (fun p => m p * (x p * y p)) + wx * wz * sum n (fun p => m p * (x p * z p))
        + wy * wz * sum n (fun p => m p * (y p * z p))) := by
  induction n with
  | zero => simp only [sum]; grind
  | succ n ih => simp only [sum, ih]; grind

/-- The parts of what a body carries are six, each of three measures with a sixth of the mass. -/
theorem carried_means (id frame : Nat) (points : Nat → Nat) (mass : K) :
    ∀ p ∈ (carried id frame points mass : List (P K)), p.k = 3 ∧ p.shape = .carries (mass / 6) := by
  intro p m
  simp only [carried, List.mem_map] at m
  obtain ⟨w, _, rfl⟩ := m
  exact ⟨rfl, rfl⟩

/-! ## Regions -/

/-- Which points a form has, said directly. -/
def Form.has (enclosed : Nat → K → K → K → Prop) : Form K → K → K → K → Prop
  | .Box hx hy hz, x, y, z => (-hx ≤ x ∧ x ≤ hx) ∧ (-hy ≤ y ∧ y ≤ hy) ∧ (-hz ≤ z ∧ z ≤ hz)
  | .Ellipsoid sx sy sz, x, y, z => ∃ a b c, a * a + b * b + c * c ≤ 1 ∧ x = sx * a ∧ y = sy * b ∧ z = sz * c
  | .Cylinder r h, x, y, z => x * x + y * y ≤ r * r ∧ -h ≤ z ∧ z ≤ h
  | .Capsule r h, x, y, z => ∃ t, -h ≤ t ∧ t ≤ h ∧ x * x + y * y + (z - t) * (z - t) ≤ r * r
  | .Plane, _, _, z => z ≤ 0
  | .Mesh surface, x, y, z => enclosed surface x y z

/-- **Each form, written in the generic stored forms, has exactly its points.** -/
theorem form_means (stored enclosed : Nat → K → K → K → Prop) (f : Form K) (x y z : K) :
    f.region.has stored enclosed x y z ↔ f.has enclosed x y z := by
  cases f with
  | Box hx hy hz =>
    simp only [Form.region, Enc.has, Form.has]
    constructor
    · intro ⟨t, a, b, s, c, d, u, e, f, g⟩
      grind
    · intro ⟨a, b, c⟩
      exact ⟨z, c.1, c.2, y, b.1, b.2, x, a.1, a.2, by grind, by grind, by grind⟩
  | Ellipsoid sx sy sz =>
    simp only [Form.region, Enc.has, Form.has]
    constructor
    · intro ⟨a, b, c, ⟨a0, b0, c0, ⟨ha, hb, hc⟩, near⟩, ex, ey, ez⟩
      subst ha; subst hb; subst hc
      exact ⟨a, b, c, by grind, ex, ey, ez⟩
    · intro ⟨a, b, c, near, ex, ey, ez⟩
      exact ⟨a, b, c, ⟨0, 0, 0, ⟨rfl, rfl, rfl⟩, by grind⟩, ex, ey, ez⟩
  | Cylinder r h =>
    simp only [Form.region, Enc.has, Form.has]
    constructor
    · intro ⟨t, lo, hi, a, b, ⟨a0, b0, zt⟩, near⟩
      subst a0; subst b0
      have : z = t := by grind
      subst this
      exact ⟨by grind, lo, hi⟩
    · intro ⟨near, lo, hi⟩
      exact ⟨z, lo, hi, 0, 0, ⟨rfl, rfl, by grind⟩, by grind⟩
  | Capsule r h =>
    simp only [Form.region, Enc.has, Form.has]
    constructor
    · intro ⟨a, b, c, ⟨t, lo, hi, a0, b0, ct⟩, near⟩
      subst a0; subst b0
      have : c = t := by grind
      subst this
      exact ⟨c, lo, hi, by grind⟩
    · intro ⟨t, lo, hi, near⟩
      exact ⟨0, 0, t, ⟨t, lo, hi, rfl, rfl, by grind⟩, by grind⟩
  | Plane => rfl
  | Mesh surface => rfl

/-! ## Joints and ties -/

/-- Which of the six ways a joint leaves free, said directly. -/
def Motion.frees : Motion K → Nat → Bool
  | .Turn _, w => w == 3
  | .Slide _, w => w == 0
  | .Ball _, w => w == 3 || w == 4 || w == 5
  | .Hold, _ => false

theorem six (w : Nat) (hw : w < 6) : w = 0 ∨ w = 1 ∨ w = 2 ∨ w = 3 ∨ w = 4 ∨ w = 5 := by omega

/-- **A joint locks exactly the ways it does not leave free.** -/
theorem joint_means (m : Motion K) (id a b w : Nat) (hw : w < 6) :
    Locks (m.parts id a b) id a b w ↔ m.frees w = false := by
  cases m with
  | Turn limits =>
    rw [Motion.parts, locks_mean _ _ _ _ _ _ _ (by
      cases limits <;> simp [within, one])]
    rcases six w hw with rfl | rfl | rfl | rfl | rfl | rfl <;> simp [Motion.frees]
  | Slide limits =>
    rw [Motion.parts, locks_mean _ _ _ _ _ _ _ (by
      cases limits <;> simp [within, one])]
    rcases six w hw with rfl | rfl | rfl | rfl | rfl | rfl <;> simp [Motion.frees]
  | Ball cone =>
    rw [Motion.parts, locks_mean _ _ _ _ _ _ _ (by
      cases cone <;> simp [leaning, one])]
    rcases six w hw with rfl | rfl | rfl | rfl | rfl | rfl <;> simp [Motion.frees]
  | Hold =>
    rw [Motion.parts, ← List.append_nil (locks id a b _ _), locks_mean _ _ _ _ _ _ _ (by simp)]
    rcases six w hw with rfl | rfl | rfl | rfl | rfl | rfl <;> simp [Motion.frees]

/-- **The limits of a joint bound the way it leaves free,** and the cone of a ball joint bounds its lean from above. -/
theorem limits_mean (id a b : Nat) (lo hi : K) :
    (one (id + 6) (.prim (.apart a b 3)) (.bounds (some lo) (some hi)) : P K) ∈ (Motion.Turn (some (lo, hi))).parts id a b ∧
    (one (id + 6) (.prim (.apart a b 0)) (.bounds (some lo) (some hi)) : P K) ∈ (Motion.Slide (some (lo, hi))).parts id a b ∧
    (one (id + 6) (.prim (.lean a b)) (.bounds none (some hi)) : P K) ∈ (Motion.Ball (some hi)).parts id a b := by
  simp only [Motion.parts, within, leaning, List.mem_append, List.mem_cons, List.not_mem_nil, or_false, or_true, and_self]

/-- How many of its six ways a joint leaves free. -/
def Motion.free (m : Motion K) : Nat := ([0, 1, 2, 3, 4, 5].filter m.frees).length

/-- The joints of a chain: the number of the first part of each, the frame it goes on from, and the frame it moves. -/
def links (id a : Nat) : List (Motion K × Nat) → List (Nat × Nat × Motion K × Nat)
  | [] => []
  | (m, b) :: more => (id, a, m, b) :: links (id + 8) b more

/-- **Joints one after the other each lock what they do not leave free, and nothing else holds the body.** Every part of the
chain is a part of one of them. So a chain that turns or slides at each step leaves one way for each of them. -/
theorem chain_means (steps : List (Motion K × Nat)) : ∀ id a : Nat,
    (∀ p : P K, p ∈ chain id a steps ↔ ∃ l ∈ links id a steps, p ∈ l.2.2.1.parts l.1 l.2.1 l.2.2.2) ∧
    (∀ l ∈ links id a steps, ∀ w, w < 6 → (Locks (l.2.2.1.parts l.1 l.2.1 l.2.2.2) l.1 l.2.1 l.2.2.2 w ↔ l.2.2.1.frees w = false)) ∧
    ((∀ s ∈ steps, ∃ limits, s.1 = .Turn limits ∨ s.1 = .Slide limits) → (steps.map (fun s => s.1.free)).sum = steps.length) := by
  induction steps with
  | nil => intro id a; simp [chain, links]
  | cons s more ih =>
    intro id a
    obtain ⟨m, b⟩ := s
    obtain ⟨parts, locks, count⟩ := ih (id + 8) b
    refine ⟨fun p => ?_, fun l hl w hw => ?_, fun all => ?_⟩
    · simp only [chain, links, List.mem_append, List.mem_cons, exists_eq_or_imp, parts p]
    · simp only [links, List.mem_cons] at hl
      rcases hl with rfl | hl
      · exact joint_means m id a b w hw
      · exact locks l hl w hw
    · have rest := count (fun s hs => all s (List.mem_cons_of_mem _ hs))
      have one : m.free = 1 := by
        obtain ⟨limits, h | h⟩ := all (m, b) (List.mem_cons_self ..) <;>
          (simp only at h; subst h; simp [Motion.free, Motion.frees])
      simp only [List.map_cons, List.sum_cons, List.length_cons, rest, one]; omega

/-- Which ways a tie between two frames leaves free, said directly. A tie on a distance or on two coordinates leaves
all six. -/
def Hold.frees : Hold K → Nat → Bool
  | .Meet _ _, w => w == 3 || w == 4 || w == 5
  | .Hinge _ _, w => w == 3
  | .Weld _ _, _ => false
  | .Follow _ _ _, _ => true
  | .Reach _ _ _ _, _ => true

/-- **A tie between two frames locks exactly the ways it does not leave free.** -/
theorem tie_means (id a b w : Nat) (free : Nat → M K) (start : Nat → K) (hw : w < 6) :
    (Locks ((Hold.Meet a b : Hold K).parts id free start) id a b w ↔ (Hold.Meet a b : Hold K).frees w = false) ∧
    (Locks ((Hold.Hinge a b : Hold K).parts id free start) id a b w ↔ (Hold.Hinge a b : Hold K).frees w = false) ∧
    (Locks ((Hold.Weld a b : Hold K).parts id free start) id a b w ↔ (Hold.Weld a b : Hold K).frees w = false) := by
  simp only [Hold.parts]
  refine ⟨?_, ?_, ?_⟩ <;>
    (rw [← List.append_nil (locks id a b _ _), locks_mean _ _ _ _ _ _ _ (by simp)]
     rcases six w hw with rfl | rfl | rfl | rfl | rfl | rfl <;> simp [Hold.frees])

theorem rate_own (n : Nat) (q v : Nat → K) {j : Nat} (hj : j < n) :
    (Measure.prim (Prim.own j) : M K).rate n (plain q) v = v j := by
  simp only [Measure.rate, Measure.row, plain]
  exact sum_pick hj v

/-- **A joint that follows another goes the ratio times as far, both from where they start, and as fast.** The measures
of the two are the ways that the joints leave free, whatever those are. -/
theorem follow_means (id joint leader n : Nat) (free : Nat → M K) (start : Nat → K) (ratio : K) (μ : Moment K Prim)
    (o : Outside K)
    (kept : ∀ p ∈ (Hold.Follow joint leader ratio : Hold K).parts id free start, (p.now n μ o).Kept n μ) :
    (free joint).val μ.see - start joint = ratio * ((free leader).val μ.see - start leader) ∧
      (free joint).rate n μ.see μ.v = ratio * (free leader).rate n μ.see μ.v := by
  have k := no_group_holds rfl (kept _ List.mem_cons_self)
  simp only [Part.now, lockAt, one, Shape.now, Law.admits] at k
  have locked := lock_means (k 0 (by omega))
  have h0 := locked.1
  have r0 := locked.2.1
  simp only [Element.h, less, Measure.val] at h0
  simp only [Element.r, less] at r0
  rw [rate_plus, rate_times, rate_times] at r0
  constructor <;> grind

/-- **A tie on a distance keeps it between its least and its most.** -/
theorem reach_means (id p q n : Nat) (least : K) (most : Option K) (free : Nat → M K) (start : Nat → K)
    (μ : Moment K Prim) (o : Outside K) (h r a e : Nat → K)
    (ok : ∀ part ∈ (Hold.Reach p q least most : Hold K).parts id free start, (part.shape.now n μ o).admits 1 h r a e) :
    least ≤ h 0 ∧ ∀ m, most = some m → h 0 ≤ m := by
  have k := ok _ List.mem_cons_self
  simp only [one, Shape.now, Law.admits] at k
  have b := k 0 (by omega)
  exact ⟨(b.1 least rfl).1, fun m hm => (b.2.1 m hm).1⟩

/-- **A tie that breaks bears a force of a size and a torque of a size, and lets go as a whole.** Its parts are in one
group. While the group holds, the efforts of the ways that shift together are of no larger size than the force, and
those of the ways that turn of none larger than the torque. When it has let go, no part of it holds. -/
theorem breaks_means (b : Breaks (Option K)) (id a c n : Nat) (shifts turns : List Nat) (μ : Moment K Prim) (o : Outside K)
    (kept : ∀ p ∈ breaking b id (locks id a c shifts turns), (p.now n μ o).Kept n μ) :
    (μ.gone id = true → ∀ p ∈ breaking b id (locks id a c shifts turns), ∀ j, j < p.k → μ.eff p.id j = 0) ∧
    (μ.gone id = false → ∀ p ∈ breaking b id (locks id a c shifts turns),
      (p.id = id → ∀ f, b.force = some f → dot p.k (μ.eff p.id) (μ.eff p.id) ≤ f * f) ∧
      (p.id ≠ id → ∀ t, b.torque = some t → dot p.k (μ.eff p.id) (μ.eff p.id) ≤ t * t)) := by
  have parts : ∀ p ∈ breaking b id (locks id a c shifts turns),
      p.group = some id ∧ p.most = if p.id = id then b.force else b.torque := by
    intro p m
    simp only [breaking, List.mem_map] at m
    obtain ⟨q, _, rfl⟩ := m
    exact ⟨rfl, rfl⟩
  constructor
  · intro gone p m
    have k := kept p m
    have off : (p.now n μ o).off μ = true := by simp only [Element.off, Part.now, (parts p m).1, gone]
    rw [Element.Kept, ite_eq_left off] at k
    exact k
  · intro here p m
    have k := kept p m
    have on : ¬ (p.now n μ o).off μ = true := by simp only [Element.off, Part.now, (parts p m).1, here]; simp
    rw [Element.Kept, ite_eq_right on] at k
    have bears := k.2
    simp only [Element.Bears, Part.now, (parts p m).2] at bears
    constructor
    · intro e f hf
      simp only [e, ite_true, hf] at bears
      simpa only [Element.e, e] using bears
    · intro e t ht
      simp only [e, ite_false, ht] at bears
      exact bears

/-! ## Drives -/

/-- The force of a drive on its joint, as the file format has it: the stiffness times how far the target is ahead,
and the damping times how much faster the target speed is, held within the greatest force. -/
noncomputable def Drive.force (d : Drive K) (h r : K) : K :=
  heldIn d.most (d.stiffness * (d.target - h) + d.damping * (d.speed - r))

/-- **A drive stays bent when it is further from its target than it bears.** What rubs inside holds as long as the
effort is within the stiffness times `far`, and that is so exactly while the way from the target is within `far`. -/
theorem yields_means {k x far : K} (hk : 0 < k) : (-(k * far) ≤ k * x ∧ k * x ≤ k * far) ↔ (-far ≤ x ∧ x ≤ far) := by
  have a : ∀ y : K, 0 ≤ y → 0 ≤ k * y := fun y hy => mul_nonneg (by grind) hy
  have b : ∀ y : K, 0 < y → 0 < k * y := fun y hy => OrderedRing.mul_pos hk hy
  constructor
  · intro ⟨p, q⟩
    constructor
    · apply Classical.byContradiction; intro no; have := b (-far - x) (by grind); grind
    · apply Classical.byContradiction; intro no; have := b (x - far) (by grind); grind
  · intro ⟨p, q⟩
    have := a (x + far) (by grind); have := a (far - x) (by grind)
    constructor <;> grind

/-- The part of a drive that yields rubs with the stiffness times that way. -/
theorem drive_yields (d : Drive K) (id set : Nat) (free : M K) {far : K} (y : d.yields = some far) :
    (one (id + 2) (.prim (.own set)) (.rubs (.steady (d.stiffness * far))) : P K) ∈ d.parts id set free := by
  simp only [Drive.parts, y, List.mem_append, List.mem_cons, List.not_mem_nil, or_false, or_true]

theorem clamp_odd {most x : K} (hm : 0 ≤ most) : clamp most (-x) = -clamp most x := by
  unfold clamp
  by_cases a : x < -most
  · have b : ¬ (-x < -most) := by grind
    have c : most < -x := by grind
    simp only [a, b, c, ite_true, ite_false]; grind
  · by_cases b : most < x
    · have c : -x < -most := by grind
      have d : ¬ (x < -most) := by grind
      simp only [b, c, d, ite_true, ite_false]
    · have c : ¬ (-x < -most) := by grind
      have d : ¬ (most < -x) := by grind
      simp only [a, b, c, d, ite_false]

theorem clamp_within {most : K} (hm : 0 ≤ most) (x : K) : -most ≤ clamp most x ∧ clamp most x ≤ most := by
  unfold clamp; split <;> (try split) <;> grind

/-- **The parts of a drive push with the force of the file format, the other way.** For every drive, with or without
a speed and a greatest force: when each of its parts on a measure answers its law, the efforts of the parts add up
to the force of the drive at the value and the rate of the measure, with the sign that the core gives an effort. -/
theorem drive_means (d : Drive K) (id n : Nat) (m : M K) (μ : Moment K Prim) (o : Outside K)
    (hm : ∀ most, d.most = some most → 0 ≤ most)
    (ok : ∀ p ∈ d.acts id m, (p.shape.now n μ o).admits 1 (fun _ => m.val μ.see) (fun _ => m.rate n μ.see μ.v)
      (fun _ => m.gain n μ.see μ.acc) (μ.eff p.id)) :
    total (d.acts id m) (fun p => μ.eff p.id 0) = -d.force (m.val μ.see) (m.rate n μ.see μ.v) := by
  unfold Drive.acts at ok ⊢
  by_cases s : d.speed = 0
  · simp only [s, ite_true] at ok ⊢
    have k := (oneShape_admits _ n μ o _ _ _ _).1 (ok _ List.mem_cons_self)
    simp only [total, one] at k ⊢
    unfold Drive.force Drive.law at *
    cases e : d.most with
    | none =>
      simp only [e, One.linear, heldIn] at k ⊢
      rw [k, s]; grind
    | some most =>
      have m0 := hm most e
      by_cases z : d.stiffness = 0
      · simp only [e, z, ite_true, One.resists, heldIn] at k ⊢
        rw [k, s, ← clamp_odd m0]
        congr 1; grind
      · simp only [e, z, ite_false, One.upTo, heldIn] at k ⊢
        rw [k, s, ← clamp_odd m0]
        congr 1; grind
  · simp only [s, ite_false] at ok ⊢
    unfold Drive.force
    cases e : d.most with
    | none =>
      simp only [e] at ok ⊢
      have k1 := (oneShape_admits _ n μ o _ _ _ _).1 (ok _ List.mem_cons_self)
      have k2 := ok _ (List.mem_cons_of_mem _ List.mem_cons_self)
      simp only [one, gives1, Shape.now, Signal.now, Law.admits, all_one] at k2
      simp only [total, one, One.linear, heldIn] at k1 ⊢
      rw [k1, k2]; grind
    | some most =>
      simp only [e] at ok ⊢
      have k := ok _ List.mem_cons_self
      simp only [one, gives1, Shape.now, Signal.now, Law.admits, all_one] at k
      simp only [total, one, heldIn]
      rw [k]
      have : d.stiffness * (d.target + -1 * m.val μ.see) + d.damping * (d.speed + -1 * m.rate n μ.see μ.v)
          = d.stiffness * (d.target - m.val μ.see) + d.damping * (d.speed - m.rate n μ.see μ.v) := by grind
      rw [this]; grind

/-- **A drive without a speed makes no energy.** -/
theorem drive_sound (d : Drive K) (hk : 0 ≤ d.stiffness) (hc : 0 ≤ d.damping)
    (hm : ∀ most, d.most = some most → 0 ≤ most) : d.law.Sound := by
  unfold Drive.law
  cases e : d.most with
  | none => exact linear_sound hk hc
  | some most =>
    have m0 := hm most e
    by_cases z : d.stiffness = 0
    · simp only [z, ite_true]
      refine resists_sound (fun r => ?_)
      have grows : ∀ x y : K, x ≤ y → clamp most x ≤ clamp most y := fun x y => clamp_grows m0
      have zero : clamp most (0 : K) = 0 := by unfold clamp; split <;> (try split) <;> grind
      by_cases s : 0 ≤ r
      · have p := mul_nonneg hc s
        have := grows 0 (d.damping * r) p
        exact mul_nonneg (by grind) s
      · have p := mul_nonneg hc (show 0 ≤ -r by grind)
        have := grows (d.damping * r) 0 (by grind)
        have := mul_nonneg (show 0 ≤ -clamp most (d.damping * r) by grind) (show 0 ≤ -r by grind)
        grind
    · simp only [z, ite_false]
      have pos : 0 < d.stiffness := by grind
      have inv : d.stiffness * (1 / d.stiffness) = 1 := by grind
      have jn : 0 ≤ 1 / d.stiffness := by
        apply Classical.byContradiction
        intro no
        have := OrderedRing.mul_pos pos (show (0 : K) < -(1 / d.stiffness) by grind)
        grind
      exact upTo_sound jn inv hc m0

#print axioms Phys.plainShape_now
#print axioms Phys.oneShape_admits
#print axioms Phys.all_one
#print axioms Phys.lock_means
#print axioms Phys.lockWays_mean
#print axioms Phys.lockWays_are
#print axioms Phys.locks_mean
#print axioms Phys.fixed_means
#print axioms Phys.moved_means
#print axioms Phys.six_points_carry
#print axioms Phys.points_carry
#print axioms Phys.carried_means
#print axioms Phys.form_means
#print axioms Phys.six
#print axioms Phys.joint_means
#print axioms Phys.limits_mean
#print axioms Phys.chain_means
#print axioms Phys.tie_means
#print axioms Phys.rate_own
#print axioms Phys.follow_means
#print axioms Phys.reach_means
#print axioms Phys.breaks_means
#print axioms Phys.yields_means
#print axioms Phys.drive_yields
#print axioms Phys.clamp_odd
#print axioms Phys.clamp_within
#print axioms Phys.drive_means
#print axioms Phys.drive_sound
end Phys
