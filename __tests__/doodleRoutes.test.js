import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const cloudinary = require('cloudinary').v2;
const Doodle = require('../models/Doodle');
const doodleRoutes = require('../routes/doodleRoutes');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', doodleRoutes);
  return app;
}

describe('doodleRoutes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /:roomId', () => {
    it('returns doodles sorted by createdAt descending for a room member', async () => {
      const doodles = [{ _id: 'd2', title: 'Newer' }, { _id: 'd1', title: 'Older' }];
      const sortMock = vi.fn().mockResolvedValue(doodles);
      const findSpy = vi.spyOn(Doodle, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 });
      expect(res.body).toEqual(doodles);
    });

    it('returns 500 with safe message (no raw error fields) on database failure', async () => {
      const dbErr = Object.assign(new Error('Doodle DB error'), {
        name: 'MongoServerError',
        errors: { roomId: 'bad' },
      });
      const sortMock = vi.fn().mockRejectedValue(dbErr);
      vi.spyOn(Doodle, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Doodle DB error' });
      expect(res.body.stack).toBeUndefined();
      expect(res.body.errors).toBeUndefined();
    });

    it('returns 403 when user is not a member of the room', async () => {
      const sortMock = vi.fn().mockResolvedValue([]);
      vi.spyOn(Doodle, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('outsider')).get('/userA_userB');

      expect(res.status).toBe(403);
    });
  });

  describe('POST /save', () => {
    it('returns 400 when roomId or imageBase64 is missing', async () => {
      const noRoom = await request(createTestApp('userA')).post('/save').send({
        imageBase64: 'data:image/png;base64,AAA',
      });
      expect(noRoom.status).toBe(400);
      expect(noRoom.body).toEqual({ message: 'Room ID and image data are required' });

      const noImg = await request(createTestApp('userA')).post('/save').send({
        roomId: 'userA_userB',
      });
      expect(noImg.status).toBe(400);
    });

    it('uploads base64 image to cloudinary and creates doodle with defaults for a room member', async () => {
      const uploadSpy = vi
        .spyOn(cloudinary.uploader, 'upload')
        .mockResolvedValue({ secure_url: 'https://cdn.example.com/doodle.png' });
      const created = {
        _id: 'd1',
        roomId: 'userA_userB',
        imageUrl: 'https://cdn.example.com/doodle.png',
        savedBy: null,
        savedByName: 'Your Love',
        title: 'Our Love Doodle 🎨',
      };
      const createSpy = vi.spyOn(Doodle, 'create').mockResolvedValue(created);

      const res = await request(createTestApp('userA')).post('/save').send({
        roomId: 'userA_userB',
        imageBase64: 'data:image/png;base64,AAA',
      });

      expect(res.status).toBe(200);
      expect(uploadSpy).toHaveBeenCalledWith('data:image/png;base64,AAA', {
        folder: 'doodles',
        resource_type: 'image',
      });
      expect(createSpy).toHaveBeenCalledWith({
        roomId: 'userA_userB',
        imageUrl: 'https://cdn.example.com/doodle.png',
        savedBy: null,
        savedByName: 'Your Love',
        title: 'Our Love Doodle 🎨',
      });
      expect(res.body).toEqual(created);
    });

    it('returns 500 with safe message when cloudinary or DB fails', async () => {
      vi.spyOn(cloudinary.uploader, 'upload').mockRejectedValue(new Error('Upload failed'));

      const res = await request(createTestApp('userA')).post('/save').send({
        roomId: 'userA_userB',
        imageBase64: 'data:image/png;base64,AAA',
      });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Upload failed' });
      expect(res.body.stack).toBeUndefined();
    });

    it('returns 403 when user is not a member of data.roomId', async () => {
      vi.spyOn(cloudinary.uploader, 'upload').mockResolvedValue({
        secure_url: 'https://cdn.example.com/doodle.png',
      });
      const createSpy = vi.spyOn(Doodle, 'create').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).post('/save').send({
        roomId: 'userA_userB',
        imageBase64: 'data:image/png;base64,AAA',
      });

      expect(res.status).toBe(403);
      expect(createSpy).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /:id', () => {
    it('deletes doodle owned by the user room and returns success message', async () => {
      vi.spyOn(Doodle, 'findById').mockResolvedValue({ _id: 'd1', roomId: 'userA_userB' });
      const delSpy = vi.spyOn(Doodle, 'findByIdAndDelete').mockResolvedValue({ _id: 'd1' });

      const res = await request(createTestApp('userA')).delete('/d1');

      expect(res.status).toBe(200);
      expect(delSpy).toHaveBeenCalledWith('d1');
      expect(res.body).toEqual({ message: 'Doodle deleted successfully' });
    });

    it('returns 404 when the doodle is not found', async () => {
      vi.spyOn(Doodle, 'findById').mockResolvedValue(null);
      const delSpy = vi.spyOn(Doodle, 'findByIdAndDelete');

      const res = await request(createTestApp('userA')).delete('/missing');

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Doodle not found' });
      expect(delSpy).not.toHaveBeenCalled();
    });

    it('returns 500 with safe message on database failure', async () => {
      vi.spyOn(Doodle, 'findById').mockResolvedValue({ _id: 'd1', roomId: 'userA_userB' });
      vi.spyOn(Doodle, 'findByIdAndDelete').mockRejectedValue(new Error('Delete error'));

      const res = await request(createTestApp('userA')).delete('/d1');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Delete error' });
    });

    it('returns 403 when deleting a doodle owned by another room', async () => {
      vi.spyOn(Doodle, 'findById').mockResolvedValue({ _id: 'd1', roomId: 'other1_other2' });
      const delSpy = vi.spyOn(Doodle, 'findByIdAndDelete').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).delete('/d1');

      expect(res.status).toBe(403);
      expect(delSpy).not.toHaveBeenCalled();
    });
  });
});
