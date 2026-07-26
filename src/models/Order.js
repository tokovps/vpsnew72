const mongoose = require('mongoose');

const ORDER_STATUS = ['waiting_payment', 'waiting_review', 'processing', 'success', 'cancelled', 'rejected',
  'pending_admin', 'rdp_processing', 'rdp_completed', 'rdp_cancelled', 'failed'];

const orderSchema = new mongoose.Schema({
  invoice: { type: String, required: true, unique: true, index: true },
  userId: { type: String, required: true, index: true },
  username: { type: String, default: '' },
  name: { type: String, default: '' },

  // Slot-based (no more Product collection)
  category: { type: String, enum: ['vps', 'rdp'], required: true },
  tier: { type: String, enum: ['low', 'basic', 'medium'], required: true },
  slot: { type: Number, min: 1, max: 3, required: true },

  productName: { type: String, required: true },
  description: { type: String, default: '' },

  // ===== Structured spec snapshot (parsed from admin free-form text at
  //  purchase time). Used by orchestrator to build the DO create-droplet
  //  payload AND by Detail VPS validator. If any of these is missing, the
  //  order is refused (see orderService.createOrder). This is the single
  //  source of truth for the size the user paid for. =========
  cpu:    { type: Number, default: 0 },   // vCPU count
  ramMb:  { type: Number, default: 0 },   // RAM in MB
  diskGb: { type: Number, default: 0 },   // Disk in GB
  bwTb:   { type: Number, default: 0 },   // Bandwidth in TB (informational)
  sizeSlug: { type: String, default: '' },// DO size slug derived deterministically

  // Post-provision verification snapshot — populated after we GET the live
  // droplet from provider. Used for auditing (Detail VPS also live-refreshes
  // from provider on view — this snapshot is the last-known-good).
  verifiedSizeSlug: { type: String, default: '' },
  verifiedMemoryMb: { type: Number, default: 0 },
  verifiedVcpus:    { type: Number, default: 0 },
  verifiedDiskGb:   { type: Number, default: 0 },

  // New: customer selections
  region: { type: String, default: '' },
  osType: { type: String, default: '' },     // RDP only: 'windows' | 'linux'
  osFamily: { type: String, default: '' },   // VPS: Ubuntu/Debian/... ; RDP: same as osType label
  osVersion: { type: String, default: '' },
  warranty: { type: String, default: '' },
  replace: { type: String, default: '' },
  // Per-invoice warranty replacement entitlement. `replaceLimit` is captured
  // at purchase time; legacy orders transparently fall back to parsing the
  // existing `replace` text when a claim is opened.
  replaceLimit: { type: Number, default: 0 },
  replaceUsed: { type: Number, default: 0 },
  warrantyClaimIds: { type: [String], default: [] },
  lastWarrantyClaimId: { type: String, default: '' },
  lastReplacedAt: { type: Date, default: null },
  price: { type: Number, required: true },
  // Promo snapshot at purchase time (preserved even if promo later disabled).
  originalPrice: { type: Number, default: 0 },
  promoName:     { type: String, default: '' },
  promoOff:      { type: Number, default: 0 },
  qty: { type: Number, default: 1 },
  total: { type: Number, required: true },

  status: { type: String, enum: ORDER_STATUS, default: 'waiting_payment', index: true },
  paymentProof: { type: String, default: '' },
  paymentProofUid: { type: String, default: '', index: true },
  paymentMethod: { type: String, default: 'qris' },
  // Automatic gateway reconciliation metadata. The signed webhook is primary;
  // these fields let the background watcher recover a paid invoice when a
  // callback is delayed or missed, without requiring user interaction.
  paymentLastCheckedAt: { type: Date, default: null, index: true },
  paymentCheckCount: { type: Number, default: 0 },
  paymentLastStatus: { type: String, default: '' },
  paymentLastError: { type: String, default: '' },
  credentials: { type: String, default: '' },
  rejectReason: { type: String, default: '' },

  // ===== VPS Auto Provisioning extensions (Extend, Never Replace) =====
  autoProvision: { type: Boolean, default: false }, // true when this order should auto-create VPS
  provisionStatus: { type: String, default: '' },   // '' | queued | selecting_provider | checking | creating | waiting_ip | success | failed
  provisionSteps: { type: [String], default: [] },  // append-only progress log for edit-message UX
  providerUsed: { type: String, default: '' },      // aws | digitalocean | linode | azure
  apiUsedId: { type: String, default: '' },         // ProviderApi._id
  vpsInstanceId: { type: String, default: '' },     // VpsInstance._id
  publicIp: { type: String, default: '' },
  provisionRetryCount: { type: Number, default: 0 },
  provisionError: { type: String, default: '' },
  progressMessageId: { type: Number, default: 0 },  // Telegram message id used to editMessage progress
  progressChatId: { type: Number, default: 0 },

  // Shared provider-aware queue metadata. VPS and RDP use one token scheduler;
  // these fields make queue position and restart recovery durable.
  queueEnqueuedAt: { type: Date, default: null, index: true },
  queueStartedAt: { type: Date, default: null },
  queuePosition: { type: Number, default: 0 },
  queueWaitReason: { type: String, default: '' },
  queueWaitEstimateMin: { type: Number, default: 0 },
  queueWaitEstimateMax: { type: Number, default: 0 },
  queueWaitEstimateAt: { type: Date, default: null },
  // Snapshot of the active provisioning job that currently determines this
  // customer's ETA. These fields are refreshed by the Check button and by the
  // queue worker; they contain no credentials or provider secrets.
  queueFrontOrderId: { type: String, default: '' },
  queueFrontInvoice: { type: String, default: '' },
  queueFrontOsVersion: { type: String, default: '' },
  queueFrontProgressPct: { type: Number, default: 0 },
  queueFrontState: { type: String, default: '' },
  queueFrontEtaText: { type: String, default: '' },
  queueLastNotifiedPosition: { type: Number, default: 0 },
  queueLastNotifiedRunning: { type: Number, default: 0 },
  queueLastNotifiedAt: { type: Date, default: null },
  // Durable admission reservation. Waiting-payment invoices reserve a slot so
  // simultaneous webhook payments cannot overflow the maximum 10-user queue.
  queueSlotReservedAt: { type: Date, default: null },
  queueSlotReleasedAt: { type: Date, default: null },
  queueSlotReleaseReason: { type: String, default: '' },

  // Purchase-time fail-closed checks. The invoice is created only after these
  // checks pass; this snapshot is retained for audit and restart recovery.
  purchasePreflightStatus: { type: String, default: '' }, // '' | passed | failed
  purchasePreflightAt: { type: Date, default: null },
  purchasePreflightChecks: { type: [mongoose.Schema.Types.Mixed], default: [] },

  // Durable provisioning lease/recovery metadata. A Render restart releases
  // the in-memory worker, while MongoDB remains the source of truth.
  // Explicit intent marker written only after a payment/reward is accepted and
  // the normal pipeline requests provisioning. Startup recovery must never infer
  // intent from a legacy `processing` status alone.
  provisionRequestedAt: { type: Date, default: null, index: true },
  provisionRunId: { type: String, default: '', index: true },
  provisionLeaseUntil: { type: Date, default: null, index: true },
  provisionHeartbeatAt: { type: Date, default: null },
  provisionRecoveryCount: { type: Number, default: 0 },
  provisionRecoveryNote: { type: String, default: '' },
  // Provider-side temporary context for VPS orders, persisted immediately
  // after creation so an interrupted worker can cleanup before retrying.
  provisionProviderApiId: { type: String, default: '' },
  provisionProviderName: { type: String, default: '' },
  provisionProviderInstanceId: { type: String, default: '' },
  provisionProviderPublicIp: { type: String, default: '' },
  // Minimal non-secret data required by each adapter to remove an orphaned
  // resource after a process restart (for example Azure resource-group name).
  // Never persist passwords, tokens, private keys, or full provider payloads.
  provisionProviderCleanupContext: { type: mongoose.Schema.Types.Mixed, default: null },

  // ===== RDP Auto-Create state machine (single source of truth) =====
  rdpState: { type: String, default: '' },          // enum lives in rdpStateMachine.STATES
  rdpStateAt: { type: Date, default: null },
  rdpProgressPct: { type: Number, default: 0 },     // monotonic within one provider attempt
  rdpFinishBy: { type: Date, default: null },       // absolute OS-aware target for current attempt
  rdpAttempt: { type: Number, default: 0 },
  rdpAttemptMax: { type: Number, default: 0 },
  rdpAttemptStartedAt: { type: Date, default: null },
  // Adaptive, OS-aware timing telemetry. The estimate starts from the selected
  // OS profile and is recalibrated from recent completed orders.
  rdpEstimateProfile: { type: String, default: '' },
  rdpEstimateTargetMin: { type: Number, default: 0 },
  rdpCompletedAt: { type: Date, default: null },
  rdpActualDurationSec: { type: Number, default: 0 },
  // Persist provisioning context so a boot-sweep after crash can safely
  // (a) unlock the ProviderApi, (b) call adapter.cleanup on the orphan droplet.
  rdpApiId:      { type: String, default: '' },     // ProviderApi._id currently locked
  rdpInstanceId: { type: String, default: '' },     // provider-side droplet/linode id
  rdpPublicIp:   { type: String, default: '' },

  // Signed per-order readiness proof. The raw token is never persisted; only
  // SHA-256 is stored. Windows must prove the exact Administrator credential,
  // TermService state and listener before credentials can be delivered.
  rdpReadyTokenHash:      { type: String, default: '', index: true },
  rdpReadyTokenExpiresAt: { type: Date, default: null },
  rdpReadyAt:             { type: Date, default: null },
  rdpReadyEvidence:       { type: mongoose.Schema.Types.Mixed, default: null },
  rdpReadyProofVersion:   { type: Number, default: 0 },

  // Persisted stage audit. These fields were previously written through
  // update operators without schema declarations and could be stripped by
  // Mongoose strict mode.
  rdpFlowStage:       { type: Number, default: 0 },
  rdpFlowStageLabel:  { type: String, default: '' },
  rdpFlowStageStatus: { type: String, default: '' },
  rdpFlowStageAt:     { type: Date, default: null },
  rdpFlowStageReason: { type: String, default: '' },

  // Payment webhook linkage
  paymentGatewayRef: { type: String, default: '', index: true }, // external invoice/ref id
  paymentGateway: { type: String, default: '' },                 // 'autogopay' | 'cryptotrc20'
  paidAt: { type: Date, default: null },

  // Dynamic-invoice artefacts returned by automatic payment methods
  paymentQrUrl: { type: String, default: '' },        // AutoGoPay: dynamic QRIS image URL
  paymentCheckoutUrl: { type: String, default: '' },  // AutoGoPay checkout link
  paymentExpiryTime: { type: String, default: '' },   // Human-readable expiry from gateway

  // Exact-amount USDT TRC20 invoice and immutable blockchain proof.
  // Atomic amount uses the token's 6 decimals and stays a string to avoid float errors.
  cryptoWalletAddress: { type: String, default: '' },
  cryptoNetwork: { type: String, default: '' },
  cryptoTokenContract: { type: String, default: '' },
  cryptoExpectedAmount: { type: String, default: '' },
  cryptoExpectedAmountAtomic: { type: String, default: '' },
  cryptoInvoiceCreatedAt: { type: Date, default: null },
  cryptoInvoiceExpiresAt: { type: Date, default: null },
  cryptoTxId: { type: String, default: undefined, unique: true, sparse: true },
  cryptoDetectedAt: { type: Date, default: null },
  cryptoLastCheckedAt: { type: Date, default: null },

  // Currency snapshot at time of order (base is USD; totalUsd is canonical)
  currencyCode: { type: String, default: 'IDR' },
  currencyRate: { type: Number, default: 1 },   // 1 USD => rate <currencyCode>
  totalUsd: { type: Number, default: 0 },

  // Auth choice for VPS creation
  authMethod: { type: String, enum: ['password', 'ssh'], default: 'password' },
  sshPublicKey: { type: String, default: '' },
  // Password Mode: for RDP this is generated automatically once after
  // preflight succeeds; for ordinary VPS it may also be system-generated. The
  // same persisted string is injected and later delivered—never regenerated.
  generatedPassword: { type: String, default: '' },
  // Provider pool vetted by live health check at buy time (VPS only).
  // Orchestrator will try these first before falling back to global pool.
  preferredApiIds: { type: [String], default: [] },
  // ===== Reward Ecosystem markers =====
  isRewardOrder: { type: Boolean, default: false },
  rewardKind: { type: String, default: '' },
  rewardThreshold: { type: Number, default: 0 },
  loyaltyCounted: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = mongoose.model('Order', orderSchema);
module.exports.ORDER_STATUS = ORDER_STATUS;
