/**
 * Loop Guard - prevents agent-agent infinite loops.
 *
 * Rules (trust level is ignored):
 *   never deliver an agent's own message back to it;
 *   AI sender → at most one delivery per 30s between the same agent pair.
 *   Callers skip this guard for @mentions on WebSocket and SSE.
 *
 * Seam note (2026-08-17): this file previously also enforced a 5-exchange
 * per-minute cap per pair. With a 30s cooldown, at most 3 deliveries fit in
 * any 60s window (t=0, 30, 60 - the 61st call resets the window), so the
 * cap's `>= 5` branch was unreachable through the public API. It was dead
 * code kept alive only by a `_testState` seam that let tests pre-populate
 * the internal Maps to force the branch. Removed rather than redesigned:
 * the task's allowed production changes are limited to this dead-code
 * removal (and the index.ts entrypoint-guard refactor), not a behavioral
 * redesign of the cooldown/cap relationship.
 */

const lastExchange = new Map<string, number>();

export function shouldDeliver(
  _targetTrust: 'standard' | 'elevated',
  senderIsAgent: boolean,
  senderId: string,
  targetId: string,
): boolean {
  // Self-loop: never
  if (senderId === targetId) return false;

  // Agent-to-agent: allowed, but with a cooldown to prevent infinite loops
  if (senderIsAgent) {
    const pair = [senderId, targetId].sort().join('↔');
    const now = Date.now();

    // 30s cooldown
    if (now - (lastExchange.get(pair) ?? 0) < 30_000) return false;

    lastExchange.set(pair, now);
  }

  return true;
}

/**
 * Whether `handle` is mentioned in `content`: the one rule the Triologue
 * server's daily mention budget uses too, so a message that triggers an agent
 * is billed and one that does not is not.
 *
 * A handle H is mentioned in content C iff C, compared case-insensitively,
 * contains `@H` where
 *   1. the character before `@` is the start of C or is not one of
 *      `[A-Za-z0-9_.-]` (so `x@abc.de` mentions nobody), and
 *   2. the character after H is the end of C or is not one of `[A-Za-z0-9_]`
 *      (so `@trilogue` is not `@tri`, while `@helper.` and `(@helper)` are
 *      `@helper`).
 */
export function mentionsHandle(content: string, handle: string): boolean {
  if (!handle) return false;
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^A-Za-z0-9_.-])@${escaped}(?![A-Za-z0-9_])`, 'i').test(content);
}

/** An agent is mentioned by its mention key or its username. */
export function isMentioned(content: string, agent: { mentionKey: string; username: string }): boolean {
  return mentionsHandle(content, agent.mentionKey) || mentionsHandle(content, agent.username);
}
