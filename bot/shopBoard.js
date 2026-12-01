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
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const stockStatus = p.accounts.length > 0 ? `🟢 Còn **${p.accounts.length}**` : '🔴 **Hết hàng**';
      const formattedDesc = (p.description || 'Tài khoản chất lượng cao, giao tự động 24/7')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => `> ${line}`)
        .join('\n');

      const fieldValue =
        `💰 **Giá bán:** **${formatVND(p.price)}**  |  📦 **Kho:** ${stockStatus}\n` +
        `📝 **Mô tả chi tiết:**\n${formattedDesc}`;

      // Discord giới hạn tối đa 1024 ký tự cho mỗi field value
      const safeFieldValue =
        fieldValue.length > 1020 ? fieldValue.slice(0, 1017) + '...' : fieldValue;

      embed.addFields({
        name: `🔹 ${i + 1}. ${p.name}`,
        value: safeFieldValue,
        inline: false
      });
    }
  }

  const components = [];

  const availableProducts = products.filter((p) => p.accounts.length > 0).slice(0, 25);
  if (availableProducts.length > 0) {
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId('select_buy_product')
      .setPlaceholder('🛍️ Chọn sản phẩm bạn muốn mua tại đây...')
      .addOptions(
        availableProducts.map((p) => ({
          label: `${p.name.slice(0, 70)} - ${formatVND(p.price)}`,
          description: `Còn lại: ${p.accounts.length} tài khoản`,
          value: p._id.toString()
        }))
      );

    components.push(new ActionRowBuilder().addComponents(selectMenu));
  }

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
