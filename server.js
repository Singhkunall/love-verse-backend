const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const dotenv = require("dotenv");
const cors = require("cors");
const connectDB = require("./config/db");
const authRoutes = require("./routes/authRoutes");
// --- FIX: '../' ko hata kar './' kiya kyunki server.js aur models same level par hain ---
const Message = require("./models/Message");
const eventRoutes = require("./routes/event.routes");
const { sendPushNotification } = require("./services/pushService");
const { verifyToken, verifyRoomAccess, rateLimiter, securityHeaders } = require("./middleware/authMiddleware");

dotenv.config();
connectDB();

const app = express();
app.use(securityHeaders);
app.use(rateLimiter({ windowMs: 60000, max: 200 }));

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:8000",
  "http://localhost",
  "https://localhost",
  "capacitor://localhost",
  "https://love-verse-frontend.vercel.app",
  /\.vercel\.app$/,
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, postman)
      if (!origin) return callback(null, true);
      const isAllowed = allowedOrigins.some((allowed) => {
        if (allowed instanceof RegExp) return allowed.test(origin);
        return allowed === origin;
      });
      if (isAllowed || origin.includes("localhost") || origin.startsWith("capacitor://")) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  }),
);

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

const server = http.createServer(app);

const io = new Server(server, {
  pingTimeout: 60000,
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"],
    credentials: true,
  },
});

const wishlistRoutes = require("./routes/wishlistRoutes");
app.use("/api/wishlist", verifyToken, wishlistRoutes);
app.use("/api/auth", authRoutes);

const rouletteRoute = require("./routes/roulette");
app.use("/api/roulette", verifyToken, rouletteRoute);

const voiceNoteRoutes = require("./routes/voiceNoteRoutes");
app.use("/api/voice-notes", verifyToken, voiceNoteRoutes);

const routineRoutes = require("./routes/routineRoutes");
app.use("/api/routine", verifyToken, routineRoutes);

const agoraRoutes = require("./routes/agoraRoutes");
app.use("/api/agora", verifyToken, agoraRoutes);

const universeRoute = require("./routes/universe");
app.use("/api/universe", verifyToken, universeRoute);

app.use("/api/events", verifyToken, eventRoutes);

const doodleRoutes = require("./routes/doodleRoutes");
app.use("/api/doodle", verifyToken, doodleRoutes);

const paymentRoutes = require("./routes/paymentRoutes");
app.use("/api/payment", verifyToken, paymentRoutes);

const adminRoutes = require("./routes/adminRoutes");
app.use("/api/admin", verifyToken, adminRoutes);

// --- WATCH TOGETHER STREAM PROXY ROUTE (SSRF + XSS HARDENED) ---
const escapeHtml = (str = "") =>
  String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const isSafeExternalUrl = (rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
};

const renderStreamFallbackHtml = (safeUrl) => `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      body { margin: 0; background: #09051d; color: white; font-family: system-ui, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; text-align: center; padding: 24px; box-sizing: border-box; }
      .card { background: rgba(255,255,255,0.05); padding: 32px; border-radius: 24px; border: 1px solid rgba(255,255,255,0.1); max-width: 450px; }
      .btn { background: #f43f5e; color: white; padding: 14px 28px; text-decoration: none; border-radius: 16px; font-weight: bold; margin-top: 16px; display: inline-block; box-shadow: 0 10px 20px rgba(244,63,94,0.3); }
    </style>
  </head>
  <body>
    <div class="card">
      <h2>🍿 NetMirror Streaming Portal</h2>
      <p>NetMirror requires direct browser verification. Click below to launch NetMirror or use Love-Verse Screen Share during call!</p>
      <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="btn">Launch NetMirror Streamer 🍿</a>
    </div>
  </body>
  </html>
`;

app.get("/api/stream-proxy", async (req, res) => {
  const safeUrl = isSafeExternalUrl(req.query.url || "https://net77.cc/home");
  if (!safeUrl) {
    return res.status(400).send("Invalid or blocked URL");
  }
  try {
    const axios = require("axios");
    const response = await axios.get(safeUrl, {
      timeout: 15000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": "https://net77.cc/"
      },
      maxRedirects: 5,
      validateStatus: () => true
    });

    res.removeHeader("X-Frame-Options");
    res.removeHeader("Content-Security-Policy");
    res.setHeader("Content-Type", "text/html; charset=utf-8");

    if (response.status === 200 && typeof response.data === "string" && response.data.length > 100) {
      res.send(response.data);
    } else {
      res.send(renderStreamFallbackHtml(safeUrl));
    }
  } catch (err) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(renderStreamFallbackHtml(safeUrl));
  }
});

app.get("/api/chat/history/:roomId", verifyToken, verifyRoomAccess, async (req, res) => {
  try {
    const messages = await Message.find({ room: req.params.roomId }).sort({
      createdAt: 1,
    });
    res.json(messages);
  } catch (err) {
    res.status(500).json({ error: "Chat load nahi ho payi" });
  }
});

// Active presence tracker (userId -> Set of socket.id)
const activeUsers = new Map();

app.get("/api/auth/presence/:userId", verifyToken, (req, res) => {
  const targetStr = String(req.params.userId);
  const isOnline = activeUsers.has(targetStr) && activeUsers.get(targetStr).size > 0;
  res.json({ userId: targetStr, isOnline });
});

app.get("/", (req, res) => {
  res.send("Love-Verse Server is Flying on Render! ❤️");
});

io.on("connection", (socket) => {
  // Guard all socket event handlers from malformed/null payloads crashing the process
  const origOn = socket.on.bind(socket);
  socket.on = (event, handler) =>
    origOn(event, (...args) => {
      try {
        const res = handler(...args);
        if (res && typeof res.catch === "function") {
          res.catch((err) => console.error(`Socket async error [${event}]:`, err.message));
        }
        return res;
      } catch (err) {
        console.error(`Socket error [${event}]:`, err.message);
      }
    });

  socket.on("setup", (userId) => {
    if (!userId) return;
    const uId = String(userId);
    if (socket.userId && socket.userId !== uId && activeUsers.has(socket.userId)) {
      const prevSet = activeUsers.get(socket.userId);
      prevSet.delete(socket.id);
      if (prevSet.size === 0) activeUsers.delete(socket.userId);
    }
    socket.userId = uId;
    socket.join(uId);

    if (!activeUsers.has(uId)) {
      activeUsers.set(uId, new Set());
    }
    activeUsers.get(uId).add(socket.id);

    // Broadcast online presence in real-time
    io.emit("user_presence_change", {
      userId: uId,
      isOnline: true
    });
    console.log(`User ${uId} is online (${activeUsers.get(uId).size} active sessions)`);
  });

  socket.on("check_presence", (targetUserId) => {
    if (!targetUserId) return;
    const targetStr = String(targetUserId);
    const isOnline = activeUsers.has(targetStr) && activeUsers.get(targetStr).size > 0;
    socket.emit("presence_response", {
      userId: targetStr,
      isOnline
    });
  });

  socket.on("join_chat", (roomId) => {
    socket.join(roomId);
    console.log(`User joined chat room: ${roomId}`);
  });

  socket.on("leave_chat", (roomId) => {
    socket.leave(roomId);
    console.log(`User left chat room: ${roomId}`);
  });

  socket.on("send_message", async (data) => {
    try {
      if (!data) return;
      if (
        typeof data.message === "string" &&
        data.message.startsWith("http") &&
        !data.isVideo &&
        !data.isVoiceNote &&
        !data.isImage &&
        !/\.(mp4|webm|ogg|mov|mp3|wav|m4a)(\?.*)?$/i.test(data.message)
      ) {
        data.isImage = true;
      }
      if (data.isDisappearing) {
        data.expireAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      }
      const newMessage = new Message(data);
      const savedMessage = await newMessage.save();
      const payload = { ...data, _id: savedMessage._id };

      // Determine recipient ID from receiverId, to, or room (format id1_id2)
      let recipientId = data.receiverId || data.to;
      if (!recipientId && data.room && typeof data.room === 'string' && data.room.includes('_')) {
        const parts = data.room.split('_');
        recipientId = parts.find(id => id && String(id) !== String(data.sender));
      }

      // Broadcast to room AND recipient user room in a single chained call (Socket.io deduplicates automatically)
      if (recipientId && data.room) {
        socket.to(data.room).to(String(recipientId)).emit("receive_message", payload);
      } else if (data.room) {
        socket.to(data.room).emit("receive_message", payload);
      } else if (recipientId) {
        io.to(String(recipientId)).emit("receive_message", payload);
      }

      // Dispatch FCM Push Notification (delivers to phone even if app is completely closed/killed)
      if (recipientId) {
        const senderName = data.senderName || "Partner";
        const bodyText = data.isImage
          ? "Sent a photo 📸"
          : data.isVideo
          ? "Sent a video 🎬"
          : data.isVoiceNote
          ? "Sent a voice note 🎙️"
          : (data.message || "New message");

        sendPushNotification({
          toUserId: recipientId,
          title: `${senderName} ❤️`,
          body: bodyText,
          data: {
            type: "chat",
            senderId: data.sender || "",
            senderName: senderName,
            roomId: data.room || "",
            message: data.message || ""
          }
        }).catch(err => console.error("Push dispatch error:", err.message));
      }
    } catch (err) {
      console.log("DB Error:", err);
    }
  });

  socket.on("update_task", (data) => {
    io.to(data.roomId).emit("task_updated");
  });

  socket.on("new_wishlist_item", (data) => {
    socket.to(data.roomId).emit("wishlist_updated", {
      message: "Partner ne Wishlist mein kuch naya dala hai! 🎁",
      item: data.item,
    });
  });

  socket.on("delete_wishlist_item", (data) => {
    socket.to(data.roomId).emit("wishlist_updated");
  });

  socket.on("initiate_typing_game", (data) => {
    io.to(data.roomId).emit("start_typing_game", { sentence: data.sentence });
  });

  socket.on("typing_progress", (data) => {
    socket.to(data.roomId).emit("partner_typing_progress", data);
  });

  socket.on("initiate_reaction_game", (data) => {
    if (!data?.roomId) return;
    io.to(data.roomId).emit("start_reaction_game", { delayMs: data.delayMs });
  });

  socket.on("send_reaction_score", (data) => {
    socket.to(data.roomId).emit("partner_reaction_score", data);
  });

  const handleVoiceNoteBroadcast = (data) => {
    if (!data) return;
    const room = data.roomId || data.room;
    let recipientId = data.receiverId || data.to;
    if (!recipientId && room && typeof room === 'string' && room.includes('_')) {
      const parts = room.split('_');
      recipientId = parts.find(id => id && String(id) !== String(data.sender));
    }
    if (recipientId && room) {
      socket.to(room).to(String(recipientId)).emit("receive_voice_note", data);
    } else if (room) {
      socket.to(room).emit("receive_voice_note", data);
    }
  };

  socket.on("new_voice_note", handleVoiceNoteBroadcast);
  socket.on("send_voice_note", handleVoiceNoteBroadcast);

  socket.on("voice_note_reaction", (data) => {
    socket.to(data.roomId).emit("voice_reaction_update", data);
  });

  socket.on("initiate_memory_game", (data) => {
    io.to(data.roomId).emit("start_memory_game", {
      cards: data.cards,
      starter: data.starter,
    });
  });

  socket.on("card_flip", (data) => {
    socket.to(data.roomId).emit("partner_card_flip", { cardId: data.cardId });
  });

  socket.on("no_match_turn_change", (data) => {
    socket.to(data.roomId).emit("turn_change");
  });

  socket.on("universe_pin_added", (data) => {
    socket.to(data.roomId).emit("universe_pin_added");
  });

  socket.on("memory_score_update", (data) => {
    socket.to(data.roomId).emit("partner_score_sync", {
      score: data.score,
      matchedIds: data.matchedIds,
    });
  });

  socket.on("send_chess_move", (data) => {
    if (
      !data ||
      !data.roomId ||
      !data.move ||
      !data.move.from ||
      !data.move.to
    ) {
      return;
    }
    socket.to(data.roomId).emit("receive_chess_move", data.move);
  });

  socket.on("restart_chess_request", (data) => {
    if (!data || !data.roomId) return;
    io.to(data.roomId).emit("restart_chess_game");
  });

  socket.on("send_call_signal", (data) => {
    if (!data) return;
    let recipientId = data.to || data.receiverId;
    if (!recipientId && data.roomId && typeof data.roomId === 'string' && data.roomId.includes('_')) {
      const parts = data.roomId.split('_');
      recipientId = parts.find(id => id && String(id) !== String(data.from || data.callerId));
    }
    if (!recipientId) {
      console.warn("send_call_signal: Missing recipientId, data was:", data);
      return;
    }

    io.to(String(recipientId)).emit("incoming_call_signal", {
      from: data.from || data.callerId,
      callerId: data.from || data.callerId,
      type: data.type,
      roomId: data.roomId,
      senderName: data.senderName
    });

    // Send FCM push notification for incoming call (rings even when app is killed)
    const senderName = data.senderName || "Partner";
    sendPushNotification({
      toUserId: String(recipientId),
      title: `Incoming ${data.type === "video" ? "Video" : "Audio"} Call 📞`,
      body: `${senderName} is calling you! Tap to answer.`,
      data: {
        type: "call",
        callType: data.type || "video",
        roomId: data.roomId || "",
        callerId: data.from || data.callerId || "",
        senderName: senderName
      }
    }).catch(err => console.error("Call push dispatch error:", err.message));
  });

  socket.on("accept_call_signal", (data) => {
    if (!data) return;
    const toId = data.to || data.receiverId;
    if (toId) io.to(String(toId)).emit("call_accepted_signal", { from: data.from });
  });

  socket.on("decline_call_signal", (data) => {
    if (!data) return;
    const toId = data.to || data.receiverId;
    if (toId) io.to(String(toId)).emit("call_declined_signal", { from: data.from, reason: data.reason });
  });

  socket.on("end_call_signal", (data) => {
    if (!data) return;
    const toId = data.to || data.receiverId;
    if (toId) io.to(String(toId)).emit("call_ended_signal", { from: data.from });
  });

  socket.on("send_anniversary_toast", (data) => {
    if (!data || !data.roomId) return;
    io.to(data.roomId).emit("receive_anniversary_toast", {
      senderName: data.senderName
    });
  });

  socket.on("send_anniversary_letter", (data) => {
    if (!data || !data.roomId) return;
    io.to(data.roomId).emit("receive_anniversary_letter", {
      senderName: data.senderName,
      letter: data.letter
    });
    const parts = String(data.roomId).split("_");
    const recipientId = data.partnerId || parts.find(id => id && String(id) !== String(socket.userId || data.senderId || ""));
    if (recipientId) {
      sendPushNotification({
        toUserId: recipientId,
        title: "1-Year Anniversary Love Letter 💌",
        body: `${data.senderName || "Partner"} wrote a secret anniversary letter for you!`,
        data: { type: "love", roomId: data.roomId }
      }).catch(() => {});
    }
  });

  socket.on("typing", (data) => {
    socket.to(data.room).emit("display_typing", data);
  });

  socket.on("send_msg_reaction", async (data) => {
    try {
      if (!data?.room) return;
      socket.to(data.room).emit("receive_msg_reaction", data);
      if (data.messageId) {
        const msg = await Message.findById(data.messageId);
        if (msg) {
          msg.reactions = [
            ...(msg.reactions || []).filter(r => String(r.userId) !== String(data.userId)),
            { emoji: data.emoji, userId: String(data.userId) }
          ];
          await msg.save();
        }
      }
    } catch (err) {
      console.error("Message reaction error:", err.message);
    }
  });

  socket.on("new_calendar_event", (data) => {
    socket.to(data.roomId).emit("calendar_updated");
  });

  socket.on("send_nudge", (data) => {
    if (!data?.roomId) return;
    socket.to(data.roomId).emit("receive_nudge", {
      senderName: data.senderName,
    });
    const parts = String(data.roomId).split("_");
    const recipientId = data.partnerId || parts.find(id => id && String(id) !== String(socket.userId || data.senderId || ""));
    if (recipientId) {
      sendPushNotification({
        toUserId: recipientId,
        title: "Partner Hug ❤️",
        body: `${data.senderName || "Partner"} sent you a warm virtual hug! 🤗`,
        data: { type: "hug", roomId: data.roomId }
      }).catch(() => {});
    }
  });

  socket.on("update_location", (data) => {
    if (!data?.roomId) return;
    socket.to(data.roomId).emit("location_updated", data);
  });

  socket.on("avatar_updated", (data) => {
    if (!data?.partnerId) return;
    socket.to(data.partnerId).emit("partner_avatar_updated");
  });

  socket.on("mood_updated", (data) => {
    const payload = { mood: data?.mood };
    if (data?.roomId) socket.to(data.roomId).emit("partner_mood_updated", payload);
    if (data?.partnerId) {
      socket.to(data.partnerId).emit("partner_mood_updated", payload);
      sendPushNotification({
        toUserId: data.partnerId,
        title: "Partner Mood Update 😊",
        body: `Partner is feeling ${data?.mood || "a new mood"}!`,
        data: { type: "mood", roomId: data?.roomId || "" }
      }).catch(() => {});
    }
  });

  socket.on("anniversary_updated", (data) => {
    socket.to(data.roomId).emit("partner_mood_updated");
    socket.to(data.partnerId).emit("partner_mood_updated");
  });

  // LUDO EVENTS
  socket.on("ludo_roll", (data) => {
    socket.to(data.roomId).emit("ludo_rolled", {
      color: data.color,
      value: data.value,
      movable: data.movable,
    });
  });

  socket.on("ludo_move", (data) => {
    socket
      .to(data.roomId)
      .emit("ludo_moved", { tokens: data.tokens, turn: data.turn });
  });

  socket.on("ludo_winner", (data) => {
    socket.to(data.roomId).emit("ludo_winner", { color: data.color });
  });

  socket.on("ludo_reset", (data) => {
    io.to(data.roomId).emit("ludo_reset");
  });

  socket.on("join_ludo", (data) => {
    socket.join(data.roomId);
  });
  socket.on("register_peer", (data) => {
    // Store peer ID for this user
    socket.peerId = data.peerId;
    socket.userId = data.userId;
  });

  socket.on("get_peer_id", (data) => {
    // Find partner's socket and get their peer ID
    const partnerSocket = [...io.sockets.sockets.values()].find(
      (s) => s.userId === data.partnerId,
    );

    if (partnerSocket) {
      socket.emit("partner_peer_id", { peerId: partnerSocket.peerId });
    } else {
      socket.emit("partner_peer_id", { peerId: null });
    }
  });

  // 👇 YOUTUBE EVENTS KO ANDAR (UPAR) MOVE KAR DIYA 👇
  socket.on("change_video", (data) => {
    socket.to(data.roomId).emit("video_changed", data);
  });

  socket.on("play_video", (data) => {
    socket.to(data.roomId).emit("video_played", data);
  });

  socket.on("pause_video", (data) => {
    socket.to(data.roomId).emit("video_paused");
  });

  socket.on("seek_video", (data) => {
    socket.to(data.roomId).emit("video_seeked", data);
  });

  socket.on("start_cinema_stream", (data) => {
    socket.to(data.roomId).emit("cinema_stream_started", data);
  });

  socket.on("request_cinema_stream", (data) => {
    socket.to(data.roomId).emit("cinema_stream_requested", data);
  });

  socket.on("end_cinema_stream", (data) => {
    socket.to(data.roomId).emit("cinema_stream_ended", data);
  });

  socket.on("send_cinema_reaction", (data) => {
    socket.to(data.roomId).emit("receive_cinema_reaction", data);
  });

  socket.on("send_cinema_message", (data) => {
    if (!data?.roomId) return;
    socket.to(data.roomId).emit("receive_cinema_message", data);
  });

  socket.on('order_placed', (data) => {
    socket.to(data.roomId).emit('order_placed', { 
      placedBy: data.placedBy,
      platform: data.platform,
      items: data.items
    });
  });

  // --- COUPLE QUIZ EVENTS ---
  socket.on("send_quiz_answer", (data) => {
    socket.to(data.roomId).emit("partner_quiz_answer", {
      userId: data.userId,
      optionIndex: data.optionIndex
    });
  });

  socket.on("sync_quiz_round", (data) => {
    socket.to(data.roomId).emit("quiz_round_sync", {
      myScore: data.partnerScore,
      partnerScore: data.myScore
    });
  });

  socket.on("trigger_next_quiz_round", (data) => {
    socket.to(data.roomId).emit("quiz_next_round_trigger", {
      nextRound: data.nextRound
    });
  });

  socket.on("quiz_game_over", (data) => {
    socket.to(data.roomId).emit("quiz_game_over_sync");
  });

  socket.on("trigger_quiz_reset", (data) => {
    if (!data?.roomId) return;
    socket.to(data.roomId).emit("quiz_reset_trigger");
  });

  // --- TIC-TAC-TOE (LOVE GRID) EVENTS ---
  socket.on("ttt_move", (data) => {
    if (!data?.roomId) return;
    socket.to(data.roomId).emit("ttt_move", data);
  });

  socket.on("ttt_reset", (data) => {
    if (!data?.roomId) return;
    io.to(data.roomId).emit("ttt_reset", { starter: data.starter });
  });

  // --- WOULD YOU RATHER EVENTS ---
  socket.on("wyr_pick", (data) => {
    if (!data?.roomId) return;
    socket.to(data.roomId).emit("wyr_partner_pick", data);
  });

  socket.on("wyr_next", (data) => {
    if (!data?.roomId) return;
    io.to(data.roomId).emit("wyr_next_round", { nextRound: data.nextRound });
  });

  socket.on("wyr_reset", (data) => {
    if (!data?.roomId) return;
    io.to(data.roomId).emit("wyr_reset_game");
  });

  // --- COUPLE BEATS MUSIC EVENTS ---
  socket.on("beats_play", (data) => {
    socket.to(data.roomId).emit("beats_play_sync", {
      trackIdx: data.trackIdx,
      currentTime: data.currentTime
    });
  });

  socket.on("beats_pause", (data) => {
    socket.to(data.roomId).emit("beats_pause_sync");
  });

  socket.on("beats_change_track", (data) => {
    socket.to(data.roomId).emit("beats_track_sync", {
      trackIdx: data.trackIdx
    });
  });

  // --- VIRTUAL TOUCH EVENTS ---
  socket.on("touch_move", (data) => {
    socket.to(data.roomId).emit("partner_touch_move", {
      userId: data.userId,
      nx: data.nx,
      ny: data.ny
    });
  });

  socket.on("touch_end", (data) => {
    socket.to(data.roomId).emit("partner_touch_end");
  });

  // --- LOVE DOODLE BOARD SOCKET EVENTS ---
  socket.on("draw_stroke", (data) => {
    if (!data || !data.roomId) return;
    socket.to(data.roomId).emit("draw_stroke", data);
  });

  socket.on("cursor_move", (data) => {
    if (!data || !data.roomId) return;
    socket.to(data.roomId).emit("cursor_move", data);
  });

  socket.on("canvas_clear", (data) => {
    if (!data || !data.roomId) return;
    io.to(data.roomId).emit("canvas_clear");
  });

  socket.on("doodle_saved", (data) => {
    if (!data || !data.roomId) return;
    io.to(data.roomId).emit("doodle_saved", data);
  });

  socket.on("stroke_undo", (data) => {
    if (!data || !data.roomId) return;
    socket.to(data.roomId).emit("stroke_undo");
  });

  socket.on("stamp_place", (data) => {
    if (!data || !data.roomId) return;
    socket.to(data.roomId).emit("stamp_place", data);
  });

  socket.on("disconnect", () => {
    console.log("A user disconnected:", socket.id);
    if (socket.userId && activeUsers.has(socket.userId)) {
      const userSockets = activeUsers.get(socket.userId);
      userSockets.delete(socket.id);
      if (userSockets.size === 0) {
        activeUsers.delete(socket.userId);
        io.emit("user_presence_change", {
          userId: socket.userId,
          isOnline: false,
          lastSeen: new Date()
        });
        console.log(`User ${socket.userId} went offline`);
        
      }
    }
  });
}); 

const PORT = process.env.PORT || 8000;
server.listen(PORT, () => {
  console.log(`🚀 Server started on port ${PORT}`);
});

module.exports = { io };
