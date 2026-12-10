import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';
import serverMod from '../server';

const { server, io } = serverMod;
const ROOM_AB = 'userA_userB';
const ROOM_OTHER = 'outsider_other';

function makeToken(id, name) {
  const secret = process.env.JWT_SECRET || 'merapyarsabsepyara123';
  const payload = name ? { id, name } : { id };
  return jwt.sign(payload, secret, { expiresIn: '1h' });
}

function connectClient(port, userId, name) {
  return new Promise((resolve, reject) => {
    const client = Client(`http://127.0.0.1:${port}`, {
      auth: { token: makeToken(userId, name) },
      transports: ['websocket'],
      forceNew: true,
    });
    client.on('connect', () => resolve(client));
    client.on('connect_error', reject);
  });
}

describe('Socket.IO Watch Together relay', () => {
  let port;
  let clientA;
  let clientB;
  let clientC;

  beforeAll(async () => {
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        resolve();
      });
    });

    [clientA, clientB, clientC] = await Promise.all([
      connectClient(port, 'userA'),
      connectClient(port, 'userB'),
      connectClient(port, 'outsider'),
    ]);

    clientA.emit('join_chat', ROOM_AB);
    clientB.emit('join_chat', ROOM_AB);
    clientC.emit('join_chat', ROOM_OTHER);
    await new Promise((r) => setTimeout(r, 100));
  });

  afterAll(async () => {
    [clientA, clientB, clientC].forEach((c) => c?.disconnect());
    await new Promise((resolve) => io.close(() => resolve()));
    if (server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });

  // Test 6
  it('relays play_video to partner in same room and not back to sender', async () => {
    const payload = { roomId: ROOM_AB, type: 'youtube', currentTime: 42 };
    let senderReceived = false;

    const onSender = () => {
      senderReceived = true;
    };
    clientA.on('video_played', onSender);

    const received = await new Promise((resolve) => {
      clientB.once('video_played', resolve);
      clientA.emit('play_video', payload);
    });

    await new Promise((r) => setTimeout(r, 80));
    clientA.off('video_played', onSender);

    expect(received).toEqual(payload);
    expect(senderReceived).toBe(false);
  });

  // Test 7
  it('relays pause_video with full payload to partner in same room', async () => {
    const payload = { roomId: ROOM_AB, type: 'youtube', currentTime: 55 };

    const received = await new Promise((resolve) => {
      clientB.once('video_paused', resolve);
      clientA.emit('pause_video', payload);
    });

    expect(received).toEqual(payload);
  });

  // Test 8
  it('isolates rooms so client in another room does not receive video_played, video_seeked, or receive_cinema_message', async () => {
    const leaked = [];
    const onPlay = (d) => leaked.push(['video_played', d]);
    const onSeek = (d) => leaked.push(['video_seeked', d]);
    const onMsg = (d) => leaked.push(['receive_cinema_message', d]);

    clientC.on('video_played', onPlay);
    clientC.on('video_seeked', onSeek);
    clientC.on('receive_cinema_message', onMsg);

    clientA.emit('play_video', { roomId: ROOM_AB, type: 'youtube', currentTime: 10 });
    clientA.emit('seek_video', { roomId: ROOM_AB, type: 'youtube', currentTime: 25 });
    clientA.emit('send_cinema_message', { roomId: ROOM_AB, message: 'secret', senderName: 'A' });

    await new Promise((r) => setTimeout(r, 150));

    clientC.off('video_played', onPlay);
    clientC.off('video_seeked', onSeek);
    clientC.off('receive_cinema_message', onMsg);

    expect(leaked).toEqual([]);
  });

  it('logs send_call_signal missing recipientId without printing personal payload fields', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    clientA.emit('send_call_signal', { type: 'video', senderName: 'PrivateName', secretNote: 'sensitive' });
    await new Promise((r) => setTimeout(r, 80));

    expect(warnSpy).toHaveBeenCalledWith(
      'send_call_signal: Missing recipientId',
      { type: 'video', hasRoomId: false }
    );
    const loggedText = JSON.stringify(warnSpy.mock.calls);
    expect(loggedText).not.toContain('PrivateName');
    expect(loggedText).not.toContain('sensitive');
    warnSpy.mockRestore();
  });

  it('overwrites client-supplied senderName on send_cinema_message and send_cinema_reaction', async () => {
    const namedClient = await connectClient(port, 'userA', 'RealAlice');
    namedClient.emit('join_chat', ROOM_AB);
    await new Promise((r) => setTimeout(r, 80));

    const msgPromise = new Promise((resolve) => {
      clientB.once('receive_cinema_message', resolve);
    });
    namedClient.emit('send_cinema_message', {
      roomId: ROOM_AB,
      message: 'hello',
      senderName: 'SpoofedBob',
    });
    const receivedMsg = await msgPromise;
    expect(receivedMsg.sender).toBe('userA');
    expect(receivedMsg.senderName).toBe('RealAlice');
    expect(receivedMsg.message).toBe('hello');

    const reactPromise = new Promise((resolve) => {
      clientB.once('receive_cinema_reaction', resolve);
    });
    namedClient.emit('send_cinema_reaction', {
      roomId: ROOM_AB,
      emoji: '🔥',
      senderName: 'SpoofedBob',
    });
    const receivedReact = await reactPromise;
    expect(receivedReact.senderName).toBe('RealAlice');
    expect(receivedReact.emoji).toBe('🔥');

    namedClient.disconnect();
  });

  it('rate-limits send_cinema_message and send_cinema_reaction per socket without disconnecting', async () => {
    const rateClient = await connectClient(port, 'userA', 'RateTester');
    rateClient.emit('join_chat', ROOM_AB);
    await new Promise((r) => setTimeout(r, 80));

    const received = [];
    const onMsg = (d) => received.push(['msg', d]);
    const onReact = (d) => received.push(['react', d]);
    clientB.on('receive_cinema_message', onMsg);
    clientB.on('receive_cinema_reaction', onReact);

    for (let i = 0; i < 15; i += 1) {
      rateClient.emit('send_cinema_message', { roomId: ROOM_AB, message: `m-${i}`, senderName: 'Spoof' });
    }
    for (let i = 0; i < 10; i += 1) {
      rateClient.emit('send_cinema_reaction', { roomId: ROOM_AB, emoji: '❤️', senderName: 'Spoof' });
    }

    await new Promise((r) => setTimeout(r, 200));

    clientB.off('receive_cinema_message', onMsg);
    clientB.off('receive_cinema_reaction', onReact);

    expect(received.length).toBe(20);
    expect(rateClient.connected).toBe(true);
    rateClient.disconnect();
  });
});
