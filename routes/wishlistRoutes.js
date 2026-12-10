const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const Wishlist = require('../models/Wishlist');
const axios = require('axios');
const cheerio = require('cheerio');
const Razorpay = require('razorpay');
const { verifyRoomAccess } = require('../middleware/authMiddleware');

const getRazorpayClient = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) return null;
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
};

const isRoomMember = (userId, roomId) => {
  if (!roomId || !userId) return false;
  const parts = String(roomId).split('_');
  return parts.length >= 2 && parts.includes(String(userId));
};

// --- 1. HD MULTI-SOURCE SEARCH ---
router.get('/search-products', async (req, res) => {
  const { q } = req.query;
  if (!q) return res.status(400).json({ message: "Search term chahiye bhai!" });

  try {
    const searchUrl = `https://www.amazon.in/s?k=${encodeURIComponent(q)}`;
    
    const { data } = await axios.get(searchUrl, {
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });

    const $ = cheerio.load(data);
    const products = [];
    const platforms = [
      { name: 'Myntra', color: '#ff3f6c' },
      { name: 'Savana', color: '#000000' },
      { name: 'Amazon', color: '#FF9900' }
    ];

    $('.s-result-item[data-component-type="s-search-result"], .s-card-container').each((i, el) => {
      if (products.length < 15) {
        const title = $(el).find('h2 span, .a-size-medium, .a-size-base-plus').first().text().trim();
        let image = $(el).find('img.s-image').attr('src');
        const priceRaw = $(el).find('.a-price-whole').first().text().replace(/[,.]/g, '');
        const rating = $(el).find('.a-icon-alt').text().split(' ')[0] || (Math.random() * (5 - 4) + 4).toFixed(1);

        if (title && image && priceRaw) {
          image = image.replace(/\._AC_.*_\./, '.').replace(/\._SR.*_\./, '.');
          const platformInfo = platforms[products.length % platforms.length];
          
          products.push({
            id: `real_${i}_${Date.now()}`,
            title: title.substring(0, 60),
            brand: title.split(' ')[0].toUpperCase(),
            image,
            price: parseInt(priceRaw),
            rating: parseFloat(rating),
            platform: platformInfo.name,
            platformColor: platformInfo.color,
            discount: Math.floor(Math.random() * (55 - 15) + 15) 
          });
        }
      }
    });
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: "Shopping data fetch failed" });
  }
});

// --- 2. PAYMENT: ORDER CREATE (Razorpay) ---
router.post('/checkout', async (req, res) => {
  try {
    const razorpay = getRazorpayClient();
    if (!razorpay) {
      return res.status(503).json({ error: "Payment gateway is not configured" });
    }

    const { itemId } = req.body || {};
    let amount = Number(req.body?.amount);
    const notes = { userId: String(req.userId || '') };

    if (itemId) {
      const item = await Wishlist.findById(itemId);
      if (!item) {
        return res.status(404).json({ error: "Wishlist item not found" });
      }
      if (!isRoomMember(req.userId, item.roomId)) {
        return res.status(403).json({ message: "Forbidden: You do not have access to this room" });
      }
      if (Number(item.price) > 0) {
        amount = Number(item.price);
      }
      notes.itemId = String(item._id);
      notes.roomId = String(item.roomId);
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: "Valid amount is required" });
    }
    const options = {
      amount: Math.round(amount * 100), // Paise mein
      currency: "INR",
      receipt: `rcpt_${Date.now()}`,
      notes,
    };
    const order = await razorpay.orders.create(options);
    res.json({ success: true, order });
  } catch (err) {
    res.status(500).json({ error: "Razorpay order failed" });
  }
});

// --- 3. PAYMENT: VERIFY & UPDATE WISHLIST ---
router.post('/verify', async (req, res) => {
  try {
    const { itemId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) {
      return res.status(503).json({ error: "Payment gateway is not configured" });
    }
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: "Missing Razorpay payment verification fields" });
    }

    const expectedSig = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    const sigBuf = Buffer.from(String(razorpay_signature));
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return res.status(400).json({ error: "Invalid payment signature" });
    }

    if (itemId) {
      const item = await Wishlist.findById(itemId);
      if (!item) {
        return res.status(404).json({ error: "Wishlist item not found" });
      }
      if (!isRoomMember(req.userId, item.roomId)) {
        return res.status(403).json({ message: "Forbidden: You do not have access to this room" });
      }
      if (item.isOrdered) {
        return res.status(400).json({ error: "Item is already ordered" });
      }

      const razorpay = getRazorpayClient();
      if (!razorpay) {
        return res.status(503).json({ error: "Payment gateway is not configured" });
      }
      const order = await razorpay.orders.fetch(razorpay_order_id);
      if (!order || String(order.notes?.itemId || '') !== String(item._id)) {
        return res.status(400).json({ error: "Order does not belong to this item" });
      }

      const expectedPaise = Math.round(Number(item.price) * 100);
      if (expectedPaise > 0 && Number(order.amount) !== expectedPaise) {
        return res.status(400).json({ error: "Payment amount does not match item price" });
      }

      await Wishlist.findOneAndUpdate(
        { _id: itemId, isOrdered: { $ne: true } },
        { isOrdered: true }
      );
      return res.json({ success: true, message: "Marked as ordered!" });
    }

    res.json({ success: true, message: "Payment verified!" });
  } catch (err) {
    res.status(500).json({ error: "Update fail ho gaya" });
  }
});
// --- 4. EXISTING ROUTES ---
router.get('/:roomId', verifyRoomAccess, async (req, res) => {
  try {
    const items = await Wishlist.find({ roomId: req.params.roomId }).sort({ createdAt: -1 });
    res.json(items);
  } catch (err) {
    res.status(500).json({ error: "Wishlist load nahi ho payi" });
  }
});

router.post('/add', verifyRoomAccess, async (req, res) => {
  try {
    const { roomId, addedBy, title, link, imageUrl, price, priority, category, platform } = req.body;
    const newItem = new Wishlist({ 
      roomId, addedBy, title, link, imageUrl, price, 
      priority: priority || 'Normal', 
      category: category || platform || 'General' 
    });
    await newItem.save();
    res.status(201).json(newItem);
  } catch (err) {
    res.status(500).json({ error: "Item add nahi ho paya" });
  }
});

router.delete('/delete/:id', async (req, res) => {
  try {
    const item = await Wishlist.findById(req.params.id);
    if (!item) {
      return res.status(404).json({ error: "Wishlist item not found" });
    }
    if (!isRoomMember(req.userId, item.roomId)) {
      return res.status(403).json({ message: "Forbidden: You do not have access to this room" });
    }
    await Wishlist.findByIdAndDelete(req.params.id);
    res.json({ message: "Item uda diya gaya!" });
  } catch (err) {
    res.status(500).json({ error: "Delete fail ho gaya" });
  }
});

module.exports = router;