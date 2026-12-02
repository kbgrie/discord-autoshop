const mongoose = require('mongoose');

const configSchema = new mongoose.Schema({
  key: { type: String, default: 'main', unique: true },
  shopChannelId: { type: String, default: '' },
  shopMessageId: { type: String, default: '' },

  // Webhook thông báo khi Admin up thêm hàng mới vào 1 kênh bất kỳ
  restockWebhookUrl: { type: String, default: '' },

  // Tự động reset thống kê Tổng Tiền Nạp & Tổng Doanh Thu Bán Hàng theo số ngày (0 = không xoá)
  statsResetDays: { type: Number, default: 0, min: 0 },
  statsResetAt: { type: Date, default: null },

  // Trạng thái bật/tắt cổng thanh toán
  bankEnabled: { type: Boolean, default: true },
  cardEnabled: { type: Boolean, default: true },

  // Cấu hình SePay (Auto Bank)
  bankId: { type: String, default: 'MB' },
  accountNo: { type: String, default: '' },
  accountName: { type: String, default: '' },
  sepayApiToken: { type: String, default: '' },
  bankPrefix: { type: String, default: 'Camon' },
  minBankDeposit: { type: Number, default: 10000, min: 0 },

  // Cấu hình GachTheFast / Auto Card + Chống Spam Thẻ
  tsrPartnerId: { type: String, default: '' },
  tsrPartnerKey: { type: String, default: '' },
  tsrApiUrl: { type: String, default: 'https://gachthefast.com' },
  cardCooldownSec: { type: Number, default: 15, min: 0 },
  maxPendingCards: { type: Number, default: 3, min: 1 },
  maxFailedStreak: { type: Number, default: 5, min: 1 },
  cardSpamBanMinutes: { type: Number, default: 30, min: 1 },
  cardRates: {
    type: Map,
    of: Number,
    default: {
      '10000': 80,
      '20000': 80,
      '30000': 80,
      '50000': 82,
      '100000': 82,
      '200000': 84,
      '300000': 84,
      '500000': 85,
      '1000000': 85
    }
  }
});

module.exports = mongoose.model('Config', configSchema);
