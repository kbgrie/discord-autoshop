const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder
} = require('discord.js');
const crypto = require('crypto');
const axios = require('axios');
const Config = require('../models/Config');
const Product = require('../models/Product');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { updateShopBoard, formatVND } = require('./shopBoard');

async function getOrCreateUser(discordUser) {
  let user = await User.findOne({ discordId: discordUser.id });
  if (!user) {
    user = await User.create({
      discordId: discordUser.id,
      username: discordUser.tag || discordUser.username
    });
  } else if (user.username !== (discordUser.tag || discordUser.username)) {
    user.username = discordUser.tag || discordUser.username;
    await user.save();
  }
  return user;
}

async function sendBalanceEphemeral(interaction) {
  const user = await getOrCreateUser(interaction.user);
  const recentTxs = await Transaction.find({ discordId: interaction.user.id })
    .sort({ createdAt: -1 })
    .limit(5);

  const txHistory =
    recentTxs.length === 0
      ? '*Chưa có giao dịch nào.*'
      : recentTxs
          .map((tx) => {
            const icon = tx.status === 'completed' ? '✅' : tx.status === 'pending' ? '⏳' : '❌';
            const typeLabel =
              tx.type === 'BANK'
                ? `Nạp Bank (+${formatVND(tx.actualReceived || tx.amount)})`
                : tx.type === 'CARD'
                ? `Nạp Thẻ (+${formatVND(tx.actualReceived || tx.amount)})`
                : `Mua ${tx.productName} x${tx.quantity} (-${formatVND(tx.amount)})`;
            return `${icon} \`${tx.orderCode}\` • ${typeLabel}`;
          })
          .join('\n');

  const embed = new EmbedBuilder()
    .setColor('#A855F7')
    .setTitle(`👤 THÔNG TIN TÀI KHOẢN • ${interaction.user.username}`)
    .addFields(
      { name: '💰 Số dư hiện tại', value: `**${formatVND(user.balance)}**`, inline: true },
      { name: '📥 Tổng đã nạp', value: formatVND(user.totalDeposited), inline: true },
      { name: '🛒 Tổng đã chi', value: formatVND(user.totalSpent), inline: true },
      { name: '📜 5 Giao dịch gần nhất', value: txHistory }
    )
    .setTimestamp();

  return interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleInteraction(interaction, client) {
  try {
    // 1. LỆNH SLASH COMMAND: /sodu
    if (interaction.isChatInputCommand() && interaction.commandName === 'sodu') {
      return await sendBalanceEphemeral(interaction);
    }

    // 2. CÁC NÚT BẤM (BUTTONS)
    if (interaction.isButton()) {
      // Nút kiểm tra số dư trên Bảng Bán Hàng
      if (interaction.customId === 'btn_check_balance') {
        return await sendBalanceEphemeral(interaction);
      }

      // Nút Nạp Tiền -> Kiểm tra DB xem cổng nào đang bật
      if (interaction.customId === 'btn_deposit') {
        const config = await Config.findOne({ key: 'main' });
        if (!config || (!config.bankEnabled && !config.cardEnabled)) {
          return interaction.reply({
            content: '⚠️ **Hệ thống nạp tiền đang bảo trì.** Vui lòng quay lại sau!',
            ephemeral: true
          });
        }

        const row = new ActionRowBuilder();
        if (config.bankEnabled) {
          row.addComponents(
            new ButtonBuilder()
              .setCustomId('deposit_bank')
              .setLabel('🏦 Chuyển Khoản Ngân Hàng (Auto QR)')
              .setStyle(ButtonStyle.Success)
          );
        }
        if (config.cardEnabled) {
          row.addComponents(
            new ButtonBuilder()
              .setCustomId('deposit_card')
              .setLabel('📱 Nạp Thẻ Cào Tự Động')
              .setStyle(ButtonStyle.Primary)
          );
        }

        return interaction.reply({
          content: '💳 **Chọn phương thức nạp tiền tự động bên dưới:**',
          components: [row],
          ephemeral: true
        });
      }

      // Chọn Nạp Bank (SePay VietQR)
      if (interaction.customId === 'deposit_bank') {
        const config = await Config.findOne({ key: 'main' });
        if (!config || !config.bankEnabled || !config.accountNo) {
          return interaction.reply({
            content: '⚠️ Cổng nạp ngân hàng hiện đang tắt hoặc chưa được cấu hình.',
            ephemeral: true
          });
        }

        await getOrCreateUser(interaction.user);

        // Tạo mã giao dịch duy nhất: <Prefix>_<6 chữ số ngẫu nhiên>
        const randomDigits = Math.floor(100000 + Math.random() * 900000);
        const prefix = (config.bankPrefix || 'Camon').trim();
        const orderCode = `${prefix}_${randomDigits}`;

        await Transaction.create({
          orderCode,
          discordId: interaction.user.id,
          username: interaction.user.tag || interaction.user.username,
          type: 'BANK',
          amount: 0,
          status: 'pending'
        });

        const encodedAccountName = encodeURIComponent(config.accountName || '');
        const qrUrl = `https://img.vietqr.io/image/${config.bankId}-${config.accountNo}-compact.png?addInfo=${orderCode}&accountName=${encodedAccountName}`;

        const embed = new EmbedBuilder()
          .setColor('#00FF88')
          .setTitle('🏦 CHUYỂN KHOẢN NGÂN HÀNG TỰ ĐỘNG (24/7)')
          .setDescription(
            'Quét mã QR bên dưới hoặc chuyển khoản đúng nội dung để hệ thống tự động cộng tiền sau **5 - 15 giây**:\n\n' +
            `• **Ngân hàng:** \`${config.bankId}\`\n` +
            `• **Số tài khoản:** \`${config.accountNo}\`\n` +
            `• **Chủ tài khoản:** \`${config.accountName}\`\n` +
            `• **Nội dung bắt buộc:** \`${orderCode}\`\n\n` +
            '⚠️ *Lưu ý: Nhập chính xác nội dung chuyển khoản. Sai nội dung vui lòng liên hệ Admin!*'
          )
          .setImage(qrUrl)
          .setFooter({ text: `Mã giao dịch: ${orderCode}` })
          .setTimestamp();

        return interaction.reply({ embeds: [embed], ephemeral: true });
      }

      // Chọn Nạp Card -> Mở Modal nhập thông tin thẻ
      if (interaction.customId === 'deposit_card') {
        const config = await Config.findOne({ key: 'main' });
        if (!config || !config.cardEnabled || !config.tsrPartnerId) {
          return interaction.reply({
            content: '⚠️ Cổng nạp thẻ cào hiện đang tắt hoặc chưa cấu hình.',
            ephemeral: true
          });
        }

        const modal = new ModalBuilder()
          .setCustomId('modal_deposit_card')
          .setTitle('📱 NẠP THẺ CÀO TỰ ĐỘNG');

        const telcoInput = new TextInputBuilder()
          .setCustomId('card_telco')
          .setLabel('Nhà mạng (VIETTEL, VINAPHONE, MOBIFONE)')
          .setPlaceholder('VD: VIETTEL')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const amountInput = new TextInputBuilder()
          .setCustomId('card_amount')
          .setLabel('Mệnh giá thẻ (10000, 20000, 50000, 100000...)')
          .setPlaceholder('VD: 50000')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const serialInput = new TextInputBuilder()
          .setCustomId('card_serial')
          .setLabel('Số Seri thẻ')
          .setPlaceholder('Nhập chính xác số Seri trên thẻ')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const codeInput = new TextInputBuilder()
          .setCustomId('card_code')
          .setLabel('Mã thẻ cào')
          .setPlaceholder('Nhập chính xác mã thẻ sau lớp bạc')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(
          new ActionRowBuilder().addComponents(telcoInput),
          new ActionRowBuilder().addComponents(amountInput),
          new ActionRowBuilder().addComponents(serialInput),
          new ActionRowBuilder().addComponents(codeInput)
        );

        return interaction.showModal(modal);
      }

      // Nút "Nhận lại đơn hàng" khi user bị lỗi 50007 (Khóa DMs)
      if (interaction.customId.startsWith('resend_order_')) {
        const orderCode = interaction.customId.replace('resend_order_', '');
        const tx = await Transaction.findOne({
          orderCode,
          discordId: interaction.user.id,
          type: 'PURCHASE',
          status: 'completed'
        });

        if (!tx || !tx.deliveredData) {
          return interaction.reply({
            content: '❌ Không tìm thấy dữ liệu đơn hàng này hoặc bạn không phải chủ đơn hàng.',
            ephemeral: true
          });
        }

        const fileBuffer = Buffer.from(tx.deliveredData, 'utf-8');
        const attachment = new AttachmentBuilder(fileBuffer, { name: `donhang_${tx.orderCode}.txt` });

        try {
          await interaction.user.send({
            content: `📦 **Gửi lại đơn hàng \`${tx.orderCode}\`** (${tx.productName} x${tx.quantity}):`,
            files: [attachment]
          });
          return interaction.reply({
            content: '✅ Đã gửi lại file tài khoản vào **Tin nhắn riêng (DMs)** của bạn thành công!',
            ephemeral: true
          });
        } catch (err) {
          // Nếu vẫn chưa mở DM thì gửi trực tiếp qua tin nhắn ẩn Ephemeral để đảm bảo không mất hàng
          return interaction.reply({
            content: '⚠️ Bạn vẫn đang khóa DMs, hệ thống gửi trực tiếp file đơn hàng qua tin nhắn ẩn bên dưới (chỉ mình bạn thấy):',
            files: [attachment],
            ephemeral: true
          });
        }
      }
    }

    // 3. SELECT MENU CHỌN SẢN PHẨM -> MỞ MODAL NHẬP SỐ LƯỢNG
    if (interaction.isStringSelectMenu() && interaction.customId === 'select_buy_product') {
      const productId = interaction.values[0];
      const product = await Product.findById(productId);

      if (!product || product.accounts.length === 0) {
        await updateShopBoard(client);
        return interaction.reply({
          content: '❌ Sản phẩm này vừa hết hàng! Bảng giá đã được cập nhật.',
          ephemeral: true
        });
      }

      const modal = new ModalBuilder()
        .setCustomId(`modal_buy_${product._id}`)
        .setTitle(`Mua: ${product.name.slice(0, 35)}`);

      const qtyInput = new TextInputBuilder()
        .setCustomId('buy_quantity')
        .setLabel(`Số lượng cần mua (Tối đa: ${product.accounts.length})`)
        .setPlaceholder('Nhập số lượng (VD: 1)')
        .setValue('1')
        .setStyle(TextInputStyle.Short)
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(qtyInput));
      return interaction.showModal(modal);
    }

    // 4. XỬ LÝ SUBMIT MODAL
    if (interaction.isModalSubmit()) {
      // Submit Modal Nạp Card (TheSieuRe)
      if (interaction.customId === 'modal_deposit_card') {
        await interaction.deferReply({ ephemeral: true });

        const config = await Config.findOne({ key: 'main' });
        if (!config || !config.cardEnabled) {
          return interaction.editReply('❌ Cổng nạp thẻ đang tạm đóng.');
        }

        const telco = interaction.fields.getTextInputValue('card_telco').trim().toUpperCase();
        const amount = parseInt(interaction.fields.getTextInputValue('card_amount').trim(), 10);
        const serial = interaction.fields.getTextInputValue('card_serial').trim();
        const code = interaction.fields.getTextInputValue('card_code').trim();

        const validTelcos = ['VIETTEL', 'VINAPHONE', 'MOBIFONE', 'VIETNAMOBILE', 'ZING', 'GATE'];
        if (!validTelcos.includes(telco)) {
          return interaction.editReply(`❌ Nhà mạng không hợp lệ! Hỗ trợ: \`${validTelcos.join(', ')}\``);
        }

        if (isNaN(amount) || amount < 10000) {
          return interaction.editReply('❌ Mệnh giá thẻ không hợp lệ (tối thiểu 10.000đ).');
        }

        await getOrCreateUser(interaction.user);

        const requestId = `CARD_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
        const sign = crypto
          .createHash('md5')
          .update(`${config.tsrPartnerKey}${code}${serial}`)
          .digest('hex');

        const apiUrl = `${config.tsrApiUrl.replace(/\/$/, '')}/chargingws/v2`;

        try {
          const response = await axios.post(apiUrl, {
            telco,
            code,
            serial,
            amount,
            request_id: requestId,
            partner_id: config.tsrPartnerId,
            sign,
            command: 'charging'
          });

          const resData = response.data;
          // status 99: Thẻ chờ xử lý; status 1: Thành công ngay
          if (resData.status === 99 || resData.status === 1) {
            await Transaction.create({
              orderCode: requestId,
              discordId: interaction.user.id,
              username: interaction.user.tag || interaction.user.username,
              type: 'CARD',
              amount,
              status: 'pending',
              cardTelco: telco,
              cardSerial: serial,
              cardCode: code
            });

            return interaction.editReply(
              `⏳ **Đã gửi thẻ lên hệ thống xử lý!**\n` +
              `• Mã giao dịch: \`${requestId}\`\n` +
              `• Nhà mạng: **${telco}** | Mệnh giá: **${formatVND(amount)}**\n` +
              `• Hệ thống sẽ tự động cộng tiền và nhắn tin DMs cho bạn sau **10 - 30 giây** khi duyệt xong.`
            );
          } else {
            return interaction.editReply(
              `❌ **Gửi thẻ thất bại:** ${resData.message || 'Thẻ lỗi hoặc đã tồn tại trên hệ thống!'}`
            );
          }
        } catch (err) {
          console.error('[TheSieuRe API Error]:', err.message);
          return interaction.editReply('❌ Lỗi kết nối tới máy chủ gạch thẻ. Vui lòng thử lại sau!');
        }
      }

      // Submit Modal Mua Sản Phẩm -> Atomic Query trừ tiền & lấy acc
      if (interaction.customId.startsWith('modal_buy_')) {
        await interaction.deferReply({ ephemeral: true });

        const productId = interaction.customId.replace('modal_buy_', '');
        const quantity = parseInt(interaction.fields.getTextInputValue('buy_quantity').trim(), 10);

        if (isNaN(quantity) || quantity <= 0) {
          return interaction.editReply('❌ Số lượng mua phải là số nguyên lớn hơn 0.');
        }

        const product = await Product.findById(productId);
        if (!product) {
          return interaction.editReply('❌ Sản phẩm không tồn tại.');
        }

        if (product.accounts.length < quantity) {
          return interaction.editReply(
            `❌ Kho không đủ hàng! Hiện tại chỉ còn **${product.accounts.length}** tài khoản.`
          );
        }

        const totalCost = product.price * quantity;
        await getOrCreateUser(interaction.user);

        // BƯỚC 1: Trừ tiền nguyên tử (Atomic) chỉ khi balance >= totalCost
        const updatedUser = await User.findOneAndUpdate(
          { discordId: interaction.user.id, balance: { $gte: totalCost } },
          {
            $inc: { balance: -totalCost, totalSpent: totalCost },
            $set: { updatedAt: new Date() }
          },
          { new: true }
        );

        if (!updatedUser) {
          const currentUser = await User.findOne({ discordId: interaction.user.id });
          return interaction.editReply(
            `❌ **Số dư không đủ!**\n` +
            `• Tổng thanh toán: **${formatVND(totalCost)}**\n` +
            `• Số dư hiện tại: **${formatVND(currentUser ? currentUser.balance : 0)}**\n` +
            `👉 Vui lòng bấm nút **Nạp Tiền** trên bảng bán hàng để nạp thêm.`
          );
        }

        // BƯỚC 2: Lấy & xóa đúng `quantity` tài khoản đầu mảng bằng Atomic Pipeline Update (Tránh Race Condition)
        const updatedProduct = await Product.findOneAndUpdate(
          {
            _id: productId,
            $expr: { $gte: [{ $size: '$accounts' }, quantity] }
          },
          [
            {
              $set: {
                accounts: {
                  $slice: ['$accounts', quantity, { $size: '$accounts' }]
                }
              }
            }
          ],
          { new: false } // Trả về document TRƯỚC khi cắt để lấy đúng các phần tử đã xuất kho
        );

        // Nếu có người khác vừa mua hết đúng khoảnh khắc này -> Hoàn tiền ngay lập tức
        if (!updatedProduct) {
          await User.findOneAndUpdate(
            { discordId: interaction.user.id },
            { $inc: { balance: totalCost, totalSpent: -totalCost } }
          );
          await updateShopBoard(client);
          return interaction.editReply(
            '⚠️ Rất tiếc! Sản phẩm vừa được người khác mua hết ngay trước bạn. Hệ thống đã hoàn lại toàn bộ số dư!'
          );
        }

        const purchasedAccounts = updatedProduct.accounts.slice(0, quantity);
        const orderCode = `ORD_${Date.now().toString().slice(-6)}${Math.floor(10 + Math.random() * 89)}`;
        const fileContent =
          `=== HÓA ĐƠN MUA HÀNG TỰ ĐỘNG ===\n` +
          `Mã đơn hàng: ${orderCode}\n` +
          `Sản phẩm: ${product.name}\n` +
          `Số lượng: ${quantity}\n` +
          `Tổng tiền: ${formatVND(totalCost)}\n` +
          `Thời gian: ${new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}\n` +
          `================================\n\n` +
          purchasedAccounts.join('\n');

        await Transaction.create({
          orderCode,
          discordId: interaction.user.id,
          username: interaction.user.tag || interaction.user.username,
          type: 'PURCHASE',
          amount: totalCost,
          status: 'completed',
          productName: product.name,
          quantity,
          deliveredData: fileContent
        });

        // Cập nhật lại tồn kho trên Bảng Bán Hàng cố định
        await updateShopBoard(client);

        // Tạo file .txt tạm thời trong RAM (Buffer)
        const fileBuffer = Buffer.from(fileContent, 'utf-8');
        const attachment = new AttachmentBuilder(fileBuffer, { name: `donhang_${orderCode}.txt` });

        // BƯỚC 3: Gửi file vào DMs & Bắt lỗi khóa DMs (code 50007)
        try {
          const dmEmbed = new EmbedBuilder()
            .setColor('#00FF88')
            .setTitle('✅ GIAO HÀNG THÀNH CÔNG')
            .setDescription(
              `Cảm ơn bạn đã mua hàng!\n` +
              `• **Mã đơn:** \`${orderCode}\`\n` +
              `• **Sản phẩm:** ${product.name} (**x${quantity}**)\n` +
              `• **Thanh toán:** ${formatVND(totalCost)}\n` +
              `• **Số dư còn lại:** ${formatVND(updatedUser.balance)}\n\n` +
              `📎 *Tài khoản của bạn nằm trong file đính kèm bên dưới:*`
            )
            .setTimestamp();

          await interaction.user.send({ embeds: [dmEmbed], files: [attachment] });

          return interaction.editReply(
            `✅ **Thanh toán thành công đơn hàng \`${orderCode}\`!**\n` +
            `📩 Hệ thống đã gửi file tài khoản vào **Tin nhắn riêng (DMs)** của bạn. Số dư còn lại: **${formatVND(updatedUser.balance)}**.`
          );
        } catch (dmError) {
          // Bắt lỗi 50007: Cannot send messages to this user
          if (dmError.code === 50007) {
            const resendRow = new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`resend_order_${orderCode}`)
                .setLabel('📥 Nhận lại đơn hàng')
                .setStyle(ButtonStyle.Primary)
            );

            return interaction.editReply({
              content:
                `✅ **Thanh toán thành công đơn hàng \`${orderCode}\`!** (Đã trừ **${formatVND(totalCost)}**)\n` +
                `⚠️ **Lỗi không thể gửi DMs (Code 50007):** Bạn đang tắt nhận tin nhắn riêng từ người lạ!\n` +
                `👉 Vui lòng bật **Cho phép tin nhắn trực tiếp từ thành viên máy chủ** trong phần *Cài đặt quyền riêng tư*, sau đó bấm nút bên dưới để nhận lại file tài khoản:`,
              components: [resendRow]
            });
          }

          console.error('[DM Send Error]:', dmError);
          return interaction.editReply(
            `✅ Đã thanh toán đơn hàng \`${orderCode}\`, nhưng gặp sự cố khi gửi DM. Vui lòng liên hệ Admin kèm mã đơn hàng!`
          );
        }
      }
    }
  } catch (error) {
    console.error('[Interaction Handler Error]:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply('❌ Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau!').catch(() => {});
    } else {
      await interaction.reply({ content: '❌ Đã xảy ra lỗi hệ thống.', ephemeral: true }).catch(() => {});
    }
  }
}

module.exports = { handleInteraction };
