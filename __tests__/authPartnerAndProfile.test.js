import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const serverMod = require('../server');

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-auth-partner-secret';
  return process.env.JWT_SECRET;
});

const authRoutes = require('../routes/authRoutes');

function createAuthApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  return app;
}

function makeAuthHeader(userId = 'user-1') {
  const token = jwt.sign({ id: userId }, TEST_SECRET, { expiresIn: '1h' });
  return `Bearer ${token}`;
}

describe('authRoutes & authController (partner linking and profile)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv, JWT_SECRET: TEST_SECRET };
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('POST /api/auth/connect', () => {
    it('returns 404 when partner email is not found', async () => {
      vi.spyOn(User, 'findOne').mockResolvedValue(null);
      vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user-1', email: 'me@example.com' });

      const res = await request(createAuthApp())
        .post('/api/auth/connect')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ partnerEmail: 'missing@example.com' });

      expect(res.status).toBe(404);
      expect(res.body.message).toMatch(/Partner not found/i);
    });

    it('returns 400 when user tries to connect with their own email', async () => {
      vi.spyOn(User, 'findOne').mockResolvedValue({ _id: 'user-1', email: 'me@example.com' });
      vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user-1', email: 'me@example.com' });

      const res = await request(createAuthApp())
        .post('/api/auth/connect')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ partnerEmail: 'me@example.com' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/cannot connect with yourself/i);
    });

    it('links both unlinked users, emits partner_connected to both, and returns 200', async () => {
      const findOneSpy = vi.spyOn(User, 'findOne').mockResolvedValue({
        _id: 'partner-2',
        email: 'partner@example.com',
        partnerId: null,
      });
      vi.spyOn(User, 'findById').mockResolvedValue({
        _id: 'user-1',
        email: 'me@example.com',
        partnerId: null,
      });
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
      const emitMock = vi.fn();
      const toSpy = vi.spyOn(serverMod.io, 'to').mockReturnValue({ emit: emitMock });

      const res = await request(createAuthApp())
        .post('/api/auth/connect')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ partnerEmail: '  Partner@Example.COM  ' });

      expect(res.status).toBe(200);
      expect(findOneSpy).toHaveBeenCalledWith({ email: 'partner@example.com' });
      expect(updateSpy).toHaveBeenNthCalledWith(1, 'user-1', {
        partnerId: 'partner-2',
        partnerEmail: 'partner@example.com',
      });
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'partner-2', {
        partnerId: 'user-1',
        partnerEmail: 'me@example.com',
      });
      expect(toSpy).toHaveBeenCalledWith('user-1');
      expect(toSpy).toHaveBeenCalledWith('partner-2');
      expect(emitMock).toHaveBeenCalledWith('partner_connected');
      expect(emitMock).toHaveBeenCalledTimes(2);
    });

    // known bug: connectPartner overwrites existing partnerId without rejecting already-linked users
    it.fails('rejects connecting when partner is already linked to someone else', async () => {
      vi.spyOn(User, 'findOne').mockResolvedValue({
        _id: 'partner-2',
        email: 'partner@example.com',
        partnerId: 'someone-else',
      });
      vi.spyOn(User, 'findById').mockResolvedValue({
        _id: 'user-1',
        email: 'me@example.com',
        partnerId: null,
      });
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});

      const res = await request(createAuthApp())
        .post('/api/auth/connect')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ partnerEmail: 'partner@example.com' });

      expect(res.status).toBe(400);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('returns 500 when database lookup fails during connect', async () => {
      vi.spyOn(User, 'findOne').mockRejectedValue(new Error('DB failure'));

      const res = await request(createAuthApp())
        .post('/api/auth/connect')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ partnerEmail: 'partner@example.com' });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'DB failure' });
    });
  });

  describe('POST /api/auth/unlink', () => {
    it('returns 404 when user is not found during unlink', async () => {
      vi.spyOn(User, 'findById').mockResolvedValue(null);

      const res = await request(createAuthApp())
        .post('/api/auth/unlink')
        .set('Authorization', makeAuthHeader('missing-1'));

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'User not found' });
    });

    it('clears partnerId and partnerEmail on both users, emits partner_disconnected to both, and returns 200', async () => {
      vi.spyOn(User, 'findById').mockResolvedValue({
        _id: 'user-1',
        partnerId: 'partner-2',
      });
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
      const emitMock = vi.fn();
      const toSpy = vi.spyOn(serverMod.io, 'to').mockReturnValue({ emit: emitMock });

      const res = await request(createAuthApp())
        .post('/api/auth/unlink')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenNthCalledWith(1, 'user-1', {
        $unset: { partnerId: 1, partnerEmail: 1 },
      });
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'partner-2', {
        $unset: { partnerId: 1, partnerEmail: 1 },
      });
      expect(toSpy).toHaveBeenCalledWith('partner-2');
      expect(toSpy).toHaveBeenCalledWith('user-1');
      expect(emitMock).toHaveBeenCalledWith('partner_disconnected');
      expect(emitMock).toHaveBeenCalledTimes(2);
    });

    it('characterizes that unlinking when user has no partner still unsets own fields and returns 200', async () => {
      vi.spyOn(User, 'findById').mockResolvedValue({
        _id: 'user-1',
        partnerId: null,
      });
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
      const emitMock = vi.fn();
      vi.spyOn(serverMod.io, 'to').mockReturnValue({ emit: emitMock });

      const res = await request(createAuthApp())
        .post('/api/auth/unlink')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenCalledWith('user-1', {
        $unset: { partnerId: 1, partnerEmail: 1 },
      });
      expect(emitMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('GET /api/auth/profile/:id', () => {
    it('returns own profile while excluding password, resetOtpHash, resetOtpExpires, and fcmToken', async () => {
      const safeProfile = {
        _id: 'user-1',
        name: 'Alice',
        email: 'alice@example.com',
        role: 'partner1',
        mood: 'happy',
        partnerId: null,
      };
      const populateMock = vi.fn().mockResolvedValue(safeProfile);
      const selectMock = vi.fn().mockReturnValue({ populate: populateMock });
      vi.spyOn(User, 'findById').mockReturnValue({ select: selectMock });

      const res = await request(createAuthApp())
        .get('/api/auth/profile/user-1')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(200);
      expect(selectMock).toHaveBeenCalledWith('-password -resetOtpHash -resetOtpExpires -fcmToken');
      expect(populateMock).toHaveBeenCalledWith('partnerId', 'name email mood avatar');
      expect(res.body).toEqual(safeProfile);
      expect(res.body.password).toBeUndefined();
      expect(res.body.fcmToken).toBeUndefined();
      expect(res.body.resetOtpHash).toBeUndefined();
    });

    it('allows linked partner to view partner profile', async () => {
      const requesterSelect = vi.fn().mockResolvedValue({ _id: 'user-1', partnerId: 'partner-2' });
      const targetPopulate = vi.fn().mockResolvedValue({ _id: 'partner-2', name: 'Bob' });
      const targetSelect = vi.fn().mockReturnValue({ populate: targetPopulate });

      vi.spyOn(User, 'findById')
        .mockReturnValueOnce({ select: requesterSelect })
        .mockReturnValueOnce({ select: targetSelect });

      const res = await request(createAuthApp())
        .get('/api/auth/profile/partner-2')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ _id: 'partner-2', name: 'Bob' });
    });

    it('returns 403 when requester is neither owner nor linked partner', async () => {
      const requesterSelect = vi.fn().mockResolvedValue({ _id: 'user-1', partnerId: 'partner-2' });
      vi.spyOn(User, 'findById').mockReturnValue({ select: requesterSelect });

      const res = await request(createAuthApp())
        .get('/api/auth/profile/stranger-99')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: 'Forbidden' });
    });

    it('returns 404 when requested own profile user does not exist', async () => {
      const populateMock = vi.fn().mockResolvedValue(null);
      const selectMock = vi.fn().mockReturnValue({ populate: populateMock });
      vi.spyOn(User, 'findById').mockReturnValue({ select: selectMock });

      const res = await request(createAuthApp())
        .get('/api/auth/profile/user-1')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'User not found' });
    });
  });

  describe('Profile updates (update-mood and update-anniversary)', () => {
    it('updates only mood for authenticated user and ignores mass-assignment fields', async () => {
      const updateSpy = vi
        .spyOn(User, 'findByIdAndUpdate')
        .mockResolvedValue({ _id: 'user-1', mood: 'excited' });

      const res = await request(createAuthApp())
        .post('/api/auth/update-mood')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({
          mood: 'excited',
          role: 'admin',
          isPremium: true,
          partnerId: 'hacked',
          password: 'hacked-password',
          fcmToken: 'hacked-token',
        });

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith('user-1', { mood: 'excited' }, { new: true });
      expect(res.body).toEqual({ message: 'Mood updated!', mood: 'excited' });
    });

    it('updates anniversaryDate for both user and linked partner and ignores mass-assignment fields', async () => {
      const updateSpy = vi
        .spyOn(User, 'findByIdAndUpdate')
        .mockResolvedValueOnce({
          _id: 'user-1',
          partnerId: 'partner-2',
          anniversaryDate: '2025-02-14',
        })
        .mockResolvedValueOnce({});

      const res = await request(createAuthApp())
        .post('/api/auth/update-anniversary')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({
          date: '2025-02-14',
          role: 'admin',
          isPremium: true,
          partnerId: 'hacked',
          password: 'hacked-password',
        });

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenNthCalledWith(
        1,
        'user-1',
        { anniversaryDate: '2025-02-14' },
        { new: true }
      );
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'partner-2', {
        anniversaryDate: '2025-02-14',
      });
      expect(res.body).toEqual({
        message: 'Anniversary date saved!',
        anniversaryDate: '2025-02-14',
      });
    });
  });
});
