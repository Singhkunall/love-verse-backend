import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-socket-cinema-secret';
  return process.env.JWT_SECRET;
});

const serverMod = require('../server');
const { server, io } = serverMod;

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

function collectEvents(emitter, event, windowMs = 100) {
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

describe('Socket.IO cinema stream state and room-isolation known bugs', () => {
  let port;
  const openClients = [];

  async function joinRoom(userId, roomId, observer) {
    const c = await connectClient(port, userId);
    openClients.push(c);
    c.emit('join_chat', roomId);
    const presenceTarget = observer || c;
    const onlinePromise = waitForEvent(presenceTarget, 'user_presence_change');
    c.emit('setup', userId);
    await onlinePromise;
    return c;
  }

  beforeAll(async () => {
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    openClients.forEach((c) => c?.disconnect());
    await new Promise((resolve) => io.close(() => resolve()));
    if (server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    while (openClients.length > 0) {
      const c = openClients.pop();
      if (c?.connected) c.disconnect();
      else c?.close();
    }
    vi.restoreAllMocks();
  });

  describe('Watch Together cinema stream state', () => {
    it('start_cinema_stream stores active stream so join_chat notifies a late joiner without affecting a second room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const otherRoomUser = await joinRoom('carol', 'carol_dave');
      const otherEvents = collectEvents(otherRoomUser, 'cinema_stream_started', 100);

      alice.emit('start_cinema_stream', { roomId: 'alice_bob', mode: 'screen', url: 'stream-1' });
      // Ensure server processed start_cinema_stream via FIFO setup emit
      const syncPromise = waitForEvent(alice, 'user_presence_change');
      alice.emit('setup', 'alice');
      await syncPromise;

      const bob = await connectClient(port, 'bob');
      openClients.push(bob);
      const lateJoinPromise = waitForEvent(bob, 'cinema_stream_started');
      bob.emit('join_chat', 'alice_bob');

      expect(await lateJoinPromise).toMatchObject({
        roomId: 'alice_bob',
        mode: 'screen',
        url: 'stream-1',
      });
      expect(await otherEvents).toEqual([]);

      // Clean up active stream
      alice.emit('end_cinema_stream', { roomId: 'alice_bob' });
      const endSync = waitForEvent(alice, 'user_presence_change');
      alice.emit('setup', 'alice');
      await endSync;
    });

    it('request_cinema_stream sends active stream to requester and relays cinema_stream_requested to partner', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const startedPromise = waitForEvent(bob, 'cinema_stream_started');
      alice.emit('start_cinema_stream', { roomId: 'alice_bob', mode: 'mp4' });
      await startedPromise;

      const reqToAlice = waitForEvent(alice, 'cinema_stream_requested');
      const streamToBob = waitForEvent(bob, 'cinema_stream_started');
      bob.emit('request_cinema_stream', { roomId: 'alice_bob', requester: 'bob' });

      expect(await streamToBob).toMatchObject({ roomId: 'alice_bob', mode: 'mp4' });
      expect(await reqToAlice).toEqual({ roomId: 'alice_bob', requester: 'bob' });

      alice.emit('end_cinema_stream', { roomId: 'alice_bob' });
      await waitForEvent(bob, 'cinema_stream_ended');
    });

    it('end_cinema_stream clears active stream so subsequent join_chat receives nothing', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      alice.emit('start_cinema_stream', { roomId: 'alice_bob', mode: 'screen' });
      alice.emit('end_cinema_stream', { roomId: 'alice_bob' });
      const syncPromise = waitForEvent(alice, 'user_presence_change');
      alice.emit('setup', 'alice');
      await syncPromise;

      const bob = await connectClient(port, 'bob');
      openClients.push(bob);
      const bobEvents = collectEvents(bob, 'cinema_stream_started', 100);
      bob.emit('join_chat', 'alice_bob');

      expect(await bobEvents).toEqual([]);
    });

    it('disconnect of streamer clears active stream and emits cinema_stream_ended to the room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const startedPromise = waitForEvent(bob, 'cinema_stream_started');
      alice.emit('start_cinema_stream', { roomId: 'alice_bob', mode: 'screen' });
      await startedPromise;

      const endedPromise = waitForEvent(bob, 'cinema_stream_ended');
      alice.disconnect();
      expect(await endedPromise).toEqual({ roomId: 'alice_bob' });

      // Confirm a late joiner does not receive stale stream
      const aliceReconnect = await connectClient(port, 'alice');
      openClients.push(aliceReconnect);
      const staleEvents = collectEvents(aliceReconnect, 'cinema_stream_started', 100);
      aliceReconnect.emit('join_chat', 'alice_bob');
      expect(await staleEvents).toEqual([]);
    });
  });

  describe('Room isolation for game & wishlist events (twins + known bugs)', () => {
    it('relays ludo_roll (ludo_rolled) to partner in same room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const rolledPromise = waitForEvent(bob, 'ludo_rolled');
      alice.emit('ludo_roll', { roomId: 'alice_bob', color: 'red', value: 6, movable: [0] });
      expect(await rolledPromise).toEqual({ color: 'red', value: 6, movable: [0] });
    });

    // known bug: ludo_roll relays to data.roomId without an isRoomMember check
    it.fails('blocks ludo_roll from a non-member of data.roomId', async () => {
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const bobEvents = collectEvents(bob, 'ludo_rolled', 100);
      outsider.emit('ludo_roll', { roomId: 'alice_bob', color: 'red', value: 6, movable: [0] });
      expect(await bobEvents).toEqual([]);
    });

    it('relays ttt_move to partner in same room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const movePromise = waitForEvent(bob, 'ttt_move');
      alice.emit('ttt_move', { roomId: 'alice_bob', index: 4, symbol: 'X' });
      expect(await movePromise).toEqual({ roomId: 'alice_bob', index: 4, symbol: 'X' });
    });

    // known bug: ttt_move relays to data.roomId without an isRoomMember check
    it.fails('blocks ttt_move from a non-member of data.roomId', async () => {
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const bobEvents = collectEvents(bob, 'ttt_move', 100);
      outsider.emit('ttt_move', { roomId: 'alice_bob', index: 4, symbol: 'X' });
      expect(await bobEvents).toEqual([]);
    });

    it('relays send_quiz_answer (partner_quiz_answer) to partner in same room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const ansPromise = waitForEvent(bob, 'partner_quiz_answer');
      alice.emit('send_quiz_answer', { roomId: 'alice_bob', userId: 'alice', optionIndex: 2 });
      expect(await ansPromise).toEqual({ userId: 'alice', optionIndex: 2 });
    });

    // known bug: send_quiz_answer relays to data.roomId without an isRoomMember check
    it.fails('blocks send_quiz_answer from a non-member of data.roomId', async () => {
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const bobEvents = collectEvents(bob, 'partner_quiz_answer', 100);
      outsider.emit('send_quiz_answer', { roomId: 'alice_bob', userId: 'outsider', optionIndex: 1 });
      expect(await bobEvents).toEqual([]);
    });

    it('relays draw_stroke to partner in same room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const strokePromise = waitForEvent(bob, 'draw_stroke');
      alice.emit('draw_stroke', { roomId: 'alice_bob', x: 10, y: 20 });
      expect(await strokePromise).toEqual({ roomId: 'alice_bob', x: 10, y: 20 });
    });

    // known bug: draw_stroke relays to data.roomId without an isRoomMember check
    it.fails('blocks draw_stroke from a non-member of data.roomId', async () => {
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const bobEvents = collectEvents(bob, 'draw_stroke', 100);
      outsider.emit('draw_stroke', { roomId: 'alice_bob', x: 10, y: 20 });
      expect(await bobEvents).toEqual([]);
    });

    it('relays order_placed to partner in same room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const orderPromise = waitForEvent(bob, 'order_placed');
      alice.emit('order_placed', {
        roomId: 'alice_bob',
        placedBy: 'alice',
        platform: 'Amazon',
        items: ['Rose'],
      });
      expect(await orderPromise).toEqual({
        placedBy: 'alice',
        platform: 'Amazon',
        items: ['Rose'],
      });
    });

    // known bug: order_placed relays to data.roomId without an isRoomMember check
    it.fails('blocks order_placed from a non-member of data.roomId', async () => {
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const bobEvents = collectEvents(bob, 'order_placed', 100);
      outsider.emit('order_placed', {
        roomId: 'alice_bob',
        placedBy: 'outsider',
        platform: 'Amazon',
        items: ['Fake'],
      });
      expect(await bobEvents).toEqual([]);
    });

    it('relays wishlist_updated to partner in same room', async () => {
      const alice = await joinRoom('alice', 'alice_bob');
      const bob = await joinRoom('bob', 'alice_bob');

      const wishPromise = waitForEvent(bob, 'wishlist_updated');
      alice.emit('wishlist_updated', { roomId: 'alice_bob' });
      await wishPromise;
    });

    // known bug: wishlist_updated relays to data.roomId without an isRoomMember check
    it.fails('blocks wishlist_updated from a non-member of data.roomId', async () => {
      const bob = await joinRoom('bob', 'alice_bob');
      const outsider = await joinRoom('outsider', 'outsider_other');

      const bobEvents = collectEvents(bob, 'wishlist_updated', 100);
      outsider.emit('wishlist_updated', { roomId: 'alice_bob' });
      expect(await bobEvents).toEqual([]);
    });
  });
});
