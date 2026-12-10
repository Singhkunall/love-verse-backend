import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const User = require('../models/User');

let mockApps = [{}];
const sendMock = vi.fn();

const firebaseConfigPath = require.resolve('../config/firebase');
require.cache[firebaseConfigPath] = {
  id: firebaseConfigPath,
  filename: firebaseConfigPath,
  loaded: true,
  exports: {
    getApps: () => mockApps,
  },
};

const messagingPath = require.resolve('firebase-admin/messaging');
require.cache[messagingPath] = {
  id: messagingPath,
  filename: messagingPath,
  loaded: true,
  exports: {
    getMessaging: () => ({ send: sendMock }),
  },
};

const { sendPushNotification } = require('../services/pushService');

describe('pushService.sendPushNotification', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    mockApps = [{}];
    sendMock.mockReset();
    sendMock.mockResolvedValue('projects/test/messages/123');
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('does nothing without throwing when toUserId is missing', async () => {
    const findSpy = vi.spyOn(User, 'findById');

    await expect(
      sendPushNotification({ toUserId: '', title: 'Hi', body: 'Hello' })
    ).resolves.toBeUndefined();

    expect(findSpy).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('does nothing without throwing when Firebase is not initialized', async () => {
    mockApps = [];
    const findSpy = vi.spyOn(User, 'findById');
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      sendPushNotification({ toUserId: 'user1', title: 'Hi', body: 'Hello' })
    ).resolves.toBeUndefined();

    expect(findSpy).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('does nothing without throwing when user is not found', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue(null);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(
      sendPushNotification({ toUserId: 'missing-user', title: 'Hi', body: 'Hello' })
    ).resolves.toBeUndefined();

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('does nothing without throwing when user has no fcmToken', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: null });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(
      sendPushNotification({ toUserId: 'user1', title: 'Hi', body: 'Hello' })
    ).resolves.toBeUndefined();

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('sends a data-only high-priority message with no notification block when data.type is "call"', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'fcm-tok-1' });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await sendPushNotification({
      toUserId: 'user1',
      title: 'Video Call',
      body: 'Partner is calling',
      data: { type: 'call', roomId: 'u1_u2' },
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
    const msg = sendMock.mock.calls[0][0];
    expect(msg).toEqual({
      token: 'fcm-tok-1',
      data: {
        type: 'call',
        roomId: 'u1_u2',
        title: 'Video Call',
        body: 'Partner is calling',
      },
      android: { priority: 'high' },
    });
    expect(msg.notification).toBeUndefined();
  });

  it('uses default call title and body when title and body are omitted for a call', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'fcm-tok-2' });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await sendPushNotification({
      toUserId: 'user1',
      data: { type: 'call' },
    });

    const msg = sendMock.mock.calls[0][0];
    expect(msg.data.title).toBe('Incoming Call');
    expect(msg.data.body).toBe('Partner is calling you!');
    expect(msg.notification).toBeUndefined();
  });

  it('sends a notification message with channelId "love_verse_channel" for standard/chat alerts', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'fcm-tok-3' });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await sendPushNotification({
      toUserId: 'user1',
      title: 'New Message',
      body: 'Hey!',
      data: { type: 'chat', roomId: 'u1_u2' },
    });

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0]).toEqual({
      token: 'fcm-tok-3',
      notification: {
        title: 'New Message',
        body: 'Hey!',
      },
      data: {
        type: 'chat',
        roomId: 'u1_u2',
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'love_verse_channel',
          sound: 'default',
          icon: 'ic_launcher',
          color: '#F43F5E',
        },
      },
    });
  });

  it('uses default title and body when omitted for a standard alert', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'fcm-tok-4' });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await sendPushNotification({ toUserId: 'user1' });

    const msg = sendMock.mock.calls[0][0];
    expect(msg.notification).toEqual({
      title: 'Love-Verse',
      body: 'You have a new update!',
    });
  });

  it('renames reserved FCM keys and stringifies all data values', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'fcm-tok-5' });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await sendPushNotification({
      toUserId: 'user1',
      title: 'Alert',
      body: 'Check',
      data: {
        from: 'user2',
        notification: 'custom',
        message_type: 'text',
        count: 42,
        urgent: true,
        meta: { nested: 1 },
        empty: null,
      },
    });

    const sentData = sendMock.mock.calls[0][0].data;
    expect(sentData).toEqual({
      callerId: 'user2',
      notificationData: 'custom',
      msgType: 'text',
      count: '42',
      urgent: 'true',
      meta: '[object Object]',
      empty: '',
    });
    expect(sentData.from).toBeUndefined();
    expect(sentData.notification).toBeUndefined();
    expect(sentData.message_type).toBeUndefined();
    for (const val of Object.values(sentData)) {
      expect(typeof val).toBe('string');
    }
  });

  it('clears the stored fcmToken when Firebase reports messaging/invalid-registration-token', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'bad-tok' });
    const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sendMock.mockRejectedValue(
      Object.assign(new Error('Invalid token'), { code: 'messaging/invalid-registration-token' })
    );

    await expect(
      sendPushNotification({ toUserId: 'user1', title: 'Hi', body: 'Test' })
    ).resolves.toBeUndefined();

    expect(updateSpy).toHaveBeenCalledWith('user1', { fcmToken: null });
  });

  it('clears the stored fcmToken when Firebase reports messaging/registration-token-not-registered', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'unreg-tok' });
    const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sendMock.mockRejectedValue(
      Object.assign(new Error('Not registered'), { code: 'messaging/registration-token-not-registered' })
    );

    await expect(
      sendPushNotification({ toUserId: 'user1', title: 'Hi', body: 'Test' })
    ).resolves.toBeUndefined();

    expect(updateSpy).toHaveBeenCalledWith('user1', { fcmToken: null });
  });

  it('does not clear fcmToken and does not throw on other Firebase errors', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: 'good-tok' });
    const updateSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sendMock.mockRejectedValue(
      Object.assign(new Error('Quota exceeded'), { code: 'messaging/quota-exceeded' })
    );

    await expect(
      sendPushNotification({ toUserId: 'user1', title: 'Hi', body: 'Test' })
    ).resolves.toBeUndefined();

    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('does not throw when User.findById rejects', async () => {
    vi.spyOn(User, 'findById').mockRejectedValue(new Error('DB connection lost'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      sendPushNotification({ toUserId: 'user1', title: 'Hi', body: 'Test' })
    ).resolves.toBeUndefined();

    expect(sendMock).not.toHaveBeenCalled();
  });

  it('never logs the FCM token or notification message text to console', async () => {
    const secretToken = 'secret-fcm-device-token-xyz';
    const secretTitle = 'Private Secret Title';
    const secretBody = 'Private Secret Message Body';

    vi.spyOn(User, 'findById').mockResolvedValue({ _id: 'user1', fcmToken: secretToken });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await sendPushNotification({
      toUserId: 'user1',
      title: secretTitle,
      body: secretBody,
      data: { type: 'chat' },
    });

    const allLogs = JSON.stringify([logSpy.mock.calls, warnSpy.mock.calls, errSpy.mock.calls]);
    expect(allLogs).not.toContain(secretToken);
    expect(allLogs).not.toContain(secretTitle);
    expect(allLogs).not.toContain(secretBody);
  });
});
