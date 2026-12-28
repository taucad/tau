import { z } from 'zod';

export const githubSigningKeySchema = z
  .object({
    /** The device, by its id on the account's list of signing devices. */
    device: z.string().regex(/^[0-9a-f]{64}$/u),
    /** The OpenPGP fingerprint of the key that signs for this GitHub account. */
    fingerprint: z.string().regex(/^[0-9a-f]{40}$/u),
    /** The public key with its GitHub no-reply address, as GitHub takes it. */
    certificate: z
      .string()
      .max(4096)
      .regex(/^-----BEGIN PGP PUBLIC KEY BLOCK-----\n[^-]+-----END PGP PUBLIC KEY BLOCK-----\n?$/u),
    /** The device's signature over the statement of `githubSigningKeyStatement`: ECDSA, `r` and `s`, in base64. */
    voucher: z.base64().length(88),
    /** The person asked for the key to be put back after they deleted it on GitHub. */
    again: z.boolean().optional(),
  })
  .meta({ id: 'GithubSigningKey' });

export type GithubSigningKey = z.infer<typeof githubSigningKeySchema>;

/**
 * How things stand with a device's key on GitHub. Only `on` means that a signature shows as Verified there:
 *
 * - `permission`: the person has not allowed Tau to add keys.
 * - `address`: GitHub has the key, but the address in it is not one of the person's.
 * - `deleted`: the person deleted the key on GitHub.
 */
export type GithubSigningKeyState = 'on' | 'permission' | 'address' | 'deleted';
