const express = require('express');
const crypto = require('crypto');
const Razorpay = require('razorpay');
const User = require('../models/User');
const ProcessedPayment = require('../models/ProcessedPayment');

const router = express.Router();

const PLANS = {
  monthly: { id: 'monthly', name: 'Love-Verse Plus Monthly', amountPaise: 9900, days: 30 },
  yearly: { id: 'yearly', name: 'Love-Verse Plus Yearly', amountPaise: 49900, days: 365 },
};

async function grantCouplePremium(userId, planId, paymentId = null) {
  const plan = PLANS[planId] || PLANS.monthly;
  const expiresAt = new Date(Date.now() + plan.days * 24 * 60 * 60 * 1000);
  const updateFields = { isPremium: true, premiumPlan: plan.id, premiumExpiresAt: expiresAt };
  if (paymentId) {
    updateFields.lastRazorpayPaymentId = paymentId;
  }

  const user = await User.findByIdAndUpdate(
    userId,
    updateFields,
    { new: true }
  );

  if (user && user.partnerId) {
    await User.findByIdAndUpdate(user.partnerId, {
      isPremium: true,
      premiumPlan: plan.id,
      premiumExpiresAt: expiresAt,
    });
  }

  try {
    const { io } = require('../server');
    const payload = { isPremium: true, premiumPlan: plan.id, premiumExpiresAt: expiresAt };
    io.to(String(userId)).emit('premium_unlocked', payload);
    if (user?.partnerId) {
      io.to(String(user.partnerId)).emit('premium_unlocked', payload);
    }
  } catch (e) {}

  return { user, expiresAt, planId: plan.id };
}

// Create Razorpay order
router.post('/create-order', async (req, res) => {
  try {
    const { planId = 'monthly' } = req.body;
    const plan = PLANS[planId] || PLANS.monthly;
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      return res.status(503).json({
        configured: false,
        message: 'Razorpay keys not configured on server yet. Use a promo code or add RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET.',
      });
    }

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const order = await razorpay.orders.create({
      amount: plan.amountPaise,
      currency: 'INR',
      receipt: `lv_${req.userId}_${Date.now()}`.slice(0, 40),
      notes: { userId: String(req.userId), planId: plan.id },
    });

    res.json({
      configured: true,
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      planName: plan.name,
    });
  } catch (err) {
    console.error('Razorpay create-order error:', err.message);
    res.status(500).json({ message: 'Could not create payment order' });
  }
});

// Verify Razorpay payment signature and unlock Premium for both partners
router.post('/verify', async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ message: 'Invalid payment verification payload' });
    }

    const generated = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (generated !== razorpay_signature) {
      return res.status(400).json({ message: 'Payment signature verification failed!' });
    }

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const order = await razorpay.orders.fetch(razorpay_order_id);
    if (!order) {
      return res.status(400).json({ message: 'Payment order not found' });
    }

    if (order.notes?.userId && String(order.notes.userId) !== String(req.userId)) {
      return res.status(403).json({ message: 'Order does not belong to this user' });
    }

    const resolvedPlanId =
      order.notes?.planId && PLANS[order.notes.planId]
        ? order.notes.planId
        : Number(order.amount) >= PLANS.yearly.amountPaise
          ? 'yearly'
          : 'monthly';

    try {
      await ProcessedPayment.create({
        paymentId: razorpay_payment_id,
        userId: req.userId,
        orderId: razorpay_order_id,
        planId: resolvedPlanId,
      });
    } catch (claimErr) {
      if (claimErr?.code === 11000) {
        return res.status(400).json({ message: 'Payment already verified' });
      }
      throw claimErr;
    }

    let result;
    try {
      result = await grantCouplePremium(req.userId, resolvedPlanId, razorpay_payment_id);
    } catch (grantErr) {
      await ProcessedPayment.deleteOne({ paymentId: razorpay_payment_id }).catch(() => {});
      throw grantErr;
    }
    res.json({
      success: true,
      isPremium: true,
      premiumPlan: result.planId,
      premiumExpiresAt: result.expiresAt,
      message: 'Love-Verse Plus unlocked for you and your partner! 👑💖',
    });
  } catch (err) {
    console.error('Razorpay verify error:', err.message);
    res.status(500).json({ message: 'Payment verification error' });
  }
});

// Redeem promo / launch code (for client demos or promotional access)
router.post('/redeem-promo', async (req, res) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const validCode = String(process.env.PROMO_CODE || '').trim().toUpperCase();

    if (!validCode || !code || code !== validCode) {
      return res.status(400).json({ message: 'Invalid promo code!' });
    }

    const result = await grantCouplePremium(req.userId, 'yearly');
    res.json({
      success: true,
      isPremium: true,
      premiumPlan: result.planId,
      premiumExpiresAt: result.expiresAt,
      message: 'Promo code applied! Love-Verse Plus unlocked for both partners! 👑✨',
    });
  } catch (err) {
    res.status(500).json({ message: 'Could not redeem promo code' });
  }
});

module.exports = router;
