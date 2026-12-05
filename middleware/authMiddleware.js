const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'merapyarsabsepyara123';

/**
 * Verifies JWT Bearer token from Authorization header and attaches req.userId.
 */
const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Unauthorized: Missing auth token' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ message: 'Unauthorized: Empty auth token' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = String(decoded.id);
    return next();
  } catch (err) {
    return res.status(401).json({ message: 'Unauthorized: Invalid or expired token' });
  }
};

/**
 * Ensures the authenticated user is a member of the requested couple roomId (id1_id2).
 */
const verifyRoomAccess = (req, res, next) => {
  const roomId = req.params.roomId || req.body?.roomId || req.body?.room;
  if (!roomId || !req.userId) return next();
  const parts = String(roomId).split('_');
  if (parts.length >= 2 && !parts.includes(String(req.userId))) {
    return res.status(403).json({ message: 'Forbidden: You do not have access to this room' });
  }
  return next();
};

/**
 * Lightweight in-memory sliding-window rate limiter.
 */
const rateLimiter = ({ windowMs = 60000, max = 120 } = {}) => {
  const hits = new Map();

  // Periodic cleanup every 5 minutes to prevent unbounded memory growth
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now > entry.resetAt) hits.delete(key);
    }
  }, 300000);
  if (cleanupTimer.unref) cleanupTimer.unref();

  return (req, res, next) => {
    const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    const now = Date.now();
    let entry = hits.get(ip);

    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + windowMs };
      hits.set(ip, entry);
      return next();
    }

    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ message: 'Too many requests, please try again shortly.' });
    }
    return next();
  };
};

/**
 * Adds baseline HTTP security headers without external dependencies.
 */
const securityHeaders = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
};

module.exports = {
  verifyToken,
  verifyRoomAccess,
  rateLimiter,
  securityHeaders,
};
