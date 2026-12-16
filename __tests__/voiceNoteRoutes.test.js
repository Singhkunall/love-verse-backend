import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const cloudinary = require('cloudinary').v2;
const VoiceNote = require('../models/VoiceNote');
const voiceNoteRoutes = require('../routes/voiceNoteRoutes');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', voiceNoteRoutes);
  return app;
}

describe('voiceNoteRoutes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /:roomId', () => {
    it('returns voice notes sorted by createdAt descending for a room member', async () => {
      const notes = [
        { _id: 'v2', roomId: 'userA_userB', audioUrl: 'https://cdn.example.com/voice_notes/2.webm' },
        { _id: 'v1', roomId: 'userA_userB', audioUrl: 'https://cdn.example.com/voice_notes/1.webm' },
      ];
      const sortMock = vi.fn().mockResolvedValue(notes);
      const findSpy = vi.spyOn(VoiceNote, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 });
      expect(res.body).toEqual(notes);
    });

    it('returns 500 with error message on database failure', async () => {
      const dbErr = Object.assign(new Error('VoiceNote DB error'), {
        name: 'MongoServerError',
        stack: 'secret-stack',
      });
      const sortMock = vi.fn().mockRejectedValue(dbErr);
      vi.spyOn(VoiceNote, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'VoiceNote DB error' });
      expect(res.body.stack).toBeUndefined();
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room lists voice notes', async () => {
      const sortMock = vi.fn().mockResolvedValue([
        { _id: 'v1', roomId: 'userA_userB', audioUrl: 'https://cdn.example.com/voice_notes/1.webm' },
      ]);
      vi.spyOn(VoiceNote, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('outsiderUser')).get('/userA_userB');

      expect(res.status).toBe(403);
    });
  });

  describe('POST /upload', () => {
    it('uploads audio to Cloudinary as resource_type video and saves VoiceNote with returned secure_url', async () => {
      const uploadSpy = vi
        .spyOn(cloudinary.uploader, 'upload')
        .mockResolvedValue({
          secure_url: 'https://res.cloudinary.com/demo/video/upload/v1/voice_notes/note1.webm',
        });

      const savedNote = {
        _id: 'v1',
        roomId: 'userA_userB',
        senderId: 'userA',
        senderName: 'Alice',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/v1/voice_notes/note1.webm',
        duration: 12,
      };
      const createSpy = vi.spyOn(VoiceNote, 'create').mockResolvedValue(savedNote);

      const res = await request(createTestApp('userA'))
        .post('/upload')
        .send({
          roomId: 'userA_userB',
          senderId: 'userA',
          senderName: 'Alice',
          audio: 'data:audio/webm;base64,AAAA',
          duration: 12,
        });

      expect(res.status).toBe(200);
      expect(uploadSpy).toHaveBeenCalledWith('data:audio/webm;base64,AAAA', {
        resource_type: 'video',
        folder: 'voice_notes',
      });
      expect(createSpy).toHaveBeenCalledWith({
        roomId: 'userA_userB',
        senderId: 'userA',
        senderName: 'Alice',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/v1/voice_notes/note1.webm',
        duration: 12,
      });
      expect(res.body).toEqual(savedNote);
    });

    it('returns 500 with error message when Cloudinary upload or database create fails', async () => {
      vi.spyOn(cloudinary.uploader, 'upload').mockRejectedValue(
        new Error('Invalid audio file')
      );

      const res = await request(createTestApp('userA'))
        .post('/upload')
        .send({
          roomId: 'userA_userB',
          senderId: 'userA',
          senderName: 'Alice',
          audio: 'not-an-audio-file',
          duration: 5,
        });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Invalid audio file' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user who is not a member of the room uploads a voice note', async () => {
      vi.spyOn(cloudinary.uploader, 'upload').mockResolvedValue({
        secure_url: 'https://res.cloudinary.com/demo/video/upload/v1/voice_notes/hijack.webm',
      });
      vi.spyOn(VoiceNote, 'create').mockResolvedValue({
        _id: 'v2',
        roomId: 'userA_userB',
      });

      const res = await request(createTestApp('outsiderUser'))
        .post('/upload')
        .send({
          roomId: 'userA_userB',
          senderId: 'outsiderUser',
          senderName: 'Outsider',
          audio: 'data:audio/webm;base64,AAAA',
          duration: 3,
        });

      expect(res.status).toBe(403);
    });
  });

  describe('PUT /heard/:id', () => {
    it('marks the voice note as heard and returns the updated document', async () => {
      const updated = { _id: 'v1', roomId: 'userA_userB', isHeard: true };
      const updateSpy = vi
        .spyOn(VoiceNote, 'findByIdAndUpdate')
        .mockResolvedValue(updated);

      const res = await request(createTestApp('userB')).put('/heard/v1');

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith(
        'v1',
        { isHeard: true },
        { new: true }
      );
      expect(res.body).toEqual(updated);
    });
  });

  describe('PUT /react/:id', () => {
    it('updates the reaction on the voice note and returns the updated document', async () => {
      const updated = { _id: 'v1', roomId: 'userA_userB', reaction: '❤️' };
      const updateSpy = vi
        .spyOn(VoiceNote, 'findByIdAndUpdate')
        .mockResolvedValue(updated);

      const res = await request(createTestApp('userB'))
        .put('/react/v1')
        .send({ reaction: '❤️' });

      expect(res.status).toBe(200);
      expect(updateSpy).toHaveBeenCalledWith(
        'v1',
        { reaction: '❤️' },
        { new: true }
      );
      expect(res.body).toEqual(updated);
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user reacts to a voice note owned by another room', async () => {
      vi.spyOn(VoiceNote, 'findByIdAndUpdate').mockResolvedValue({
        _id: 'v1',
        roomId: 'userA_userB',
        reaction: '🔥',
      });

      const res = await request(createTestApp('outsiderUser'))
        .put('/react/v1')
        .send({ reaction: '🔥' });

      expect(res.status).toBe(403);
    });
  });

  describe('DELETE /:id', () => {
    it('destroys the Cloudinary asset by derived publicId, deletes the note, and returns { success: true }', async () => {
      const note = {
        _id: 'v1',
        roomId: 'userA_userB',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/v123/voice_notes/note1.webm',
      };
      vi.spyOn(VoiceNote, 'findById').mockResolvedValue(note);
      const destroySpy = vi
        .spyOn(cloudinary.uploader, 'destroy')
        .mockResolvedValue({ result: 'ok' });
      const deleteSpy = vi
        .spyOn(VoiceNote, 'findByIdAndDelete')
        .mockResolvedValue(note);

      const res = await request(createTestApp('userA')).delete('/v1');

      expect(res.status).toBe(200);
      expect(destroySpy).toHaveBeenCalledWith('voice_notes/note1', {
        resource_type: 'video',
      });
      expect(deleteSpy).toHaveBeenCalledWith('v1');
      expect(res.body).toEqual({ success: true });
    });

    it('returns 404 when the voice note is not found', async () => {
      vi.spyOn(VoiceNote, 'findById').mockResolvedValue(null);

      const res = await request(createTestApp('userA')).delete('/missing');

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Not found' });
    });

    it('returns 500 with error message when Cloudinary destroy or database delete fails', async () => {
      vi.spyOn(VoiceNote, 'findById').mockResolvedValue({
        _id: 'v1',
        roomId: 'userA_userB',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/v123/voice_notes/note1.webm',
      });
      vi.spyOn(cloudinary.uploader, 'destroy').mockRejectedValue(
        new Error('Destroy failed')
      );

      const res = await request(createTestApp('userA')).delete('/v1');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Destroy failed' });
    });

    // known bug: a user from another couple can read or change this room's data
    it.fails('returns 403 when a user deletes a voice note owned by another room', async () => {
      vi.spyOn(VoiceNote, 'findById').mockResolvedValue({
        _id: 'v1',
        roomId: 'userA_userB',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/v123/voice_notes/note1.webm',
      });
      vi.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });
      vi.spyOn(VoiceNote, 'findByIdAndDelete').mockResolvedValue({ _id: 'v1' });

      const res = await request(createTestApp('outsiderUser')).delete('/v1');

      expect(res.status).toBe(403);
    });
  });
});
