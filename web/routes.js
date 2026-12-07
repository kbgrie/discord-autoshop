const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const axios = require('axios');
const { EmbedBuilder } = require('discord.js');
const Config = require('../models/Config');
const Product = require('../models/Product');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const RestockLog = require('../models/RestockLog');
const { updateShopBoard, formatVND } = require('../bot/shopBoard');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });

const userCardRateMap = new Map();

function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) {
    return next();
  }
  return res.redirect('/login');
}

function requireAuthApi(req, res, next) {
  if (req.session && req.session.isAdmin) {
    return next();
  }
  return res.status(401).json({ success: false, message: 'Unauthorized' });
}

async function validateCardAntiSpam(discordId, serial, code) {
  let config = await Config.findOne({ key: 'main' });
  if (!config) config = await Config.create({ key: 'main' });

  if (!config.cardEnabled) {
    return { allowed: false, reason: 'Cổng nạp thẻ hiện đang tạm tắt.' };
  }

  const cleanSerial = String(serial || '').trim();
  const cleanCode = String(code || '').trim();
  const cleanDiscordId = String(discordId || '').trim();

  if (!cleanSerial || !cleanCode || !cleanDiscordId) {
    return { allowed: false, reason: 'Thiếu thông tin mã thẻ, seri hoặc Discord ID.' };
  }

  const now = Date.now();
  const state = userCardRateMap.get(cleanDiscordId) || {
    lastSubmitAt: 0,
    bannedUntil: 0,
    failedStreak: 0
  };

  if (state.bannedUntil > now) {
    const remainSec = Math.ceil((state.bannedUntil - now) / 1000);
    return {
      allowed: false,
      reason: `Bạn đang bị tạm khóa nạp thẻ do gửi sai/lỗi nhiều lần. Thử lại sau ${remainSec} giây.`
    };
  }

  const cooldownMs = (Number(config.cardCooldownSec ?? 15)) * 1000;
  if (cooldownMs > 0 && state.lastSubmitAt > 0 && now - state.lastSubmitAt < cooldownMs) {
    const waitSec = Math.ceil((cooldownMs - (now - state.lastSubmitAt)) / 1000);
    return {
      allowed: false,
      reason: `Vui lòng đợi ${waitSec} giây trước khi gửi thẻ tiếp theo để tránh spam.`
    };
  }

  const maxPending = Number(config.maxPendingCards ?? 3);
  const pendingCount = await Transaction.countDocuments({
    discordId: cleanDiscordId,
    type: 'CARD',
    status: 'pending'
  });
  if (pendingCount >= maxPending) {
    return {
      allowed: false,
      reason: `Bạn đang có ${pendingCount}/${maxPending} thẻ chờ duyệt. Vui lòng đợi xử lý xong trước khi gửi thêm.`
    };
  }

  const duplicateTx = await Transaction.findOne({
    type: 'CARD',
    $or: [
      { cardSerial: cleanSerial, status: { $in: ['pending', 'completed'] } },
      { cardCode: cleanCode, status: { $in: ['pending', 'completed'] } }
    ]
  });

  if (duplicateTx) {
    recordCardFailedAttempt(cleanDiscordId, config);
    return {
      allowed: false,
      reason: 'Seri hoặc mã thẻ này đã tồn tại trên hệ thống (đang chờ duyệt hoặc đã xử lý).'
    };
  }

  state.lastSubmitAt = now;
  userCardRateMap.set(cleanDiscordId, state);

  return { allowed: true, config };
}

function recordCardFailedAttempt(discordId, config) {
  const cleanDiscordId = String(discordId || '').trim();
  if (!cleanDiscordId) return;

  const now = Date.now();
  const state = userCardRateMap.get(cleanDiscordId) || {
    lastSubmitAt: now,
    bannedUntil: 0,
    failedStreak: 0
  };

  state.failedStreak = (state.failedStreak || 0) + 1;
  const maxFailed = Number(config?.maxFailedStreak ?? 5);
  const banMs = (Number(config?.cardSpamBanMinutes ?? 30)) * 60 * 1000;

  if (state.failedStreak >= maxFailed) {
    state.bannedUntil = now + banMs;
    state.failedStreak = 0;
  }

  userCardRateMap.set(cleanDiscordId, state);
}

function resetCardFailedAttempt(discordId) {
  const cleanDiscordId = String(discordId || '').trim();
  if (!cleanDiscordId) return;
  const state = userCardRateMap.get(cleanDiscordId) || {
    lastSubmitAt: 0,
    bannedUntil: 0,
    failedStreak: 0
  };
  state.failedStreak = 0;
  state.bannedUntil = 0;
  userCardRateMap.set(cleanDiscordId, state);
}

async function ensureStatsResetCycle(config) {
  const days = Number(config?.statsResetDays ?? 0);
  if (!config || isNaN(days) || days <= 0) {
    return config;
  }

  const now = new Date();
  if (!config.statsResetAt) {
    config.statsResetAt = now;
    await config.save();
    return config;
  }

  const cycleMs = days * 24 * 60 * 60 * 1000;
  const elapsed = now.getTime() - new Date(config.statsResetAt).getTime();

  if (elapsed >= cycleMs) {
    config.statsResetAt = now;
    await config.save();
  }

  return config;
}

async function buildDashboardSnapshot(searchDiscordId = '') {
  let config = await Config.findOne({ key: 'main' });
  if (!config) config = await Config.create({ key: 'main' });
  config = await ensureStatsResetCycle(config);

  const cleanSearch = (searchDiscordId || '').trim();
  const userFilter = cleanSearch
    ? { discordId: { $regex: cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }
    : {};

  const [users, products, transactions, restockLogs, totalUsers] = await Promise.all([
    User.find(userFilter).sort({ updatedAt: -1 }).limit(30),
    Product.find().sort({ createdAt: -1 }),
    Transaction.find().sort({ createdAt: -1 }).limit(50),
    RestockLog.find().sort({ createdAt: -1 }).limit(30),
    User.countDocuments()
  ]);

  const resetDays = Number(config.statsResetDays ?? 0);
  const statsMatch = { status: 'completed' };
  if (resetDays > 0 && config.statsResetAt) {
    statsMatch.createdAt = { $gte: new Date(config.statsResetAt) };
  }

  const [bankAgg, cardAgg, purchaseAgg, activeBalanceAgg] = await Promise.all([
    Transaction.aggregate([
      { $match: { ...statsMatch, type: 'BANK' } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$actualReceived', '$amount'] } } } }
    ]),
    Transaction.aggregate([
      { $match: { ...statsMatch, type: 'CARD' } },
      { $group: { _id: null, total: { $sum: { $ifNull: ['$actualReceived', '$amount'] } } } }
    ]),
    Transaction.aggregate([
      { $match: { ...statsMatch, type: 'PURCHASE' } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]),
    User.aggregate([
      { $group: { _id: null, total: { $sum: '$balance' } } }
    ])
  ]);

  const totalBankAmount = bankAgg[0]?.total || 0;
  const totalCardAmount = cardAgg[0]?.total || 0;
  const totalDepositRevenue = totalBankAmount + totalCardAmount;
  const totalSalesRevenue = purchaseAgg[0]?.total || 0;
  const currentUserBalances = activeBalanceAgg[0]?.total || 0;
  const totalStockCount = products.reduce((sum, p) => sum + (p.accounts?.length || 0), 0);

  return {
    config,
    users,
    products,
    transactions,
    restockLogs,
    stats: {
      totalBankAmount,
      totalCardAmount,
      totalDepositRevenue,
      totalSalesRevenue,
      currentUserBalances,
      totalUsers,
      totalStockCount
    }
  };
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
  const searchDiscordId = (req.query.searchId || '').trim();
  const snapshot = await buildDashboardSnapshot(searchDiscordId);

  const baseUrl = process.env.APP_URL
    ? process.env.APP_URL.replace(/\/$/, '')
    : `${req.protocol}://${req.get('host')}`;

  res.render('dashboard', {
    config: snapshot.config,
    users: snapshot.users,
    searchDiscordId,
    products: snapshot.products,
    transactions: snapshot.transactions,
    restockLogs: snapshot.restockLogs,
    stats: snapshot.stats,
    baseUrl,
    flash: req.session.flash || null
  });
  req.session.flash = null;
});

router.get('/admin/api/realtime', requireAuthApi, async (req, res) => {
  try {
    const searchDiscordId = (req.query.searchId || '').trim();
    const snapshot = await buildDashboardSnapshot(searchDiscordId);

    res.json({
      success: true,
      serverTime: new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
      stats: snapshot.stats,
      products: snapshot.products.map((p) => ({
        id: String(p._id),
        name: p.name,
        price: p.price,
        stock: p.accounts ? p.accounts.length : 0
      })),
      users: snapshot.users.map((u) => ({
        discordId: u.discordId,
        username: u.username,
        balance: u.balance || 0,
        totalDeposited: u.totalDeposited || 0,
        totalSpent: u.totalSpent || 0
      })),
      transactions: snapshot.transactions.map((tx) => ({
        orderCode: tx.orderCode,
        discordId: tx.discordId,
        username: tx.username,
        type: tx.type,
        detail:
          tx.type === 'PURCHASE'
            ? `${tx.productName} (x${tx.quantity})`
            : tx.type === 'CARD'
            ? `${tx.cardTelco} - Seri: ${tx.cardSerial}`
            : 'Chuyển khoản VietQR',
        displayAmount: tx.actualReceived || tx.amount || 0,
        status: tx.status,
        createdAtStr: new Date(tx.createdAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
      }))
    });
  } catch (err) {
    console.error('[Dashboard Realtime API Error]:', err.message);
    res.status(500).json({ success: false, message: 'Realtime fetch failed' });
  }
});

router.get('/admin/restock-logs/:id/accounts', requireAuthApi, async (req, res) => {
  try {
    const log = await RestockLog.findById(req.params.id);
    if (!log) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy lịch sử up acc!' });
    }
    return res.json({
      success: true,
      productName: log.productName,
      addedCount: log.addedCount,
      text: (log.accounts || []).join('\n')
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy danh sách tài khoản!' });
  }
});

router.get('/admin/restock-logs/:id/download', requireAuth, async (req, res) => {
  try {
    const log = await RestockLog.findById(req.params.id);
    if (!log) {
      req.session.flash = { type: 'error', text: 'Không tìm thấy lịch sử up acc để tải xuống!' };
      return res.redirect('/admin');
    }

    const safeProductName = (log.productName || 'accounts')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'accounts';

    const dateStamp = new Date(log.createdAt).toISOString().slice(0, 10);
    const fileName = `${safeProductName}_${log.addedCount}acc_${dateStamp}.txt`;
    const fileContent = (log.accounts || []).join('\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return res.send(fileContent);
  } catch (err) {
    req.session.flash = { type: 'error', text: 'Lỗi khi tạo file tải xuống!' };
    return res.redirect('/admin');
  }
});

// Xóa bản ghi lịch sử up acc VÀ xóa luôn các tài khoản của đợt up đó khỏi tồn kho sản phẩm
router.post('/admin/restock-logs/delete/:id', requireAuth, async (req, res) => {
  try {
    const log = await RestockLog.findById(req.params.id);
    if (!log) {
      req.session.flash = { type: 'error', text: 'Không tìm thấy bản ghi lịch sử up acc!' };
      return res.redirect('/admin');
    }

    const accountsToRemove = Array.isArray(log.accounts) ? log.accounts : [];
    let removedFromStock = 0;

    if (accountsToRemove.length > 0) {
      const product =
        (log.productId ? await Product.findById(log.productId) : null) ||
        (await Product.findOne({ name: log.productName }));

      if (product && Array.isArray(product.accounts)) {
        const removeCounts = new Map();
        for (const acc of accountsToRemove) {
          removeCounts.set(acc, (removeCounts.get(acc) || 0) + 1);
        }

        const beforeLen = product.accounts.length;
        const remainingAccounts = [];

        for (const acc of product.accounts) {
          const leftToRemove = removeCounts.get(acc) || 0;
          if (leftToRemove > 0) {
            removeCounts.set(acc, leftToRemove - 1);
          } else {
            remainingAccounts.push(acc);
          }
        }

        product.accounts = remainingAccounts;
        removedFromStock = beforeLen - remainingAccounts.length;
        await product.save();
        await updateShopBoard(req.discordClient, false);
      }
    }

    await RestockLog.findByIdAndDelete(req.params.id);

    req.session.flash = {
      type: 'success',
      text: `Đã xóa lịch sử up acc và gỡ ${removedFromStock}/${accountsToRemove.length} tài khoản khỏi tồn kho sản phẩm "${log.productName}"!`
    };
    return res.redirect('/admin');
  } catch (err) {
    console.error('[Delete Restock Log Error]:', err.message);
    req.session.flash = { type: 'error', text: 'Lỗi khi xóa lịch sử và tài khoản tồn kho!' };
    return res.redirect('/admin');
  }
});

router.post('/admin/config/stats-reset', requireAuth, async (req, res) => {
  const parsedDays = parseInt(req.body.statsResetDays, 10);
  const statsResetDays = isNaN(parsedDays) || parsedDays < 0 ? 0 : parsedDays;

  let config = await Config.findOne({ key: 'main' });
  if (!config) config = await Config.create({ key: 'main' });

  config.statsResetDays = statsResetDays;
  if (statsResetDays > 0 && !config.statsResetAt) {
    config.statsResetAt = new Date();
  } else if (statsResetDays === 0) {
    config.statsResetAt = null;
  }

  await config.save();

  req.session.flash = {
    type: 'success',
    text: statsResetDays === 0
      ? 'Đã tắt tự động xoá thống kê (để 0 = không tự xoá).'
      : `Đã bật tự động làm mới Tổng Tiền Nạp & Tổng Doanh Thu mỗi ${statsResetDays} ngày!`
  };
  res.redirect('/admin');
});

router.post('/admin/config/stats-reset-now', requireAuth, async (req, res) => {
  let config = await Config.findOne({ key: 'main' });
  if (!config) config = await Config.create({ key: 'main' });

  config.statsResetAt = new Date();
  await config.save();

  req.session.flash = {
    type: 'success',
    text: 'Đã xoá/reset ngay Tổng Tiền Nạp (Bank + Card) & Tổng Doanh Thu Bán Hàng về 0đ (lịch sử & số dư khách vẫn giữ nguyên)!'
  };
  res.redirect('/admin');
});

router.post('/admin/users/unban-card', requireAuth, async (req, res) => {
  const discordId = (req.body.discordId || '').trim();
  resetCardFailedAttempt(discordId);
  req.session.flash = {
    type: 'success',
    text: `Đã mở khóa/reset bộ đếm chống spam thẻ cho Discord ID ${discordId}.`
  };
  res.redirect(`/admin?searchId=${encodeURIComponent(discordId)}`);
});

router.post('/admin/users/adjust-balance', requireAuth, async (req, res) => {
  const discordId = (req.body.discordId || '').trim();
  const action = req.body.action;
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
  const addedAccounts = [];

  for (const line of newLines) {
    if (!existingSet.has(line)) {
      existingSet.add(line);
      product.accounts.push(line);
      addedAccounts.push(line);
    }
  }

  const addedCount = addedAccounts.length;

  await product.save();
  await updateShopBoard(req.discordClient, false);

  if (addedCount > 0) {
    await RestockLog.create({
      productId: product._id,
      productName: product.name,
      addedCount,
      accounts: addedAccounts
    });

    const config = await Config.findOne({ key: 'main' });
    const shopChannelLink = await getShopChannelLink(req.discordClient, config?.shopChannelId);
    await sendRestockWebhookNotification(config?.restockWebhookUrl, product, addedCount, shopChannelLink);
  }

  req.session.flash = {
    type: 'success',
    text: `Đã nạp thành công ${addedCount} tài khoản mới (đã lọc trùng/dòng trống) vào "${product.name}", lưu vào Lịch sử up acc và gửi Webhook thông báo!`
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
  const {
    tsrPartnerId,
    tsrPartnerKey,
    tsrApiUrl,
    cardCooldownSec,
    maxPendingCards,
    maxFailedStreak,
    cardSpamBanMinutes
  } = req.body;

  const denominations = ['10000', '20000', '30000', '50000', '100000', '200000', '300000', '500000', '1000000'];
  const cardRates = {};

  for (const denom of denominations) {
    const val = parseFloat(req.body[`rate_${denom}`]);
    cardRates[denom] = isNaN(val) ? 80 : val;
  }

  const parsedCooldown = parseInt(cardCooldownSec, 10);
  const parsedMaxPending = parseInt(maxPendingCards, 10);
  const parsedMaxFailed = parseInt(maxFailedStreak, 10);
  const parsedBanMin = parseInt(cardSpamBanMinutes, 10);

  await Config.findOneAndUpdate(
    { key: 'main' },
    {
      tsrPartnerId: tsrPartnerId.trim(),
      tsrPartnerKey: tsrPartnerKey.trim(),
      tsrApiUrl: (tsrApiUrl || '').trim() || 'https://gachthefast.com',
      cardCooldownSec: isNaN(parsedCooldown) || parsedCooldown < 0 ? 15 : parsedCooldown,
      maxPendingCards: isNaN(parsedMaxPending) || parsedMaxPending < 1 ? 3 : parsedMaxPending,
      maxFailedStreak: isNaN(parsedMaxFailed) || parsedMaxFailed < 1 ? 5 : parsedMaxFailed,
      cardSpamBanMinutes: isNaN(parsedBanMin) || parsedBanMin < 1 ? 30 : parsedBanMin,
      cardRates
    }
  );

  req.session.flash = { type: 'success', text: 'Đã lưu cấu hình GachTheFast & chính sách chống spam thẻ!' };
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

async function handleCardCallback(req, res, providerLabel) {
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
      console.warn(`[${providerLabel} Callback] Sai chữ ký cho đơn ${request_id}`);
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

      resetCardFailedAttempt(tx.discordId);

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

      recordCardFailedAttempt(tx.discordId, config);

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
    console.error(`[${providerLabel} Callback Error]:`, error);
    return res.status(500).send('Server Error');
  }
}

router.all('/api/callback/gachthefast', (req, res) => handleCardCallback(req, res, 'GachTheFast'));
router.all('/api/callback/thesieure', (req, res) => handleCardCallback(req, res, 'GachTheFast/TSR'));

module.exports = router;
module.exports.validateCardAntiSpam = validateCardAntiSpam;
module.exports.recordCardFailedAttempt = recordCardFailedAttempt;
module.exports.resetCardFailedAttempt = resetCardFailedAttempt;
