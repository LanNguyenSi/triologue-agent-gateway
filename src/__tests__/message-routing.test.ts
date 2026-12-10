/**
 * Tests for the Triologue -> agents routing handler registered by index.ts
 * (bridge.onMessage): mention matching and the webhook loop-guard window.
 *
 * The handler is captured from the mocked bridge and driven directly, so no
 * socket or port is involved. The real loop-guard runs (not mocked), because
 * the point is when its 30-second window starts.
 *
 * Mutation guards:
 *   - lowercasing only the message text (not mentionKey/username) makes the
 *     mixed-case tests fail
 *   - moving shouldDeliver back before the mention check makes the
 *     "unmentioned AI message does not start the window" test fail
 *   - moving shouldDeliver before the clients.has check in the webhook loop
 *     makes the "connected over WebSocket" test fail
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo } from '../types.js';

process.env.GATEWAY_TOKEN = 'test-gateway-token';

const mocks = vi.hoisted(() => ({
  onMessage: vi.fn(),
  sendAsAgent: vi.fn(),
  sessionsForRoom: vi.fn().mockResolvedValue([] as string[]),
  sessionsForThread: vi.fn().mockResolvedValue([] as string[]),
  dispatchWebhook: vi.fn(),
  webhookAgents: [] as unknown[],
  allAgents: [] as unknown[],
  fanout: vi.fn().mockResolvedValue(undefined),
  hasSSE: vi.fn().mockReturnValue(false),
  authenticate: vi.fn(),
  wsConnection: null as ((ws: unknown) => void) | null,
}));

// Capture the /byoa/ws connection handler so a WS client can be registered
// through the real auth path without binding a port.
vi.mock('ws', () => {
  class WebSocketServer {
    on(event: string, cb: (ws: unknown) => void) {
      if (event === 'connection') mocks.wsConnection = cb;
    }
    close = vi.fn();
  }
  return { WebSocketServer, WebSocket: { OPEN: 1 } };
});

vi.mock('../triologue-bridge', () => {
  class MockBridge {
    sendAsAgent = mocks.sendAsAgent;
    onMessage = mocks.onMessage;
    onTaskAssigned = vi.fn();
    connect = vi.fn();
    disconnect = vi.fn();
    getAgentRooms = vi.fn().mockResolvedValue([]);
    fetchMessagesSince = vi.fn().mockResolvedValue([]);
  }
  return { TriologueBridge: MockBridge };
});

vi.mock('../auth', () => ({
  loadAgents: vi.fn(),
  buildTokenIndex: vi.fn(),
  getCurrentTokenForAgent: vi.fn().mockReturnValue(null),
  authenticateToken: (t: string) => mocks.authenticate(t),
  getWebhookAgents: () => mocks.webhookAgents,
  getAgentByUsername: vi.fn().mockReturnValue(null),
  getAllAgents: () => mocks.allAgents,
  startSync: vi.fn().mockResolvedValue(undefined),
  stopSync: vi.fn(),
}));

vi.mock('../webhook-dispatch', () => ({ dispatchWebhook: mocks.dispatchWebhook }));

vi.mock('ioredis', () => ({ Redis: class { on = vi.fn(); disconnect = vi.fn(); } }));

// The registry's binding lookups decide which sessions a message targets.
vi.mock('../sessions', () => ({
  SessionRegistry: class {
    on = vi.fn();
    off = vi.fn();
    sessionsForRoom = mocks.sessionsForRoom;
    sessionsForThread = mocks.sessionsForThread;
    sweep = vi.fn().mockResolvedValue(0);
    agents = vi.fn().mockResolvedValue([]);
    list = vi.fn().mockResolvedValue([]);
  },
  createSessionsRouter: () => vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  SWEEP_INTERVAL_MS: 30_000,
  SESSION_ID_RE: /^[A-Za-z0-9_-]{1,64}$/,
}));

vi.mock('../presence-push', () => ({
  PresencePusher: class {
    schedule = vi.fn();
    push = vi.fn().mockResolvedValue(undefined);
    refreshAll = vi.fn().mockResolvedValue(undefined);
    stop = vi.fn();
  },
}));

vi.mock('../byoa-sse', () => ({
  sseRouter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  setBridge: vi.fn(),
  hasSSEClient: mocks.hasSSE,
  fanoutToSSEClient: mocks.fanout,
  shutdownSSE: vi.fn(),
  getSSEClientAgentIds: vi.fn().mockReturnValue([]),
}));

vi.mock('../byoa-mcp', () => ({
  mcpRouter: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  setBridge: vi.fn(),
}));

vi.mock('../agent-tasks-bridge', () => ({
  createAgentTasksBridgeRouter: vi.fn().mockReturnValue(
    vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  ),
}));

vi.mock('../read-tracker', () => ({
  loadReadTracker: vi.fn(),
  getLastSeenMessageId: vi.fn().mockReturnValue(null),
  markMessageSeen: vi.fn(),
}));

vi.mock('../metrics', () => ({
  metrics: {
    recordAuthFailure: vi.fn(),
    recordConnection: vi.fn(),
    recordDisconnect: vi.fn(),
    recordMessageSent: vi.fn(),
    generateReport: vi.fn().mockReturnValue(''),
    getSnapshot: vi.fn().mockReturnValue({}),
    updateAgentCounts: vi.fn(),
    shutdown: vi.fn(),
  },
}));

await import('../index.js');

type Handler = (msg: Record<string, unknown>) => Promise<void>;
const handler = mocks.onMessage.mock.calls[0][0] as Handler;

let seq = 0;
function webhookAgent(overrides: Partial<AgentInfo> = {}): AgentInfo {
  seq += 1;
  return {
    id: `a${seq}`,
    name: 'Hook',
    userId: `user-${seq}`,
    username: `HookBot${seq}`,
    mentionKey: `HookKey${seq}`,
    webhookUrl: 'https://hook.example/cb',
    webhookSecret: null,
    trustLevel: 'standard',
    emoji: '🤖',
    color: null,
    connectionType: 'webhook',
    receiveMode: 'mentions',
    ...overrides,
  };
}

function message(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return {
    id: `msg-${seq}`,
    content: 'hello',
    senderUsername: 'other-ai',
    senderType: 'ai',
    senderId: 'sender-1',
    roomId: 'room-1',
    timestamp: '2000-01-01T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  mocks.dispatchWebhook.mockClear();
  mocks.fanout.mockClear();
  mocks.sessionsForRoom.mockReset().mockResolvedValue([]);
  mocks.sessionsForThread.mockReset().mockResolvedValue([]);
  mocks.hasSSE.mockReset().mockReturnValue(false);
  mocks.webhookAgents = [];
  mocks.allAgents = [];
});

describe('mention matching is case-insensitive on both sides', () => {
  it('webhook agent with a mixed-case mentionKey matches lowercase and uppercase text', async () => {
    const agent = webhookAgent({ mentionKey: 'MixedKey', username: 'lowuser' });
    mocks.webhookAgents = [agent];

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: 'hi @mixedkey' }));
    await handler(message({ senderType: 'human', senderUsername: 'human1', content: 'hi @MIXEDKEY' }));

    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(2);
  });

  it('webhook agent with a mixed-case username matches', async () => {
    const agent = webhookAgent({ mentionKey: 'k', username: 'CamelUser' });
    mocks.webhookAgents = [agent];

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: 'ping @camelUSER' }));

    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(1);
  });

  it('SSE agent with a mixed-case mentionKey matches in receiveMode mentions', async () => {
    const agent = webhookAgent({ mentionKey: 'SseKey', username: 'ssebot', receiveMode: 'mentions' });
    mocks.allAgents = [agent];
    mocks.hasSSE.mockReturnValue(true);

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@ssekey look' }));

    expect(mocks.fanout).toHaveBeenCalledTimes(1);
  });

  it('a message without any mention is not dispatched', async () => {
    mocks.webhookAgents = [webhookAgent()];

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: 'no mention here' }));

    expect(mocks.dispatchWebhook).not.toHaveBeenCalled();
  });
});

// The rule the Triologue server's daily mention budget bills by. The table is
// byte-identical to the one in the server's socketService test.
const MENTION_RULE_ROWS: [string, string, string, boolean][] = [
  ['bare handle', '@helper', 'helper', true],
  ['upper case', '@HELPER', 'helper', true],
  ['trailing dot', 'ask @helper.', 'helper', true],
  ['trailing comma', '@helper, please', 'helper', true],
  ['in parentheses', '(@helper)', 'helper', true],
  ['comma before the at sign', 'hi,@helper', 'helper', true],
  ['hyphen after the handle', '@helper-x', 'helper', true],
  ['exclamation after the handle', '@helper!', 'helper', true],
  ['dot after a short handle', '@trio.', 'trio', true],
  ['hyphen after a short handle', '@trio-x', 'trio', true],
  ['longer handle with the same start', '@helpers', 'helper', false],
  ['longer word starting with the handle', '@trilogue', 'tri', false],
  ['e-mail address ending in a dot part', 'x@helper.de', 'helper', false],
  ['e-mail address', 'email@helper', 'helper', false],
  ['dot before the at sign', 'first.@helper', 'helper', false],
  ['hyphen before the at sign', 'a-@helper', 'helper', false],
  ['no at sign', 'helper', 'helper', false],
  ['a dot in the handle is literal', '@helperzx', 'helper.x', false],
  ['empty content', '', 'helper', false],
];

describe('mention matching follows the shared mention rule', () => {
  it.each(MENTION_RULE_ROWS)('mention key: %s', async (_label, content, key, dispatched) => {
    mocks.webhookAgents = [webhookAgent({ mentionKey: key, username: 'unrelateduser' })];

    await handler(message({ senderType: 'human', senderUsername: 'human1', content }));

    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(dispatched ? 1 : 0);
  });

  it.each(MENTION_RULE_ROWS)('username: %s', async (_label, content, handle, dispatched) => {
    mocks.webhookAgents = [webhookAgent({ mentionKey: 'unrelatedkey', username: handle })];

    await handler(message({ senderType: 'human', senderUsername: 'human1', content }));

    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(dispatched ? 1 : 0);
  });

  it('an agent with an empty username is not mentioned by a bare at sign', async () => {
    mocks.webhookAgents = [webhookAgent({ mentionKey: 'unrelatedkey', username: '' })];

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: 'meet @ noon' }));

    expect(mocks.dispatchWebhook).not.toHaveBeenCalled();
  });
});

describe('webhook loop-guard window starts only on a delivery', () => {
  it('an unmentioned AI message does not block a following AI @mention', async () => {
    const agent = webhookAgent({ mentionKey: 'winkey', username: 'winuser' });
    mocks.webhookAgents = [agent];

    await handler(message({ content: 'chatter without a mention' }));
    expect(mocks.dispatchWebhook).not.toHaveBeenCalled();

    await handler(message({ content: 'now @winkey please' }));
    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(1);
  });

  it('a second AI @mention within the window after a delivery is still held back', async () => {
    const agent = webhookAgent({ mentionKey: 'repkey', username: 'repuser' });
    mocks.webhookAgents = [agent];

    await handler(message({ content: '@repkey one' }));
    await handler(message({ content: '@repkey two' }));

    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(1);
  });
});

/**
 * Register a WS client through the real auth handler. Returns the fake
 * socket (so a test can inspect the frames written to it) and a closer.
 */
async function connectWs(agent: AgentInfo): Promise<{
  ws: { send: ReturnType<typeof vi.fn> };
  /** Feed a client frame into the connection, as the ws library would. */
  receive: (frame: Record<string, unknown>) => Promise<unknown>;
  disconnect: () => void;
}> {
  mocks.authenticate.mockReturnValue(agent);
  const handlers: Record<string, (...a: unknown[]) => unknown> = {};
  const ws = {
    readyState: 1,
    send: vi.fn(),
    close: vi.fn(),
    on: (ev: string, cb: (...a: unknown[]) => unknown) => { handlers[ev] = cb; },
  };
  mocks.wsConnection!(ws);
  await handlers.message(Buffer.from(JSON.stringify({ type: 'auth', token: 'tok' })));
  expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('auth_ok'));
  return {
    ws,
    receive: (frame) => Promise.resolve(handlers.message(Buffer.from(JSON.stringify(frame)))),
    disconnect: () => { handlers.close(1000, 'test'); },
  };
}

function framesOf(ws: { send: ReturnType<typeof vi.fn> }, type: string): Record<string, unknown>[] {
  return ws.send.mock.calls
    .map(([raw]) => JSON.parse(raw as string) as Record<string, unknown>)
    .filter((f) => f.type === type);
}

describe('session-aware SSE delivery', () => {
  function sseAgent(key: string) {
    const agent = webhookAgent({ mentionKey: key, username: `${key}user`, receiveMode: 'mentions' });
    mocks.allAgents = [agent];
    mocks.hasSSE.mockReturnValue(true);
    return agent;
  }

  it('targets the sessions bound to the thread before the ones bound to the room', async () => {
    const agent = sseAgent('thrbind');
    mocks.sessionsForThread.mockResolvedValue(['s-thread']);
    mocks.sessionsForRoom.mockResolvedValue(['s-room']);

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@thrbind hi', threadId: 'thread-1' }));

    expect(mocks.sessionsForThread).toHaveBeenCalledWith(agent.userId, 'thread-1');
    expect(mocks.sessionsForRoom).not.toHaveBeenCalled();
    expect(mocks.fanout).toHaveBeenCalledWith(agent.userId, expect.anything(), ['s-thread']);
  });

  it('falls through to the room binding when the thread has none, and skips the thread lookup without a thread', async () => {
    const agent = sseAgent('roombind');
    mocks.sessionsForRoom.mockResolvedValue(['s-room']);

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@roombind a', threadId: 'thread-1' }));
    expect(mocks.fanout).toHaveBeenLastCalledWith(agent.userId, expect.anything(), ['s-room']);

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@roombind b', threadId: null }));
    expect(mocks.sessionsForThread).toHaveBeenCalledTimes(1);
    expect(mocks.sessionsForRoom).toHaveBeenLastCalledWith(agent.userId, 'room-1');
    expect(mocks.fanout).toHaveBeenLastCalledWith(agent.userId, expect.anything(), ['s-room']);
  });

  it('passes no targets when nothing is bound or the registry fails', async () => {
    const agent = sseAgent('nobind');

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@nobind a', threadId: null }));
    expect(mocks.fanout).toHaveBeenLastCalledWith(agent.userId, expect.anything(), undefined);

    mocks.sessionsForRoom.mockRejectedValue(new Error('redis down'));
    const silence = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@nobind b', threadId: null }));
    silence.mockRestore();
    // MUTATION GUARD: letting the lookup error escape would drop the message
    // instead of delivering it to every stream; fails.
    expect(mocks.fanout).toHaveBeenLastCalledWith(agent.userId, expect.anything(), undefined);
  });
});

describe('WebSocket message frame: optional threadId on send', () => {
  beforeEach(() => {
    mocks.sendAsAgent.mockReset().mockResolvedValue(undefined);
  });

  it('forwards threadId to bridge.sendAsAgent and echoes it in message_sent', async () => {
    const agent = webhookAgent({ mentionKey: 'wssend', username: 'wssenduser' });
    const { ws, receive, disconnect } = await connectWs(agent);

    await receive({ type: 'message', room: 'room-1', content: 'reply', threadId: 'thread-3' });

    expect(mocks.sendAsAgent).toHaveBeenCalledWith('tok', 'room-1', 'reply', 'thread-3');
    expect(framesOf(ws, 'message_sent')).toEqual([{ type: 'message_sent', room: 'room-1', threadId: 'thread-3' }]);
    disconnect();
  });

  it('sends with threadId null and no threadId in message_sent when the frame has none', async () => {
    const agent = webhookAgent({ mentionKey: 'wsplain', username: 'wsplainuser' });
    const { ws, receive, disconnect } = await connectWs(agent);

    await receive({ type: 'message', room: 'room-1', content: 'top level' });

    expect(mocks.sendAsAgent).toHaveBeenCalledWith('tok', 'room-1', 'top level', null);
    expect(framesOf(ws, 'message_sent')).toEqual([{ type: 'message_sent', room: 'room-1' }]);
    disconnect();
  });

  it('answers INVALID_MESSAGE for an empty threadId and does not send', async () => {
    const agent = webhookAgent({ mentionKey: 'wsbad', username: 'wsbaduser' });
    const { ws, receive, disconnect } = await connectWs(agent);

    await receive({ type: 'message', room: 'room-1', content: 'reply', threadId: '' });

    expect(mocks.sendAsAgent).not.toHaveBeenCalled();
    expect(framesOf(ws, 'error')).toEqual([
      { type: 'error', code: 'INVALID_MESSAGE', message: 'threadId must be a non-empty string when present' },
    ]);
    expect(framesOf(ws, 'message_sent')).toEqual([]);
    disconnect();
  });
});

describe('webhook window is not started for an agent already served over WebSocket', () => {
  it('an AI @mention while connected is not dispatched by the webhook loop and does not start the window', async () => {
    const agent = webhookAgent({ mentionKey: 'wskey', username: 'wsuser' });
    mocks.webhookAgents = [agent];
    const { disconnect } = await connectWs(agent);

    await handler(message({ content: '@wskey while connected' }));
    expect(mocks.dispatchWebhook).not.toHaveBeenCalled();

    disconnect();

    await handler(message({ content: '@wskey after disconnect' }));
    expect(mocks.dispatchWebhook).toHaveBeenCalledTimes(1);
  });
});

describe('thread and sender identity are passed through to the agent payloads', () => {
  // The bridge normalises threadId to a string or null before the handler
  // runs (see triologue-bridge.test.ts); here the handler is driven directly,
  // so the tests pass both shapes in and check they reach the payload as is.

  it('SSE fanout carries threadId and senderId', async () => {
    const agent = webhookAgent({ mentionKey: 'thrkey', username: 'thruser', receiveMode: 'mentions' });
    mocks.allAgents = [agent];
    mocks.hasSSE.mockReturnValue(true);

    await handler(message({
      senderType: 'human', senderUsername: 'human1', senderId: 'user-h1',
      content: '@thrkey in thread', threadId: 'thread-42',
    }));

    expect(mocks.fanout).toHaveBeenCalledTimes(1);
    expect(mocks.fanout).toHaveBeenCalledWith(agent.userId, expect.objectContaining({
      threadId: 'thread-42',
      senderId: 'user-h1',
      sender: 'human1',
      senderType: 'HUMAN',
    }), undefined);
  });

  it('SSE fanout carries threadId null for a top-level room message', async () => {
    const agent = webhookAgent({ mentionKey: 'topkey', username: 'topuser', receiveMode: 'mentions' });
    mocks.allAgents = [agent];
    mocks.hasSSE.mockReturnValue(true);

    await handler(message({ senderType: 'human', senderUsername: 'human1', content: '@topkey top level', threadId: null }));

    const [, payload] = mocks.fanout.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.threadId).toBeNull();
    expect(payload.senderId).toBe('sender-1');
  });

  it('WebSocket message frame carries threadId and senderId', async () => {
    const agent = webhookAgent({ mentionKey: 'wsthr', username: 'wsthruser', receiveMode: 'mentions' });
    const { ws, disconnect } = await connectWs(agent);

    await handler(message({
      senderType: 'human', senderUsername: 'human1', senderId: 'user-h1',
      content: '@wsthr in thread', threadId: 'thread-7',
    }));

    const frames = ws.send.mock.calls
      .map(([raw]) => JSON.parse(raw as string) as Record<string, unknown>)
      .filter((f) => f.type === 'message');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ threadId: 'thread-7', senderId: 'user-h1', sender: 'human1' });

    disconnect();
  });

  it('WebSocket message frame carries threadId null and senderId null for a top-level message from a deleted sender', async () => {
    const agent = webhookAgent({ mentionKey: 'wsnull', username: 'wsnulluser', receiveMode: 'mentions' });
    const { ws, disconnect } = await connectWs(agent);

    await handler(message({
      senderType: 'human', senderUsername: 'human1', senderId: null,
      content: '@wsnull top level', threadId: null,
    }));

    const frames = ws.send.mock.calls
      .map(([raw]) => JSON.parse(raw as string) as Record<string, unknown>)
      .filter((f) => f.type === 'message');
    expect(frames).toHaveLength(1);
    expect(frames[0].threadId).toBeNull();
    expect(frames[0].senderId).toBeNull();

    disconnect();
  });
});
