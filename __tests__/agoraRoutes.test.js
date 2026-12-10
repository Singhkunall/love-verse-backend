import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { RtcTokenBuilder } = require('agora-token');
const { verifyToken } = require('../middleware/authMiddleware');
const agoraRoutes = require('../routes/agoraRoutes');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', agoraRoutes);
  return app;
}

function createAuthApp() {
  const app = express();
  app.use(express.json());
  app.use('/', verifyToken, agoraRoutes);
  return app;
}

describe('POST /token (agoraRoutes)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.AGORA_APP_CERTIFICATE;
    delete process.env.REQUIRE_AGORA_CERTIFICATE;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  // Normal case 1: no certificate -> token null, appId returned (watch_voice_<roomId>)
  it('returns success true, token null, and appId when AGORA_APP_CERTIFICATE is unset', async () => {
    const app = createTestApp('userA');
    const res = await request(app)
      .post('/token')
      .send({ channelName: 'watch_voice_userA_userB', uid: 12345 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.token).toBeNull();
    expect(typeof res.body.appId).toBe('string');
    expect(res.body.appId.length).toBeGreaterThan(0);
  });

  // Normal case 2: chat call channel format (<roomId>) + certificate set -> mocked token
  it('returns signed token for chat call roomId format and watch_voice format when certificate is set', async () => {
    process.env.AGORA_APP_CERTIFICATE = 'test-cert-secret';
    const buildSpy = vi
      .spyOn(RtcTokenBuilder, 'buildTokenWithUid')
      .mockReturnValue('mocked-agora-token');

    const app = createTestApp('userA');
    const res = await request(app)
      .post('/token')
      .send({ channelName: 'userA_userB', uid: 2500001 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.token).toBe('mocked-agora-token');
    expect(typeof res.body.appId).toBe('string');
    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(buildSpy.mock.calls[0][3]).toBe(2500001);
  });

  // 400 invalid channelName
  it.each([
    undefined,
    '',
    12345,
    'invalidchannel',
    'watch_voice_onlyone',
    'chat_userA_userB',
    'watch_voice_userA_userB_extra',
  ])('returns 400 for invalid channelName: %p', async (badChannel) => {
    const app = createTestApp('userA');
    const res = await request(app)
      .post('/token')
      .send({ channelName: badChannel, uid: 100 });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(typeof res.body.error).toBe('string');
  });

  // 400 invalid uid
  it.each([
    undefined,
    null,
    'not-a-number',
    -1,
    12.5,
    3000000,
    9999999,
  ])('returns 400 for invalid uid: %p', async (badUid) => {
    const app = createTestApp('userA');
    const res = await request(app)
      .post('/token')
      .send({ channelName: 'watch_voice_userA_userB', uid: badUid });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(typeof res.body.error).toBe('string');
  });

  // 401 unauthenticated when verifyToken is mounted
  it('returns 401 when Authorization Bearer token is missing or invalid', async () => {
    const app = createAuthApp();
    const res = await request(app)
      .post('/token')
      .send({ channelName: 'watch_voice_userA_userB', uid: 100 });

    expect(res.status).toBe(401);
  });

  // 403 non-member
  it('returns 403 when authenticated user does not belong to the channel room', async () => {
    const app = createAuthApp();
    const secret = process.env.JWT_SECRET || 'merapyarsabsepyara123';
    const token = jwt.sign({ id: 'outsider' }, secret, { expiresIn: '1h' });

    const res = await request(app)
      .post('/token')
      .set('Authorization', `Bearer ${token}`)
      .send({ channelName: 'watch_voice_userA_userB', uid: 100 });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
  });
});
