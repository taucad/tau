/** Triangles without an index: three corners each, with the normals of a surface that is smooth except at its creases. @public */
export type CreasedMesh = Readonly<{ positions: Float32Array<ArrayBuffer>; normals: Float32Array<ArrayBuffer> }>;

/**
 * Give an indexed triangle mesh normals: smooth where faces meet at less than the crease angle, sharp where they meet at
 * more. Faces without an area are left out.
 *
 * @param positions - Three numbers for each vertex.
 * @param indices - Three vertices for each triangle, against the clock seen from outside.
 * @param creaseDegrees - The angle from which an edge is sharp.
 * @returns The corners of every triangle.
 * @public
 */
export const createCreasedMesh = (
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  creaseDegrees: number,
): CreasedMesh => {
  const vertexCount = positions.length / 3;
  const faces: number[] = [];
  /** Each face's normal, as long as twice its area, so that a large face counts for more. */
  const faceNormals = new Float64Array(indices.length);
  const lengths = new Float64Array(indices.length / 3);
  const valence = new Uint32Array(vertexCount + 1);
  for (let face = 0; face < indices.length / 3; face++) {
    const [a, b, c] = [indices[face * 3]! * 3, indices[face * 3 + 1]! * 3, indices[face * 3 + 2]! * 3];
    const [ux, uy, uz] = [
      positions[b]! - positions[a]!,
      positions[b + 1]! - positions[a + 1]!,
      positions[b + 2]! - positions[a + 2]!,
    ];
    const [vx, vy, vz] = [
      positions[c]! - positions[a]!,
      positions[c + 1]! - positions[a + 1]!,
      positions[c + 2]! - positions[a + 2]!,
    ];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(nx, ny, nz);
    if (length > 0 && Number.isFinite(length)) {
      faces.push(face);
      faceNormals.set([nx, ny, nz], face * 3);
      lengths[face] = length;
      for (let corner = 0; corner < 3; corner++) {
        valence[indices[face * 3 + corner]! + 1]!++;
      }
    }
  }
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    valence[vertex + 1]! += valence[vertex]!;
  }
  const facesAt = new Uint32Array(valence[vertexCount]!);
  const filled = [...valence];
  for (const face of faces) {
    for (let corner = 0; corner < 3; corner++) {
      facesAt[filled[indices[face * 3 + corner]!]!++] = face;
    }
  }
  const cosine = Math.cos((creaseDegrees * Math.PI) / 180);
  const cornerPositions = new Float32Array(faces.length * 9);
  const cornerNormals = new Float32Array(faces.length * 9);
  let at = 0;
  for (const face of faces) {
    const own = face * 3;
    for (let corner = 0; corner < 3; corner++) {
      const vertex = indices[own + corner]!;
      let [x, y, z] = [0, 0, 0];
      for (let index = valence[vertex]!; index < valence[vertex + 1]!; index++) {
        const other = facesAt[index]!;
        const from = other * 3;
        const dot =
          faceNormals[own]! * faceNormals[from]! +
          faceNormals[own + 1]! * faceNormals[from + 1]! +
          faceNormals[own + 2]! * faceNormals[from + 2]!;
        if (other === face || dot >= cosine * lengths[face]! * lengths[other]!) {
          x += faceNormals[from]!;
          y += faceNormals[from + 1]!;
          z += faceNormals[from + 2]!;
        }
      }
      const length = Math.hypot(x, y, z) || 1;
      for (const [axis, value] of [x, y, z].entries()) {
        cornerPositions[at] = positions[vertex * 3 + axis]!;
        cornerNormals[at] = value / length;
        at++;
      }
    }
  }
  return { positions: cornerPositions, normals: cornerNormals };
};
