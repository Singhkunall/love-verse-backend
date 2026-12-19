const mongoose = require('mongoose');

const processedPaymentSchema = new mongoose.Schema(
  {
    paymentId: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    orderId: { type: String, required: true },
    planId: { type: String, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ProcessedPayment', processedPaymentSchema);
