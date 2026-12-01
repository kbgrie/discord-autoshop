require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const mongoose = require('mongoose');
const { initDiscordBot } = require('./bot/client');
const webRoutes = require('./web/routes');

const app = express();
const PORT = process.env.PORT || 3000;

// Cấu hình Proxy cho Render (bắt buộc để cookie session & req.protocol hoạt động chuẩn HTTPS)
app.set('trust proxy', 1);

// Middleware xử lý dữ liệu Form & JSON Webhook
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.json({ limit: '10mb' }));

// Cấu hình Session Admin
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'discord_autoshop_secret_key_2026',
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 24 * 60 * 60 * 1000, // 24 giờ
      secure: process.env.NODE_ENV === 'production'
    }
  })
);

// Cấu hình EJS View Engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'web', 'views'));

// Kết nối MongoDB Atlas & Khởi chạy hệ thống
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log('[MongoDB Atlas] Kết nối cơ sở dữ liệu thành công!');

    // Khởi chạy Discord Bot
    const discordClient = initDiscordBot();

    // Truyền instance Discord Client vào mọi HTTP Request để Web Dashboard có thể điều khiển Bot
    app.use((req, res, next) => {
      req.discordClient = discordClient;
      next();
    });

    // Nạp toàn bộ Routes Web Admin, Webhook SePay, Callback TheSieuRe & /ping
    app.use('/', webRoutes);

    app.listen(PORT, () => {
      console.log(`[Express Server] Hệ thống đang chạy tại cổng ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('[MongoDB Atlas] Lỗi kết nối:', err);
    process.exit(1);
  });
