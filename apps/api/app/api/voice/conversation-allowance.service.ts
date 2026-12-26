import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import { RedisService } from '@taucad/api-redis';
import type { UserId } from '@taucad/types/user-id';

/** Kept past the day it counts, so a conversation over midnight still finds its key. */
const expirySeconds = 2 * 86_400;

const spendLua = `
local spent = redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[2])
return spent
`;

const keyOf = (userId: UserId): string => `voice:conversation:${userId}:${new Date().toISOString().slice(0, 10)}`;

/**
 * How long each person may talk in a day (UTC), counted in Redis across every Machine.
 *
 * `TAU_VOICE_CONVERSATION_MINUTES_PER_DAY` is the feature's one switch as well as its spending bound: 0 is off.
 * Spoken conversations are not charged to Tau credits yet, so the bound is all that limits their cost.
 */
@Injectable()
export class ConversationAllowance {
  public constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly redis: RedisService,
  ) {}

  /** Seconds a person may talk in a day; 0 when conversations are off or no provider key is set. */
  public limit(): number {
    const key: string | undefined = this.config.get('OPENAI_API_KEY', { infer: true });
    return key ? this.config.get('TAU_VOICE_CONVERSATION_MINUTES_PER_DAY', { infer: true }) * 60 : 0;
  }

  /** Seconds left today. Reads Redis only when conversations are on. */
  public async left(userId: UserId): Promise<number> {
    const limit = this.limit();
    return limit === 0 ? 0 : Math.max(0, limit - Number((await this.redis.client.get(keyOf(userId))) ?? 0));
  }

  /**
   * Counts seconds before they are used, so conversations side by side cannot pass the limit together.
   *
   * @returns Seconds left after these, or `undefined` when these are already too many.
   */
  public async spend(userId: UserId, seconds: number): Promise<number | undefined> {
    const spent = Number(await this.redis.client.eval(spendLua, 1, keyOf(userId), seconds, expirySeconds));
    const left = this.limit() - spent;
    return left < 0 ? undefined : left;
  }
}
