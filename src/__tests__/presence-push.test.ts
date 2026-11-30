/**
 * Tests for src/presence-push.ts: the aggregate one agent reports to
 * Triologue and the pusher's debounce, refresh, offline-once and
 * best-effort behaviour, against a fake registry (an EventEmitter with
 * list() and agents()) and a recording post().
 *
 * Mutation guards:
 *   M-rank: ranking by status order makes "picks the most urgent" fail
 *   M-once: pushing offline on every event makes "offline once" fail
 *   M-debounce: pushing per event makes "debounces" fail
 */

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSession } from '../sessions.js';
import { aggregatePresence, PresencePusher, PRESENCE_TTL_SECONDS } from '../presence-push.js';

function session(overrides: Partial<AgentSession>): AgentSession {
  return {
    sessionId: 's1', agentId: 'agent-a', runtime: 'claude', host: 'mac-studio-01', cwd: '/p', project: 'evidence-api',
    claudeSessionId: null, status: 'online', detail: null, startedAt: '2026-11-05T07:00:00.000Z',
    lastHeartbeat: '2026-11-05T07:00:00.000Z', rooms: [], threads: [], ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('aggregatePresence', () => {
  it('reports offline with no sessions', () => {
    expect(aggregatePresence([])).toEqual({ status: 'offline', sessionId: null, host: null, project: null, detail: null, sessions: 0, ttlSeconds: PRESENCE_TTL_SECONDS });
  });

  it('picks the most urgent session: waiting_approval over error over working over online (M-rank)', () => {
    const sessions = [
      session({ sessionId: 'idle', status: 'online', host: 'h-idle' }),
      session({ sessionId: 'busy', status: 'working', host: 'h-busy' }),
      session({ sessionId: 'wait', status: 'waiting_approval', host: 'h-wait', detail: 'Bash' }),
      session({ sessionId: 'err', status: 'error', host: 'h-err' }),
    ];
    expect(aggregatePresence(sessions)).toMatchObject({ status: 'waiting_approval', sessionId: 'wait', host: 'h-wait', detail: 'Bash', sessions: 4 });
    expect(aggregatePresence(sessions.filter((s) => s.sessionId !== 'wait'))).toMatchObject({ status: 'error', sessionId: 'err' });
    expect(aggregatePresence(sessions.filter((s) => s.status === 'online' || s.status === 'working'))).toMatchObject({ status: 'working', sessionId: 'busy' });
  });
});

class FakeRegistry extends EventEmitter {
  sessions = new Map<string, AgentSession[]>();
  list = vi.fn(async (agentId: string) => this.sessions.get(agentId) ?? []);
  agents = vi.fn(async () => [...this.sessions.keys()]);
}

let registry: FakeRegistry;
let post: ReturnType<typeof vi.fn<(token: string, body: unknown) => Promise<void>>>;
let log: ReturnType<typeof vi.fn<(message: string) => void>>;
let pusher: PresencePusher;

beforeEach(() => {
  vi.useFakeTimers();
  registry = new FakeRegistry();
  post = vi.fn<(token: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined);
  log = vi.fn<(message: string) => void>();
  pusher = new PresencePusher({
    registry: registry as unknown as ConstructorParameters<typeof PresencePusher>[0]['registry'],
    tokenForAgent: (agentId) => (agentId === 'agent-a' ? 'tok-a' : null),
    post,
    log,
    debounceMs: 100,
  });
});

afterEach(() => {
  pusher.stop();
  vi.useRealTimers();
});

describe('PresencePusher', () => {
  it('debounces a burst of presence events into one post with the agent token (M-debounce)', async () => {
    registry.sessions.set('agent-a', [session({ status: 'working' })]);

    registry.emit('presence', { agentId: 'agent-a' });
    registry.emit('presence', { agentId: 'agent-a' });
    registry.emit('presence', { agentId: 'agent-a' });
    await vi.advanceTimersByTimeAsync(150);

    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('tok-a', expect.objectContaining({ status: 'working', host: 'mac-studio-01', project: 'evidence-api', sessions: 1 }));
  });

  it('posts offline once when the sessions are gone, then stays quiet until something is live again (M-once)', async () => {
    registry.sessions.set('agent-a', [session({})]);
    await pusher.push('agent-a');
    registry.sessions.set('agent-a', []);

    await pusher.push('agent-a');
    await pusher.push('agent-a');
    await pusher.refreshAll();

    expect(post.mock.calls.map(([, body]) => (body as { status: string }).status)).toEqual(['online', 'offline']);

    registry.sessions.set('agent-a', [session({ status: 'working' })]);
    await pusher.push('agent-a');
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('skips agents without a current token, logs it once per state, and never posts for them', async () => {
    registry.sessions.set('agent-x', [session({ agentId: 'agent-x' })]);
    await pusher.push('agent-x');
    expect(post).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('agent-x'));

    // Gone for good: the offline state is remembered, so refreshes stay quiet.
    registry.sessions.set('agent-x', []);
    await pusher.refreshAll();
    await pusher.refreshAll();
    expect(log.mock.calls.filter(([m]) => String(m).includes('agent-x'))).toHaveLength(2);
  });

  it('refreshAll re-posts every agent the registry knows, and a failed post is logged, not thrown', async () => {
    registry.sessions.set('agent-a', [session({})]);
    registry.sessions.set('agent-x', [session({ agentId: 'agent-x' })]);
    post.mockRejectedValueOnce(new Error('503'));

    await expect(pusher.refreshAll()).resolves.toBeUndefined();

    expect(post).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('failed: 503'));
    // The failure is not remembered as pushed: the next refresh tries again.
    await pusher.refreshAll();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a change during an in-flight post is pushed again afterwards, from fresh state', async () => {
    registry.sessions.set('agent-a', [session({ status: 'working' })]);
    let release!: () => void;
    post.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));

    const first = pusher.push('agent-a');
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    // The state changes while the first post is still on the wire.
    registry.sessions.set('agent-a', [session({ status: 'waiting_approval', detail: 'Bash' })]);
    const second = pusher.push('agent-a');
    release();
    await Promise.all([first, second]);

    // MUTATION GUARD: coalescing the second call into the stale attempt
    // leaves one post with 'working'; fails.
    expect(post.mock.calls.map(([, body]) => (body as { status: string }).status)).toEqual(['working', 'waiting_approval']);
  });

  it('refreshAll folds a pending debounced push into its own', async () => {
    registry.sessions.set('agent-a', [session({})]);
    registry.emit('presence', { agentId: 'agent-a' });
    await pusher.refreshAll();
    await vi.advanceTimersByTimeAsync(500);

    expect(post).toHaveBeenCalledTimes(1);
  });

  it('stop() drops pending timers and stops listening', async () => {
    registry.sessions.set('agent-a', [session({})]);
    registry.emit('presence', { agentId: 'agent-a' });
    pusher.stop();
    registry.emit('presence', { agentId: 'agent-a' });
    await vi.advanceTimersByTimeAsync(500);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('PresencePusher.refreshAll bounded concurrency', () => {
  let cRegistry: FakeRegistry;
  let cPost: ReturnType<typeof vi.fn<(token: string, body: unknown) => Promise<void>>>;
  let cLog: ReturnType<typeof vi.fn<(message: string) => void>>;
  let cPusher: PresencePusher | undefined;
  let inflight: number;
  let maxInflight: number;
  let resolvers: Array<() => void>;

  // Every agent has a token here, so none is skipped for a missing token.
  function makePusher(refreshConcurrency?: number): PresencePusher {
    return new PresencePusher({
      registry: cRegistry as unknown as ConstructorParameters<typeof PresencePusher>[0]['registry'],
      tokenForAgent: (agentId) => `tok-${agentId}`,
      post: cPost,
      log: cLog,
      debounceMs: 100,
      ...(refreshConcurrency === undefined ? {} : { refreshConcurrency }),
    });
  }

  function agentsWith(ids: string[]): void {
    cRegistry.sessions.clear();
    for (const id of ids) cRegistry.sessions.set(id, [session({ agentId: id })]);
  }

  // Let the pool pull and the deferred posts reach their pending state.
  const flush = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };

  beforeEach(() => {
    cRegistry = new FakeRegistry();
    inflight = 0;
    maxInflight = 0;
    resolvers = [];
    cPost = vi.fn<(token: string, body: unknown) => Promise<void>>().mockImplementation(() => {
      inflight += 1;
      if (inflight > maxInflight) maxInflight = inflight;
      const d = deferred<void>();
      resolvers.push(() => { inflight -= 1; d.resolve(); });
      return d.promise;
    });
    cLog = vi.fn<(message: string) => void>();
    agentsWith(['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5', 'agent-6']);
  });

  afterEach(() => { cPusher?.stop(); });

  it('posts at most four at a time (default), a fifth starts only once a slot frees, and resolves after all six (AC1)', async () => {
    cPusher = makePusher();
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(4);
    expect(maxInflight).toBe(4);
    expect(maxInflight).toBeGreaterThanOrEqual(2); // at least two posts overlapped

    resolvers[0]();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(5);

    resolvers.slice(1).forEach((r) => r());
    await flush();
    expect(cPost).toHaveBeenCalledTimes(6);
    expect(maxInflight).toBe(4);

    resolvers[5]();
    await expect(done).resolves.toBeUndefined();
    expect(cPost).toHaveBeenCalledTimes(6);
  });

  it("one agent's rejecting post does not stop the others, is logged once, and refreshAll resolves (AC2)", async () => {
    agentsWith(['agent-1', 'agent-2', 'agent-3']);
    cPost.mockImplementation((token: string) =>
      token === 'tok-agent-2' ? Promise.reject(new Error('boom')) : Promise.resolve());
    cPusher = makePusher(2);

    await expect(cPusher.refreshAll()).resolves.toBeUndefined();

    expect(cPost.mock.calls.map(([t]) => t).sort()).toEqual(['tok-agent-1', 'tok-agent-2', 'tok-agent-3']);
    expect(cLog).toHaveBeenCalledTimes(1);
    expect(cLog).toHaveBeenCalledWith(expect.stringContaining('failed: boom'));
  });

  it('folds a pending debounced push for every agent (AC3)', async () => {
    agentsWith(['agent-1', 'agent-2']);
    cPost.mockImplementation(async () => {});
    cPusher = makePusher();
    cRegistry.emit('presence', { agentId: 'agent-1' });
    cRegistry.emit('presence', { agentId: 'agent-2' });

    await cPusher.refreshAll();
    await vi.advanceTimersByTimeAsync(500);

    expect(cPost).toHaveBeenCalledTimes(2);
  });

  it('stop() while posts are pending starts no new post and lets the running ones settle (AC4)', async () => {
    cPusher = makePusher();
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(4);

    cPusher.stop();
    resolvers.slice(0, 4).forEach((r) => r());
    await flush();
    // MUTATION GUARD: without the stopped check in the worker the pool
    // starts the remaining agents here and this count fails.
    expect(cPost).toHaveBeenCalledTimes(4);
    // Whatever the pool started after the stop, settle it so done resolves either way.
    for (const r of resolvers.slice(4)) r();
    await expect(done).resolves.toBeUndefined();

    expect(cPost).toHaveBeenCalledTimes(4);
    expect(resolvers).toHaveLength(4);
  });

  it('refreshConcurrency 1 reproduces the serial order (AC5)', async () => {
    agentsWith(['agent-1', 'agent-2', 'agent-3']);
    cPusher = makePusher(1);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(1);
    expect(maxInflight).toBe(1);
    resolvers[0]();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(2);
    expect(maxInflight).toBe(1);
    resolvers[1]();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(3);
    resolvers[2]();
    await expect(done).resolves.toBeUndefined();
    expect(maxInflight).toBe(1);
  });

  it('refreshConcurrency below 1 is treated as 1', async () => {
    agentsWith(['agent-1', 'agent-2', 'agent-3']);
    cPusher = makePusher(0);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(1);
    expect(maxInflight).toBe(1);
    resolvers[0]();
    await flush();
    resolvers[1]();
    await flush();
    resolvers[2]();
    await expect(done).resolves.toBeUndefined();
    expect(maxInflight).toBe(1);
  });

  // Resolve the deferred posts until refreshAll settles; a pool that stalls
  // or over-subscribes fails here on an assertion, not on the timeout.
  async function drainSix(done: Promise<void>): Promise<void> {
    for (let i = 0; i < 6; i++) {
      expect(resolvers.length).toBeGreaterThan(i);
      resolvers[i]();
      await flush();
    }
    await expect(done).resolves.toBeUndefined();
    expect(cPost).toHaveBeenCalledTimes(6);
  }

  it('a NaN refreshConcurrency falls back to the default of four and posts all six agents', async () => {
    cPusher = makePusher(NaN);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(4);
    expect(maxInflight).toBe(4);
    await drainSix(done);
    expect(maxInflight).toBe(4);
  });

  it('an Infinity refreshConcurrency falls back to the default of four and posts all six agents', async () => {
    cPusher = makePusher(Infinity);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(4);
    expect(maxInflight).toBe(4);
    await drainSix(done);
    expect(maxInflight).toBe(4);
  });

  it('a -Infinity refreshConcurrency falls back to the default of four and posts all six agents', async () => {
    cPusher = makePusher(-Infinity);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(4);
    expect(maxInflight).toBe(4);
    await drainSix(done);
    expect(maxInflight).toBe(4);
  });

  it('a fractional refreshConcurrency of 2.5 rounds down to two at a time', async () => {
    cPusher = makePusher(2.5);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(2);
    expect(maxInflight).toBe(2);
    await drainSix(done);
    expect(maxInflight).toBe(2);
  });

  it('a fractional refreshConcurrency of 0.5 is raised to one', async () => {
    cPusher = makePusher(0.5);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(1);
    expect(maxInflight).toBe(1);
    await drainSix(done);
    expect(maxInflight).toBe(1);
  });

  it('a negative refreshConcurrency of -3 is raised to one', async () => {
    cPusher = makePusher(-3);
    const done = cPusher.refreshAll();
    await flush();
    expect(cPost).toHaveBeenCalledTimes(1);
    expect(maxInflight).toBe(1);
    await drainSix(done);
    expect(maxInflight).toBe(1);
  });
});
