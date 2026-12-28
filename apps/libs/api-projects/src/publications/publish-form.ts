import { BadRequestException } from '@nestjs/common';
import { projectPreviewMaximumBytes } from '@taucad/api-git-core/project-preview-key';

/** The media type of a publish that carries its thumbnail; one without a thumbnail is JSON. */
export const publishFormContentType = 'multipart/form-data';

/** The largest multipart publish read: the thumbnail's ceiling, and 1 MiB for the request and the part headers. */
export const publishFormMaximumBytes = projectPreviewMaximumBytes + 1024 * 1024;

/**
 * Read a multipart publish: a `request` part holding the JSON a publish without a picture sends as its whole body, and
 * a `thumbnail` part holding the picture's own bytes.
 *
 * The runtime's own parser reads the whole body at once, which {@link publishFormMaximumBytes} bounds.
 *
 * @param body - The whole request body.
 * @param contentType - The request's `Content-Type`, which names the boundary.
 * @returns The request with its `thumbnail` bytes, for the route's schema to check.
 * @throws BadRequestException When the body is not such a form.
 */
export const readPublishForm = async (body: string | ArrayLike<number>, contentType: string): Promise<unknown> => {
  let request: unknown;
  let thumbnail: unknown;
  try {
    const bytes = typeof body === 'string' ? body : Uint8Array.from(body);
    const form = await new Response(bytes, { headers: { 'content-type': contentType } }).formData();
    const requestPart = form.get('request');
    request = typeof requestPart === 'string' ? JSON.parse(requestPart) : undefined;
    thumbnail = form.get('thumbnail');
  } catch {
    throw new BadRequestException('Expected a publish form');
  }
  if (typeof request !== 'object' || request === null) {
    throw new BadRequestException('Expected a publish form with a request part');
  }
  return {
    ...request,
    thumbnail: thumbnail instanceof Blob ? new Uint8Array(await thumbnail.arrayBuffer()) : undefined,
  };
};
