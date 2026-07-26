const mongoose = require('mongoose');

const CLAIM_STATUSES = ['pending', 'processing', 'completed', 'rejected'];

const warrantyClaimSchema = new mongoose.Schema({
  claimNo: { type: String, required: true, unique: true, index: true },
  orderId: { type: String, required: true, index: true },
  invoice: { type: String, required: true, index: true },
  userId: { type: String, required: true, index: true },
  username: { type: String, default: '' },
  name: { type: String, default: '' },
  category: { type: String, enum: ['vps', 'rdp'], required: true },
  tier: { type: String, enum: ['low', 'basic', 'medium'], required: true },
  productName: { type: String, required: true },

  status: { type: String, enum: CLAIM_STATUSES, default: 'pending', index: true },
  // A sparse unique key prevents two active claims for the same invoice even
  // when two callback requests arrive at nearly the same time. It is removed
  // after completion/rejection, allowing a later claim when quota remains.
  activeOrderKey: { type: String, default: undefined, unique: true, sparse: true },

  replaceLimitSnapshot: { type: Number, default: 0 },
  replaceUsedBefore: { type: Number, default: 0 },
  warrantyEndsAt: { type: Date, default: null },

  submittedAt: { type: Date, default: Date.now },
  processingAt: { type: Date, default: null },
  processingBy: { type: String, default: '' },
  completedAt: { type: Date, default: null },
  completedBy: { type: String, default: '' },
  rejectedAt: { type: Date, default: null },
  rejectedBy: { type: String, default: '' },
  rejectReason: { type: String, default: '' },

  replacementIp: { type: String, default: '' },
  replacementUsername: { type: String, default: '' },
  replacementPassword: { type: String, default: '' },
  replacementPort: { type: Number, default: 0 },
  // Free-form admin message delivered to the user. Structured credential
  // fields above remain optional for backward compatibility and instance metadata.
  replacementMessage: { type: String, default: '' },

  deliveryStatus: { type: String, enum: ['', 'sent', 'failed'], default: '' },
  deliveredAt: { type: Date, default: null },
  deliveryError: { type: String, default: '' },
}, { timestamps: true });

warrantyClaimSchema.index({ status: 1, submittedAt: 1 });
warrantyClaimSchema.index({ userId: 1, status: 1, submittedAt: -1 });

module.exports = mongoose.model('WarrantyClaim', warrantyClaimSchema);
module.exports.CLAIM_STATUSES = CLAIM_STATUSES;
