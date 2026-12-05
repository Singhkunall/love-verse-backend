const express = require('express');
const router = express.Router();
const Nudge = require('../models/Nudge');
const User = require('../models/User');
const { verifyToken, verifyRoomAccess, rateLimiter } = require('../middleware/authMiddleware');

const authRateLimit = rateLimiter({ windowMs: 60000, max: 25 });
const resetRateLimit = rateLimiter({ windowMs: 60000, max: 10 });
const uploadRateLimit = rateLimiter({ windowMs: 60000, max: 30 });
const widgetRateLimit = rateLimiter({ windowMs: 60000, max: 30 });

const { 
  googleLogin,
  googleCallback,
  setPassword,
  deleteAccount,
  connectPartner, 
  unlinkPartner,
  updateAnniversary, 
  updateMood, 
  getUserProfile,
  addMemory,
  getMemories,
  deleteMemory,
  getChatHistory,
  savePushToken,
  requestPasswordReset,
  resetPasswordWithOtp
} = require('../controllers/authController');

// --- 1. Pure Google Auth Route ---
router.post('/google-login', authRateLimit, googleLogin);
router.get('/google-callback', googleCallback);
router.post('/set-password', verifyToken, setPassword);
router.post('/forgot-password', resetRateLimit, requestPasswordReset);
router.post('/reset-password', resetRateLimit, resetPasswordWithOtp);
router.delete('/delete-account', verifyToken, deleteAccount);

// --- 2. Profile & Connection ---
router.post('/connect', verifyToken, connectPartner);
router.post('/unlink', verifyToken, unlinkPartner);
router.post('/save-push-token', verifyToken, savePushToken);
router.post('/update-anniversary', verifyToken, updateAnniversary);
router.post('/update-mood', verifyToken, updateMood);
router.get('/profile/:id', verifyToken, getUserProfile);

// --- 3. Memories Routes ---
router.post('/add-memory', verifyToken, addMemory);
router.get('/get-memories', verifyToken, getMemories);
router.delete('/delete-memory/:id', verifyToken, deleteMemory);

// --- 4. Chat History ---
router.get('/chat/history/:roomId', verifyToken, verifyRoomAccess, getChatHistory);

// --- 5. Nudge (Hugs/Pokes) System ---
router.post('/send-nudge', verifyToken, async (req, res) => {
  try {
    const { receiverId, roomId } = req.body;
    await Nudge.create({ senderId: req.userId, receiverId, roomId });
    res.status(200).json({ message: "Hug sent! ❤️" });
  } catch (error) {
    res.status(500).json({ message: "Nudge fail ho gaya" });
  }
});

router.get('/check-nudges/:userId', verifyToken, async (req, res) => {
  try {
    if (String(req.params.userId) !== String(req.userId)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const nudges = await Nudge.find({ receiverId: req.userId, isRead: false });
    await Nudge.updateMany({ receiverId: req.userId }, { isRead: true });
    res.json(nudges);
  } catch (error) {
    res.status(500).json({ message: "Error checking nudges" });
  }
});
router.post('/update-avatar', verifyToken, uploadRateLimit, async (req, res) => {
  try {
    const { avatar } = req.body;
    const cloudinary = require('cloudinary').v2;
    const upload = await cloudinary.uploader.upload(avatar, { folder: 'avatars' });
    const user = await User.findByIdAndUpdate(
      req.userId,
      { avatar: upload.secure_url },
      { new: true }
    ).select('-password -resetOtpHash -resetOtpExpires -fcmToken');
    res.json({ success: true, avatar: upload.secure_url, user });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/upload-media', verifyToken, uploadRateLimit, async (req, res) => {
  try {
    const { media, resourceType } = req.body;
    const cloudinary = require('cloudinary').v2;
    const type = resourceType === 'video' ? 'video' : 'auto';
    const upload = await cloudinary.uploader.upload(media, {
      folder: 'love_verse_chat',
      resource_type: type
    });
    res.json({ success: true, url: upload.secure_url });
  } catch (err) {
    console.error("Cloudinary Upload Error:", err.message);
    res.status(500).json({ message: err.message });
  }
});

// --- 6. Home Screen Widget APIs ---
const { sendPushNotification } = require('../services/pushService');

// Upload or update widget photo / selfie
router.post('/widget/upload-snap', verifyToken, uploadRateLimit, async (req, res) => {
  try {
    const userId = req.userId;
    const { photo, caption } = req.body;
    if (!photo) {
      return res.status(400).json({ success: false, message: "photo is required" });
    }

    let photoUrl = photo;
    if (typeof photo === 'string' && photo.startsWith('data:image')) {
      const cloudinary = require('cloudinary').v2;
      const upload = await cloudinary.uploader.upload(photo, {
        folder: 'love_verse_widget',
        transformation: [{ width: 800, height: 800, crop: "fill", quality: "auto" }]
      });
      photoUrl = upload.secure_url;
    }

    const user = await User.findByIdAndUpdate(
      userId,
      {
        widgetPhoto: photoUrl,
        widgetCaption: caption || "",
        widgetPhotoTime: new Date()
      },
      { new: true }
    );
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    // Calculate days together
    let daysTogether = 1;
    if (user.anniversaryDate) {
      const start = new Date(user.anniversaryDate);
      const diff = Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24));
      if (!isNaN(diff) && diff >= 0) daysTogether = diff;
    } else {
      const start = new Date(user.createdAt || Date.now());
      daysTogether = Math.max(1, Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24)));
    }

    // Push update to partner's phone & widget
    if (user.partnerId) {
      const partner = await User.findById(user.partnerId);
      if (partner) {
        sendPushNotification({
          toUserId: String(partner._id),
          title: "New Home Screen Photo 📸❤️",
          body: `${user.name} sent a new photo to your widget!`,
          data: {
            type: "widget_update",
            photoUrl: photoUrl,
            caption: caption || "",
            senderName: user.name,
            daysTogether: String(daysTogether),
            mood: user.mood || "Happy ❤️"
          }
        }).catch(err => console.error("Widget push error:", err.message));
      }
    }

    res.json({
      success: true,
      photoUrl,
      caption: caption || "",
      daysTogether
    });
  } catch (err) {
    console.error("Widget Snap Error:", err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Send 1-tap heartbeat from Home Screen widget
router.post('/widget/heartbeat', widgetRateLimit, async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) {
      return res.status(400).json({ success: false, message: "userId required" });
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    // Increment today's heartbeat count
    user.heartbeatsSentToday = (user.heartbeatsSentToday || 0) + 1;
    await user.save();

    if (user.partnerId) {
      const partner = await User.findById(user.partnerId);
      if (partner) {
        sendPushNotification({
          toUserId: String(partner._id),
          title: "Heartbeat Received 💓",
          body: `${user.name} sent you a love heartbeat!`,
          data: {
            type: "heartbeat",
            senderName: user.name,
            timestamp: String(Date.now()),
            totalCount: String(user.heartbeatsSentToday)
          }
        }).catch(err => console.error("Heartbeat push error:", err.message));
      }
    }

    res.json({
      success: true,
      heartbeatsSentToday: user.heartbeatsSentToday,
      message: "Heartbeat sent to partner! 💓"
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Fetch latest widget data for Android Home Screen
router.get('/widget/data/:userId', widgetRateLimit, async (req, res) => {
  try {
    const user = await User.findById(req.params.userId).populate('partnerId');
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const partner = user.partnerId;
    let daysTogether = 1;
    const anniv = user.anniversaryDate || (partner ? partner.anniversaryDate : null);
    if (anniv) {
      const start = new Date(anniv);
      const diff = Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24));
      if (!isNaN(diff) && diff >= 0) daysTogether = diff;
    } else {
      const start = new Date(user.createdAt || Date.now());
      daysTogether = Math.max(1, Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24)));
    }

    res.json({
      success: true,
      partnerName: partner?.name || "Partner ❤️",
      partnerPhoto: partner?.widgetPhoto || partner?.avatar || null,
      caption: partner?.widgetCaption || "",
      mood: partner?.mood || "Happy ❤️",
      batteryLevel: partner?.batteryLevel || null,
      daysTogether: daysTogether,
      heartbeatsToday: user.heartbeatsSentToday || 0
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Update real battery percentage and sync to partner widget
router.post('/update-battery', verifyToken, async (req, res) => {
  try {
    const { batteryLevel } = req.body;
    if (batteryLevel === undefined || batteryLevel === null) {
      return res.status(400).json({ success: false, message: "batteryLevel required" });
    }
    const user = await User.findByIdAndUpdate(req.userId, { batteryLevel: Number(batteryLevel) }, { new: true });

    // Send push to partner to update their widget with this real battery percentage
    if (user && user.partnerId) {
      sendPushNotification({
        toUserId: String(user.partnerId),
        title: "Battery Update",
        body: "",
        data: {
          type: "battery_update",
          batteryLevel: String(user.batteryLevel)
        }
      }).catch(err => console.error("Battery push error:", err.message));
    }

    res.json({ success: true, batteryLevel: user.batteryLevel });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;