const express = require('express');
const User = require('../models/User');
const Message = require('../models/Message');
const Memory = require('../models/Memory');

const router = express.Router();

// Admin authorization middleware
async function requireAdmin(req, res, next) {
  try {
    const user = await User.findById(req.userId).select('email role');
    if (!user) return res.status(401).json({ message: 'Unauthorized' });

    const adminEmails = (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);

    const isAllowed =
      user.role === 'admin' ||
      (user.email && adminEmails.includes(user.email.toLowerCase()));

    if (!isAllowed) {
      return res.status(403).json({
        message: 'Forbidden: Admin access required. Add your email to ADMIN_EMAILS env var.',
      });
    }
    next();
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

router.get('/stats', requireAdmin, async (_req, res) => {
  try {
    const [totalUsers, linkedUsers, proUsers, totalMessages, totalMemories, recentUsers] =
      await Promise.all([
        User.countDocuments(),
        User.countDocuments({ partnerId: { $ne: null } }),
        User.countDocuments({ isPremium: true }),
        Message.countDocuments(),
        Memory.countDocuments(),
        User.find()
          .sort({ createdAt: -1 })
          .limit(15)
          .select('name email isPremium premiumPlan partnerId createdAt'),
      ]);

    res.json({
      totalUsers,
      linkedCouples: Math.floor(linkedUsers / 2),
      proUsers,
      totalMessages,
      totalMemories,
      recentUsers,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
