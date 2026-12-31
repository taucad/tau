import type { NormalizedMeterItem } from '#credit-ledger.types.js';

/**
 * The tier that marks a meter as seconds of spoken conversation.
 *
 * A second is metered under the `output` dimension, because every running replica parses the whole tariff strictly
 * and would refuse one that names a dimension it does not know. The tier is free text, so it says what is counted.
 */
export const voiceSecondTier = 'voice-second';

/** Whether a meter counts tokens, and not seconds of speech. */
export const isTokenMeter = ({ tier }: Pick<NormalizedMeterItem, 'tier'>): boolean => tier !== voiceSecondTier;
