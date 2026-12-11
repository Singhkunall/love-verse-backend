import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-socket-calls-secret';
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

describe('Socket.IO call signaling', () => {
  let port;
  const openClients = [];

  async function setupUser(userId) {
    const c = await connectClient(port, userId);
    openClients.push(c);
    const onlinePromise = waitForEvent(c, 'user_presence_change');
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
    sendPushMock.mockReset();
    sendPushMock.mockResolvedValue('ok');
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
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

  it('delivers incoming_call_signal only to the intended recipient and never to a third user', async () => {
    const caller = await setupUser('caller-1');
    const callee = await setupUser('callee-2');
    const thirdUser = await setupUser('bystander-3');

    const calleePromise = waitForEvent(callee, 'incoming_call_signal');
    const thirdEvents = collectEvents(thirdUser, 'incoming_call_signal', 100);

    caller.emit('send_call_signal', {
      to: 'callee-2',
      from: 'caller-1',
      type: 'video',
      roomId: 'caller-1_callee-2',
      senderName: 'Alice',
    });

    expect(await calleePromise).toEqual({
      from: 'caller-1',
      callerId: 'caller-1',
      type: 'video',
      roomId: 'caller-1_callee-2',
      senderName: 'Alice',
    });
    expect(await thirdEvents).toEqual([]);
  });

  it('derives recipientId from roomId when to/receiverId is omitted', async () => {
    const caller = await setupUser('u1');
    const callee = await setupUser('u2');

    const calleePromise = waitForEvent(callee, 'incoming_call_signal');
    caller.emit('send_call_signal', {
      callerId: 'u1',
      type: 'audio',
      roomId: 'u1_u2',
      senderName: 'User One',
    });

    expect(await calleePromise).toMatchObject({
      from: 'u1',
      callerId: 'u1',
      type: 'audio',
      roomId: 'u1_u2',
    });
  });

  it('dispatches call push notification even when recipient is offline', async () => {
    const caller = await setupUser('caller-1');
    const observer = await setupUser('observer-1');

    // Sync via a second emit or short bounded wait after send_call_signal
    const doneWait = collectEvents(observer, 'incoming_call_signal', 80);
    caller.emit('send_call_signal', {
      to: 'offline-partner',
      from: 'caller-1',
      type: 'audio',
      roomId: 'caller-1_offline-partner',
      senderName: 'Alice',
    });
    await doneWait;

    expect(sendPushMock).toHaveBeenCalledWith({
      toUserId: 'offline-partner',
      title: 'Incoming Audio Call 📞',
      body: 'Alice is calling you! Tap to answer.',
      data: {
        type: 'call',
        callType: 'audio',
        roomId: 'caller-1_offline-partner',
        callerId: 'caller-1',
        senderName: 'Alice',
      },
    });
  });

  it('does not crash or emit incoming_call_signal when recipientId is missing', async () => {
    const caller = await setupUser('caller-1');
    const thirdUser = await setupUser('bystander-3');

    const thirdEvents = collectEvents(thirdUser, 'incoming_call_signal', 80);
    caller.emit('send_call_signal', { type: 'video' });

    expect(await thirdEvents).toEqual([]);
    expect(sendPushMock).not.toHaveBeenCalled();
    expect(caller.connected).toBe(true);
  });

  it('relays accept_call_signal as call_accepted_signal to intended recipient only', async () => {
    const caller = await setupUser('caller-1');
    const callee = await setupUser('callee-2');
    const thirdUser = await setupUser('bystander-3');

    const acceptedPromise = waitForEvent(caller, 'call_accepted_signal');
    const thirdEvents = collectEvents(thirdUser, 'call_accepted_signal', 100);

    callee.emit('accept_call_signal', { to: 'caller-1', from: 'callee-2' });

    expect(await acceptedPromise).toEqual({ from: 'callee-2' });
    expect(await thirdEvents).toEqual([]);
  });

  it('relays decline_call_signal as call_declined_signal with reason to intended recipient only', async () => {
    const caller = await setupUser('caller-1');
    const callee = await setupUser('callee-2');
    const thirdUser = await setupUser('bystander-3');

    const declinedPromise = waitForEvent(caller, 'call_declined_signal');
    const thirdEvents = collectEvents(thirdUser, 'call_declined_signal', 100);

    callee.emit('decline_call_signal', { to: 'caller-1', from: 'callee-2', reason: 'busy' });

    expect(await declinedPromise).toEqual({ from: 'callee-2', reason: 'busy' });
    expect(await thirdEvents).toEqual([]);
  });

  it('relays end_call_signal as call_ended_signal to intended recipient only', async () => {
    const caller = await setupUser('caller-1');
    const callee = await setupUser('callee-2');
    const thirdUser = await setupUser('bystander-3');

    const endedPromise = waitForEvent(callee, 'call_ended_signal');
    const thirdEvents = collectEvents(thirdUser, 'call_ended_signal', 100);

    caller.emit('end_call_signal', { to: 'callee-2', from: 'caller-1' });

    expect(await endedPromise).toEqual({ from: 'caller-1' });
    expect(await thirdEvents).toEqual([]);
  });
});
