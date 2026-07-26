const mongoose = require('mongoose');

const broadcastSchema = new mongoose.Schema({
  adminId: { type: String, required: true },
  message: { type: String, default: '' },
  messageEn: { type: String, default: '' },
  autoTranslated: { type: Boolean, default: true },
  translationReady: { type: Boolean, default: false },
  translationProvider: { type: String, default: '' },
  translationError: { type: String, default: '' },
  mediaType: { type: String, enum: ['', 'photo', 'video', 'document'], default: '' },
  mediaFileId: { type: String, default: '' },
  autoPin: { type: Boolean, default: true },
  replacePreviousPin: { type: Boolean, default: false },
  pinned: { type: Number, default: 0 },
  pinFailed: { type: Number, default: 0 },
  previousPinRemoved: { type: Number, default: 0 },
  previousPinRemoveFailed: { type: Number, default: 0 },
  sent: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  sentId: { type: Number, default: 0 },
  sentEn: { type: Number, default: 0 },
}, { timestamps: true });

module.exports = mongoose.model('Broadcast', broadcastSchema);
