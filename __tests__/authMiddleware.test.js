import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';

const TEST_SECRET = vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-only-auth-middleware-secret';
  return process.env.JWT_SECRET;
});

import authMiddleware from '../middleware/authMiddleware';

const { verifyToken, verifyRoomAccess, rateLimiter, securityHeaders } = authMiddleware;

function createMockReq({ headers = {}, params = {}, body = {}, query = {}, ip = '127.0.0.1', userId } = {}) {
  return { headers, params, body, query, ip, userId };
}

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    status: vi.fn(),
    json: vi.fn(),
    setHeader: vi.fn((key, val) => {
      res.headers[key] = val;
    }),
  };
  res.status.mockImplementation((code) => {
    res.statusCode = code;
    return res;
  });
  return res;
}

describe('authMiddleware', () => {
  describe('verifyToken', () => {
    it('returns 401 when Authorization header is missing', () => {
      const req = createMockReq();
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized: Missing auth token' });
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 401 when Authorization header does not start with Bearer', () => {
      const req = createMockReq({ headers: { authorization: 'Basic abc123' } });
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized: Missing auth token' });
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 401 when Bearer token is empty', () => {
      const req = createMockReq({ headers: { authorization: 'Bearer   ' } });
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized: Empty auth token' });
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 401 when token is expired', () => {
      const expiredToken = jwt.sign({ id: 'user1' }, TEST_SECRET, { expiresIn: -10 });
      const req = createMockReq({ headers: { authorization: `Bearer ${expiredToken}` } });
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized: Invalid or expired token' });
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 401 when token is signed with a wrong secret', () => {
      const wrongToken = jwt.sign({ id: 'user1' }, 'wrong-secret', { expiresIn: '1h' });
      const req = createMockReq({ headers: { authorization: `Bearer ${wrongToken}` } });
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized: Invalid or expired token' });
      expect(next).not.toHaveBeenCalled();
    });

    it('returns 401 when token is malformed', () => {
      const req = createMockReq({ headers: { authorization: 'Bearer not.a.jwt' } });
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized: Invalid or expired token' });
      expect(next).not.toHaveBeenCalled();
    });

    it('sets req.userId as string and calls next for a valid token', () => {
      const validToken = jwt.sign({ id: 12345 }, TEST_SECRET, { expiresIn: '1h' });
      const req = createMockReq({ headers: { authorization: `Bearer ${validToken}` } });
      const res = createMockRes();
      const next = vi.fn();

      verifyToken(req, res, next);

      expect(req.userId).toBe('12345');
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });
  });

  describe('verifyRoomAccess', () => {
    it('calls next when req.userId is a member of params.roomId', () => {
      const req = createMockReq({ params: { roomId: 'userA_userB' }, userId: 'userA' });
      const res = createMockRes();
      const next = vi.fn();

      verifyRoomAccess(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('returns 403 when req.userId is not a member of params.roomId', () => {
      const req = createMockReq({ params: { roomId: 'userA_userB' }, userId: 'outsider' });
      const res = createMockRes();
      const next = vi.fn();

      verifyRoomAccess(req, res, next);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ message: 'Forbidden: You do not have access to this room' });
      expect(next).not.toHaveBeenCalled();
    });

    it('reads roomId from req.body.roomId and req.body.room and blocks non-members with 403', () => {
      const reqBodyRoomId = createMockReq({ body: { roomId: 'userA_userB' }, userId: 'outsider' });
      const res1 = createMockRes();
      const next1 = vi.fn();

      verifyRoomAccess(reqBodyRoomId, res1, next1);
      expect(res1.status).toHaveBeenCalledWith(403);
      expect(next1).not.toHaveBeenCalled();

      const reqBodyRoom = createMockReq({ body: { room: 'userA_userB' }, userId: 'outsider' });
      const res2 = createMockRes();
      const next2 = vi.fn();

      verifyRoomAccess(reqBodyRoom, res2, next2);
      expect(res2.status).toHaveBeenCalledWith(403);
      expect(next2).not.toHaveBeenCalled();
    });

    it('calls next when no roomId is provided', () => {
      const req = createMockReq({ userId: 'userA' });
      const res = createMockRes();
      const next = vi.fn();

      verifyRoomAccess(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('calls next when req.userId is missing (characterizing current behavior)', () => {
      const req = createMockReq({ params: { roomId: 'userA_userB' } });
      const res = createMockRes();
      const next = vi.fn();

      verifyRoomAccess(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });

    it('calls next when roomId is only passed in req.query (characterizing current behavior)', () => {
      const req = createMockReq({ query: { roomId: 'userA_userB' }, userId: 'outsider' });
      const res = createMockRes();
      const next = vi.fn();

      verifyRoomAccess(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });
  });

  describe('rateLimiter', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('allows requests up to the configured max limit', () => {
      const limiter = rateLimiter({ windowMs: 10000, max: 3 });
      const next = vi.fn();

      for (let i = 0; i < 3; i += 1) {
        const req = createMockReq({ ip: '10.0.0.1' });
        const res = createMockRes();
        limiter(req, res, next);
        expect(res.status).not.toHaveBeenCalled();
      }

      expect(next).toHaveBeenCalledTimes(3);
    });

    it('returns 429 once requests exceed max within the window', () => {
      const limiter = rateLimiter({ windowMs: 10000, max: 2 });
      const next = vi.fn();

      limiter(createMockReq({ ip: '10.0.0.2' }), createMockRes(), next);
      limiter(createMockReq({ ip: '10.0.0.2' }), createMockRes(), next);

      const blockedRes = createMockRes();
      limiter(createMockReq({ ip: '10.0.0.2' }), blockedRes, next);

      expect(next).toHaveBeenCalledTimes(2);
      expect(blockedRes.status).toHaveBeenCalledWith(429);
      expect(blockedRes.json).toHaveBeenCalledWith({
        message: 'Too many requests, please try again shortly.',
      });
    });

    it('resets the request count after windowMs elapses', () => {
      const limiter = rateLimiter({ windowMs: 5000, max: 1 });
      const next = vi.fn();

      limiter(createMockReq({ ip: '10.0.0.3' }), createMockRes(), next);

      const blockedRes = createMockRes();
      limiter(createMockReq({ ip: '10.0.0.3' }), blockedRes, next);
      expect(blockedRes.status).toHaveBeenCalledWith(429);

      vi.advanceTimersByTime(5001);

      const afterResetRes = createMockRes();
      limiter(createMockReq({ ip: '10.0.0.3' }), afterResetRes, next);
      expect(afterResetRes.status).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(2);
    });

    it('tracks different client IPs separately', () => {
      const limiter = rateLimiter({ windowMs: 10000, max: 1 });
      const next = vi.fn();

      limiter(createMockReq({ ip: '10.0.0.4' }), createMockRes(), next);
      const blockedIp1 = createMockRes();
      limiter(createMockReq({ ip: '10.0.0.4' }), blockedIp1, next);
      expect(blockedIp1.status).toHaveBeenCalledWith(429);

      const resIp2 = createMockRes();
      limiter(createMockReq({ ip: '10.0.0.5' }), resIp2, next);
      expect(resIp2.status).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(2);
    });
  });

  describe('securityHeaders', () => {
    it('sets all four security headers and calls next', () => {
      const req = createMockReq();
      const res = createMockRes();
      const next = vi.fn();

      securityHeaders(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(res.setHeader).toHaveBeenCalledWith('X-Frame-Options', 'SAMEORIGIN');
      expect(res.setHeader).toHaveBeenCalledWith('Referrer-Policy', 'strict-origin-when-cross-origin');
      expect(res.setHeader).toHaveBeenCalledWith('X-XSS-Protection', '1; mode=block');
      expect(next).toHaveBeenCalledTimes(1);
    });
  });
});
