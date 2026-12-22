import { z } from 'zod';

/**
 * How closely a mesh follows curved faces: SolidCraft's own presets, a chord tolerance of 2e-4, 5e-5 or 1e-5 of each
 * body's size.
 * @public
 */
export const solidcraftMeshSchema = z.object({
  tessellation: z
    .enum(['standard', 'fine', 'finest'])
    .default('standard')
    .describe('How closely the mesh follows curved faces'),
});

/**
 * STL export options.
 * @public
 */
export const solidcraftStlSchema = solidcraftMeshSchema.extend({
  binary: z.boolean().default(true).describe('Write binary STL instead of ASCII'),
});
