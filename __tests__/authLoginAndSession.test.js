import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const axios = require('axios');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-auth-login-secret';
  return process.env.JWT_SECRET;
});

const authRoutes = require('../routes/authRoutes');

function createAuthApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  return app;
}

describe('authRoutes & authController (login, session, route auth guards)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv, JWT_SECRET: TEST_SECRET };
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('returns 401 when neither Google token nor email/password is provided', async () => {
    const res = await request(createAuthApp()).post('/api/auth/google-login').send({});

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/sign in with Google/i);
  });

  it('returns 401 when Google idToken verification fails', async () => {
    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockRejectedValue(
      new Error('Invalid Google ID token')
    );

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ credential: 'bad-id-token' });

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/Authentication failed/);
  });

  it('creates a new user on valid Google idToken and returns safe fields plus a 30d JWT', async () => {
    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        email: 'NewUser@Example.com',
        name: 'New User',
        picture: 'https://example.com/pic.png',
      }),
    });
    vi.spyOn(User, 'findOne').mockResolvedValue(null);
    const createSpy = vi.spyOn(User, 'create').mockResolvedValue({
      _id: 'user-google-1',
      name: 'New User',
      email: 'newuser@example.com',
      avatar: 'https://example.com/pic.png',
      role: 'partner1',
      partnerId: null,
      anniversaryDate: null,
      mood: null,
      isPremium: false,
      premiumPlan: null,
      premiumExpiresAt: null,
    });

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ credential: 'valid-id-token' });

    expect(res.status).toBe(200);
    expect(createSpy).toHaveBeenCalledWith({
      name: 'New User',
      email: 'newuser@example.com',
      avatar: 'https://example.com/pic.png',
      role: 'partner1',
    });

    const decoded = jwt.verify(res.body.token, TEST_SECRET);
    expect(decoded.id).toBe('user-google-1');
    expect(decoded.exp - decoded.iat).toBe(30 * 24 * 60 * 60);
  });

  it('logs in an existing user via Google accessToken without creating a duplicate', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({
      data: {
        email: 'existing@example.com',
        name: 'Existing User',
        picture: 'https://example.com/existing.png',
      },
    });
    vi.spyOn(User, 'findOne').mockResolvedValue({
      _id: 'user-existing-1',
      name: 'Existing User',
      email: 'existing@example.com',
      avatar: 'https://example.com/existing.png',
      role: 'partner1',
      partnerId: 'partner-2',
      anniversaryDate: null,
      mood: 'happy',
      isPremium: true,
      premiumPlan: 'yearly',
      premiumExpiresAt: '2027-01-01T00:00:00.000Z',
    });
    const createSpy = vi.spyOn(User, 'create');

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ accessToken: 'valid-access-token' });

    expect(res.status).toBe(200);
    expect(createSpy).not.toHaveBeenCalled();
    expect(res.body._id).toBe('user-existing-1');
    expect(res.body.isPremium).toBe(true);
    expect(jwt.verify(res.body.token, TEST_SECRET).id).toBe('user-existing-1');
  });

  it('returns 401 when Google accessToken userinfo has no email', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: { name: 'No Email' } });

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ accessToken: 'token-without-email' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: 'Could not verify Google account.' });
  });

  it('rejects invalid email format or short password (< 6 chars) on signup with 400', async () => {
    const badEmailRes = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'not-an-email', password: 'password123' });

    expect(badEmailRes.status).toBe(400);
    expect(badEmailRes.body.message).toMatch(/valid email/i);

    const shortPwRes = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'user@example.com', password: '123' });

    expect(shortPwRes.status).toBe(400);
    expect(shortPwRes.body.message).toMatch(/at least 6 characters/i);
  });

  it('creates a new email/password user with hashed password and returns 200', async () => {
    vi.spyOn(User, 'findOne').mockResolvedValue(null);
    const hashSpy = vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-pw');
    const createSpy = vi.spyOn(User, 'create').mockResolvedValue({
      _id: 'user-pw-1',
      name: 'alice',
      email: 'alice@example.com',
      avatar: undefined,
      role: 'partner1',
      partnerId: null,
      anniversaryDate: null,
      mood: null,
      isPremium: false,
      premiumPlan: null,
      premiumExpiresAt: null,
    });

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'Alice@Example.com', password: 'secretPassword' });

    expect(res.status).toBe(200);
    expect(hashSpy).toHaveBeenCalledWith('secretPassword', 10);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'alice@example.com',
        password: 'hashed-pw',
        role: 'partner1',
      })
    );
  });

  it('returns 401 on wrong password or Google-only account signing in with password', async () => {
    vi.spyOn(User, 'findOne').mockResolvedValueOnce({
      _id: 'google-only-1',
      email: 'g@example.com',
      password: null,
    });

    const googleOnlyRes = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'g@example.com', password: 'secretPassword', mode: 'signin' });

    expect(googleOnlyRes.status).toBe(401);
    expect(googleOnlyRes.body.message).toMatch(/Google Sign-In/i);

    vi.spyOn(User, 'findOne').mockResolvedValueOnce({
      _id: 'pw-user-1',
      email: 'pw@example.com',
      password: 'hashed-password',
    });
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(false);

    const wrongPwRes = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'pw@example.com', password: 'wrongPassword', mode: 'signin' });

    expect(wrongPwRes.status).toBe(401);
    expect(wrongPwRes.body.message).toMatch(/Incorrect email or password/i);
  });

  it('logs in existing email/password user and never exposes password, OTP, or fcmToken in response', async () => {
    vi.spyOn(User, 'findOne').mockResolvedValue({
      _id: 'pw-user-2',
      name: 'Bob',
      email: 'bob@example.com',
      password: 'secret-bcrypt-hash',
      fcmToken: 'secret-fcm-token',
      resetOtpHash: 'secret-otp-hash',
      resetOtpExpires: new Date(),
      avatar: 'https://example.com/bob.png',
      role: 'partner1',
      partnerId: null,
      anniversaryDate: null,
      mood: 'chill',
      isPremium: false,
      premiumPlan: null,
      premiumExpiresAt: null,
    });
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'bob@example.com', password: 'correctPassword', mode: 'signin' });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      '_id',
      'anniversaryDate',
      'avatar',
      'email',
      'isPremium',
      'mood',
      'name',
      'partnerId',
      'premiumExpiresAt',
      'premiumPlan',
      'role',
      'token',
    ]);
    expect(res.body.password).toBeUndefined();
    expect(res.body.fcmToken).toBeUndefined();
    expect(res.body.resetOtpHash).toBeUndefined();
    expect(res.body.resetOtpExpires).toBeUndefined();
  });

  it('returns 429 after exceeding 25 requests per minute on /google-login and resets after 60s', async () => {
    vi.useFakeTimers({ now: Date.now() + 120000 });
    const app = createAuthApp();

    for (let i = 0; i < 25; i += 1) {
      const okRes = await request(app).post('/api/auth/google-login').send({});
      expect(okRes.status).toBe(401);
    }

    const blockedRes = await request(app).post('/api/auth/google-login').send({});
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.message).toMatch(/Too many requests/i);

    vi.advanceTimersByTime(60001);

    const afterResetRes = await request(app).post('/api/auth/google-login').send({});
    expect(afterResetRes.status).toBe(401);
  });

  it('returns 401 without a token for every protected route in authRoutes', async () => {
    const app = createAuthApp();
    const protectedRoutes = [
      ['post', '/api/auth/set-password'],
      ['delete', '/api/auth/delete-account'],
      ['post', '/api/auth/connect'],
      ['post', '/api/auth/unlink'],
      ['post', '/api/auth/save-push-token'],
      ['post', '/api/auth/update-anniversary'],
      ['post', '/api/auth/update-mood'],
      ['get', '/api/auth/profile/user1'],
      ['post', '/api/auth/add-memory'],
      ['get', '/api/auth/get-memories'],
      ['delete', '/api/auth/delete-memory/mem1'],
      ['get', '/api/auth/chat/history/u1_u2'],
      ['post', '/api/auth/send-nudge'],
      ['get', '/api/auth/check-nudges/user1'],
      ['post', '/api/auth/update-avatar'],
      ['post', '/api/auth/upload-media'],
      ['post', '/api/auth/widget/upload-snap'],
      ['post', '/api/auth/update-battery'],
    ];

    for (const [method, path] of protectedRoutes) {
      const res = await request(app)[method](path);
      expect(res.status, `${method.toUpperCase()} ${path} should require auth`).toBe(401);
    }
  });

  it('returns 401 when an expired JWT is sent to a protected route', async () => {
    const expired = jwt.sign({ id: 'user-1' }, TEST_SECRET, { expiresIn: -10 });

    const res = await request(createAuthApp())
      .get('/api/auth/profile/user-1')
      .set('Authorization', `Bearer ${expired}`);

    expect(res.status).toBe(401);
  });

  it('characterizes that server always issues 30d JWT regardless of remember flag in body', async () => {
    vi.spyOn(User, 'findOne').mockResolvedValue({
      _id: 'pw-user-3',
      name: 'Rem',
      email: 'rem@example.com',
      password: 'hash',
      role: 'partner1',
    });
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);

    const res = await request(createAuthApp())
      .post('/api/auth/google-login')
      .send({ email: 'rem@example.com', password: 'password123', mode: 'signin', remember: false });

    expect(res.status).toBe(200);
    const decoded = jwt.verify(res.body.token, TEST_SECRET);
    expect(decoded.exp - decoded.iat).toBe(30 * 24 * 60 * 60);
  });
});
