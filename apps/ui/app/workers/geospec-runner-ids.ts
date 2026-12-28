/*
 * The ids a GeoSpec runner's client and its worker name their messages by. The client mints both, both ends are one
 * build, and neither is stored.
 */
import { idSchema, opaqueIdFormat, randomUuid } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** 1 to 128 characters. */
const geospecRunnerIdFormat = opaqueIdFormat({ noun: 'GeoSpec runner id', maxLength: 128 });

/** One request of the client: a start, a run, an abort or a close. The worker's answers name it. */
export type GeoSpecRequestId = Id<'GeoSpecRequestId'>;

/** Parses a {@link GeoSpecRequestId}. */
export const geoSpecRequestIdSchema: IdSchema<GeoSpecRequestId> = idSchema(geospecRunnerIdFormat);

/**
 * Mint a request's id.
 *
 * @returns A fresh UUID.
 */
export const generateGeoSpecRequestId = (): GeoSpecRequestId => geoSpecRequestIdSchema.parse(randomUuid());

/** One started runner: a run or an abort for another one is refused. */
export type GeoSpecSessionId = Id<'GeoSpecSessionId'>;

/** Parses a {@link GeoSpecSessionId}. */
export const geoSpecSessionIdSchema: IdSchema<GeoSpecSessionId> = idSchema(geospecRunnerIdFormat);

/**
 * Mint a started runner's id.
 *
 * @returns A fresh UUID.
 */
export const generateGeoSpecSessionId = (): GeoSpecSessionId => geoSpecSessionIdSchema.parse(randomUuid());
