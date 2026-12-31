/-!
Rates — how fast the registers of a word program change with one slot (`packages/core/scalar/src/rates.ts`).

`HasRate f r` is the derivative from the right at 0, written out with an epsilon and a delta over the rationals: a slot
that moves up follows a path, and one that moves down follows another. `stepRate` mirrors one step of `scalarRates`
with `partials` and `cornerRate`; `none` is its `NaN`. Proved: every rate that the sweep gives is the rate of that
register (`sweep_sound`), what jumps has none (`floor_falls`, `sel_jumps`), the backward sweep adds up to the same sum
as the forward one (`pull_push`), and the search for how far a slot goes returns a value that holds and one that does
not (`search_sound`, `scan_sound`). Also proved, for one cross-section: moving the edge where two faces meet changes no
volume to first order (`edge_adds_nothing`), and faces that are one and part do (`one_face_parts`), which is why a
parameter of reason `at-base` has a rate and one of reason `equality` has none.

Bounds. Numbers here are exact, those of the code are doubles: the code takes two values within 1e-12 of each other
for equal, and a register that is not finite has no rate. The instructions with irrational results (`sqrt`, `pow`, the
trigonometric functions, `exp`, `log`) are not modelled; the test beside the code holds their slopes against
differences. The step from a cross-section to a solid is not modelled either:
`packages/plugins/replicad/src/parametric/rates.test.ts` holds the rates against a kernel. The TypeScript is checked
against this model through the goldens `RatesOracle.lean` writes (`rates.differential.test.ts`).
-/
namespace Rates

/-- `x` is at most `b` from zero. -/
def Within (x b : Rat) : Prop := -b ≤ x ∧ x ≤ b
/-- It holds on some stretch right after the point. -/
def Near (P : Rat → Prop) : Prop := ∃ d : Rat, 0 < d ∧ ∀ h, 0 < h → h < d → P h
/-- `r` is the rate of `f` from 0 on: the line of that slope misses `f h` by less than any share of `h`. -/
def HasRate (f : Rat → Rat) (r : Rat) : Prop :=
  ∀ e : Rat, 0 < e → Near fun h => Within (f h - f 0 - r * h) (e * h)

theorem Near.and {P Q : Rat → Prop} (p : Near P) (q : Near Q) : Near fun h => P h ∧ Q h := by
  obtain ⟨a, ha, hp⟩ := p
  obtain ⟨b, hb, hq⟩ := q
  refine ⟨if a ≤ b then a else b, by split <;> assumption, fun h h0 h1 => ?_⟩
  split at h1 <;> exact ⟨hp h h0 (by grind), hq h h0 (by grind)⟩

theorem Near.mono {P Q : Rat → Prop} (p : Near P) (i : ∀ h, 0 < h → P h → Q h) : Near Q := by
  obtain ⟨a, ha, hp⟩ := p
  exact ⟨a, ha, fun h h0 h1 => i h h0 (hp h h0 h1)⟩

theorem Near.below {b : Rat} (hb : 0 < b) : Near fun h => h < b := ⟨b, hb, fun _ _ h => h⟩

theorem within_add {x y a b : Rat} (p : Within x a) (q : Within y b) : Within (x + y) (a + b) := by
  unfold Within at *; grind

theorem within_mul {x y a b : Rat} (p : Within x a) (q : Within y b) : Within (x * y) (a * b) := by
  unfold Within at *
  have h1 := Rat.mul_nonneg (a := a - x) (b := b + y) (by grind) (by grind)
  have h2 := Rat.mul_nonneg (a := a + x) (b := b - y) (by grind) (by grind)
  have h3 := Rat.mul_nonneg (a := a - x) (b := b - y) (by grind) (by grind)
  have h4 := Rat.mul_nonneg (a := a + x) (b := b + y) (by grind) (by grind)
  constructor <;> grind

theorem rate_unique {f : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate f s) : r = s := by
  have key : ∀ r s : Rat, HasRate f r → HasRate f s → ¬ r < s := by
    intro r s p q hrs
    obtain ⟨d, hd, H⟩ := (p ((s - r) / 4) (by grind)).and (q ((s - r) / 4) (by grind))
    have hh : (0 : Rat) < d / 2 := by grind
    have := H (d / 2) hh (by grind)
    have pos := Rat.mul_pos (a := s - r) (b := d / 2) (by grind) hh
    unfold Within at this
    grind
  have a := key r s p q
  have b := key s r q p
  grind

theorem rate_const (c : Rat) : HasRate (fun _ => c) 0 := by
  intro e he
  refine ⟨1, by decide, fun h h0 _ => ?_⟩
  have := Rat.mul_pos he h0
  unfold Within; grind

theorem rate_slot (v w : Rat) : HasRate (fun h => v + w * h) w := by
  intro e he
  refine ⟨1, by decide, fun h h0 _ => ?_⟩
  have := Rat.mul_pos he h0
  unfold Within; grind

/-- Two paths that agree near the point, and at it, have the same rates. -/
theorem rate_congr {f g : Rat → Rat} {r : Rat} (p : HasRate f r) (z : g 0 = f 0) (n : Near fun h => g h = f h) :
    HasRate g r := by
  intro e he
  exact ((p e he).and n).mono fun h _ ⟨a, b⟩ => by rw [b, z]; exact a

theorem rate_add {f g : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) :
    HasRate (fun h => f h + g h) (r + s) := by
  intro e he
  refine ((p (e / 2) (by grind)).and (q (e / 2) (by grind))).mono fun h _ ⟨a, b⟩ => ?_
  unfold Within at *; grind

theorem rate_neg {f : Rat → Rat} {r : Rat} (p : HasRate f r) : HasRate (fun h => - f h) (-r) := by
  intro e he
  refine (p e he).mono fun h _ a => ?_
  unfold Within at *; grind

theorem rate_sub {f g : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) :
    HasRate (fun h => f h - g h) (r - s) := by
  have := rate_add p (rate_neg q)
  simpa [Rat.sub_eq_add_neg] using this

/-- A path with a rate stays as near its start as asked. -/
theorem near_start {f : Rat → Rat} {r : Rat} (p : HasRate f r) {e : Rat} (he : 0 < e) :
    Near fun h => Within (f h - f 0) e := by
  let b : Rat := (if 0 ≤ r then r else -r) + 1
  have hb : 0 < b := by simp only [b]; split <;> grind
  have hr : Within r (b - 1) := by unfold Within; simp only [b]; split <;> grind
  have hd : 0 < e / b := by rw [Rat.div_def]; exact Rat.mul_pos he (Rat.inv_pos.mpr hb)
  refine ((p 1 (by decide)).and (Near.below hd)).mono fun h h0 ⟨a, l⟩ => ?_
  have hbe : b * h < e := by
    have := Rat.mul_lt_mul_of_pos_left l hb
    have c : b * (e / b) = e := by grind
    grind
  have := within_mul hr (show Within h h by unfold Within; grind)
  unfold Within at *; grind

/-- A path that starts above zero stays there. -/
theorem stays_above {f : Rat → Rat} {r : Rat} (p : HasRate f r) (z : 0 < f 0) : Near fun h => 0 < f h :=
  (near_start p (e := f 0 / 2) (by grind)).mono fun h _ a => by unfold Within at a; grind

/-- One that starts at zero with a rate above zero goes above it. -/
theorem goes_above {f : Rat → Rat} {r : Rat} (p : HasRate f r) (z : f 0 = 0) (hr : 0 < r) : Near fun h => 0 < f h :=
  (p (r / 2) (by grind)).mono fun h h0 a => by
    have := Rat.mul_pos hr h0
    unfold Within at a; grind


theorem size (x : Rat) : ∃ b : Rat, 0 < b ∧ Within x b :=
  ⟨(if 0 ≤ x then x else -x) + 1, by split <;> grind, by unfold Within; split <;> grind⟩

theorem share_pos {e b : Rat} (he : 0 < e) (hb : 0 < b) : 0 < e / b := by
  rw [Rat.div_def]; exact Rat.mul_pos he (Rat.inv_pos.mpr hb)

theorem share_mul {e b : Rat} (h : Rat) (hb : 0 < b) : e / b * h * b = e * h := by grind

theorem within_self {h : Rat} (h0 : 0 < h) : Within h h := by unfold Within; grind

theorem rate_mul {f g : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) :
    HasRate (fun h => f h * g h) (r * g 0 + f 0 * s) := by
  intro e he
  obtain ⟨G, G0, hG⟩ := size (g 0)
  obtain ⟨F, F0, hF⟩ := size (f 0)
  obtain ⟨R, R0, hR⟩ := size r
  have G1 : 0 < G + 1 := by grind
  have e3 : 0 < e / 3 := by grind
  refine (((p _ (share_pos e3 G1)).and (q _ (share_pos e3 F0))).and
    ((near_start q (share_pos e3 R0)).and (near_start q (e := 1) (by decide)))).mono fun h h0 ⟨⟨a, b⟩, c, d⟩ => ?_
  have gh : Within (g h) (G + 1) := by unfold Within at *; grind
  have t1 := within_mul a gh
  have t2 := within_mul b hF
  have t3 := within_mul (within_mul c (within_self h0)) hR
  rw [share_mul h G1] at t1; rw [share_mul h F0] at t2; rw [share_mul h R0] at t3
  have := within_add (within_add t1 t2) t3
  have l : f h * g h - f 0 * g 0 - (r * g 0 + f 0 * s) * h =
    (f h - f 0 - r * h) * g h + (g h - g 0 - s * h) * f 0 + (g h - g 0) * h * r := by grind
  have k : e * h = e / 3 * h + e / 3 * h + e / 3 * h := by grind
  show Within (f h * g h - f 0 * g 0 - (r * g 0 + f 0 * s) * h) (e * h)
  rw [l, k]; exact this

/-- One over a path that starts above zero. -/
theorem rate_inv_pos {g : Rat → Rat} {s : Rat} (q : HasRate g s) (z : 0 < g 0) :
    HasRate (fun h => (g h)⁻¹) (-(s * (g 0)⁻¹ * (g 0)⁻¹)) := by
  intro e he
  obtain ⟨S, S0, hS⟩ := size s
  let i := (g 0)⁻¹
  have i0 : 0 < i := Rat.inv_pos.mpr z
  have ig : i * g 0 = 1 := by simp only [i]; grind
  have K0 : 0 < 2 * i * i * i := Rat.mul_pos (Rat.mul_pos (by grind) i0) i0
  have L0 : 0 < 2 * i * i := Rat.mul_pos (by grind) i0
  have e2 : 0 < e / 2 := by grind
  refine (((q _ (share_pos e2 L0)).and (near_start q (share_pos (share_pos e2 L0) (Rat.mul_pos i0 S0)))).and
    (near_start q (e := g 0 / 2) (by grind))).mono fun h h0 ⟨⟨a, b⟩, c⟩ => ?_
  have gh : g 0 / 2 ≤ g h := by unfold Within at c; grind
  have gp : 0 < g h := by grind
  let j := (g h)⁻¹
  have j0 : 0 < j := Rat.inv_pos.mpr gp
  have jg : j * g h = 1 := by simp only [j]; grind
  have ji : j ≤ 2 * i := by
    have n := Rat.mul_nonneg (a := j * i) (b := g h - g 0 / 2) (Rat.le_of_lt (Rat.mul_pos j0 i0)) (by grind)
    have m : j * i * (g h - g 0 / 2) = i * (j * g h) - j * (i * g 0) / 2 := by clear_value j i; grind
    rw [m, jg, ig] at n
    clear_value j i; grind
  have jj : Within (j * i) (2 * i * i) := by
    have := Rat.mul_nonneg (a := i) (b := 2 * i - j) (by grind) (by grind)
    have := Rat.mul_pos j0 i0
    unfold Within; grind
  have t1 := within_mul a jj
  have t2 := within_mul (within_mul (within_mul b (within_self h0)) jj) (within_mul (show Within i i by unfold Within; grind) hS)
  rw [share_mul h L0] at t1
  have k2 : e / 2 / (2 * i * i) / (i * S) * h * (2 * i * i) * (i * S) = e / 2 * h := by
    have h1 := share_mul (e := e / 2 / (2 * i * i)) h (Rat.mul_pos i0 S0)
    have h2 := share_mul (e := e / 2) h L0
    grind
  rw [k2] at t2
  have l : j - i - -(s * i * i) * h =
      -((g h - g 0 - s * h) * (j * i)) + (g h - g 0) * h * (j * i) * (i * s) := by grind
  show Within (j - i - -(s * i * i) * h) (e * h)
  rw [l]
  unfold Within at *
  grind

theorem inv_of_neg (x : Rat) : (-x)⁻¹ = -x⁻¹ := by
  by_cases z : x = 0
  · subst z; simp
  · have a : x * x⁻¹ = 1 := Rat.mul_inv_cancel _ z
    have b : -x * (-x)⁻¹ = 1 := Rat.mul_inv_cancel _ (by grind)
    have c : (-x)⁻¹ = (x * x⁻¹) * (-x)⁻¹ := by rw [a]; grind
    have d : (x * x⁻¹) * (-x)⁻¹ = -(-x * (-x)⁻¹) * x⁻¹ := by generalize (-x)⁻¹ = y; grind
    rw [c, d, b]; grind

theorem rate_inv {g : Rat → Rat} {s : Rat} (q : HasRate g s) (z : g 0 ≠ 0) :
    HasRate (fun h => (g h)⁻¹) (-(s * (g 0)⁻¹ * (g 0)⁻¹)) := by
  by_cases p : 0 < g 0
  · exact rate_inv_pos q p
  · have := rate_neg (rate_inv_pos (rate_neg q) (by grind))
    have e : ∀ x : Rat, -(-x)⁻¹ = x⁻¹ := by intro x; rw [inv_of_neg]; grind
    simp only [e] at this
    have k : - -(-s * (-g 0)⁻¹ * (-g 0)⁻¹) = -(s * (g 0)⁻¹ * (g 0)⁻¹) := by
      rw [inv_of_neg]; grind
    rw [k] at this; exact this

theorem rate_div {f g : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) (z : g 0 ≠ 0) :
    HasRate (fun h => f h / g h) ((r - f 0 / g 0 * s) / g 0) := by
  have := rate_mul p (rate_inv q z)
  have k : r * (g 0)⁻¹ + f 0 * -(s * (g 0)⁻¹ * (g 0)⁻¹) = (r - f 0 / g 0 * s) / g 0 := by
    simp only [Rat.div_def]; grind
  simp only [Rat.div_def] at *
  rw [← k]; exact this

/-- A value that differs from where the path goes on is a jump, and a jump has no rate at all. -/
theorem jump_has_no_rate {f g : Rat → Rat} {s : Rat} (q : HasRate g s) (n : Near fun h => f h = g h)
    (z : f 0 ≠ g 0) : ¬ ∃ r, HasRate f r := by
  intro ⟨r, p⟩
  have key : ∀ d : Rat, 0 < d → ¬ Within (f 0 - g 0) d → (d + d < (if f 0 < g 0 then g 0 - f 0 else f 0 - g 0)) → False := by
    intro d hd _ hs
    obtain ⟨x, hx, H⟩ := ((near_start p hd).and (near_start q hd)).and n
    obtain ⟨⟨a, b⟩, c⟩ := H (x / 2) (by grind) (by grind)
    unfold Within at a b
    split at hs <;> grind
  apply key ((if f 0 < g 0 then g 0 - f 0 else f 0 - g 0) / 4) <;> (try unfold Within) <;> split <;> grind

theorem floor_is {x : Rat} {n : Int} (a : (n : Rat) ≤ x) (b : x < n + 1) : x.floor = n := by
  have h1 : n ≤ x.floor := Rat.le_floor_iff.mpr a
  have h2 : x.floor < n + 1 := Rat.floor_lt_iff.mpr (by push_cast; exact b)
  omega

/-! ### Why the reason `at-base` has a rate -/

/-- Where two faces that lie apart meet in an edge, moving the edge adds a sliver: as wide as the edge has moved, as
high as the faces are apart there. Both start at zero, so no volume changes to first order, wherever the edge goes. -/
theorem edge_adds_nothing {width apart : Rat → Rat} {r s : Rat} (w : HasRate width r) (a : HasRate apart s)
    (w0 : width 0 = 0) (a0 : apart 0 = 0) : HasRate (fun h => width h * apart h) 0 := by
  have m := rate_mul w a
  rw [w0, a0] at m
  have e : r * 0 + 0 * s = 0 := by grind
  exact e ▸ m

/-- Two faces that are one over an area, and part: what is between them counts on one side only, so the volume has the
rate `area * r` on that side. -/
theorem one_face_parts {apart : Rat → Rat} {r : Rat} (area : Rat) (a : HasRate apart r) (a0 : apart 0 = 0) (hr : 0 < r) :
    HasRate (fun h => area * max 0 (apart h)) (area * r) := by
  have m := rate_mul (rate_const area) a
  have e : 0 * apart 0 + area * r = area * r := by grind
  refine rate_congr (e ▸ m) ?_ ((goes_above a a0 hr).mono fun h _ p => ?_)
  · simp [a0]; grind
  · have : max 0 (apart h) = apart h := by grind
    simp only [this]

/-- Where they part the other way it has none, so such a parameter has no one rate: its reason is `equality`. -/
theorem one_face_covers {apart : Rat → Rat} {r : Rat} (area : Rat) (a : HasRate apart r) (a0 : apart 0 = 0) (hr : r < 0) :
    HasRate (fun h => area * max 0 (apart h)) 0 := by
  have n := goes_above (rate_neg a) (by simp [a0]) (by grind)
  refine rate_congr (rate_const 0) ?_ (n.mono fun h _ p => ?_)
  · simp [a0]; grind
  · have : max 0 (apart h) = 0 := by grind
    simp [this]

/-! ### The instructions, and the rules of `rates.ts` -/

/-- Towards zero, as `Math.trunc`. -/
def trunc (q : Rat) : Int := if 0 ≤ q then q.floor else -(-q).floor

/-- The nearest whole number, halves up, as `Math.round`. -/
def round (q : Rat) : Int := (q + 1 / 2).floor

inductive Op where
  | add | sub | mul | div | neg | abs | min | max | sel | floor | mod
  deriving DecidableEq, Repr

def arity : Op → Nat
  | .neg | .abs | .floor => 1
  | .sel => 3
  | _ => 2

def apply (op : Op) (a b c : Rat) : Rat :=
  match op with
  | .add => a + b
  | .sub => a - b
  | .mul => a * b
  | .div => a / b
  | .neg => -a
  | .abs => if a < 0 then -a else a
  | .min => if a < b then a else b
  | .max => if b < a then a else b
  | .sel => if 0 < a then b else c
  | .floor => a.floor
  | .mod => a - trunc (a / b) * b

/-- One operand on one side of the point. A rate of `none` is the `NaN` of the code. -/
structure Operand where
  value : Rat
  rate : Option Rat
  moves : Bool
  deriving Repr

/-- What the code holds of an operand is true of the path it takes. -/
structure Follows (f : Rat → Rat) (o : Operand) : Prop where
  value : f 0 = o.value
  still : o.moves = false → ∀ h, f h = f 0
  rate : ∀ r, o.rate = some r → HasRate f r

/-- `partials`: the slopes, or `none` at a corner, a jump or the edge of the domain. -/
def slopes (op : Op) (a b : Rat) : Option (Rat × Rat × Rat) :=
  match op with
  | .add => some (1, 1, 0)
  | .sub => some (1, -1, 0)
  | .mul => some (b, a, 0)
  | .div => if b = 0 then none else some (1 / b, -(a / b / b), 0)
  | .neg => some (-1, 0, 0)
  | .abs => if a = 0 then none else some (if 0 < a then 1 else -1, 0, 0)
  | .min => if a = b then none else some (if a < b then (1, 0, 0) else (0, 1, 0))
  | .max => if a = b then none else some (if b < a then (1, 0, 0) else (0, 1, 0))
  | .sel => if a = 0 then none else some (if 0 < a then (0, 1, 0) else (0, 0, 1))
  | .floor => if a = round a then none else some (0, 0, 0)
  | .mod =>
    if b = 0 ∨ (a / b = round (a / b) ∧ round (a / b) ≠ 0) then none else some (1, -(trunc (a / b) : Rat), 0)

/-- `cornerRate`. -/
def cornerRate (op : Op) (a b c : Operand) : Option Rat :=
  a.rate.bind fun r =>
  match op with
  | .abs => some (if r < 0 then -r else r)
  | .min => b.rate.map fun s => if r < s then r else s
  | .max => b.rate.map fun s => if s < r then r else s
  | .sel =>
    if a.moves = false then (if 0 < a.value then b.rate else c.rate)
    else if r = 0 then (if b.value = c.value ∧ b.rate = c.rate then c.rate else none)
    else if b.value = c.value ∨ (0 < r ↔ 0 < a.value) then (if 0 < r then b.rate else c.rate)
    else none
  | .floor => if (0 < r ↔ round a.value ≤ a.value.floor) ∧ r ≠ 0 then some 0 else none
  | .mod =>
    if b.value = 0 then none
    else b.rate.bind fun s =>
      let turns := round (a.value / b.value)
      let whole := trunc (a.value / b.value)
      let past := r - turns * s
      if past ≠ 0 ∧ ((0 < past ↔ 0 < a.value) ↔ whole = turns) then some (r - whole * s) else none
  | _ => none

/-- What one operand adds through its slope: nothing when it stands still or is not read. -/
def through (slope : Rat) (o : Operand) (unread : Bool) : Option Rat :=
  if o.moves = false ∨ unread = true then some 0 else o.rate.map (slope * ·)

/-- Whether the slot moves the result: the branch that `sel` does not take is not read. -/
def movesOf (op : Op) (a b c : Operand) : Bool :=
  a.moves || (b.moves && !(op == .sel && !decide (0 < a.value))) || (c.moves && !(op == .sel && decide (0 < a.value)))

/-- One step of `scalarRates`. -/
def stepRate (op : Op) (a b c : Operand) : Option Rat :=
  if movesOf op a b c = false then some 0
  else match slopes op a.value b.value with
    | some (x, y, z) => do
      let r ← through x a false
      let s ← through y b (op == .sel && !decide (0 < a.value))
      let t ← through z c (op == .sel && decide (0 < a.value))
      some (r + s + t)
    | none => cornerRate op a b c

/-! ### The rules are right -/

theorem Follows.zero {f : Rat → Rat} {o : Operand} (p : Follows f o) (m : o.moves = false) : HasRate f 0 :=
  rate_congr (rate_const (f 0)) rfl ⟨1, by decide, fun h _ _ => p.still m h⟩

theorem trunc_eq {q : Rat} {n : Int} (H : (0 ≤ q ∧ (n : Rat) ≤ q ∧ q < n + 1) ∨ (q < 0 ∧ q ≤ n ∧ (n : Rat) - 1 < q)) :
    trunc q = n := by
  unfold trunc
  rcases H with ⟨a, b, c⟩ | ⟨a, b, c⟩
  · rw [ite_eq_left a]; exact floor_is b c
  · rw [ite_eq_right (by grind)]
    have := floor_is (x := -q) (n := -n) (by push_cast; grind) (by push_cast; grind)
    omega

theorem floor_bounds (q : Rat) : (q.floor : Rat) ≤ q ∧ q < q.floor + 1 := by
  refine ⟨Rat.le_floor_iff.mp (Int.le_refl _), ?_⟩
  have := Rat.floor_lt_iff (x := q.floor + 1) (a := q) |>.mp (by omega)
  push_cast at this; exact this

theorem round_whole (n : Int) : round n = n := floor_is (by grind) (by grind)

/-- Away from a whole number the floor of a path stays. -/
theorem floor_stays {q : Rat → Rat} {r : Rat} (p : HasRate q r) (z : q 0 ≠ (q 0).floor) :
    Near fun h => (q h).floor = (q 0).floor := by
  have ⟨a, b⟩ := floor_bounds (q 0)
  have l : 0 < q 0 - (q 0).floor := by grind
  have u : 0 < (q 0).floor + 1 - q 0 := by grind
  refine ((near_start p (share_pos l (by decide : (0:Rat) < 2))).and
    (near_start p (share_pos u (by decide : (0:Rat) < 2)))).mono fun h _ ⟨c, d⟩ => ?_
  unfold Within at c d
  exact floor_is (by grind) (by grind)

/-- So does the whole part, and at zero too. -/
theorem trunc_stays {q : Rat → Rat} {r : Rat} (p : HasRate q r) (z : q 0 = round (q 0) → round (q 0) = 0) :
    Near fun h => trunc (q h) = trunc (q 0) := by
  by_cases w : q 0 = 0
  · refine (near_start p (e := 1 / 2) (by grind)).mono fun h _ c => ?_
    have t : trunc (q 0) = 0 := trunc_eq (.inl (by rw [w]; refine ⟨by grind, by grind, by grind⟩))
    rw [t]; unfold Within at c
    by_cases s : 0 ≤ q h
    · exact trunc_eq (.inl ⟨s, by push_cast; grind, by push_cast; grind⟩)
    · exact trunc_eq (.inr ⟨by grind, by push_cast; grind, by push_cast; grind⟩)
  · have nw : ∀ n : Int, q 0 ≠ n := by
      intro n e
      have k := round_whole n
      rw [← e] at k
      have := z (by rw [k]; exact e)
      rw [k] at this; subst this; exact w (by rw [e]; rfl)
    by_cases s : 0 < q 0
    · refine ((floor_stays p (nw _)).and (stays_above p s)).mono fun h _ ⟨a, b⟩ => ?_
      unfold trunc; rw [ite_eq_left (by grind), ite_eq_left (by grind), a]
    · refine ((floor_stays (rate_neg p) (fun e => nw (-(-q 0).floor) (by push_cast; grind))).and
        (stays_above (rate_neg p) (by grind))).mono fun h _ ⟨a, b⟩ => ?_
      unfold trunc; rw [ite_eq_right (by grind), ite_eq_right (by grind), a]

/-- From a whole number away from zero the whole part stays. -/
theorem trunc_away {q : Rat → Rat} {r : Rat} {n : Int} (p : HasRate q r) (e : q 0 = n)
    (z : (0 < n ∧ 0 < r) ∨ (n < 0 ∧ r < 0)) : Near fun h => trunc (q h) = n := by
  have s := near_start p (e := 1 / 2) (by grind)
  rcases z with ⟨a, b⟩ | ⟨a, b⟩
  · have g := goes_above (rate_sub p (rate_const (q 0))) (by grind) (by grind : 0 < r - 0)
    refine (s.and g).mono fun h _ ⟨c, d⟩ => ?_
    have : (0 : Rat) < n := by exact_mod_cast a
    unfold Within at c
    exact trunc_eq (.inl ⟨by grind, by grind, by grind⟩)
  · have g := goes_above (rate_sub (rate_const (q 0)) p) (by grind) (by grind : 0 < 0 - r)
    refine (s.and g).mono fun h _ ⟨c, d⟩ => ?_
    have : (n : Rat) < 0 := by exact_mod_cast a
    unfold Within at c
    exact trunc_eq (.inr ⟨by grind, by grind, by grind⟩)

/-- Two paths that start together with one rate: whichever is taken where, the rate is that. -/
theorem rate_either {f g : Rat → Rat} {r : Rat} (P : Rat → Prop) [DecidablePred P] (p : HasRate f r) (q : HasRate g r)
    (z : f 0 = g 0) : HasRate (fun h => if P h then f h else g h) r := by
  intro e he
  refine ((p e he).and (q e he)).mono fun h _ ⟨a, b⟩ => ?_
  show Within ((if P h then f h else g h) - (if P 0 then f 0 else g 0) - r * h) (e * h)
  rw [z, ite_self]; split
  · rw [z] at a; exact a
  · exact b

theorem through_sound {f : Rat → Rat} {o : Operand} {x r : Rat} (p : Follows f o) (e : through x o false = some r) :
    ∃ s, HasRate f s ∧ r = x * s := by
  unfold through at e
  split at e
  · next m => exact ⟨0, p.zero (by simpa using m), by simp at e; grind⟩
  · cases k : o.rate with
    | none => rw [k] at e; simp at e
    | some s => rw [k] at e; simp at e; exact ⟨s, p.rate s k, e.symm⟩

theorem through_unread {o : Operand} {x r : Rat} (e : through x o true = some r) : r = 0 := by
  unfold through at e; simp at e; exact e.symm

theorem through_none {o : Operand} {x r : Rat} (m : o.moves = false) (u : Bool) (e : through x o u = some r) : r = 0 := by
  unfold through at e; simp [m] at e; exact e.symm

/-- What decides whether a comparison keeps its outcome. -/
theorem order_stays {f g : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) (z : f 0 < g 0) :
    Near fun h => f h < g h :=
  (stays_above (rate_sub q p) (by grind)).mono fun h _ a => by grind

theorem order_opens {f g : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) (z : f 0 = g 0) (l : r < s) :
    Near fun h => f h < g h :=
  (goes_above (rate_sub q p) (by grind) (by grind)).mono fun h _ a => by grind

theorem corner_sound {f g k : Rat → Rat} {a b c : Operand} {op : Op} {r : Rat} (pa : Follows f a) (pb : Follows g b)
    (pc : Follows k c) (z : slopes op a.value b.value = none) (e : cornerRate op a b c = some r) :
    HasRate (fun h => apply op (f h) (g h) (k h)) r := by
  unfold cornerRate at e
  cases ka : a.rate with
  | none => rw [ka] at e; simp at e
  | some ra =>
  have ha := pa.rate ra ka
  have va := pa.value
  have vb := pb.value
  have vc := pc.value
  rw [ka] at e
  cases op <;> simp only [Option.bind_some, reduceCtorEq] at e
  case abs =>
    have v0 : a.value = 0 := by unfold slopes at z; simp at z; exact z
    simp only [Option.some.injEq] at e
    simp only [apply]
    by_cases s : ra < 0
    · rw [ite_eq_left s] at e; subst e
      refine rate_congr (rate_neg ha) (by grind) ?_
      exact (goes_above (rate_neg ha) (by grind) (by grind)).mono fun h _ w => by grind
    · rw [ite_eq_right s] at e; subst e
      by_cases s0 : ra = 0
      · subst s0
        have n := rate_neg ha
        exact rate_either (fun h => f h < 0) (by simpa using n) ha (by grind)
      · refine rate_congr ha (by grind) ?_
        exact (goes_above ha (by grind) (by grind)).mono fun h _ w => by grind
  case min =>
    cases kb : b.rate with
    | none => rw [kb] at e; simp at e
    | some rb =>
    have hb := pb.rate rb kb
    have v0 : a.value = b.value := by unfold slopes at z; simp at z; exact z
    rw [kb] at e; simp only [Option.map_some, Option.some.injEq] at e
    simp only [apply]
    by_cases s : ra < rb
    · rw [ite_eq_left s] at e; subst e
      exact rate_congr ha (by grind) ((order_opens ha hb (by grind) s).mono fun h _ w => by grind)
    · rw [ite_eq_right s] at e; subst e
      by_cases s0 : ra = rb
      · subst s0; exact rate_either (fun h => f h < g h) ha hb (by grind)
      · exact rate_congr hb (by grind) ((order_opens hb ha (by grind) (by grind)).mono fun h _ w => by grind)
  case max =>
    cases kb : b.rate with
    | none => rw [kb] at e; simp at e
    | some rb =>
    have hb := pb.rate rb kb
    have v0 : a.value = b.value := by unfold slopes at z; simp at z; exact z
    rw [kb] at e; simp only [Option.map_some, Option.some.injEq] at e
    simp only [apply]
    by_cases s : rb < ra
    · rw [ite_eq_left s] at e; subst e
      exact rate_congr ha (by grind) ((order_opens hb ha (by grind) s).mono fun h _ w => by grind)
    · rw [ite_eq_right s] at e; subst e
      by_cases s0 : rb = ra
      · subst s0; exact rate_either (fun h => g h < f h) ha hb (by grind)
      · exact rate_congr hb (by grind) ((order_opens ha hb (by grind) (by grind)).mono fun h _ w => by grind)
  case sel =>
    have v0 : a.value = 0 := by unfold slopes at z; simp at z; exact z
    have n0 : ¬ (0 : Rat) < 0 := by grind
    simp only [apply]
    simp only [v0, n0, ite_false, iff_false] at e
    split at e
    · next m =>
      refine rate_congr (pc.rate r e) (by grind) ⟨1, by decide, fun h _ _ => ?_⟩
      have := pa.still m h; grind
    · split at e
      · next m s0 =>
        split at e
        · next j => exact rate_either (fun h => 0 < f h) (pb.rate r (by rw [j.2]; exact e)) (pc.rate r e) (by grind)
        · simp at e
      · next m s0 =>
        split at e
        · next j =>
          split at e
          · next s =>
            have jj : b.value = c.value := by grind
            exact rate_congr (pb.rate r e) (by grind) ((goes_above ha (by grind) s).mono fun h _ w => by grind)
          · next s =>
            exact rate_congr (pc.rate r e) (by grind)
              ((goes_above (rate_neg ha) (by grind) (by grind)).mono fun h _ w => by grind)
        · simp at e
  case floor =>
    have v0 : a.value = round a.value := by unfold slopes at z; simp at z; exact z
    split at e
    · next j =>
      simp only [Option.some.injEq] at e; subst e
      have fl : a.value.floor = round a.value := by
        have := floor_is (x := a.value) (n := round a.value) (by grind) (by grind); exact this
      have up : 0 < ra := j.1.mpr (by omega)
      have f0 : (f 0).floor = round a.value := by rw [va]; exact fl
      simp only [apply]
      refine rate_congr (rate_const (round a.value : Rat)) (by rw [f0]) ?_
      refine ((near_start ha (e := 1 / 2) (by grind)).and (goes_above (rate_sub ha (rate_const (f 0))) (by grind)
        (by grind : 0 < ra - 0))).mono fun h _ ⟨s, t⟩ => ?_
      unfold Within at s
      have := floor_is (x := f h) (n := round a.value) (by grind) (by grind)
      rw [this]
    · simp at e
  case mod =>
    split at e
    · simp at e
    · next b0 =>
      cases kb : b.rate with
      | none => rw [kb] at e; simp at e
      | some rb =>
      have hb := pb.rate rb kb
      rw [kb] at e; simp only [Option.bind_some] at e
      have v0 : a.value / b.value = round (a.value / b.value) ∧ round (a.value / b.value) ≠ 0 := by
        unfold slopes at z; simp [b0] at z; exact z
      split at e
      · next j =>
        simp only [Option.some.injEq] at e
        obtain ⟨v1, v2⟩ := v0
        generalize hn : round (a.value / b.value) = n at *
        have tr : trunc (a.value / b.value) = n := by
          rcases Int.lt_or_lt_of_ne v2 with l | l
          · have : (n : Rat) < 0 := by exact_mod_cast l
            exact trunc_eq (.inr ⟨by grind, by grind, by grind⟩)
          · have : (0 : Rat) < n := by exact_mod_cast l
            exact trunc_eq (.inl ⟨by grind, by grind, by grind⟩)
        rw [tr] at e j
        have g0 : g 0 ≠ 0 := by rw [vb]; exact b0
        have hq := rate_div ha hb g0
        have q0 : f 0 / g 0 = n := by rw [va, vb]; exact v1
        rw [q0] at hq
        have ab : a.value = n * b.value := by rw [← v1]; grind
        have away := j.2.mpr rfl
        have past : ra - n * rb ≠ 0 := j.1
        have sign : (0 < n ∧ 0 < (ra - n * rb) / g 0) ∨ (n < 0 ∧ (ra - n * rb) / g 0 < 0) := by
          generalize ra - n * rb = p at away past
          rw [vb]; generalize b.value = y at *
          have cast : ∀ m : Int, 0 < m → (0 : Rat) < m := fun m l => by exact_mod_cast l
          have quo : ∀ u w : Rat, 0 < u → 0 < w → 0 < u / w := fun u w hu hw => share_pos hu hw
          have flip : ∀ u w : Rat, u / w = -u / -w := by intro u w; rw [Rat.div_def, Rat.div_def, inv_of_neg]; grind
          have flop : ∀ u w : Rat, u / w = -(-u / w) := by intro u w; grind
          rcases Int.lt_or_lt_of_ne v2 with l | l
          · right; refine ⟨l, ?_⟩
            have nn := cast (-n) (by omega)
            push_cast at nn
            by_cases y0 : 0 < y
            · have := Rat.mul_pos nn y0
              have := quo (-p) y (by grind) y0; rw [flop]; grind
            · have := Rat.mul_pos nn (by grind : 0 < -y)
              have := quo p (-y) (by grind) (by grind); rw [flip, flop, ← flip]; have := flip (-p) y; grind
          · left; refine ⟨l, ?_⟩
            have nn := cast n l
            by_cases y0 : 0 < y
            · have := Rat.mul_pos nn y0
              exact quo p y (by grind) y0
            · have := Rat.mul_pos nn (by grind : 0 < -y)
              rw [flip]; exact quo (-p) (-y) (by grind) (by grind)
        subst e
        have line := rate_sub ha (rate_mul (rate_const (n : Rat)) hb)
        have k1 : ra - (0 * g 0 + n * rb) = ra - n * rb := by grind
        rw [k1] at line
        simp only [apply]
        refine rate_congr line (by rw [va, vb, tr]) ?_
        exact (trunc_away hq q0 sign).mono fun h _ w => by rw [w]
      · simp at e

theorem movesOf_still {f g k : Rat → Rat} {a b c : Operand} {op : Op} (pa : Follows f a) (pb : Follows g b)
    (pc : Follows k c) (m : movesOf op a b c = false) (h : Rat) :
    apply op (f h) (g h) (k h) = apply op (f 0) (g 0) (k 0) := by
  simp only [movesOf, Bool.or_eq_false_iff] at m
  obtain ⟨⟨ma, mb⟩, mc⟩ := m
  rw [pa.still ma h]
  by_cases s : op = .sel
  · subst s
    have va := pa.value
    simp only [apply, va]
    by_cases t : 0 < a.value
    · simp only [t, ite_true]; exact pb.still (by simpa [t] using mb) h
    · simp only [t, ite_false]; exact pc.still (by simpa [t] using mc) h
  · have n : (op == Op.sel) = false := by simpa using s
    rw [pb.still (by simpa [n] using mb) h, pc.still (by simpa [n] using mc) h]

/-- Every rate that a step gives is the rate of its result on that side. -/
theorem step_sound {f g k : Rat → Rat} {a b c : Operand} {op : Op} {r : Rat} (pa : Follows f a) (pb : Follows g b)
    (pc : Follows k c) (e : stepRate op a b c = some r) : HasRate (fun h => apply op (f h) (g h) (k h)) r := by
  unfold stepRate at e
  split at e
  · next m =>
    simp only [Option.some.injEq] at e; subst e
    exact rate_congr (rate_const (apply op (f 0) (g 0) (k 0))) rfl
      ⟨1, by decide, fun h _ _ => movesOf_still pa pb pc m h⟩
  · split at e
    · next x y w sl =>
      simp only [Option.bind_eq_bind, Option.bind_eq_some_iff, Option.some.injEq] at e
      obtain ⟨u, eu, v, ev, t, et, rfl⟩ := e
      have va := pa.value
      have vb := pb.value
      have vc := pc.value
      by_cases sl? : op = .sel
      · subst sl?
        simp only [slopes] at sl
        split at sl
        · simp at sl
        · next a0 =>
          simp only [beq_self_eq_true, Bool.true_and] at ev et
          obtain ⟨ra, ha, ru⟩ := through_sound pa eu
          simp only [apply]
          by_cases s : 0 < a.value
          · simp [s] at sl ev et
            obtain ⟨rfl, rfl, rfl⟩ := sl
            obtain ⟨rb, hb, rv⟩ := through_sound pb ev
            have rt := through_unread et
            have : u + v + t = rb := by grind
            rw [this]
            exact rate_congr hb (by grind) ((stays_above ha (by grind)).mono fun h _ l => by grind)
          · simp [s] at sl ev et
            obtain ⟨rfl, rfl, rfl⟩ := sl
            obtain ⟨rc, hc, rt⟩ := through_sound pc et
            have rv := through_unread ev
            have : u + v + t = rc := by grind
            rw [this]
            exact rate_congr hc (by grind) ((stays_above (rate_neg ha) (by grind)).mono fun h _ l => by grind)
      · have ns : (op == Op.sel) = false := by simpa using sl?
        simp only [ns, Bool.false_and] at ev et
        obtain ⟨ra, ha, ru⟩ := through_sound pa eu
        obtain ⟨rb, hb, rv⟩ := through_sound pb ev
        obtain ⟨rc, hc, rt⟩ := through_sound pc et
        cases op <;> simp only [slopes] at sl
        case sel => exact absurd rfl sl?
        case add =>
          simp at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
          have := rate_add ha hb
          simp only [apply]; have k : u + v + t = ra + rb := by grind
          rw [k]; exact this
        case sub =>
          simp at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
          have := rate_sub ha hb
          simp only [apply]; have k : u + v + t = ra - rb := by grind
          rw [k]; exact this
        case mul =>
          simp at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
          have := rate_mul ha hb
          simp only [apply]; have k : u + v + t = ra * g 0 + f 0 * rb := by grind
          rw [k]; exact this
        case neg =>
          simp at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
          have := rate_neg ha
          simp only [apply]; have k : u + v + t = -ra := by grind
          rw [k]; exact this
        case div =>
          split at sl
          · simp at sl
          · next b0 =>
            simp at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
            have := rate_div ha hb (by rw [vb]; exact b0)
            simp only [apply]
            have k : u + v + t = (ra - f 0 / g 0 * rb) / g 0 := by rw [va, vb]; simp only [Rat.div_def] at *; grind
            rw [k]; exact this
        case abs =>
          split at sl
          · simp at sl
          · next a0 =>
            simp only [Option.some.injEq, Prod.mk.injEq] at sl; obtain ⟨sx, rfl, rfl⟩ := sl
            simp only [apply]
            by_cases s : 0 < a.value
            · have k : u + v + t = ra := by grind
              rw [k]; exact rate_congr ha (by grind) ((stays_above ha (by grind)).mono fun h _ l => by grind)
            · have k : u + v + t = -ra := by grind
              rw [k]
              exact rate_congr (rate_neg ha) (by grind)
                ((stays_above (rate_neg ha) (by grind)).mono fun h _ l => by grind)
        case min =>
          split at sl
          · simp at sl
          · next a0 =>
            simp only [apply]
            by_cases s : a.value < b.value
            · simp [s] at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
              have k : u + v + t = ra := by grind
              rw [k]; exact rate_congr ha (by grind) ((order_stays ha hb (by grind)).mono fun h _ l => by grind)
            · simp [s] at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
              have k : u + v + t = rb := by grind
              rw [k]; exact rate_congr hb (by grind) ((order_stays hb ha (by grind)).mono fun h _ l => by grind)
        case max =>
          split at sl
          · simp at sl
          · next a0 =>
            simp only [apply]
            by_cases s : b.value < a.value
            · simp [s] at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
              have k : u + v + t = ra := by grind
              rw [k]; exact rate_congr ha (by grind) ((order_stays hb ha (by grind)).mono fun h _ l => by grind)
            · simp [s] at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
              have k : u + v + t = rb := by grind
              rw [k]; exact rate_congr hb (by grind) ((order_stays ha hb (by grind)).mono fun h _ l => by grind)
        case floor =>
          split at sl
          · simp at sl
          · next a0 =>
            simp at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
            have k : u + v + t = 0 := by grind
            rw [k]; simp only [apply]
            refine rate_congr (rate_const ((f 0).floor : Rat)) rfl ((floor_stays ha ?_).mono fun h _ l => by rw [l])
            intro w; rw [va] at w; apply a0
            have := round_whole a.value.floor; rw [← w] at this; rw [this]; exact w
        case mod =>
          split at sl
          · simp at sl
          · next a0 =>
            simp only [Option.some.injEq, Prod.mk.injEq] at sl; obtain ⟨rfl, rfl, rfl⟩ := sl
            have b0 : b.value ≠ 0 := fun w => a0 (.inl w)
            have hq := rate_div ha hb (by rw [vb]; exact b0)
            have ts := trunc_stays hq (by
              simp only [va, vb]; intro w
              exact Classical.byContradiction fun n => a0 (.inr ⟨w, n⟩))
            simp only [va, vb] at ts
            have line := rate_sub ha (rate_mul (rate_const (trunc (a.value / b.value) : Rat)) hb)
            have k : u + v + t = ra - (0 * g 0 + (trunc (a.value / b.value) : Rat) * rb) := by grind
            rw [k]; simp only [apply]
            exact rate_congr line (by rw [va, vb]) (ts.mono fun h _ w => by rw [w])
    · next z => exact corner_sound pa pb pc z e

/-- A value that `floor` drops at once has no rate, so `none` is the only right answer there. -/
theorem floor_falls {f : Rat → Rat} {r : Rat} {n : Int} (p : HasRate f r) (z : f 0 = n) (s : r < 0) :
    ¬ ∃ t, HasRate (fun h => ((f h).floor : Rat)) t := by
  refine jump_has_no_rate (rate_const ((n : Rat) - 1)) ?_ (by simp only [z, floor_is (x := (n : Rat)) (n := n) (by grind) (by grind)]; grind)
  refine ((near_start p (e := 1 / 2) (by grind)).and (goes_above (rate_sub (rate_const (f 0)) p) (by grind)
    (by grind : 0 < 0 - r))).mono fun h _ ⟨a, b⟩ => ?_
  unfold Within at a
  have := floor_is (x := f h) (n := n - 1) (by push_cast; grind) (by push_cast; grind)
  rw [this]; push_cast; rfl

/-- Nor has a choice that changes over to a branch with another value. -/
theorem sel_jumps {f g k : Rat → Rat} {r s : Rat} (p : HasRate f r) (q : HasRate g s) (z : f 0 = 0) (l : 0 < r)
    (j : g 0 ≠ k 0) : ¬ ∃ t, HasRate (fun h => apply .sel (f h) (g h) (k h)) t := by
  refine jump_has_no_rate q ?_ (by simp only [apply, z]; grind)
  exact (goes_above p z l).mono fun h _ a => by simp only [apply]; grind

/-! ### The forward sweep over a program -/

inductive Instr where
  | const (value : Rat)
  | slot (index : Nat)
  | op (code : Op) (a b c : Nat)
  deriving Repr

/-- Register `i` of the first `arity` operands; the rest of an instruction is not read. -/
def valueAt (regs : List Rat) (code : Op) (position i : Nat) : Rat :=
  if position < arity code then regs.getD i 0 else 0

def stepValue (slots : Nat → Rat) (regs : List Rat) : Instr → Rat
  | .const v => v
  | .slot i => slots i
  | .op code a b c => apply code (valueAt regs code 0 a) (valueAt regs code 1 b) (valueAt regs code 2 c)

def run (slots : Nat → Rat) (program : List Instr) : List Rat :=
  program.foldl (fun regs i => regs ++ [stepValue slots regs i]) []

def still : Operand := ⟨0, some 0, false⟩

def operandAt (regs : List Operand) (code : Op) (position i : Nat) : Operand :=
  if position < arity code then regs.getD i still else still

/-- `scalarRates`: slot `slot` moves by `way`, 1 or -1, for one unit. -/
def stepOperand (slots : Nat → Rat) (slot : Nat) (way : Rat) (regs : List Operand) : Instr → Operand
  | .const v => ⟨v, some 0, false⟩
  | .slot i => ⟨slots i, some (if i = slot then way else 0), decide (i = slot)⟩
  | .op code a b c =>
    let x := operandAt regs code 0 a
    let y := operandAt regs code 1 b
    let z := operandAt regs code 2 c
    ⟨apply code x.value y.value z.value, stepRate code x y z, movesOf code x y z⟩

def sweep (slots : Nat → Rat) (slot : Nat) (way : Rat) (program : List Instr) : List Operand :=
  program.foldl (fun regs i => regs ++ [stepOperand slots slot way regs i]) []

/-- The slots after a move of `h`. -/
def moved (slots : Nat → Rat) (slot : Nat) (way h : Rat) (i : Nat) : Rat :=
  if i = slot then slots i + way * h else slots i

def Tracks (regs : Rat → List Rat) (ops : List Operand) : Prop :=
  (∀ h, (regs h).length = ops.length) ∧ ∀ n, Follows (fun h => (regs h).getD n 0) (ops.getD n still)

theorem still_follows : Follows (fun _ => 0) still :=
  ⟨rfl, fun _ _ => rfl, fun r e => by simp only [still, Option.some.injEq] at e; subst e; exact rate_const 0⟩

theorem Tracks.operand {regs : Rat → List Rat} {ops : List Operand} (t : Tracks regs ops) (code : Op)
    (position i : Nat) : Follows (fun h => valueAt (regs h) code position i) (operandAt ops code position i) := by
  unfold valueAt operandAt
  split
  · exact t.2 i
  · exact still_follows

theorem step_tracks {regs : Rat → List Rat} {ops : List Operand} (t : Tracks regs ops) (slots : Nat → Rat)
    (slot : Nat) (way : Rat) (i : Instr) :
    Tracks (fun h => regs h ++ [stepValue (moved slots slot way h) (regs h) i])
      (ops ++ [stepOperand slots slot way ops i]) := by
  have new : Follows (fun h => stepValue (moved slots slot way h) (regs h) i) (stepOperand slots slot way ops i) := by
    cases i with
    | const v =>
      exact ⟨rfl, fun _ _ => rfl, fun r e => by
        simp only [stepOperand, Option.some.injEq] at e; subst e; exact rate_const v⟩
    | slot j =>
      simp only [stepValue, stepOperand, moved]
      by_cases s : j = slot
      · simp only [s, ite_true, decide_true]
        exact ⟨by grind, by simp, fun r e => by simp only [Option.some.injEq] at e; subst e; exact rate_slot _ _⟩
      · simp only [s, ite_false, decide_false]
        exact ⟨rfl, fun _ _ => rfl, fun r e => by simp only [Option.some.injEq] at e; subst e; exact rate_const _⟩
    | op code a b c =>
      have pa := t.operand code 0 a
      have pb := t.operand code 1 b
      have pc := t.operand code 2 c
      refine ⟨?_, fun m h => ?_, fun r e => step_sound pa pb pc e⟩
      · simp only [stepValue, stepOperand]; rw [pa.value, pb.value, pc.value]
      · exact movesOf_still pa pb pc m h
  refine ⟨fun h => by simp [t.1 h], fun n => ?_⟩
  by_cases l : n < ops.length
  · have e : (ops ++ [stepOperand slots slot way ops i]).getD n still = ops.getD n still := by
      simp [List.getD, List.getElem?_append_left l]
    have e' : ∀ h, (regs h ++ [stepValue (moved slots slot way h) (regs h) i]).getD n 0 = (regs h).getD n 0 := by
      intro h; simp [List.getD, List.getElem?_append_left (by rw [t.1 h]; exact l : n < (regs h).length)]
    simp only [e, e']; exact t.2 n
  · by_cases q : n = ops.length
    · subst q
      have e' : ∀ h, (regs h ++ [stepValue (moved slots slot way h) (regs h) i]).getD ops.length 0 =
          stepValue (moved slots slot way h) (regs h) i := by
        intro h; rw [← t.1 h]; simp [List.getD]
      have e : (ops ++ [stepOperand slots slot way ops i]).getD ops.length still = stepOperand slots slot way ops i := by
        simp [List.getD]
      simp only [e, e']; exact new
    · have e : (ops ++ [stepOperand slots slot way ops i]).getD n still = still := by
        simp only [List.getD]; rw [List.getElem?_eq_none (by simp; omega)]; rfl
      have e' : ∀ h, (regs h ++ [stepValue (moved slots slot way h) (regs h) i]).getD n 0 = 0 := by
        intro h; simp only [List.getD]; rw [List.getElem?_eq_none (by simp [t.1 h]; omega)]; rfl
      simp only [e, e']; exact still_follows

theorem sweep_tracks (slots : Nat → Rat) (slot : Nat) (way : Rat) (program : List Instr) :
    Tracks (fun h => run (moved slots slot way h) program) (sweep slots slot way program) := by
  have key : ∀ (program : List Instr) (regs : Rat → List Rat) (ops : List Operand), Tracks regs ops →
      Tracks (fun h => program.foldl (fun r i => r ++ [stepValue (moved slots slot way h) r i]) (regs h))
        (program.foldl (fun r i => r ++ [stepOperand slots slot way r i]) ops) := by
    intro program
    induction program with
    | nil => intro regs ops t; exact t
    | cons i rest ih => intro regs ops t; exact ih _ _ (step_tracks t slots slot way i)
  exact key program (fun _ => []) [] ⟨fun _ => rfl, fun n => by simpa using still_follows⟩

/-- A rate that the sweep gives for a register is that register's rate as the slot moves to that side. -/
theorem sweep_sound (slots : Nat → Rat) (slot : Nat) (way : Rat) (program : List Instr) (n : Nat) (r : Rat)
    (e : ((sweep slots slot way program).getD n still).rate = some r) :
    HasRate (fun h => (run (moved slots slot way h) program).getD n 0) r :=
  ((sweep_tracks slots slot way program).2 n).rate r e

/-! ### The backward sweep is the forward one, read the other way -/

/-- Where every step has slopes: a register and what it adds up, each a register and its slope. -/
abbrev Step := Nat × List (Nat × Rat)

def total (reads : List (Nat × Rat)) (x : Nat → Rat) : Rat := reads.foldr (fun (j, c) sum => c * x j + sum) 0

def push (steps : List Step) (x : Nat → Rat) : Nat → Rat :=
  steps.foldl (fun x (i, reads) k => if k = i then total reads x else x k) x

/-- `pullScalarRates`, which leaves `weights[i]` as it is: nothing later in the sweep reads it. -/
def pull (steps : List Step) (w : Nat → Rat) : Nat → Rat :=
  steps.foldr (fun (i, reads) w =>
    reads.foldr (fun (j, c) v k => if k = j then v k + c * w i else v k) (fun k => if k = i then 0 else w k)) w

def dot : Nat → (Nat → Rat) → (Nat → Rat) → Rat
  | 0, _, _ => 0
  | n + 1, w, x => dot n w x + w n * x n

theorem dot_write (n i : Nat) (v : Rat) (w x : Nat → Rat) : dot n w (fun k => if k = i then v else x k) =
    dot n (fun k => if k = i then 0 else w k) x + (if i < n then w i * v else 0) := by
  induction n with
  | zero => simp only [dot, Nat.not_lt_zero, ite_false]; grind
  | succ n ih =>
    simp only [dot, ih]
    by_cases e : n = i
    · subst e; simp
    · have : (i < n + 1) = (i < n) := by simp; omega
      simp only [e, ite_false, this]; grind

theorem dot_add (n j : Nat) (v : Rat) (w x : Nat → Rat) (l : j < n) :
    dot n (fun k => if k = j then w k + v else w k) x = dot n w x + v * x j := by
  have far : ∀ m, m ≤ j → dot m (fun k => if k = j then w k + v else w k) x = dot m w x := by
    intro m; induction m with
    | zero => intro _; rfl
    | succ m ih => intro q; simp only [dot, ih (by omega)]; rw [ite_eq_right (by omega)]
  induction n with
  | zero => omega
  | succ n ih =>
    simp only [dot]
    by_cases e : n = j
    · subst e; rw [far n (Nat.le_refl _)]; simp; grind
    · rw [ih (by omega)]; simp only [e, ite_false]; grind

theorem dot_reads (n : Nat) (h : Rat) (w x : Nat → Rat) (reads : List (Nat × Rat)) (l : ∀ r ∈ reads, r.1 < n) :
    dot n (reads.foldr (fun (j, c) v k => if k = j then v k + c * h else v k) w) x = dot n w x + h * total reads x := by
  induction reads with
  | nil => simp [total]; grind
  | cons r rest ih =>
    simp only [List.foldr_cons, total]
    rw [dot_add _ _ _ _ _ (l r (by simp)), ih fun q m => l q (by simp [m])]
    simp only [total]; grind

/-- The weighted sum of the rates is the sum of the slots' own rates by the weights that the backward sweep leaves. -/
theorem pull_push (n : Nat) (steps : List Step) (w x : Nat → Rat)
    (l : ∀ s ∈ steps, s.1 < n ∧ ∀ r ∈ s.2, r.1 < n) : dot n w (push steps x) = dot n (pull steps w) x := by
  induction steps generalizing x with
  | nil => rfl
  | cons s rest ih =>
    have ls := l s (by simp)
    simp only [push, List.foldl_cons, pull, List.foldr_cons]
    have := ih (fun k => if k = s.1 then total s.2 x else x k) fun q m => l q (by simp [m])
    simp only [push, pull] at this
    rw [this, dot_write, dot_reads _ _ _ _ _ ls.2, ite_eq_left ls.1]

/-! ### The search for how far a slot goes -/

def halve (holds : Rat → Bool) : Nat → Rat → Rat → Rat × Rat
  | 0, held, failed => (held, failed)
  | n + 1, held, failed =>
    let middle := (held + failed) / 2
    if holds middle then halve holds n middle failed else halve holds n held middle

def scan (holds : Rat → Bool) (halvings : Nat) : List Rat → Rat → Rat × Option Rat
  | [], held => (held, none)
  | next :: rest, held =>
    if holds next then scan holds halvings rest next
    else let (a, b) := halve holds halvings held next; (a, some b)

/-- `searchReach`. -/
def search (holds : Rat → Bool) : Rat × Option Rat :=
  scan holds 40 ((List.range 32).map fun (i : Nat) => (((i : Rat) + 1) / 32) * (((i : Rat) + 1) / 32)) 0

theorem halve_ends (holds : Rat → Bool) (n : Nat) (a b : Rat) (h : holds a = true) (f : holds b = false) :
    holds (halve holds n a b).1 = true ∧ holds (halve holds n a b).2 = false ∧
      ((halve holds n a b).2 - (halve holds n a b).1) * 2 ^ n = b - a := by
  induction n generalizing a b with
  | zero => exact ⟨h, f, by simp [halve]⟩
  | succ n ih =>
    simp only [halve]
    split
    · next m => have := ih _ _ m f; exact ⟨this.1, this.2.1, by rw [Rat.pow_succ]; grind⟩
    · next m => have := ih _ _ h (by simpa using m); exact ⟨this.1, this.2.1, by rw [Rat.pow_succ]; grind⟩

/-- The answer holds. With no stop every position tried held; with one, all before some position did, the stop is a
value that fails, and the two are the gap to the position before it apart, halved `n` times. -/
theorem scan_sound (holds : Rat → Bool) (n : Nat) (steps : List Rat) (held : Rat) (h : holds held = true) :
    holds (scan holds n steps held).1 = true ∧
    ((scan holds n steps held).2 = none → ∀ s ∈ steps, holds s = true) ∧
    ∀ f, (scan holds n steps held).2 = some f → holds f = false ∧
      ∃ before s after, steps = before ++ s :: after ∧ (∀ t ∈ before, holds t = true) ∧ holds s = false ∧
        (f - (scan holds n steps held).1) * 2 ^ n = s - (held :: before).getLast (by simp) := by
  induction steps generalizing held with
  | nil => simp [scan, h]
  | cons next rest ih =>
    simp only [scan]
    split
    · next m =>
      obtain ⟨a, b, c⟩ := ih next m
      refine ⟨a, fun q s i => ?_, fun f q => ?_⟩
      · rcases List.mem_cons.mp i with rfl | i
        · exact m
        · exact b q s i
      · obtain ⟨u, before, s, after, e, v, w, x⟩ := c f q
        refine ⟨u, next :: before, s, after, by simp [e], fun t i => ?_, w, by simpa using x⟩
        rcases List.mem_cons.mp i with rfl | i
        · exact m
        · exact v t i
    · next m =>
      have m : holds next = false := by simpa using m
      obtain ⟨a, b, c⟩ := halve_ends holds n held next h m
      refine ⟨a, by simp, fun f q => ?_⟩
      simp only [Option.some.injEq] at q; subst q
      exact ⟨b, [], next, rest, rfl, by simp, m, by simpa using c⟩

theorem search_sound (holds : Rat → Bool) (h : holds 0 = true) :
    holds (search holds).1 = true ∧ ∀ f, (search holds).2 = some f → holds f = false :=
  have s := scan_sound holds 40 ((List.range 32).map fun (i : Nat) => (((i : Rat) + 1) / 32) * (((i : Rat) + 1) / 32)) 0 h
  ⟨s.1, fun f q => (s.2.2 f q).1⟩
end Rates

#print axioms Rates.Near.and
#print axioms Rates.Near.mono
#print axioms Rates.Near.below
#print axioms Rates.within_add
#print axioms Rates.within_mul
#print axioms Rates.rate_unique
#print axioms Rates.rate_const
#print axioms Rates.rate_slot
#print axioms Rates.rate_congr
#print axioms Rates.rate_add
#print axioms Rates.rate_neg
#print axioms Rates.rate_sub
#print axioms Rates.near_start
#print axioms Rates.stays_above
#print axioms Rates.goes_above
#print axioms Rates.size
#print axioms Rates.share_pos
#print axioms Rates.share_mul
#print axioms Rates.within_self
#print axioms Rates.rate_mul
#print axioms Rates.rate_inv_pos
#print axioms Rates.inv_of_neg
#print axioms Rates.rate_inv
#print axioms Rates.rate_div
#print axioms Rates.jump_has_no_rate
#print axioms Rates.floor_is
#print axioms Rates.edge_adds_nothing
#print axioms Rates.one_face_parts
#print axioms Rates.one_face_covers
#print axioms Rates.Follows.zero
#print axioms Rates.trunc_eq
#print axioms Rates.floor_bounds
#print axioms Rates.round_whole
#print axioms Rates.floor_stays
#print axioms Rates.trunc_stays
#print axioms Rates.trunc_away
#print axioms Rates.rate_either
#print axioms Rates.through_sound
#print axioms Rates.through_unread
#print axioms Rates.through_none
#print axioms Rates.order_stays
#print axioms Rates.order_opens
#print axioms Rates.corner_sound
#print axioms Rates.movesOf_still
#print axioms Rates.step_sound
#print axioms Rates.floor_falls
#print axioms Rates.sel_jumps
#print axioms Rates.still_follows
#print axioms Rates.Tracks.operand
#print axioms Rates.step_tracks
#print axioms Rates.sweep_tracks
#print axioms Rates.sweep_sound
#print axioms Rates.dot_write
#print axioms Rates.dot_add
#print axioms Rates.dot_reads
#print axioms Rates.pull_push
#print axioms Rates.halve_ends
#print axioms Rates.scan_sound
#print axioms Rates.search_sound
