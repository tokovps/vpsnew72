'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function helperBehaviorChecks() {
  const {
    PURCHASE_TERMS_TTL_MS,
    hasAcceptedPurchaseTerms,
    acceptedPurchaseTermsSession,
  } = require('../src/utils/purchaseTerms');

  const now = 1_800_000_000_000;
  const accepted = acceptedPurchaseTermsSession('vps', now - 10_000);
  assert.strictEqual(hasAcceptedPurchaseTerms(accepted, 'vps', now), true);
  assert.strictEqual(hasAcceptedPurchaseTerms(accepted, 'rdp', now), false);

  // Approval must survive deeper checkout navigation. This is the state that
  // exists when the user returns from region/OS/confirmation to package menus.
  const activeBuyFlow = {
    action: 'buy_flow',
    category: 'rdp',
    tier: 'basic',
    slot: 2,
    termsAcceptedAt: now - 60_000,
  };
  assert.strictEqual(hasAcceptedPurchaseTerms(activeBuyFlow, 'rdp', now), true);

  assert.strictEqual(hasAcceptedPurchaseTerms({
    action: 'purchase_terms', category: 'vps', termsAcceptedAt: now - 1_000,
  }, 'vps', now), false, 'merely opening terms is not approval');

  assert.strictEqual(hasAcceptedPurchaseTerms({
    action: 'purchase_terms_accepted', category: 'vps', termsAcceptedAt: now - PURCHASE_TERMS_TTL_MS - 1,
  }, 'vps', now), false, 'expired approval must show terms again');

  assert.strictEqual(hasAcceptedPurchaseTerms({
    action: 'purchase_terms_accepted', category: 'vps', termsAcceptedAt: now + 1,
  }, 'vps', now), false, 'future/corrupt approval timestamp must fail closed');
}

function integrationChecks() {
  const order = read('src/handlers/orderHandler.js');
  const bot = read('src/Bot.js');
  const keyboard = read('src/keyboards/user.js');

  const startAt = order.indexOf('async function handlePurchaseTermsStart');
  const decisionAt = order.indexOf('async function handlePurchaseTermsDecision');
  const startBlock = order.slice(startAt, decisionAt);

  assert(startAt >= 0 && decisionAt > startAt);
  assert(startBlock.includes('hasAcceptedPurchaseTerms(current, normalized)'));
  assert(startBlock.includes('acceptedPurchaseTermsSession(normalized, current.termsAcceptedAt)'));
  assert(startBlock.includes('return userHandler.renderTiers(ctx, normalized)'));
  assert(startBlock.indexOf('hasAcceptedPurchaseTerms(current, normalized)')
    < startBlock.indexOf("action: 'purchase_terms'"),
  'fresh approval must be checked before rendering terms again');

  const specAt = order.indexOf('async function handleSpecSelect');
  const regionAt = order.indexOf('async function handleRegionSelect');
  const specBlock = order.slice(specAt, regionAt);
  assert(specBlock.includes('hasAcceptedPurchaseTerms(termsSession, category)'),
    'selecting another package from an existing buy_flow must retain approval');

  // Existing package Back buttons intentionally still use menu:<category>.
  // The menu handler now recognizes the active approval and returns directly
  // to the tier chooser instead of showing the agreement again.
  assert(keyboard.includes("Markup.button.callback('⬅️ Kembali', `menu:${category}`)"));
  assert(bot.includes("bot.action('menu:vps'"));
  assert(bot.includes("bot.action('menu:rdp'"));

  // Returning all the way to Home remains an explicit end of the flow. A new
  // purchase after that must show the agreement again.
  assert(bot.includes("bot.action('menu:home', async (ctx) => { clearSession(ctx.from.id);"));
}

helperBehaviorChecks();
integrationChecks();
console.log('✅ Revision 72 purchase terms once-per-active-buy-flow tests passed');
