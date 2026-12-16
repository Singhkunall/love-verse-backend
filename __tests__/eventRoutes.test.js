import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const Event = require('../models/Event');
const eventRoutes = require('../routes/event.routes');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', eventRoutes);
  return app;
}

describe('event.routes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /:roomId', () => {
    it('returns events sorted by date ascending for a room member', async () => {
      const events = [{ _id: 'e1', title: 'Date Night' }, { _id: 'e2', title: 'Anniversary' }];
      const sortMock = vi.fn().mockResolvedValue(events);
      const findSpy = vi.spyOn(Event, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(sortMock).toHaveBeenCalledWith({ date: 1 });
      expect(res.body).toEqual(events);
    });

    it('returns 500 with safe message (no raw error fields) on database failure', async () => {
      const dbErr = Object.assign(new Error('Events DB error'), {
        name: 'MongoServerError',
        errors: { roomId: 'invalid' },
      });
      const sortMock = vi.fn().mockRejectedValue(dbErr);
      vi.spyOn(Event, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Events DB error' });
      expect(res.body.stack).toBeUndefined();
      expect(res.body.errors).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when user is not a member of the room', async () => {
      const sortMock = vi.fn().mockResolvedValue([]);
      vi.spyOn(Event, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('outsider')).get('/userA_userB');

      expect(res.status).toBe(403);
    });
  });

  describe('POST /add', () => {
    it('creates an event with 201 for a room member', async () => {
      const saved = {
        _id: 'e1',
        roomId: 'userA_userB',
        title: 'Movie Night',
        date: '2026-07-01T19:00:00.000Z',
        type: 'date',
      };
      const saveSpy = vi.spyOn(Event.prototype, 'save').mockResolvedValue(saved);

      const res = await request(createTestApp('userA')).post('/add').send({
        roomId: 'userA_userB',
        title: 'Movie Night',
        date: '2026-07-01T19:00:00.000Z',
        type: 'date',
        description: 'Popcorn!',
        addedBy: 'userA',
      });

      expect(res.status).toBe(201);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(res.body).toEqual(saved);
    });

    it('returns 400 when validation or save fails (e.g. missing title)', async () => {
      vi.spyOn(Event.prototype, 'save').mockRejectedValue(new Error('Event validation failed: title is required'));

      const res = await request(createTestApp('userA')).post('/add').send({
        roomId: 'userA_userB',
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Event validation failed: title is required' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when user is not a member of data.roomId', async () => {
      const saveSpy = vi.spyOn(Event.prototype, 'save').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).post('/add').send({
        roomId: 'userA_userB',
        title: 'Intruder Event',
        date: '2026-07-01T19:00:00.000Z',
      });

      expect(res.status).toBe(403);
      expect(saveSpy).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /:id', () => {
    it('deletes event owned by the user room and returns 200', async () => {
      const delSpy = vi.spyOn(Event, 'findByIdAndDelete').mockResolvedValue({ _id: 'e1' });

      const res = await request(createTestApp('userA')).delete('/e1');

      expect(res.status).toBe(200);
      expect(delSpy).toHaveBeenCalledWith('e1');
      expect(res.body).toEqual({ message: 'Event deleted' });
    });

    it('returns 500 with safe message on database failure', async () => {
      vi.spyOn(Event, 'findByIdAndDelete').mockRejectedValue(new Error('Delete event failed'));

      const res = await request(createTestApp('userA')).delete('/e1');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Delete event failed' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when deleting an event owned by another room', async () => {
      vi.spyOn(Event, 'findById').mockResolvedValue({ _id: 'e1', roomId: 'other1_other2' });
      const delSpy = vi.spyOn(Event, 'findByIdAndDelete').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).delete('/e1');

      expect(res.status).toBe(403);
      expect(delSpy).not.toHaveBeenCalled();
    });
  });
});
