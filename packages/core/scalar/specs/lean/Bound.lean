import Rates

/-!
Bound — how far rounding may put the registers of a word program off (`packages/core/scalar/src/bound.ts`).

Beside the value `v` that the code computed stands a bound `e`, and `z` is the exact value. `core` mirrors the rule of each
instruction. Proved, over any ordered field, of which the real numbers are one: each rule is sound (`add_sound` to
`log_sound`, together `rule_sound`), and so, by induction over the program, every register is within its bound
(`program_sound`). A step that `planPreview` draws has every output within the limit and every guard of a rule or of the
topology truly above zero (`drawn_sound`). The three names are ways a register may stand in that induction, each with its guard
as the premise: a number of the script (`Stands.given`), an angle brought to its branch (`turn_sound`), and a point that a
Gauss-Newton solve found (`solved_sound`). Without its cut the rule of `atan2` is false (`fault_cut`).

Assumptions, each a field or a premise below.
- `Rounds`: one operation of `+ - * /` and `sqrt` is off by at most `u` of its result, `2^-53`; a number and zero make that
  number. No number is so small that it loses digits (underflow). `neg`, `abs`, `min`, `max`, `sel`, `floor` and `mod` are exact, and zeros have no sign; the code
  asks for a negative zero by itself.
- `Library`: what the functions of the library are. `sqrt`, `floor` and `trunc` are defined by it; of the others it holds the
  slopes that the rules use, and `Rounds` lets them be off by `2 u` of their result. `bound.test.ts` holds both against higher
  precision.
- `Kept`: the code computes `e` in doubles too. It takes twice the unit and lets the bound grow by `2^-48`, which is more
  than the operations of one rule lose (`grown_pays`).
- A constant of the program is exact: the program means the number that it holds.
- `solved_sound` is of first order, as `Root.lean` of `brep-lift` is, which proves its premise of the isolation.

The TypeScript is checked against `core` through the goldens that `RatesOracle.lean` writes (`bound.differential.test.ts`).
The namespace is that of the package's first module, which the runner's audit asks for.
-/
namespace Rates

open Lean.Grind Std
set_option linter.unusedSectionVars false

section
variable {R : Type} [Field R] [LE R] [LT R] [LawfulOrderLT R] [IsLinearOrder R] [OrderedRing R]
variable [DecidableLE R] [DecidableLT R] [DecidableEq R]

/-- The size of a number, and the larger and the smaller of two. -/
def mag (a : R) : R := if 0 ≤ a then a else -a
def larger (a b : R) : R := if a ≤ b then b else a
def smaller (a b : R) : R := if a ≤ b then a else b

/-- `v` is at most `e` from `z`. -/
def Off (v z e : R) : Prop := mag (v - z) ≤ e

/-- The same for a bound that may be none: then nothing is said. -/
def OffBy (v z : R) : Option R → Prop
  | none => True
  | some e => Off v z e

theorem off_iff {v z e : R} : Off v z e ↔ z - v ≤ e ∧ v - z ≤ e := by
  unfold Off mag; split <;> constructor <;> intros <;> grind

theorem mag_nonneg (a : R) : 0 ≤ mag a := by unfold mag; split <;> grind
theorem le_mag (a : R) : a ≤ mag a ∧ -a ≤ mag a := by unfold mag; split <;> grind
theorem mag_le {a b : R} (h : a ≤ b) (k : -a ≤ b) : mag a ≤ b := by unfold mag; split <;> grind
theorem Off.nonneg {v z e : R} (h : Off v z e) : 0 ≤ e := by have := mag_nonneg (v - z); unfold Off at h; grind
theorem Off.mono {v z e f : R} (h : Off v z e) (k : e ≤ f) : Off v z f := by unfold Off at *; grind

theorem mul_le {a b c d : R} (ha : 0 ≤ a) (hd : 0 ≤ d) (h : a ≤ c) (k : b ≤ d) : a * b ≤ c * d := by
  have p := OrderedRing.mul_nonneg ha (show 0 ≤ d - b by grind)
  have q := OrderedRing.mul_nonneg (show 0 ≤ c - a by grind) hd
  grind

theorem mag_mul (a b : R) : mag (a * b) = mag a * mag b := by
  unfold mag
  by_cases ha : 0 ≤ a <;> by_cases hb : 0 ≤ b <;> simp only [ha, hb, ite_true, ite_false]
  · rw [ite_eq_left (OrderedRing.mul_nonneg ha hb)]
  · have := OrderedRing.mul_nonneg ha (show 0 ≤ -b by grind)
    split <;> grind
  · have := OrderedRing.mul_nonneg (show 0 ≤ -a by grind) hb
    split <;> grind
  · have := OrderedRing.mul_nonneg (show 0 ≤ -a by grind) (show 0 ≤ -b by grind)
    split <;> grind

theorem mag_add (a b : R) : mag (a + b) ≤ mag a + mag b := by
  have := le_mag a; have := le_mag b; exact mag_le (by grind) (by grind)

/-- From a product to a quotient. -/
theorem le_div {a b c : R} (hb : 0 < b) (h : a * b ≤ c) : a ≤ c / b := by
  have i : 0 < b⁻¹ := Field.IsOrdered.inv_pos_iff.mpr hb
  have := OrderedRing.mul_nonneg (show 0 ≤ c - a * b by grind) (show 0 ≤ b⁻¹ by grind)
  have e : b * b⁻¹ = 1 := Field.mul_inv_cancel (by grind)
  have f : (c - a * b) * b⁻¹ = c / b - a := by rw [Field.div_eq_mul_inv]; grind
  rw [f] at this; grind

theorem div_nonneg {a b : R} (ha : 0 ≤ a) (hb : 0 < b) : 0 ≤ a / b := le_div hb (by grind)

theorem div_mul {a b : R} (hb : 0 < b) : a / b * b = a := by grind

/-! ## What is assumed -/

/-- One rounding, and what the code loses of a bound less what it adds. -/
structure Rounds (R : Type) [Field R] [LE R] [LT R] where
  u : R
  pos : 0 < u
  small : 32 * u ≤ 1

/-- The functions of the library, and what the code takes for a whole turn and for a quarter. -/
structure Functions (R : Type) where
  sqrt : R → R
  floor : R → R
  trunc : R → R
  sin : R → R
  cos : R → R
  tan : R → R
  asin : R → R
  acos : R → R
  atan : R → R
  exp : R → R
  log : R → R
  atan2 : R → R → R
  pow : R → R → R
  /-- Whether `pow x y` is a whole power. -/
  powers : R → R → Bool
  wholeTurn : R
  quarterTurn : R

/-- What is true of them, over exact numbers. -/
structure Library (R : Type) [Field R] [LE R] [LT R] [DecidableLE R] extends Functions R where
  /-- A whole turn. -/
  turn : R
  turn_pos : 0 < turn
  turn_le : turn ≤ wholeTurn
  quarter_pos : 0 ≤ quarterTurn
  -- Definitions. A root of less than zero is taken for zero: no number of the program is one.
  sqrt_nonneg : ∀ a, 0 ≤ sqrt a
  sqrt_sq : ∀ a, 0 ≤ a → sqrt a * sqrt a = a
  sqrt_neg : ∀ a, a ≤ 0 → sqrt a = 0
  floor_le : ∀ a, floor a ≤ a
  floor_gt : ∀ a, a < floor a + 1
  floor_mono : ∀ a b, a ≤ b → floor a ≤ floor b
  trunc_mono : ∀ a b, a ≤ b → trunc a ≤ trunc b
  trunc_near : ∀ a b, b ≠ 0 → mag (a - trunc (a / b) * b) ≤ mag b
  -- Slopes.
  sin_slope : ∀ a b, mag (sin a - sin b) ≤ mag (a - b)
  sin_range : ∀ a b, mag (sin a - sin b) ≤ 2
  cos_slope : ∀ a b, mag (cos a - cos b) ≤ mag (a - b)
  cos_range : ∀ a b, mag (cos a - cos b) ≤ 2
  tan_slope : ∀ a b, 0 < mag (cos a) → 0 < mag (cos b) → mag (tan a - tan b) * (mag (cos a) * mag (cos b)) ≤ mag (a - b)
  asin_slope : ∀ a b l, 0 < l → mag a ≤ 1 - l → mag b ≤ 1 - l → mag (asin a - asin b) * sqrt l ≤ mag (a - b)
  asin_range : ∀ a b, mag (asin a - asin b) ≤ turn / 2
  acos_slope : ∀ a b l, 0 < l → mag a ≤ 1 - l → mag b ≤ 1 - l → mag (acos a - acos b) * sqrt l ≤ mag (a - b)
  acos_range : ∀ a b, mag (acos a - acos b) ≤ turn / 2
  atan_slope : ∀ a b m, 0 ≤ m → m ≤ mag a → m ≤ mag b → (m = 0 ∨ 0 < a * b) → mag (atan a - atan b) * (1 + m * m) ≤ mag (a - b)
  exp_pos : ∀ a, 0 < exp a
  exp_slope : ∀ a b, mag (a - b) ≤ 1 → mag (exp a - exp b) ≤ 2 * mag (a - b) * exp a
  log_slope : ∀ a b m, 0 < m → m ≤ a → m ≤ b → mag (log a - log b) * m ≤ mag (a - b)
  /-- Whole turns. -/
  turns : R → Prop
  turns_zero : turns 0
  turns_add : ∀ a b, turns a → turns b → turns (a + b)
  turns_neg : ∀ a, turns a → turns (-a)
  turns_far : ∀ a, turns a → a ≠ 0 → turn ≤ mag a
  /-- Off the origin an angle turns by no more than its sine times a quarter turn, but for whole turns. The sine is the cross
  product `c` of the two over their lengths, the one at least its larger part and the other that less `d`. -/
  atan2_slope : ∀ y x y' x' d c, mag (y - y') + mag (x - x') ≤ d → 2 * d < larger (mag y) (mag x) →
    mag x * mag (y - y') + mag y * mag (x - x') ≤ c →
    ∃ w, turns w ∧ mag (atan2 y x - atan2 y' x' - w) ≤ c / larger (mag y) (mag x) / (larger (mag y) (mag x) - d) * quarterTurn
  /-- There are none where the way from one to the other does not cross the negative axis. -/
  atan2_cut : ∀ y x y' x' d c, mag (y - y') + mag (x - x') ≤ d → 2 * d < larger (mag y) (mag x) →
    mag x * mag (y - y') + mag y * mag (x - x') ≤ c → (0 ≤ x ∨ y = y' ∨ mag (y - y') < mag y) →
    mag (atan2 y x - atan2 y' x') ≤ c / larger (mag y) (mag x) / (larger (mag y) (mag x) - d) * quarterTurn
  atan2_range : ∀ y x y' x', mag (atan2 y x - atan2 y' x') ≤ turn
  /-- `|y ln |x||` may be off by `t`; of whole powers, the slope of `x^n`. -/
  pow_slope : ∀ x y x' y' ex ey t, (0 < x ∨ (ey = 0 ∧ powers x y)) → mag (x - x') ≤ ex → mag (y - y') ≤ ey → ex < mag x →
    mag y * (ex / (mag x - ex)) + (mag (log (mag x)) + ex / (mag x - ex)) * ey ≤ t → 4 * t ≤ 5 →
    mag (pow x y - pow x' y') ≤ 2 * t * mag (pow x y)
  pow_whole : ∀ x y x' ex, powers x y → 1 ≤ y → mag (x - x') ≤ ex →
    mag (pow x y - pow x' y) ≤ y * pow (mag x + ex) (y - 1) * ex

/-! ## The rules -/

/-- The instructions that read registers. -/
inductive Code
  | add | sub | mul | div | neg | sqrt | sin | cos | abs | atan2 | min | max | sel | floor
  | pow | tan | asin | acos | atan | mod | exp | log
  deriving DecidableEq

/-- What an instruction computes, exactly. -/
def act (lib : Functions R) : Code → R → R → R → R
  | .add, x, y, _ => x + y
  | .sub, x, y, _ => x - y
  | .mul, x, y, _ => x * y
  | .div, x, y, _ => x / y
  | .neg, x, _, _ => -x
  | .sqrt, x, _, _ => lib.sqrt x
  | .sin, x, _, _ => lib.sin x
  | .cos, x, _, _ => lib.cos x
  | .abs, x, _, _ => mag x
  | .atan2, x, y, _ => lib.atan2 x y
  | .min, x, y, _ => smaller x y
  | .max, x, y, _ => larger x y
  | .sel, x, y, z => if 0 < x then y else z
  | .floor, x, _, _ => lib.floor x
  | .pow, x, y, _ => lib.pow x y
  | .tan, x, _, _ => lib.tan x
  | .asin, x, _, _ => lib.asin x
  | .acos, x, _, _ => lib.acos x
  | .atan, x, _, _ => lib.atan x
  | .mod, x, y, _ => x - lib.trunc (x / y) * y
  | .exp, x, _, _ => lib.exp x
  | .log, x, _, _ => lib.log x

/-- How many units of its result an instruction may be off by. A number and zero make that number. -/
def loses : Code → R → R → R
  | .add, x, y | .sub, x, y => if x = 0 ∨ y = 0 then 0 else 1
  | .neg, _, _ | .abs, _, _ | .min, _, _ | .max, _, _ | .sel, _, _ | .floor, _, _ | .mod, _, _ => 0
  | .mul, _, _ | .div, _, _ | .sqrt, _, _ => 1
  | _, _, _ => 2

/-- The bound of an angle of two numbers, without the jump at the cut. -/
def turnCore (lib : Functions R) (y x ey ex : R) : Option R :=
  if 2 * (ey + ex) < larger (mag y) (mag x) then
    some ((mag x * ey + mag y * ex) / larger (mag y) (mag x) / (larger (mag y) (mag x) - (ey + ex)) * lib.quarterTurn)
  else if ey + ex = 0 ∧ x = 0 then some 0 else none

/-- With it. Across the negative axis the angle jumps by a turn. -/
def atanCore (lib : Functions R) (y x ey ex : R) : R :=
  if x < 0 ∧ mag y ≤ ey ∧ ey ≠ 0 then lib.wholeTurn
  else match turnCore lib y x ey ex with
    | some e => smaller lib.wholeTurn e
    | none => lib.wholeTurn

def modCore (lib : Functions R) (u x y ex ey : R) : Option R :=
  if ex = 0 ∧ ey = 0 then some 0
  else if ey < mag y then
    let off := (ex + mag (x / y) * ey) / (mag y - ey) + 8 * u * mag (x / y)
    if lib.trunc (x / y - off) = lib.trunc (x / y + off) then some (ex + mag (lib.trunc (x / y)) * ey)
    else some (2 * mag y + ey)
  else none

/-- The rule of an instruction whose operands all have a bound: `v` is the value that the code computed, of `x`, `y` and `z`. -/
def core (lib : Functions R) (u : R) :
    Code → (v x y z ex ey ez : R) → Option R
  | .add, v, x, y, _, ex, ey, _ | .sub, v, x, y, _, ex, ey, _ =>
    some (ex + ey + if x = 0 ∨ y = 0 then 0 else 2 * u * mag v)
  | .mul, v, x, y, _, ex, ey, _ =>
    some (if (x = 0 ∧ ex = 0) ∨ (y = 0 ∧ ey = 0) then 0 else mag x * ey + mag y * ex + ex * ey + 2 * u * mag v)
  | .div, v, _, y, _, ex, ey, _ => if ey < mag y then some ((ex + mag v * ey) / (mag y - ey) + 2 * u * mag v) else none
  | .neg, _, _, _, _, ex, _, _ | .abs, _, _, _, _, ex, _, _ => some ex
  | .sqrt, v, x, _, _, ex, _, _ => some ((if ex < x then ex / v else lib.sqrt ex) + 2 * u * mag v)
  | .sin, v, _, _, _, ex, _, _ | .cos, v, _, _, _, ex, _, _ => some (smaller 2 ex + 4 * u * mag v)
  | .atan2, v, x, y, _, ex, ey, _ => some (atanCore lib x y ex ey + 4 * u * mag v)
  | .min, _, _, _, _, ex, ey, _ | .max, _, _, _, _, ex, ey, _ => some (larger ex ey)
  | .sel, _, x, y, z, ex, ey, ez =>
    some (if ex = 0 ∨ ex < mag x then (if 0 < x then ey else ez) else mag (y - z) + larger ey ez)
  | .floor, _, x, _, _, ex, _, _ =>
    -- The code rounds `x - ex` and `x + ex` too.
    let wide := ex + 2 * u * mag x
    some (if ex = 0 ∨ lib.floor (x - wide) = lib.floor (x + wide) then 0 else 1 + ex)
  | .pow, v, x, y, _, ex, ey, _ =>
    (if ex = 0 ∧ ey = 0 then some 0
    else if ex < mag x ∧ (0 < x ∨ (ey = 0 ∧ lib.powers x y)) then
      let t := mag y * (ex / (mag x - ex)) + (mag (lib.log (mag x)) + ex / (mag x - ex)) * ey
      if t < 1 then some (2 * t * mag v) else none
    else if ey = 0 ∧ lib.powers x y ∧ 1 ≤ y then some (y * lib.pow (mag x + ex) (y - 1) * ex) else none).map
      (· + 4 * u * mag v)
  | .tan, v, x, _, _, ex, _, _ =>
    let room := mag (lib.cos x) - ex - 2 * u
    if 0 < room then some (ex / (room * room) + 4 * u * mag v) else none
  | .asin, v, x, _, _, ex, _, _ | .acos, v, x, _, _, ex, _, _ =>
    let room := 1 - mag x - ex - 2 * u
    some ((if ex = 0 then 0 else smaller (lib.wholeTurn / 2) (if 0 < room then ex / lib.sqrt room else lib.wholeTurn)) + 4 * u * mag v)
  | .atan, v, x, _, _, ex, _, _ =>
    let least := larger 0 (mag x - ex)
    some (ex / (1 + least * least) + 4 * u * mag v)
  | .mod, _, x, y, _, ex, ey, _ => modCore lib u x y ex ey
  | .exp, v, _, _, _, ex, _, _ => if ex < 1 then some (2 * ex * mag v + 4 * u * mag v) else none
  | .log, v, x, _, _, ex, _, _ =>
    (if ex = 0 then some 0 else if ex < x then some (ex / (x - ex)) else none).map (· + 4 * u * mag v)

/-- What the code does with a program: a leaf, an instruction with its value, and the names. -/
inductive Line (R : Type)
  | leaf (v : R)
  | act (c : Code) (a b d : Nat) (v : R)

def Line.v : Line R → R
  | .leaf v | .act _ _ _ _ v => v

/-- `equations` is the root of their number. -/
inductive Name (R : Type)
  | given (reg : Nat)
  | turn (reg angle branch : Nat)
  | solved (point : List Nat) (limit residual isolation : Nat) (equations : R)

/-- What the code adds to a bound for the rounding of it. -/
def grow (u r : R) : R := (1 + 32 * u) * r

/-- The rule of a line, where operands may have no bound: what is left is right whatever they are off by. -/
def ruleOf (lib : Functions R) (u : R) (lines : Nat → Line R) (e : Nat → Option R) : Line R → Option R
  | .leaf _ => some 0
  | .act c a b d v =>
    let (x, y, z) := ((lines a).v, (lines b).v, (lines d).v)
    let all := fun ex ey ez => (core lib u c v x y z ex ey ez).map (grow u)
    match c, e a, e b, e d with
    | .neg, ex, _, _ | .abs, ex, _, _ => ex
    | .min, some ex, some ey, _ | .max, some ex, some ey, _ => some (larger ex ey)
    | .mul, some ex, none, _ => if x = 0 ∧ ex = 0 then some 0 else none
    | .mul, none, some ey, _ => if y = 0 ∧ ey = 0 then some 0 else none
    | .sel, some ex, ey, ez =>
      if ex = 0 ∨ ex < mag x then (if 0 < x then ey else ez)
      else match ey, ez with
        | some ey, some ez => all ex ey ez
        | _, _ => none
    | .sin, none, _, _ | .cos, none, _, _ => some (grow u (2 + 4 * u * mag v))
    | .atan2, ex, ey, _ => match ex, ey with
      | some ex, some ey => all ex ey 0
      | _, _ => some (grow u (lib.wholeTurn + 4 * u * mag v))
    | .asin, none, _, _ | .acos, none, _, _ => some (grow u (lib.wholeTurn / 2 + 4 * u * mag v))
    | .add, some ex, some ey, _ | .sub, some ex, some ey, _ | .mul, some ex, some ey, _ | .div, some ex, some ey, _
    | .pow, some ex, some ey, _ | .mod, some ex, some ey, _ => all ex ey 0
    | .sqrt, some ex, _, _ | .sin, some ex, _, _ | .cos, some ex, _, _ | .floor, some ex, _, _ | .tan, some ex, _, _
    | .asin, some ex, _, _ | .acos, some ex, _, _ | .atan, some ex, _, _ | .exp, some ex, _, _ | .log, some ex, _, _ =>
      all ex 0 0
    | _, _, _, _ => none

def write (e : Nat → Option R) (i : Nat) (b : Option R) : Nat → Option R := fun j => if j = i then b else e j

/-- Of an angle of two numbers its bound modulo a turn; of any other register its own. -/
def partOf (lib : Functions R) (u : R) (lines : Nat → Line R) (named : Nat → Bool) (e : Nat → Option R) (i : Nat) : Option R :=
  match named i, lines i with
  | false, .act .atan2 a b _ v => match e a, e b with
    | some ey, some ex => (turnCore lib (lines a).v (lines b).v ey ex).map (· + 4 * u * mag v)
    | _, _ => none
  | _, _ => e i

def angleOf (lib : Functions R) (u : R) (lines : Nat → Line R) (named : Nat → Bool) (e : Nat → Option R) (i : Nat) : Option R :=
  let sum := fun a b v => match partOf lib u lines named e a, partOf lib u lines named e b with
    | some p, some q => some (p + q + 2 * u * mag v)
    | _, _ => none
  match lines i with
  | .act .add a b _ v | .act .sub a b _ v => sum a b v
  | _ => partOf lib u lines (fun _ => false) e i

/-- The bound of a named register at `i`, where its rule says `plain`. -/
def nameOf (lib : Functions R) (u room : R) (lines : Nat → Line R) (named : Nat → Bool) (e : Nat → Option R) (plain : Option R) :
    Name R → Nat → Option R
  | .given .., _ => some 0
  | .turn reg angle branch, _ =>
    match angleOf lib u lines named e angle with
    | some t =>
      let off := t + 4 * u * (mag (lines angle).v + mag (lines reg).v)
      if 0 < (lines branch).v ∧ off < room then
        some (match plain with | some p => smaller p (grow u off) | none => grow u off)
      else plain
    | none => plain
  | .solved point limit residual isolation equations, i =>
    let still := point.foldl (fun e p => write e p (some 0)) e
    let found := (List.range (Nat.max residual isolation - i)).foldl
      (fun e k => write e (i + 1 + k) (ruleOf lib u lines e (lines (i + 1 + k)))) still
    match found residual, found isolation with
    | some left, some off =>
      if (lines residual).v < (lines limit).v ∧ off < (lines isolation).v then
        some (grow u (((lines limit).v + left) * equations) / ((lines isolation).v - off))
      else none
    | _, _ => none

/-! ## Each rule is sound -/

theorem Off.trans {a b c p q : R} (h : Off a b p) (k : Off b c q) : Off a c (p + q) := by
  rw [off_iff] at *; grind
theorem Off.swap {a b e : R} (h : Off a b e) : Off b a e := by rw [off_iff] at *; grind
theorem off_self (a : R) : Off a a 0 := by rw [off_iff]; grind
theorem off_zero {a b : R} (h : Off a b 0) : a = b := by rw [off_iff] at h; grind
theorem off_mag {a b : R} : Off a b (mag (a - b)) := by unfold Off; grind
theorem mag_zero {a : R} (h : mag a = 0) : a = 0 := by unfold mag at h; split at h <;> grind
theorem mag_of_zero : mag (0 : R) = 0 := by unfold mag; split <;> grind
theorem mag_pos {a : R} (h : a ≠ 0) : 0 < mag a := by unfold mag; split <;> grind

/-- What the value is off by, and then what its operands make of it, fits in what the code allows. -/
theorem settle {u v a z w W A : R} (hu : 0 ≤ u) (hA : 0 ≤ A) (hw : w ≤ W) (hv : Off v a w)
    (h : Off a z ((1 + 4 * u) * A)) : Off v z ((1 + 8 * u) * (A + W)) := by
  have p := OrderedRing.mul_nonneg hu hA
  have q := OrderedRing.mul_nonneg hu (show 0 ≤ W by have := hv.nonneg; grind)
  exact (hv.trans h).mono (by grind)

/-- A value off by no more than two units of itself is almost as large as what it stands for. -/
theorem almost {u v a : R} (hv : Off v a (2 * u * mag v)) : mag a ≤ (1 + 2 * u) * mag v := by
  have := le_mag v; rw [off_iff] at hv; exact mag_le (by grind) (by grind)

theorem off_scaled {a b A u : R} (hu : 0 ≤ u) (hA : 0 ≤ A) (h : Off a b A) : Off a b ((1 + 4 * u) * A) :=
  h.mono (by have := OrderedRing.mul_nonneg hu hA; grind)

theorem add_off {x y x' y' ex ey : R} (hx : Off x x' ex) (hy : Off y y' ey) : Off (x + y) (x' + y') (ex + ey) := by
  rw [off_iff] at *; grind
theorem sub_off {x y x' y' ex ey : R} (hx : Off x x' ex) (hy : Off y y' ey) : Off (x - y) (x' - y') (ex + ey) := by
  rw [off_iff] at *; grind

theorem mul_off {x y x' y' ex ey : R} (hx : Off x x' ex) (hy : Off y y' ey) :
    Off (x * y) (x' * y') (mag x * ey + mag y * ex + ex * ey) := by
  have e : x * y - x' * y' = x * (y - y') + (y * (x - x') + -((x - x') * (y - y'))) := by grind
  have a := mag_add (x * (y - y')) (y * (x - x') + -((x - x') * (y - y')))
  have b := mag_add (y * (x - x')) (-((x - x') * (y - y')))
  have n : ∀ t : R, mag (-t) = mag t := by intro t; unfold mag; split <;> split <;> grind
  rw [n] at b
  rw [mag_mul] at a b
  rw [mag_mul (x - x')] at b
  have p := mul_le (mag_nonneg x) hy.nonneg (show mag x ≤ mag x by grind) hy
  have q := mul_le (mag_nonneg y) hx.nonneg (show mag y ≤ mag y by grind) hx
  have r := mul_le (mag_nonneg (x - x')) hy.nonneg hx hy
  unfold Off; rw [e]; grind

/-- What is left of a number that its bound cannot bring to zero. -/
theorem room_le {y y' ey : R} (hy : Off y y' ey) : mag y - ey ≤ mag y' := by
  have := le_mag y'; rw [off_iff] at hy; unfold mag at *; split at * <;> split at * <;> grind

theorem div_off {x y x' y' ex ey : R} (hx : Off x x' ex) (hy : Off y y' ey) (room : ey < mag y) :
    Off (x / y) (x' / y') ((ex + mag (x / y) * ey) / (mag y - ey)) := by
  have hr : 0 < mag y - ey := by grind
  have h' := room_le hy
  have y0 : y ≠ 0 := by intro h; rw [h, mag_of_zero] at room; have := hy.nonneg; grind
  have y'0 : y' ≠ 0 := by intro h; rw [h, mag_of_zero] at h'; grind
  apply le_div hr
  have e : (x / y - x' / y') * y' = (x - x') - x / y * (y - y') := by
    have a : x / y * y = x := by grind
    have b : x' / y' * y' = x' := by grind
    grind
  have m : mag ((x / y - x' / y') * y') ≤ ex + mag (x / y) * ey := by
    rw [e]
    have p := mul_le (mag_nonneg (x / y)) hy.nonneg (show mag (x / y) ≤ mag (x / y) by grind) hy
    rw [← mag_mul] at p
    have a := le_mag (x / y * (y - y'))
    have b : mag (x - x') ≤ ex := hx
    have c := le_mag (x - x')
    exact mag_le (by grind) (by grind)
  rw [mag_mul] at m
  have := mul_le (mag_nonneg (x / y - x' / y')) (mag_nonneg y') (show _ ≤ mag (x / y - x' / y') by grind) h'
  grind

theorem sqrt_mono (lib : Library R) {a b : R} (h : a ≤ b) : lib.sqrt a ≤ lib.sqrt b := by
  have pa := lib.sqrt_nonneg a; have pb := lib.sqrt_nonneg b
  by_cases ha : 0 ≤ a
  · have qa := lib.sqrt_sq a ha; have qb := lib.sqrt_sq b (by grind)
    by_cases hlt : lib.sqrt a ≤ lib.sqrt b
    · exact hlt
    · have := OrderedRing.mul_nonneg (show 0 ≤ lib.sqrt a - lib.sqrt b by grind) (show 0 ≤ lib.sqrt a + lib.sqrt b by grind)
      have z : (lib.sqrt a - lib.sqrt b) * (lib.sqrt a + lib.sqrt b) = a - b := by grind
      have pos : 0 < lib.sqrt a - lib.sqrt b := by grind
      have pos' : 0 < lib.sqrt a + lib.sqrt b := by grind
      have := OrderedRing.mul_pos pos pos'
      grind
  · rw [lib.sqrt_neg a (by grind)]; exact pb

theorem sqrt_pos (lib : Library R) {a : R} (h : 0 < a) : 0 < lib.sqrt a := by
  have p := lib.sqrt_nonneg a; have q := lib.sqrt_sq a (by grind)
  by_cases z : lib.sqrt a = 0
  · rw [z] at q; grind
  · grind

/-- Two roots are no farther apart than the root of the distance of their numbers. -/
theorem sqrt_near (lib : Library R) {a b e : R} (h : Off a b e) : Off (lib.sqrt a) (lib.sqrt b) (lib.sqrt e) := by
  have one : ∀ a b : R, a ≤ b + e → lib.sqrt a ≤ lib.sqrt b + lib.sqrt e := by
    intro a b hab
    have pb := lib.sqrt_nonneg b; have pe := lib.sqrt_nonneg e; have pa := lib.sqrt_nonneg a
    have qe := lib.sqrt_sq e h.nonneg
    have hb : b ≤ lib.sqrt b * lib.sqrt b := by
      by_cases hb : 0 ≤ b
      · rw [lib.sqrt_sq b hb]; grind
      · have := OrderedRing.mul_nonneg pb pb; grind
    have hp := OrderedRing.mul_nonneg pb pe
    by_cases ha : 0 ≤ a
    · have qa := lib.sqrt_sq a ha
      by_cases k : lib.sqrt a ≤ lib.sqrt b + lib.sqrt e
      · exact k
      · have := OrderedRing.mul_pos (show 0 < lib.sqrt a - (lib.sqrt b + lib.sqrt e) by grind)
          (show 0 < lib.sqrt a + (lib.sqrt b + lib.sqrt e) by grind)
        grind
    · rw [lib.sqrt_neg a (by grind)]; grind
  rw [off_iff] at h ⊢
  have := one a b (by grind); have := one b a (by grind)
  constructor <;> grind

theorem sqrt_off (lib : Library R) {x x' ex : R} (hx : Off x x' ex) (room : ex < x) :
    Off (lib.sqrt x) (lib.sqrt x') (ex / lib.sqrt x) := by
  have p : 0 < lib.sqrt x := sqrt_pos lib (by have := hx.nonneg; grind)
  have p' := lib.sqrt_nonneg x'
  have q := lib.sqrt_sq x (by have := hx.nonneg; grind)
  have q' := lib.sqrt_sq x' (by rw [off_iff] at hx; grind)
  apply le_div p
  have e : (lib.sqrt x - lib.sqrt x') * (lib.sqrt x + lib.sqrt x') = x - x' := by grind
  have m : mag (x - x') ≤ ex := hx
  rw [← e, mag_mul] at m
  have pos : mag (lib.sqrt x + lib.sqrt x') = lib.sqrt x + lib.sqrt x' := by unfold mag; split <;> grind
  rw [pos] at m
  have := OrderedRing.mul_nonneg (mag_nonneg (lib.sqrt x - lib.sqrt x')) p'
  grind

theorem smaller_off {x y x' y' ex ey : R} (hx : Off x x' ex) (hy : Off y y' ey) :
    Off (smaller x y) (smaller x' y') (larger ex ey) := by
  rw [off_iff] at *; unfold smaller larger; repeat' split
  all_goals constructor <;> grind
theorem larger_off {x y x' y' ex ey : R} (hx : Off x x' ex) (hy : Off y y' ey) :
    Off (larger x y) (larger x' y') (larger ex ey) := by
  rw [off_iff] at *; unfold larger; repeat' split
  all_goals constructor <;> grind
theorem mag_off {x x' ex : R} (hx : Off x x' ex) : Off (mag x) (mag x') ex := by
  have a := room_le hx; have b := room_le hx.swap; rw [off_iff]; grind

theorem sel_off {x y z x' y' z' ex ey ez : R} (hx : Off x x' ex) (hy : Off y y' ey) (hz : Off z z' ez) :
    Off (if 0 < x then y else z) (if 0 < x' then y' else z')
      (if ex = 0 ∨ ex < mag x then (if 0 < x then ey else ez) else mag (y - z) + larger ey ez) := by
  have d := le_mag (y - z)
  by_cases h : ex = 0 ∨ ex < mag x
  · rw [ite_eq_left h]
    have same : 0 < x ↔ 0 < x' := by
      rw [off_iff] at hx; unfold mag at h; rcases h with h | h
      · grind
      · split at h <;> constructor <;> grind
    by_cases p : 0 < x
    · rw [ite_eq_left p, ite_eq_left p, ite_eq_left (same.mp p)]; exact hy
    · rw [ite_eq_right p, ite_eq_right p, ite_eq_right (fun q => p (same.mpr q))]; exact hz
  · rw [ite_eq_right h]
    rw [off_iff] at hy hz ⊢; unfold larger; repeat' split
    all_goals constructor <;> grind

theorem floor_off (lib : Library R) {x x' ex wide : R} (hx : Off x x' ex) (h : ex ≤ wide) :
    Off (lib.floor x) (lib.floor x') (if ex = 0 ∨ lib.floor (x - wide) = lib.floor (x + wide) then 0 else 1 + ex) := by
  have n := hx.nonneg
  split
  · rename_i q
    rcases q with q | q
    · rw [q] at hx; rw [off_zero hx]; exact off_self _
    · rw [off_iff] at hx
      have a := lib.floor_mono (x - wide) x (by grind); have b := lib.floor_mono x (x + wide) (by grind)
      have c := lib.floor_mono (x - wide) x' (by grind); have d := lib.floor_mono x' (x + wide) (by grind)
      rw [off_iff]; constructor <;> grind
  · rw [off_iff] at hx
    have a := lib.floor_le x; have b := lib.floor_gt x; have c := lib.floor_le x'; have d := lib.floor_gt x'
    rw [off_iff]; constructor <;> grind

theorem smaller_le {a b : R} : smaller a b ≤ a ∧ smaller a b ≤ b := by unfold smaller; split <;> grind
theorem larger_ge {a b : R} : a ≤ larger a b ∧ b ≤ larger a b := by unfold larger; split <;> grind
theorem le_smaller {a b c : R} (h : a ≤ b) (k : a ≤ c) : a ≤ smaller b c := by unfold smaller; split <;> grind

theorem tan_off (lib : Library R) {x x' ex room : R} (hx : Off x x' ex) (pos : 0 < room)
    (le : room + ex ≤ mag (lib.cos x)) : Off (lib.tan x) (lib.tan x') (ex / (room * room)) := by
  have hc : Off (lib.cos x) (lib.cos x') ex := by
    have := lib.cos_slope x x'; unfold Off at *; grind
  have n := hx.nonneg
  have b := room_le hc
  have s := lib.tan_slope x x' (by grind) (by grind)
  apply le_div (OrderedRing.mul_pos pos pos)
  have m := mul_le (show 0 ≤ room by grind) (mag_nonneg (lib.cos x')) (show room ≤ mag (lib.cos x) by grind)
    (show room ≤ mag (lib.cos x') by grind)
  have t := mul_le (mag_nonneg (lib.tan x - lib.tan x')) (by have := OrderedRing.mul_pos pos pos; grind)
    (show _ ≤ mag (lib.tan x - lib.tan x') by grind) m
  unfold Off at hx; grind

theorem arc_off (lib : Library R) {f : R → R} {x x' ex room : R} (hx : Off x x' ex)
    (slope : ∀ a b l, 0 < l → mag a ≤ 1 - l → mag b ≤ 1 - l → mag (f a - f b) * lib.sqrt l ≤ mag (a - b))
    (range : ∀ a b, mag (f a - f b) ≤ lib.turn / 2) (le : room ≤ 1 - mag x - ex) :
    Off (f x) (f x') (if ex = 0 then 0 else smaller (lib.wholeTurn / 2) (if 0 < room then ex / lib.sqrt room else lib.wholeTurn)) := by
  split
  · rename_i z; rw [z] at hx; rw [off_zero hx]; exact off_self _
  · have half := range x x'
    have whole := lib.turn_le
    have t := lib.turn_pos
    refine le_smaller (by grind) ?_
    split
    · rename_i pos
      have n := hx.nonneg
      have b := room_le hx.swap
      exact le_div (sqrt_pos lib pos) (by have := slope x x' room pos (by grind) (by grind); unfold Off at hx; grind)
    · grind

theorem atan_off (lib : Library R) {x x' ex : R} (hx : Off x x' ex) :
    Off (lib.atan x) (lib.atan x') (ex / (1 + larger 0 (mag x - ex) * larger 0 (mag x - ex))) := by
  have n := hx.nonneg
  have b := room_le hx
  have g := larger_ge (a := 0) (b := mag x - ex)
  have sq := OrderedRing.mul_nonneg g.1 g.1
  have a' := mag_nonneg x'
  have a := mag_nonneg x
  apply le_div (by grind)
  have s := lib.atan_slope x x' (larger 0 (mag x - ex)) g.1 (by unfold larger; split <;> grind) (by unfold larger; split <;> grind) (by
    by_cases h : mag x - ex ≤ 0
    · left; unfold larger; split <;> grind
    · right
      rw [off_iff] at hx
      unfold mag at h
      split at h
      · exact OrderedRing.mul_pos (by grind) (by grind)
      · have := OrderedRing.mul_pos (show 0 < -x by grind) (show 0 < -x' by grind); grind)
  unfold Off at hx; grind

theorem log_off (lib : Library R) {x x' ex : R} (hx : Off x x' ex) (room : ex < x) :
    Off (lib.log x) (lib.log x') (ex / (x - ex)) := by
  have n := hx.nonneg
  have h := off_iff.mp hx
  exact le_div (by grind) (by have := lib.log_slope x x' (x - ex) (by grind) (by grind) (by grind); unfold Off at hx; grind)

theorem exp_off (lib : Library R) {x x' ex : R} (hx : Off x x' ex) (room : ex < 1) :
    Off (lib.exp x) (lib.exp x') (2 * ex * mag (lib.exp x)) := by
  have p := lib.exp_pos x
  have s := lib.exp_slope x x' (by unfold Off at hx; grind)
  have m : mag (lib.exp x) = lib.exp x := by unfold mag; split <;> grind
  have t := mul_le (mag_nonneg (x - x')) (show 0 ≤ lib.exp x by grind) hx (show lib.exp x ≤ lib.exp x by grind)
  rw [m]; unfold Off; grind

theorem mod_off (lib : Library R) {u x y x' y' ex ey e : R} (hu : 0 ≤ u) (hx : Off x x' ex) (hy : Off y y' ey)
    (he : modCore lib.toFunctions u x y ex ey = some e) :
    Off (x - lib.trunc (x / y) * y) (x' - lib.trunc (x' / y') * y') e := by
  unfold modCore at he
  split at he
  · rename_i z
    rw [z.1] at hx; rw [z.2] at hy; rw [off_zero hx, off_zero hy]; cases he; exact off_self _
  · split at he
    · rename_i room
      have q := div_off hx hy room
      have yn := hy.nonneg
      have y0 : y ≠ 0 := by intro h; rw [h, mag_of_zero] at room; grind
      have y'0 : y' ≠ 0 := by intro h; have := room_le hy; rw [h, mag_of_zero] at this; grind
      have g := OrderedRing.mul_nonneg hu (mag_nonneg (x / y))
      have qn := q.nonneg
      rw [off_iff] at q
      simp only at he
      split at he
      · rename_i same
        have a := lib.trunc_mono _ (x / y) (show x / y - ((ex + mag (x / y) * ey) / (mag y - ey) + 8 * u * mag (x / y)) ≤ x / y by grind)
        have b := lib.trunc_mono (x / y) _ (show x / y ≤ x / y + ((ex + mag (x / y) * ey) / (mag y - ey) + 8 * u * mag (x / y)) by grind)
        have c := lib.trunc_mono _ (x' / y') (show x / y - ((ex + mag (x / y) * ey) / (mag y - ey) + 8 * u * mag (x / y)) ≤ x' / y' by grind)
        have d := lib.trunc_mono (x' / y') _ (show x' / y' ≤ x / y + ((ex + mag (x / y) * ey) / (mag y - ey) + 8 * u * mag (x / y)) by grind)
        have t : lib.trunc (x' / y') = lib.trunc (x / y) := by grind
        cases he
        rw [t]
        have p := mul_le (mag_nonneg (lib.trunc (x / y))) yn (show mag (lib.trunc (x / y)) ≤ mag (lib.trunc (x / y)) by grind) hy
        rw [← mag_mul] at p
        have r := le_mag (lib.trunc (x / y) * (y - y'))
        rw [off_iff] at hx ⊢; constructor <;> grind
      · cases he
        have a := lib.trunc_near x y y0
        have b := lib.trunc_near x' y' y'0
        have c := room_le hy.swap
        have p := le_mag (x - lib.trunc (x / y) * y)
        have r := le_mag (x' - lib.trunc (x' / y') * y')
        rw [off_iff]; constructor <;> grind
    · cases he

theorem cross_le {y x y' x' ey ex : R} (hy : Off y y' ey) (hx : Off x x' ex) :
    mag x * mag (y - y') + mag y * mag (x - x') ≤ mag x * ey + mag y * ex := by
  unfold Off at hx hy
  have a := OrderedRing.mul_nonneg (mag_nonneg x) (show 0 ≤ ey - mag (y - y') by grind)
  have b := OrderedRing.mul_nonneg (mag_nonneg y) (show 0 ≤ ex - mag (x - x') by grind)
  grind

/-- The angle of two numbers is within the bound of its turn, but for whole turns. -/
theorem turn_off (lib : Library R) {y x y' x' ey ex e : R} (hy : Off y y' ey) (hx : Off x x' ex)
    (he : turnCore lib.toFunctions y x ey ex = some e) : ∃ w, lib.turns w ∧ Off (lib.atan2 y x) (lib.atan2 y' x' + w) e := by
  unfold turnCore at he
  split at he
  · rename_i room
    cases he
    obtain ⟨w, h, k⟩ := lib.atan2_slope y x y' x' (ey + ex) _ (by unfold Off at hx hy; grind) room (cross_le hy hx)
    exact ⟨w, h, by
      have e : lib.atan2 y x - (lib.atan2 y' x' + w) = lib.atan2 y x - lib.atan2 y' x' - w := by grind
      unfold Off; rw [e]; exact k⟩
  · split at he
    · rename_i z
      cases he
      have := hx.nonneg; have := hy.nonneg
      have a : ex = 0 := by grind
      have b : ey = 0 := by grind
      rw [a] at hx; rw [b] at hy
      exact ⟨0, lib.turns_zero, by rw [off_zero hx, off_zero hy, off_iff]; grind⟩
    · cases he

theorem atan2_off (lib : Library R) {y x y' x' ey ex : R} (hy : Off y y' ey) (hx : Off x x' ex) :
    Off (lib.atan2 y x) (lib.atan2 y' x') (atanCore lib.toFunctions y x ey ex) := by
  have whole : Off (lib.atan2 y x) (lib.atan2 y' x') lib.wholeTurn := by
    have := lib.atan2_range y x y' x'; have := lib.turn_le; unfold Off; grind
  unfold atanCore
  split
  · exact whole
  · rename_i cut
    split
    · rename_i e he
      refine le_smaller whole ?_
      unfold turnCore at he
      split at he
      · rename_i room
        cases he
        refine lib.atan2_cut y x y' x' (ey + ex) _ (by unfold Off at hx hy; grind) room (cross_le hy hx) ?_
        by_cases a : 0 ≤ x
        · exact Or.inl a
        · by_cases z : ey = 0
          · rw [z] at hy; exact Or.inr (Or.inl (off_zero hy))
          · refine Or.inr (Or.inr ?_); unfold Off at hy; grind
      · split at he
        · cases he
          have := hx.nonneg; have := hy.nonneg
          have a : ex = 0 := by grind
          have b : ey = 0 := by grind
          rw [a] at hx; rw [b] at hy
          rw [off_zero hx, off_zero hy]; exact off_self _
        · cases he
    · exact whole

/-- Without the cut the rule is false: right beside the negative axis the angle jumps by almost a turn. -/
theorem fault_cut (lib : Library R) {d : R} (pos : 0 < d) (near : 4 * d < 1)
    (slow : 2 * d / (1 - 2 * d) * lib.quarterTurn < lib.turn / 2)
    (above : lib.turn / 4 ≤ lib.atan2 d (-1)) (below : lib.atan2 (-d) (-1) ≤ -(lib.turn / 4)) :
    ∃ e, turnCore lib.toFunctions d (-1) (2 * d) 0 = some e ∧ ¬ Off (lib.atan2 d (-1)) (lib.atan2 (-d) (-1)) e := by
  have a : larger (mag d) (mag (-1 : R)) = 1 := by
    have : mag (-1 : R) = 1 := by unfold mag; split <;> grind
    rw [this]; unfold larger mag; repeat' split
    all_goals grind
  refine ⟨_, by unfold turnCore; rw [a, ite_eq_left (by grind)], ?_⟩
  rw [off_iff]
  have m1 : mag (-1 : R) = 1 := by unfold mag; split <;> grind
  have one : (mag (-1 : R) * (2 * d) + mag d * 0) / 1 / (1 - (2 * d + 0)) = 2 * d / (1 - 2 * d) := by rw [m1]; grind
  rw [one]; grind

theorem scaled_le {u t m w : R} (hu : 0 ≤ u) (ht : 0 ≤ t) (hw : 0 ≤ w) (h : m ≤ (1 + 2 * u) * w) :
    t * m ≤ (1 + 4 * u) * (t * w) := by
  have a := OrderedRing.mul_nonneg ht (show 0 ≤ (1 + 2 * u) * w - m by grind)
  have b := OrderedRing.mul_nonneg hu (OrderedRing.mul_nonneg ht hw)
  grind

theorem pow_off (lib : Library R) {u v x y x' y' ex ey e : R} (hu : 0 ≤ u) (hx : Off x x' ex) (hy : Off y y' ey)
    (hv : Off v (lib.pow x y) (2 * u * mag v)) (he : core lib.toFunctions u .pow v x y 0 ex ey 0 = some e) :
    Off v (lib.pow x' y') ((1 + 8 * u) * e) := by
  have xn := hx.nonneg
  have yn := hy.nonneg
  have vn := OrderedRing.mul_nonneg hu (mag_nonneg v)
  simp only [core] at he
  split at he
  · rename_i z
    cases he
    rw [z.1] at hx; rw [z.2] at hy; rw [← off_zero hx, ← off_zero hy]
    exact settle hu (by grind) (by grind) hv (by rw [off_iff]; grind)
  · split at he
    · rename_i room
      split at he
      · rename_i small
        cases he
        have hr : 0 < mag x - ex := by grind
        have s := div_nonneg xn hr
        have l := mag_nonneg (lib.log (mag x))
        have a := OrderedRing.mul_nonneg (mag_nonneg y) s
        have b := OrderedRing.mul_nonneg (show 0 ≤ mag (lib.log (mag x)) + ex / (mag x - ex) by grind) yn
        have h := lib.pow_slope x y x' y' ex ey _ room.2 hx hy room.1 (Std.le_refl _) (by grind)
        have g := almost hv
        have t0 : 0 ≤ mag y * (ex / (mag x - ex)) + (mag (lib.log (mag x)) + ex / (mag x - ex)) * ey := by grind
        generalize mag y * (ex / (mag x - ex)) + (mag (lib.log (mag x)) + ex / (mag x - ex)) * ey = t at *
        have t1 : 0 ≤ 2 * t := by grind
        have c := OrderedRing.mul_nonneg t1 (mag_nonneg v)
        exact settle hu c (by grind) hv (Off.mono h (scaled_le hu t1 (mag_nonneg v) g))
      · cases he
    · split at he
      · rename_i whole
        cases he
        have z := whole.1
        rw [z] at hy; rw [← off_zero hy]
        have h := lib.pow_whole x y x' ex whole.2.1 whole.2.2 hx
        have c := (mag_nonneg (lib.pow x y - lib.pow x' y))
        exact settle hu (by grind) (by grind) hv (off_scaled hu (by grind) h)
      · cases he

/-- Every rule is sound: what the code computed is within the bound of the exact value, where its operands are. -/
theorem rule_sound (k : Rounds R) (lib : Library R) (c : Code) {v x y w x' y' w' ex ey ew e : R}
    (hx : Off x x' ex) (hy : Off y y' ey) (hw : Off w w' ew)
    (hv : Off v (act lib.toFunctions c x y w) (loses c x y * k.u * mag v)) (he : core lib.toFunctions k.u c v x y w ex ey ew = some e) :
    Off v (act lib.toFunctions c x' y' w') ((1 + 8 * k.u) * e) := by
  have hu : 0 ≤ k.u := by have := k.pos; grind
  have vn := OrderedRing.mul_nonneg hu (mag_nonneg v)
  have xn := hx.nonneg
  have yn := hy.nonneg
  have wn := hw.nonneg
  have keep : ∀ {A a z : R}, Off v a (0 * k.u * mag v) → Off a z A → Off v z ((1 + 8 * k.u) * A) := by
    intro A a z p q
    have := OrderedRing.mul_nonneg hu q.nonneg
    exact (p.trans q).mono (by grind)
  cases c <;> simp only [act, loses] at hv ⊢
  case add => simp only [core] at he; cases he; exact settle hu (by grind) (by split <;> grind) hv (off_scaled hu (by grind) (add_off hx hy))
  case sub => simp only [core] at he; cases he; exact settle hu (by grind) (by split <;> grind) hv (off_scaled hu (by grind) (sub_off hx hy))
  case mul =>
    simp only [core] at he; cases he
    split
    · rename_i z
      have z0 : x * y = 0 ∧ x' * y' = 0 := by
        rcases z with z | z
        · rw [z.2, z.1] at hx; have := off_zero hx; grind
        · rw [z.2, z.1] at hy; have := off_zero hy; grind
      rw [z0.1] at hv; rw [z0.2]
      have h := almost (hv.mono (show 1 * k.u * mag v ≤ 2 * k.u * mag v by grind))
      have s := k.small
      have q : mag v = 0 := by
        have a : mag v ≤ 1 * k.u * mag v := by unfold Off at hv; grind
        have b := mag_nonneg v
        have c := OrderedRing.mul_nonneg (show 0 ≤ 1 - 32 * k.u by grind) b
        grind
      rw [mag_zero q, off_iff]; grind
    · have a := OrderedRing.mul_nonneg (mag_nonneg x) yn
      have b := OrderedRing.mul_nonneg (mag_nonneg y) xn
      have c := OrderedRing.mul_nonneg xn yn
      exact settle hu (by grind) (by grind) hv (off_scaled hu (by grind) (mul_off hx hy))
  case div =>
    simp only [core] at he
    split at he
    · rename_i room
      cases he
      have r : 0 < mag y - ey := by grind
      have a := OrderedRing.mul_nonneg (mag_nonneg v) yn
      have g := almost (hv.mono (show 1 * k.u * mag v ≤ 2 * k.u * mag v by grind))
      have t := mul_le (mag_nonneg (x / y)) yn g (show ey ≤ ey by grind)
      have A := div_nonneg (show 0 ≤ ex + mag v * ey by grind) r
      refine settle hu A (by grind) hv ((div_off hx hy room).mono ?_)
      have e : (1 + 4 * k.u) * ((ex + mag v * ey) / (mag y - ey)) = (1 + 4 * k.u) * (ex + mag v * ey) / (mag y - ey) := by
        simp only [Field.div_eq_mul_inv]; grind
      rw [e]
      apply le_div r
      rw [div_mul r]
      have p := OrderedRing.mul_nonneg hu xn
      have q := OrderedRing.mul_nonneg hu a
      grind
    · cases he
  case neg => simp only [core] at he; cases he; exact keep hv (by rw [off_iff] at hx ⊢; grind)
  case abs => simp only [core] at he; cases he; exact keep hv (mag_off hx)
  case min => simp only [core] at he; cases he; exact keep hv (smaller_off hx hy)
  case max => simp only [core] at he; cases he; exact keep hv (larger_off hx hy)
  case sel => simp only [core] at he; cases he; exact keep hv (sel_off hx hy hw)
  case floor => simp only [core] at he; cases he; exact keep hv (floor_off lib hx (by have := OrderedRing.mul_nonneg hu (mag_nonneg x); grind))
  case mod => simp only [core] at he; exact keep hv (mod_off lib hu hx hy he)
  case sqrt =>
    simp only [core] at he; cases he
    have p := lib.sqrt_nonneg x
    split
    · rename_i room
      have q := sqrt_pos lib (show 0 < x by grind)
      have s := k.small
      have a : 0 < v ∧ v ≤ (1 + 4 * k.u) * lib.sqrt x := by
        have h := off_iff.mp hv
        have m : mag v = v ∨ mag v = -v := by unfold mag; split <;> grind
        have c := OrderedRing.mul_nonneg hu (show 0 ≤ lib.sqrt x by grind)
        have b := OrderedRing.mul_nonneg (show 0 ≤ 1 - 32 * k.u by grind) (mag_nonneg v)
        have d := OrderedRing.mul_nonneg hu vn
        have f := OrderedRing.mul_nonneg hu c
        rcases m with m | m <;> rw [m] at h b vn d
        · refine ⟨by grind, ?_⟩
          have up := OrderedRing.mul_nonneg (show 0 ≤ 1 + 4 * k.u by grind) (show 0 ≤ lib.sqrt x - (v - k.u * v) by grind)
          have w := OrderedRing.mul_nonneg vn (show 0 ≤ 1 - 32 * k.u by grind)
          grind
        · exfalso; grind
      refine settle hu (div_nonneg xn a.1) (by grind) hv ((sqrt_off lib hx room).mono ?_)
      have e : (1 + 4 * k.u) * (ex / v) = (1 + 4 * k.u) * ex / v := by simp only [Field.div_eq_mul_inv]; grind
      rw [e]
      apply le_div a.1
      have b := OrderedRing.mul_nonneg (div_nonneg xn q) (show 0 ≤ (1 + 4 * k.u) * lib.sqrt x - v by grind)
      have c := div_mul (a := ex) q
      generalize ex / lib.sqrt x = quotient at b c ⊢
      have d : quotient * v ≤ (1 + 4 * k.u) * (quotient * lib.sqrt x) := by grind
      rw [c] at d; exact d
    · exact settle hu (lib.sqrt_nonneg ex) (by grind) hv (off_scaled hu (lib.sqrt_nonneg ex) (sqrt_near lib hx))
  case sin =>
    simp only [core] at he; cases he
    have a := lib.sin_slope x x'; have b := lib.sin_range x x'
    have c := le_smaller b (show _ ≤ ex by unfold Off at hx; grind)
    exact settle hu (by have := mag_nonneg (lib.sin x - lib.sin x'); grind) (by grind) hv (off_scaled hu (by have := mag_nonneg (lib.sin x - lib.sin x'); grind) c)
  case cos =>
    simp only [core] at he; cases he
    have a := lib.cos_slope x x'; have b := lib.cos_range x x'
    have c := le_smaller b (show _ ≤ ex by unfold Off at hx; grind)
    exact settle hu (by have := mag_nonneg (lib.cos x - lib.cos x'); grind) (by grind) hv (off_scaled hu (by have := mag_nonneg (lib.cos x - lib.cos x'); grind) c)
  case atan2 =>
    simp only [core] at he; cases he
    have h := atan2_off lib hx hy
    exact settle hu h.nonneg (by grind) hv (off_scaled hu h.nonneg h)
  case pow =>
    have he' : core lib.toFunctions k.u .pow v x y 0 ex ey 0 = some e := he
    exact pow_off lib hu hx hy hv he'
  case tan =>
    simp only [core] at he
    split at he
    · rename_i pos
      cases he
      have h := tan_off lib hx pos (by grind)
      exact settle hu h.nonneg (by grind) hv (off_scaled hu h.nonneg h)
    · cases he
  case asin =>
    simp only [core] at he; cases he
    have h := arc_off lib hx lib.asin_slope lib.asin_range (show 1 - mag x - ex - 2 * k.u ≤ 1 - mag x - ex by grind)
    exact settle hu h.nonneg (by grind) hv (off_scaled hu h.nonneg h)
  case acos =>
    simp only [core] at he; cases he
    have h := arc_off lib hx lib.acos_slope lib.acos_range (show 1 - mag x - ex - 2 * k.u ≤ 1 - mag x - ex by grind)
    exact settle hu h.nonneg (by grind) hv (off_scaled hu h.nonneg h)
  case atan =>
    simp only [core] at he; cases he
    have h := atan_off lib hx
    exact settle hu h.nonneg (by grind) hv (off_scaled hu h.nonneg h)
  case exp =>
    simp only [core] at he
    split at he
    · rename_i room
      cases he
      have g := almost hv
      have t := mul_le (mag_nonneg (lib.exp x)) (show 0 ≤ 2 * ex by grind) g (show 2 * ex ≤ 2 * ex by grind)
      have c := OrderedRing.mul_nonneg (show 0 ≤ 2 * ex by grind) (mag_nonneg v)
      have d := OrderedRing.mul_nonneg hu c
      exact settle hu c (by grind) hv ((exp_off lib hx room).mono (by grind))
    · cases he
  case log =>
    simp only [core] at he
    split at he
    · rename_i z
      cases he
      rw [z] at hx; rw [← off_zero hx]
      exact settle hu (by grind) (by grind) hv (by rw [off_iff]; grind)
    · split at he
      · rename_i room
        cases he
        have h := log_off lib hx room
        exact settle hu h.nonneg (by grind) hv (off_scaled hu h.nonneg h)
      · cases he

/-- What the code adds to a bound pays for a dozen roundings of it, and leaves what the rules ask for. -/
theorem grown_pays {u : R} (pos : 0 ≤ u) (small : 32 * u ≤ 1) : 1 + 8 * u ≤ (1 + 32 * u) * (1 - 12 * u) := by
  have := OrderedRing.mul_nonneg pos (show 0 ≤ 1 - 32 * u by grind)
  grind

/-! ## The names -/

/-- An angle brought to its branch. `angle` is off by `t` but for whole turns, and `v` was taken from it by whole turns,
rounded by `r`. While `v` is within nine tenths of half a turn of its reference, which its guard holds, no whole turn is left:
the exact one is the one within half a turn. -/
theorem turn_sound (lib : Library R) {v z angle exact reference t r : R}
    (near : ∃ w, lib.turns w ∧ Off angle (exact + w) t)
    (wrapped : ∃ w, lib.turns w ∧ Off v (angle + w) r)
    (meant : ∃ w, lib.turns w ∧ z = exact + w)
    (centred : 2 * mag (z - reference) ≤ lib.turn) (held : 20 * mag (v - reference) < 9 * lib.turn)
    (room : 20 * (t + r) ≤ lib.turn) : Off v z (t + r) := by
  obtain ⟨a, ha, na⟩ := near
  obtain ⟨b, hb, nb⟩ := wrapped
  obtain ⟨c, hc, rfl⟩ := meant
  have whole : lib.turns (a + b + -c) := lib.turns_add _ _ (lib.turns_add _ _ ha hb) (lib.turns_neg _ hc)
  rw [off_iff] at na nb
  have m := le_mag (v - reference)
  have n := le_mag (exact + c - reference)
  by_cases none : a + b + -c = 0
  · rw [off_iff]; constructor <;> grind
  · have far := lib.turns_far _ whole none
    exfalso; unfold mag at far; split at far <;> grind

/-- A register that `turn_sound` may take its angle from: one with its own bound, or the angle of two numbers, whose bound is
taken without the cut. -/
inductive Part (lib : Library R) (u : R) (v z e : R) : Prop
  | own (h : Off v z e)
  | angle (y x y' x' ey ex t : R) (hy : Off y y' ey) (hx : Off x x' ex) (hv : Off v (lib.atan2 y x) (2 * u * mag v))
      (hz : z = lib.atan2 y' x') (ht : turnCore lib.toFunctions y x ey ex = some t) (kept : (1 + 8 * u) * (t + 2 * u * mag v) ≤ e)

theorem Part.near {lib : Library R} {u v z e : R} (hu : 0 ≤ u) : Part lib u v z e →
    ∃ w, lib.turns w ∧ Off v (z + w) e
  | .own h => ⟨0, lib.turns_zero, by rw [off_iff] at *; grind⟩
  | .angle y x y' x' ey ex t hy hx hv hz ht kept => by
    obtain ⟨w, hw, h⟩ := turn_off lib hy hx ht
    refine ⟨w, hw, ?_⟩
    rw [hz]
    have := OrderedRing.mul_nonneg hu (show 0 ≤ t + 2 * u * mag v by have := h.nonneg; have := hv.nonneg; grind)
    exact (hv.trans h).mono (by grind)

/-- The sum and the difference of two such. -/
theorem parts_near {lib : Library R} {u v a b a' b' ea eb : R} (hu : 0 ≤ u) (ha : Part lib u a a' ea) (hb : Part lib u b b' eb) :
    (Off v (a + b) (u * mag v) → ∃ w, lib.turns w ∧ Off v (a' + b' + w) (ea + eb + u * mag v)) ∧
    (Off v (a - b) (u * mag v) → ∃ w, lib.turns w ∧ Off v (a' - b' + w) (ea + eb + u * mag v)) := by
  obtain ⟨p, hp, na⟩ := ha.near hu
  obtain ⟨q, hq, nb⟩ := hb.near hu
  rw [off_iff] at na nb
  constructor <;> intro hv <;> rw [off_iff] at hv
  · exact ⟨p + q, lib.turns_add _ _ hp hq, by rw [off_iff]; constructor <;> grind⟩
  · exact ⟨p + -q, lib.turns_add _ _ hp (lib.turns_neg _ hq), by rw [off_iff]; constructor <;> grind⟩

/-- The squares of some numbers, added. -/
def squares : List R → R
  | [] => 0
  | a :: rest => a * a + squares rest

def count : List R → R
  | [] => 0
  | _ :: rest => 1 + count rest

theorem square_nonneg' (a : R) : 0 ≤ a * a := by
  by_cases h : 0 ≤ a
  · exact OrderedRing.mul_nonneg h h
  · have := OrderedRing.mul_nonneg (show 0 ≤ -a by grind) (show 0 ≤ -a by grind); grind

theorem squares_le {l : R} (rows : List R) (held : ∀ f ∈ rows, mag f ≤ l) : squares rows ≤ count rows * (l * l) := by
  induction rows with
  | nil => simp only [squares, count]; grind
  | cons f rest ih =>
    have a := ih fun g among => held g (List.mem_cons_of_mem f among)
    have b := held f List.mem_cons_self
    have c := mul_le (mag_nonneg f) (show 0 ≤ l by have := mag_nonneg f; grind) b b
    have d : mag f * mag f = f * f := by unfold mag; split <;> grind
    simp only [squares, count]; grind

/-- A point that an iterated solve found. `left` is what each equation leaves there, to first order its gradient times the
error `(a, b, c)`; the guard of the residual holds what the code computed of it under its limit, and `l` is that limit and the
bound of the residual, worked out with the point as it was found. `isolation` squared is at most the least eigenvalue of the
gradients' sum of squares, which `Root.lean` shows of the number that the other guard holds. Then no coordinate is off by more
than `l` times the root of the number of equations, over the isolation. -/
theorem solved_sound (lib : Library R) {a b c l isolation : R} (left : List R)
    (held : ∀ f ∈ left, mag f ≤ l) (pos : 0 < isolation) (l0 : 0 ≤ l)
    (apart : isolation * isolation * (a * a + b * b + c * c) ≤ squares left) :
    mag a ≤ l * lib.sqrt (count left) / isolation ∧ mag b ≤ l * lib.sqrt (count left) / isolation ∧
      mag c ≤ l * lib.sqrt (count left) / isolation := by
  have n0 : 0 ≤ count left := by
    clear held apart
    induction left with
    | nil => simp only [count]; grind
    | cons f rest ih => simp only [count]; grind
  have w := lib.sqrt_sq _ n0
  have w0 := lib.sqrt_nonneg (count left)
  have total := squares_le left held
  have one : ∀ d : R, isolation * isolation * (d * d) ≤ count left * (l * l) → mag d ≤ l * lib.sqrt (count left) / isolation := by
    intro d hd
    apply le_div pos
    have p := OrderedRing.mul_nonneg l0 w0
    have q := OrderedRing.mul_nonneg (mag_nonneg d) (show 0 ≤ isolation by grind)
    have e : mag d * mag d = d * d := by unfold mag; split <;> grind
    by_cases k : mag d * isolation ≤ l * lib.sqrt (count left)
    · exact k
    · have := OrderedRing.mul_pos (show 0 < mag d * isolation - l * lib.sqrt (count left) by grind)
        (show 0 < mag d * isolation + l * lib.sqrt (count left) by grind)
      have f : (mag d * isolation) * (mag d * isolation) = isolation * isolation * (d * d) := by rw [← e]; grind
      have g : (l * lib.sqrt (count left)) * (l * lib.sqrt (count left)) = count left * (l * l) := by rw [← w]; grind
      grind
  have i := square_nonneg' isolation
  have pa := OrderedRing.mul_nonneg i (square_nonneg' a)
  have pb := OrderedRing.mul_nonneg i (square_nonneg' b)
  have pc := OrderedRing.mul_nonneg i (square_nonneg' c)
  exact ⟨one a (by grind), one b (by grind), one c (by grind)⟩

/-! ## The whole program -/

/-- A number that a bound may have been: any, where there is none. -/
def Fits (bound : Option R) (e : R) : Prop := ∀ b, bound = some b → b = e

/-- The registers of a program: what the code computed, the exact values, and the bounds. -/
structure Registers (R : Type) where
  v : Nat → R
  z : Nat → R
  e : Nat → Option R

/-- How a register may stand on those before it. -/
inductive Stands (k : Rounds R) (lib : Library R) (p : Registers R) (i : Nat) : Prop
  /-- A constant, a slot, or a number of the script: the kernel gets the same double. -/
  | given (same : p.v i = p.z i) (bound : ∀ b, p.e i = some b → 0 ≤ b)
  /-- An instruction. `kept`: the code's bound is no less than the rule's, whatever an operand without one is off by. -/
  | rule (c : Code) (a b d : Nat) (before : a < i ∧ b < i ∧ d < i)
      (computed : Off (p.v i) (act lib.toFunctions c (p.v a) (p.v b) (p.v d)) (loses c (p.v a) (p.v b) * k.u * mag (p.v i)))
      (exact : p.z i = act lib.toFunctions c (p.z a) (p.z b) (p.z d))
      (kept : ∀ e, p.e i = some e → ∀ ea eb ed, Fits (p.e a) ea → Fits (p.e b) eb → Fits (p.e d) ed →
        ∃ r, core lib.toFunctions k.u c (p.v i) (p.v a) (p.v b) (p.v d) ea eb ed = some r ∧ (1 + 8 * k.u) * r ≤ e)
  /-- An angle brought to its branch: the premises of `turn_sound`, once the registers before it are in their bounds. -/
  | turn (t r angle exact reference : R)
      (near : (∀ j, j < i → OffBy (p.v j) (p.z j) (p.e j)) → ∃ w, lib.turns w ∧ Off angle (exact + w) t)
      (wrapped : ∃ w, lib.turns w ∧ Off (p.v i) (angle + w) r)
      (meant : ∃ w, lib.turns w ∧ p.z i = exact + w)
      (centred : 2 * mag (p.z i - reference) ≤ lib.turn) (held : 20 * mag (p.v i - reference) < 9 * lib.turn)
      (room : 20 * (t + r) ≤ lib.turn) (kept : ∀ e, p.e i = some e → t + r ≤ e)
  /-- A coordinate of a solved point: the premises of `solved_sound`. -/
  | solved (b c l isolation : R) (left : List R)
      (held : (∀ j, j < i → OffBy (p.v j) (p.z j) (p.e j)) → ∀ f ∈ left, mag f ≤ l)
      (pos : 0 < isolation) (l0 : 0 ≤ l)
      (apart : isolation * isolation * ((p.v i - p.z i) * (p.v i - p.z i) + b * b + c * c) ≤ squares left)
      (kept : ∀ e, p.e i = some e → l * lib.sqrt (count left) / isolation ≤ e)

theorem fits_of {v z : R} {bound : Option R} (h : OffBy v z bound) : ∃ e, Fits bound e ∧ Off v z e := by
  cases bound with
  | none => exact ⟨mag (v - z), (fun _ hb => by cases hb), off_mag⟩
  | some e => exact ⟨e, (fun _ hb => by cases hb; rfl), h⟩

/-- Every register of every program is within its bound. -/
theorem program_sound (k : Rounds R) (lib : Library R) (p : Registers R) (n : Nat)
    (stands : ∀ i, i < n → Stands k lib p i) : ∀ i, i < n → OffBy (p.v i) (p.z i) (p.e i) := by
  intro i
  induction i using Nat.strongRecOn with
  | _ i ih =>
    intro hi
    have before : ∀ j, j < i → OffBy (p.v j) (p.z j) (p.e j) := fun j hj => ih j hj (Nat.lt_trans hj hi)
    cases he : p.e i with
    | none => trivial
    | some e =>
      show Off (p.v i) (p.z i) e
      cases stands i hi with
      | given same bound => have := bound e he; rw [same, off_iff]; grind
      | rule c a b d under computed exact kept =>
        obtain ⟨ea, fa, ha⟩ := fits_of (before a under.1)
        obtain ⟨eb, fb, hb⟩ := fits_of (before b under.2.1)
        obtain ⟨ed, fd, hd⟩ := fits_of (before d under.2.2)
        obtain ⟨r, hr, le⟩ := kept e he ea eb ed fa fb fd
        rw [exact]
        exact (rule_sound k lib c ha hb hd computed hr).mono le
      | turn t r angle exact reference near wrapped meant centred held room kept =>
        exact (turn_sound lib (near before) wrapped meant centred held room).mono (kept e he)
      | solved b c l isolation left held pos l0 apart kept =>
        exact Off.mono (solved_sound lib left (held before) pos l0 apart).1 (kept e he)

/-- What `planPreview` asks of an output, and of a guard of a rule or of the topology. -/
def drawn (v : R) (bound : Option R) : Prop :=
  ∃ e, bound = some e ∧ e ≤ 1 / 1000000 * larger 1 (mag v) ∧ e ≤ 1 / 100000
def holds (v : R) (bound : Option R) : Prop := ∃ e, bound = some e ∧ 0 < v - e

/-- A step that is drawn: every word is as near as the limits say, and every guard is truly above zero. -/
theorem drawn_sound (k : Rounds R) (lib : Library R) (p : Registers R) (n : Nat) (stands : ∀ i, i < n → Stands k lib p i)
    (outputs guards : List Nat) (inside : ∀ i ∈ outputs ++ guards, i < n)
    (words : ∀ i ∈ outputs, drawn (p.v i) (p.e i)) (held : ∀ i ∈ guards, holds (p.v i) (p.e i)) :
    (∀ i ∈ outputs, mag (p.v i - p.z i) ≤ 1 / 1000000 * larger 1 (mag (p.v i)) ∧ mag (p.v i - p.z i) ≤ 1 / 100000) ∧
      ∀ i ∈ guards, 0 < p.z i := by
  constructor
  · intro i hi
    obtain ⟨e, he, a, b⟩ := words i hi
    have h := program_sound k lib p n stands i (inside i (List.mem_append_left _ hi))
    rw [he] at h
    have h : mag (p.v i - p.z i) ≤ e := h
    exact ⟨by grind, by grind⟩
  · intro i hi
    obtain ⟨e, he, a⟩ := held i hi
    have h := program_sound k lib p n stands i (inside i (List.mem_append_right _ hi))
    rw [he] at h
    have h : Off (p.v i) (p.z i) e := h
    rw [off_iff] at h; grind
end

end Rates

#print axioms Rates.off_iff
#print axioms Rates.mag_nonneg
#print axioms Rates.le_mag
#print axioms Rates.mag_le
#print axioms Rates.Off.nonneg
#print axioms Rates.Off.mono
#print axioms Rates.mul_le
#print axioms Rates.mag_mul
#print axioms Rates.mag_add
#print axioms Rates.le_div
#print axioms Rates.div_nonneg
#print axioms Rates.div_mul
#print axioms Rates.Off.trans
#print axioms Rates.Off.swap
#print axioms Rates.off_self
#print axioms Rates.off_zero
#print axioms Rates.off_mag
#print axioms Rates.mag_zero
#print axioms Rates.mag_of_zero
#print axioms Rates.mag_pos
#print axioms Rates.settle
#print axioms Rates.almost
#print axioms Rates.off_scaled
#print axioms Rates.add_off
#print axioms Rates.sub_off
#print axioms Rates.mul_off
#print axioms Rates.room_le
#print axioms Rates.div_off
#print axioms Rates.sqrt_mono
#print axioms Rates.sqrt_pos
#print axioms Rates.sqrt_near
#print axioms Rates.sqrt_off
#print axioms Rates.smaller_off
#print axioms Rates.larger_off
#print axioms Rates.mag_off
#print axioms Rates.sel_off
#print axioms Rates.floor_off
#print axioms Rates.smaller_le
#print axioms Rates.larger_ge
#print axioms Rates.le_smaller
#print axioms Rates.tan_off
#print axioms Rates.arc_off
#print axioms Rates.atan_off
#print axioms Rates.log_off
#print axioms Rates.exp_off
#print axioms Rates.mod_off
#print axioms Rates.cross_le
#print axioms Rates.turn_off
#print axioms Rates.atan2_off
#print axioms Rates.fault_cut
#print axioms Rates.scaled_le
#print axioms Rates.pow_off
#print axioms Rates.rule_sound
#print axioms Rates.grown_pays
#print axioms Rates.turn_sound
#print axioms Rates.Part.near
#print axioms Rates.parts_near
#print axioms Rates.square_nonneg'
#print axioms Rates.squares_le
#print axioms Rates.solved_sound
#print axioms Rates.fits_of
#print axioms Rates.program_sound
#print axioms Rates.drawn_sound
