import { z } from 'zod';

/** Raw bytes in standard base64, of exactly this length. */
const bytes = (length: number) =>
  z.base64().refine((value) => Buffer.from(value, 'base64').length === length, `Expected ${length} bytes in base64.`);

export const addSigningDeviceSchema = z
  .object({
    /** What the person calls the device. */
    label: z.string().trim().min(1).max(100),
    /** When the device made its keys, in seconds since 1970. */
    keysMadeAt: z.int().min(0).max(2_147_483_647),
    /** P-256: the two coordinates. */
    versionKey: bytes(64),
    /** Ed25519 followed by ML-DSA-65. */
    sealKey: bytes(32 + 1952),
    /** Each key's signature over the statement of `signingDeviceStatement`. */
    proof: z.object({
      /** ECDSA with SHA-256: `r` and `s`. */
      version: bytes(64),
      /** Ed25519 followed by ML-DSA-65. */
      seal: bytes(64 + 3309),
    }),
  })
  .meta({ id: 'AddSigningDevice' });

export type AddSigningDevice = z.infer<typeof addSigningDeviceSchema>;

/** A device of the account, as its owner's other devices need it to check signatures. */
export type SigningDevice = {
  /** The fingerprint of the key that seals. */
  readonly id: string;
  readonly label: string;
  readonly keysMadeAt: number;
  readonly versionKey: string;
  readonly sealKey: string;
  readonly addedAt: string;
  /** Set once the person removed the device. What it signed alone no longer counts as theirs. */
  readonly removedAt?: string;
};
