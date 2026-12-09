const express = require('express');
const router = express.Router();

router.post('/token', async (req, res) => {
  try {
    const { channelName, uid } = req.body || {};
    if (!channelName || typeof channelName !== 'string') {
      return res.status(400).json({ success: false, error: 'channelName is required' });
    }

    // SEC-01: Verify authenticated user belongs to the target couple room
    const roomPart = channelName.replace(/^watch_voice_/, '');
    const roomMembers = roomPart.split('_');
    if (roomMembers.length < 2 || !req.userId || !roomMembers.includes(String(req.userId))) {
      return res.status(403).json({ success: false, error: 'Forbidden: You do not belong to this channel' });
    }

    const appId = process.env.AGORA_APP_ID || process.env.VITE_AGORA_APP_ID || "a5839042b3224b1a8d052b610c666579";
    const appCertificate = process.env.AGORA_APP_CERTIFICATE || "";

    if (!appCertificate) {
      if (process.env.REQUIRE_AGORA_CERTIFICATE === 'true') {
        return res.status(503).json({ success: false, error: 'Agora App Certificate is not configured' });
      }
      console.warn('SECURITY WARNING: AGORA_APP_CERTIFICATE is not set; issuing unsecured null token');
      return res.json({ success: true, token: null, appId });
    }

    try {
      const { RtcTokenBuilder, RtcRole } = require('agora-token');
      const role = RtcRole.PUBLISHER;
      // agora-token v2 expects duration in seconds (not an absolute epoch timestamp)
      const expirationTimeInSeconds = 3600;
      const numericUid = typeof uid === 'number' ? uid : (parseInt(uid, 10) || 0);

      const token = RtcTokenBuilder.buildTokenWithUid(
        appId, appCertificate, channelName, numericUid, role, expirationTimeInSeconds, expirationTimeInSeconds
      );

      return res.json({ success: true, token, appId });
    } catch (tokenErr) {
      console.error("RtcTokenBuilder error:", tokenErr.message);
      return res.status(500).json({ success: false, error: 'Failed to generate Agora token' });
    }
  } catch (err) {
    console.error("Agora Token Route Error:", err.message);
    return res.status(500).json({ success: false, error: 'Internal Agora token error' });
  }
});

module.exports = router;