'use strict';

const mongoose = require('mongoose');

const queueSlotSchema = new mongoose.Schema({
  orderId: { type: String, required: true },
  userId: { type: String, default: '' },
  invoice: { type: String, default: '' },
  reservedAt: { type: Date, default: Date.now },
}, { _id: false });

const provisionQueueStateSchema = new mongoose.Schema({
  _id: { type: String, default: 'global' },
  slots: { type: [queueSlotSchema], default: [] },
}, { timestamps: true });

module.exports = mongoose.model('ProvisionQueueState', provisionQueueStateSchema);
