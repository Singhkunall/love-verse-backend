// models/Message.js
const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  room: String,
  sender: String,
  senderName: String,
  message: String,
  time: String,
  isImage: { type: Boolean, default: false },
  isVideo: { type: Boolean, default: false },
  isVoiceNote: { type: Boolean, default: false },
  isDisappearing: { type: Boolean, default: false },
  expireAt: { type: Date, default: null, index: { expires: 0 } },
  replyTo: {
    senderName: String,
    text: String,
  },
  reactions: [
    {
      emoji: String,
      userId: String,
    },
  ],
}, { timestamps: true });

module.exports = mongoose.model('Message', messageSchema);