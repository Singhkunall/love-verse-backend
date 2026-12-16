import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-socket-canvas-membership-secret';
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

const CANVAS_EVENTS = [
  {
    emitEvent: 'beats_play',
    receiveEvent: 'beats_play_sync',
    payload: { roomId: 'alice_bob', trackIdx: 1, currentTime: 12.5 },
  },
  {
    emitEvent: 'beats_pause',
    receiveEvent: 'beats_pause_sync',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'beats_change_track',
    receiveEvent: 'beats_track_sync',
    payload: { roomId: 'alice_bob', trackIdx: 2 },
  },
  {
    emitEvent: 'touch_move',
    receiveEvent: 'partner_touch_move',
    payload: { roomId: 'alice_bob', userId: 'alice', nx: 0.4, ny: 0.6 },
  },
  {
    emitEvent: 'touch_end',
    receiveEvent: 'partner_touch_end',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'cursor_move',
    receiveEvent: 'cursor_move',
    payload: { roomId: 'alice_bob', x: 10, y: 20 },
  },
  {
    emitEvent: 'canvas_clear',
    receiveEvent: 'canvas_clear',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'doodle_saved',
    receiveEvent: 'doodle_saved',
    payload: { roomId: 'alice_bob', title: 'Heart' },
  },
  {
    emitEvent: 'stroke_undo',
    receiveEvent: 'stroke_undo',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'stamp_place',
    receiveEvent: 'stamp_place',
    payload: { roomId: 'alice_bob', stamp: '💖', x: 50, y: 60 },
  },
];

describe('Socket.IO canvas/beats/touch room membership guards', () => {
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

  it.each(CANVAS_EVENTS)(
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
});
