import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-socket-games-membership-secret';
  return process.env.JWT_SECRET;
});

const { server } = require('../server');

function connectClient(port, userId) {
  const token = jwt.sign({ id: userId }, TEST_SECRET, { expiresIn: '1h' });
  return new Promise((resolve, reject) => {
    const client = Client(`http://127.0.0.1:${port}`, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    client.once('connect', () => resolve(client));
    client.once('connect_error', (err) => {
      client.close();
      reject(err);
    });
  });
}

function waitForEvent(emitter, event, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, onEvent);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);
    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }
    emitter.once(event, onEvent);
  });
}

function collectEvents(emitter, event, windowMs = 80) {
  return new Promise((resolve) => {
    const items = [];
    const onEvent = (d) => items.push(d);
    emitter.on(event, onEvent);
    setTimeout(() => {
      emitter.off(event, onEvent);
      resolve(items);
    }, windowMs);
  });
}

const GAME_EVENTS = [
  {
    emitEvent: 'initiate_typing_game',
    receiveEvent: 'start_typing_game',
    payload: { roomId: 'alice_bob', sentence: 'Hello world' },
  },
  {
    emitEvent: 'typing_progress',
    receiveEvent: 'partner_typing_progress',
    payload: { roomId: 'alice_bob', progress: 50 },
  },
  {
    emitEvent: 'initiate_reaction_game',
    receiveEvent: 'start_reaction_game',
    payload: { roomId: 'alice_bob', delayMs: 1200 },
  },
  {
    emitEvent: 'send_reaction_score',
    receiveEvent: 'partner_reaction_score',
    payload: { roomId: 'alice_bob', ms: 240 },
  },
  {
    emitEvent: 'initiate_memory_game',
    receiveEvent: 'start_memory_game',
    payload: { roomId: 'alice_bob', cards: [1, 2], starter: 'alice' },
  },
  {
    emitEvent: 'card_flip',
    receiveEvent: 'partner_card_flip',
    payload: { roomId: 'alice_bob', cardId: 3 },
  },
  {
    emitEvent: 'no_match_turn_change',
    receiveEvent: 'turn_change',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'memory_score_update',
    receiveEvent: 'partner_score_sync',
    payload: { roomId: 'alice_bob', score: 2, matchedIds: [1, 2] },
  },
  {
    emitEvent: 'send_chess_move',
    receiveEvent: 'receive_chess_move',
    payload: { roomId: 'alice_bob', move: { from: 'e2', to: 'e4' } },
  },
  {
    emitEvent: 'restart_chess_request',
    receiveEvent: 'restart_chess_game',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'ludo_move',
    receiveEvent: 'ludo_moved',
    payload: { roomId: 'alice_bob', tokens: [1, 0, 0, 0], turn: 'blue' },
  },
  {
    emitEvent: 'ludo_winner',
    receiveEvent: 'ludo_winner',
    payload: { roomId: 'alice_bob', color: 'red' },
  },
  {
    emitEvent: 'ludo_reset',
    receiveEvent: 'ludo_reset',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'sync_quiz_round',
    receiveEvent: 'quiz_round_sync',
    payload: { roomId: 'alice_bob', myScore: 1, partnerScore: 0 },
  },
  {
    emitEvent: 'trigger_next_quiz_round',
    receiveEvent: 'quiz_next_round_trigger',
    payload: { roomId: 'alice_bob', nextRound: 2 },
  },
  {
    emitEvent: 'quiz_game_over',
    receiveEvent: 'quiz_game_over_sync',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'trigger_quiz_reset',
    receiveEvent: 'quiz_reset_trigger',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'ttt_reset',
    receiveEvent: 'ttt_reset',
    payload: { roomId: 'alice_bob', starter: 'X' },
  },
  {
    emitEvent: 'wyr_pick',
    receiveEvent: 'wyr_partner_pick',
    payload: { roomId: 'alice_bob', choice: 'A' },
  },
  {
    emitEvent: 'wyr_next',
    receiveEvent: 'wyr_next_round',
    payload: { roomId: 'alice_bob', nextRound: 3 },
  },
  {
    emitEvent: 'wyr_reset',
    receiveEvent: 'wyr_reset_game',
    payload: { roomId: 'alice_bob' },
  },
];

describe('Socket.IO game room membership guards', () => {
  let port;
  const openClients = [];
  let prevJwtSecret;

  beforeAll(async () => {
    prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_SECRET;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    for (const c of openClients) c.close();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    while (openClients.length) {
      openClients.pop().close();
    }
    vi.restoreAllMocks();
  });

  async function joinRoom(userId, roomId) {
    const c = await connectClient(port, userId);
    openClients.push(c);
    c.emit('join_chat', roomId);
    await new Promise((r) => setTimeout(r, 25));
    return c;
  }

  it.each(GAME_EVENTS)(
    '$emitEvent blocks non-members and relays to a real room member',
    async ({ emitEvent, receiveEvent, payload }) => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const blockedEvents = collectEvents(bob, receiveEvent, 80);
      outsider.emit(emitEvent, payload);
      expect(await blockedEvents).toEqual([]);

      const memberPromise = waitForEvent(bob, receiveEvent);
      alice.emit(emitEvent, payload);
      await memberPromise;
    }
  );

  it('join_ludo allows a real room member and refuses a non-member from eavesdropping', async () => {
    const alice = await connectClient(port, 'alice');
    const bob = await connectClient(port, 'bob');
    const outsider = await connectClient(port, 'outsider');
    openClients.push(alice, bob, outsider);

    alice.emit('join_ludo', { roomId: 'alice_bob' });
    bob.emit('join_ludo', { roomId: 'alice_bob' });
    outsider.emit('join_ludo', { roomId: 'alice_bob' });
    await new Promise((r) => setTimeout(r, 30));

    const bobPromise = waitForEvent(bob, 'ludo_rolled');
    const outsiderEvents = collectEvents(outsider, 'ludo_rolled', 80);
    alice.emit('ludo_roll', { roomId: 'alice_bob', color: 'red', value: 6, movable: [0] });

    expect(await bobPromise).toEqual({ color: 'red', value: 6, movable: [0] });
    expect(await outsiderEvents).toEqual([]);
  });
});
