const assert = require('assert');
const Module = require('module');
const path = require('path');

const originalLoad = Module._load;
let notifications = [];
let adminMode = false;
const userDoc = {
  firstSeenAt: new Date(),
  referredBy: '',
  save: async () => {},
};

const mocks = {
  '../keyboards/user': { mainMenu: () => ({ reply_markup: {} }) },
  '../keyboards/admin': { adminMenu: () => ({ reply_markup: {} }) },
  '../services/settingService': { getSettings: async () => ({ homeBanner: 'banner' }) },
  '../middlewares/auth': { isAdmin: async () => adminMode },
  '../handlers/adminPanelStore': { setPanel: () => {} },
  '../models/User': { findOne: async () => userDoc },
  '../services/rewardService': {
    tryAttachReferrer: async () => ({ ok: false }),
    ensureReferralCode: async () => {},
  },
  '../config': { adminUsername: 'admin' },
  '../services/adminNotifyService': { notifyStart: (user, isNew) => notifications.push({ user, isNew }) },
  '../services/homeCaptionService': { buildHomeCaption: async () => 'HOME' },
};

Module._load = function(request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request];
  return originalLoad.call(this, request, parent, isMain);
};

const { startCommand } = require(path.join(__dirname, '..', 'src', 'commands', 'start.js'));

function userCtx({ isNewUser, isAdmin = false }) {
  adminMode = isAdmin;
  return {
    state: { isNewUser, isAdmin },
    from: { id: isAdmin ? 900 : 101, first_name: isAdmin ? 'Admin' : 'User', username: isAdmin ? 'admin' : 'user' },
    startPayload: '',
    reply: async () => ({ chat: { id: 1 }, message_id: 10 }),
    replyWithPhoto: async () => ({ chat: { id: 1 }, message_id: 11 }),
  };
}

(async () => {
  notifications = [];
  await startCommand(userCtx({ isNewUser: true }));
  assert.strictEqual(notifications.length, 1);
  assert.strictEqual(notifications[0].isNew, true, 'first user /start must be labelled new');

  notifications = [];
  await startCommand(userCtx({ isNewUser: false }));
  assert.strictEqual(notifications.length, 1);
  assert.strictEqual(notifications[0].isNew, false, 'returning user /start must be labelled old');

  notifications = [];
  await startCommand(userCtx({ isNewUser: true, isAdmin: true }));
  assert.strictEqual(notifications.length, 0, 'admin /start must never emit user-start notification');

  console.log('revision59-start-classification.test.js: PASS');
})().catch((error) => { console.error(error); process.exit(1); }).finally(() => { Module._load = originalLoad; });
