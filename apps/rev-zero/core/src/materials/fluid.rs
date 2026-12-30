//! Fluids that a simulation can fill a space with, each at one temperature.

/// A fluid at the pressure of the air at sea level.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fluid {
    /// Never changes once shipped: "water-20".
    pub id: &'static str,
    /// What a person reads: "Water at 20 °C".
    pub name: &'static str,
    /// °C.
    pub temperature: f64,
    /// kg/m³.
    pub density: f64,
    /// Dynamic, in Pa·s.
    pub viscosity: f64,
    /// J/(kg·K), at constant pressure.
    pub specific_heat: f64,
    /// W/(m·K).
    pub conductivity: f64,
    /// Share of its volume that it grows by for each kelvin.
    pub expansion: f64,
    /// What it is when it has frozen. `None` where no source is known.
    pub frozen: Option<Frozen>,
    /// Where the values come from.
    pub source: &'static str,
}

/// A fluid that has become solid.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frozen {
    /// Where it freezes and melts, in °C.
    pub at: f64,
    /// What melting takes, in J/kg.
    pub takes: f64,
    /// J/(kg·K).
    pub specific_heat: f64,
    /// W/(m·K).
    pub conductivity: f64,
    pub source: &'static str,
}

/// Ice at 0 °C. Colder ice conducts a little better, 2.39 W/(m·K) at -20 °C.
const ICE: Frozen = Frozen {
    at: 0.0,
    takes: 334e3,
    specific_heat: 2050.0,
    conductivity: 2.22,
    source: "engineeringtoolbox.com, pages d_576 (ice) and d_96 (what melting takes)",
};

const FLUIDS: &[Fluid] = &[
    Fluid {
        id: "air-20",
        name: "Air at 20 °C",
        temperature: 20.0,
        density: 1.204,
        viscosity: 1.825e-5,
        specific_heat: 1007.0,
        conductivity: 0.02514,
        expansion: 3.41e-3,
        frozen: None,
        source: "Cengel and Cimbala, Fluid Mechanics, table A-9: me.psu.edu/cimbala. Expansion: that of an ideal gas",
    },
    Fluid {
        id: "air-60",
        name: "Air at 60 °C",
        temperature: 60.0,
        density: 1.059,
        viscosity: 2.008e-5,
        specific_heat: 1007.0,
        conductivity: 0.02808,
        expansion: 3.00e-3,
        frozen: None,
        source: "Cengel and Cimbala, Fluid Mechanics, table A-9: me.psu.edu/cimbala. Expansion: that of an ideal gas",
    },
    Fluid {
        id: "water-20",
        name: "Water at 20 °C",
        temperature: 20.0,
        density: 998.21,
        viscosity: 1.0016e-3,
        specific_heat: 4184.1,
        conductivity: 0.59801,
        expansion: 2.07e-4,
        frozen: Some(ICE),
        source: "NIST Chemistry WebBook, SRD 69: webbook.nist.gov. Expansion: from its densities at 19 and 21 °C",
    },
    Fluid {
        id: "water-60",
        name: "Water at 60 °C",
        temperature: 60.0,
        density: 983.2,
        viscosity: 4.6604e-4,
        specific_heat: 4185.0,
        conductivity: 0.651,
        expansion: 5.23e-4,
        frozen: Some(ICE),
        source: "NIST Chemistry WebBook, SRD 69: webbook.nist.gov. Expansion: from its densities at 59 and 61 °C",
    },
    // An oil of this grade has 46 mm²/s at 40 °C. The other values are those of fresh engine oil, read between two rows.
    Fluid {
        id: "oil-vg46-40",
        name: "Oil at 40 °C",
        temperature: 40.0,
        density: 876.0,
        viscosity: 0.0403,
        specific_heat: 1960.0,
        conductivity: 0.145,
        expansion: 7.0e-4,
        frozen: None,
        source: "Viscosity: the grade ISO VG 46, ISO 3448. The rest: fresh engine oil, engineeringtoolbox.com, pages d_2227, d_1260 and d_1262",
    },
];

pub fn fluid(id: &str) -> Option<&'static Fluid> {
    FLUIDS.iter().find(|fluid| fluid.id == id)
}

/// All there are.
pub fn fluids() -> &'static [Fluid] {
    FLUIDS
}

const _: () = {
    let mut at = 0;
    while at < FLUIDS.len() {
        let Fluid { id, name, temperature, density, viscosity, specific_heat, conductivity, expansion, frozen, source } = FLUIDS[at];
        assert!(super::is_id(id) && !name.is_empty() && !source.is_empty(), "a fluid lacks its id, name or source");
        assert!(temperature > -273.15 && density > 0.0 && density < 23_000.0, "a fluid that cannot be");
        assert!(viscosity > 0.0 && conductivity > 0.0 && specific_heat > 50.0, "a fluid that cannot be");
        assert!(expansion > 0.0 && expansion < 1e-2, "a fluid that cannot be");
        if let Some(Frozen { at, takes, specific_heat, conductivity, source }) = frozen {
            assert!(at > -273.15 && at < 100.0 && takes > 0.0 && specific_heat > 50.0 && conductivity > 0.0 && !source.is_empty(), "ice that cannot be");
        }
        let mut before = 0;
        while before < at {
            assert!(!super::is_same(FLUIDS[before].id, id), "two fluids have the same id");
            before += 1;
        }
        at += 1;
    }
};
