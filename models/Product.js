const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
  name: { type: String, required: true },
  price: { type: Number, required: true, min: 0 },
  description: { type: String, default: 'Tài khoản chất lượng cao, giao tự động 24/7' },
  accounts: [{ type: String }], // Mảng lưu trữ các dòng tài khoản chưa bán
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Product', productSchema);
