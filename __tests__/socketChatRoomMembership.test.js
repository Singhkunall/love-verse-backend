import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-socket-chat-membership-secret';
  return process.env.JWT_SECRET;
});

const Message = require('../models/Message');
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

const ROOM_EVENTS = [
  {
    emitEvent: 'send_msg_reaction',
    receiveEvent: 'receive_msg_reaction',
    payload: { room: 'alice_bob', emoji: '❤️', userId: 'alice' },
  },
  {
    emitEvent: 'new_voice_note',
    receiveEvent: 'receive_voice_note',
    payload: { roomId: 'alice_bob', sender: 'alice', audioUrl: 'https://cdn.example.com/1.webm' },
  },
  {
    emitEvent: 'send_voice_note',
    receiveEvent: 'receive_voice_note',
    payload: { room: 'alice_bob', sender: 'alice', audioUrl: 'https://cdn.example.com/2.webm' },
  },
  {
    emitEvent: 'voice_note_reaction',
    receiveEvent: 'voice_reaction_update',
    payload: { roomId: 'alice_bob', noteId: 'n1', reaction: '🔥' },
  },
  {
    emitEvent: 'update_task',
    receiveEvent: 'task_updated',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'new_wishlist_item',
    receiveEvent: 'wishlist_updated',
    payload: { roomId: 'alice_bob', item: { title: 'Ring' } },
  },
  {
    emitEvent: 'delete_wishlist_item',
    receiveEvent: 'wishlist_updated',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'new_calendar_event',
    receiveEvent: 'calendar_updated',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'send_nudge',
    receiveEvent: 'receive_nudge',
    payload: { roomId: 'alice_bob', senderName: 'Alice' },
  },
  {
    emitEvent: 'update_location',
    receiveEvent: 'location_updated',
    payload: { roomId: 'alice_bob', lat: 28.61, lng: 77.2 },
  },
  {
    emitEvent: 'universe_pin_added',
    receiveEvent: 'universe_pin_added',
    payload: { roomId: 'alice_bob' },
  },
  {
    emitEvent: 'send_anniversary_toast',
    receiveEvent: 'receive_anniversary_toast',
    payload: { roomId: 'alice_bob', senderName: 'Alice' },
  },
  {
    emitEvent: 'send_anniversary_letter',
    receiveEvent: 'receive_anniversary_letter',
    payload: { roomId: 'alice_bob', senderName: 'Alice', letter: 'Happy anniversary!' },
  },
  {
    emitEvent: 'mood_updated',
    receiveEvent: 'partner_mood_updated',
    payload: { roomId: 'alice_bob', mood: 'happy' },
  },
  {
    emitEvent: 'anniversary_updated',
    receiveEvent: 'partner_mood_updated',
    payload: { roomId: 'alice_bob' },
  },
];

describe('Socket.IO chat/sync room membership guards', () => {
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
    vi.spyOn(Message, 'findById').mockResolvedValue(null);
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

  it.each(ROOM_EVENTS)(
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

  it('mood_updated still delivers to data.partnerId personal room without roomId', async () => {
    const alice = await connectClient(port, 'alice');
    const bob = await connectClient(port, 'bob');
    openClients.push(alice, bob);

    bob.emit('setup', 'bob');
    await waitForEvent(alice, 'user_presence_change');

    const moodPromise = waitForEvent(bob, 'partner_mood_updated');
    alice.emit('mood_updated', { partnerId: 'bob', mood: 'excited' });
    expect(await moodPromise).toEqual({ mood: 'excited' });
  });
});
