const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, Events } = require('discord.js');
const { handleInteraction } = require('./interactionHandler');
const { updateShopBoard } = require('./shopBoard');

function initDiscordBot() {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages]
  });

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[Discord Bot] Đã đăng nhập thành công dưới tên: ${readyClient.user.tag}`);

    // Đăng ký lệnh Slash Command duy nhất: /sodu
    const commands = [
      new SlashCommandBuilder()
        .setName('sodu')
        .setDescription('Kiểm tra số dư hiện tại và 5 giao dịch gần nhất của bạn')
        .toJSON()
    ];

    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
      await rest.put(Routes.applicationCommands(process.env.DISCORD_CLIENT_ID), { body: commands });
      console.log('[Discord Bot] Đã đăng ký lệnh /sodu thành công.');
    } catch (error) {
      console.error('[Discord Bot] Lỗi đăng ký lệnh /sodu:', error);
    }

    // Tự động cập nhật Bảng Bán Hàng cố định khi bot khởi động lại
    await updateShopBoard(client, false);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    await handleInteraction(interaction, client);
  });

  client.login(process.env.DISCORD_TOKEN);
  return client;
}

module.exports = { initDiscordBot };
