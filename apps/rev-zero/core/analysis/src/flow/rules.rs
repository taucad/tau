//! The whole-number rules of the lattice: which way each part of a cube's air goes, and where the air that arrives comes
//! from. Proved with Kani for every size of box.

/// The nineteen ways out of a cube: to stay, through a face, over an edge. A way and its opposite stand side by side.
pub const WAYS: [[i32; 3]; 19] = [
    [0, 0, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
    [1, 1, 0],
    [-1, -1, 0],
    [1, -1, 0],
    [-1, 1, 0],
    [1, 0, 1],
    [-1, 0, -1],
    [1, 0, -1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, -1],
    [0, 1, -1],
    [0, -1, 1],
];

/// How much of still air goes each way, in thirty-sixths.
pub const SHARE: [u32; 19] = [12, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];

pub const fn opposite(way: usize) -> usize {
    if way == 0 {
        0
    } else if way % 2 == 1 {
        way + 1
    } else {
        way - 1
    }
}

/// The way that looks like `way` in a mirror across `axis`.
pub const fn mirrored(way: usize, axis: usize) -> usize {
    let mut seen = WAYS[way];
    seen[axis] = -seen[axis];
    let mut other = 0;
    while other < 19 {
        let it = WAYS[other];
        if it[0] == seen[0] && it[1] == seen[1] && it[2] == seen[2] {
            return other;
        }
        other += 1;
    }
    way
}

/// What stands at one side of the box.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// What leaves here comes in at the other side.
    Around,
    /// The model goes on behind it, turned round.
    Mirror,
    /// A wall, which may slide or blow (`Flow::walls`).
    Wall,
    /// Open: air comes in here at a given speed. Pressure waves leave.
    In,
    /// Open: air goes out here, or comes in, at the pressure outside. Pressure waves leave.
    Out,
}

/// Where the air that arrives in a cube comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// Another cube, and the way it left there.
    Cube([usize; 3], usize),
    /// A side of the box that is a wall: axis, and whether it is the far one.
    Wall(usize, bool),
}

/// Follows `way` backwards out of the cube `at`.
pub fn source(size: [usize; 3], sides: [[Side; 2]; 3], at: [usize; 3], way: usize) -> Source {
    let mut from = [0; 3];
    let mut left = way;
    let mut axis = 0;
    while axis < 3 {
        let step = WAYS[way][axis];
        let out_near = step == 1 && at[axis] == 0;
        let out_far = step == -1 && at[axis] + 1 >= size[axis];
        from[axis] = if out_near || out_far {
            match sides[axis][out_far as usize] {
                // Around on one side only makes no sense, and is a wall.
                Side::Around if matches!(sides[axis][out_near as usize], Side::Around) => {
                    if out_near {
                        size[axis] - 1
                    } else {
                        0
                    }
                }
                Side::Mirror => {
                    left = mirrored(left, axis);
                    at[axis]
                }
                Side::Around | Side::Wall | Side::In | Side::Out => return Source::Wall(axis, out_far),
            }
        } else if step == 1 {
            at[axis] - 1
        } else if step == -1 {
            at[axis] + 1
        } else {
            at[axis]
        };
        axis += 1;
    }
    Source::Cube(from, left)
}
