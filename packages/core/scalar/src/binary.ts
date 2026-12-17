/**
 * The program's binary form. **Provisional**: W21 sets the artifact container and its size budget from these
 * measurements and G2 freezes the layout; until then the bytes may change without a major version.
 *
 * Layout, little-endian: the four bytes `TSP0`; `u16` version (0); `u16` flags (0); `u32` instruction count; `u32`
 * argument count; `u32` constant count; four bytes of padding; the constants as `f64`; the arguments as `u32`; the
 * opcodes as `u8`. 24 header bytes, then 8 bytes a constant, 4 an argument and 1 an instruction.
 */
import { validateScalarProgram } from '#program.js';
import type { ScalarProgram } from '#program.js';

const magic = [0x54, 0x53, 0x50, 0x30] as const;
const headerBytes = 24;

/**
 * The binary layout's version, provisional until G2.
 * @public
 */
export const scalarProgramBinaryVersion = 0;

/**
 * Bytes `encodeScalarProgram` writes for a program. Provisional.
 * @param program - The program.
 * @returns The byte length.
 * @public
 */
export function scalarProgramByteLength(program: ScalarProgram): number {
  return headerBytes + program.constants.length * 8 + program.args.length * 4 + program.ops.length;
}

/**
 * Encode a program in the provisional binary form.
 * @param program - The program.
 * @returns Its bytes.
 * @public
 */
export function encodeScalarProgram(program: ScalarProgram): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(scalarProgramByteLength(program));
  const view = new DataView(bytes.buffer);
  bytes.set(magic, 0);
  view.setUint16(4, scalarProgramBinaryVersion, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, program.ops.length, true);
  view.setUint32(12, program.args.length, true);
  view.setUint32(16, program.constants.length, true);
  let offset = headerBytes;
  for (const constant of program.constants) {
    view.setFloat64(offset, constant, true);
    offset += 8;
  }
  for (const argument of program.args) {
    view.setUint32(offset, argument, true);
    offset += 4;
  }
  bytes.set(program.ops, offset);
  return bytes;
}

/**
 * Decode and validate a program from the provisional binary form.
 * @param bytes - The bytes `encodeScalarProgram` wrote.
 * @returns The program, in its own buffers.
 * @throws {RangeError} When the bytes are not a well-formed version 0 program.
 * @public
 */
export function decodeScalarProgram(bytes: Uint8Array<ArrayBuffer>): ScalarProgram {
  if (bytes.length < headerBytes || magic.some((byte, index) => bytes[index] !== byte)) {
    throw new RangeError('The bytes do not start with a scalar program header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== scalarProgramBinaryVersion) {
    throw new RangeError(`Scalar program version ${String(version)} is not supported; this reader reads version 0.`);
  }
  const instructions = view.getUint32(8, true);
  const argumentCount = view.getUint32(12, true);
  const constantCount = view.getUint32(16, true);
  const expected = headerBytes + constantCount * 8 + argumentCount * 4 + instructions;
  if (bytes.length !== expected) {
    throw new RangeError(`The program holds ${String(bytes.length)} bytes; its header describes ${String(expected)}.`);
  }
  const constants = new Float64Array(constantCount);
  let offset = headerBytes;
  for (let index = 0; index < constantCount; index += 1) {
    constants[index] = view.getFloat64(offset, true);
    offset += 8;
  }
  const args = new Uint32Array(argumentCount);
  for (let index = 0; index < argumentCount; index += 1) {
    args[index] = view.getUint32(offset, true);
    offset += 4;
  }
  const ops = bytes.slice(offset, offset + instructions);
  const program = { ops, args, constants };
  const problems = validateScalarProgram(program, Number.POSITIVE_INFINITY);
  if (problems.length > 0) {
    throw new RangeError(`The program is malformed: ${problems.join(' ')}`);
  }
  return program;
}
