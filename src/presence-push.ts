/**
 * Presence push: turns the session registry's state into Triologue's
 * `POST /api/agents/me/presence` calls, so the room participant list shows
 * what an agent's sessions are doing.
 *
 * One call per agent, with the agent's own token: the "best" status across
 * its live sessions (an approval wait beats an error beats work beats idle),
 * the host and project of that session and the number of live sessions.
 * Pushes are debounced per agent (a burst of status changes becomes one
 * call) and repeated on every refresh so Triologue's TTL stays alive while
 * sessions exist; `offline` is sent once when the last session is gone.
 * Every push is best effort: a failure is logged and the next event or
 * refresh tries again.
 */

import type { AgentSession, SessionRegistry, SessionStatus } from './sessions.js';

export interface PresenceBody {
  status: SessionStatus | 'offline';
  sessionId: string | null;
  host: string | null;
  project: string | null;
  detail: string | null;
  sessions: number;
  ttlSeconds: number;
}

/** Longer than two refresh intervals, so one missed refresh does not flicker. */
export const PRESENCE_TTL_SECONDS = 120;
export const PRESENCE_DEBOUNCE_MS = 500;

/** How many agents `refreshAll` posts at a time; the sweep's bound on a slow Triologue. */
export const PRESENCE_REFRESH_CONCURRENCY = 4;

const RANK: Record<SessionStatus, number> = { online: 1, working: 2, error: 3, waiting_approval: 4 };

/** The one status Triologue shows for an agent with these live sessions. */
export function aggregatePresence(sessions: AgentSession[]): PresenceBody {
  if (sessions.length === 0) {
    return { status: 'offline', sessionId: null, host: null, project: null, detail: null, sessions: 0, ttlSeconds: PRESENCE_TTL_SECONDS };
  }
  // Most urgent status first; among equals the most recently heard session.
  const best = [...sessions].sort((a, b) => RANK[b.status] - RANK[a.status] || b.lastHeartbeat.localeCompare(a.lastHeartbeat))[0];
  return {
    status: best.status,
    sessionId: best.sessionId,
    host: best.host,
    project: best.project,
    detail: best.detail,
    // Triologue accepts at most 100.
    sessions: Math.min(sessions.length, 100),
    ttlSeconds: PRESENCE_TTL_SECONDS,
  };
}

/**
 * The worker count `refreshAll` runs: `undefined` gives `PRESENCE_REFRESH_CONCURRENCY`,
 * a non-finite value (`NaN`, `Infinity`, `-Infinity`) falls back to it, and a
 * finite number is rounded down and raised to at least 1.
 */
function normaliseRefreshConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return PRESENCE_REFRESH_CONCURRENCY;
  return Math.max(1, Math.floor(value));
}

export interface PresencePusherDeps {
  registry: SessionRegistry;
  /** The agent's current bearer token, null when the agent is unknown. */
  tokenForAgent: (agentId: string) => string | null;
  /** Perform the HTTP call; rejects on failure. */
  post: (token: string, body: PresenceBody) => Promise<void>;
  debounceMs?: number;
  /** Agents `refreshAll` pushes at a time; defaults to `PRESENCE_REFRESH_CONCURRENCY`: fractions round down, values below 1 are 1, a non-finite value uses the default. */
  refreshConcurrency?: number;
  log?: (message: string) => void;
}

export class PresencePusher {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly lastStatus = new Map<string, PresenceBody['status']>();
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Agents whose state changed while a push was in flight; pushed again after it. */
  private readonly dirty = new Set<string>();
  private stopped = false;
  private readonly onPresence = (event: { agentId: string }) => this.schedule(event.agentId);

  constructor(private readonly deps: PresencePusherDeps) {
    deps.registry.on('presence', this.onPresence);
  }

  /** Push the agent's aggregate soon; several events in the window become one call. */
  schedule(agentId: string): void {
    if (this.stopped) return;
    const existing = this.timers.get(agentId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(agentId);
      void this.push(agentId);
    }, this.deps.debounceMs ?? PRESENCE_DEBOUNCE_MS);
    timer.unref?.();
    this.timers.set(agentId, timer);
  }

  /**
   * Push the agent's aggregate now. Resolves when the attempt is over;
   * never rejects. A call that lands while a push is in flight marks the
   * agent dirty, and the state is read and pushed again once the in-flight
   * post has settled, so a change during a slow post is never lost.
   */
  push(agentId: string): Promise<void> {
    const running = this.inFlight.get(agentId);
    if (running) {
      this.dirty.add(agentId);
      return running;
    }
    const attempt = (async () => {
      do {
        this.dirty.delete(agentId);
        await this.pushNow(agentId);
      } while (this.dirty.has(agentId) && !this.stopped);
    })().finally(() => this.inFlight.delete(agentId));
    this.inFlight.set(agentId, attempt);
    return attempt;
  }

  /**
   * Re-push every agent that has or had sessions, keeping Triologue's TTL
   * alive. A push pending in the debounce window is folded into this one.
   *
   * The per-agent work (fold a pending debounce, then push) runs through a
   * worker pool: at most `refreshConcurrency` pushes await at once, started
   * in registry order, so a sweep against a slow Triologue takes about
   * ceil(agents / refreshConcurrency) slow posts instead of one per agent,
   * and one slow or failing agent does not hold up the rest. The call
   * resolves once every agent's push has settled and never rejects. A
   * `stop()` during the run lets the in-flight pushes finish and starts no
   * new ones.
   */
  async refreshAll(): Promise<void> {
    if (this.stopped) return;
    const agents = await this.deps.registry.agents();
    const limit = normaliseRefreshConcurrency(this.deps.refreshConcurrency);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        if (this.stopped) return;
        const i = next++;
        if (i >= agents.length) return;
        const pending = this.timers.get(agents[i]);
        if (pending) {
          clearTimeout(pending);
          this.timers.delete(agents[i]);
        }
        await this.push(agents[i]);
      }
    };
    const workers: Promise<void>[] = [];
    const workerCount = Math.min(limit, agents.length);
    for (let w = 0; w < workerCount; w++) workers.push(worker());
    await Promise.all(workers);
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.deps.registry.off('presence', this.onPresence);
  }

  private async pushNow(agentId: string): Promise<void> {
    try {
      const body = aggregatePresence(await this.deps.registry.list(agentId));
      if (body.status === 'offline' && this.lastStatus.get(agentId) === 'offline') return;
      const token = this.deps.tokenForAgent(agentId);
      if (!token) {
        // An agent the sync dropped: remember the state so the log line and
        // the attempt do not repeat on every refresh.
        this.lastStatus.set(agentId, body.status);
        this.deps.log?.(`[presence] no current token for agent ${agentId}, skipped`);
        return;
      }
      await this.deps.post(token, body);
      this.lastStatus.set(agentId, body.status);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.log?.(`[presence] push for agent ${agentId} failed: ${message}`);
    }
  }
}
