//! A mesh with enough points for what an analysis found: a flat face has only its corners, which cannot show what goes on
//! between them. Nothing here decides: how a triangle is taken apart is proved in `protocol/fine.rs`.

use std::collections::HashMap;

use crate::matrix::Matrix;
use crate::mesh::PartMesh;
use crate::protocol::triangle_pieces;

/// More than this a phone need not draw for one part.
const TRIANGLES: usize = 400_000;

/// The same surface and edges with no side longer than `longest`, in the part's own millimetres. A part that would need too
/// many triangles keeps longer ones.
#[uniffi::export]
pub fn fine_mesh(mesh: &PartMesh, longest: f64) -> PartMesh {
    let numbers = |bytes: &[u8]| -> Vec<f32> { bytes.chunks_exact(4).map(|n| f32::from_le_bytes([n[0], n[1], n[2], n[3]])).collect() };
    let mut points: Vec<[f32; 6]> = numbers(&mesh.vertices).chunks_exact(6).map(|p| [p[0], p[1], p[2], p[3], p[4], p[5]]).collect();
    let mut triangles: Vec<[u32; 3]> = mesh
        .indices
        .chunks_exact(12)
        .map(|t| std::array::from_fn(|c| u32::from_le_bytes([t[4 * c], t[4 * c + 1], t[4 * c + 2], t[4 * c + 3]])))
        .collect();
    let mut edges: Vec<[[f32; 3]; 2]> = numbers(&mesh.edges).chunks_exact(6).map(|e| [[e[0], e[1], e[2]], [e[3], e[4], e[5]]]).collect();
    if !(longest > 0.0) || triangles.iter().flatten().any(|corner| *corner as usize >= points.len()) {
        return mesh.clone();
    }
    // The same for both directions of a side, so for both triangles that meet there.
    let is_long = |a: [f32; 3], b: [f32; 3]| (0..3).map(|axis| (f64::from(a[axis]) - f64::from(b[axis])).powi(2)).sum::<f64>() > longest * longest;
    let place = |point: &[f32; 6]| [point[0], point[1], point[2]];
    let middle = |a: [f32; 3], b: [f32; 3]| -> [f32; 3] { std::array::from_fn(|axis| (a[axis] + b[axis]) / 2.0) };

    loop {
        let halved = |t: &[u32; 3], points: &[[f32; 6]]| -> [bool; 3] {
            std::array::from_fn(|side| is_long(place(&points[t[side] as usize]), place(&points[t[(side + 1) % 3] as usize])))
        };
        let count: usize = triangles.iter().map(|t| 1 + halved(t, &points).iter().filter(|is| **is).count()).sum();
        if count == triangles.len() || count > TRIANGLES {
            break;
        }
        let mut middles: HashMap<(u32, u32), u32> = HashMap::new();
        let mut finer = Vec::with_capacity(count);
        for triangle in &triangles {
            let sides = halved(triangle, &points);
            let mut corners = [triangle[0], triangle[1], triangle[2], 0, 0, 0];
            for side in (0..3).filter(|side| sides[*side]) {
                let (a, b) = (triangle[side], triangle[(side + 1) % 3]);
                corners[3 + side] = *middles.entry((a.min(b), a.max(b))).or_insert_with(|| {
                    let (one, other) = (points[a as usize], points[b as usize]);
                    let at = middle(place(&one), place(&other));
                    let normal: [f32; 3] = std::array::from_fn(|axis| one[3 + axis] + other[3 + axis]);
                    let length = normal.iter().map(|n| n * n).sum::<f32>().sqrt();
                    let normal = if length > 0.0 { normal.map(|n| n / length) } else { [one[3], one[4], one[5]] };
                    points.push([at[0], at[1], at[2], normal[0], normal[1], normal[2]]);
                    points.len() as u32 - 1
                });
            }
            let pieces = triangle_pieces(sides);
            finer.extend(pieces.corners[..pieces.count].iter().map(|piece| piece.map(|corner| corners[usize::from(corner)])));
        }
        triangles = finer;
        // An edge has points of its own, which stay at those of the surface.
        edges = edges
            .iter()
            .flat_map(|&[a, b]| if is_long(a, b) { vec![[a, middle(a, b)], [middle(a, b), b]] } else { vec![[a, b]] })
            .collect();
    }
    PartMesh {
        vertices: points.iter().flatten().flat_map(|n| n.to_le_bytes()).collect(),
        triangle_count: triangles.len() as u32,
        indices: triangles.iter().flatten().flat_map(|n| n.to_le_bytes()).collect(),
        edges: edges.iter().flatten().flatten().flat_map(|n| n.to_le_bytes()).collect(),
    }
}

/// How far each point of a part moves, from the model's axes into the part's own. `place` is where the part is in the model,
/// column by column as `Instance` has it. One that is flat has no way back, and then nothing is changed.
#[uniffi::export]
pub fn moves_in_part(moves: Vec<u8>, place: &[f32]) -> Vec<u8> {
    if place.len() != 16 {
        return moves;
    }
    let place = Matrix(std::array::from_fn(|row| std::array::from_fn(|column| f64::from(place[4 * column + row]))));
    let Some(Matrix(back)) = place.inverse() else { return moves };
    let numbers: Vec<f64> = moves.chunks_exact(4).map(|n| f64::from(f32::from_le_bytes([n[0], n[1], n[2], n[3]]))).collect();
    numbers
        .chunks_exact(3)
        .flat_map(|by| (0..3).map(|row| (0..3).map(|axis| back[row][axis] * by[axis]).sum::<f64>() as f32).collect::<Vec<_>>())
        .flat_map(f32::to_le_bytes)
        .collect()
}
