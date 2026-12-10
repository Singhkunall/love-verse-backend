import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { io as Client } from 'socket.io-client';
import serverMod from '../server';

const { server, io } = serverMod;
const ROOM_AB = 'userA_userB';
const ROOM_OTHER = 'outsider_other';

function makeToken(id) {
  const secret = process.env.JWT_SECRET || 'merapyarsabsepyara123';
  return jwt.sign({ id }, secret, { expiresIn: '1h' });
}

function connectClient(port, userId) {
  return new Promise((resolve, reject) => {
    const client = Client(`http://127.0.0.1:${port}`, {
      auth: { token: makeToken(userId) },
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
});
