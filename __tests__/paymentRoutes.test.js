import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const crypto = require('crypto');
const User = require('../models/User');

const ordersCreateMock = vi.fn();
const ordersFetchMock = vi.fn();
const razorpayModulePath = require.resolve('razorpay');
require.cache[razorpayModulePath] = {
  id: razorpayModulePath,
  filename: razorpayModulePath,
  loaded: true,
  exports: function MockRazorpay() {
    this.orders = { create: ordersCreateMock, fetch: ordersFetchMock };
  },
};

const serverMod = require('../server');
const paymentRoutes = require('../routes/paymentRoutes');

function createTestApp(userId = 'user-1') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = userId;
    next();
  });
  app.use('/', paymentRoutes);
  return app;
}

function signRazorpay(orderId, paymentId, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

describe('paymentRoutes', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.PROMO_CODE;
    ordersCreateMock.mockReset();
    ordersFetchMock.mockReset();
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('POST /create-order', () => {
    it('returns 503 when Razorpay keys are not configured', async () => {
      const res = await request(createTestApp()).post('/create-order').send({ planId: 'monthly' });

      expect(res.status).toBe(503);
      expect(res.body.configured).toBe(false);
    });

    it('creates a monthly INR order (9900 paise) and defaults unknown planId to monthly', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockResolvedValue({ id: 'order_m1', amount: 9900, currency: 'INR' });

      const res = await request(createTestApp('user-1'))
        .post('/create-order')
        .send({ planId: 'unknown-plan' });

      expect(res.status).toBe(200);
      expect(ordersCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 9900,
          currency: 'INR',
          notes: { userId: 'user-1', planId: 'monthly' },
        })
      );
      expect(res.body).toEqual({
        configured: true,
        keyId: 'rzp_test_key',
        orderId: 'order_m1',
        amount: 9900,
        currency: 'INR',
        planName: 'Love-Verse Plus Monthly',
      });
    });

    it('creates a yearly INR order (49900 paise)', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockResolvedValue({ id: 'order_y1', amount: 49900, currency: 'INR' });

      const res = await request(createTestApp('user-1'))
        .post('/create-order')
        .send({ planId: 'yearly' });

      expect(res.status).toBe(200);
      expect(ordersCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 49900,
          currency: 'INR',
          notes: { userId: 'user-1', planId: 'yearly' },
        })
      );
      expect(res.body.planName).toBe('Love-Verse Plus Yearly');
    });

    it('returns 500 when Razorpay order creation throws', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockRejectedValue(new Error('Razorpay down'));

      const res = await request(createTestApp()).post('/create-order').send({ planId: 'monthly' });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Could not create payment order' });
    });
  });

  describe('POST /verify', () => {
    it('returns 400 when secret or required Razorpay fields are missing', async () => {
      const noSecretRes = await request(createTestApp()).post('/verify').send({
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig_1',
      });
      expect(noSecretRes.status).toBe(400);

      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      const missingFieldsRes = await request(createTestApp()).post('/verify').send({
        razorpay_order_id: 'ord_1',
      });
      expect(missingFieldsRes.status).toBe(400);
      expect(missingFieldsRes.body).toEqual({ message: 'Invalid payment verification payload' });
    });

    it('returns 400 and does not update user when signature is invalid', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate');

      const res = await request(createTestApp()).post('/verify').send({
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'invalid-signature',
        planId: 'monthly',
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Payment signature verification failed!' });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('unlocks monthly Plus for both user and partner and emits premium_unlocked on valid signature', async () => {
      vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z').getTime() });
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      const updateSpy = vi
        .spyOn(User, 'findByIdAndUpdate')
        .mockResolvedValueOnce({ _id: 'user-1', partnerId: 'partner-2' })
        .mockResolvedValueOnce({});
      const emitMock = vi.fn();
      const toSpy = vi.spyOn(serverMod.io, 'to').mockReturnValue({ emit: emitMock });
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('user-1')).post('/verify').send({
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
        planId: 'monthly',
      });

      const expectedExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        isPremium: true,
        premiumPlan: 'monthly',
      });
      expect(updateSpy).toHaveBeenNthCalledWith(
        1,
        'user-1',
        { isPremium: true, premiumPlan: 'monthly', premiumExpiresAt: expectedExpiry },
        { new: true }
      );
      expect(updateSpy).toHaveBeenNthCalledWith(2, 'partner-2', {
        isPremium: true,
        premiumPlan: 'monthly',
        premiumExpiresAt: expectedExpiry,
      });
      expect(toSpy).toHaveBeenCalledWith('user-1');
      expect(toSpy).toHaveBeenCalledWith('partner-2');
      expect(emitMock).toHaveBeenCalledWith(
        'premium_unlocked',
        expect.objectContaining({ isPremium: true, premiumPlan: 'monthly' })
      );
    });

    it('returns 500 when database update fails during verification', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(User, 'findByIdAndUpdate').mockRejectedValue(new Error('DB error'));
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('user-1')).post('/verify').send({
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
        planId: 'monthly',
      });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Payment verification error' });
    });

    // known bug: /verify trusts client-supplied planId instead of checking the Razorpay order's notes.planId or paid amount
    it.fails('rejects upgrading a monthly Razorpay order to yearly via client planId', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersFetchMock.mockResolvedValue({
        id: 'ord_monthly',
        amount: 9900,
        notes: { userId: 'user-1', planId: 'monthly' },
      });
      const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
      const sig = signRazorpay('ord_monthly', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('user-1')).post('/verify').send({
        razorpay_order_id: 'ord_monthly',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
        planId: 'yearly',
      });

      expect(res.status).toBe(400);
      expect(updateSpy).not.toHaveBeenCalled();
    });
  });

  describe('POST /redeem-promo', () => {
    it('returns 400 when PROMO_CODE env var is unset', async () => {
      const res = await request(createTestApp()).post('/redeem-promo').send({ code: 'LOVEVERSE100' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Invalid promo code!' });
    });

    it('returns 400 when submitted promo code is empty or does not match', async () => {
      process.env.PROMO_CODE = 'TESTPROMO';

      const emptyRes = await request(createTestApp()).post('/redeem-promo').send({ code: '   ' });
      expect(emptyRes.status).toBe(400);

      const wrongRes = await request(createTestApp()).post('/redeem-promo').send({ code: 'WRONG' });
      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body).toEqual({ message: 'Invalid promo code!' });
    });

    it('grants yearly Plus for both partners case-insensitively on valid promo code', async () => {
      process.env.PROMO_CODE = 'TESTPROMO';
      const updateSpy = vi
        .spyOn(User, 'findByIdAndUpdate')
        .mockResolvedValueOnce({ _id: 'user-1', partnerId: null });
      const emitMock = vi.fn();
      vi.spyOn(serverMod.io, 'to').mockReturnValue({ emit: emitMock });

      const res = await request(createTestApp('user-1'))
        .post('/redeem-promo')
        .send({ code: '  testpromo  ' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        isPremium: true,
        premiumPlan: 'yearly',
      });
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(emitMock).toHaveBeenCalledWith(
        'premium_unlocked',
        expect.objectContaining({ isPremium: true, premiumPlan: 'yearly' })
      );
    });

    it('returns 500 when database update fails during promo redemption', async () => {
      process.env.PROMO_CODE = 'TESTPROMO';
      vi.spyOn(User, 'findByIdAndUpdate').mockRejectedValue(new Error('DB write fail'));

      const res = await request(createTestApp('user-1'))
        .post('/redeem-promo')
        .send({ code: 'TESTPROMO' });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ message: 'Could not redeem promo code' });
    });
  });
});
