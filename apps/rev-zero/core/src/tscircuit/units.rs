//! Numbers as tscircuit writes them: `10k`, `4.7uF`, `1000mAh`, `12mm`.
//!
//! A number goes through decimal text once, so `100nF`, `0.1uF` and `1e-7` are one number, bit for bit. Multiplying by a power of
//! ten would not give that.
//!
//! Nothing here decides: what a unit is worth is settled, and `core/examples/tscircuit.rs` holds the values against tscircuit.

/// What a number measures, in SI, and lengths in millimetres.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Dim {
    Volt,
    Ampere,
    Ohm,
    Farad,
    Henry,
    Hertz,
    Coulomb,
    Millimetre,
}

const UNITS: [(&str, Dim, i32); 21] = [
    ("V", Dim::Volt, 0),
    ("volt", Dim::Volt, 0),
    ("volts", Dim::Volt, 0),
    ("A", Dim::Ampere, 0),
    ("amp", Dim::Ampere, 0),
    ("ampere", Dim::Ampere, 0),
    ("ohm", Dim::Ohm, 0),
    ("ohms", Dim::Ohm, 0),
    ("Ω", Dim::Ohm, 0),
    // The sign for ohms, which is another letter than the one above and looks the same.
    ("\u{2126}", Dim::Ohm, 0),
    ("R", Dim::Ohm, 0),
    ("F", Dim::Farad, 0),
    ("farad", Dim::Farad, 0),
    ("H", Dim::Henry, 0),
    ("henry", Dim::Henry, 0),
    ("Hz", Dim::Hertz, 0),
    ("hertz", Dim::Hertz, 0),
    ("C", Dim::Coulomb, 0),
    // A metre is 1,000 millimetres.
    ("m", Dim::Millimetre, 3),
    ("cm", Dim::Millimetre, 1),
    ("mm", Dim::Millimetre, 0),
];
const PREFIXES: [(&str, i32); 10] =
    [("p", -12), ("n", -9), ("u", -6), ("µ", -6), ("μ", -6), ("m", -3), ("k", 3), ("K", 3), ("M", 6), ("G", 9)];

/// `digits` times ten to the `power`, rounded once.
fn decimal(digits: &str, power: i32) -> Option<f64> {
    let (mantissa, own) = match digits.split_once(['e', 'E']) {
        Some((mantissa, own)) => (mantissa, own.parse::<i32>().ok()?),
        None => (digits, 0),
    };
    format!("{mantissa}e{}", own.checked_add(power)?).parse().ok().filter(|it: &f64| it.is_finite())
}

/// The number of a text that is known to be of `wanted`. A bare one, and one with only a prefix, are in its unit.
pub(super) fn read(text: &str, wanted: Dim) -> Option<f64> {
    let text = text.trim();
    // `1e-7` has a letter in it and no unit.
    if let Ok(number) = text.parse::<f64>() {
        return Some(number).filter(|it| it.is_finite());
    }
    let end = text.find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+'))).unwrap_or(text.len());
    let (digits, unit) = (&text[..end], text[end..].trim());
    if unit.is_empty() {
        return decimal(digits, 0);
    }
    if let Some((_, _, power)) = UNITS.iter().find(|(name, dim, _)| *name == unit && *dim == wanted) {
        return decimal(digits, *power);
    }
    if wanted == Dim::Millimetre {
        let inch = match unit {
            "in" | "inch" => 25.4,
            "mil" => 0.0254,
            _ => return None,
        };
        return decimal(digits, 0).map(|it| it * inch);
    }
    if wanted == Dim::Coulomb {
        let power = [("Ah", 0), ("mAh", -3)].iter().find(|(name, _)| *name == unit)?.1;
        return decimal(digits, power).map(|it| it * 3600.0);
    }
    PREFIXES.iter().find_map(|(prefix, power)| {
        let rest = unit.strip_prefix(prefix)?;
        let is_unit = rest.is_empty() || UNITS.iter().any(|(name, dim, _)| *name == rest && *dim == wanted);
        is_unit.then(|| decimal(digits, *power))?
    })
}

/// A share: `5%`, `0.05`.
pub(super) fn share(text: &str) -> Option<f64> {
    let share = match text.trim().strip_suffix('%') {
        Some(percent) => decimal(percent.trim(), -2)?,
        None => decimal(text.trim(), 0)?,
    };
    (0.0..1.0).contains(&share).then_some(share)
}
