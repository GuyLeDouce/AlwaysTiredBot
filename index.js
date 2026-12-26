// Sleepy Bot Setup with slash + legacy message commands:
// Slash: /sleepy, /mysleepys, /randomsleepy, /awareness, /linkwallet, /sleepyid, /grid, /wallets, /addwallet, /pokerpay
// Legacy: !sleepy, !mysleepys, !randomsleepy, !awareness, !linkwallet, !sleepy<id>

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
  REST,
  Routes,
  SlashCommandBuilder,
  Events,
  MessageFlags,
  UserSelectMenuBuilder
} = require('discord.js');
const fetch = require('node-fetch');
const fs = require('fs');
const { Pool } = require('pg');
const Jimp = require('jimp');
const { FightService } = require('./src/fights/service');
const { LeaderboardService } = require('./src/leaderboards/service');
const { DripService } = require('./src/rewards/dripService');

const DISCORD_TOKEN = process.env.DISCORD_BOT_TOKEN;
const ETHERSCAN_API_KEY = process.env.ETHERSCAN_API_KEY;
const DATABASE_URL = process.env.DATABASE_URL;
const DATABASE_URL_LEADERBOARD = process.env.DATABASE_URL_LEADERBOARD || DATABASE_URL;
const DRIP_API_TOKEN = process.env.DRIP_API_TOKEN;
const DRIP_REALM_ID = process.env.DRIP_REALM_ID;
const DRIP_CLIENT_ID = process.env.DRIP_CLIENT_ID;
const DRIP_CURRENCY_ID = process.env.DRIP_CURRENCY_ID;
const DRIP_LOG_CHANNEL_ID = process.env.DRIP_LOG_CHANNEL_ID;
const DRIP_INITIATOR_ID = process.env.DRIP_INITIATOR_ID;
const DRIP_SENDER_ID = process.env.DRIP_SENDER_ID;
const DRIP_TRANSFER_SENDER_ID = process.env.DRIP_TRANSFER_SENDER_ID;
const ENABLE_MESSAGE_CONTENT_INTENT = process.env.ENABLE_MESSAGE_CONTENT_INTENT === 'true';
const FIGHT_ALLOWED_USER_IDS = new Set(['826581856400179210', '923567278610595871']);
const FIGHT_ALLOWED_ROLE_ID = '1404835877963825204';
const POKER_PAY_ANNOUNCEMENT_CHANNEL_ID = '1343332384547799165';
const POKER_PAY_PLACEMENTS = [
  { place: 1, label: '1st', tokens: 2000 },
  { place: 2, label: '2nd', tokens: 1250 },
  { place: 3, label: '3rd', tokens: 750 },
  { place: 4, label: '4th', tokens: 500 },
  { place: 5, label: '5th', tokens: 500 }
];

// ---- Postgres Setup ----
const pool = new Pool({
  connectionString: DATABASE_URL,
  // For local dev without SSL, set PGSSL_DISABLE=true
  ssl: process.env.PGSSL_DISABLE === 'true' ? false : { rejectUnauthorized: false }
});

const leaderboardPool = new Pool({
  connectionString: DATABASE_URL_LEADERBOARD,
  ssl: process.env.PGSSL_DISABLE === 'true' ? false : { rejectUnauthorized: false }
});

async function ensureWalletTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallet_links (
      user_id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

// This keeps the original "one address" behavior: sets a single wallet
async function setWalletLink(userId, address) {
  await pool.query(
    `
      INSERT INTO wallet_links (user_id, address, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (user_id)
      DO UPDATE SET address = EXCLUDED.address, updated_at = NOW();
    `,
    [userId, address]
  );
}

// NEW: store multiple wallets as JSON array in the same TEXT column when needed
async function addWallet(userId, address) {
  const res = await pool.query(
    `SELECT address FROM wallet_links WHERE user_id = $1`,
    [userId]
  );

  if (res.rows.length === 0) {
    // No existing record, just behave like first link
    await setWalletLink(userId, address);
    return { added: true, alreadyHad: false };
  }

  let raw = res.rows[0].address;
  let addresses;

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      addresses = parsed;
    } else {
      addresses = [String(parsed)];
    }
  } catch {
    addresses = [raw];
  }

  const addressLower = address.toLowerCase();
  const hasAlready = addresses.some(a => String(a).toLowerCase() === addressLower);

  if (hasAlready) {
    return { added: false, alreadyHad: true };
  }

  addresses.push(address);
  await pool.query(
    `
      UPDATE wallet_links
      SET address = $2, updated_at = NOW()
      WHERE user_id = $1
    `,
    [userId, JSON.stringify(addresses)]
  );

  return { added: true, alreadyHad: false };
}

// Legacy: originally returned a single address (string). We keep it for compatibility if needed.
async function getWalletLink(userId) {
  const res = await pool.query(
    `SELECT address FROM wallet_links WHERE user_id = $1`,
    [userId]
  );
  if (res.rows.length > 0) {
    return res.rows[0].address;
  }

  if (walletLinks[userId]) {
    const address = walletLinks[userId];
    try {
      await setWalletLink(userId, address);
    } catch (err) {
      console.warn('Failed to backfill wallet link into Postgres:', err);
    }
    return address;
  }

  return null;
}

// NEW: always returns an array of addresses for a user (0, 1, or many)
async function getWalletAddresses(userId) {
  const res = await pool.query(
    `SELECT address FROM wallet_links WHERE user_id = $1`,
    [userId]
  );

  if (res.rows.length === 0) {
    // fallback to legacy JSON
    if (walletLinks[userId]) {
      const address = walletLinks[userId];
      // backfill as a single wallet
      try {
        await setWalletLink(userId, address);
      } catch (err) {
        console.warn('Failed to backfill wallet link into Postgres:', err);
      }
      return [address];
    }
    return [];
  }

  const raw = res.rows[0].address;
  // Try to parse JSON array first
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map(a => String(a));
    }
  } catch {
    // Not JSON, fall through
  }

  // If it's just a single string or something else
  if (raw) {
    return [String(raw)];
  }

  return [];
}

// ---- Constants ----

const SLEEPY_CONTRACT = '0x3CCBd9C381742c04D81332b5db461951672F6A99';
const IMAGE_BASE = 'https://ipfs.chlewigen.ch/ipfs/QmcMWvNKhSzFqbvyCdcaiuBgQLTSEmHXWjys2N1dBUAHFe';

const mecfsFacts = [
  "ME/CFS affects people of all ages, races, genders, and income levels worldwide.",
  "CDC estimates that up to 3.3 million adults in the United States—about 1.3%—have ME/CFS, and most are still undiagnosed.",
  "Global estimates suggest tens of millions of people live with ME/CFS.",
  "Full recovery in adults is rare—recent reviews suggest only around 5% fully recover, and probably no more than 10%.",
  "ME/CFS often begins after an infection, such as Epstein–Barr virus, influenza, SARS, or COVID-19.",
  "Long COVID has shone a spotlight on ME/CFS—multiple studies find a significant proportion of long-COVID patients meet ME/CFS criteria.",
  "ME/CFS is more common than multiple sclerosis, lupus, and many cancers, yet far less recognized.",
  "Women are diagnosed with ME/CFS more often than men, but all genders are affected.",
  "Children and teens can develop ME/CFS and may miss months or years of school because of it.",
  "Core ME/CFS symptoms include disabling fatigue, post-exertional malaise (PEM), unrefreshing sleep, and cognitive problems.",
  "Post-exertional malaise (PEM) is a delayed worsening of symptoms after even minor physical, mental, or emotional effort.",
  "PEM can last days, weeks, or longer, and can be triggered by activities as basic as showering or talking.",
  "Two-day cardiopulmonary exercise tests (CPET) show objective drops in function on day two, providing measurable evidence of PEM.",
  "ME/CFS is a complex multi-system disease affecting the immune, nervous, endocrine, and cardiovascular systems.",
  "Research suggests ME/CFS disrupts cellular energy production and mitochondrial function.",
  "Immune abnormalities, including altered cytokines and immune cell function, are repeatedly reported in ME/CFS studies.",
  "Orthostatic intolerance—symptoms that worsen when upright, such as dizziness or rapid heart rate—is common in ME/CFS.",
  "Heart rate and blood pressure abnormalities, including POTS, frequently co-occur with ME/CFS.",
  "ME/CFS often overlaps with fibromyalgia, POTS, irritable bowel syndrome, mast cell disorders, and Ehlers–Danlos syndrome.",
  "Many people with ME/CFS experience chronic pain, including muscle pain, joint pain, and headaches.",
  "Cognitive problems—often called “brain fog”—include difficulty thinking, remembering, finding words, or processing information.",
  "People with ME/CFS can sleep long hours yet wake unrefreshed and feeling flu-like or poisoned.",
  "Light, sound, touch, temperature, chemical, and food sensitivities are common and can be disabling.",
  "Temperature regulation is often impaired—patients may feel unusually hot, cold, or fluctuate rapidly.",
  "Many with ME/CFS were previously healthy, active, and working or studying full-time before becoming ill.",
  "ME/CFS can strike suddenly after a single illness or more gradually over weeks or months.",
  "ME/CFS ranges from mild to very severe: some people can work part-time; others are housebound or bedbound for years.",
  "Around a quarter of people with ME/CFS are severely or very severely ill at some point, needing dark rooms, mobility aids, or even feeding tubes.",
  "Some patients cannot speak, move, or tolerate noise or light for long periods of time.",
  "ME/CFS symptoms can fluctuate from day to day or hour to hour, making planning life extremely difficult.",
  "ME/CFS is not “just tiredness” — it is profound, disabling exhaustion plus many other symptoms.",
  "Rest does not restore energy in ME/CFS the way it does in normal fatigue.",
  "Even small increases in activity, stress, or sensory input can trigger a crash in ME/CFS.",
  "Overexertion can cause severe crashes lasting days, weeks, or months.",
  "Many patients use heart-rate or activity monitors to help pace and avoid triggering PEM.",
  "NICE’s 2021 guideline recognizes PEM as a key symptom and warns against pushing through symptoms.",
  "Graded exercise therapy (GET) is no longer recommended by NICE because evidence shows it can cause harm in ME/CFS.",
  "Cognitive behavioural therapy (CBT) may help some people cope, but it is not a cure for ME/CFS.",
  "There are still no FDA- or EMA-approved disease-modifying treatments and no cure for ME/CFS.",
  "Treatment focuses on symptom management, pacing, and adapting life to an extremely limited energy envelope.",
  "ME/CFS diagnosis is clinical—there is currently no single definitive biomarker in routine use.",
  "Diagnostic criteria from the National Academy of Medicine (IOM) and NICE require fatigue, PEM, unrefreshing sleep, and cognitive issues or orthostatic intolerance.",
  "Suspected ME/CFS should be investigated to rule out other conditions, but negative tests do not mean the illness is “all in the mind.”",
  "Many people wait years for a diagnosis; studies show average delays of five years or more, and some registries report averages near 10–15 years.",
  "ME/CFS is frequently misdiagnosed as depression, anxiety, or stress‐related burnout.",
  "Suicide risk is elevated in ME/CFS, driven by severe symptoms, isolation, and medical disbelief—not by “just being sad.”",
  "ME/CFS has been documented for more than a century under various names, including “post-viral fatigue syndrome.”",
  "In 2015, the Institute of Medicine proposed the name Systemic Exertion Intolerance Disease (SEID), but ME/CFS remains the most used term.",
  "DecodeME, a 2025 genome-wide association study, identified eight genetic regions linked to ME/CFS, many involving immune and nervous system pathways.",
  "These genetic findings provide strong evidence that ME/CFS is a biological disease, not a psychological weakness.",
  "Some of the ME/CFS-linked genes are involved in infection response, pain pathways, and mitochondrial function.",
  "Experimental blood tests using epigenetic and immune markers are showing promise, but they are not yet validated for routine diagnosis.",
  "ME/CFS is one of the most underfunded diseases relative to its burden, receiving a fraction of the research funding seen in comparable illnesses.",
  "Analyses of NIH funding suggest ME/CFS would need an increase of more than ten-fold to match its disease burden.",
  "CDC estimates the economic cost of ME/CFS in the U.S. alone at roughly $18–$51 billion each year in medical expenses and lost income.",
  "Some newer models argue the true economic burden may be far higher once long COVID–related ME/CFS is included.",
  "Many people with ME/CFS lose jobs, careers, or education and may fall into poverty because of lost income and high medical costs.",
  "Disability benefits are often hard to obtain for ME/CFS because of outdated criteria and ongoing stigma.",
  "Homebound and bedbound patients are largely invisible in official statistics and research studies.",
  "ME/CFS is rarely taught in medical school, leaving many clinicians unsure how to diagnose or manage it.",
  "Medical gaslighting—having symptoms dismissed or blamed on stress—is a common trauma reported by patients.",
  "Social stigma and disbelief keep many people with ME/CFS from seeking care or support.",
  "Family and caregiver support can be life-saving for people with ME/CFS, especially in severe cases.",
  "Support groups and online communities provide connection, practical tips, and validation in a very isolating illness.",
  "Digital tools, pacing apps, and wearable devices can help some patients manage limited energy and avoid crashes.",
  "ME/CFS often overlaps with other infection-associated chronic conditions, and research into long COVID is helping drive new ME/CFS studies.",
  "Children and adolescents with ME/CFS generally have a better prognosis than adults, but the illness can still be long-lasting and severe.",
  "Sleep studies in ME/CFS show disrupted deep and REM sleep even when total hours slept are long.",
  "Speech, vision, balance, and movement can all worsen during crashes, making basic communication or self-care difficult.",
  "People with ME/CFS are not lazy—they are living with a serious, multi-system disease that turns everyday tasks into exhausting challenges.",
  "Awareness, updated medical training, and serious research funding are essential to change outcomes for people with ME/CFS.",
  "You can help by listening, believing, accommodating limits, and amplifying accurate information about ME/CFS."
];


// ---- Client Setup ----

const clientIntents = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.GuildMessageReactions
];

if (ENABLE_MESSAGE_CONTENT_INTENT) {
  clientIntents.push(GatewayIntentBits.MessageContent);
}

const client = new Client({
  intents: clientIntents,
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

client.on('error', (err) => {
  console.error('Discord client error:', err);
});

const leaderboardService = new LeaderboardService(leaderboardPool);
const dripService = new DripService({
  apiToken: DRIP_API_TOKEN,
  realmId: DRIP_REALM_ID,
  clientId: DRIP_CLIENT_ID,
  currencyId: DRIP_CURRENCY_ID,
  logChannelId: DRIP_LOG_CHANNEL_ID,
  initiatorId: DRIP_INITIATOR_ID,
  senderId: DRIP_SENDER_ID,
  transferSenderId: DRIP_TRANSFER_SENDER_ID
});
const fightService = new FightService(client, leaderboardService, dripService);
const pokerPaySessions = new Map();

// Legacy JSON walletLinks as fallback
let walletLinks = {};
if (fs.existsSync('walletLinks.json')) {
  walletLinks = JSON.parse(fs.readFileSync('walletLinks.json'));
}

// ---- Helpers ----

function buildSleepyMessage(tokenId, includeFact = false) {
  const imgUrl = `${IMAGE_BASE}/${tokenId}.jpg`;
  const randomFact = mecfsFacts[Math.floor(Math.random() * mecfsFacts.length)];
  const text = `Token ID: ${tokenId}` + (includeFact ? `\n\n💡 **ME/CFS Fact:** ${randomFact}` : '');
  return { text, imgUrl };
}

function canManageFights(interaction) {
  if (FIGHT_ALLOWED_USER_IDS.has(interaction.user.id)) {
    return true;
  }

  const memberRoles = interaction.member?.roles;
  if (!memberRoles) {
    return false;
  }

  if (Array.isArray(memberRoles)) {
    return memberRoles.includes(FIGHT_ALLOWED_ROLE_ID);
  }

  return memberRoles.cache?.has(FIGHT_ALLOWED_ROLE_ID) ?? false;
}

function canResetVespaSystem(interaction) {
  if (canManageFights(interaction)) {
    return true;
  }

  const memberPermissions = interaction.memberPermissions;
  return Boolean(
    memberPermissions?.has(PermissionsBitField.Flags.Administrator)
    || memberPermissions?.has(PermissionsBitField.Flags.ManageRoles)
  );
}

function parseLeaderboardMonthInput(value) {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  const match = /^(0[1-9]|1[0-2])\/(\d{4})$/.exec(trimmed);
  if (!match) {
    return { error: 'Please use `MM/YYYY`, for example `03/2026`.' };
  }

  const month = Number(match[1]);
  const year = Number(match[2]);
  const monthStart = new Date(Date.UTC(year, month - 1, 1));
  const label = `${match[1]}/${match[2]}`;
  return { monthStart, label };
}

async function sendSafeInteractionError(interaction, content) {
  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply({ content, embeds: [], components: [] });
    }

    return await interaction.reply({
      content,
      flags: MessageFlags.Ephemeral
    });
  } catch (err) {
    if (err?.code === 10062 || err?.code === 40060) {
      console.warn('Skipped interaction error response:', {
        code: err.code,
        interaction: interaction.commandName || interaction.customId || interaction.id
      });
      return null;
    }

    console.error('Failed to send interaction error response:', err);
    return null;
  }
}

async function runManualAwardCommand(interaction, {
  commandName,
  defaultAmount = null,
  awardLabel = 'sip'
}) {
  if (!canResetVespaSystem(interaction)) {
    await interaction.reply({
      content: `❌ You do not have permission to use \`/${commandName}\`.`,
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const targetUser = interaction.options.getUser('user', true);
  const amount = interaction.options.getInteger('amount') ?? defaultAmount;
  const reason = interaction.options.getString('reason');

  if (!Number.isInteger(amount) || amount < 1) {
    await interaction.reply({
      content: `❌ Please enter a valid $COFFEE amount for \`/${commandName}\`.`,
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await dripService.manualAwardByDiscordId(targetUser.id, amount);
    const targetName = targetUser.globalName || targetUser.username;
    const actorName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;

    await interaction.editReply({
      embeds: [
        dripService.buildManualAwardEmbed({
          targetName,
          amount,
          result,
          actorName,
          reason,
          awardLabel
        })
      ]
    });

    if (dripService.logChannelId) {
      const logChannel = await client.channels.fetch(dripService.logChannelId).catch(() => null);
      if (logChannel && logChannel.isTextBased()) {
        await logChannel.send({
          embeds: [
            dripService.buildManualAwardLogEmbed({
              targetName,
              amount,
              result,
              actorName,
              actorId: interaction.user.id,
              targetId: targetUser.id,
              reason,
              awardLabel
            })
          ]
        }).catch(() => null);
      }
    }
  } catch (err) {
    console.error(`Error running /${commandName}:`, err);
    await interaction.editReply('⚠️ Error sending $COFFEE. Please try again later.');
  }
}

function createPokerPaySessionId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function getPokerPayPlacement(place) {
  return POKER_PAY_PLACEMENTS.find(entry => entry.place === Number(place)) || null;
}

function formatCoffeeAmount(tokens) {
  return `${tokens.toLocaleString('en-US')} $COFFEE`;
}

function parsePokerPayCustomId(customId) {
  const [scope, action, sessionId, place, messageId] = customId.split(':');
  if (scope !== 'pokerpay' || !action || !sessionId) {
    return null;
  }

  return {
    action,
    sessionId,
    place: place ? Number(place) : null,
    messageId: messageId || null
  };
}

function pokerPaySessionIsComplete(session) {
  return POKER_PAY_PLACEMENTS.every(entry => session.winners[entry.place]);
}

async function sendPokerPayNotice(interaction, content) {
  return interaction.followUp({
    content,
    flags: MessageFlags.Ephemeral
  }).catch(error => {
    if (error?.code !== 10062 && error?.code !== 40060) {
      console.error('Failed to send poker payout notice:', error);
    }
    return null;
  });
}

function restorePokerPaySessionFromMessage(sessionId, interaction, sourceMessage = interaction.message) {
  const message = sourceMessage;
  const embed = message?.embeds?.[0];
  if (!message || !embed) {
    return null;
  }

  const fields = embed.fields || [];
  const createdByField = fields.find(field => field.name === 'Created By');
  const initiatorId = createdByField?.value?.match(/<@!?(\d+)>/)?.[1];
  if (!initiatorId) {
    return null;
  }

  const description = embed.description || '';
  const winners = {};
  for (const placement of POKER_PAY_PLACEMENTS) {
    const escapedLabel = placement.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const winnerMatch = description.match(new RegExp(`\\*\\*${escapedLabel} Place\\*\\*\\s*\\n<@!?(\\d+)>`));
    if (winnerMatch) {
      winners[placement.place] = winnerMatch[1];
    }
  }

  const session = {
    id: sessionId,
    initiatorId,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId: message.id,
    winners,
    payoutResults: {},
    activePlace: null,
    processing: false,
    approved: false
  };

  pokerPaySessions.set(session.id, session);
  console.log(`Restored /pokerpay session ${session.id} from panel message ${message.id}.`);
  return session;
}

function buildPokerPayPanelEmbed(session) {
  const complete = pokerPaySessionIsComplete(session);
  const totalPayout = POKER_PAY_PLACEMENTS.reduce((sum, entry) => sum + entry.tokens, 0);
  const status = session.processing
    ? 'Sending payouts...'
    : session.approved
      ? '✅ Payouts Sent'
      : complete
        ? 'Ready to Confirm'
        : 'Waiting for Winners';

  const lines = POKER_PAY_PLACEMENTS.map(entry => {
    const userId = session.winners[entry.place];
    const winner = userId ? `<@${userId}>` : '`Not set`';
    const result = session.payoutResults?.[entry.place];
    const resultSuffix = result
      ? result.success
        ? ' ✅'
        : ` ❌\n${String(result.reason || 'Payout failed').slice(0, 180)}`
      : '';

    return `**${entry.label} Place**\n${winner} — ${formatCoffeeAmount(entry.tokens)}${resultSuffix}`;
  });

  return new EmbedBuilder()
    .setColor(session.approved ? 0x4a7a44 : complete ? 0xd6a23f : 0x5c6f82)
    .setTitle(session.approved ? '☕ Poker Payout Complete' : '☕ Poker Payout')
    .setDescription(`Click a placement button below to add winners. Payout amounts are fixed.\n\n${lines.join('\n')}`)
    .addFields(
      {
        name: 'Total Payout',
        value: formatCoffeeAmount(totalPayout),
        inline: true
      },
      {
        name: 'Status',
        value: status,
        inline: true
      },
      {
        name: 'Created By',
        value: `<@${session.initiatorId}>`,
        inline: true
      }
    );
}

function buildPokerPayPanelComponents(session) {
  const complete = pokerPaySessionIsComplete(session);
  const disabled = session.processing || session.approved;
  const activePlacement = session.activePlace ? getPokerPayPlacement(session.activePlace) : null;

  const placementButtons = POKER_PAY_PLACEMENTS.map(entry =>
    new ButtonBuilder()
      .setCustomId(`pokerpay:set:${session.id}:${entry.place}`)
      .setLabel(entry.label)
      .setStyle(session.winners[entry.place] ? ButtonStyle.Secondary : ButtonStyle.Primary)
      .setDisabled(disabled)
  );

  const approveButton = new ButtonBuilder()
    .setCustomId(`pokerpay:approve:${session.id}`)
    .setLabel(session.processing ? 'Sending Payouts' : 'Confirm Payouts')
    .setStyle(ButtonStyle.Success)
    .setDisabled(disabled || !complete);

  const resetButton = new ButtonBuilder()
    .setCustomId(`pokerpay:reset:${session.id}`)
    .setLabel('Reset')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled || Object.keys(session.winners).length === 0);

  const rows = [
    new ActionRowBuilder().addComponents(...placementButtons),
    new ActionRowBuilder().addComponents(approveButton, resetButton)
  ];

  if (activePlacement && !disabled) {
    rows.push(new ActionRowBuilder().addComponents(
      new UserSelectMenuBuilder()
        .setCustomId(`pokerpay:user:${session.id}:${activePlacement.place}:${session.messageId}`)
        .setPlaceholder(`Select ${activePlacement.label} place player`)
        .setMinValues(1)
        .setMaxValues(1)
    ));
  }

  return rows;
}

async function updatePokerPayPanel(session) {
  if (!session.channelId || !session.messageId) {
    return;
  }

  const channel = await client.channels.fetch(session.channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return;
  }

  const message = await channel.messages.fetch(session.messageId).catch(() => null);
  if (!message) {
    return;
  }

  await message.edit({
    embeds: [buildPokerPayPanelEmbed(session)],
    components: buildPokerPayPanelComponents(session)
  });
}

async function startPokerPayPanel(interaction) {
  const canUsePokerPay = canResetVespaSystem(interaction);
  await interaction.deferReply(canUsePokerPay ? {} : { flags: MessageFlags.Ephemeral });

  if (!canUsePokerPay) {
    await interaction.editReply({
      content: '❌ You do not have permission to use `/pokerpay`.',
      embeds: [],
      components: []
    });
    return;
  }

  const session = {
    id: createPokerPaySessionId(),
    initiatorId: interaction.user.id,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId: null,
    winners: {},
    payoutResults: {},
    activePlace: null,
    processing: false,
    approved: false
  };

  pokerPaySessions.set(session.id, session);

  const message = await interaction.editReply({
    embeds: [buildPokerPayPanelEmbed(session)],
    components: buildPokerPayPanelComponents(session)
  });

  session.messageId = message.id;
}

function buildPokerPayAnnouncementEmbed(session, payoutResults) {
  const failures = payoutResults.filter(result => !result.success);
  const lines = payoutResults.map(result => {
    const status = result.success ? 'Paid' : 'Needs manual review';
    return `${result.label}: <@${result.userId}> - ${formatCoffeeAmount(result.tokens)} (${status})`;
  });

  return new EmbedBuilder()
    .setColor(failures.length > 0 ? 0xb04a3a : 0x4a7a44)
    .setTitle('Poker Winners')
    .setDescription(lines.join('\n'))
    .addFields({
      name: 'Approved By',
      value: `<@${session.initiatorId}>`,
      inline: false
    });
}

async function approvePokerPaySession(interaction, session) {
  if (!pokerPaySessionIsComplete(session)) {
    await interaction.editReply({
      content: '❌ Set all five placements before approving this poker payout.',
      embeds: [],
      components: []
    });
    return;
  }

  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  const announcementChannel = await client.channels.fetch(POKER_PAY_ANNOUNCEMENT_CHANNEL_ID).catch(() => null);
  if (!announcementChannel || !announcementChannel.isTextBased()) {
    await interaction.editReply(`⚠️ I could not find announcement channel <#${POKER_PAY_ANNOUNCEMENT_CHANNEL_ID}>.`);
    return;
  }

  session.processing = true;
  session.activePlace = null;
  await updatePokerPayPanel(session);

  const payoutResults = [];
  for (const placement of POKER_PAY_PLACEMENTS) {
    const userId = session.winners[placement.place];
    const result = await dripService.manualAwardByDiscordId(userId, placement.tokens)
      .catch(error => ({
        success: false,
        reason: error?.message || String(error)
      }));

    payoutResults.push({
      ...placement,
      userId,
      ...result
    });
    session.payoutResults[placement.place] = {
      ...result,
      userId
    };
  }

  const announcement = await announcementChannel.send({
    embeds: [buildPokerPayAnnouncementEmbed(session, payoutResults)]
  }).catch(error => {
    console.error('Error announcing poker payout:', error);
    return null;
  });

  session.processing = false;
  session.approved = true;
  await updatePokerPayPanel(session);
  pokerPaySessions.delete(session.id);

  const failures = payoutResults.filter(result => !result.success);
  const failureSummary = failures.length > 0
    ? ` ${failures.length} payout(s) need manual review: ${failures.map(result => result.label).join(', ')}.`
    : '';

  if (!announcement) {
    await interaction.editReply(`Poker payout was processed, but the announcement message could not be sent.${failureSummary}`);
    return;
  }

  await interaction.editReply(`Poker payout approved and announced in <#${POKER_PAY_ANNOUNCEMENT_CHANNEL_ID}>.${failureSummary}`);
}

async function handlePokerPayButton(interaction) {
  if (!interaction.customId.startsWith('pokerpay:')) {
    return false;
  }

  const parsed = parsePokerPayCustomId(interaction.customId);
  const willApprove = parsed?.action === 'approve';
  if (willApprove) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } else {
    await interaction.deferUpdate();
  }
  const sendButtonNotice = content => willApprove
    ? interaction.editReply({ content, embeds: [], components: [] })
    : sendPokerPayNotice(interaction, content);

  const session = parsed
    ? pokerPaySessions.get(parsed.sessionId) || restorePokerPaySessionFromMessage(parsed.sessionId, interaction)
    : null;
  if (!parsed || !session) {
    await sendButtonNotice('⚠️ This poker payout panel is no longer active. Start a new `/pokerpay`.');
    return true;
  }

  if (interaction.user.id !== session.initiatorId) {
    await sendButtonNotice(`❌ Only <@${session.initiatorId}> can update or approve this poker payout.`);
    return true;
  }

  if (session.processing || session.approved) {
    await sendButtonNotice('⚠️ This poker payout has already been submitted.');
    return true;
  }

  if (parsed.action === 'set' || parsed.action === 'add') {
    const placement = getPokerPayPlacement(parsed.place);
    if (!placement) {
      await sendButtonNotice('⚠️ Unknown poker placement.');
      return true;
    }

    session.activePlace = placement.place;
    await updatePokerPayPanel(session);
    return true;
  }

  if (parsed.action === 'reset') {
    session.winners = {};
    session.payoutResults = {};
    session.activePlace = null;
    await updatePokerPayPanel(session);
    await sendButtonNotice('Poker payout panel reset.');
    return true;
  }

  if (parsed.action === 'approve') {
    await approvePokerPaySession(interaction, session);
    return true;
  }

  await sendButtonNotice('⚠️ Unknown poker payout action. Start a new `/pokerpay` if this panel is outdated.');
  return true;
}

async function handlePokerPayUserSelect(interaction) {
  if (!interaction.customId.startsWith('pokerpay:user:')) {
    return false;
  }

  await interaction.deferUpdate();

  const parsed = parsePokerPayCustomId(interaction.customId);
  let session = parsed ? pokerPaySessions.get(parsed.sessionId) : null;
  if (!session && parsed?.messageId) {
    const channel = interaction.channel || await client.channels.fetch(interaction.channelId).catch(() => null);
    const panelMessage = channel?.isTextBased()
      ? await channel.messages.fetch(parsed.messageId).catch(() => null)
      : null;
    session = panelMessage
      ? restorePokerPaySessionFromMessage(parsed.sessionId, interaction, panelMessage)
      : null;
  }
  const placement = parsed ? getPokerPayPlacement(parsed.place) : null;

  if (!parsed || !session || !placement) {
    await sendPokerPayNotice(interaction, '⚠️ This poker payout panel is no longer active. Start a new `/pokerpay`.');
    return true;
  }

  if (interaction.user.id !== session.initiatorId) {
    await sendPokerPayNotice(interaction, `❌ Only <@${session.initiatorId}> can update this poker payout.`);
    return true;
  }

  const userId = interaction.values?.[0];
  if (!userId) {
    await sendPokerPayNotice(interaction, '❌ Select a valid Discord user.');
    return true;
  }

  const duplicatePlacement = POKER_PAY_PLACEMENTS.find(entry =>
    entry.place !== placement.place && session.winners[entry.place] === userId
  );

  if (duplicatePlacement) {
    await sendPokerPayNotice(interaction, `❌ <@${userId}> is already entered for ${duplicatePlacement.label} place.`);
    return true;
  }

  session.winners[placement.place] = userId;
  session.activePlace = null;
  await updatePokerPayPanel(session);

  return true;
}

// Fetch token IDs for a single wallet (Etherscan V2)
async function fetchOwnedTokensForAddress(wallet) {
  const url = `https://api.etherscan.io/v2/api?module=account&action=tokennfttx&address=${wallet}&contractaddress=${SLEEPY_CONTRACT}&page=1&offset=1000&sort=asc&chainid=1&apikey=${ETHERSCAN_API_KEY}`;

  const res = await fetch(url);
  const data = await res.json();

  const owned = new Set();
  const walletLower = wallet.toLowerCase();

  if (!data || data.status !== '1' || !Array.isArray(data.result)) {
    console.warn('Unexpected Etherscan response for fetchOwnedTokensForAddress:', data);
    return [];
  }

  for (const tx of data.result) {
    if (!tx || !tx.tokenID) continue;

    const to = tx.to ? tx.to.toLowerCase() : null;
    const from = tx.from ? tx.from.toLowerCase() : null;

    if (to === walletLower) {
      owned.add(tx.tokenID);
    } else if (from === walletLower) {
      owned.delete(tx.tokenID);
    }
  }

  return Array.from(owned);
}

// NEW: union of tokens across all user wallets
async function fetchOwnedTokensForWallets(wallets) {
  const all = new Set();

  for (const wallet of wallets) {
    try {
      const tokens = await fetchOwnedTokensForAddress(wallet);
      for (const t of tokens) {
        all.add(t);
      }
    } catch (err) {
      console.error(`Error fetching tokens for wallet ${wallet}:`, err);
    }
  }

  return Array.from(all);
}

// Create a grid PNG from an array of tokenIds (as strings)
async function createSleepyGrid(tokenIds) {
  if (tokenIds.length === 0) {
    throw new Error('No token IDs provided for grid');
  }

  const maxTokens = 300;
  const limited = tokenIds.slice(0, maxTokens);

  const count = limited.length;
  const cellSize = 200; // px per Sleepy
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);

  const width = cols * cellSize;
  const height = rows * cellSize;

  const grid = new Jimp(width, height, 0x000000ff); // black background

  let index = 0;
  for (const tokenId of limited) {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = col * cellSize;
    const y = row * cellSize;

    const imgUrl = `${IMAGE_BASE}/${tokenId}.jpg`;

    try {
      const img = await Jimp.read(imgUrl);
      img.cover(cellSize, cellSize); // fill cell, keep aspect
      grid.composite(img, x, y);
    } catch (err) {
      console.warn(`Failed to load Sleepy #${tokenId} for grid:`, err);
      // Leave that cell black if it fails
    }

    index++;
  }

  const buffer = await grid.getBufferAsync(Jimp.MIME_PNG);
  return buffer;
}

// ---- Slash Command Definitions ----

const GUILD_ID = '943847323690217482';

const verification = require('./verification');
const commandsBuilders = [
  ...verification.commands,
  new SlashCommandBuilder()
    .setName('linkwallet')
    .setDescription('Link your Ethereum wallet for Always Tired.')
    .addStringOption(option =>
      option
        .setName('address')
        .setDescription('Your Ethereum wallet address (0x...)')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('addwallet')
    .setDescription('Add an extra Ethereum wallet for Always Tired.')
    .addStringOption(option =>
      option
        .setName('address')
        .setDescription('Another Ethereum wallet address (0x...)')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('wallets')
    .setDescription('List all wallets you have linked for Always Tired.'),

  new SlashCommandBuilder()
    .setName('sleepy')
    .setDescription('Show a random Always Tired NFT you own (from all linked wallets).'),

  new SlashCommandBuilder()
    .setName('mysleepys')
    .setDescription('Show up to 10 Always Tired NFTs you own (from all linked wallets).'),

  new SlashCommandBuilder()
    .setName('randomsleepy')
    .setDescription('Show any Sleepy from the collection.'),

  new SlashCommandBuilder()
    .setName('awareness')
    .setDescription('Share a random Always Tired NFT with an ME/CFS fact.'),

  new SlashCommandBuilder()
    .setName('sleepyid')
    .setDescription('Show a specific Always Tired NFT by token ID.')
    .addIntegerOption(option =>
      option
        .setName('tokenid')
        .setDescription('Token ID (e.g. 142)')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('grid')
    .setDescription('Generate a grid image of all your Always Tired NFTs (up to 300, from all linked wallets).'),

  new SlashCommandBuilder()
    .setName('fight')
    .setDescription('Create a new ME/CFS Warriors elimination fight lobby.')
    .addStringOption(option =>
      option
        .setName('type')
        .setDescription('Choose whether the fight starts on a timer or only when manually started.')
        .addChoices(
          { name: 'staff', value: 'staff' },
          { name: 'normal', value: 'normal' }
        )
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('time')
        .setDescription('Countdown in minutes for normal fights. Ignored for staff fights.')
        .setMinValue(2)
        .setMaxValue(10080)
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('startfight')
    .setDescription('Start your staff-created ME/CFS Warriors fight immediately.'),

  new SlashCommandBuilder()
    .setName('runreact')
    .setDescription('Recover and start a fight from the reacted players on a Discord message link.')
    .addStringOption(option =>
      option
        .setName('message_link')
        .setDescription('Full Discord message link for the lobby or source message.')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Show the global ME/CFS Warriors leaderboard.')
    .addStringOption(option =>
      option
        .setName('month')
        .setDescription('Optional month filter in MM/YYYY. Restricted to approved users/role.')
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('vespaboard')
    .setDescription('Show the unlocked Vespa leaderboard.'),

  new SlashCommandBuilder()
    .setName('vespa')
    .setDescription('Vespa leaderboard administration.')
    .addSubcommand(subcommand =>
      subcommand
        .setName('reset')
        .setDescription('Reset Vespa leaderboard progress and remove the Vespa Killer role from everyone.')
    ),

  new SlashCommandBuilder()
    .setName('coffee')
    .setDescription('DRIP $COFFEE administration.')
    .addSubcommand(subcommand =>
      subcommand
        .setName('test')
        .setDescription('Test DRIP connectivity and configuration.')
    ),

  new SlashCommandBuilder()
    .setName('sip')
    .setDescription('Gift a user DRIP $COFFEE.')
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('The Discord user to receive $COFFEE.')
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('amount')
        .setDescription('Amount of $COFFEE to gift.')
        .setMinValue(1)
        .setMaxValue(100000)
        .setRequired(true)
    )
    .addStringOption(option =>
      option
        .setName('reason')
        .setDescription('Optional reason for the sip.')
        .setMaxLength(200)
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('pokerpay')
    .setDescription('Create a poker payout panel for 1st through 5th place.'),

  new SlashCommandBuilder()
    .setName('paytest')
    .setDescription('Test the DRIP payout flow for a user.')
    .addUserOption(option =>
      option
        .setName('user')
        .setDescription('The Discord user to receive the test payout.')
        .setRequired(true)
    )
    .addIntegerOption(option =>
      option
        .setName('amount')
        .setDescription('Amount of $COFFEE to send. Defaults to 1.')
        .setMinValue(1)
        .setMaxValue(100000)
        .setRequired(false)
    )
    .addStringOption(option =>
      option
        .setName('reason')
        .setDescription('Optional reason for the test payout.')
        .setMaxLength(200)
        .setRequired(false)
    )
];

const commands = commandsBuilders.map(cmd => cmd.toJSON());

// ---- Ready & Command Registration ----

client.once(Events.ClientReady, async (c) => {
  console.log(`😴 Sleepy Bot logged in as ${c.user.tag}`);
  if (!ENABLE_MESSAGE_CONTENT_INTENT) {
    console.log('ℹ️ MessageContent intent disabled. Legacy !commands are unavailable; slash commands still work.');
  }

  try {
    await ensureWalletTable();
    console.log('✅ wallet_links table ready.');
  } catch (err) {
    console.error('❌ Error ensuring wallet_links table:', err);
  }

  try {
    await leaderboardService.ensureTable();
    console.log('✅ fight_player_stats table ready.');
  } catch (err) {
    console.error('❌ Error ensuring fight_player_stats table:', err);
  }

  try {
    const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
    await rest.put(
      Routes.applicationGuildCommands(c.user.id, GUILD_ID),
      { body: commands }
    );
    console.log('✅ Slash commands registered for guild:', GUILD_ID);
  } catch (err) {
    console.error('❌ Error registering slash commands:', err);
  }
});

// ---- Slash Command Handling ----

client.on('interactionCreate', async (interaction) => {
  if (interaction.isButton()) {
    try {
      if (await handlePokerPayButton(interaction)) return;
    } catch (err) {
      console.error('Error handling poker payout button:', err);
      await sendSafeInteractionError(interaction, '⚠️ Error updating the poker payout. Please try again later.');
      return;
    }
  }

  if (interaction.isUserSelectMenu()) {
    try {
      if (await handlePokerPayUserSelect(interaction)) return;
    } catch (err) {
      console.error('Error handling poker payout user select:', err);
      await sendSafeInteractionError(interaction, '⚠️ Error updating the poker payout. Please try again later.');
      return;
    }
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName } = interaction;

  if (commandName === 'pokerpay') {
    try {
      await startPokerPayPanel(interaction);
    } catch (err) {
      if (err?.code === 10062) {
        console.warn('Skipped /pokerpay response for expired interaction.');
        return;
      }

      console.error('Error starting /pokerpay panel:', err);
      await sendSafeInteractionError(interaction, '⚠️ Error starting the poker payout panel. Please try again later.');
    }
    return;
  }

  if (commandName === 'linkwallet') {
    const address = interaction.options.getString('address', true).trim();

    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
      return interaction.reply({
        content: '❌ Please enter a valid Ethereum wallet address.',
        flags: MessageFlags.Ephemeral
      });
    }

    try {
      // This sets a single wallet (overwriting any previous set)
      await setWalletLink(interaction.user.id, address);
      return interaction.reply({
        content: '✅ Wallet linked. Use `/addwallet` if you want to attach extra wallets.',
        flags: MessageFlags.Ephemeral
      });
    } catch (err) {
      console.error('Error saving wallet link:', err);
      return interaction.reply({
        content: '⚠️ Error saving your wallet link. Please try again later.',
        flags: MessageFlags.Ephemeral
      });
    }
  }

  if (commandName === 'addwallet') {
    const address = interaction.options.getString('address', true).trim();

    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
      return interaction.reply({
        content: '❌ Please enter a valid Ethereum wallet address.',
        flags: MessageFlags.Ephemeral
      });
    }

    try {
      const result = await addWallet(interaction.user.id, address);

      if (result.alreadyHad) {
        return interaction.reply({
          content: 'ℹ️ You already have this wallet linked.',
          flags: MessageFlags.Ephemeral
        });
      }

      return interaction.reply({
        content: '✅ Extra wallet added. All your commands now use all linked wallets.',
        flags: MessageFlags.Ephemeral
      });
    } catch (err) {
      console.error('Error adding wallet:', err);
      return interaction.reply({
        content: '⚠️ Error adding your wallet. Please try again later.',
        flags: MessageFlags.Ephemeral
      });
    }
  }

  if (commandName === 'wallets') {
    try {
      const addresses = await getWalletAddresses(interaction.user.id);
      if (addresses.length === 0) {
        return interaction.reply({
          content: '😴 You don’t have any wallets linked yet. Use `/linkwallet 0x...` to get started.',
          flags: MessageFlags.Ephemeral
        });
      }

      const list = addresses
        .map((addr, idx) => `${idx + 1}. \`${addr}\``)
        .join('\n');

      return interaction.reply({
        content: `🔗 **Wallets linked to your account:**\n${list}\n\n_All commands like \`/sleepy\`, \`/mysleepys\`, and \`/grid\` use **all** of these wallets._`,
        flags: MessageFlags.Ephemeral
      });
    } catch (err) {
      console.error('Error listing wallets:', err);
      return interaction.reply({
        content: '⚠️ Error fetching your wallets. Please try again later.',
        flags: MessageFlags.Ephemeral
      });
    }
  }

  if (commandName === 'sleepy') {
    try {
      const wallets = await getWalletAddresses(interaction.user.id);
      if (wallets.length === 0) {
        return interaction.reply({
          content: '❌ Please link your wallet first using `/linkwallet 0x...`',
          flags: MessageFlags.Ephemeral
        });
      }

      const owned = await fetchOwnedTokensForWallets(wallets);
      if (owned.length === 0) {
        return interaction.reply({
          content: '😢 You don’t own any Always Tired NFTs across your linked wallets.',
          flags: MessageFlags.Ephemeral
        });
      }

      const randomToken = owned[Math.floor(Math.random() * owned.length)];
      const { text, imgUrl } = buildSleepyMessage(randomToken);

      try {
        await interaction.reply({
          content: text,
          files: [{ attachment: imgUrl, name: `sleepy-${randomToken}.jpg` }]
        });
      } catch (err) {
        console.warn(`⚠️ Could not send image for Sleepy #${randomToken}.`, err);
        await interaction.reply({ content: text });
      }
    } catch (err) {
      console.error(err);
      if (!interaction.replied && !interaction.deferred) {
        return interaction.reply({
          content: '⚠️ Error fetching your Sleepys. Please try again later.',
          flags: MessageFlags.Ephemeral
        });
      }
    }
  }

  if (commandName === 'mysleepys') {
    try {
      const wallets = await getWalletAddresses(interaction.user.id);
      if (wallets.length === 0) {
        return interaction.reply({
          content: '❌ Please link your wallet first using `/linkwallet 0x...`',
          flags: MessageFlags.Ephemeral
        });
      }

      const owned = await fetchOwnedTokensForWallets(wallets);
      if (owned.length === 0) {
        return interaction.reply({
          content: '😢 You don’t currently own any Always Tired NFTs across your linked wallets.',
          flags: MessageFlags.Ephemeral
        });
      }

      const limitedTokens = owned.slice(0, 10);
      const files = limitedTokens.map((tokenId) => ({
        attachment: `${IMAGE_BASE}/${tokenId}.jpg`,
        name: `sleepy-${tokenId}.jpg`
      }));

      const listedIds = limitedTokens.map(id => `Token ID: ${id}`).join('\n');

      try {
        await interaction.reply({ content: listedIds, files });
      } catch (err) {
        console.warn('⚠️ Could not send one or more images for mysleepys.', err);
        await interaction.reply({ content: listedIds });
      }
    } catch (err) {
      console.error(err);
      if (!interaction.replied && !interaction.deferred) {
        return interaction.reply({
          content: '⚠️ Error fetching your Sleepys. Please try again later.',
          flags: MessageFlags.Ephemeral
        });
      }
    }
  }

  if (commandName === 'randomsleepy') {
    const tokenId = Math.floor(Math.random() * 4000) + 1;
    const { text, imgUrl } = buildSleepyMessage(tokenId);

    try {
      await interaction.reply({
        content: text,
        files: [{ attachment: imgUrl, name: `sleepy-${tokenId}.jpg` }]
      });
    } catch (err) {
      console.warn(`⚠️ Could not send image for random Sleepy #${tokenId}.`, err);
      await interaction.reply({ content: text });
    }
  }

  if (commandName === 'awareness') {
    const tokenId = Math.floor(Math.random() * 4000) + 1;
    const { text, imgUrl } = buildSleepyMessage(tokenId, true);

    try {
      await interaction.reply({
        content: text,
        files: [{ attachment: imgUrl, name: `sleepy-${tokenId}.jpg` }]
      });
    } catch (err) {
      console.warn(`⚠️ Could not send image for awareness Sleepy #${tokenId}.`, err);
      await interaction.reply({ content: text });
    }
  }

  if (commandName === 'sleepyid') {
    const tokenId = interaction.options.getInteger('tokenid', true);
    if (tokenId <= 0) {
      return interaction.reply({
        content: '❌ Please enter a valid token number greater than 0.',
        flags: MessageFlags.Ephemeral
      });
    }

    const { text, imgUrl } = buildSleepyMessage(tokenId);

    try {
      await interaction.reply({
        content: text,
        files: [{ attachment: imgUrl, name: `sleepy-${tokenId}.jpg` }]
      });
    } catch (err) {
      console.warn(`⚠️ Could not send image for Sleepy #${tokenId}.`, err);
      await interaction.reply({ content: text });
    }
  }

  if (commandName === 'grid') {
    await interaction.deferReply();

    try {
      const wallets = await getWalletAddresses(interaction.user.id);
      if (wallets.length === 0) {
        return interaction.editReply('❌ Please link your wallet first using `/linkwallet 0x...`');
      }

      const owned = await fetchOwnedTokensForWallets(wallets);
      if (owned.length === 0) {
        return interaction.editReply('😢 You don’t own any Always Tired NFTs across your linked wallets.');
      }

      const gridBuffer = await createSleepyGrid(owned);
      await interaction.editReply({
        content: `🧱 Always Tired grid for <@${interaction.user.id}> (showing up to 300 Sleepys across all linked wallets).`,
        files: [{ attachment: gridBuffer, name: 'always-tired-grid.png' }]
      });
    } catch (err) {
      console.error('Error creating Sleepy grid:', err);
      if (!interaction.replied && !interaction.deferred) {
        return interaction.reply({
          content: '⚠️ Error creating your grid. Please try again later.',
          flags: MessageFlags.Ephemeral
        });
      } else {
        return interaction.editReply('⚠️ Error creating your grid. Please try again later.');
      }
    }
  }

  if (commandName === 'fight') {
    if (!canManageFights(interaction)) {
      await interaction.reply({
        content: '❌ You do not have permission to use `/fight`.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    try {
      await fightService.createFightLobby(interaction);
    } catch (err) {
      console.error('Error creating fight lobby:', err);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: '⚠️ Error creating the fight lobby. Please try again later.',
          flags: MessageFlags.Ephemeral
        });
      }
    }
  }

  if (commandName === 'startfight') {
    if (!canManageFights(interaction)) {
      await interaction.reply({
        content: '❌ You do not have permission to use `/startfight`.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    try {
      await fightService.startStaffFight(interaction);
    } catch (err) {
      console.error('Error starting fight:', err);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: '⚠️ Error starting the fight. Please try again later.',
          flags: MessageFlags.Ephemeral
        });
      }
    }
  }

  if (commandName === 'runreact') {
    if (!canManageFights(interaction)) {
      await interaction.reply({
        content: '❌ You do not have permission to use `/runreact`.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const messageLink = interaction.options.getString('message_link', true);
      await fightService.runFightFromReactionMessage(interaction, messageLink);
    } catch (err) {
      console.error('Error running recovered fight from reactions:', err);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          content: '⚠️ Error recovering the fight. Please try again later.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.editReply('⚠️ Error recovering the fight. Please try again later.');
    }
  }

  if (commandName === 'leaderboard') {
    try {
      const monthInput = interaction.options.getString('month');
      if (monthInput && !canManageFights(interaction)) {
        await interaction.reply({
          content: '❌ You do not have permission to view monthly leaderboard history.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const parsedMonth = parseLeaderboardMonthInput(monthInput);
      if (parsedMonth?.error) {
        await interaction.reply({
          content: `❌ ${parsedMonth.error}`,
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferReply();

      const rows = parsedMonth
        ? await leaderboardService.getMonthlyGlobalLeaderboard(interaction.guildId, parsedMonth.monthStart, 10)
        : await leaderboardService.getGlobalLeaderboard(interaction.guildId, 10);

      await interaction.editReply({
        embeds: [
          leaderboardService.buildGlobalLeaderboardEmbed(
            rows,
            parsedMonth ? `Month: ${parsedMonth.label}` : 'All Time'
          )
        ]
      });
    } catch (err) {
      console.error('Error fetching global leaderboard:', err);
      await sendSafeInteractionError(interaction, 'Error loading the leaderboard. Please try again later.');
    }
  }

  if (commandName === 'vespaboard') {
    try {
      await interaction.deferReply();

      const rows = await leaderboardService.getVespaLeaderboard(interaction.guildId, 10);
      await interaction.editReply({ embeds: [leaderboardService.buildVespaLeaderboardEmbed(rows)] });
    } catch (err) {
      console.error('Error fetching Vespa leaderboard:', err);
      await sendSafeInteractionError(interaction, 'Error loading the Vespa leaderboard. Please try again later.');
    }
  }

  if (commandName === 'vespa') {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'reset') {
      if (!canResetVespaSystem(interaction)) {
        await interaction.reply({
          content: '❌ You do not have permission to use `/vespa reset`.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferReply();

      try {
        const roleResult = await leaderboardService.removeVespaRoleFromEveryone(interaction.guild);
        const recordResetCount = await leaderboardService.resetVespaProgress(interaction.guildId);
        await interaction.editReply({
          embeds: [
            leaderboardService.buildVespaResetEmbed(
              roleResult.removed,
              recordResetCount,
              roleResult.roleFound
            )
          ]
        });
      } catch (err) {
        console.error('Error resetting Vespa system:', err);
        await interaction.editReply('⚠️ Error resetting the Vespa system. Please try again later.');
      }
    }
  }

  if (commandName === 'coffee') {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'test') {
      if (!canResetVespaSystem(interaction)) {
        await interaction.reply({
          content: '❌ You do not have permission to use `/coffee test`.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      try {
        const result = await dripService.testConnection();
        await interaction.editReply({
          embeds: [dripService.buildConnectionTestEmbed(result)]
        });
      } catch (err) {
        console.error('Error testing DRIP connection:', err);
        await interaction.editReply('⚠️ Error testing DRIP connection. Please try again later.');
      }
    }
  }

  if (commandName === 'sip') {
    if (!canResetVespaSystem(interaction)) {
      await interaction.reply({
        content: '❌ You do not have permission to use `/sip`.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const targetUser = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount', true);
    const reason = interaction.options.getString('reason');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const result = await dripService.manualAwardByDiscordId(targetUser.id, amount);
      const targetName = targetUser.globalName || targetUser.username;
      const actorName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;

      await interaction.editReply({
        embeds: [
          dripService.buildManualAwardEmbed({
            targetName,
            amount,
            result,
            actorName,
            reason
          })
        ]
      });

      if (dripService.logChannelId) {
        const logChannel = await client.channels.fetch(dripService.logChannelId).catch(() => null);
        if (logChannel && logChannel.isTextBased()) {
          await logChannel.send({
            embeds: [
              dripService.buildManualAwardLogEmbed({
                targetName,
                amount,
                result,
                actorName,
                actorId: interaction.user.id,
                targetId: targetUser.id,
                reason
              })
            ]
          }).catch(() => null);
        }
      }
    } catch (err) {
      console.error('Error running /sip:', err);
      await interaction.editReply('⚠️ Error sending $COFFEE. Please try again later.');
    }
  }

  if (commandName === 'paytest') {
    if (!canResetVespaSystem(interaction)) {
      await interaction.reply({
        content: '❌ You do not have permission to use `/paytest`.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    const targetUser = interaction.options.getUser('user', true);
    const amount = interaction.options.getInteger('amount') ?? 1;
    const reason = interaction.options.getString('reason');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const result = await dripService.manualAwardByDiscordId(targetUser.id, amount);
      const targetName = targetUser.globalName || targetUser.username;
      const actorName = interaction.member?.displayName || interaction.user.globalName || interaction.user.username;

      await interaction.editReply({
        embeds: [
          dripService.buildManualAwardEmbed({
            targetName,
            amount,
            result,
            actorName,
            reason
          })
        ]
      });

      if (dripService.logChannelId) {
        const logChannel = await client.channels.fetch(dripService.logChannelId).catch(() => null);
        if (logChannel && logChannel.isTextBased()) {
          await logChannel.send({
            embeds: [
              dripService.buildManualAwardLogEmbed({
                targetName,
                amount,
                result,
                actorName,
                actorId: interaction.user.id,
                targetId: targetUser.id,
                reason
              })
            ]
          }).catch(() => null);
        }
      }
    } catch (err) {
      console.error('Error running /paytest:', err);
      await interaction.editReply('⚠️ Error sending $COFFEE. Please try again later.');
    }
  }
});

client.on(Events.MessageReactionAdd, async (reaction, user) => {
  try {
    await fightService.handleReactionAdd(reaction, user);
  } catch (err) {
    console.error('Error handling fight reaction add:', err);
  }
});

client.on(Events.MessageReactionRemove, async (reaction, user) => {
  try {
    await fightService.handleReactionRemove(reaction, user);
  } catch (err) {
    console.error('Error handling fight reaction remove:', err);
  }
});

// ---- Legacy Message Command Handling (Option C) ----

client.on('messageCreate', async (message) => {
  if (!ENABLE_MESSAGE_CONTENT_INTENT) return;
  if (!message.content.startsWith('!') || message.author.bot) return;

  const args = message.content.slice(1).trim().split(/ +/);
  const command = args.shift().toLowerCase();

  // !linkwallet
  if (command === 'linkwallet') {
    const address = args[0];
    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
      return message.reply('❌ Please enter a valid Ethereum wallet address.');
    }

    try {
      await setWalletLink(message.author.id, address);
    } catch (err) {
      console.error('Error saving wallet link (legacy !linkwallet):', err);
      return message.reply('⚠️ Error saving your wallet link. Please try again later.');
    }

    // Try to delete the message if we have perms
    if (
      message.guild &&
      message.guild.members.me.permissionsIn(message.channel).has(PermissionsBitField.Flags.ManageMessages)
    ) {
      try {
        await message.delete();
      } catch (err) {
        console.warn('Could not delete message:', err);
      }
    }

    return message.channel.send('✅ Wallet linked. Use `/addwallet` if you want to attach extra wallets.');
  }

  const handleSleepyToken = async (tokenId, includeFact = false) => {
    const { text, imgUrl } = buildSleepyMessage(tokenId, includeFact);

    try {
      return message.reply({
        content: text,
        files: [{ attachment: imgUrl, name: `sleepy-${tokenId}.jpg` }]
      });
    } catch (err) {
      console.warn(`⚠️ Could not send image for Sleepy #${tokenId}.`, err);
      return message.reply({ content: text });
    }
  };

  // !sleepy
  if (command === 'sleepy') {
    try {
      const wallets = await getWalletAddresses(message.author.id);
      if (wallets.length === 0) return message.reply('❌ Please link your wallet first using `!linkwallet 0x...` or `/linkwallet 0x...`');

      const owned = await fetchOwnedTokensForWallets(wallets);
      if (owned.length === 0) return message.reply('😢 You don’t own any Always Tired NFTs across your linked wallets.');

      const randomToken = owned[Math.floor(Math.random() * owned.length)];
      return handleSleepyToken(randomToken);
    } catch (err) {
      console.error(err);
      return message.reply('⚠️ Error fetching your Sleepys. Please try again later.');
    }
  }

  // !mysleepys
  if (command === 'mysleepys') {
    try {
      const wallets = await getWalletAddresses(message.author.id);
      if (wallets.length === 0) return message.reply('❌ Please link your wallet first using `!linkwallet 0x...` or `/linkwallet 0x...`');

      const owned = await fetchOwnedTokensForWallets(wallets);
      if (owned.length === 0) return message.reply('😢 You don’t currently own any Always Tired NFTs across your linked wallets.');

      const limitedTokens = owned.slice(0, 10);
      const files = limitedTokens.map((tokenId) => ({
        attachment: `${IMAGE_BASE}/${tokenId}.jpg`,
        name: `sleepy-${tokenId}.jpg`
      }));

      const listedIds = limitedTokens.map(id => `Token ID: ${id}`).join('\n');
      try {
        return message.reply({ content: listedIds, files });
      } catch (err) {
        console.warn('⚠️ Could not send one or more images for mysleepys.', err);
        return message.reply({ content: listedIds });
      }
    } catch (err) {
      console.error(err);
      return message.reply('⚠️ Error fetching your Sleepys. Please try again later.');
    }
  }

  // !randomsleepy
  if (command === 'randomsleepy') {
    const tokenId = Math.floor(Math.random() * 4000) + 1;
    return handleSleepyToken(tokenId);
  }

  // !awareness (kept as requested)
  if (command === 'awareness') {
    const tokenId = Math.floor(Math.random() * 4000) + 1;
    return handleSleepyToken(tokenId, true);
  }

  // !sleepy<number> (e.g., !sleepy142)
  if (command.startsWith('sleepy') && command !== 'sleepy' && command !== 'mysleepys') {
    const tokenId = command.replace('sleepy', '');
    if (!/^\d+$/.test(tokenId)) {
      return message.reply('❌ Please enter a valid token number after `!sleepy` (e.g. `!sleepy142`)');
    }
    return handleSleepyToken(tokenId);
  }
});

// ---- Login ----

verification.install(client, pool, GUILD_ID, SLEEPY_CONTRACT);
client.login(DISCORD_TOKEN);
