const User = require('../models/User');
const Memory = require('../models/Memory');
const Message = require('../models/Message');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const cloudinary = require('cloudinary').v2;
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// --- FIX: Direct Client ID (Taaki 500 Error na aaye) ---
const GOOGLE_ID = "36124091072-k7t809qm7ttdvjf0c306qmblbvlqo622.apps.googleusercontent.com";
const GOOGLE_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const BACKEND_URL = process.env.BACKEND_URL || "https://love-verse-backend.onrender.com";
const googleClient = new OAuth2Client(GOOGLE_ID, GOOGLE_SECRET);
const JWT_SECRET = process.env.JWT_SECRET || 'merapyarsabsepyara123';

const generateToken = (id) => {
  return jwt.sign({ id }, JWT_SECRET, { expiresIn: '30d' });
};

// --- 1. VERIFIED GOOGLE & PASSWORD LOGIN ---
exports.googleLogin = async (req, res) => {
  const { credential, accessToken, name, email, password, picture } = req.body;
  try {
    let verifiedEmail = null;
    let verifiedName = name;
    let verifiedPicture = picture;
    let isGoogleVerified = false;

    if (credential) {
      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: GOOGLE_ID,
      });
      const payload = ticket.getPayload();
      verifiedEmail = payload?.email?.toLowerCase();
      verifiedName = payload?.name || name || 'User';
      verifiedPicture = payload?.picture || picture;
      isGoogleVerified = true;
    } else if (accessToken) {
      const axios = require('axios');
      const userInfoRes = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const payload = userInfoRes.data;
      if (!payload?.email) {
        return res.status(401).json({ message: 'Could not verify Google account.' });
      }
      verifiedEmail = String(payload.email).toLowerCase();
      verifiedName = payload.name || name || 'User';
      verifiedPicture = payload.picture || picture;
      isGoogleVerified = true;
    } else if (email && password) {
      verifiedEmail = String(email).trim().toLowerCase();
      if (String(password).length < 6) {
        return res.status(400).json({ message: "Password must be at least 6 characters." });
      }
    } else {
      return res.status(401).json({ message: "Please sign in with Google or enter your password." });
    }

    if (!verifiedEmail) return res.status(400).json({ message: "Email missing!" });

    let user = await User.findOne({ email: verifiedEmail });

    if (!isGoogleVerified) {
      if (user) {
        if (!user.password) {
          return res.status(401).json({ message: "This account uses Google Sign-In. Please continue with Google." });
        }
        const isMatch = await bcrypt.compare(String(password), user.password);
        if (!isMatch) {
          return res.status(401).json({ message: "Incorrect email or password." });
        }
      } else {
        if (req.body?.mode === 'signin') {
          return res.status(401).json({ message: "Incorrect email or password." });
        }
        const hashedPassword = await bcrypt.hash(String(password), 10);
        user = await User.create({
          name: verifiedName || verifiedEmail.split('@')[0],
          email: verifiedEmail,
          password: hashedPassword,
          avatar: verifiedPicture,
          role: "partner1"
        });
        console.log("🆕 Naya User ban gaya:", verifiedEmail);
      }
    } else if (!user) {
      user = await User.create({
        name: verifiedName,
        email: verifiedEmail,
        avatar: verifiedPicture,
        role: "partner1"
      });
      console.log("🆕 Naya Google User ban gaya:", verifiedEmail);
    }

    res.status(200).json({
      _id: user._id,
      name: user.name,
      email: user.email,
      avatar: user.avatar,
      role: user.role,
      partnerId: user.partnerId,
      anniversaryDate: user.anniversaryDate,
      mood: user.mood,
      isPremium: Boolean(user.isPremium),
      premiumPlan: user.premiumPlan || null,
      premiumExpiresAt: user.premiumExpiresAt || null,
      token: generateToken(user._id),
    });
  } catch (error) {
    console.error("❌ Auth Error:", error.message);
    res.status(401).json({ message: "Authentication failed: " + error.message });
  }
};
exports.googleCallback = async (req, res) => {
  const { code, state } = req.query;
  const isMobile = state === 'mobile';
  try {
    const redirectUri = `${BACKEND_URL}/api/auth/google-callback`;
    const { tokens } = await googleClient.getToken({
      code,
      redirect_uri: redirectUri,
    });

    const ticket = await googleClient.verifyIdToken({
      idToken: tokens.id_token,
      audience: GOOGLE_ID,
    });

    const { name, email, picture } = ticket.getPayload();
    const cleanEmail = String(email).toLowerCase();

    let user = await User.findOne({ email: cleanEmail });
    if (!user) {
      user = await User.create({ name, email: cleanEmail, avatar: picture, role: "partner1" });
    }

    const token = generateToken(user._id);
    const safeUser = {
      _id: user._id,
      name: user.name,
      email: user.email,
      avatar: user.avatar,
      role: user.role,
      partnerId: user.partnerId,
      anniversaryDate: user.anniversaryDate,
      mood: user.mood,
      isPremium: Boolean(user.isPremium),
      premiumPlan: user.premiumPlan || null,
      premiumExpiresAt: user.premiumExpiresAt || null,
      token,
    };

    const targetBase = isMobile
      ? 'loveverse://auth-callback'
      : 'https://love-verse-frontend.vercel.app/auth-callback';

    res.redirect(`${targetBase}?token=${encodeURIComponent(token)}&user=${encodeURIComponent(JSON.stringify(safeUser))}`);
  } catch (error) {
    console.error("Google callback error:", error);
    const errorUrl = isMobile
      ? 'loveverse://auth-callback?error=auth_failed'
      : 'https://love-verse-frontend.vercel.app/?error=auth_failed';
    res.redirect(errorUrl);
  }
};

exports.setPassword = async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || String(password).length < 6) {
      return res.status(400).json({ message: "Password must be at least 6 characters." });
    }
    const hashedPassword = await bcrypt.hash(String(password), 10);
    await User.findByIdAndUpdate(req.userId, { password: hashedPassword });
    res.status(200).json({ success: true, message: "App password saved! You can now sign in with Email & Password too." });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteAccount = async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ message: "User not found" });

    if (user.partnerId) {
      await User.findByIdAndUpdate(user.partnerId, {
        partnerId: null,
        partnerEmail: null,
      });
    }
    await Memory.deleteMany({ userId: req.userId });
    await User.findByIdAndDelete(req.userId);

    res.status(200).json({ success: true, message: "Account and associated data permanently deleted." });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// --- 2. CONNECT PARTNER ---
exports.connectPartner = async (req, res) => {
  const { partnerEmail } = req.body;
  const userId = req.userId;
  try {
    const { io } = require('../server');
    const partner = await User.findOne({ email: String(partnerEmail || '').trim().toLowerCase() });
    const me = await User.findById(userId);

    if (!partner) return res.status(404).json({ message: "Partner not found! Ask them to sign in first." });
    if (partner._id.toString() === String(userId)) return res.status(400).json({ message: "You cannot connect with yourself!" });

    await User.findByIdAndUpdate(userId, { partnerId: partner._id, partnerEmail: partner.email });
    await User.findByIdAndUpdate(partner._id, { partnerId: userId, partnerEmail: me.email });

    // Real-time notify dono ko
    io.to(String(userId)).emit("partner_connected");
    io.to(partner._id.toString()).emit("partner_connected");

    res.status(200).json({ message: "Boom! Verse Linked! ❤️" });
  } catch (error) { 
    res.status(500).json({ message: error.message }); 
  }
};

// --- 3. UPDATE ANNIVERSARY ---
exports.updateAnniversary = async (req, res) => {
  const { date } = req.body;
  const userId = req.userId;
  try {
    const user = await User.findByIdAndUpdate(userId, { anniversaryDate: date }, { new: true });
    if (user && user.partnerId) { 
      await User.findByIdAndUpdate(user.partnerId, { anniversaryDate: date }); 
    }
    res.status(200).json({ message: "Anniversary date saved!", anniversaryDate: user?.anniversaryDate });
  } catch (error) { 
    res.status(500).json({ message: error.message }); 
  }
};

// --- 4. UPDATE MOOD ---
exports.updateMood = async (req, res) => {
  const { mood } = req.body;
  const userId = req.userId;
  try {
    const user = await User.findByIdAndUpdate(userId, { mood }, { new: true });
    res.status(200).json({ message: "Mood updated!", mood: user?.mood });
  } catch (error) { 
    res.status(500).json({ message: "Mood update failed" }); 
  }
};

// --- 5. GET PROFILE (NO CHANGE) ---
exports.getUserProfile = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).populate('partnerId', 'name email mood avatar');
    if (!user) return res.status(404).json({ message: "User not found" });
    res.json(user);
  } catch (error) { 
    res.status(500).json({ message: error.message }); 
  }
};

// --- 6. ADD MEMORY (NO CHANGE) ---
exports.addMemory = async (req, res) => {
  const { userId, partnerId, image, caption } = req.body;
  try {
    if (!image) return res.status(400).json({ message: "Photo missing!" });
    
    console.log("Cloudinary config:", {
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY ? "exists" : "MISSING",
      api_secret: process.env.CLOUDINARY_API_SECRET ? "exists" : "MISSING",
    });

    const uploadRes = await cloudinary.uploader.upload(image, { folder: 'love_verse_memories' });
    const memory = await Memory.create({ 
      userId, 
      partnerId: partnerId || null, 
      imageUrl: uploadRes.secure_url, 
      caption 
    });
    res.status(201).json(memory);
  } catch (error) { 
    console.error("❌ Memory upload error:", error.message);
    res.status(500).json({ message: "Upload failed: " + error.message }); 
  }
};

// --- 7. GET MEMORIES (NO CHANGE) ---
exports.getMemories = async (req, res) => {
  const { userId, partnerId } = req.query;
  try {
    const memories = await Memory.find({ 
      $or: [{ userId }, { userId: partnerId }, { partnerId: userId }] 
    }).sort({ createdAt: -1 });
    res.status(200).json(memories);
  } catch (error) { 
    res.status(500).json({ message: "Fetch failed" }); 
  }
};

// --- 8. DELETE MEMORY (NO CHANGE) ---
exports.deleteMemory = async (req, res) => {
  try {
    await Memory.findByIdAndDelete(req.params.id);
    res.status(200).json({ message: "Memory deleted successfully! 🗑️" });
  } catch (error) { 
    res.status(500).json({ message: "Delete error" }); 
  }
};

// --- 9. GET CHAT HISTORY (NO CHANGE) ---
exports.getChatHistory = async (req, res) => {
  try {
    const messages = await Message.find({ room: req.params.roomId }).sort({ createdAt: 1 });
    res.status(200).json(messages);
  } catch (err) { 
    res.status(500).json({ error: "Chat load nahi ho payi" }); 
  }
};

// --- 10. UNLINK PARTNER (SAFE DISCONNECT) ---
exports.unlinkPartner = async (req, res) => {
  const { userId } = req.body;
  try {
    const { io } = require('../server');
    const me = await User.findById(userId);
    if (!me) return res.status(404).json({ message: "User not found" });

    const partnerId = me.partnerId;

    await User.findByIdAndUpdate(userId, { 
      $unset: { partnerId: 1, partnerEmail: 1 } 
    });

    if (partnerId) {
      await User.findByIdAndUpdate(partnerId, { 
        $unset: { partnerId: 1, partnerEmail: 1 } 
      });
      if (io) {
        io.to(partnerId.toString()).emit("partner_disconnected");
      }
    }

    if (io) {
      io.to(userId.toString()).emit("partner_disconnected");
    }

    res.status(200).json({ message: "Partner successfully disconnected." });
  } catch (error) {
    console.error("Unlink partner error:", error);
    res.status(500).json({ message: error.message });
  }
};

// --- 11. SAVE PUSH TOKEN (FCM) ---
exports.savePushToken = async (req, res) => {
  const { userId, token } = req.body;
  if (!userId || !token) {
    return res.status(400).json({ error: "Missing userId or token" });
  }
  try {
    const updated = await User.findByIdAndUpdate(
      userId,
      { fcmToken: token },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: "User not found" });
    res.status(200).json({ success: true, message: "Push token registered successfully" });
  } catch (error) {
    console.error("Save push token error:", error);
    res.status(500).json({ error: "Could not save push token" });
  }
};