//! Splits an evaluated CSG tree into placed parts, and names a part's shape without its position.

use std::hash::{Hash, Hasher};

use openrscad_ir::{FragmentSpec, Node};

use crate::matrix::Matrix;

/// How a part is drawn.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DisplayMode {
    Solid,
    /// OpenSCAD's `#`.
    Highlight,
    /// OpenSCAD's `%`: shown, never exported.
    Background,
}

/// A top-level piece of the model: a subtree, where it sits and how it looks.
pub(crate) struct Piece {
    pub node: Node,
    pub transform: Matrix,
    pub color: Option<[f32; 4]>,
    pub mode: DisplayMode,
    /// Byte range of the outermost statement that made the part.
    pub span: Option<(u32, u32)>,
}

#[derive(Clone, Copy)]
struct Placement {
    transform: Matrix,
    color: Option<[f32; 4]>,
    mode: DisplayMode,
    span: Option<(u32, u32)>,
}

/// Unions and moves are looked through; anything else is one part.
///
/// Overlapping parts keep their hidden interior walls, which an opaque render
/// never shows. Exports go through the fused tree instead.
pub(crate) fn split(root: Node) -> Vec<Piece> {
    let mut out = Vec::new();
    let start = Placement {
        transform: Matrix::IDENTITY,
        color: None,
        mode: DisplayMode::Solid,
        span: None,
    };
    walk(root, start, &mut out);
    out
}

/// The move a node makes, when it can be taken off the shape and put in the part's placement.
fn rigid(node: &Node) -> Option<Matrix> {
    match node {
        Node::Translate { v, .. } => Some(Matrix::translate(*v)),
        Node::Rotate { deg, .. } => Some(Matrix::rotate(*deg)),
        Node::Scale { v, .. } => Some(Matrix::scale(*v)),
        Node::Mirror { v, .. } => Some(Matrix::mirror(*v)),
        // Only an affine matrix can be peeled off; the last row must be 0 0 0 1.
        Node::MultMatrix { m, .. } if m[3] == [0.0, 0.0, 0.0, 1.0] => Some(Matrix(*m)),
        _ => None,
    }
}

/// The matrix for what is in `node`, which is a move and is itself at `at`.
fn moved(node: &Node, at: &Matrix) -> Option<Matrix> {
    let matrix = at.then_inside(&rigid(node)?);
    // A flattened or broken matrix has no usable inverse for normals; leave it to the kernel.
    (matrix.is_finite() && matrix.determinant().abs() > 1e-12).then_some(matrix)
}

/// What is in a node that [`split`] looks through, and where. `None` for one that is a piece as it is.
pub(crate) fn through<'a>(node: &'a Node, at: &Matrix) -> Option<(Matrix, &'a [Node])> {
    match node {
        Node::Empty => Some((*at, &[])),
        Node::Group(children) | Node::Union(children) => Some((*at, children)),
        Node::Provenance { child, .. } | Node::Color { child, .. } | Node::Highlight(child) | Node::Background(child) => {
            Some((*at, std::slice::from_ref(&**child)))
        }
        Node::Translate { child, .. }
        | Node::Rotate { child, .. }
        | Node::Scale { child, .. }
        | Node::Mirror { child, .. }
        | Node::MultMatrix { child, .. } => Some((moved(node, at)?, std::slice::from_ref(&**child))),
        _ => None,
    }
}

fn walk(node: Node, at: Placement, out: &mut Vec<Piece>) {
    if rigid(&node).is_some() {
        let Some(transform) = moved(&node, &at.transform) else { return push(node, at, out) };
        if let Node::Translate { child, .. }
        | Node::Rotate { child, .. }
        | Node::Scale { child, .. }
        | Node::Mirror { child, .. }
        | Node::MultMatrix { child, .. } = node
        {
            walk(*child, Placement { transform, ..at }, out);
        }
        return;
    }
    match node {
        Node::Empty => {}
        Node::Group(children) | Node::Union(children) => {
            for child in children {
                walk(child, at, out);
            }
        }
        Node::Provenance { frame, child } => {
            let site = &frame.call_site;
            let span = at.span.or((site.source_id.0 == 0).then_some((site.start, site.end)));
            walk(*child, Placement { span, ..at }, out);
        }
        Node::Color { rgba, child } => walk(*child, Placement { color: Some(rgba), ..at }, out),
        Node::Highlight(child) => walk(*child, Placement { mode: DisplayMode::Highlight, ..at }, out),
        Node::Background(child) => walk(*child, Placement { mode: DisplayMode::Background, ..at }, out),
        other => push(other, at, out),
    }
}

fn push(node: Node, at: Placement, out: &mut Vec<Piece>) {
    out.push(Piece { node, transform: at.transform, color: at.color, mode: at.mode, span: at.span });
}

fn floats(values: &[f64], h: &mut impl Hasher) {
    values.len().hash(h);
    for value in values {
        value.to_bits().hash(h);
    }
}

fn fragments(f: &FragmentSpec, h: &mut impl Hasher) {
    floats(&[f.fn_, f.fa, f.fs], h);
}

fn all(children: &[Node], h: &mut impl Hasher) {
    children.len().hash(h);
    for child in children {
        hash(child, h);
    }
}

/// Structural hash. Provenance is skipped so that editing one line does not
/// change the key of every part below it.
pub(crate) fn hash(node: &Node, h: &mut impl Hasher) {
    if let Node::Provenance { child, .. } = node {
        return hash(child, h);
    }
    std::mem::discriminant(node).hash(h);
    match node {
        Node::Empty | Node::Provenance { .. } => {}
        Node::Group(c) | Node::Union(c) | Node::Difference(c) | Node::Intersection(c) | Node::Hull(c)
        | Node::Minkowski(c) => all(c, h),
        Node::Cube { size, center } => {
            floats(size, h);
            center.hash(h);
        }
        Node::Sphere { r, frags } => {
            floats(&[*r], h);
            fragments(frags, h);
        }
        Node::Cylinder { h: height, r1, r2, center, frags } => {
            floats(&[*height, *r1, *r2], h);
            center.hash(h);
            fragments(frags, h);
        }
        Node::Polyhedron { points, faces } => {
            floats(points.as_flattened(), h);
            faces.hash(h);
        }
        Node::Square { size, center } => {
            floats(size, h);
            center.hash(h);
        }
        Node::Circle { r, frags } => {
            floats(&[*r], h);
            fragments(frags, h);
        }
        Node::Polygon { points, paths } => {
            floats(points.as_flattened(), h);
            paths.hash(h);
        }
        Node::LinearExtrude { height, center, twist, scale, slices, child } => {
            floats(&[*height, *twist, scale[0], scale[1]], h);
            (center, slices).hash(h);
            hash(child, h);
        }
        Node::RotateExtrude { angle, frags, child } => {
            floats(&[*angle], h);
            fragments(frags, h);
            hash(child, h);
        }
        Node::Offset { r, delta, chamfer, frags, child } => {
            floats(&[*r, *delta], h);
            chamfer.hash(h);
            fragments(frags, h);
            hash(child, h);
        }
        Node::Translate { v, child } | Node::Scale { v, child } | Node::Mirror { v, child } => {
            floats(v, h);
            hash(child, h);
        }
        Node::Rotate { deg, child } => {
            floats(deg, h);
            hash(child, h);
        }
        Node::MultMatrix { m, child } => {
            floats(m.as_flattened(), h);
            hash(child, h);
        }
        Node::Resize { new, auto, child } => {
            floats(new, h);
            auto.hash(h);
            hash(child, h);
        }
        Node::Import { data, format } => (data, format).hash(h),
        Node::Projection { cut, child } => {
            cut.hash(h);
            hash(child, h);
        }
        Node::Color { rgba, child } => {
            rgba.map(f32::to_bits).hash(h);
            hash(child, h);
        }
        Node::Highlight(child) | Node::Background(child) => hash(child, h),
    }
}
