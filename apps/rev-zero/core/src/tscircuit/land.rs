//! What a footprint's text says: how many pads it has, which of them is the plus, and about where they are. The names are
//! tscircuit's.
//!
//! How many there are is exact, and a text that is not known is refused. Where they are is good enough to draw a part and to
//! see which pads are neighbours. It is not what a board is made from.
//!
//! Nothing here decides: what a footprint means is tscircuit's, and `core/examples/tscircuit.rs` holds the pins that come of it
//! against tscircuit itself.

/// How the pads of a part lie, seen from above, in millimetres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Lie {
    /// Two rows, counted down the left and up the right.
    Rows { pitch: f64, across: f64 },
    /// One row, from the left.
    Row { pitch: f64 },
    /// Four sides, counted down the left and then round.
    Sides { pitch: f64 },
    /// Rows from the top, each from the left.
    Grid { pitch: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Land {
    pub pads: u32,
    pub lie: Lie,
}

/// Length and width of two-pin parts by their size in hundredths of an inch.
const CHIPS: [(&str, f64, f64); 11] = [
    ("01005", 0.4, 0.2),
    ("0201", 0.6, 0.3),
    ("0402", 1.0, 0.5),
    ("0603", 1.6, 0.8),
    ("0805", 2.0, 1.25),
    ("1206", 3.2, 1.6),
    ("1210", 3.2, 2.5),
    ("1812", 4.5, 3.2),
    ("2010", 5.0, 2.5),
    ("2512", 6.3, 3.2),
    ("0612", 1.6, 3.2),
];

fn length(text: &str, key: &str) -> Option<f64> {
    text.split('_').skip(1).find_map(|piece| super::units::read(piece.strip_prefix(key)?, super::units::Dim::Millimetre)).filter(|it| *it > 0.0)
}

/// Nothing for a text that is not known.
pub(super) fn of(text: &str) -> Option<Land> {
    let first = text.split('_').next().unwrap_or(text);
    let digits: String = first.chars().skip_while(|c| !c.is_ascii_digit()).collect();
    let family = &first[..first.len() - digits.len()];
    let count = digits.parse::<u32>().ok().filter(|count| (1..=MOST).contains(count));
    let thermal = u32::from(text.contains("thermalpad"));
    let rows = |pads: u32, pitch: f64, across: f64| {
        Some(Land { pads, lie: Lie::Rows { pitch: length(text, "p").unwrap_or(pitch), across: length(text, "w").unwrap_or(across) } })
    };
    let two = |long: f64| rows(2, 1.0, long);
    match family {
        "soic" | "sop" => rows(count? + thermal, 1.27, 5.4),
        "ssop" | "tssop" => rows(count? + thermal, 0.65, 5.8),
        "msop" => rows(count? + thermal, 0.65, 4.4),
        "vssop" => rows(count? + thermal, 0.5, 4.4),
        "dfn" | "son" => rows(count? + thermal, 0.5, 2.8),
        "dip" => rows(count? + thermal, 2.54, 7.62),
        "qfn" | "lqfp" | "qfp" | "tqfp" | "quad" => Some(Land { pads: count? + thermal, lie: Lie::Sides { pitch: length(text, "p").unwrap_or(0.5) } }),
        "bga" => Some(Land { pads: count? + thermal, lie: Lie::Grid { pitch: length(text, "p").unwrap_or(0.8) } }),
        "pinrow" => Some(Land { pads: count?, lie: Lie::Row { pitch: length(text, "p").unwrap_or(2.54) } }),
        "jst" => {
            let pads = count.or_else(|| text.rsplit('_').next()?.parse().ok().filter(|count| (1..=MOST).contains(count)))?;
            Some(Land { pads, lie: Lie::Row { pitch: length(text, "p").unwrap_or(2.0) } })
        }
        "solderjumper" => Some(Land { pads: count?, lie: Lie::Row { pitch: 1.5 } }),
        "sot" => {
            let pads = match (first, text.split('_').nth(1)) {
                ("sot23", Some("5")) => 5,
                ("sot23", Some("6")) | ("sot363" | "sot563", _) => 6,
                ("sot23" | "sot89", _) => 3,
                ("sot223" | "sot343", _) => 4,
                _ => return None,
            };
            rows(pads, 0.95, 2.4)
        }
        "to" if matches!(first, "to92" | "to220" | "to252") => Some(Land { pads: 3, lie: Lie::Row { pitch: 2.54 } }),
        "dpak" => Some(Land { pads: 3, lie: Lie::Row { pitch: 2.28 } }),
        "potentiometer" => Some(Land { pads: 3, lie: Lie::Row { pitch: 5.0 } }),
        "pushbutton" => rows(4, 4.5, 6.5),
        "" | "cap" | "res" | "led" | "diode" => two(CHIPS.iter().find(|(name, ..)| *name == digits).map_or(2.0, |(_, long, _)| *long)),
        "sod" | "sma" | "smb" | "smc" | "minimelf" | "melf" => two(4.0),
        "hc" | "axial" | "radial" | "electrolytic" => two(length(text, "p").unwrap_or(5.0)),
        "platedhole" | "smtpad" => Some(Land { pads: 1, lie: Lie::Row { pitch: 1.0 } }),
        _ => None,
    }
}

/// More pins than any part has. A count comes from a script, and each pin is a thing in a stage.
pub(super) const MOST: u32 = 2_048;

/// Where pad `number` of `pads` is, from the middle of the part. Numbers begin at 1.
pub(super) fn place(land: Land, number: u32) -> [f64; 2] {
    let Land { pads, lie } = land;
    let at = f64::from(number.saturating_sub(1).min(pads.saturating_sub(1)));
    let all = f64::from(pads.max(1));
    match lie {
        Lie::Row { pitch } => [(at - (all - 1.0) / 2.0) * pitch, 0.0],
        Lie::Rows { pitch, across } => {
            let left = f64::from(pads.div_ceil(2));
            let middle = (left - 1.0) / 2.0;
            if at < left { [-across / 2.0, (middle - at) * pitch] } else { [across / 2.0, (at - left - (all - left - 1.0) / 2.0) * pitch] }
        }
        Lie::Sides { pitch } => {
            let side = f64::from(pads.div_ceil(4));
            let (turn, along) = ((at / side).floor(), (at % side - (side - 1.0) / 2.0) * pitch);
            let out = (side + 2.0) / 2.0 * pitch;
            match turn as u32 {
                0 => [-out, -along],
                1 => [along, -out],
                2 => [out, along],
                _ => [-along, out],
            }
        }
        Lie::Grid { pitch } => {
            let side = all.sqrt().ceil();
            [(at % side - (side - 1.0) / 2.0) * pitch, ((side - 1.0) / 2.0 - (at / side).floor()) * pitch]
        }
    }
}

/// Which pin of two a footprint's text says is plus: `_positivepin2` for a capacitor, `_anodepin2` for a diode and a lamp.
pub(super) fn plus_pin(is_capacitor: bool, text: &str) -> u32 {
    let of = |key: &str| text.split('_').find_map(|piece| piece.strip_prefix(key)?.parse::<u32>().ok());
    let (plus, minus) = if is_capacitor { ("positivepin", "negativepin") } else { ("anodepin", "cathodepin") };
    let usual = if !is_capacitor && (text.starts_with("do219ad") || text.starts_with("sod323he")) { 2 } else { 1 };
    of(plus).or_else(|| of(minus).map(|it| 3 - it.min(2))).unwrap_or(usual).clamp(1, 2)
}
