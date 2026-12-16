const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const dotenv = require("dotenv");
const cors = require("cors");
const connectDB = require("./config/db");
const authRoutes = require("./routes/authRoutes");
// --- FIX: '../' ko hata kar './' kiya kyunki server.js aur models same level par hain ---
const mongoose = require("mongoose");
const Message = require("./models/Message");
const User = require("./models/User");
const eventRoutes = require("./routes/event.routes");
const { sendPushNotification } = require("./services/pushService");
const { verifyToken, verifyRoomAccess, rateLimiter, securityHeaders } = require("./middleware/authMiddleware");

dotenv.config();
if (require.main === module) {
  connectDB();
}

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

const jwt = require("jsonwebtoken");
const activeCinemaStreams = new Map(); // roomId -> { ...streamData, socketId }
const JWT_SECRET = process.env.JWT_SECRET || "merapyarsabsepyara123";

// SEC-03: Authenticate Socket.IO connections via JWT when provided
io.use(async (socket, next) => {
  const token = socket.handshake?.auth?.token;
  if (!token) {
    return next(new Error("Unauthorized: Missing socket auth token"));
  }
  try {
    const decoded = jwt.verify(String(token), JWT_SECRET);
    socket.authUserId = String(decoded.id);
    let resolvedName =
      typeof decoded.name === "string" && decoded.name.trim() ? decoded.name.trim() : null;
    if (
      !resolvedName &&
      mongoose.connection.readyState === 1 &&
      mongoose.Types.ObjectId.isValid(socket.authUserId)
    ) {
      try {
        const userDoc = await User.findById(socket.authUserId).select("name").lean();
        if (userDoc?.name) {
          resolvedName = String(userDoc.name);
        }
      } catch {
        // Fall back to default name if lookup fails
      }
    }
    socket.authUserName = resolvedName || "Partner";
    return next();
  } catch (err) {
    return next(new Error("Unauthorized: Invalid socket auth token"));
  }
});

const CINEMA_RATE_WINDOW_MS = 10000;
const CINEMA_RATE_MAX_EVENTS = 20;

const isCinemaRateLimited = (socket) => {
  const now = Date.now();
  const cutoff = now - CINEMA_RATE_WINDOW_MS;
  if (!Array.isArray(socket._cinemaRateHits)) {
    socket._cinemaRateHits = [];
  }
  const recent = socket._cinemaRateHits.filter((ts) => ts > cutoff);
  if (recent.length >= CINEMA_RATE_MAX_EVENTS) {
    socket._cinemaRateHits = recent;
    return true;
  }
  recent.push(now);
  socket._cinemaRateHits = recent;
  return false;
};

const isRoomMember = (socket, roomId) => {
  if (!roomId || !socket.authUserId) return false;
  const parts = String(roomId).split("_");
  return parts.length >= 2 && parts.includes(socket.authUserId);
};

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
    const uId = socket.authUserId || (userId ? String(userId) : null);
    if (!uId) return;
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
    if (!isRoomMember(socket, roomId)) return;
    socket.join(roomId);
    console.log(`User joined chat room: ${roomId}`);
    const activeStream = activeCinemaStreams.get(roomId);
    if (activeStream && activeStream.socketId !== socket.id) {
      socket.emit("cinema_stream_started", activeStream);
    }
  });

  socket.on("leave_chat", (roomId) => {
    if (!roomId) return;
    socket.leave(roomId);
    console.log(`User left chat room: ${roomId}`);
  });

  socket.on("send_message", async (data) => {
    try {
      if (!data) return;
      if (data.room && !isRoomMember(socket, data.room)) return;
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
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("task_updated");
  });

  socket.on("new_wishlist_item", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("wishlist_updated", {
      message: "Partner ne Wishlist mein kuch naya dala hai! 🎁",
      item: data.item,
    });
  });

  socket.on("delete_wishlist_item", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("wishlist_updated");
  });

  socket.on("initiate_typing_game", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("start_typing_game", { sentence: data.sentence });
  });

  socket.on("typing_progress", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_typing_progress", data);
  });

  socket.on("initiate_reaction_game", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("start_reaction_game", { delayMs: data.delayMs });
  });

  socket.on("send_reaction_score", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_reaction_score", data);
  });

  const handleVoiceNoteBroadcast = (data) => {
    if (!data) return;
    const room = data.roomId || data.room;
    if (!isRoomMember(socket, room)) return;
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
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("voice_reaction_update", data);
  });

  socket.on("initiate_memory_game", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("start_memory_game", {
      cards: data.cards,
      starter: data.starter,
    });
  });

  socket.on("card_flip", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_card_flip", { cardId: data.cardId });
  });

  socket.on("no_match_turn_change", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("turn_change");
  });

  socket.on("universe_pin_added", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("universe_pin_added");
  });

  socket.on("memory_score_update", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_score_sync", {
      score: data.score,
      matchedIds: data.matchedIds,
    });
  });

  socket.on("send_chess_move", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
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
    if (!isRoomMember(socket, data?.roomId)) return;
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
      console.warn("send_call_signal: Missing recipientId", {
        type: data.type || null,
        hasRoomId: Boolean(data.roomId)
      });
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
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("receive_anniversary_toast", {
      senderName: data.senderName
    });
  });

  socket.on("send_anniversary_letter", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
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
    if (!isRoomMember(socket, data?.room)) return;
    socket.to(data.room).emit("display_typing", data);
  });

  socket.on("send_msg_reaction", async (data) => {
    try {
      if (!isRoomMember(socket, data?.room)) return;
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
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("calendar_updated");
  });

  socket.on("send_nudge", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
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
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("location_updated", data);
  });

  socket.on("avatar_updated", (data) => {
    if (!data?.partnerId) return;
    socket.to(data.partnerId).emit("partner_avatar_updated");
  });

  socket.on("mood_updated", (data) => {
    const payload = { mood: data?.mood };
    if (data?.roomId && isRoomMember(socket, data.roomId)) socket.to(data.roomId).emit("partner_mood_updated", payload);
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
    if (data?.roomId && isRoomMember(socket, data.roomId)) socket.to(data.roomId).emit("partner_mood_updated");
    socket.to(data.partnerId).emit("partner_mood_updated");
  });

  // LUDO EVENTS
  socket.on("ludo_roll", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("ludo_rolled", {
      color: data.color,
      value: data.value,
      movable: data.movable,
    });
  });

  socket.on("ludo_move", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket
      .to(data.roomId)
      .emit("ludo_moved", { tokens: data.tokens, turn: data.turn });
  });

  socket.on("ludo_winner", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("ludo_winner", { color: data.color });
  });

  socket.on("ludo_reset", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("ludo_reset");
  });

  socket.on("join_ludo", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.join(data.roomId);
  });
  // --- WATCH TOGETHER & CINEMA SIGNALING (SEC-03, SEC-05) ---
  socket.on("change_video", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("video_changed", data);
  });

  socket.on("play_video", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("video_played", data);
  });

  socket.on("pause_video", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("video_paused", data);
  });

  socket.on("seek_video", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("video_seeked", data);
  });

  socket.on("start_cinema_stream", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    activeCinemaStreams.set(data.roomId, { ...data, socketId: socket.id });
    socket.to(data.roomId).emit("cinema_stream_started", data);
  });

  socket.on("request_cinema_stream", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    const activeStream = activeCinemaStreams.get(data.roomId);
    if (activeStream && activeStream.socketId !== socket.id) {
      socket.emit("cinema_stream_started", activeStream);
    }
    socket.to(data.roomId).emit("cinema_stream_requested", data);
  });

  socket.on("end_cinema_stream", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    activeCinemaStreams.delete(data.roomId);
    socket.to(data.roomId).emit("cinema_stream_ended", data);
  });

  socket.on("send_cinema_reaction", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    if (isCinemaRateLimited(socket)) return;
    socket.to(data.roomId).emit("receive_cinema_reaction", {
      ...data,
      senderName: socket.authUserName,
      emoji: typeof data.emoji === "string" ? data.emoji.slice(0, 8) : "❤️",
    });
  });

  socket.on("send_cinema_message", (data) => {
    if (!isRoomMember(socket, data?.roomId) || typeof data?.message !== "string") return;
    if (isCinemaRateLimited(socket)) return;
    const cleanMessage = data.message.trim().slice(0, 1000);
    if (!cleanMessage) return;
    socket.to(data.roomId).emit("receive_cinema_message", {
      ...data,
      sender: socket.authUserId,
      senderName: socket.authUserName,
      message: cleanMessage,
    });
  });

  socket.on('order_placed', (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit('order_placed', { 
      placedBy: data.placedBy,
      platform: data.platform,
      items: data.items
    });
  });

  socket.on('wishlist_updated', (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit('wishlist_updated');
  });

  // --- COUPLE QUIZ EVENTS ---
  socket.on("send_quiz_answer", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_quiz_answer", {
      userId: data.userId,
      optionIndex: data.optionIndex
    });
  });

  socket.on("sync_quiz_round", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("quiz_round_sync", {
      myScore: data.partnerScore,
      partnerScore: data.myScore
    });
  });

  socket.on("trigger_next_quiz_round", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("quiz_next_round_trigger", {
      nextRound: data.nextRound
    });
  });

  socket.on("quiz_game_over", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("quiz_game_over_sync");
  });

  socket.on("trigger_quiz_reset", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("quiz_reset_trigger");
  });

  // --- TIC-TAC-TOE (LOVE GRID) EVENTS ---
  socket.on("ttt_move", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("ttt_move", data);
  });

  socket.on("ttt_reset", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("ttt_reset", { starter: data.starter });
  });

  // --- WOULD YOU RATHER EVENTS ---
  socket.on("wyr_pick", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("wyr_partner_pick", data);
  });

  socket.on("wyr_next", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("wyr_next_round", { nextRound: data.nextRound });
  });

  socket.on("wyr_reset", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("wyr_reset_game");
  });

  // --- COUPLE BEATS MUSIC EVENTS ---
  socket.on("beats_play", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("beats_play_sync", {
      trackIdx: data.trackIdx,
      currentTime: data.currentTime
    });
  });

  socket.on("beats_pause", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("beats_pause_sync");
  });

  socket.on("beats_change_track", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("beats_track_sync", {
      trackIdx: data.trackIdx
    });
  });

  // --- VIRTUAL TOUCH EVENTS ---
  socket.on("touch_move", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_touch_move", {
      userId: data.userId,
      nx: data.nx,
      ny: data.ny
    });
  });

  socket.on("touch_end", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("partner_touch_end");
  });

  // --- LOVE DOODLE BOARD SOCKET EVENTS ---
  socket.on("draw_stroke", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("draw_stroke", data);
  });

  socket.on("cursor_move", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("cursor_move", data);
  });

  socket.on("canvas_clear", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("canvas_clear");
  });

  socket.on("doodle_saved", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    io.to(data.roomId).emit("doodle_saved", data);
  });

  socket.on("stroke_undo", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("stroke_undo");
  });

  socket.on("stamp_place", (data) => {
    if (!isRoomMember(socket, data?.roomId)) return;
    socket.to(data.roomId).emit("stamp_place", data);
  });

  socket.on("disconnect", () => {
    console.log("A user disconnected:", socket.id);
    for (const [roomId, streamInfo] of activeCinemaStreams.entries()) {
      if (streamInfo.socketId === socket.id) {
        activeCinemaStreams.delete(roomId);
        io.to(roomId).emit("cinema_stream_ended", { roomId });
      }
    }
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
if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`🚀 Server started on port ${PORT}`);
  });
}

module.exports = { app, server, io };
