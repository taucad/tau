//! STEP export, so other systems can check a solid independently.

use crate::curve::{handle, Sample};
use crate::error::Result;
use crate::solid::{Coedge, Face, Solid};
use crate::surface::{Kind, Net, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, P};
use std::f64::consts::TAU;
use std::fmt::Write;

struct Writer {
    text: String,
    next: usize,
    /// Added to every point.
    at: P,
}

impl Writer {
    fn put(&mut self, body: String) -> usize {
        self.next += 1;
        writeln!(self.text, "#{}={body};", self.next).unwrap();
        self.next
    }
    fn point(&mut self, p: &P) -> usize {
        self.put(format!(
            "CARTESIAN_POINT('',({}))",
            numbers(&add(p, &self.at))
        ))
    }
    /// A bound of a face that is a single point.
    fn at_point(&mut self, p: &P) -> usize {
        let p = self.point(p);
        let v = self.put(format!("VERTEX_POINT('',#{p})"));
        let ring = self.put(format!("VERTEX_LOOP('',#{v})"));
        self.put(format!("FACE_BOUND('',#{ring},.T.)"))
    }
    fn direction(&mut self, d: &P) -> usize {
        self.put(format!("DIRECTION('',({}))", numbers(d)))
    }
    fn placement(&mut self, origin: &P, z: &P, x: &P) -> usize {
        let (o, z, x) = (self.point(origin), self.direction(z), self.direction(x));
        self.put(format!("AXIS2_PLACEMENT_3D('',#{o},#{z},#{x})"))
    }
    fn spline(&mut self, n: &Net) -> usize {
        // Readers expect the poles at the ends of a closed surface to lie on it.
        let (grid, poles) = if n.grid.closed != [false; 2] {
            n.grid.opened(&n.poles)
        } else {
            ((*n.grid).clone(), n.poles.clone())
        };
        let around = n.grid.closed.map(|c| if c { ".T." } else { ".F." });
        let row = grid.count(0);
        let poles: Vec<usize> = poles.iter().map(|p| self.point(p)).collect();
        // STEP lists poles by `u` first.
        let net: Vec<String> = (0..row)
            .map(|i| {
                let column: Vec<usize> = poles[i..].iter().step_by(row).copied().collect();
                format!("({})", refs(&column))
            })
            .collect();
        let knots = [0, 1].map(|k| {
            let mut all = grid.knots[k].clone();
            all.dedup();
            all
        });
        let repeats = [0, 1].map(|k| {
            let count = |x: &f64| grid.knots[k].iter().filter(|y| *y == x).count().to_string();
            knots[k].iter().map(count).collect::<Vec<_>>().join(",")
        });
        let [p, q] = grid.degree;
        let form = format!(
            "{p},{q},({}),.UNSPECIFIED.,{},{},.F.",
            net.join(","),
            around[0],
            around[1]
        );
        let knots = format!(
            "({}),({}),({}),({}),.UNSPECIFIED.",
            repeats[0],
            repeats[1],
            numbers(&knots[0]),
            numbers(&knots[1]),
        );
        let Some(w) = &grid.weights else {
            return self.put(format!("B_SPLINE_SURFACE_WITH_KNOTS('',{form},{knots})"));
        };
        let column = |i: usize| w[i..].iter().step_by(row).copied().collect::<Vec<f64>>();
        let weights: Vec<String> = (0..row)
            .map(|i| format!("({})", numbers(&column(i))))
            .collect();
        self.put(format!(
            "(BOUNDED_SURFACE() B_SPLINE_SURFACE({form}) B_SPLINE_SURFACE_WITH_KNOTS({knots}) \
             GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_SURFACE(({})) \
             REPRESENTATION_ITEM('') SURFACE())",
            weights.join(","),
        ))
    }
    /// The circle of a turned arc at `u`, with the lower pole first.
    fn meridian(&mut self, s: &Surface, pole: f64, u: f64) -> usize {
        let out = along(&scale(&s.x, &u.cos()), u.sin(), &s.y);
        let center = along(&s.origin, s.a, &out);
        let start = along(&scale(&out, &pole.cos()), -pole.sin(), &s.z);
        let at = self.placement(&center, &cross(&out, &s.z), &start);
        self.put(format!("CIRCLE('',#{at},{})", real(s.b)))
    }
    /// An arc turned around the axis that it starts and ends on. STEP has a
    /// degenerate torus for this, but readers take that for a whole one.
    fn turned_arc(&mut self, s: &Surface, pole: f64) -> usize {
        let circle = self.meridian(s, pole, 0.0);
        let arc = self.put(format!(
            "TRIMMED_CURVE('',#{circle},(PARAMETER_VALUE(0.)),(PARAMETER_VALUE({})),.T.,.PARAMETER.)",
            real(2.0 * pole)
        ));
        let (origin, z) = (self.point(&s.origin), self.direction(&s.z));
        let axis = self.put(format!("AXIS1_PLACEMENT('',#{origin},#{z})"));
        self.put(format!("SURFACE_OF_REVOLUTION('',#{arc},#{axis})"))
    }
    fn surface(&mut self, s: &Surface) -> usize {
        if let Some(n) = &s.net {
            return self.spline(n);
        }
        if let Some(net) = s.fitted() {
            return self.spline(&net);
        }
        if let Some(pole) = s.pole() {
            return self.turned_arc(s, pole);
        }
        // STEP cones need a positive half-angle.
        let flip = s.kind == Kind::Cone && s.b < 0.0;
        let z = scale(&s.z, &if flip { -1.0 } else { 1.0 });
        let at = self.placement(&s.origin, &z, &s.x);
        let a = real(s.a);
        // A cone can be about to open from a cylinder or from a flat disc.
        let kind = match s.kind {
            Kind::Cone if s.b.abs() < 1e-12 => Kind::Cylinder,
            Kind::Cone if s.b.cos() < 1e-12 => Kind::Plane,
            kind => kind,
        };
        self.put(match kind {
            Kind::Plane => format!("PLANE('',#{at})"),
            Kind::Cylinder => format!("CYLINDRICAL_SURFACE('',#{at},{a})"),
            Kind::Cone => format!("CONICAL_SURFACE('',#{at},{a},{})", real(s.b.abs())),
            Kind::Sphere => format!("SPHERICAL_SURFACE('',#{at},{a})"),
            Kind::Torus => format!("TOROIDAL_SURFACE('',#{at},{a},{})", real(s.b)),
            Kind::Helix | Kind::Spline => unreachable!("handled above"),
        })
    }
}

/// A curve that STEP can state exactly.
enum Exact {
    Line {
        at: P,
        along: P,
    },
    Circle {
        centre: P,
        axis: P,
        start: P,
        radius: f64,
    },
}

/// The line or circle through all these samples, if there is one to `tol`.
fn exact(samples: &[Sample], tol: f64) -> Option<Exact> {
    let first = &samples[0];
    let turn = |s: &Sample| norm(&cross(&first.tangent, &s.tangent));
    let far = samples.iter().max_by(|a, b| turn(a).total_cmp(&turn(b)))?;
    let straight = |s: &Sample| {
        let gap = sub(&s.p, &first.p);
        turn(s) < 1e-9 && norm(&cross(&first.tangent, &gap)) < tol
    };
    if samples.iter().all(straight) {
        return Some(Exact::Line {
            at: first.p,
            along: first.tangent,
        });
    }
    if turn(far) < 1e-6 {
        return None;
    }
    // Two tangents give the plane of a circle, and the normals its centre.
    // Which way it turns depends on the first step along it.
    let mut axis = unit(&cross(&first.tangent, &far.tangent));
    if dot(&axis, &cross(&first.tangent, &samples[1].tangent)) < 0.0 {
        axis = scale(&axis, &-1.0);
    }
    let inward = |s: &Sample| cross(&axis, &s.tangent);
    let apart = sub(&inward(first), &inward(far));
    let radius = dot(&sub(&far.p, &first.p), &apart) / dot(&apart, &apart);
    let centre = along(&first.p, radius, &inward(first));
    let round = |s: &Sample| {
        dist(&along(&s.p, radius, &inward(s)), &centre) < tol && dot(&axis, &s.tangent).abs() < 1e-9
    };
    let fits = radius > 0.0 && samples.iter().all(round);
    fits.then(|| Exact::Circle {
        centre,
        axis,
        start: scale(&inward(first), &-1.0),
        radius,
    })
}

fn real(v: f64) -> String {
    format!("{v:.17E}")
}

fn numbers(v: &[f64]) -> String {
    v.iter().map(|x| real(*x)).collect::<Vec<_>>().join(",")
}

fn refs(ids: &[usize]) -> String {
    ids.iter()
        .map(|i| format!("#{i}"))
        .collect::<Vec<_>>()
        .join(",")
}

impl Solid {
    /// The bounds that show which poles of a turned arc a face has: a point at
    /// each, or an edge from one to the other and back beside all its edges.
    fn poles(&self, f: &Face, w: &mut Writer) -> Result<Vec<usize>> {
        let s = &self.surfaces[f.surface].shape;
        let Some(pole) = s.pole() else {
            return Ok(vec![]);
        };
        let mut has = [f.base; 2];
        let outline = self.outline_of(f)?;
        for k in 0..64 {
            let u = (k * 23 % 64) as f64 * TAU / 64.0 + 0.01;
            let last = match f.loops.is_empty() {
                true => None,
                false => self.rungs(s, &outline, u)?.pop(),
            };
            if let Some(last) = last {
                has[1] = last.up > 0.0;
                continue;
            }
            has[1] = f.base;
            if !f.base {
                break;
            }
            let circle = w.meridian(s, pole, u);
            let ends = [-pole, pole].map(|v| {
                let p = w.point(&s.point(u, v));
                w.put(format!("VERTEX_POINT('',#{p})"))
            });
            let edge = w.put(format!(
                "EDGE_CURVE('',#{},#{},#{circle},.T.)",
                ends[0], ends[1]
            ));
            let ways =
                [".T.", ".F."].map(|way| w.put(format!("ORIENTED_EDGE('',*,*,#{edge},{way})")));
            let ring = w.put(format!("EDGE_LOOP('',({}))", refs(&ways)));
            return Ok(vec![w.put(format!("FACE_BOUND('',#{ring},.T.)"))]);
        }
        let ends = [-pole, pole].into_iter().zip(has).filter(|e| e.1);
        Ok(ends.map(|e| w.at_point(&s.point(0.0, e.0))).collect())
    }

    /// The edges that are lines or circles. A sphere has no axis of its own, so
    /// one whose edges all circle the same axis is turned to that axis. Readers
    /// lose accuracy on any other circle on a sphere, which gets no exact form.
    fn exact_edges(&self, shapes: &mut [Surface]) -> Result<Vec<Option<Exact>>> {
        let tol = 1e-10 * self.bounds.diagonal();
        let mut out = Vec::new();
        for e in &self.edges {
            let ts = Self::spans(e);
            let inside = |w: &[f64]| [0.0, 0.3, 0.6].map(|k| w[0] + k * (w[1] - w[0]));
            let dense = ts.windows(2).flat_map(inside).chain(ts.last().copied());
            let dense = dense
                .map(|t| self.sample(e, t))
                .collect::<Result<Vec<_>>>()?;
            out.push(exact(&dense, tol));
        }
        for (k, s) in shapes.iter_mut().enumerate() {
            if !matches!(s.kind, Kind::Sphere | Kind::Torus) {
                continue;
            }
            let on = |i: &usize| self.edges[*i].between.contains(&k);
            let mine: Vec<usize> = (0..self.edges.len()).filter(on).collect();
            let axis = |i: &usize| match &out[*i] {
                Some(Exact::Circle { axis, .. }) => Some(*axis),
                _ => None,
            };
            let along = |z: &P, a: &P| norm(&cross(z, a)) < 1e-9;
            // Circles across a tube are exact, and so are those through the
            // poles of a ball.
            let ball = s.kind == Kind::Sphere;
            let size = if ball { s.a } else { s.b };
            let across = |z: &P, i: &usize| match &out[*i] {
                Some(Exact::Circle { axis, radius, .. }) => {
                    dot(z, axis).abs() < 1e-9 && (radius - size).abs() < tol
                }
                _ => false,
            };
            if ball {
                let fits = |z: &P| {
                    let fit = |i: &&usize| axis(i).is_some_and(|a| along(z, &a)) || across(z, i);
                    mine.iter().filter(fit).count()
                };
                // Readers take the wrong side of a corner at a pole that points
                // into its face.
                let mut corners = Vec::new();
                for f in self.faces.iter().filter(|f| f.surface == k) {
                    for l in &f.loops {
                        for (i, came) in l.iter().enumerate() {
                            corners.extend(self.points_in(f, came, &l[(i + 1) % l.len()])?);
                        }
                    }
                }
                let clear = |z: &P| {
                    let pole = |p: &P| norm(&cross(z, &unit(&sub(p, &s.origin)))) < 1e-6;
                    !corners.iter().any(pole)
                };
                // Ties go to the first axis.
                let axes = mine.iter().rev().filter_map(axis).filter(clear);
                let best = axes.max_by_key(fits);
                if let Some(z) = best {
                    let away = [0, 1, 2].map(|k| (z[k].abs() < 0.6) as u8 as f64);
                    (s.z, s.x) = (z, unit(&cross(&z, &away)));
                }
            }
            let across = |i: &usize| across(&s.z, i);
            let askew = |i: &usize| !across(i) && axis(i).is_some_and(|a| !along(&s.z, &a));
            let askew: Vec<usize> = mine.into_iter().filter(askew).collect();
            askew.into_iter().for_each(|i| out[i] = None);
        }
        Ok(out)
    }

    /// The corner between two edges of a face, if it points into the face.
    fn points_in(&self, f: &Face, came: &Coedge, goes: &Coedge) -> Result<Option<P>> {
        let edge = &self.edges[came.edge];
        let Some(ends) = edge.ends else {
            return Ok(None);
        };
        let p = self.vertices[ends[came.forward as usize]].p;
        let way = |c: &Coedge, end: bool| -> Result<P> {
            let e = &self.edges[c.edge];
            let t = [e.range.0, e.range.1][(end == c.forward) as usize];
            let sign = if c.forward { 1.0 } else { -1.0 };
            Ok(scale(&self.sample(e, t)?.tangent, &sign))
        };
        let turn = cross(&way(came, true)?, &way(goes, false)?);
        Ok((dot(&turn, &self.outward(f, &p)) < -1e-6).then_some(p))
    }

    /// This solid as an AP214 file in millimetres.
    pub fn to_step(&self) -> Result<String> {
        self.to_step_at([0.0; 3])
    }

    /// The same moved by `at`. Only the written coordinates are rounded far
    /// from the origin, not the work of finding them.
    pub fn to_step_at(&self, at: P) -> Result<String> {
        let mut w = Writer {
            at,
            text: String::new(),
            next: 0,
        };
        let vertices: Vec<usize> = self
            .vertices
            .iter()
            .map(|v| {
                let p = w.point(&v.p);
                w.put(format!("VERTEX_POINT('',#{p})"))
            })
            .collect();
        let mut shapes: Vec<Surface> = self.surfaces.iter().map(|r| r.shape.clone()).collect();
        let exact = self.exact_edges(&mut shapes)?;
        let mut edges = Vec::new();
        for (i, (e, exact)) in self.edges.iter().zip(exact).enumerate() {
            let ts = Self::spans(e);
            let at = ts
                .iter()
                .map(|&t| self.sample(e, t))
                .collect::<Result<Vec<_>>>()?;
            let ends = e.ends.map(|v| v.map(|k| vertices[k])).unwrap_or_else(|| {
                let p = w.point(&at[0].p);
                [w.put(format!("VERTEX_POINT('',#{p})")); 2]
            });
            let curve = match exact {
                Some(Exact::Line { at, along }) => {
                    let (p, d) = (w.point(&at), w.direction(&along));
                    let v = w.put(format!("VECTOR('',#{d},1.)"));
                    w.put(format!("LINE('',#{p},#{v})"))
                }
                Some(Exact::Circle {
                    centre,
                    axis,
                    start,
                    radius,
                }) => {
                    let at = w.placement(&centre, &axis, &start);
                    w.put(format!("CIRCLE('',#{at},{})", real(radius)))
                }
                None => {
                    let mut poles = vec![w.point(&at[0].p)];
                    for s in at.windows(2) {
                        let k = handle(&s[0].tangent, &s[1].tangent, dist(&s[0].p, &s[1].p)) / 3.0;
                        poles.push(w.point(&along(&s[0].p, k, &s[0].tangent)));
                        poles.push(w.point(&along(&s[1].p, -k, &s[1].tangent)));
                        poles.push(w.point(&s[1].p));
                    }
                    let last = ts.len() - 1;
                    let repeats: Vec<_> = (0..=last)
                        .map(|k| if k == 0 || k == last { "4" } else { "3" })
                        .collect();
                    let closed = if e.ends.is_none() { ".T." } else { ".F." };
                    w.put(format!(
                    "B_SPLINE_CURVE_WITH_KNOTS('',3,({}),.UNSPECIFIED.,{closed},.F.,({}),({}),.UNSPECIFIED.)",
                    refs(&poles),
                    repeats.join(","),
                    numbers(&ts)
                ))
                }
            };
            let name = self.edge_name(i);
            edges.push(w.put(format!(
                "EDGE_CURVE('{name}',#{},#{},#{curve},.T.)",
                ends[0], ends[1]
            )));
        }
        let mut faces = Vec::new();
        for f in &self.faces {
            let record = &self.surfaces[f.surface];
            let mut bounds = Vec::new();
            for l in &f.loops {
                let walk: Vec<usize> = l
                    .iter()
                    .map(|c| {
                        let way = if c.forward { ".T." } else { ".F." };
                        w.put(format!("ORIENTED_EDGE('',*,*,#{},{way})", edges[c.edge]))
                    })
                    .collect();
                let ring = w.put(format!("EDGE_LOOP('',({}))", refs(&walk)));
                bounds.push(w.put(format!("FACE_BOUND('',#{ring},.T.)")));
            }
            // Readers know the poles of a sphere, but not those of a turned arc.
            if self.surfaces[f.surface].shape.pole().is_some() {
                bounds.extend(self.poles(f, &mut w)?);
            }
            // A face without edges, or one that runs to a tip, needs a point.
            let shape = &shapes[f.surface];
            for v in self.tips_of(f)? {
                bounds.push(w.at_point(&shape.point(0.0, v)));
            }
            if bounds.is_empty() {
                bounds.push(w.at_point(&shape.base_point()));
            }
            let s = w.surface(&shapes[f.surface]);
            let same = if f.sense > 0.0 { ".T." } else { ".F." };
            faces.push(w.put(format!(
                "ADVANCED_FACE('{}',({}),#{s},{same})",
                record.name,
                refs(&bounds)
            )));
        }
        let mut solids = Vec::new();
        for (outer, voids) in self.shells()? {
            let mut shell = |of: &[usize]| {
                let ids: Vec<usize> = of.iter().map(|&i| faces[i]).collect();
                w.put(format!("CLOSED_SHELL('',({}))", refs(&ids)))
            };
            let outer = shell(&outer);
            let voids: Vec<usize> = voids.iter().map(|v| shell(v)).collect();
            let turned = |v: usize| format!("ORIENTED_CLOSED_SHELL('',*,#{v},.T.)");
            let voids: Vec<usize> = voids.into_iter().map(|v| w.put(turned(v))).collect();
            solids.push(w.put(if voids.is_empty() {
                format!("MANIFOLD_SOLID_BREP('',#{outer})")
            } else {
                format!("BREP_WITH_VOIDS('',#{outer},({}))", refs(&voids))
            }));
        }
        w.at = [0.0; 3];
        let frame = w.placement(&[0.0; 3], &[0.0, 0.0, 1.0], &[1.0, 0.0, 0.0]);
        let mm = w.put("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))".into());
        let rad = w.put("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))".into());
        let sr = w.put("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())".into());
        let close = w.put(format!(
            "UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-6),#{mm},'distance_accuracy_value','')"
        ));
        let context = w.put(format!(
            "(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#{close}))\
             GLOBAL_UNIT_ASSIGNED_CONTEXT((#{mm},#{rad},#{sr}))REPRESENTATION_CONTEXT('',''))"
        ));
        let shape = w.put(format!(
            "ADVANCED_BREP_SHAPE_REPRESENTATION('',(#{frame},{}),#{context})",
            refs(&solids)
        ));
        let app = w.put("APPLICATION_CONTEXT('automotive design')".into());
        w.put(format!(
            "APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#{app})"
        ));
        let pc = w.put(format!("PRODUCT_CONTEXT('',#{app},'mechanical')"));
        let product = w.put(format!("PRODUCT('part','part','',(#{pc}))"));
        let formation = w.put(format!("PRODUCT_DEFINITION_FORMATION('','',#{product})"));
        let dc = w.put(format!(
            "PRODUCT_DEFINITION_CONTEXT('part definition',#{app},'design')"
        ));
        let def = w.put(format!(
            "PRODUCT_DEFINITION('design','',#{formation},#{dc})"
        ));
        let pds = w.put(format!("PRODUCT_DEFINITION_SHAPE('','',#{def})"));
        w.put(format!("SHAPE_DEFINITION_REPRESENTATION(#{pds},#{shape})"));
        Ok(format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('STEP file generated by SolidGrad'),'2;1');\n\
             FILE_NAME('','',(''),(''),'solidgrad-kernel','','');\n\
             FILE_SCHEMA(('AUTOMOTIVE_DESIGN {{ 1 0 10303 214 1 1 1 1 }}'));\nENDSEC;\nDATA;\n\
             {}ENDSEC;\nEND-ISO-10303-21;\n",
            w.text
        ))
    }
}
