import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const User = require('../models/User');
const Message = require('../models/Message');
const Memory = require('../models/Memory');
const adminRoutes = require('../routes/adminRoutes');

function createTestApp(userId = 'admin-user-1') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', adminRoutes);
  return app;
}

function mockAuthUser(userDoc) {
  const selectMock = vi.fn().mockResolvedValue(userDoc);
  vi.spyOn(User, 'findById').mockReturnValue({ select: selectMock });
  return selectMock;
}

function mockStatsQueries({
  totalUsers = 10,
  linkedUsers = 6,
  proUsers = 2,
  totalMessages = 100,
  totalMemories = 25,
  recentUsers = [],
} = {}) {
  vi.spyOn(User, 'countDocuments')
    .mockResolvedValueOnce(totalUsers)
    .mockResolvedValueOnce(linkedUsers)
    .mockResolvedValueOnce(proUsers);
  vi.spyOn(Message, 'countDocuments').mockResolvedValue(totalMessages);
  vi.spyOn(Memory, 'countDocuments').mockResolvedValue(totalMemories);

  const selectMock = vi.fn().mockResolvedValue(recentUsers);
  const limitMock = vi.fn().mockReturnValue({ select: selectMock });
  const sortMock = vi.fn().mockReturnValue({ limit: limitMock });
  const findSpy = vi.spyOn(User, 'find').mockReturnValue({ sort: sortMock });

  return { findSpy, sortMock, limitMock, selectMock };
}

describe('adminRoutes', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.ADMIN_EMAILS;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('requireAdmin', () => {
    it('returns 401 when the user is not found', async () => {
      mockAuthUser(null);

      const res = await request(createTestApp('missing-id')).get('/stats');

      expect(res.status).toBe(401);
      expect(res.body).toEqual({ message: 'Unauthorized' });
    });

    it('returns 403 when user is neither role "admin" nor in ADMIN_EMAILS', async () => {
      process.env.ADMIN_EMAILS = 'boss@example.com';
      mockAuthUser({ _id: 'u1', email: 'regular@example.com', role: 'user' });

      const res = await request(createTestApp('u1')).get('/stats');

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/Forbidden: Admin access required/);
    });

    it('returns 403 when ADMIN_EMAILS is unset or empty and user is not role "admin"', async () => {
      mockAuthUser({ _id: 'u1', email: 'anyone@example.com', role: 'user' });
      const resUnset = await request(createTestApp('u1')).get('/stats');
      expect(resUnset.status).toBe(403);

      process.env.ADMIN_EMAILS = '   ,  ';
      mockAuthUser({ _id: 'u1', email: '', role: 'user' });
      const resEmpty = await request(createTestApp('u1')).get('/stats');
      expect(resEmpty.status).toBe(403);
    });

    it('allows access when user has role "admin" even if ADMIN_EMAILS is empty', async () => {
      mockAuthUser({ _id: 'admin1', email: 'admin@example.com', role: 'admin' });
      mockStatsQueries();

      const res = await request(createTestApp('admin1')).get('/stats');

      expect(res.status).toBe(200);
    });

    it('allows access for an ADMIN_EMAILS match case-insensitively and with spaces around entries', async () => {
      process.env.ADMIN_EMAILS = ' first@example.com , Admin.User@Example.COM ';
      mockAuthUser({ _id: 'u2', email: 'admin.user@example.com', role: 'user' });
      mockStatsQueries();

      const res = await request(createTestApp('u2')).get('/stats');

      expect(res.status).toBe(200);
    });

    it('returns 500 with a safe error message (no stack trace) when User.findById fails', async () => {
      const selectMock = vi.fn().mockRejectedValue(new Error('Database lookup failed'));
      vi.spyOn(User, 'findById').mockReturnValue({ select: selectMock });

      const res = await request(createTestApp('u1')).get('/stats');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Database lookup failed' });
      expect(res.body.stack).toBeUndefined();
    });
  });

  describe('GET /stats', () => {
    it('returns totalUsers, linkedCouples, proUsers, totalMessages, totalMemories, and recentUsers from model results', async () => {
      mockAuthUser({ _id: 'admin1', email: 'admin@example.com', role: 'admin' });
      const recent = [
        {
          _id: 'u10',
          name: 'Test User',
          email: 'test@example.com',
          isPremium: true,
          premiumPlan: 'yearly',
          partnerId: 'u11',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ];
      mockStatsQueries({
        totalUsers: 42,
        linkedUsers: 20,
        proUsers: 7,
        totalMessages: 500,
        totalMemories: 88,
        recentUsers: recent,
      });

      const res = await request(createTestApp('admin1')).get('/stats');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        totalUsers: 42,
        linkedCouples: 10,
        proUsers: 7,
        totalMessages: 500,
        totalMemories: 88,
        recentUsers: recent,
      });
    });

    it('queries User.find with descending createdAt sort, limit 15, and safe field projection', async () => {
      mockAuthUser({ _id: 'admin1', email: 'admin@example.com', role: 'admin' });
      const { findSpy, sortMock, limitMock, selectMock } = mockStatsQueries();

      const res = await request(createTestApp('admin1')).get('/stats');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith();
      expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 });
      expect(limitMock).toHaveBeenCalledWith(15);
      expect(selectMock).toHaveBeenCalledWith('name email isPremium premiumPlan partnerId createdAt');
    });

    it('does not include password, fcmToken, OTP, or reset fields in recentUsers', async () => {
      mockAuthUser({ _id: 'admin1', email: 'admin@example.com', role: 'admin' });
      const safeRecentUser = {
        _id: 'u10',
        name: 'Safe User',
        email: 'safe@example.com',
        isPremium: false,
        premiumPlan: null,
        partnerId: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      const { selectMock } = mockStatsQueries({ recentUsers: [safeRecentUser] });

      const res = await request(createTestApp('admin1')).get('/stats');

      expect(res.status).toBe(200);
      const selectedFields = selectMock.mock.calls[0][0].split(/\s+/);
      expect(selectedFields).toEqual(['name', 'email', 'isPremium', 'premiumPlan', 'partnerId', 'createdAt']);
      expect(selectedFields).not.toContain('password');
      expect(selectedFields).not.toContain('fcmToken');
      expect(selectedFields).not.toContain('resetPasswordOtp');
      expect(selectedFields).not.toContain('resetPasswordExpires');

      const returnedKeys = Object.keys(res.body.recentUsers[0]);
      expect(returnedKeys).not.toContain('password');
      expect(returnedKeys).not.toContain('fcmToken');
      expect(returnedKeys).not.toContain('resetPasswordOtp');
    });

    it('floors odd linkedUsers count when computing linkedCouples', async () => {
      mockAuthUser({ _id: 'admin1', email: 'admin@example.com', role: 'admin' });
      mockStatsQueries({ linkedUsers: 5 });

      const res = await request(createTestApp('admin1')).get('/stats');

      expect(res.status).toBe(200);
      expect(res.body.linkedCouples).toBe(2);
    });

    it('returns 500 with a safe error message (no stack trace or raw error object) when a stats query fails', async () => {
      mockAuthUser({ _id: 'admin1', email: 'admin@example.com', role: 'admin' });
      vi.spyOn(User, 'countDocuments').mockRejectedValue(new Error('Stats query failed'));

      const res = await request(createTestApp('admin1')).get('/stats');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Stats query failed' });
      expect(res.body.stack).toBeUndefined();
    });
  });
});
