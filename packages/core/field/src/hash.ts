import type { FieldEntries, FieldTexture, FieldTime, FieldUniform, FieldUniformValue } from '#field-program.js';
import { sha256Hex } from '#sha256.js';

const encoder = new TextEncoder();

const sha256 = (bytes: Uint8Array<ArrayBuffer>): string => `sha256:${sha256Hex(bytes)}`;

/** Entries as canonical JSON: keys in the order `field`, `material`, `gradient`; absent keys omitted. */
const entriesJson = (entries: FieldEntries): string =>
  JSON.stringify({ field: entries.field, material: entries.material, gradient: entries.gradient });

/**
 * The compile identity `module.hash` (contract section 2, rule 2): code, entries, each slot's name, type, offset and
 * size, and with textures or a clock their names, dimensions and the clock's name. Parameter pointers, `scale`,
 * values, bounds, distance, texels and the clock's value are outside it.
 * @public
 */
export function computeFieldModuleHash(
  input: Readonly<{
    code: string;
    entries: FieldEntries;
    members: ReadonlyArray<Pick<FieldUniform, 'name' | 'type' | 'offset' | 'size'>>;
    textures?: ReadonlyArray<Pick<FieldTexture, 'name' | 'dimension'>>;
    time?: Pick<FieldTime, 'name'>;
  }>,
): string {
  const layout = input.members.map(({ name, type, offset, size }) => ({ name, type, offset, size }));
  const parts = ['tau.field/0', input.code, entriesJson(input.entries), JSON.stringify(layout)];
  if ((input.textures?.length ?? 0) > 0 || input.time) {
    parts.push(
      JSON.stringify({
        textures: (input.textures ?? []).map(({ name, dimension }) => ({ name, dimension })),
        time: input.time ? input.time.name : null,
      }),
    );
  }
  return sha256(encoder.encode(parts.join('\0')));
}

/** The values identity `uniforms.hash`: canonical JSON of the values, keyed in member order. @public */
export function computeFieldValuesHash(values: Readonly<Record<string, FieldUniformValue>>): string {
  return sha256(encoder.encode(JSON.stringify(values)));
}

/** A texture's identity: its format, size and texels; never its filter or address mode. @public */
export function computeFieldTextureHash(
  texture: Pick<FieldTexture, 'format' | 'size'>,
  texels: Uint8Array<ArrayBuffer>,
): string {
  const header = encoder.encode(`tau.field.texture/0\0${texture.format}\0${texture.size.join('x')}\0`);
  const bytes = new Uint8Array(header.length + texels.length);
  bytes.set(header);
  bytes.set(texels, header.length);
  return sha256(bytes);
}
