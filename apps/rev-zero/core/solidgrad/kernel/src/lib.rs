// Changed for Rev0, as README.md beside `src` says.
//! Prototype geometry core for SolidGrad.
//!
//! Edges are defined by the surfaces that meet there, decisions are bounded by
//! signed distances, and construction carries derivatives. The design, its
//! limits and its acceptance criteria are in `docs/architecture/new-core.md`.

mod affine;
mod align;
mod approach;
mod ball;
mod blend;
mod boolean;
mod chart;
mod closest;
mod curve;
mod describe;
mod draft;
mod error;
mod fit;
mod flat;
mod flush;
mod folds;
mod intersect;
mod law;
mod lengthen;
mod loft;
mod measure;
mod mesh;
mod mitre;
mod offset;
mod overlap;
mod patch;
mod path;
mod pipe;
mod primitive;
mod read;
mod replace;
mod revolve;
mod scalar;
mod section;
mod sketch;
mod slab;
mod slip;
mod solid;
mod spline;
mod spread;
mod step;
mod stop;
mod strand;
mod surface;
mod sweep;
mod tape;
mod touch;
mod unite;
mod vec3;

pub use affine::Affine;
pub use align::align;
pub use approach::Gap;
pub use blend::Shape;
pub use boolean::{boolean, Op};
pub use closest::{Body, Feature, Reach};
pub use curve::Curve;
pub use describe::{EdgeInfo, FaceInfo, Fold, Path};
pub use draft::Draft;
pub use error::{Error, Result};
pub use fit::{fit_now, with_fit};
pub use intersect::intersect;
pub use law::Law;
pub use loft::{loft, smooth_loft};
pub use measure::{Measure, Quantity};
pub use mesh::{Mesh, MeshRates};
pub use path::{Step, SweepPath};
pub use pipe::{sweep, Along};
pub use primitive::{block, cone, cylinder, sphere, terrain};
pub use read::{list_step, read_solid, read_step, Listed, Part, ReadError};
pub use revolve::{revolve, torus};
pub use scalar::{Jet, Real, Var};
pub use section::Section;
pub use sketch::{extrude, polygon, Frame, Point2, Side, Spline};
pub use solid::{Coedge, Edge, Face, Kink, Place, Solid, SurfaceRecord, Tolerance, Vertex};
pub use stop::{stopping, Stopped};
pub use strand::{Ellipse, Strand};
pub use surface::{Kind, Placement, Projection, Surface};
pub use sweep::helix;
pub use unite::unite;
pub use vec3::Bounds;
