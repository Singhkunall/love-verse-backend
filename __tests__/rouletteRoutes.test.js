import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const cloudinary = require('cloudinary').v2;
const Roulette = require('../models/Roulette');
const { io } = require('../server');
const rouletteRoutes = require('../routes/roulette');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', rouletteRoutes);
  return app;
}

describe('rouletteRoutes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('GET /:roomId', () => {
    it("returns today's roulette task populated with spunBy name for a room member", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T10:00:00.000Z'));

      const doc = {
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Cook dinner together',
        spunBy: { _id: 'userA', name: 'Alice' },
        spunAt: '2026-06-15T08:00:00.000Z',
      };
      const populateMock = vi.fn().mockResolvedValue(doc);
      const findOneSpy = vi
        .spyOn(Roulette, 'findOne')
        .mockReturnValue({ populate: populateMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findOneSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(populateMock).toHaveBeenCalledWith('spunBy', 'name');
      expect(res.body).toEqual(doc);
    });

    it('returns null when no task exists or the last spin was on a previous day', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T10:00:00.000Z'));

      const missingPopulate = vi.fn().mockResolvedValue(null);
      vi.spyOn(Roulette, 'findOne').mockReturnValueOnce({
        populate: missingPopulate,
      });

      const missingRes = await request(createTestApp('userA')).get('/userA_userB');
      expect(missingRes.status).toBe(200);
      expect(missingRes.body).toBeNull();

      const oldDoc = {
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Yesterday task',
        spunAt: '2026-06-14T10:00:00.000Z',
      };
      const oldPopulate = vi.fn().mockResolvedValue(oldDoc);
      vi.spyOn(Roulette, 'findOne').mockReturnValueOnce({
        populate: oldPopulate,
      });

      const oldRes = await request(createTestApp('userA')).get('/userA_userB');
      expect(oldRes.status).toBe(200);
      expect(oldRes.body).toBeNull();
    });

    it('returns 500 with error message on database failure', async () => {
      const dbErr = Object.assign(new Error('Roulette DB error'), {
        name: 'MongoServerError',
        stack: 'secret-stack',
      });
      const populateMock = vi.fn().mockRejectedValue(dbErr);
      vi.spyOn(Roulette, 'findOne').mockReturnValue({ populate: populateMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Roulette DB error' });
      expect(res.body.stack).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room requests the task', async () => {
      const doc = {
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Private task',
        spunAt: new Date().toISOString(),
      };
      const populateMock = vi.fn().mockResolvedValue(doc);
      vi.spyOn(Roulette, 'findOne').mockReturnValue({ populate: populateMock });

      const res = await request(createTestApp('outsiderUser')).get('/userA_userB');

      expect(res.status).toBe(403);
    });
  });

  describe('POST /spin', () => {
    it('upserts the task for the room and returns the populated roulette document', async () => {
      const updated = {
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Watch a movie',
        spunBy: { _id: 'userA', name: 'Alice' },
      };
      const populateMock = vi.fn().mockResolvedValue(updated);
      const updateSpy = vi
        .spyOn(Roulette, 'findOneAndUpdate')
        .mockReturnValue({ populate: populateMock });

      const res = await request(createTestApp('userA'))
        .post('/spin')
        .send({ roomId: 'userA_userB', userId: 'userA', task: 'Watch a movie' });

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith(
        { roomId: 'userA_userB' },
        { lastTask: 'Watch a movie', spunBy: 'userA', spunAt: expect.any(Date) },
        { upsert: true, returnDocument: 'after' }
      );
      expect(populateMock).toHaveBeenCalledWith('spunBy', 'name');
      expect(res.body).toEqual(updated);
    });

    it('returns 500 with error message on database failure', async () => {
      const populateMock = vi.fn().mockRejectedValue(new Error('Spin failed'));
      vi.spyOn(Roulette, 'findOneAndUpdate').mockReturnValue({
        populate: populateMock,
      });

      const res = await request(createTestApp('userA'))
        .post('/spin')
        .send({ roomId: 'userA_userB', userId: 'userA', task: 'Watch a movie' });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Spin failed' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room spins', async () => {
      const populateMock = vi.fn().mockResolvedValue({
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Hijacked task',
      });
      vi.spyOn(Roulette, 'findOneAndUpdate').mockReturnValue({
        populate: populateMock,
      });

      const res = await request(createTestApp('outsiderUser'))
        .post('/spin')
        .send({ roomId: 'userA_userB', userId: 'outsiderUser', task: 'Hijacked task' });

      expect(res.status).toBe(403);
    });
  });

  describe('POST /complete', () => {
    it('marks the active task completed, emits task_completed to the room, and uploads proofImage when provided', async () => {
      const uploadSpy = vi
        .spyOn(cloudinary.uploader, 'upload')
        .mockResolvedValue({ secure_url: 'https://cdn.example.com/proof.jpg' });

      const completedDoc = {
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Cook dinner together',
        isCompleted: true,
        completed: true,
        completedBy: { _id: 'userA', name: 'Alice' },
        xpEarned: 50,
        proofImage: 'https://cdn.example.com/proof.jpg',
      };
      const secondPopulateMock = vi.fn().mockResolvedValue(completedDoc);
      const firstPopulateMock = vi
        .fn()
        .mockReturnValue({ populate: secondPopulateMock });
      const updateSpy = vi
        .spyOn(Roulette, 'findOneAndUpdate')
        .mockReturnValue({ populate: firstPopulateMock });

      const emitMock = vi.fn();
      const ioToSpy = vi.spyOn(io, 'to').mockReturnValue({ emit: emitMock });

      const res = await request(createTestApp('userA'))
        .post('/complete')
        .send({
          roomId: 'userA_userB',
          userId: 'userA',
          proofImage: 'data:image/png;base64,abc',
        });

      expect(res.status).toBe(200);
      expect(uploadSpy).toHaveBeenCalledWith('data:image/png;base64,abc', {
        folder: 'roulette_proofs',
      });
      expect(updateSpy).toHaveBeenCalledWith(
        { roomId: 'userA_userB' },
        {
          isCompleted: true,
          completed: true,
          completedBy: 'userA',
          completedAt: expect.any(Date),
          xpEarned: 50,
          proofImage: 'https://cdn.example.com/proof.jpg',
        },
        { returnDocument: 'after' }
      );
      expect(ioToSpy).toHaveBeenCalledWith('userA_userB');
      expect(emitMock).toHaveBeenCalledWith('task_completed', {
        task: 'Cook dinner together',
        completedBy: 'Alice',
        xp: 50,
        proofImage: 'https://cdn.example.com/proof.jpg',
      });
      expect(res.body).toEqual(completedDoc);
    });

    it('returns 404 when no active roulette task exists for the room', async () => {
      const secondPopulateMock = vi.fn().mockResolvedValue(null);
      const firstPopulateMock = vi
        .fn()
        .mockReturnValue({ populate: secondPopulateMock });
      vi.spyOn(Roulette, 'findOneAndUpdate').mockReturnValue({
        populate: firstPopulateMock,
      });

      const res = await request(createTestApp('userA'))
        .post('/complete')
        .send({ roomId: 'userA_userB', userId: 'userA' });

      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        message: 'No active roulette task found for this room.',
      });
    });

    it('returns 500 with error message on upload or database failure', async () => {
      vi.spyOn(cloudinary.uploader, 'upload').mockRejectedValue(
        new Error('Cloudinary upload failed')
      );

      const res = await request(createTestApp('userA'))
        .post('/complete')
        .send({
          roomId: 'userA_userB',
          userId: 'userA',
          proofImage: 'data:image/png;base64,abc',
        });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Cloudinary upload failed' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room completes the task', async () => {
      const completedDoc = {
        _id: 'r1',
        roomId: 'userA_userB',
        lastTask: 'Cook dinner together',
        completedBy: { _id: 'outsiderUser', name: 'Outsider' },
      };
      const secondPopulateMock = vi.fn().mockResolvedValue(completedDoc);
      const firstPopulateMock = vi
        .fn()
        .mockReturnValue({ populate: secondPopulateMock });
      vi.spyOn(Roulette, 'findOneAndUpdate').mockReturnValue({
        populate: firstPopulateMock,
      });
      vi.spyOn(io, 'to').mockReturnValue({ emit: vi.fn() });

      const res = await request(createTestApp('outsiderUser'))
        .post('/complete')
        .send({ roomId: 'userA_userB', userId: 'outsiderUser' });

      expect(res.status).toBe(403);
    });
  });
});
