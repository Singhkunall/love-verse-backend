import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const axios = require('axios');
const User = require('../models/User');

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-auth-recovery-secret';
  return process.env.JWT_SECRET;
});

const authRoutes = require('../routes/authRoutes');

function createAuthApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  return app;
}

describe('authRoutes & authController (password reset, OTP, rate limiting)', () => {
  const originalEnv = { ...process.env };

  beforeAll(() => {
    vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z').getTime() });
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.advanceTimersByTime(61000);
    process.env = {
      ...originalEnv,
      JWT_SECRET: TEST_SECRET,
      BREVO_API_KEY: 'test-only-brevo-key',
      BREVO_SENDER_EMAIL: 'noreply@example.com',
    };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('POST /api/auth/forgot-password', () => {
    it('returns 400 when email is missing', async () => {
      const res = await request(createAuthApp()).post('/api/auth/forgot-password').send({});

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/enter your email/i);
    });

    it('returns identical 200 response for both unknown and known email when Brevo is configured', async () => {
      vi.spyOn(User, 'findOne').mockResolvedValueOnce(null);
      const unknownRes = await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: 'unknown@example.com' });

      const userDoc = {
        email: 'known@example.com',
        name: 'Known User',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValueOnce(userDoc);
      vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-otp');
      vi.spyOn(axios, 'post').mockResolvedValue({ data: { messageId: 'msg-1' } });

      const knownRes = await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: 'known@example.com' });

      expect(unknownRes.status).toBe(200);
      expect(knownRes.status).toBe(200);
      expect(unknownRes.body).toEqual(knownRes.body);
    });

    it('generates 6-digit OTP, saves bcrypt hash and 15-minute expiry, and calls Brevo email sender once', async () => {
      const userDoc = {
        email: 'alice@example.com',
        name: 'Alice',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      const hashSpy = vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-otp-value');
      const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ data: { messageId: 'msg-2' } });

      const beforeMs = Date.now();
      const res = await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: '  Alice@Example.COM  ' });

      expect(res.status).toBe(200);
      expect(hashSpy).toHaveBeenCalledTimes(1);
      const [plainOtp, rounds] = hashSpy.mock.calls[0];
      expect(plainOtp).toMatch(/^\d{6}$/);
      expect(rounds).toBe(10);

      expect(userDoc.resetOtpHash).toBe('hashed-otp-value');
      expect(userDoc.resetOtpExpires).toBeInstanceOf(Date);
      expect(userDoc.resetOtpExpires.getTime()).toBe(beforeMs + 15 * 60 * 1000);
      expect(userDoc.save).toHaveBeenCalledTimes(1);

      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(postSpy.mock.calls[0][0]).toBe('https://api.brevo.com/v3/smtp/email');
      expect(postSpy.mock.calls[0][1].to).toEqual([{ email: 'alice@example.com', name: 'Alice' }]);
      expect(postSpy.mock.calls[0][1].htmlContent).toContain(plainOtp);
    });

    it('never returns the OTP or reset code in the response body', async () => {
      const userDoc = {
        email: 'alice@example.com',
        name: 'Alice',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      const hashSpy = vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-otp');
      vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });

      const res = await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: 'alice@example.com' });

      const generatedOtp = hashSpy.mock.calls[0][0];
      expect(JSON.stringify(res.body)).not.toContain(generatedOtp);
      expect(res.body.otp).toBeUndefined();
      expect(res.body.resetOtpHash).toBeUndefined();
    });

    it('never logs the email address or OTP to console on success or error', async () => {
      const secretEmail = 'private-user@example.com';
      const userDoc = {
        email: secretEmail,
        name: 'Private',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      const hashSpy = vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-otp');
      vi.spyOn(axios, 'post').mockRejectedValue(new Error('Brevo timeout'));

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: secretEmail });

      const generatedOtp = hashSpy.mock.calls[0][0];
      const allLogs = JSON.stringify([logSpy.mock.calls, warnSpy.mock.calls, errSpy.mock.calls]);
      expect(allLogs).not.toContain(secretEmail);
      expect(allLogs).not.toContain(generatedOtp);
    });

    it('returns 503 when Brevo API call fails', async () => {
      const userDoc = {
        email: 'alice@example.com',
        name: 'Alice',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-otp');
      vi.spyOn(axios, 'post').mockRejectedValue(new Error('SMTP down'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const res = await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: 'alice@example.com' });

      expect(res.status).toBe(503);
      expect(res.body.message).toMatch(/Email delivery is temporarily unavailable/i);
    });

    // known bug: requestPasswordReset returns 503 for known email when BREVO_API_KEY is unset while returning 200 for unknown email, leaking account existence
    it.fails('returns same 200 response for known email as unknown email even when BREVO_API_KEY is unset', async () => {
      delete process.env.BREVO_API_KEY;
      const userDoc = {
        email: 'known@example.com',
        name: 'Known',
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      vi.spyOn(bcrypt, 'hash').mockResolvedValue('hashed-otp');

      const res = await request(createAuthApp())
        .post('/api/auth/forgot-password')
        .send({ email: 'known@example.com' });

      expect(res.status).toBe(200);
    });
  });

  describe('POST /api/auth/reset-password', () => {
    it('returns 400 when email, otp, or newPassword is missing or password is under 6 characters', async () => {
      const missingRes = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'a@example.com', otp: '123456' });
      expect(missingRes.status).toBe(400);

      const shortRes = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'a@example.com', otp: '123456', newPassword: '123' });
      expect(shortRes.status).toBe(400);
      expect(shortRes.body.message).toMatch(/at least 6 characters/i);
    });

    it('returns 400 on wrong OTP without updating password', async () => {
      const userDoc = {
        email: 'alice@example.com',
        password: 'old-password-hash',
        resetOtpHash: 'stored-otp-hash',
        resetOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
        save: vi.fn(),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      vi.spyOn(bcrypt, 'compare').mockResolvedValue(false);

      const res = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'alice@example.com', otp: '000000', newPassword: 'newPassword123' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Invalid or expired/i);
      expect(userDoc.password).toBe('old-password-hash');
      expect(userDoc.save).not.toHaveBeenCalled();
    });

    it('returns 400 on expired OTP (using fake timers past 15 minutes)', async () => {
      const userDoc = {
        email: 'alice@example.com',
        password: 'old-password-hash',
        resetOtpHash: 'stored-otp-hash',
        resetOtpExpires: new Date(Date.now() + 15 * 60 * 1000),
        save: vi.fn(),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);

      vi.advanceTimersByTime(15 * 60 * 1000 + 1);

      const res = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'alice@example.com', otp: '123456', newPassword: 'newPassword123' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Invalid or expired/i);
      expect(userDoc.save).not.toHaveBeenCalled();
    });

    it('hashes newPassword (never stores plain text), clears resetOtpHash and resetOtpExpires, and returns 200', async () => {
      const userDoc = {
        email: 'alice@example.com',
        password: 'old-password-hash',
        resetOtpHash: 'stored-otp-hash',
        resetOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
      const hashSpy = vi.spyOn(bcrypt, 'hash').mockResolvedValue('new-bcrypt-hash');

      const res = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'alice@example.com', otp: '654321', newPassword: 'plainNewPassword' });

      expect(res.status).toBe(200);
      expect(hashSpy).toHaveBeenCalledWith('plainNewPassword', 10);
      expect(userDoc.password).toBe('new-bcrypt-hash');
      expect(userDoc.password).not.toBe('plainNewPassword');
      expect(userDoc.resetOtpHash).toBeNull();
      expect(userDoc.resetOtpExpires).toBeNull();
      expect(userDoc.save).toHaveBeenCalledTimes(1);
    });

    it('prevents reusing an already-used OTP (replay returns 400)', async () => {
      const userDoc = {
        email: 'alice@example.com',
        password: 'old-password-hash',
        resetOtpHash: 'stored-otp-hash',
        resetOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findOne').mockResolvedValue(userDoc);
      vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
      vi.spyOn(bcrypt, 'hash').mockResolvedValue('new-bcrypt-hash');

      const firstRes = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'alice@example.com', otp: '654321', newPassword: 'newPassword123' });
      expect(firstRes.status).toBe(200);

      const replayRes = await request(createAuthApp())
        .post('/api/auth/reset-password')
        .send({ email: 'alice@example.com', otp: '654321', newPassword: 'anotherPassword123' });
      expect(replayRes.status).toBe(400);
      expect(replayRes.body.message).toMatch(/Invalid or expired/i);
    });
  });

  describe('resetRateLimit', () => {
    it('returns 429 after exceeding 10 requests per minute on /forgot-password and resets after 60s', async () => {
      const app = createAuthApp();

      for (let i = 0; i < 10; i += 1) {
        const okRes = await request(app).post('/api/auth/forgot-password').send({});
        expect(okRes.status).toBe(400);
      }

      const blockedRes = await request(app).post('/api/auth/forgot-password').send({});
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.message).toMatch(/Too many requests/i);

      vi.advanceTimersByTime(60001);

      const afterResetRes = await request(app).post('/api/auth/forgot-password').send({});
      expect(afterResetRes.status).toBe(400);
    });
  });
});
