import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const express = require('express');
const request = require('supertest');
const crypto = require('crypto');
const axios = require('axios');
const Wishlist = require('../models/Wishlist');

// Stub Razorpay before loading wishlistRoutes (CommonJS require)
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

const wishlistRoutes = require('../routes/wishlistRoutes');

function createTestApp(userId = 'userA') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (userId !== undefined) {
      req.userId = userId;
    }
    next();
  });
  app.use('/', wishlistRoutes);
  return app;
}

function signRazorpay(orderId, paymentId, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

describe('wishlistRoutes', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    ordersCreateMock.mockReset();
    ordersFetchMock.mockReset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe('GET /search-products', () => {
    it('returns 400 when search query q is missing', async () => {
      const res = await request(createTestApp()).get('/search-products');

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Search term chahiye bhai!' });
    });

    it('URL-encodes query in axios request and returns parsed products from mocked HTML', async () => {
      const html = `
        <div class="s-result-item" data-component-type="s-search-result">
          <h2><span>Rose Gold Watch Gift</span></h2>
          <img class="s-image" src="https://m.media-amazon.com/images/I/watch._AC_UL320_.jpg" />
          <span class="a-price-whole">1,499.</span>
          <span class="a-icon-alt">4.6 out of 5 stars</span>
        </div>
      `;
      const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: html });

      const res = await request(createTestApp())
        .get('/search-products')
        .query({ q: 'a b&c=d' });

      expect(res.status).toBe(200);
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(getSpy.mock.calls[0][0]).toBe('https://www.amazon.in/s?k=a%20b%26c%3Dd');
      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toMatchObject({
        title: 'Rose Gold Watch Gift',
        brand: 'ROSE',
        image: 'https://m.media-amazon.com/images/I/watch.jpg',
        price: 1499,
        rating: 4.6,
        platform: 'Myntra',
      });
    });

    it('skips product cards missing title or price', async () => {
      const html = `
        <div class="s-result-item" data-component-type="s-search-result">
          <img class="s-image" src="https://example.com/no-title.jpg" />
          <span class="a-price-whole">500</span>
        </div>
        <div class="s-result-item" data-component-type="s-search-result">
          <h2><span>No Price Item</span></h2>
          <img class="s-image" src="https://example.com/no-price.jpg" />
        </div>
        <div class="s-result-item" data-component-type="s-search-result">
          <h2><span>Valid Item</span></h2>
          <img class="s-image" src="https://example.com/valid.jpg" />
          <span class="a-price-whole">799</span>
        </div>
      `;
      vi.spyOn(axios, 'get').mockResolvedValue({ data: html });

      const res = await request(createTestApp())
        .get('/search-products')
        .query({ q: 'gift' });

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].title).toBe('Valid Item');
    });

    it('returns empty array when HTML has no matching product cards', async () => {
      vi.spyOn(axios, 'get').mockResolvedValue({ data: '<html><body>No results</body></html>' });

      const res = await request(createTestApp())
        .get('/search-products')
        .query({ q: 'nonexistent' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });

    it('returns 500 when axios request fails', async () => {
      vi.spyOn(axios, 'get').mockRejectedValue(new Error('Network timeout'));

      const res = await request(createTestApp())
        .get('/search-products')
        .query({ q: 'ring' });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Shopping data fetch failed' });
    });
  });

  describe('POST /checkout', () => {
    it('returns 503 when Razorpay is not configured', async () => {
      const res = await request(createTestApp()).post('/checkout').send({ amount: 500 });

      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'Payment gateway is not configured' });
    });

    it('returns 400 when amount is zero, negative, or NaN', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';

      for (const badAmount of [0, -100, 'not-a-number']) {
        const res = await request(createTestApp()).post('/checkout').send({ amount: badAmount });
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ error: 'Valid amount is required' });
      }
      expect(ordersCreateMock).not.toHaveBeenCalled();
    });

    it('returns 200 and converts rupee amount to paise when creating Razorpay order', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockResolvedValue({ id: 'order_123', amount: 25000, currency: 'INR' });

      const res = await request(createTestApp()).post('/checkout').send({ amount: 250 });

      expect(res.status).toBe(200);
      expect(ordersCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 25000, currency: 'INR' })
      );
      expect(res.body).toEqual({
        success: true,
        order: { id: 'order_123', amount: 25000, currency: 'INR' },
      });
    });

    it('accepts numeric string amount ("500") and converts to 50000 paise', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockResolvedValue({ id: 'order_str', amount: 50000, currency: 'INR' });

      const res = await request(createTestApp()).post('/checkout').send({ amount: '500' });

      expect(res.status).toBe(200);
      expect(ordersCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 50000, currency: 'INR' })
      );
    });

    it('rounds decimal rupee amount (99.99) to 9999 paise', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockResolvedValue({ id: 'order_dec', amount: 9999, currency: 'INR' });

      const res = await request(createTestApp()).post('/checkout').send({ amount: 99.99 });

      expect(res.status).toBe(200);
      expect(ordersCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 9999, currency: 'INR' })
      );
    });

    it('returns 500 when Razorpay order creation fails', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      ordersCreateMock.mockRejectedValue(new Error('Razorpay API down'));

      const res = await request(createTestApp()).post('/checkout').send({ amount: 100 });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Razorpay order failed' });
    });

    it('returns 404 when checkout itemId does not exist', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue(null);

      const res = await request(createTestApp('userA')).post('/checkout').send({ itemId: 'missing_1', amount: 100 });

      expect(res.status).toBe(404);
      expect(ordersCreateMock).not.toHaveBeenCalled();
    });

    it('returns 403 when checkout itemId belongs to another room', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({ _id: 'other_1', roomId: 'other1_other2', price: 500 });

      const res = await request(createTestApp('userA')).post('/checkout').send({ itemId: 'other_1', amount: 500 });

      expect(res.status).toBe(403);
      expect(ordersCreateMock).not.toHaveBeenCalled();
    });

    it('uses server item.price and attaches itemId and roomId in Razorpay order notes', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({ _id: 'item_1', roomId: 'userA_userB', price: 1500 });
      ordersCreateMock.mockResolvedValue({ id: 'order_bound', amount: 150000, currency: 'INR' });

      const res = await request(createTestApp('userA')).post('/checkout').send({ itemId: 'item_1', amount: 1 });

      expect(res.status).toBe(200);
      expect(ordersCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 150000,
          currency: 'INR',
          notes: expect.objectContaining({
            itemId: 'item_1',
            roomId: 'userA_userB',
            userId: 'userA',
          }),
        })
      );
    });
  });

  describe('POST /verify', () => {
    it('returns 503 when RAZORPAY_KEY_SECRET is not configured', async () => {
      const res = await request(createTestApp()).post('/verify').send({
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig_1',
      });

      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: 'Payment gateway is not configured' });
    });

    it('returns 400 when required Razorpay verification fields are missing', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';

      const res = await request(createTestApp()).post('/verify').send({
        razorpay_order_id: 'ord_1',
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Missing Razorpay payment verification fields' });
    });

    it('returns 400 and does not call findOneAndUpdate when signature is invalid (same length)', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      const updateSpy = vi.spyOn(Wishlist, 'findOneAndUpdate').mockResolvedValue({});
      const validSig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');
      const wrongSameLenSig = `${validSig[0] === 'a' ? 'b' : 'a'}${validSig.slice(1)}`;

      const res = await request(createTestApp()).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: wrongSameLenSig,
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid payment signature' });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('returns 400 (not 500) when signature has a different length than expected', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      const updateSpy = vi.spyOn(Wishlist, 'findOneAndUpdate').mockResolvedValue({});

      const res = await request(createTestApp()).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'short',
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid payment signature' });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('returns 200 and marks item isOrdered true when signature and order match for own room item', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'item_1',
        roomId: 'userA_userB',
        price: 500,
        isOrdered: false,
      });
      ordersFetchMock.mockResolvedValue({
        id: 'ord_1',
        amount: 50000,
        notes: { itemId: 'item_1', roomId: 'userA_userB' },
      });
      const updateSpy = vi
        .spyOn(Wishlist, 'findOneAndUpdate')
        .mockResolvedValue({ _id: 'item_1', roomId: 'userA_userB', price: 500, isOrdered: true });
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, message: 'Marked as ordered!' });
      expect(ordersFetchMock).toHaveBeenCalledWith('ord_1');
      expect(updateSpy).toHaveBeenCalledWith(
        { _id: 'item_1', isOrdered: { $ne: true } },
        { isOrdered: true }
      );
    });

    it('returns 200 when signature is valid and no itemId is provided', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, message: 'Payment verified!' });
    });

    it('returns 500 when database update fails during verification', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'item_1',
        roomId: 'userA_userB',
        price: 500,
        isOrdered: false,
      });
      ordersFetchMock.mockResolvedValue({
        id: 'ord_1',
        amount: 50000,
        notes: { itemId: 'item_1' },
      });
      vi.spyOn(Wishlist, 'findOneAndUpdate').mockRejectedValue(new Error('DB write error'));
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Update fail ho gaya' });
    });

    it('returns 404 when verifying a missing wishlist item', async () => {
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue(null);
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'missing_item',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(404);
      expect(ordersFetchMock).not.toHaveBeenCalled();
    });

    it('rejects verifying an item that belongs to another user room', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'other_item',
        roomId: 'other1_other2',
        price: 500,
        isOrdered: false,
      });
      const updateSpy = vi.spyOn(Wishlist, 'findOneAndUpdate').mockResolvedValue({});
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'other_item',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(403);
      expect(updateSpy).not.toHaveBeenCalled();
      expect(ordersFetchMock).not.toHaveBeenCalled();
    });

    it('rejects verifying when Razorpay order belongs to a different item', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'item_1',
        roomId: 'userA_userB',
        price: 500,
        isOrdered: false,
      });
      ordersFetchMock.mockResolvedValue({
        id: 'ord_1',
        amount: 50000,
        notes: { itemId: 'different_item_2' },
      });
      const updateSpy = vi.spyOn(Wishlist, 'findOneAndUpdate').mockResolvedValue({});
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Order does not belong to this item' });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('rejects verifying when paid amount does not match the item price', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'item_1',
        roomId: 'userA_userB',
        price: 5000,
        isOrdered: false,
      });
      ordersFetchMock.mockResolvedValue({
        id: 'ord_1',
        amount: 100,
        notes: { itemId: 'item_1' },
      });
      const updateSpy = vi.spyOn(Wishlist, 'findOneAndUpdate').mockResolvedValue({});
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Payment amount does not match item price' });
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('rejects replaying /verify on an already ordered item', async () => {
      process.env.RAZORPAY_KEY_ID = 'rzp_test_id';
      process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret';
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'item_1',
        roomId: 'userA_userB',
        price: 500,
        isOrdered: true,
      });
      const updateSpy = vi.spyOn(Wishlist, 'findOneAndUpdate').mockResolvedValue({});
      const sig = signRazorpay('ord_1', 'pay_1', 'rzp_test_secret');

      const res = await request(createTestApp('userA')).post('/verify').send({
        itemId: 'item_1',
        razorpay_order_id: 'ord_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Item is already ordered' });
      expect(ordersFetchMock).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
    });
  });

  describe('GET /:roomId', () => {
    it('returns wishlist items sorted by createdAt descending for a room member', async () => {
      const items = [{ _id: '2', title: 'Newer' }, { _id: '1', title: 'Older' }];
      const sortMock = vi.fn().mockResolvedValue(items);
      const findSpy = vi.spyOn(Wishlist, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(200);
      expect(findSpy).toHaveBeenCalledWith({ roomId: 'userA_userB' });
      expect(sortMock).toHaveBeenCalledWith({ createdAt: -1 });
      expect(res.body).toEqual(items);
    });

    it('returns 403 when user is not a member of the room', async () => {
      const findSpy = vi.spyOn(Wishlist, 'find');

      const res = await request(createTestApp('outsider')).get('/userA_userB');

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: 'Forbidden: You do not have access to this room' });
      expect(findSpy).not.toHaveBeenCalled();
    });

    it('returns 500 when database query fails', async () => {
      const sortMock = vi.fn().mockRejectedValue(new Error('DB read error'));
      vi.spyOn(Wishlist, 'find').mockReturnValue({ sort: sortMock });

      const res = await request(createTestApp('userA')).get('/userA_userB');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Wishlist load nahi ho payi' });
    });
  });

  describe('POST /add', () => {
    it('creates a wishlist item with 201 for a room member', async () => {
      const saveSpy = vi.spyOn(Wishlist.prototype, 'save').mockResolvedValue(undefined);
      const validObjectId = '507f1f77bcf86cd799439011';

      const res = await request(createTestApp('userA')).post('/add').send({
        roomId: 'userA_userB',
        addedBy: validObjectId,
        title: 'Polaroid Camera',
        price: 4999,
      });

      expect(res.status).toBe(201);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(res.body).toMatchObject({
        roomId: 'userA_userB',
        addedBy: validObjectId,
        title: 'Polaroid Camera',
        price: 4999,
      });
    });

    it('returns 500 when saving wishlist item fails', async () => {
      vi.spyOn(Wishlist.prototype, 'save').mockRejectedValue(new Error('DB save error'));

      const res = await request(createTestApp('userA')).post('/add').send({
        roomId: 'userA_userB',
        title: 'Camera',
      });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Item add nahi ho paya' });
    });

    it('rejects adding an item to a room the user does not belong to', async () => {
      const saveSpy = vi.spyOn(Wishlist.prototype, 'save').mockResolvedValue(undefined);

      const res = await request(createTestApp('outsider')).post('/add').send({
        roomId: 'userA_userB',
        addedBy: 'outsider',
        title: 'Unauthorized Gift',
        price: 100,
      });

      expect(res.status).toBe(403);
      expect(saveSpy).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /delete/:id', () => {
    it('deletes item owned by the user room and returns 200', async () => {
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({ _id: 'item_1', roomId: 'userA_userB' });
      const delSpy = vi
        .spyOn(Wishlist, 'findByIdAndDelete')
        .mockResolvedValue({ _id: 'item_1', roomId: 'userA_userB' });

      const res = await request(createTestApp('userA')).delete('/delete/item_1');

      expect(res.status).toBe(200);
      expect(delSpy).toHaveBeenCalledWith('item_1');
      expect(res.body).toEqual({ message: 'Item uda diya gaya!' });
    });

    it('returns 404 when deleting a missing wishlist item', async () => {
      vi.spyOn(Wishlist, 'findById').mockResolvedValue(null);
      const delSpy = vi.spyOn(Wishlist, 'findByIdAndDelete');

      const res = await request(createTestApp('userA')).delete('/delete/missing_1');

      expect(res.status).toBe(404);
      expect(delSpy).not.toHaveBeenCalled();
    });

    it('returns 500 when deleting wishlist item fails', async () => {
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({ _id: 'item_1', roomId: 'userA_userB' });
      vi.spyOn(Wishlist, 'findByIdAndDelete').mockRejectedValue(new Error('DB delete error'));

      const res = await request(createTestApp('userA')).delete('/delete/item_1');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Delete fail ho gaya' });
    });

    it('rejects deleting an item owned by another room', async () => {
      vi.spyOn(Wishlist, 'findById').mockResolvedValue({
        _id: 'other_item',
        roomId: 'other1_other2',
      });
      const delSpy = vi.spyOn(Wishlist, 'findByIdAndDelete').mockResolvedValue({});

      const res = await request(createTestApp('outsider')).delete('/delete/other_item');

      expect(res.status).toBe(403);
      expect(delSpy).not.toHaveBeenCalled();
    });
  });
});
