import { ShareError } from '#provider.js';

/**
 * Read a response's body, up to a limit.
 *
 * @param response - The response.
 * @param options - `maxBytes` ends the read; `signal` cancels it.
 * @returns The whole body.
 * @throws {ShareError} `SHARE_ARTIFACT_LIMIT` past the limit.
 * @internal
 */
export const readBounded = async (
  response: Response,
  { maxBytes, signal }: { readonly maxBytes: number; readonly signal?: AbortSignal },
): Promise<Uint8Array<ArrayBuffer>> => {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ShareError('SHARE_ARTIFACT_LIMIT', 'The repository archive exceeds the portable-share limit.');
  }
  const reader = response.body?.getReader();
  if (!reader) {
    throw new ShareError('SHARE_PROVIDER_INVALID_RESPONSE', 'The repository provider returned no archive.');
  }
  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let length = 0;
  try {
    // oxlint-disable-next-line @typescript-eslint/no-unnecessary-condition -- standard stream reader contract.
    while (true) {
      signal?.throwIfAborted();
      // oxlint-disable-next-line no-await-in-loop -- the byte ceiling is enforced before reading the next chunk.
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      length += value.byteLength;
      if (length > maxBytes) {
        // oxlint-disable-next-line no-await-in-loop -- cancellation must settle before the stream lock is released.
        await reader.cancel();
        throw new ShareError('SHARE_ARTIFACT_LIMIT', 'The repository archive exceeds the portable-share limit.');
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};
