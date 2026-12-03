const mongoose = require('mongoose');

const restockLogSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true },
  addedCount: { type: Number, required: true },
  accounts: { type: [String], default: [] },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('RestockLog', restockLogSchema);
