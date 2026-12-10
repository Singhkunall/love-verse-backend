import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const { RtcTokenBuilder } = require('agora-token');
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

  // Test 4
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

  // Test 5
  it('returns signed token and treats non-numeric uid as 0 when certificate is set', async () => {
    process.env.AGORA_APP_CERTIFICATE = 'test-cert-secret';
    const buildSpy = vi
      .spyOn(RtcTokenBuilder, 'buildTokenWithUid')
      .mockReturnValue('mocked-agora-token');

    const app = createTestApp('userA');
    const res = await request(app)
      .post('/token')
      .send({ channelName: 'watch_voice_userA_userB', uid: 'not-a-number' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.token).toBe('mocked-agora-token');
    expect(typeof res.body.appId).toBe('string');
    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(buildSpy.mock.calls[0][3]).toBe(0);
  });
});
