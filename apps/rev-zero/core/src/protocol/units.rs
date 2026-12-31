//! Units, and going from one to another without losing anything twice.
//!
//! A value is a whole number of ticks: millionths of the unit the model counts in. So 1/64 in is 396 875 ticks of a
//! millimetre, exactly. The model's own literal is the only truth. What a person sees is worked out from it, and goes back
//! only when they type something else, so looking at a value in inches a thousand times changes nothing.

/// What is counted. Two values can be compared, added or converted only when this is the same: an angle, a count and a
/// share have no dimension in physics, and are three things here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quantity {
    Length,
    Angle,
    /// Whole things: teeth, holes.
    Count,
    /// A share or a factor.
    Ratio,
    Mass,
    Area,
    Volume,
    Time,
    Force,
    Pressure,
    Temperature,
}

#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModelUnit {
    Micrometre,
    Millimetre,
    Centimetre,
    Metre,
    Inch,
    Foot,
    Degree,
    Radian,
    Turn,
    Piece,
    One,
    Percent,
    Milligram,
    Gram,
    Kilogram,
    Ounce,
    Pound,
    SquareMillimetre,
    SquareCentimetre,
    CubicMillimetre,
    Millilitre,
    Litre,
    Second,
    Newton,
    Megapascal,
    Celsius,
}

/// Ticks in one of a unit.
pub const TICKS: i64 = 1_000_000;

impl ModelUnit {
    pub const ALL: [Self; 26] = [
        Self::Micrometre,
        Self::Millimetre,
        Self::Centimetre,
        Self::Metre,
        Self::Inch,
        Self::Foot,
        Self::Degree,
        Self::Radian,
        Self::Turn,
        Self::Piece,
        Self::One,
        Self::Percent,
        Self::Milligram,
        Self::Gram,
        Self::Kilogram,
        Self::Ounce,
        Self::Pound,
        Self::SquareMillimetre,
        Self::SquareCentimetre,
        Self::CubicMillimetre,
        Self::Millilitre,
        Self::Litre,
        Self::Second,
        Self::Newton,
        Self::Megapascal,
        Self::Celsius,
    ];

    pub const fn quantity(self) -> Quantity {
        match self {
            Self::Micrometre | Self::Millimetre | Self::Centimetre | Self::Metre | Self::Inch | Self::Foot => Quantity::Length,
            Self::Degree | Self::Radian | Self::Turn => Quantity::Angle,
            Self::Piece => Quantity::Count,
            Self::One | Self::Percent => Quantity::Ratio,
            Self::Milligram | Self::Gram | Self::Kilogram | Self::Ounce | Self::Pound => Quantity::Mass,
            Self::CubicMillimetre | Self::Millilitre | Self::Litre => Quantity::Volume,
            Self::SquareMillimetre | Self::SquareCentimetre => Quantity::Area,
            Self::Second => Quantity::Time,
            Self::Newton => Quantity::Force,
            Self::Megapascal => Quantity::Pressure,
            Self::Celsius => Quantity::Temperature,
        }
    }

    /// How many of the quantity's first unit (mm, °, piece, one, g, mm³) this is, as a fraction. Exact for every unit but
    /// the radian, which has none and is right to a hundred-millionth.
    pub const fn size(self) -> (i64, i64) {
        match self {
            Self::Micrometre => (1, 1_000),
            Self::Centimetre => (10, 1),
            Self::Metre => (1_000, 1),
            Self::Inch => (127, 5),
            Self::Foot => (1_524, 5),
            Self::Radian => (2_864_789, 50_000),
            Self::Turn => (360, 1),
            Self::Percent => (1, 100),
            Self::Milligram => (1, 1_000),
            Self::Kilogram => (1_000, 1),
            Self::Ounce => (45_359_237, 1_600_000),
            Self::Pound => (45_359_237, 100_000),
            Self::Millilitre => (1_000, 1),
            Self::Litre => (1_000_000, 1),
            Self::SquareCentimetre => (100, 1),
            Self::Millimetre | Self::Degree | Self::Piece | Self::One | Self::Gram | Self::SquareMillimetre | Self::CubicMillimetre => (1, 1),
            Self::Second | Self::Newton | Self::Megapascal | Self::Celsius => (1, 1),
        }
    }

    pub const fn sign(self) -> &'static str {
        match self {
            Self::Micrometre => "µm",
            Self::Millimetre => "mm",
            Self::Centimetre => "cm",
            Self::Metre => "m",
            Self::Inch => "in",
            Self::Foot => "ft",
            Self::Degree => "°",
            Self::Radian => "rad",
            Self::Turn => "turns",
            Self::Piece | Self::One => "",
            Self::Percent => "%",
            Self::Milligram => "mg",
            Self::Gram => "g",
            Self::Kilogram => "kg",
            Self::Ounce => "oz",
            Self::Pound => "lb",
            Self::SquareMillimetre => "mm²",
            Self::SquareCentimetre => "cm²",
            Self::CubicMillimetre => "mm³",
            Self::Millilitre => "ml",
            Self::Litre => "l",
            Self::Second => "s",
            Self::Newton => "N",
            Self::Megapascal => "MPa",
            Self::Celsius => "°C",
        }
    }

    /// A number with the sign where people write it: `80 mm`, `60°`.
    pub fn beside(self, number: &str) -> String {
        match self.sign() {
            "" => number.to_owned(),
            sign @ ("°" | "%") => format!("{number}{sign}"),
            sign => format!("{number} {sign}"),
        }
    }

    /// The unit as it is read out: `1 millimetre`, `80 millimetres`. Nothing for a count or a share.
    pub const fn spoken(self, is_one: bool) -> &'static str {
        let (one, many) = match self {
            Self::Micrometre => ("micrometre", "micrometres"),
            Self::Millimetre => ("millimetre", "millimetres"),
            Self::Centimetre => ("centimetre", "centimetres"),
            Self::Metre => ("metre", "metres"),
            Self::Inch => ("inch", "inches"),
            Self::Foot => ("foot", "feet"),
            Self::Degree => ("degree", "degrees"),
            Self::Radian => ("radian", "radians"),
            Self::Turn => ("turn", "turns"),
            Self::Piece | Self::One => ("", ""),
            Self::Percent => ("percent", "percent"),
            Self::Milligram => ("milligram", "milligrams"),
            Self::Gram => ("gram", "grams"),
            Self::Kilogram => ("kilogram", "kilograms"),
            Self::Ounce => ("ounce", "ounces"),
            Self::Pound => ("pound", "pounds"),
            Self::SquareMillimetre => ("square millimetre", "square millimetres"),
            Self::SquareCentimetre => ("square centimetre", "square centimetres"),
            Self::CubicMillimetre => ("cubic millimetre", "cubic millimetres"),
            Self::Millilitre => ("millilitre", "millilitres"),
            Self::Litre => ("litre", "litres"),
            Self::Second => ("second", "seconds"),
            Self::Newton => ("newton", "newtons"),
            Self::Megapascal => ("megapascal", "megapascals"),
            Self::Celsius => ("degree Celsius", "degrees Celsius"),
        };
        if is_one { one } else { many }
    }
}

/// The whole number nearest to `n / d`, for a `d` above nothing. A half goes up. `specs/units/Nearest.lean` proves it for all numbers.
pub const fn nearest(n: i64, d: i64) -> Option<i64> {
    if d <= 0 {
        return None;
    }
    let (whole, rest) = (n.div_euclid(d), n.rem_euclid(d));
    // `rest * 2 >= d`, written so that it cannot overflow.
    if rest >= d - rest { whole.checked_add(1) } else { Some(whole) }
}

const fn shared(a: i64, b: i64) -> i64 {
    let (mut a, mut b) = (a, b);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

/// `value * n / d`, rounded once. Everything the two have in common goes first, so that common units stay small.
/// `None` when the number is larger than a model can be.
pub const fn scaled(value: i64, (n, d): (i64, i64)) -> Option<i64> {
    match value.checked_mul(n) {
        Some(over) => nearest(over, d),
        None => None,
    }
}

/// The product of two fractions in its lowest terms. Both are in theirs and above nothing.
const fn times((an, ad): (i64, i64), (bn, bd): (i64, i64)) -> Option<(i64, i64)> {
    let (one, other) = (shared(an, bd), shared(bn, ad));
    match ((an / one).checked_mul(bn / other), (ad / other).checked_mul(bd / one)) {
        (Some(n), Some(d)) => Some((n, d)),
        _ => None,
    }
}

/// How many of `to` one of `from` is.
const fn rate(from: ModelUnit, to: ModelUnit) -> Option<(i64, i64)> {
    let (tn, td) = to.size();
    times(from.size(), (td, tn))
}

/// `n / d` of `from` in ticks of `to`. `d` is 1 to a million. `None` when the two do not count the same thing, or the
/// number is larger than a model can be.
pub fn converted(n: i64, d: i64, from: ModelUnit, to: ModelUnit) -> Option<i64> {
    if from.quantity() as u8 != to.quantity() as u8 || d <= 0 {
        return None;
    }
    let part = shared(TICKS, d);
    scaled(n, times(rate(from, to)?, (TICKS / part, d / part))?)
}

/// A number as it is shown: `mantissa` whole parts of `10^-digits` of a unit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shown {
    pub mantissa: i64,
    pub digits: u8,
}

pub const MOST_DIGITS: u8 = 4;

pub const fn tens(digits: u8) -> i64 {
    match digits {
        0 => 1,
        1 => 10,
        2 => 100,
        3 => 1_000,
        _ => 10_000,
    }
}

/// How a value of the model is shown in the unit the person likes.
pub fn shown(ticks: i64, model: ModelUnit, liked: ModelUnit, digits: u8) -> Option<Shown> {
    if model.quantity() != liked.quantity() || digits > most_digits(model, liked) {
        return None;
    }
    // Four digits at most, so the millionth stays a whole number.
    let mantissa = scaled(ticks, times(rate(model, liked)?, (1, TICKS / tens(digits)))?)?;
    Some(Shown { mantissa, digits })
}

/// The fewest digits at which two neighbouring steps look different, so that a slider's number always moves with it and
/// never shows digits that mean nothing. Without a step, a hundredth of a millimetre or two digits.
pub fn digits_for(step: i64, model: ModelUnit, liked: ModelUnit) -> u8 {
    if step <= 0 {
        return 2;
    }
    let Some((n, d)) = rate(model, liked) else { return MOST_DIGITS };
    let (one, under) = (i128::from(step) * i128::from(n), i128::from(d) * i128::from(TICKS));
    (0..MOST_DIGITS).find(|digits| one * i128::from(tens(*digits)) >= under).unwrap_or(MOST_DIGITS).min(most_digits(model, liked))
}

/// The most digits at which a number on the screen can be typed back and be the same one: neighbours on the screen lie more
/// than a tick apart. This is what `no_creeping` in `specs/units/Nearest.lean` asks for.
pub fn most_digits(model: ModelUnit, liked: ModelUnit) -> u8 {
    let Some((n, d)) = rate(model, liked) else { return 0 };
    let apart = |digits: u8| i128::from(d) * i128::from(TICKS / tens(digits)) > i128::from(n);
    (0..=MOST_DIGITS).rev().find(|digits| apart(*digits)).unwrap_or(0)
}

/// The digits when the step and the end it is counted from are in the model's own unit: every step is shown whole.
pub fn digits_in_full(step: i64, least: i64) -> u8 {
    let whole = |digits: u8| {
        let part = TICKS / tens(digits);
        step % part == 0 && least % part == 0
    };
    (0..MOST_DIGITS).find(|digits| whole(*digits)).unwrap_or(MOST_DIGITS)
}

/// The fewest digits that say the value to its last tick, as far as the screen goes.
pub fn digits_exact(ticks: i64, model: ModelUnit, liked: ModelUnit) -> u8 {
    let most = most_digits(model, liked);
    let is_whole = |digits: &u8| {
        let back = shown(ticks, model, liked, *digits).and_then(|it| converted(it.mantissa, tens(it.digits), liked, model));
        back == Some(ticks)
    };
    (0..most).find(is_whole).unwrap_or(most)
}

impl Shown {
    /// `1.50 mm`, with the sign the person's language puts before the parts.
    pub fn text(self, unit: ModelUnit, point: char) -> String {
        let (whole, part) = (self.mantissa.unsigned_abs() / tens(self.digits) as u64, self.mantissa.unsigned_abs() % tens(self.digits) as u64);
        let minus = if self.mantissa < 0 { "−" } else { "" };
        let mut text = format!("{minus}{whole}");
        if self.digits > 0 {
            text += &format!("{point}{part:0width$}", width = usize::from(self.digits));
        }
        unit.beside(&text)
    }
}
