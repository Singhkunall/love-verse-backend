import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const UniversePin = require('../models/UniversePin');
const universeRoutes = require('../routes/universe');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', universeRoutes);
  return app;
}

describe('universeRoutes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /:roomId', () => {
    it('returns pins sorted by createdAt descending for a room member', async () => {
      const pins = [
        { _id: 'p2', roomId: 'userA_userB', title: 'Paris', lat: 48.85, lng: 2.35 },
        { _id: 'p1', roomId: 'userA_userB', title: 'Tokyo', lat: 35.67, lng: 139.65 },
      ];
      const sortMock = vi.fn().mockResolvedValue(pins);
      const findSpy = vi.spyOn(UniversePin, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 });
      expect(res.body).toEqual(pins);
    });

    it('returns 500 with error message on database failure', async () => {
      const dbErr = Object.assign(new Error('Universe DB error'), {
        name: 'MongoServerError',
        stack: 'secret-stack',
      });
      const sortMock = vi.fn().mockRejectedValue(dbErr);
      vi.spyOn(UniversePin, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Universe DB error' });
      expect(res.body.stack).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room lists pins', async () => {
      const sortMock = vi.fn().mockResolvedValue([
        { _id: 'p1', roomId: 'userA_userB', title: 'Private Pin' },
      ]);
      vi.spyOn(UniversePin, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('outsiderUser')).get('/userA_userB');

      expect(res.status).toBe(403);
    });
  });

  describe('POST /add', () => {
    it('creates a universe pin with 201 for a room member', async () => {
      const payload = {
        roomId: 'userA_userB',
        title: 'First Date',
        lat: 28.61,
        lng: 77.2,
      };
      const created = { _id: 'p1', ...payload };
      const createSpy = vi.spyOn(UniversePin, 'create').mockResolvedValue(created);

      const res = await request(createTestApp('userA'))
        .post('/add')
        .send(payload);

      expect(res.status).toBe(201);
      expect(createSpy).toHaveBeenCalledWith(payload);
      expect(res.body).toEqual(created);
    });

    it('returns 500 with error message when creation or validation fails', async () => {
      vi.spyOn(UniversePin, 'create').mockRejectedValue(
        new Error('Validation failed')
      );

      const res = await request(createTestApp('userA'))
        .post('/add')
        .send({ roomId: 'userA_userB' });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Validation failed' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room creates a pin', async () => {
      const payload = {
        roomId: 'userA_userB',
        title: 'Hijacked Pin',
        lat: 0,
        lng: 0,
      };
      vi.spyOn(UniversePin, 'create').mockResolvedValue({ _id: 'p2', ...payload });

      const res = await request(createTestApp('outsiderUser'))
        .post('/add')
        .send(payload);

      expect(res.status).toBe(403);
    });
  });

  describe('DELETE /:id', () => {
    it('deletes a pin and returns "Pin deleted"', async () => {
      const deleteSpy = vi
        .spyOn(UniversePin, 'findByIdAndDelete')
        .mockResolvedValue({ _id: 'p1', roomId: 'userA_userB' });

      const res = await request(createTestApp('userA')).delete('/p1');

      expect(res.status).toBe(200);
      expect(deleteSpy).toHaveBeenCalledWith('p1');
      expect(res.body).toEqual({ message: 'Pin deleted' });
    });

    it('returns 500 with error message on database failure', async () => {
      vi.spyOn(UniversePin, 'findByIdAndDelete').mockRejectedValue(
        new Error('Delete failed')
      );

      const res = await request(createTestApp('userA')).delete('/p1');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Delete failed' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user deletes a pin owned by another room', async () => {
      vi.spyOn(UniversePin, 'findByIdAndDelete').mockResolvedValue({
        _id: 'p1',
        roomId: 'userA_userB',
      });

      const res = await request(createTestApp('outsiderUser')).delete('/p1');

      expect(res.status).toBe(403);
    });
  });
});
