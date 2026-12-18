import { logger } from './logger.js';

export const DEFAULT_MAX_CONSECUTIVE_BOT_TURNS = 4;
const KEY_SEPARATOR = '\u0000';

export interface LoopGuardOptions {
  enabled: boolean;
  maxConsecutiveBotTurns: number;
  botIds: ReadonlySet<string>;
}

export class LoopGuard {
  readonly enabled: boolean;
  readonly maxConsecutiveBotTurns: number;
  readonly botIds: ReadonlySet<string>;
  private readonly counts = new Map<string, number>();

  constructor(options: LoopGuardOptions) {
    this.enabled = options.enabled;
    this.maxConsecutiveBotTurns = options.maxConsecutiveBotTurns;
    this.botIds = options.botIds;
  }

  shouldDrop(
    adapterId: string,
    conversationId: string,
    senderId: string | undefined
  ): boolean {
    if (!this.enabled) return false;
    const key = `${adapterId}${KEY_SEPARATOR}${conversationId}`;
    if (senderId === undefined || !this.botIds.has(senderId)) {
      this.counts.delete(key);
      return false;
    }
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    if (next <= this.maxConsecutiveBotTurns) return false;
    if (next === this.maxConsecutiveBotTurns + 1) {
      logger.warn(
        {
          adapterId,
          conversationId,
          senderId,
          count: next,
          max: this.maxConsecutiveBotTurns,
        },
        'Bot-loop breaker tripped; dropping inbound bot message'
      );
    }
    return true;
  }
}
