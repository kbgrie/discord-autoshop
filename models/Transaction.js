const mongoose = require('mongoose');

const transactionSchema = new mongoose.Schema({
  orderCode: { type: String, required: true, unique: true }, // VD: Camon_849201 hoặc ORD_123456
  discordId: { type: String, required: true },
  username: { type: String, default: '' },
  type: { type: String, enum: ['BANK', 'CARD', 'PURCHASE'], required: true },
  amount: { type: Number, required: true },         // Số tiền gốc / tổng thanh toán
  actualReceived: { type: Number, default: 0 },     // Tiền thực cộng (sau chiết khấu thẻ)
  status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
  
  // Thông tin bổ sung cho Card
  cardTelco: { type: String, default: '' },
  cardSerial: { type: String, default: '' },
  cardCode: { type: String, default: '' },

  // Thông tin bổ sung cho Đơn mua hàng
  productName: { type: String, default: '' },
  quantity: { type: Number, default: 0 },
  deliveredData: { type: String, default: '' },      // Lưu nội dung acc đã giao để cấp lại nếu khóa DM

  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Transaction', transactionSchema);
