import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-socket-core-secret';
  return process.env.JWT_SECRET;
});

const sendPushMock = vi.fn().mockResolvedValue('ok');
const pushServicePath = require.resolve('../services/pushService');
require.cache[pushServicePath] = {
  id: pushServicePath,
  filename: pushServicePath,
  loaded: true,
  exports: { sendPushNotification: sendPushMock },
};

const Message = require('../models/Message');
const serverMod = require('../server');

const { server, io } = serverMod;

function makeToken(id, { secret = TEST_SECRET, expiresIn = '1h' } = {}) {
  return jwt.sign({ id }, secret, { expiresIn });
}

function connectWithToken(port, token) {
  return new Promise((resolve, reject) => {
    const client = Client(`http://127.0.0.1:${port}`, {
      auth: token === undefined ? {} : { token },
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

describe('Socket.IO core, presence, and chat', () => {
  let port;
  const openClients = [];

  async function trackClient(userId, opts) {
    const c = await connectWithToken(port, makeToken(userId, opts));
    openClients.push(c);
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
    sendPushMock.mockReset();
    sendPushMock.mockResolvedValue('ok');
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

  describe('Handshake (io.use)', () => {
    it('rejects socket connection when auth token is missing', async () => {
      await expect(connectWithToken(port, undefined)).rejects.toThrow(/Missing socket auth token/);
    });

    it('rejects socket connection when auth token is malformed, signed with wrong secret, or expired', async () => {
      await expect(connectWithToken(port, 'not.a.jwt')).rejects.toThrow(/Invalid socket auth token/);

      const wrongSecretToken = makeToken('u1', { secret: 'wrong-secret' });
      await expect(connectWithToken(port, wrongSecretToken)).rejects.toThrow(/Invalid socket auth token/);

      const expiredToken = makeToken('u1', { expiresIn: -10 });
      await expect(connectWithToken(port, expiredToken)).rejects.toThrow(/Invalid socket auth token/);
    });

    it('accepts socket connection when auth token is valid', async () => {
      const client = await trackClient('valid-user');
      expect(client.connected).toBe(true);
    });
  });

  describe('Presence (setup, check_presence, disconnect)', () => {
    it('marks user online on setup, broadcasts user_presence_change, and responds to check_presence', async () => {
      const observer = await trackClient('observer-1');
      const presencePromise = waitForEvent(observer, 'user_presence_change');

      const userClient = await trackClient('presence-user');
      userClient.emit('setup', 'presence-user');

      const broadcast = await presencePromise;
      expect(broadcast).toEqual({ userId: 'presence-user', isOnline: true });

      const respPromise = waitForEvent(observer, 'presence_response');
      observer.emit('check_presence', 'presence-user');
      expect(await respPromise).toEqual({ userId: 'presence-user', isOnline: true });

      const offlineRespPromise = waitForEvent(observer, 'presence_response');
      observer.emit('check_presence', 'never-connected-user');
      expect(await offlineRespPromise).toEqual({ userId: 'never-connected-user', isOnline: false });
    });

    it('keeps user online while another socket remains open and emits offline only when last socket disconnects', async () => {
      const observer = await trackClient('observer-2');
      const c1 = await trackClient('multi-user');
      const c2 = await trackClient('multi-user');

      const firstOnline = waitForEvent(observer, 'user_presence_change');
      c1.emit('setup', 'multi-user');
      expect(await firstOnline).toEqual({ userId: 'multi-user', isOnline: true });

      const secondOnline = waitForEvent(observer, 'user_presence_change');
      c2.emit('setup', 'multi-user');
      expect(await secondOnline).toEqual({ userId: 'multi-user', isOnline: true });

      // Disconnect first socket: user must remain online (no offline broadcast)
      const noOfflinePromise = collectEvents(observer, 'user_presence_change', 100);
      c1.disconnect();
      expect(await noOfflinePromise).toEqual([]);

      const checkStillOnline = waitForEvent(observer, 'presence_response');
      observer.emit('check_presence', 'multi-user');
      expect(await checkStillOnline).toEqual({ userId: 'multi-user', isOnline: true });

      // Disconnect last socket: offline broadcast fires
      const offlinePromise = waitForEvent(observer, 'user_presence_change');
      c2.disconnect();
      const offlineEvent = await offlinePromise;
      expect(offlineEvent.userId).toBe('multi-user');
      expect(offlineEvent.isOnline).toBe(false);
    });
  });

  describe('Room join (join_chat)', () => {
    it('allows room member to join_chat and refuses non-member so non-member receives no room events', async () => {
      const alice = await trackClient('alice');
      const bob = await trackClient('bob');
      const mallory = await trackClient('mallory');

      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      mallory.emit('join_chat', 'alice_bob');
      mallory.emit('setup', 'mallory');
      await waitForEvent(alice, 'user_presence_change');

      const bobGotPlay = waitForEvent(bob, 'video_played');
      const malloryEvents = collectEvents(mallory, 'video_played', 120);
      alice.emit('play_video', { roomId: 'alice_bob', type: 'youtube', currentTime: 5 });

      expect(await bobGotPlay).toEqual({ roomId: 'alice_bob', type: 'youtube', currentTime: 5 });
      expect(await malloryEvents).toEqual([]);
    });
  });

  describe('Chat (send_message, typing, send_msg_reaction, send_nudge)', () => {
    it('saves message via Message model, relays receive_message to partner without echoing to sender, and calls sendPushNotification', async () => {
      vi.spyOn(Message.prototype, 'save').mockResolvedValue({ _id: 'msg-db-1' });
      const alice = await trackClient('alice');
      const bob = await trackClient('bob');

      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      // Ensure join_chat is processed by waiting for a ping-pong room event or short setup
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      const bobMsgPromise = waitForEvent(bob, 'receive_message');
      const aliceEchoPromise = collectEvents(alice, 'receive_message', 100);

      alice.emit('send_message', {
        room: 'alice_bob',
        sender: 'alice',
        senderName: 'Alice',
        message: 'Hello Bob!',
      });

      const received = await bobMsgPromise;
      expect(received).toMatchObject({
        _id: 'msg-db-1',
        room: 'alice_bob',
        sender: 'alice',
        message: 'Hello Bob!',
      });
      expect(await aliceEchoPromise).toEqual([]);
      expect(sendPushMock).toHaveBeenCalledWith(
        expect.objectContaining({
          toUserId: 'bob',
          data: expect.objectContaining({
            type: 'chat',
            roomId: 'alice_bob',
            message: 'Hello Bob!',
          }),
        })
      );
    });

    it('characterizes that send_message forwards empty or long text and sets isImage for non-media http URLs', async () => {
      vi.spyOn(Message.prototype, 'save').mockResolvedValue({ _id: 'msg-db-2' });
      const alice = await trackClient('alice');
      const bob = await trackClient('bob');
      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      const urlMsgPromise = waitForEvent(bob, 'receive_message');
      alice.emit('send_message', {
        room: 'alice_bob',
        sender: 'alice',
        message: 'https://cdn.example.com/photo',
      });
      const urlMsg = await urlMsgPromise;
      expect(urlMsg.isImage).toBe(true);

      const longText = 'x'.repeat(2500);
      const longMsgPromise = waitForEvent(bob, 'receive_message');
      alice.emit('send_message', {
        room: 'alice_bob',
        sender: 'alice',
        message: longText,
      });
      const longMsg = await longMsgPromise;
      expect(longMsg.message).toHaveLength(2500);
    });

    // known bug: send_message relays to data.room without an isRoomMember check
    it.fails('blocks send_message from a user who is not a member of data.room', async () => {
      vi.spyOn(Message.prototype, 'save').mockResolvedValue({ _id: 'msg-bad' });
      const bob = await trackClient('bob');
      const outsider = await trackClient('outsider');

      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(outsider, 'user_presence_change');

      const bobEvents = collectEvents(bob, 'receive_message', 100);
      outsider.emit('send_message', {
        room: 'alice_bob',
        sender: 'outsider',
        message: 'Intruder message',
      });

      expect(await bobEvents).toEqual([]);
    });

    it('relays typing to partner in same room', async () => {
      const alice = await trackClient('alice');
      const bob = await trackClient('bob');
      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      const typingPromise = waitForEvent(bob, 'display_typing');
      alice.emit('typing', { room: 'alice_bob', userId: 'alice' });
      expect(await typingPromise).toEqual({ room: 'alice_bob', userId: 'alice' });
    });

    // known bug: typing relays to data.room without an isRoomMember check
    it.fails('blocks typing from a user who is not a member of data.room', async () => {
      const bob = await trackClient('bob');
      const outsider = await trackClient('outsider');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(outsider, 'user_presence_change');

      const typingEvents = collectEvents(bob, 'display_typing', 100);
      outsider.emit('typing', { room: 'alice_bob', userId: 'outsider' });

      expect(await typingEvents).toEqual([]);
    });

    it('relays send_msg_reaction and persists reaction on Message.findById', async () => {
      const msgDoc = {
        reactions: [{ emoji: '👍', userId: 'alice' }],
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(Message, 'findById').mockResolvedValue(msgDoc);

      const alice = await trackClient('alice');
      const bob = await trackClient('bob');
      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      const reactionPromise = waitForEvent(bob, 'receive_msg_reaction');
      alice.emit('send_msg_reaction', {
        room: 'alice_bob',
        messageId: 'msg-1',
        userId: 'alice',
        emoji: '❤️',
      });

      expect(await reactionPromise).toMatchObject({ messageId: 'msg-1', emoji: '❤️' });
      // Allow microtask queue to flush msg.save()
      await new Promise((r) => setImmediate(r));
      expect(msgDoc.reactions).toEqual([{ emoji: '❤️', userId: 'alice' }]);
      expect(msgDoc.save).toHaveBeenCalledTimes(1);
    });

    it('relays send_nudge to partner and calls sendPushNotification with type "hug"', async () => {
      const alice = await trackClient('alice');
      const bob = await trackClient('bob');
      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      const nudgePromise = waitForEvent(bob, 'receive_nudge');
      alice.emit('send_nudge', {
        roomId: 'alice_bob',
        senderId: 'alice',
        senderName: 'Alice',
      });

      expect(await nudgePromise).toEqual({ senderName: 'Alice' });
      expect(sendPushMock).toHaveBeenCalledWith(
        expect.objectContaining({
          toUserId: 'bob',
          data: { type: 'hug', roomId: 'alice_bob' },
        })
      );
    });

    it('does not crash when send_message DB save rejects', async () => {
      vi.spyOn(Message.prototype, 'save').mockRejectedValue(new Error('Mongo write failed'));
      const alice = await trackClient('alice');
      const bob = await trackClient('bob');
      alice.emit('join_chat', 'alice_bob');
      bob.emit('join_chat', 'alice_bob');
      bob.emit('setup', 'bob');
      await waitForEvent(alice, 'user_presence_change');

      const bobEvents = collectEvents(bob, 'receive_message', 100);
      alice.emit('send_message', { room: 'alice_bob', sender: 'alice', message: 'fail' });

      expect(await bobEvents).toEqual([]);
      expect(alice.connected).toBe(true);
    });
  });
});
