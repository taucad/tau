//! What a person types into the field of a value: `2.5 cm`, `1/4 in`, `3 1/2"`, `-7`, `1,5`.
//!
//! The number is read by a machine that takes one byte at a time, so that it can be proved for text of any length. The unit
//! after it is looked up. Anything that is not plain is refused with a reason, and nothing changes.

use super::units::{converted, ModelUnit, TICKS};

/// Where the reading is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Start,
    /// After a sign.
    Signed,
    Whole,
    /// After the point, before a digit.
    Point,
    Parts,
    /// After a whole number and a space: a fraction may follow.
    Gap,
    /// The digits before a slash.
    Over,
    Slash,
    Under,
    /// After a number and a space. Only more space may follow.
    Done,
    /// It is no number that can be read.
    Bad,
    /// It is one, but longer or finer than a model can be.
    TooMuch,
}

/// The value read so far is `whole + n / d`, below nothing if `minus`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    pub phase: Phase,
    pub minus: bool,
    pub whole: i64,
    pub n: i64,
    pub d: i64,
}

pub const MOST_WHOLE: i64 = 9_999_999;
/// The finest fraction: 1/128 in and 1/1000 are fine, 1/123456 is a slip.
pub const MOST_UNDER: i64 = 1_000;
pub const MOST_PART: i64 = 1_000_000;

pub const START: Reading = Reading { phase: Phase::Start, minus: false, whole: 0, n: 0, d: 1 };

pub const fn is_number(phase: Phase) -> bool {
    matches!(phase, Phase::Whole | Phase::Parts | Phase::Gap | Phase::Under | Phase::Done)
}

/// One more byte of the number.
pub fn read(now: Reading, byte: u8) -> Reading {
    use Phase::*;
    let go = |phase| Reading { phase, ..now };
    let digit = i64::from(byte.wrapping_sub(b'0'));
    match (now.phase, byte) {
        (Bad | TooMuch, _) => now,
        (Start, b' ') => now,
        (Start, b'-') => Reading { phase: Signed, minus: true, ..now },
        (Start, b'+') => go(Signed),
        (Start | Signed, b'0'..=b'9') => Reading { phase: Whole, whole: digit, ..now },
        (Start | Signed, b'.' | b',') => go(Point),
        (Whole, b'0'..=b'9') if now.whole <= (MOST_WHOLE - digit) / 10 => Reading { whole: now.whole * 10 + digit, ..now },
        (Whole, b'0'..=b'9') => go(TooMuch),
        (Whole, b'.' | b',') => go(Point),
        (Whole, b' ') => go(Gap),
        // `1/4`: what was read so far stood over the line.
        (Whole, b'/') => Reading { phase: Slash, n: now.whole, whole: 0, ..now },
        (Point | Parts, b'0'..=b'9') if now.d < MOST_PART => Reading { phase: Parts, n: now.n * 10 + digit, d: now.d * 10, ..now },
        // More digits than a tick can hold change nothing.
        (Parts, b'0'..=b'9') => now,
        (Parts | Under, b' ') => go(Done),
        (Done, b' ') => now,
        (Gap, b' ') => now,
        (Gap, b'0'..=b'9') => Reading { phase: Over, n: digit, ..now },
        (Over, b'0'..=b'9') if now.n <= (MOST_WHOLE - digit) / 10 => Reading { n: now.n * 10 + digit, ..now },
        (Over, b'0'..=b'9') => go(TooMuch),
        (Over, b'/') => go(Slash),
        (Slash, b'1'..=b'9') => Reading { phase: Under, d: digit, ..now },
        (Under, b'0'..=b'9') if now.d <= (MOST_UNDER - digit) / 10 => Reading { d: now.d * 10 + digit, ..now },
        (Under, b'0'..=b'9') => go(TooMuch),
        _ => go(Bad),
    }
}

/// Why nothing was set. The screen has a sentence for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slip {
    /// “Type a number, such as 12.5.”
    NotANumber,
    /// “1,234 can be read in two ways. Leave out the comma.”
    Unclear,
    /// “I do not know this unit.”
    UnknownUnit,
    /// “This is an angle, so it cannot be in cm.”
    OtherQuantity { typed: ModelUnit },
    /// “There cannot be 2.5 of them.”
    NotWhole,
    /// “That is too large for a model.”
    TooLarge,
}

/// The unit a person may write. `None` for a word that is no unit here. A `"` is an inch, as is `″`.
pub fn unit(word: &str) -> Option<ModelUnit> {
    Some(match word {
        "um" | "µm" | "μm" | "micron" | "microns" | "micrometre" | "micrometres" | "micrometer" | "micrometers" => ModelUnit::Micrometre,
        "mm" | "millimetre" | "millimetres" | "millimeter" | "millimeters" => ModelUnit::Millimetre,
        "cm" | "centimetre" | "centimetres" | "centimeter" | "centimeters" => ModelUnit::Centimetre,
        "m" | "metre" | "metres" | "meter" | "meters" => ModelUnit::Metre,
        "in" | "in." | "inch" | "inches" | "\"" | "″" | "”" => ModelUnit::Inch,
        "ft" | "foot" | "feet" | "'" | "′" | "’" => ModelUnit::Foot,
        "°" | "deg" | "degree" | "degrees" => ModelUnit::Degree,
        "rad" | "radian" | "radians" => ModelUnit::Radian,
        "turn" | "turns" => ModelUnit::Turn,
        "%" | "percent" => ModelUnit::Percent,
        "mg" | "milligram" | "milligrams" => ModelUnit::Milligram,
        "g" | "gram" | "grams" => ModelUnit::Gram,
        "kg" | "kilo" | "kilos" | "kilogram" | "kilograms" => ModelUnit::Kilogram,
        "oz" | "ounce" | "ounces" => ModelUnit::Ounce,
        "lb" | "lbs" | "pound" | "pounds" => ModelUnit::Pound,
        "mm2" | "mm²" => ModelUnit::SquareMillimetre,
        "cm2" | "cm²" => ModelUnit::SquareCentimetre,
        "s" | "second" | "seconds" => ModelUnit::Second,
        // In small letters, as the whole field is read.
        "n" | "newton" | "newtons" => ModelUnit::Newton,
        "mpa" | "megapascal" | "megapascals" => ModelUnit::Megapascal,
        "°c" | "celsius" => ModelUnit::Celsius,
        "mm3" | "mm³" => ModelUnit::CubicMillimetre,
        "ml" | "cm3" | "cm³" | "millilitre" | "millilitres" | "milliliter" | "milliliters" => ModelUnit::Millilitre,
        "l" | "litre" | "litres" | "liter" | "liters" => ModelUnit::Litre,
        _ => return None,
    })
}

/// The unit that a comment in a model ends in, and the comment without it: `Width of the box (mm)`. Only these, as they are
/// here, so that other words in brackets stay words.
pub fn noted(comment: &str) -> Option<(&str, ModelUnit)> {
    let (rest, word) = comment.trim_end().strip_suffix(')')?.rsplit_once('(')?;
    let unit = match word.trim() {
        "count" => ModelUnit::Piece,
        "share" => ModelUnit::One,
        "s" => ModelUnit::Second,
        "N" => ModelUnit::Newton,
        "MPa" => ModelUnit::Megapascal,
        "°C" => ModelUnit::Celsius,
        "um" | "µm" | "μm" | "mm" | "cm" | "m" | "in" | "ft" | "°" | "deg" | "rad" | "turns" | "%" | "mg" | "g" | "kg" | "oz" | "lb" | "mm2" | "mm²" | "cm2" | "cm²" | "mm3" | "mm³"
        | "ml" | "cm3" | "cm³" | "l" => unit(word.trim())?,
        _ => return None,
    };
    Some((rest.trim_end(), unit))
}

/// The number read, in ticks of the model's unit. `liked` is the unit on the screen, which a bare number is in.
pub fn settled(read: Reading, said: Option<ModelUnit>, model: ModelUnit, liked: ModelUnit) -> Result<i64, Slip> {
    if read.phase == Phase::TooMuch {
        return Err(Slip::TooLarge);
    }
    if !is_number(read.phase) {
        return Err(Slip::NotANumber);
    }
    let from = said.unwrap_or(liked);
    if from.quantity() != model.quantity() {
        return Err(Slip::OtherQuantity { typed: from });
    }
    let over = read.whole * read.d + read.n;
    let ticks = converted(if read.minus { -over } else { over }, read.d, from, model).ok_or(Slip::TooLarge)?;
    if model == ModelUnit::Piece && ticks % TICKS != 0 {
        return Err(Slip::NotWhole);
    }
    Ok(ticks)
}

/// The whole of what stands in the field.
pub fn typed(text: &str, model: ModelUnit, liked: ModelUnit, comma_is_point: bool) -> Result<i64, Slip> {
    let text = text.trim().replace('−', "-");
    // `3 1/2` has a space inside the number, so the unit starts at the first byte that no number has.
    let end = text.find(|c: char| !(c.is_ascii_digit() || matches!(c, ' ' | '.' | ',' | '/' | '-' | '+'))).unwrap_or(text.len());
    let (number, word) = (text[..end].trim(), text[end..].trim().to_lowercase());
    if number.is_empty() {
        return Err(Slip::NotANumber);
    }
    // Where a point is the point, `1,234` is as likely a thousand as it is one and a bit, and the other way round.
    let other = if comma_is_point { '.' } else { ',' };
    if number.split_once(other).is_some_and(|(before, after)| after.len() == 3 && !matches!(before, "" | "0" | "-0")) {
        return Err(Slip::Unclear);
    }
    let said = if word.is_empty() { None } else { Some(unit(&word).ok_or(Slip::UnknownUnit)?) };
    settled(number.bytes().fold(START, read), said, model, liked)
}

/// What comes of leaving the field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Entered {
    /// The number on the screen is as it was, so the value is too, to its last digit.
    Same,
    Set { ticks: i64 },
    Slipped { slip: Slip },
}

pub fn entered(before: &str, text: &str, now: i64, model: ModelUnit, liked: ModelUnit, comma_is_point: bool) -> Entered {
    if text.trim() == before.trim() {
        return Entered::Same;
    }
    match typed(text, model, liked, comma_is_point) {
        Ok(ticks) if ticks == now => Entered::Same,
        Ok(ticks) => Entered::Set { ticks },
        Err(slip) => Entered::Slipped { slip },
    }
}

/// Whether a text says a unit, which only fits where the model says what a value counts.
pub fn says_a_unit(text: &str) -> bool {
    text.chars().any(|c| c.is_alphabetic() || matches!(c, '%' | '°' | '"' | '\'' | '″' | '′' | '”' | '’'))
}
