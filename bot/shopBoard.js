const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');
const Config = require('../models/Config');
const Product = require('../models/Product');

function formatVND(amount) {
  return new Intl.NumberFormat('vi-VN').format(amount) + 'đ';
}

async function buildShopPayload() {
  const products = await Product.find().sort({ createdAt: 1 });

  const embed = new EmbedBuilder()
    .setColor('#00F0FF')
    .setTitle('🛒 HỆ THỐNG BÁN HÀNG TỰ ĐỘNG 24/7')
    .setDescription(
      'Chọn sản phẩm ở menu bên dưới để mua ngay. Hệ thống tự động giao tài khoản qua **Tin nhắn riêng (DMs)** ngay sau khi thanh toán!\n' +
      '⚠️ *Vui lòng mở nhận tin nhắn từ thành viên máy chủ trước khi mua.*'
    )
    .setTimestamp()
    .setFooter({ text: 'Auto Shop System • Cập nhật kho thời gian thực' });

  if (products.length === 0) {
    embed.addFields({
      name: '📦 Danh sách sản phẩm',
      value: '*Hiện tại cửa hàng chưa có sản phẩm nào. Vui lòng quay lại sau!*'
    });
  } else {
    const productListText = products
      .map((p, index) => {
        const stockStatus = p.accounts.length > 0 ? `🟢 Còn **${p.accounts.length}**` : '🔴 **Hết hàng**';
        return `**${index + 1}. ${p.name}**\n┣ 💰 Giá: **${formatVND(p.price)}** | 📦 Kho: ${stockStatus}\n┗ 📝 *${p.description}*`;
      })
      .join('\n\n');

    embed.addFields({ name: '📋 DANH SÁCH MẶT HÀNG', value: productListText });
  }

  const components = [];

  // Select Menu chọn sản phẩm (Chỉ hiển thị các sản phẩm còn hàng)
  const availableProducts = products.filter((p) => p.accounts.length > 0).slice(0, 25);
  if (availableProducts.length > 0) {
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId('select_buy_product')
      .setPlaceholder('🛍️ Chọn sản phẩm bạn muốn mua tại đây...')
      .addOptions(
        availableProducts.map((p) => ({
          label: `${p.name} - ${formatVND(p.price)}`,
          description: `Còn lại: ${p.accounts.length} tài khoản`,
          value: p._id.toString()
        }))
      );

    components.push(new ActionRowBuilder().addComponents(selectMenu));
  }

  // Các nút chức năng: Nạp tiền & Kiểm tra số dư
  const buttonRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('btn_deposit')
      .setLabel('💳 Nạp Tiền')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('btn_check_balance')
      .setLabel('💰 Kiểm Tra Số Dư')
      .setStyle(ButtonStyle.Primary)
  );

  components.push(buttonRow);

  return { embeds: [embed], components };
}

/**
 * Hàm cập nhật hoặc gửi mới Bảng Bán Hàng cố định
 * @param {Client} client - Discord Client
 * @param {Boolean} forceNew - Nếu true (Admin bấm nút trên Web), sẽ xóa cũ gửi mới
 */
async function updateShopBoard(client, forceNew = false) {
  if (!client || !client.isReady()) return { success: false, message: 'Bot chưa sẵn sàng!' };

  let config = await Config.findOne({ key: 'main' });
  if (!config || !config.shopChannelId) {
    return { success: false, message: 'Chưa cấu hình Shop Channel ID!' };
  }

  try {
    const channel = await client.channels.fetch(config.shopChannelId);
    if (!channel || !channel.isTextBased()) {
      return { success: false, message: 'Không tìm thấy kênh văn bản hợp lệ!' };
    }

    const payload = await buildShopPayload();

    if (!forceNew && config.shopMessageId) {
      try {
        const existingMsg = await channel.messages.fetch(config.shopMessageId);
        if (existingMsg) {
          await existingMsg.edit(payload);
          return { success: true, message: 'Đã cập nhật bảng bán hàng thành công!' };
        }
      } catch (err) {
        // Tin nhắn cũ bị xóa tay -> Sẽ tự gửi tin nhắn mới bên dưới
      }
    }

    // Xóa tin nhắn cũ nếu Admin bấm Làm mới
    if (forceNew && config.shopMessageId) {
      try {
        const oldMsg = await channel.messages.fetch(config.shopMessageId);
        if (oldMsg) await oldMsg.delete();
      } catch (_) {}
    }

    const newMsg = await channel.send(payload);
    config.shopMessageId = newMsg.id;
    await config.save();

    return { success: true, message: 'Đã gửi bảng bán hàng mới thành công!' };
  } catch (error) {
    console.error('[ShopBoard Error]:', error);
    return { success: false, message: `Lỗi Discord API: ${error.message}` };
  }
}

module.exports = { updateShopBoard, formatVND };
