import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const Routine = require('../models/Routine');
const routineRoutes = require('../routes/routineRoutes');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', routineRoutes);
  return app;
}

function makeRichDbError() {
  return Object.assign(new Error('Routine DB failure'), {
    name: 'ValidationError',
    kind: 'ObjectId',
    errors: { title: 'required' },
  });
}

describe('routineRoutes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /:roomId', () => {
    it('returns tasks for a room member', async () => {
      const tasks = [{ _id: 'r1', roomId: 'userA_userB', title: 'Morning walk', completed: false }];
      const findSpy = vi.spyOn(Routine, 'find').mockResolvedValue(tasks);

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(res.body).toEqual(tasks);
    });

    // known bug: raw database error object returned to the client
    it.fails('does not return raw database error fields on GET /:roomId failure', async () => {
      vi.spyOn(Routine, 'find').mockRejectedValue(makeRichDbError());

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body.name).toBeUndefined();
      expect(res.body.kind).toBeUndefined();
      expect(res.body.errors).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when user is not a member of the room', async () => {
      vi.spyOn(Routine, 'find').mockResolvedValue([]);

      const res = await request(createTestApp('outsider')).get('/userA_userB');

      expect(res.status).toBe(403);
    });
  });

  describe('POST /add', () => {
    it('creates a routine task with 200 for a room member', async () => {
      const saved = { _id: 'r1', roomId: 'userA_userB', title: 'Drink water', completed: false };
      const saveSpy = vi.spyOn(Routine.prototype, 'save').mockResolvedValue(saved);

      const res = await request(createTestApp('userA')).post('/add').send({
        roomId: 'userA_userB',
        title: 'Drink water',
      });

      expect(res.status).toBe(200);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(res.body).toEqual(saved);
    });

    // known bug: raw database error object returned to the client
    it.fails('does not return raw database error fields on POST /add failure', async () => {
      vi.spyOn(Routine.prototype, 'save').mockRejectedValue(makeRichDbError());

      const res = await request(createTestApp('userA')).post('/add').send({
        roomId: 'userA_userB',
        title: 'Bad',
      });

      expect(res.status).toBe(500);
      expect(res.body.name).toBeUndefined();
      expect(res.body.kind).toBeUndefined();
      expect(res.body.errors).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when user is not a member of data.roomId', async () => {
      const saveSpy = vi.spyOn(Routine.prototype, 'save').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).post('/add').send({
        roomId: 'userA_userB',
        title: 'Intruder task',
      });

      expect(res.status).toBe(403);
      expect(saveSpy).not.toHaveBeenCalled();
    });
  });

  describe('PUT /toggle/:id', () => {
    it('toggles task.completed when completed boolean is omitted', async () => {
      const task = {
        _id: 'r1',
        roomId: 'userA_userB',
        completed: false,
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(Routine, 'findById').mockResolvedValue(task);

      const res = await request(createTestApp('userA')).put('/toggle/r1').send({});

      expect(res.status).toBe(200);
      expect(task.completed).toBe(true);
      expect(task.save).toHaveBeenCalledTimes(1);
      expect(res.body.completed).toBe(true);
    });

    it('sets task.completed explicitly when boolean is provided', async () => {
      const task = {
        _id: 'r1',
        roomId: 'userA_userB',
        completed: true,
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(Routine, 'findById').mockResolvedValue(task);

      const res = await request(createTestApp('userA')).put('/toggle/r1').send({ completed: false });

      expect(res.status).toBe(200);
      expect(task.completed).toBe(false);
    });

    it('returns 404 when task to toggle is not found', async () => {
      vi.spyOn(Routine, 'findById').mockResolvedValue(null);

      const res = await request(createTestApp('userA')).put('/toggle/missing').send({});

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Task not found' });
    });

    // known bug: raw database error object returned to the client
    it.fails('does not return raw database error fields on PUT /toggle/:id failure', async () => {
      vi.spyOn(Routine, 'findById').mockRejectedValue(makeRichDbError());

      const res = await request(createTestApp('userA')).put('/toggle/r1').send({});

      expect(res.status).toBe(500);
      expect(res.body.name).toBeUndefined();
      expect(res.body.kind).toBeUndefined();
      expect(res.body.errors).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when toggling a task owned by another room', async () => {
      const task = {
        _id: 'r1',
        roomId: 'other1_other2',
        completed: false,
        save: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(Routine, 'findById').mockResolvedValue(task);

      const res = await request(createTestApp('outsider')).put('/toggle/r1').send({});

      expect(res.status).toBe(403);
      expect(task.save).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /delete/:id', () => {
    it('deletes task owned by the user room and returns "Task deleted"', async () => {
      const delSpy = vi.spyOn(Routine, 'findByIdAndDelete').mockResolvedValue({ _id: 'r1' });

      const res = await request(createTestApp('userA')).delete('/delete/r1');

      expect(res.status).toBe(200);
      expect(delSpy).toHaveBeenCalledWith('r1');
      expect(res.body).toBe('Task deleted');
    });

    // known bug: raw database error object returned to the client
    it.fails('does not return raw database error fields on DELETE /delete/:id failure', async () => {
      vi.spyOn(Routine, 'findByIdAndDelete').mockRejectedValue(makeRichDbError());

      const res = await request(createTestApp('userA')).delete('/delete/r1');

      expect(res.status).toBe(500);
      expect(res.body.name).toBeUndefined();
      expect(res.body.kind).toBeUndefined();
      expect(res.body.errors).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when deleting a task owned by another room', async () => {
      vi.spyOn(Routine, 'findById').mockResolvedValue({ _id: 'r1', roomId: 'other1_other2' });
      const delSpy = vi.spyOn(Routine, 'findByIdAndDelete').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).delete('/delete/r1');

      expect(res.status).toBe(403);
      expect(delSpy).not.toHaveBeenCalled();
    });
  });
});
