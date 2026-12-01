const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const axios = require('axios');
const { EmbedBuilder } = require('discord.js');
const Config = require('../models/Config');
const Product = require('../models/Product');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { updateShopBoard, formatVND } = require('../bot/shopBoard');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });

function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) {
    return next();
  }
  return res.redirect('/login');
}

async function getShopChannelLink(client, shopChannelId) {
  if (!shopChannelId || !shopChannelId.trim()) return null;
  const cleanChannelId = shopChannelId.trim();

  if (client && client.isReady()) {
    try {
      const channel = await client.channels.fetch(cleanChannelId);
      if (channel && channel.guildId) {
        return `https://discord.com/channels/${channel.guildId}/${channel.id}`;
      }
    } catch (_) {}
  }

  return `https://discord.com/channels/@me/${cleanChannelId}`;
}

async function sendRestockWebhookNotification(webhookUrl, product, addedCount, shopChannelLink) {
  if (!webhookUrl || !webhookUrl.trim().startsWith('https://discord.com/api/webhooks/')) {
    return;
  }

  const buyGuideText = shopChannelLink
    ? `\n\n🛒 **Mua ngay tại kênh bán hàng:** [Bấm để vào kênh mua hàng](${shopChannelLink})`
    : '';

  try {
    await axios.post(webhookUrl.trim(), {
      username: 'Auto Shop • Cập Nhật Kho',
      embeds: [
        {
          title: '📦 CẬP NHẬT KHO HÀNG MỚI!',
          color: 0x00f0ff,
          description:
            `Sản phẩm **${product.name}** vừa được bổ sung thêm tài khoản mới vào kho!` +
            buyGuideText,
          fields: [
            {
              name: '➕ Số lượng vừa up',
              value: `**+${addedCount}** tài khoản`,
              inline: true
            },
            {
              name: '💰 Giá bán',
              value: `**${formatVND(product.price)}**`,
              inline: true
            },
            {
              name: '📊 Tổng tồn kho hiện tại',
              value: `**${product.accounts.length}** tài khoản`,
              inline: true
            }
          ],
          timestamp: new Date().toISOString(),
          footer: {
            text: 'Hệ thống Bán Hàng Tự Động 24/7'
          }
        }
      ]
    });
  } catch (err) {
    console.error('[Restock Webhook Error]:', err.message);
  }
}

router.get('/ping', (req, res) => {
  res.status(200).json({ status: 'alive', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

router.get('/login', (req, res) => {
  if (req.session && req.session.isAdmin) return res.redirect('/admin');
  res.render('login', { error: null });
});

router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (username === process.env.ADMIN_USER && password === process.env.ADMIN_PASS) {
    req.session.isAdmin = true;
    return res.redirect('/admin');
  }
  return res.render('login', { error: 'Sai tài khoản hoặc mật khẩu quản trị!' });
});

router.get('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});

router.get('/', (req, res) => res.redirect('/admin'));

router.get('/admin', requireAuth, async (req, res) => {
  let config = await Config.findOne({ key: 'main' });
  if (!config) config = await Config.create({ key: 'main' });

  const searchDiscordId = (req.query.searchId || '').trim();
  const userFilter = searchDiscordId
    ? { discordId: { $regex: searchDiscordId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }
    : {};

  const users = await User.find(userFilter).sort({ updatedAt: -1 }).limit(30);
  const products = await Product.find().sort({ createdAt: -1 });
  const transactions = await Transaction.find().sort({ createdAt: -1 }).limit(50);

  const bankAgg = await Transaction.aggregate([
    { $match: { type: 'BANK', status: 'completed' } },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$actualReceived', '$amount'] } } } }
  ]);

  const cardAgg = await Transaction.aggregate([
    { $match: { type: 'CARD', status: 'completed' } },
    { $group: { _id: null, total: { $sum: { $ifNull: ['$actualReceived', '$amount'] } } } }
  ]);

  const purchaseAgg = await Transaction.aggregate([
    { $match: { type: 'PURCHASE', status: 'completed' } },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]);

  const activeBalanceAgg = await User.aggregate([
    { $group: { _id: null, total: { $sum: '$balance' } } }
  ]);

  const totalBankAmount = bankAgg[0]?.total || 0;
  const totalCardAmount = cardAgg[0]?.total || 0;
  const totalDepositRevenue = totalBankAmount + totalCardAmount;
  const totalSalesRevenue = purchaseAgg[0]?.total || 0;
  const currentUserBalances = activeBalanceAgg[0]?.total || 0;
  const totalUsers = await User.countDocuments();

  const baseUrl = process.env.APP_URL
    ? process.env.APP_URL.replace(/\/$/, '')
    : `${req.protocol}://${req.get('host')}`;

  res.render('dashboard', {
    config,
    users,
    searchDiscordId,
    products,
    transactions,
    stats: {
      totalBankAmount,
      totalCardAmount,
      totalDepositRevenue,
      totalSalesRevenue,
      currentUserBalances,
      totalUsers
    },
    baseUrl,
    flash: req.session.flash || null
  });
  req.session.flash = null;
});

// Cộng hoặc trừ thẳng tiền theo Discord ID
router.post('/admin/users/adjust-balance', requireAuth, async (req, res) => {
  const discordId = (req.body.discordId || '').trim();
  const action = req.body.action; // 'add' | 'sub'
  const rawAmount = parseInt(req.body.amount, 10);

  if (!discordId) {
    req.session.flash = { type: 'error', text: 'Vui lòng nhập Discord ID của khách hàng!' };
    return res.redirect('/admin');
  }

  if (isNaN(rawAmount) || rawAmount <= 0) {
    req.session.flash = { type: 'error', text: 'Số tiền điều chỉnh phải lớn hơn 0!' };
    return res.redirect(`/admin?searchId=${encodeURIComponent(discordId)}`);
  }

  if (action === 'add') {
    let user = await User.findOne({ discordId });
    if (!user && req.discordClient && req.discordClient.isReady()) {
      try {
        const fetchedUser = await req.discordClient.users.fetch(discordId);
        user = await User.create({
          discordId,
          username: fetchedUser.tag || fetchedUser.username,
          balance: 0
        });
      } catch (_) {}
    }

    if (!user) {
      user = await User.create({
        discordId,
        username: `User_${discordId}`,
        balance: 0
      });
    }

    user.balance += rawAmount;
    user.totalDeposited += rawAmount;
    user.updatedAt = new Date();
    await user.save();

    const txCode = `ADMIN_ADD_${Date.now().toString().slice(-6)}`;
    await Transaction.create({
      orderCode: txCode,
      discordId,
      username: user.username,
      type: 'BANK',
      amount: rawAmount,
      actualReceived: rawAmount,
      status: 'completed'
    });

    if (req.discordClient && req.discordClient.isReady()) {
      try {
        const dUser = await req.discordClient.users.fetch(discordId);
        await dUser.send(
          `💎 **Admin đã cộng +${formatVND(rawAmount)}** vào tài khoản của bạn!\n` +
          `• **Số dư hiện tại:** **${formatVND(user.balance)}**`
        );
      } catch (_) {}
    }

    req.session.flash = {
      type: 'success',
      text: `Đã cộng +${formatVND(rawAmount)} cho Discord ID ${discordId}. Số dư mới: ${formatVND(user.balance)}.`
    };
    return res.redirect(`/admin?searchId=${encodeURIComponent(discordId)}`);
  }

  if (action === 'sub') {
    const updatedUser = await User.findOneAndUpdate(
      { discordId, balance: { $gte: rawAmount } },
      {
        $inc: { balance: -rawAmount },
        $set: { updatedAt: new Date() }
      },
      { new: true }
    );

    if (!updatedUser) {
      req.session.flash = {
        type: 'error',
        text: `Không thể trừ ${formatVND(rawAmount)} của Discord ID ${discordId} (không tìm thấy user hoặc số dư không đủ).`
      };
      return res.redirect(`/admin?searchId=${encodeURIComponent(discordId)}`);
    }

    const txCode = `ADMIN_SUB_${Date.now().toString().slice(-6)}`;
    await Transaction.create({
      orderCode: txCode,
      discordId,
      username: updatedUser.username,
      type: 'PURCHASE',
      amount: rawAmount,
      actualReceived: rawAmount,
      status: 'completed',
      productName: 'Admin trừ số dư',
      quantity: 1
    });

    if (req.discordClient && req.discordClient.isReady()) {
      try {
        const dUser = await req.discordClient.users.fetch(discordId);
        await dUser.send(
          `⚠️ **Admin đã trừ -${formatVND(rawAmount)}** khỏi số dư tài khoản của bạn!\n` +
          `• **Số dư hiện tại:** **${formatVND(updatedUser.balance)}**`
        );
      } catch (_) {}
    }

    req.session.flash = {
      type: 'success',
      text: `Đã trừ -${formatVND(rawAmount)} của Discord ID ${discordId}. Số dư mới: ${formatVND(updatedUser.balance)}.`
    };
    return res.redirect(`/admin?searchId=${encodeURIComponent(discordId)}`);
  }

  req.session.flash = { type: 'error', text: 'Thao tác không hợp lệ!' };
  res.redirect('/admin');
});

router.post('/admin/products/add', requireAuth, async (req, res) => {
  const { name, price, description } = req.body;
  await Product.create({
    name: name.trim(),
    price: parseInt(price, 10),
    description: (description || '').trim() || 'Tài khoản chất lượng cao, giao tự động 24/7'
  });

  await updateShopBoard(req.discordClient, false);
  req.session.flash = { type: 'success', text: 'Đã thêm sản phẩm mới và cập nhật bảng giá Discord!' };
  res.redirect('/admin');
});

router.post('/admin/products/edit/:id', requireAuth, async (req, res) => {
  const { name, price, description } = req.body;
  await Product.findByIdAndUpdate(req.params.id, {
    name: name.trim(),
    price: parseInt(price, 10),
    description: (description || '').trim() || 'Tài khoản chất lượng cao, giao tự động 24/7'
  });

  await updateShopBoard(req.discordClient, false);
  req.session.flash = { type: 'success', text: 'Đã cập nhật thông tin sản phẩm!' };
  res.redirect('/admin');
});

router.post('/admin/products/delete/:id', requireAuth, async (req, res) => {
  await Product.findByIdAndDelete(req.params.id);
  await updateShopBoard(req.discordClient, false);
  req.session.flash = { type: 'success', text: 'Đã xóa sản phẩm và cập nhật bảng giá Discord!' };
  res.redirect('/admin');
});

router.post('/admin/products/upload-acc/:id', requireAuth, upload.single('accFile'), async (req, res) => {
  const product = await Product.findById(req.params.id);
  if (!product) {
    req.session.flash = { type: 'error', text: 'Không tìm thấy sản phẩm!' };
    return res.redirect('/admin');
  }

  let rawText = req.body.accText || '';
  if (req.file && req.file.buffer) {
    rawText += '\n' + req.file.buffer.toString('utf-8');
  }

  const newLines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const existingSet = new Set(product.accounts);
  let addedCount = 0;

  for (const line of newLines) {
    if (!existingSet.has(line)) {
      existingSet.add(line);
      product.accounts.push(line);
      addedCount++;
    }
  }

  await product.save();
  await updateShopBoard(req.discordClient, false);

  if (addedCount > 0) {
    const config = await Config.findOne({ key: 'main' });
    const shopChannelLink = await getShopChannelLink(req.discordClient, config?.shopChannelId);
    await sendRestockWebhookNotification(config?.restockWebhookUrl, product, addedCount, shopChannelLink);
  }

  req.session.flash = {
    type: 'success',
    text: `Đã nạp thành công ${addedCount} tài khoản mới (đã lọc trùng/dòng trống) vào "${product.name}", cập nhật Discord và gửi Webhook thông báo!`
  };
  res.redirect('/admin');
});

router.post('/admin/config/shop', requireAuth, async (req, res) => {
  const { shopChannelId, restockWebhookUrl, actionType } = req.body;
  let config = await Config.findOne({ key: 'main' });
  config.shopChannelId = (shopChannelId || '').trim();
  config.restockWebhookUrl = (restockWebhookUrl || '').trim();
  await config.save();

  if (actionType === 'save_webhook_only') {
    req.session.flash = { type: 'success', text: 'Đã lưu cấu hình kênh & Webhook thông báo hàng mới!' };
    return res.redirect('/admin');
  }

  const forceNew = actionType === 'send_new';
  const result = await updateShopBoard(req.discordClient, forceNew);

  req.session.flash = {
    type: result.success ? 'success' : 'error',
    text: result.message
  };
  res.redirect('/admin');
});

router.post('/admin/config/toggle', requireAuth, async (req, res) => {
  const { gate } = req.body;
  let config = await Config.findOne({ key: 'main' });

  if (gate === 'bank') {
    config.bankEnabled = !config.bankEnabled;
  } else if (gate === 'card') {
    config.cardEnabled = !config.cardEnabled;
  }

  await config.save();
  req.session.flash = {
    type: 'success',
    text: `Đã ${gate === 'bank' ? (config.bankEnabled ? 'BẬT' : 'TẮT') + ' Auto Bank' : (config.cardEnabled ? 'BẬT' : 'TẮT') + ' Auto Card'}!`
  };
  res.redirect('/admin');
});

router.post('/admin/config/bank', requireAuth, async (req, res) => {
  const { bankId, accountNo, accountName, sepayApiToken, bankPrefix, minBankDeposit } = req.body;
  const parsedMin = parseInt(minBankDeposit, 10);

  await Config.findOneAndUpdate(
    { key: 'main' },
    {
      bankId: bankId.trim().toUpperCase(),
      accountNo: accountNo.trim(),
      accountName: accountName.trim().toUpperCase(),
      sepayApiToken: sepayApiToken.trim(),
      bankPrefix: bankPrefix.trim() || 'Camon',
      minBankDeposit: isNaN(parsedMin) || parsedMin < 0 ? 10000 : parsedMin
    }
  );
  req.session.flash = { type: 'success', text: 'Đã lưu cấu hình Auto Bank (SePay) & Min nạp!' };
  res.redirect('/admin');
});

router.post('/admin/config/card', requireAuth, async (req, res) => {
  const { tsrPartnerId, tsrPartnerKey, tsrApiUrl } = req.body;
  const denominations = ['10000', '20000', '30000', '50000', '100000', '200000', '300000', '500000', '1000000'];
  const cardRates = {};

  for (const denom of denominations) {
    const val = parseFloat(req.body[`rate_${denom}`]);
    cardRates[denom] = isNaN(val) ? 80 : val;
  }

  await Config.findOneAndUpdate(
    { key: 'main' },
    {
      tsrPartnerId: tsrPartnerId.trim(),
      tsrPartnerKey: tsrPartnerKey.trim(),
      tsrApiUrl: tsrApiUrl.trim() || 'https://thesieure.com',
      cardRates
    }
  );

  req.session.flash = { type: 'success', text: 'Đã lưu cấu hình Auto Card (TheSieuRe) & bảng chiết khấu!' };
  res.redirect('/admin');
});

router.post('/api/webhook/sepay', async (req, res) => {
  try {
    const config = await Config.findOne({ key: 'main' });
    if (!config || !config.sepayApiToken) {
      return res.status(403).json({ success: false, message: 'Chưa cấu hình SePay Token' });
    }

    const authHeader = req.headers['authorization'] || '';
    const expectedHeader = `Apikey ${config.sepayApiToken}`;
    if (authHeader !== expectedHeader) {
      return res.status(401).json({ success: false, message: 'Unauthorized Apikey' });
    }

    const { content, transferAmount, transferType } = req.body;
    if (transferType && transferType !== 'in') {
      return res.status(200).json({ success: true, message: 'Ignored outgoing transfer' });
    }

    const amount = parseInt(transferAmount, 10);
    if (!content || isNaN(amount) || amount <= 0) {
      return res.status(200).json({ success: true, message: 'Invalid content or amount' });
    }

    const prefix = (config.bankPrefix || 'Camon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`${prefix}_?(\\d+)`, 'i');
    const match = content.match(regex);

    if (!match) {
      return res.status(200).json({ success: true, message: 'No matching order code in content' });
    }

    const digits = match[1];
    const minDeposit = config.minBankDeposit ?? 10000;

    if (amount < minDeposit) {
      const failedTx = await Transaction.findOneAndUpdate(
        {
          orderCode: new RegExp(`^${prefix}_?${digits}$`, 'i'),
          type: 'BANK',
          status: 'pending'
        },
        {
          $set: {
            status: 'failed',
            amount,
            actualReceived: 0
          }
        },
        { new: true }
      );

      if (failedTx && req.discordClient && req.discordClient.isReady()) {
        try {
          const discordUser = await req.discordClient.users.fetch(failedTx.discordId);
          await discordUser.send(
            `⚠️ **Giao dịch \`${failedTx.orderCode}\` chưa đạt mức nạp tối thiểu!**\n` +
            `• Số tiền chuyển: **${formatVND(amount)}**\n` +
            `• Mức nạp tối thiểu: **${formatVND(minDeposit)}**\n` +
            `👉 Vui lòng liên hệ Admin để được hỗ trợ xử lý giao dịch này.`
          );
        } catch (_) {}
      }

      return res.status(200).json({ success: true, message: 'Amount below minimum deposit' });
    }

    const tx = await Transaction.findOneAndUpdate(
      {
        orderCode: new RegExp(`^${prefix}_?${digits}$`, 'i'),
        type: 'BANK',
        status: 'pending'
      },
      {
        $set: {
          status: 'completed',
          amount,
          actualReceived: amount
        }
      },
      { new: true }
    );

    if (!tx) {
      return res.status(200).json({ success: true, message: 'Transaction already processed or not found' });
    }

    const user = await User.findOneAndUpdate(
      { discordId: tx.discordId },
      {
        $inc: { balance: amount, totalDeposited: amount },
        $set: { updatedAt: new Date() }
      },
      { new: true, upsert: true }
    );

    if (req.discordClient && req.discordClient.isReady()) {
      try {
        const discordUser = await req.discordClient.users.fetch(tx.discordId);
        const embed = new EmbedBuilder()
          .setColor('#00FF88')
          .setTitle('✅ NẠP TIỀN NGÂN HÀNG THÀNH CÔNG')
          .setDescription(
            `Hệ thống đã nhận được khoản chuyển khoản của bạn!\n` +
            `• **Mã giao dịch:** \`${tx.orderCode}\`\n` +
            `• **Số tiền cộng:** **+${formatVND(amount)}**\n` +
            `• **Số dư hiện tại:** **${formatVND(user.balance)}**`
          )
          .setTimestamp();
        await discordUser.send({ embeds: [embed] });
      } catch (dmErr) {
        console.log(`[SePay DM] Không thể gửi DM cho ${tx.discordId} (User khóa DM).`);
      }
    }

    return res.status(200).json({ success: true, message: 'Processed successfully' });
  } catch (error) {
    console.error('[SePay Webhook Error]:', error);
    return res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
});

router.all('/api/callback/thesieure', async (req, res) => {
  try {
    const data = Object.keys(req.body || {}).length > 0 ? req.body : req.query;
    const { status, request_id, value, callback_sign, code, serial } = data;

    const config = await Config.findOne({ key: 'main' });
    if (!config || !config.tsrPartnerKey) {
      return res.status(400).send('Missing config');
    }

    const tx = await Transaction.findOne({ orderCode: request_id, type: 'CARD', status: 'pending' });
    if (!tx) {
      return res.status(200).send('Transaction not found or already handled');
    }

    const rawCode = code || tx.cardCode;
    const rawSerial = serial || tx.cardSerial;
    const expectedSign = crypto
      .createHash('md5')
      .update(`${config.tsrPartnerKey}${rawCode}${rawSerial}`)
      .digest('hex');

    if (callback_sign !== expectedSign) {
      console.warn(`[TheSieuRe Callback] Sai chữ ký cho đơn ${request_id}`);
      return res.status(403).send('Invalid signature');
    }

    const statusCode = parseInt(status, 10);

    if (statusCode === 1 || statusCode === 2) {
      const realValue = parseInt(value, 10) || tx.amount;
      const ratePercent = config.cardRates.get(String(realValue)) || 80;
      const actualReceived = Math.floor((realValue * ratePercent) / 100);

      tx.status = 'completed';
      tx.amount = realValue;
      tx.actualReceived = actualReceived;
      await tx.save();

      const user = await User.findOneAndUpdate(
        { discordId: tx.discordId },
        {
          $inc: { balance: actualReceived, totalDeposited: actualReceived },
          $set: { updatedAt: new Date() }
        },
        { new: true }
      );

      if (req.discordClient && req.discordClient.isReady()) {
        try {
          const discordUser = await req.discordClient.users.fetch(tx.discordId);
          const embed = new EmbedBuilder()
            .setColor('#00FF88')
            .setTitle('✅ NẠP THẺ CÀO THÀNH CÔNG')
            .setDescription(
              `Thẻ **${tx.cardTelco}** mệnh giá **${formatVND(realValue)}** đã được duyệt!\n` +
              `• **Mã giao dịch:** \`${tx.orderCode}\`\n` +
              `• **Chiết khấu nhận (${ratePercent}%):** **+${formatVND(actualReceived)}**\n` +
              `• **Số dư hiện tại:** **${formatVND(user.balance)}**`
            )
            .setTimestamp();
          await discordUser.send({ embeds: [embed] });
        } catch (_) {}
      }
    } else {
      tx.status = 'failed';
      await tx.save();

      if (req.discordClient && req.discordClient.isReady()) {
        try {
          const discordUser = await req.discordClient.users.fetch(tx.discordId);
          await discordUser.send(
            `❌ **Nạp thẻ thất bại!** Mã giao dịch \`${tx.orderCode}\` (Seri: \`${tx.cardSerial}\`) không hợp lệ hoặc đã được sử dụng.`
          );
        } catch (_) {}
      }
    }

    return res.status(200).send('OK');
  } catch (error) {
    console.error('[TheSieuRe Callback Error]:', error);
    return res.status(500).send('Server Error');
  }
});

module.exports = router;
