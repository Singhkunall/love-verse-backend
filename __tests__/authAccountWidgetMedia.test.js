import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const cloudinary = require('cloudinary').v2;
const User = require('../models/User');
const Memory = require('../models/Memory');
const Nudge = require('../models/Nudge');

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-auth-widget-secret';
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

describe('authRoutes & authController (account deletion, push token, widget, battery, nudge, media)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv, JWT_SECRET: TEST_SECRET };
    sendPushMock.mockReset();
    sendPushMock.mockResolvedValue('ok');
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('DELETE /api/auth/delete-account', () => {
    it('returns 404 when user to delete is not found', async () => {
      vi.spyOn(User, 'findById').mockResolvedValue(null);

      const res = await request(createAuthApp())
        .delete('/api/auth/delete-account')
        .set('Authorization', makeAuthHeader('missing-user'));

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'User not found' });
    });

    it('deletes user memories, unlinks partner, and deletes only the authenticated user', async () => {
      vi.spyOn(User, 'findById').mockResolvedValue({
        _id: 'user-1',
        partnerId: 'partner-2',
      });
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
      const delMemoriesSpy = vi.spyOn(Memory, 'deleteMany').mockResolvedValue({ deletedCount: 3 });
      const delUserSpy = vi.spyOn(User, 'findByIdAndDelete').mockResolvedValue({});

      const res = await request(createAuthApp())
        .delete('/api/auth/delete-account')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ userId: 'victim-999' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(updateSpy).toHaveBeenCalledWith('partner-2', {
        partnerId: null,
        partnerEmail: null,
      });
      expect(delMemoriesSpy).toHaveBeenCalledWith({ userId: 'user-1' });
      expect(delUserSpy).toHaveBeenCalledWith('user-1');
    });
  });

  describe('POST /api/auth/save-push-token', () => {
    it('returns 400 when token is missing', async () => {
      const res = await request(createAuthApp())
        .post('/api/auth/save-push-token')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({});

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Missing token' });
    });

    it('stores fcmToken for the logged-in user only (ignores body userId)', async () => {
      const updateSpy = vi
        .spyOn(User, 'findByIdAndUpdate')
        .mockResolvedValue({ _id: 'user-1', fcmToken: 'fcm-123' });

      const res = await request(createAuthApp())
        .post('/api/auth/save-push-token')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ userId: 'other-user', token: 'fcm-123' });

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith(
        'user-1',
        { fcmToken: 'fcm-123' },
        { new: true }
      );
      expect(res.body).toEqual({ success: true, message: 'Push token registered successfully' });
    });
  });

  describe('Widget APIs', () => {
    it('widget/upload-snap returns 400 when photo is missing', async () => {
      const res = await request(createAuthApp())
        .post('/api/auth/widget/upload-snap')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ caption: 'Missing photo' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, message: 'photo is required' });
    });

    it('widget/upload-snap updates widgetPhoto, computes daysTogether, and sends push to partner', async () => {
      vi.spyOn(cloudinary.uploader, 'upload').mockResolvedValue({
        secure_url: 'https://cdn.example.com/snap.jpg',
      });
      vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({
        _id: 'user-1',
        name: 'Alice',
        partnerId: 'partner-2',
        anniversaryDate: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
        mood: 'Happy',
      });
      vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'partner-2', name: 'Bob' });

      const res = await request(createAuthApp())
        .post('/api/auth/widget/upload-snap')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ photo: 'data:image/png;base64,AAAA', caption: 'Hi Bob' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.photoUrl).toBe('https://cdn.example.com/snap.jpg');
      expect(res.body.daysTogether).toBeGreaterThanOrEqual(10);
      expect(sendPushMock).toHaveBeenCalledWith(
        expect.objectContaining({
          toUserId: 'partner-2',
          data: expect.objectContaining({
            type: 'widget_update',
            photoUrl: 'https://cdn.example.com/snap.jpg',
          }),
        })
      );
    });

    it('widget/heartbeat increments heartbeatsSentToday and sends heartbeat push to partner', async () => {
      const userDoc = {
        _id: 'user-1',
        name: 'Alice',
        partnerId: 'partner-2',
        heartbeatsSentToday: 2,
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(User, 'findById')
        .mockResolvedValueOnce(userDoc)
        .mockResolvedValueOnce({ _id: 'partner-2', name: 'Bob' });

      const res = await request(createAuthApp())
        .post('/api/auth/widget/heartbeat')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ userId: 'user-1' });

      expect(res.status).toBe(200);
      expect(userDoc.heartbeatsSentToday).toBe(3);
      expect(userDoc.save).toHaveBeenCalledTimes(1);
      expect(sendPushMock).toHaveBeenCalledWith(
        expect.objectContaining({
          toUserId: 'partner-2',
          data: expect.objectContaining({ type: 'heartbeat', totalCount: '3' }),
        })
      );
    });

    // known bug: POST /widget/heartbeat has no verifyToken middleware and allows unauthenticated callers to increment any userId heartbeat
    it.fails('widget/heartbeat rejects unauthenticated requests with 401', async () => {
      const res = await request(createAuthApp())
        .post('/api/auth/widget/heartbeat')
        .send({ userId: 'user-1' });

      expect(res.status).toBe(401);
    });

    it('widget/data/:userId returns partner widget data for the owner', async () => {
      const populateMock = vi.fn().mockResolvedValue({
        _id: 'user-1',
        heartbeatsSentToday: 4,
        anniversaryDate: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
        partnerId: {
          name: 'Bob',
          widgetPhoto: 'https://cdn.example.com/bob.jpg',
          widgetCaption: 'Miss you',
          mood: 'Loved',
          batteryLevel: 82,
        },
      });
      vi.spyOn(User, 'findById').mockReturnValue({ populate: populateMock });

      const res = await request(createAuthApp())
        .get('/api/auth/widget/data/user-1')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        partnerName: 'Bob',
        partnerPhoto: 'https://cdn.example.com/bob.jpg',
        caption: 'Miss you',
        mood: 'Loved',
        batteryLevel: 82,
        heartbeatsToday: 4,
      });
    });

    // known bug: GET /widget/data/:userId has no verifyToken or ownership check, exposing partner widget data to anyone with userId
    it.fails('widget/data/:userId rejects unauthenticated requests with 401', async () => {
      const res = await request(createAuthApp()).get('/api/auth/widget/data/user-1');

      expect(res.status).toBe(401);
    });
  });

  describe('Battery and Nudge APIs', () => {
    it('update-battery returns 400 when batteryLevel is missing and syncs number + push when provided', async () => {
      const badRes = await request(createAuthApp())
        .post('/api/auth/update-battery')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({});
      expect(badRes.status).toBe(400);

      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({
        _id: 'user-1',
        partnerId: 'partner-2',
        batteryLevel: 67,
      });

      const okRes = await request(createAuthApp())
        .post('/api/auth/update-battery')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ batteryLevel: 67 });

      expect(okRes.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith('user-1', { batteryLevel: 67 }, { new: true });
      expect(sendPushMock).toHaveBeenCalledWith(
        expect.objectContaining({
          toUserId: 'partner-2',
          data: { type: 'battery_update', batteryLevel: '67' },
        })
      );
    });

    it('check-nudges/:userId returns 403 for another user and returns unread nudges for owner', async () => {
      const forbiddenRes = await request(createAuthApp())
        .get('/api/auth/check-nudges/other-user')
        .set('Authorization', makeAuthHeader('user-1'));
      expect(forbiddenRes.status).toBe(403);

      const nudges = [{ _id: 'n1', senderId: 'partner-2', isRead: false }];
      vi.spyOn(Nudge, 'find').mockResolvedValue(nudges);
      const updateManySpy = vi.spyOn(Nudge, 'updateMany').mockResolvedValue({});

      const okRes = await request(createAuthApp())
        .get('/api/auth/check-nudges/user-1')
        .set('Authorization', makeAuthHeader('user-1'));

      expect(okRes.status).toBe(200);
      expect(okRes.body).toEqual(nudges);
      expect(updateManySpy).toHaveBeenCalledWith({ receiverId: 'user-1' }, { isRead: true });
    });
  });

  describe('Avatar and Media Upload APIs', () => {
    it('update-avatar uploads via cloudinary and updates user avatar with safe projection', async () => {
      const uploadSpy = vi
        .spyOn(cloudinary.uploader, 'upload')
        .mockResolvedValue({ secure_url: 'https://cdn.example.com/avatar.png' });
      const selectMock = vi.fn().mockResolvedValue({
        _id: 'user-1',
        avatar: 'https://cdn.example.com/avatar.png',
      });
      const updateSpy = vi
        .spyOn(User, 'findByIdAndUpdate')
        .mockReturnValue({ select: selectMock });

      const res = await request(createAuthApp())
        .post('/api/auth/update-avatar')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ avatar: 'data:image/png;base64,AAAA' });

      expect(res.status).toBe(200);
      expect(uploadSpy).toHaveBeenCalledWith('data:image/png;base64,AAAA', { folder: 'avatars' });
      expect(updateSpy).toHaveBeenCalledWith(
        'user-1',
        { avatar: 'https://cdn.example.com/avatar.png' },
        { new: true }
      );
      expect(selectMock).toHaveBeenCalledWith('-password -resetOtpHash -resetOtpExpires -fcmToken');
      expect(res.body.url).toBeUndefined();
      expect(res.body.avatar).toBe('https://cdn.example.com/avatar.png');
    });

    it('upload-media uploads video/image via cloudinary and returns 500 when upload fails', async () => {
      const uploadSpy = vi
        .spyOn(cloudinary.uploader, 'upload')
        .mockResolvedValueOnce({ secure_url: 'https://cdn.example.com/clip.mp4' });

      const okRes = await request(createAuthApp())
        .post('/api/auth/upload-media')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ media: 'data:video/mp4;base64,AAAA', resourceType: 'video' });

      expect(okRes.status).toBe(200);
      expect(uploadSpy).toHaveBeenCalledWith('data:video/mp4;base64,AAAA', {
        folder: 'love_verse_chat',
        resource_type: 'video',
      });
      expect(okRes.body).toEqual({ success: true, url: 'https://cdn.example.com/clip.mp4' });

      vi.spyOn(cloudinary.uploader, 'upload').mockRejectedValueOnce(new Error('Cloudinary error'));
      const errRes = await request(createAuthApp())
        .post('/api/auth/upload-media')
        .set('Authorization', makeAuthHeader('user-1'))
        .send({ media: 'bad' });

      expect(errRes.status).toBe(500);
      expect(errRes.body).toEqual({ message: 'Cloudinary error' });
    });
  });
});
