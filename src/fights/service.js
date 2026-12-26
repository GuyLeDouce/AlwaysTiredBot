const { EmbedBuilder, PermissionsBitField } = require('discord.js');
const { randomInt: cryptoRandomInt } = require('node:crypto');
const {
  singleRevivePhrases,
  killPhrases,
  deathPhrases,
  revivePhrases,
  lifePhrases,
  items,
  massKillEvents,
  massReviveEvents
} = require('./content');

const JOIN_EMOJI = '☕';
const MIN_PLAYERS = 2;
const ROUND_DELAY_MS = 15000;
const START_TO_FIRST_ROUND_DELAY_MS = 15000;
const MAX_ROUNDS = 100;
const VESPA_ROLE_ID = '1428408018709512262';
const LOBBY_IMAGE_URL = 'https://i.imgur.com/CDFIPS9.jpeg';
const ALWAYS_TIRED_IMAGE_BASE = 'https://ipfs.chlewigen.ch/ipfs/QmcMWvNKhSzFqbvyCdcaiuBgQLTSEmHXWjys2N1dBUAHFe';
const ALWAYS_TIRED_SUPPLY = 7777;
const BOT_FILL_TRIGGER_COUNT = 10;
const BOT_FILL_COUNT = 15;
const MAX_VESPA_KILLS_PER_GAME = 2;
const BASE_VESPA_KILL_PHRASE_CHANCE = 0.2;
const BASE_MINI_VESPA_UNLOCK_CHANCE = 0.32;
const LARGE_LOBBY_VESPA_GUARANTEE_MIN_PLAYERS = 30;
const LARGE_LOBBY_VESPA_GUARANTEE_REMAINING_PLAYERS = 3;
const LARGE_LOBBY_VESPA_CHANCE_STEP_START = 20;
const LARGE_LOBBY_VESPA_CHANCE_STEP_SIZE = 10;
const LARGE_LOBBY_VESPA_CHANCE_STEP_BONUS = 0.08;
const MAX_VESPA_KILL_PHRASE_CHANCE = 0.45;
const MAX_MINI_VESPA_UNLOCK_CHANCE = 0.65;
const BOT_NAME_POOL = [
  'Battery Low Barry',
  'Brain Fog Brenda',
  'Snooze Brew Stu',
  'Mini Vespa Vinnie',
  'Too Much Snooze Tony',
  'Pacing Patty',
  'Coffee Pupils Carla',
  'Very Tired Vince',
  'Rainbow Crash Rita',
  'Toxic Cheeks Tommy',
  'Electro Skin Eddie',
  'Pomade Paradise Paulie',
  'Viking Beard Val',
  'Bees Beard Benny',
  'Mutant Mouth Mandy',
  'Nachoman Nico',
  'Pillow Hat Penny',
  'Astronaut Hat Arlo',
  'Poker Buddy Pete',
  'Super Espresso Sienna',
  'Graveyard BG Gary',
  'Busstop BG Bella',
  'Lost Crown Luca',
  'Dark Aura Dana',
  'Sparkling Aura Sage',
  'Coffee Sick Sid',
  'Barista Bruno',
  'Binary BG Bianca',
  'Battery Crash Betty',
  'Restorative Bed Rex'
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomInt(min, max) {
  return cryptoRandomInt(min, max + 1);
}

function randomFloat() {
  return cryptoRandomInt(0, 1_000_000) / 1_000_000;
}

function pickRandom(list) {
  return list[randomInt(0, list.length - 1)];
}

function shuffle(list) {
  const clone = [...list];
  for (let i = clone.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i);
    [clone[i], clone[j]] = [clone[j], clone[i]];
  }
  return clone;
}

function uniqueById(players) {
  return Array.from(new Map(players.map(player => [player.id, player])).values());
}

function formatNames(players) {
  if (players.length === 1) {
    return players[0].mention;
  }
  if (players.length === 2) {
    return `${players[0].mention} and ${players[1].mention}`;
  }
  return `${players.slice(0, -1).map(player => player.mention).join(', ')}, and ${players[players.length - 1].mention}`;
}

function render(template, replacements) {
  return template.replace(/\{(\w+)\}/g, (_, key) => replacements[key] ?? `{${key}}`);
}

function buildRandomSleepyImageUrl() {
  const tokenId = randomInt(1, ALWAYS_TIRED_SUPPLY);
  return `${ALWAYS_TIRED_IMAGE_BASE}/${tokenId}.jpg`;
}

function clamp(number, min, max) {
  return Math.min(max, Math.max(min, number));
}

function getDisplayTextFromInteraction(interaction) {
  if (interaction.member && typeof interaction.member === 'object' && 'displayName' in interaction.member) {
    return interaction.member.displayName;
  }

  return interaction.user.globalName || interaction.user.username;
}

function formatEliminatedMention(player) {
  return `~~${player.mention}~~`;
}

function formatEliminationLine(line) {
  return `☠️ ${line}`;
}

function formatCrossedOutNames(players) {
  const crossedOut = players.map(player => ({
    ...player,
    mention: formatEliminatedMention(player)
  }));
  return formatNames(crossedOut);
}

function createFightState({
  guildId,
  channelId,
  hostId,
  hostMention,
  type,
  lobbyMessageId = null
}) {
  return {
    guildId,
    channelId,
    hostId,
    hostMention,
    type,
    createdAt: Date.now(),
    startAt: null,
    started: false,
    finished: false,
    cancelled: false,
    lobbyMessageId,
    participants: new Map(),
    timeouts: [],
    round: 0,
    alivePlayers: [],
    deadPlayers: [],
    eliminationOrder: [],
    playerStats: new Map(),
    totalEliminations: 0,
    totalRevives: 0,
    eventHistory: [],
    botCounter: 0,
    totalVespaKills: 0,
    pendingUnlocks: [],
    persistentVespaProgress: new Map(),
    humanEntrantCount: 0
  };
}

class FightService {
  constructor(client, leaderboardService = null, dripService = null) {
    this.client = client;
    this.leaderboardService = leaderboardService;
    this.dripService = dripService;
    this.activeFights = new Map();
    if (leaderboardService?.pool && client.once) {
      client.once(require('discord.js').Events.ClientReady, () => scheduleWarriors(this));
    }
  }

  hasActiveFight(guildId) {
    const state = this.activeFights.get(guildId);
    return Boolean(state && !state.finished);
  }

  async createFightLobby(interaction) {
    if (!interaction.guildId || !interaction.channel) {
      await interaction.reply({ content: 'This command can only be used in a server channel.', ephemeral: true });
      return;
    }

    if (this.hasActiveFight(interaction.guildId)) {
      await interaction.reply({ content: 'There is already an active ME/CFS Warriors fight in this server.', ephemeral: true });
      return;
    }

    const type = interaction.options.getString('type', true);
    const timeMinutes = interaction.options.getInteger('time');

    if (type === 'normal' && (!timeMinutes || timeMinutes < 2 || timeMinutes > 10080)) {
      await interaction.reply({
        content: 'Normal fights require a countdown between 2 and 10080 minutes.',
        ephemeral: true
      });
      return;
    }

    const startAt = type === 'normal' ? Date.now() + (timeMinutes * 60 * 1000) : null;
    const state = createFightState({
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      hostId: interaction.user.id,
      hostMention: getDisplayTextFromInteraction(interaction),
      type
    });
    state.startAt = startAt;

    const embed = this.buildLobbyEmbed(state);
    await interaction.reply({ embeds: [embed], fetchReply: true });
    const lobbyMessage = await interaction.fetchReply();

    state.lobbyMessageId = lobbyMessage.id;
    this.activeFights.set(interaction.guildId, state);

    await lobbyMessage.react(JOIN_EMOJI).catch(() => null);
    await this.refreshLobbyParticipants(state);

    if (type === 'normal') {
      this.scheduleNormalFight(state);
    }
  }

  async startStaffFight(interaction) {
    const state = this.activeFights.get(interaction.guildId);

    if (!state || state.finished) {
      await interaction.reply({ content: 'There is no active fight lobby to start.', ephemeral: true });
      return;
    }

    if (state.type !== 'staff') {
      await interaction.reply({ content: 'Only staff-created fights can be started manually.', ephemeral: true });
      return;
    }

    if (state.hostId !== interaction.user.id) {
      await interaction.reply({ content: 'Only the user who created this staff fight can start it.', ephemeral: true });
      return;
    }

    if (state.started) {
      await interaction.reply({ content: 'This fight has already started.', ephemeral: true });
      return;
    }

    await interaction.reply({ content: 'Starting the ME/CFS Warriors fight now.' });
    await this.startFight(state);
  }

  async runFightFromReactionMessage(interaction, messageLink) {
    if (!interaction.guildId) {
      await interaction.editReply({ content: 'This command can only be used in a server channel.' });
      return;
    }

    if (this.hasActiveFight(interaction.guildId)) {
      await interaction.editReply({ content: 'There is already an active ME/CFS Warriors fight in this server.' });
      return;
    }

    const parsedLink = this.parseDiscordMessageLink(messageLink);
    if (!parsedLink) {
      await interaction.editReply({ content: 'Invalid Discord message link. Use the full `https://discord.com/channels/...` link.' });
      return;
    }

    if (parsedLink.guildId !== interaction.guildId) {
      await interaction.editReply({ content: 'The message link must point to a message in this server.' });
      return;
    }

    const channel = await this.fetchChannel(parsedLink.channelId);
    if (!channel?.isTextBased?.()) {
      await interaction.editReply({ content: 'Could not access the message channel from that link.' });
      return;
    }

    const message = await channel.messages.fetch(parsedLink.messageId).catch(() => null);
    if (!message) {
      await interaction.editReply({ content: 'Could not fetch that message. Check the link and the bot permissions.' });
      return;
    }

    const players = await this.collectReactionPlayers(message);
    if (players.length < MIN_PLAYERS) {
      await interaction.editReply({
        content: `Not enough reacted players found on that message. Need at least ${MIN_PLAYERS} human players.`
      });
      return;
    }

    const state = createFightState({
      guildId: interaction.guildId,
      channelId: parsedLink.channelId,
      hostId: interaction.user.id,
      hostMention: getDisplayTextFromInteraction(interaction),
      type: 'staff',
      lobbyMessageId: parsedLink.messageId
    });

    state.participants = new Map(players.map(player => [player.id, player]));
    this.activeFights.set(interaction.guildId, state);

    await interaction.editReply({
      content: `Recovered ${players.length} reacted players from ${message.url}. Starting the ME/CFS Warriors fight now in <#${parsedLink.channelId}>.`
    });

    try {
      await this.startFight(state);
    } catch (err) {
      this.activeFights.delete(interaction.guildId);
      throw err;
    }
  }

  async handleReactionAdd(reaction, user) {
    await this.handleLobbyReactionChange(reaction, user, true);
  }

  async handleReactionRemove(reaction, user) {
    await this.handleLobbyReactionChange(reaction, user, false);
  }

  async handleLobbyReactionChange(reaction, user, joined) {
    if (user.bot) {
      return;
    }

    const resolvedReaction = reaction.partial ? await reaction.fetch().catch(() => null) : reaction;
    if (!resolvedReaction || !resolvedReaction.message.guildId) {
      return;
    }

    const state = this.activeFights.get(resolvedReaction.message.guildId);
    if (!state || state.finished || state.started) {
      return;
    }

    if (resolvedReaction.message.id !== state.lobbyMessageId) {
      return;
    }

    if (resolvedReaction.emoji.name !== JOIN_EMOJI) {
      return;
    }

    if (joined) {
      const player = await this.buildPlayer(resolvedReaction.message.guild, user.id);
      if (player) {
        state.participants.set(player.id, player);
      }
    } else {
      state.participants.delete(user.id);
    }

    await this.updateLobbyMessage(state);
  }

  scheduleNormalFight(state) {
    const totalMs = Math.max(1000, state.startAt - Date.now());
    const reminders = [
      {
        elapsedMs: Math.floor(totalMs / 3),
        label: '2/3 time left'
      },
      {
        elapsedMs: Math.floor((totalMs * 2) / 3),
        label: '1/3 time left'
      },
      {
        elapsedMs: Math.max(totalMs - 5000, 1000),
        label: 'Starting soon'
      }
    ]
      .filter((entry, index, list) => entry.elapsedMs > 0 && entry.elapsedMs < totalMs
        && list.findIndex(other => other.elapsedMs === entry.elapsedMs) === index)
      .sort((a, b) => a.elapsedMs - b.elapsedMs);

    for (const reminder of reminders) {
      const timeout = setTimeout(async () => {
        if (!this.isStateStartable(state)) {
          return;
        }

        await this.refreshLobbyParticipants(state);
        await this.sendCountdownReminder(state, reminder.label);
      }, reminder.elapsedMs);
      state.timeouts.push(timeout);
    }

    const startTimeout = setTimeout(async () => {
      if (!this.isStateStartable(state)) {
        return;
      }

      await this.startFight(state);
    }, totalMs);

    state.timeouts.push(startTimeout);
  }

  isStateStartable(state) {
    const current = this.activeFights.get(state.guildId);
    return Boolean(current && current === state && !state.started && !state.finished);
  }

  async startFight(state) {
    if (state.started || state.finished) {
      return;
    }

    state.started = true;
    state.timeouts.forEach(timeout => clearTimeout(timeout));
    state.timeouts = [];

    await this.refreshLobbyParticipants(state);
    await this.updateLobbyMessage(state);

    const humanParticipants = Array.from(state.participants.values()).filter(player => !player.isBot);
    state.humanEntrantCount = humanParticipants.length;

    if (state.participants.size === 0) {
      await this.cancelFight(state, 'Fight cancelled. No warriors joined the lobby.');
      return;
    }

    if (state.humanEntrantCount < BOT_FILL_TRIGGER_COUNT) {
      this.addBotParticipants(state, BOT_FILL_COUNT);
    }

    if (state.participants.size < MIN_PLAYERS) {
      await this.cancelFight(state, `Fight cancelled. Not enough warriors joined. Minimum required: ${MIN_PLAYERS}.`);
      return;
    }

    const players = shuffle(Array.from(state.participants.values()));
    state.alivePlayers = players.map(player => ({ ...player, items: [] }));
    state.deadPlayers = [];

    if (this.leaderboardService) {
      const humanIds = state.alivePlayers.filter(player => !player.isBot).map(player => player.id);
      state.persistentVespaProgress = await this.leaderboardService.preloadVespaProgress(state.guildId, humanIds);
    }

    for (const player of state.alivePlayers) {
      const persistentProgress = state.persistentVespaProgress.get(player.id);
      state.playerStats.set(player.id, {
        id: player.id,
        mention: player.mention,
        name: player.name,
        isBot: Boolean(player.isBot),
        hasVespaUnlocked: Boolean(persistentProgress?.hasVespaUnlocked),
        kills: 0,
        deaths: 0,
        revives: 0,
        revivedCount: 0,
        vespaKills: 0,
        itemsUnlocked: [],
        eliminatedBy: null,
        placement: null,
        alive: true
      });
    }

    const channel = await this.fetchChannel(state.channelId);
    if (!channel) {
      state.finished = true;
      this.activeFights.delete(state.guildId);
      return;
    }

    const participantList = state.alivePlayers.map(player => player.mention).join(', ');
    const startEmbed = new EmbedBuilder()
      .setColor(0x6b4f2a)
      .setTitle('ME/CFS Warriors Fight Started')
      .setDescription(`The lobby is locked. ${state.alivePlayers.length} warriors shuffle into the chaos.`)
      .addFields(
        { name: 'Host', value: state.hostMention, inline: true },
        { name: 'Participants', value: participantList.slice(0, 1024), inline: false },
        {
          name: 'Bot Fill',
          value: state.alivePlayers.some(player => player.isBot)
            ? `${state.alivePlayers.filter(player => player.isBot).length} Always Tired bots joined the chaos.`
            : 'No bots added.',
          inline: false
        }
      )
      .setImage(buildRandomSleepyImageUrl());

    await channel.send({ embeds: [startEmbed] });
    await this.clearLobbyReactions(channel.guild, state);
    await sleep(START_TO_FIRST_ROUND_DELAY_MS);
    await this.runGameLoop(state, channel);
  }

  async runGameLoop(state, channel) {
    while (state.alivePlayers.length > 1 && state.round < MAX_ROUNDS) {
      state.round += 1;
      const lines = this.generateRoundLines(state);

      if (lines.length === 0) {
        break;
      }

      state.eventHistory.push({ round: state.round, lines: [...lines] });

      const embed = new EmbedBuilder()
        .setColor(0x8f6a3a)
        .setTitle(`Round ${state.round}`)
        .setDescription(lines.join('\n'))
        .addFields(
          { name: 'Alive', value: `${state.alivePlayers.length}`, inline: true },
          { name: 'Fallen', value: `${state.deadPlayers.length}`, inline: true }
        )
        .setImage(buildRandomSleepyImageUrl());

      await channel.send({ embeds: [embed] });
      await this.flushPendingUnlocks(state, channel);
      await sleep(ROUND_DELAY_MS);
    }

    await this.finishFight(state, channel);
  }

  generateRoundLines(state) {
    const lines = [];
    const lineTarget = randomInt(2, 5);
    let eliminationsThisRound = 0;

    if (state.alivePlayers.length > 1) {
      const forcedLine = this.generateEliminationLine(state);
      if (forcedLine) {
        lines.push(forcedLine);
        eliminationsThisRound += 1;
      }
    }

    while (lines.length < lineTarget && state.alivePlayers.length > 0) {
      const eventType = this.chooseEventType(state, eliminationsThisRound);
      const line = this.executeEvent(state, eventType);

      if (!line) {
        continue;
      }

      lines.push(line);

      if (['kill', 'death', 'itemKill'].includes(eventType)) {
        eliminationsThisRound += 1;
      }

      if (eventType === 'massKill') {
        eliminationsThisRound += 2;
      }

      if (state.alivePlayers.length <= 1) {
        break;
      }
    }

    return lines.slice(0, 5);
  }

  chooseEventType(state, eliminationsThisRound) {
    const weighted = [];
    const lateGame = state.alivePlayers.length <= 3;

    if (state.alivePlayers.length >= 2) {
      weighted.push(...Array(5).fill('kill'));
    }

    if (state.alivePlayers.length >= 1) {
      weighted.push(...Array(eliminationsThisRound === 0 ? 4 : 2).fill('death'));
      weighted.push(...Array(5).fill('life'));
      weighted.push(...Array(3).fill('itemUnlock'));
    }

    if (state.deadPlayers.length >= 1 && !lateGame) {
      weighted.push(...Array(2).fill('revive'));
    }

    if (state.deadPlayers.length >= 2 && !lateGame) {
      weighted.push('massRevive');
    }

    if (this.getAlivePlayersWithItems(state).length >= 1 && state.alivePlayers.length >= 2) {
      weighted.push(...Array(3).fill('itemKill'));
    }

    if (state.alivePlayers.length >= 4) {
      weighted.push('massKill');
    }

    return pickRandom(weighted);
  }

  generateEliminationLine(state) {
    const guaranteedVespaLine = this.handleGuaranteedVespaKillEvent(state);
    if (guaranteedVespaLine) {
      return guaranteedVespaLine;
    }

    const candidates = [];

    if (state.alivePlayers.length >= 2) {
      candidates.push('kill');
      if (this.getAlivePlayersWithItems(state).length >= 1) {
        candidates.push('itemKill');
      }
    }

    if (state.alivePlayers.length >= 1) {
      candidates.push('death');
    }

    if (state.alivePlayers.length >= 4) {
      candidates.push('massKill');
    }

    while (candidates.length > 0) {
      const pick = candidates.splice(randomInt(0, candidates.length - 1), 1)[0];
      const line = this.executeEvent(state, pick);
      if (line) {
        return line;
      }
    }

    return null;
  }

  executeEvent(state, eventType) {
    switch (eventType) {
      case 'kill':
        return this.handleKillEvent(state);
      case 'death':
        return this.handleDeathEvent(state);
      case 'revive':
        return this.handleReviveEvent(state);
      case 'life':
        return this.handleLifeEvent(state);
      case 'itemUnlock':
        return this.handleItemUnlockEvent(state);
      case 'itemKill':
        return this.handleItemKillEvent(state);
      case 'massKill':
        return this.handleMassKillEvent(state);
      case 'massRevive':
        return this.handleMassReviveEvent(state);
      default:
        return null;
    }
  }

  handleKillEvent(state) {
    if (state.alivePlayers.length < 2) {
      return null;
    }

    const [killer, target] = shuffle(state.alivePlayers).slice(0, 2);
    const availableKillPhrases = this.getAvailableKillPhrases(state);
    if (availableKillPhrases.length === 0) {
      return null;
    }

    const phrase = render(pickRandom(availableKillPhrases), {
      p1: killer.mention,
      p2: formatEliminatedMention(target)
    });
    const isVespa = /Vespa/i.test(phrase);
    this.eliminatePlayer(state, target.id, { killerId: killer.id, isVespa });
    this.incrementKiller(state, killer.id, isVespa);
    return formatEliminationLine(phrase);
  }

  handleDeathEvent(state) {
    if (state.alivePlayers.length < 1) {
      return null;
    }

    const target = pickRandom(state.alivePlayers);
    const phrase = render(pickRandom(deathPhrases), { p1: formatEliminatedMention(target) });
    this.eliminatePlayer(state, target.id, { killerId: null, isVespa: false });
    return formatEliminationLine(phrase);
  }

  handleReviveEvent(state) {
    if (state.deadPlayers.length < 1) {
      return null;
    }

    const target = pickRandom(state.deadPlayers);
    const phrase = render(pickRandom([...revivePhrases, ...singleRevivePhrases]), { p1: target.mention });
    this.revivePlayer(state, target.id);
    return phrase;
  }

  handleLifeEvent(state) {
    if (state.alivePlayers.length < 1) {
      return null;
    }

    const target = pickRandom(state.alivePlayers);
    return render(pickRandom(lifePhrases), { p1: target.mention });
  }

  handleItemUnlockEvent(state) {
    if (state.alivePlayers.length < 1) {
      return null;
    }

    const player = pickRandom(state.alivePlayers);
    const availableItems = this.getAvailableUnlockItems(state, player);
    if (availableItems.length === 0) {
      return this.handleLifeEvent(state);
    }

    const item = pickRandom(availableItems);
    player.items.push({
      name: item.name,
      readyRound: state.round + 1
    });
    const stats = state.playerStats.get(player.id);
    stats.itemsUnlocked.push(item.name);
    return `🎒 ${render(pickRandom(item.unlockPhrases), { p1: player.mention })}`;
  }

  handleItemKillEvent(state) {
    const itemUsers = this.getAlivePlayersWithItems(state);
    if (itemUsers.length < 1 || state.alivePlayers.length < 2) {
      return null;
    }

    const killer = pickRandom(itemUsers);
    const targets = state.alivePlayers.filter(player => player.id !== killer.id);
    if (targets.length === 0) {
      return null;
    }

    const target = pickRandom(targets);
    const readyItemNames = killer.items
      .filter(entry => entry.readyRound <= state.round)
      .map(entry => entry.name);
    const item = pickRandom(items.filter(entry => readyItemNames.includes(entry.name)));
    if (!item) {
      return null;
    }

    const phrase = render(pickRandom(item.killPhrases), {
      p1: killer.mention,
      p2: formatEliminatedMention(target)
    });
    const isVespa = item.tags.includes('vespa');

    this.eliminatePlayer(state, target.id, { killerId: killer.id, isVespa });
    this.incrementKiller(state, killer.id, isVespa);
    return formatEliminationLine(phrase);
  }

  handleMassKillEvent(state) {
    if (state.alivePlayers.length < 4) {
      return null;
    }

    const maxVictims = Math.min(4, state.alivePlayers.length - 1);
    const victimCount = randomInt(2, maxVictims);
    const victims = shuffle(state.alivePlayers).slice(0, victimCount);
    const event = pickRandom(massKillEvents);

    for (const victim of victims) {
      this.eliminatePlayer(state, victim.id, { killerId: null, isVespa: false });
    }

    return formatEliminationLine(`**${event.name}**: ${render(event.phrase, { players: formatCrossedOutNames(victims) })}`);
  }

  handleMassReviveEvent(state) {
    if (state.deadPlayers.length < 2) {
      return null;
    }

    const reviveCount = randomInt(2, Math.min(3, state.deadPlayers.length));
    const revivedPlayers = shuffle(state.deadPlayers).slice(0, reviveCount);
    const event = pickRandom(massReviveEvents);

    for (const player of revivedPlayers) {
      this.revivePlayer(state, player.id);
    }

    return `**${event.name}**: ${render(event.phrase, { players: formatNames(revivedPlayers) })}`;
  }

  getAlivePlayersWithItems(state) {
    return state.alivePlayers.filter(player => Array.isArray(player.items)
      && player.items.some(entry => entry.readyRound <= state.round));
  }

  incrementKiller(state, killerId, isVespa) {
    const killerStats = state.playerStats.get(killerId);
    if (!killerStats) {
      return;
    }

    killerStats.kills += 1;
    if (isVespa) {
      killerStats.vespaKills += 1;
      state.totalVespaKills += 1;
      this.trackVespaUnlock(state, killerId);
    }
  }

  trackVespaUnlock(state, killerId) {
    const killerStats = state.playerStats.get(killerId);
    if (!killerStats || killerStats.isBot) {
      return;
    }

    const currentProgress = state.persistentVespaProgress.get(killerId) || {
      totalVespaKills: 0,
      hasVespaUnlocked: false
    };

    const isFirstLifetimeUnlock = !currentProgress.hasVespaUnlocked && currentProgress.totalVespaKills === 0;
    currentProgress.totalVespaKills += 1;
    if (isFirstLifetimeUnlock) {
      currentProgress.hasVespaUnlocked = true;
      killerStats.hasVespaUnlocked = true;
      state.pendingUnlocks.push({
        playerId: killerId,
        playerName: killerStats.mention
      });
    } else if (currentProgress.hasVespaUnlocked) {
      killerStats.hasVespaUnlocked = true;
    }

    state.persistentVespaProgress.set(killerId, currentProgress);
  }

  getVespaChanceBonus(state) {
    const extraPlayers = Math.max(0, state.humanEntrantCount - LARGE_LOBBY_VESPA_CHANCE_STEP_START);
    const bonusSteps = Math.floor(extraPlayers / LARGE_LOBBY_VESPA_CHANCE_STEP_SIZE);
    return bonusSteps * LARGE_LOBBY_VESPA_CHANCE_STEP_BONUS;
  }

  getVespaKillPhraseChance(state) {
    return clamp(
      BASE_VESPA_KILL_PHRASE_CHANCE + this.getVespaChanceBonus(state),
      BASE_VESPA_KILL_PHRASE_CHANCE,
      MAX_VESPA_KILL_PHRASE_CHANCE
    );
  }

  getMiniVespaUnlockChance(state) {
    return clamp(
      BASE_MINI_VESPA_UNLOCK_CHANCE + this.getVespaChanceBonus(state),
      BASE_MINI_VESPA_UNLOCK_CHANCE,
      MAX_MINI_VESPA_UNLOCK_CHANCE
    );
  }

  shouldGuaranteeVespaKill(state) {
    if (
      state.totalVespaKills > 0
      || state.humanEntrantCount < LARGE_LOBBY_VESPA_GUARANTEE_MIN_PLAYERS
      || state.alivePlayers.length > LARGE_LOBBY_VESPA_GUARANTEE_REMAINING_PLAYERS
    ) {
      return false;
    }

    return state.alivePlayers.some(player => {
      if (player.isBot) {
        return false;
      }

      const stats = state.playerStats.get(player.id);
      return Boolean(stats && !stats.hasVespaUnlocked);
    });
  }

  handleGuaranteedVespaKillEvent(state) {
    if (!this.shouldGuaranteeVespaKill(state) || state.alivePlayers.length < 2) {
      return null;
    }

    const eligibleKillers = state.alivePlayers.filter(player => {
      if (player.isBot) {
        return false;
      }

      const stats = state.playerStats.get(player.id);
      return Boolean(stats && !stats.hasVespaUnlocked);
    });

    const killerPool = eligibleKillers.length > 0
      ? eligibleKillers
      : state.alivePlayers.filter(player => !player.isBot);

    if (killerPool.length === 0) {
      return null;
    }

    const killer = pickRandom(killerPool);
    const targets = state.alivePlayers.filter(player => player.id !== killer.id);
    if (targets.length === 0) {
      return null;
    }

    const target = pickRandom(targets);
    const vespaPhrases = killPhrases.filter(phrase => /Vespa/i.test(phrase));
    if (vespaPhrases.length === 0) {
      return null;
    }

    const phrase = render(pickRandom(vespaPhrases), {
      p1: killer.mention,
      p2: formatEliminatedMention(target)
    });

    this.eliminatePlayer(state, target.id, { killerId: killer.id, isVespa: true });
    this.incrementKiller(state, killer.id, true);
    return formatEliminationLine(phrase);
  }

  getAvailableKillPhrases(state) {
    const vespaPhrases = killPhrases.filter(phrase => /Vespa/i.test(phrase));
    const nonVespaPhrases = killPhrases.filter(phrase => !/Vespa/i.test(phrase));

    if (state.totalVespaKills >= MAX_VESPA_KILLS_PER_GAME) {
      return nonVespaPhrases;
    }

    if (randomFloat() > this.getVespaKillPhraseChance(state)) {
      return nonVespaPhrases;
    }

    return [...nonVespaPhrases, ...vespaPhrases];
  }

  getAvailableUnlockItems(state, player) {
    const unlockedItemNames = new Set(player.items.map(entry => entry.name));
    const allAvailableItems = items.filter(item => !unlockedItemNames.has(item.name));

    if (state.totalVespaKills >= MAX_VESPA_KILLS_PER_GAME) {
      return allAvailableItems.filter(item => !item.tags.includes('vespa'));
    }

    if (randomFloat() > this.getMiniVespaUnlockChance(state)) {
      return allAvailableItems.filter(item => !item.tags.includes('vespa'));
    }

    return allAvailableItems;
  }

  eliminatePlayer(state, playerId, { killerId, isVespa }) {
    const playerIndex = state.alivePlayers.findIndex(player => player.id === playerId);
    if (playerIndex === -1) {
      return;
    }

    const [player] = state.alivePlayers.splice(playerIndex, 1);
    state.deadPlayers.push(player);
    state.totalEliminations += 1;

    const stats = state.playerStats.get(playerId);
    if (!stats) {
      return;
    }

    stats.deaths += 1;
    stats.alive = false;
    stats.placement = state.alivePlayers.length + 1;
    stats.eliminatedBy = killerId ? `<@${killerId}>` : null;

    if (isVespa && killerId) {
      stats.eliminatedBy = `<@${killerId}> via Mini Vespa`;
    }

    state.eliminationOrder.push(playerId);
  }

  revivePlayer(state, playerId) {
    const deadIndex = state.deadPlayers.findIndex(player => player.id === playerId);
    if (deadIndex === -1) {
      return;
    }

    const [player] = state.deadPlayers.splice(deadIndex, 1);
    state.alivePlayers.push(player);
    state.totalRevives += 1;

    const stats = state.playerStats.get(playerId);
    if (!stats) {
      return;
    }

    stats.revivedCount += 1;
    stats.revives += 1;
    stats.alive = true;
    stats.placement = null;
  }

  async finishFight(state, channel) {
    if (state.finished) {
      return;
    }

    state.finished = true;

    const winner = state.alivePlayers[0] || null;
    if (winner) {
      const winnerStats = state.playerStats.get(winner.id);
      if (winnerStats) {
        winnerStats.placement = 1;
        winnerStats.alive = true;
      }
    }

    const placements = Array.from(state.playerStats.values()).sort((a, b) => {
      const placeA = a.placement ?? Number.MAX_SAFE_INTEGER;
      const placeB = b.placement ?? Number.MAX_SAFE_INTEGER;
      return placeA - placeB || b.kills - a.kills;
    });

    if (winner) {
      await channel.send(`${winner.mention} is the winner of this fight!`);
      const winnerEmbed = new EmbedBuilder()
        .setColor(0xd4af37)
        .setTitle('ME/CFS Warriors Winner')
        .setDescription(`${winner.mention} survived the espresso storms, the PEM crashes, and the chaos.`)
        .setThumbnail(await this.getPlayerAvatarUrl(channel.guild, winner.id));
      await channel.send({ embeds: [winnerEmbed] });
    } else {
      await channel.send('No one survived the ME/CFS Warriors fight. The lobby dissolves into pure brain fog.');
    }

    const topKills = [...state.playerStats.values()]
      .sort((a, b) => b.kills - a.kills || (a.placement ?? 999) - (b.placement ?? 999))
      .slice(0, 3);

    const vespaKillers = [...state.playerStats.values()].filter(stats => stats.vespaKills > 0);
    const comebackPlayer = [...state.playerStats.values()]
      .sort((a, b) => b.revivedCount - a.revivedCount || b.kills - a.kills)[0];
    const rankedFinishers = placements.filter(stats => !stats.isBot).slice(0, 3);
    const vespaEligibleFinisher = placements.find(stats => !stats.isBot && stats.hasVespaUnlocked);

    const resultsEmbed = new EmbedBuilder()
      .setColor(0x5a3921)
      .setTitle('Final Fight Results')
      .addFields(
        { name: 'Winner', value: winner ? winner.mention : 'None', inline: true },
        { name: '2nd Place', value: this.findPlacement(placements, 2), inline: true },
        { name: '3rd Place', value: this.findPlacement(placements, 3), inline: true },
        {
          name: 'Top Eliminators',
          value: topKills.length > 0
            ? topKills.map((stats, index) => `${index + 1}. ${stats.mention} - ${stats.kills} kills`).join('\n')
            : 'No eliminations recorded',
          inline: false
        },
        {
          name: 'Vespa Killers',
          value: vespaKillers.length > 0
            ? vespaKillers.map(stats => `${stats.mention} (${stats.vespaKills})`).join('\n')
            : 'None this fight',
          inline: false
        },
        {
          name: 'Fight Totals',
          value: `Eliminations: ${state.totalEliminations}\nRevives: ${state.totalRevives}\nRounds: ${state.round}`,
          inline: true
        },
        {
          name: 'Most Chaotic',
          value: topKills[0] ? `${topKills[0].mention} with ${topKills[0].kills} kills` : 'No chaos recorded',
          inline: true
        },
        {
          name: 'Comeback Player',
          value: comebackPlayer && comebackPlayer.revivedCount > 0
            ? `${comebackPlayer.mention} (${comebackPlayer.revivedCount} revivals)`
            : 'No comeback story this time',
          inline: true
        }
      );

    await channel.send({ embeds: [resultsEmbed] });

    if (this.dripService && state.humanEntrantCount > 0) {
      try {
        const payout = await this.dripService.payoutFightResults({
          participantCount: state.humanEntrantCount,
          rankedFinishers,
          vespaEligibleFinisher
        });
        await channel.send({ embeds: [this.dripService.buildPayoutEmbed(payout)] });
        await this.sendDripLogReceipt(payout);
      } catch (err) {
        console.error('Failed to process DRIP payouts:', err);
        await this.sendDripLogError(state, err);
      }
    }

    if (this.leaderboardService) {
      try {
        await this.leaderboardService.recordFightResults(
          state.guildId,
          [...state.playerStats.values()].map(stats => ({
            id: stats.id,
            name: stats.name,
            isBot: stats.isBot,
            placement: stats.placement,
            kills: stats.kills,
            deaths: stats.deaths,
            revives: stats.revives,
            vespaKills: stats.vespaKills
          }))
        );
      } catch (err) {
        console.error('Failed to record fight leaderboard stats:', err);
      }
    }

    await this.assignVespaRole(channel.guild, vespaKillers);
    this.activeFights.delete(state.guildId);
  }

  async flushPendingUnlocks(state, channel) {
    if (!this.leaderboardService || state.pendingUnlocks.length === 0) {
      return;
    }

    const unlocks = [...state.pendingUnlocks];
    state.pendingUnlocks = [];

    for (const unlock of unlocks) {
      await this.leaderboardService.markVespaUnlocked(
        state.guildId,
        unlock.playerId,
        unlock.playerName
      ).catch(err => {
        console.error('Failed to persist Vespa unlock state:', err);
      });

      await channel.send({
        embeds: [this.leaderboardService.buildVespaUnlockEmbed(unlock.playerName)]
      }).catch(() => null);

      await this.leaderboardService.assignVespaRole(channel.guild, unlock.playerId).catch(() => null);
    }
  }

  findPlacement(placements, place) {
    const entry = placements.find(stats => stats.placement === place);
    return entry ? entry.mention : 'N/A';
  }

  async cancelFight(state, reason) {
    state.cancelled = true;
    state.finished = true;
    state.timeouts.forEach(timeout => clearTimeout(timeout));
    state.timeouts = [];

    const channel = await this.fetchChannel(state.channelId);
    if (channel) {
      const embed = new EmbedBuilder()
        .setColor(0x7a7a7a)
        .setTitle('Fight Cancelled')
        .setDescription(reason)
        .setImage(buildRandomSleepyImageUrl());
      await channel.send({ embeds: [embed] });
    }

    this.activeFights.delete(state.guildId);
  }

  async buildPlayer(guild, userId) {
    try {
      const member = await guild.members.fetch(userId);
      return {
        id: member.id,
        name: member.displayName,
        mention: member.displayName,
        isBot: false
      };
    } catch {
      const user = await this.client.users.fetch(userId).catch(() => null);
      if (!user) {
        return null;
      }

      return {
        id: user.id,
        name: user.globalName || user.username,
        mention: user.globalName || user.username,
        isBot: false
      };
    }
  }

  parseDiscordMessageLink(link) {
    const match = /^https?:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?$/.exec(link.trim());
    if (!match) {
      return null;
    }

    return {
      guildId: match[1],
      channelId: match[2],
      messageId: match[3]
    };
  }

  async collectReactionPlayers(message) {
    const joinReaction = message.reactions.cache.find(entry => entry.emoji.name === JOIN_EMOJI);
    const players = [];

    if (joinReaction) {
      const users = await joinReaction.users.fetch().catch(() => null);
      if (users) {
        for (const [, user] of users) {
          if (user.bot) {
            continue;
          }

          const player = await this.buildPlayer(message.guild, user.id);
          if (player) {
            players.push(player);
          }
        }
      }

      return uniqueById(players);
    }

    for (const [, reaction] of message.reactions.cache) {
      const users = await reaction.users.fetch().catch(() => null);
      if (!users) {
        continue;
      }

      for (const [, user] of users) {
        if (user.bot) {
          continue;
        }

        const player = await this.buildPlayer(message.guild, user.id);
        if (player) {
          players.push(player);
        }
      }
    }

    return uniqueById(players);
  }

  addBotParticipants(state, count) {
    const usedNames = new Set(Array.from(state.participants.values()).map(player => player.name));
    const availableNames = shuffle(BOT_NAME_POOL.filter(name => !usedNames.has(name)));

    for (let index = 0; index < count; index += 1) {
      const baseName = availableNames[index] || `Always Tired Bot ${state.botCounter + 1}`;
      const name = usedNames.has(baseName) ? `${baseName} ${state.botCounter + 1}` : baseName;
      state.botCounter += 1;
      usedNames.add(name);

      const botId = `bot-${state.createdAt}-${state.botCounter}`;
      state.participants.set(botId, {
        id: botId,
        name,
        mention: name,
        isBot: true
      });
    }
  }

  buildLobbyEmbed(state) {
    const countdownText = state.automated
      ? '<t:' + Math.floor(state.startAt / 1000) + ':F>'
      : state.type === 'normal'
      ? `<t:${Math.floor(state.startAt / 1000)}:R>`
      : 'Waiting for the host to run `/startfight`.';

    const participants = Array.from(state.participants.values());
    const playerList = participants.length > 0
      ? participants.map(player => player.mention).join(', ').slice(0, 1024)
      : 'No one has joined yet.';

    return new EmbedBuilder()
      .setColor(state.started ? 0x8f6a3a : 0x4b2e1f)
      .setTitle('ME/CFS Warriors Fight Lobby')
      .setDescription(`React with ${JOIN_EMOJI} to join the fight.`)
      .addFields(
        { name: 'Mode', value: state.type === 'staff' ? 'Staff' : 'Normal', inline: true },
        { name: 'Host', value: state.hostMention, inline: true },
        {
          name: state.type === 'staff' ? 'Start' : 'Countdown',
          value: state.started ? 'The fight has started.' : countdownText,
          inline: true
        },
        { name: `Joined (${participants.length})`, value: playerList, inline: false }
      )
      .setImage(LOBBY_IMAGE_URL)
      .setFooter({ text: state.started ? 'Lobby locked' : 'Join before the fight starts' });
  }

  async sendCountdownReminder(state, label) {
    const channel = await this.fetchChannel(state.channelId);
    if (!channel || state.started || state.finished) {
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(0x8f6a3a)
      .setTitle('Fight Countdown')
      .setDescription(`${label}. ${Array.from(state.participants.values()).length} warriors are in the lobby.`)
      .addFields({
        name: 'Starts',
        value: `<t:${Math.floor(state.startAt / 1000)}:R>`,
        inline: true
      })
      .setImage(buildRandomSleepyImageUrl());

    await channel.send({ embeds: [embed] }).catch(() => null);
  }

  async updateLobbyMessage(state) {
    const channel = await this.fetchChannel(state.channelId);
    if (!channel) {
      return;
    }

    const message = await channel.messages.fetch(state.lobbyMessageId).catch(() => null);
    if (!message) {
      return;
    }

    await message.edit({ embeds: [this.buildLobbyEmbed(state)] }).catch(() => null);
  }

  async refreshLobbyParticipants(state) {
    const channel = await this.fetchChannel(state.channelId);
    if (!channel) {
      return;
    }

    const message = await channel.messages.fetch(state.lobbyMessageId).catch(() => null);
    if (!message) {
      return;
    }

    const reaction = message.reactions.cache.find(entry => entry.emoji.name === JOIN_EMOJI);
    if (!reaction) {
      await this.updateLobbyMessage(state);
      return;
    }

    const users = new Map();
    let after;
    try {
      for (;;) {
        const page = await reaction.users.fetch({limit: 100, after});
        for (const [id,user] of page) users.set(id,user);
        if (page.size < 100 || page.lastKey() === after) break;
        after = page.lastKey();
      }
    } catch (error) {
      console.error('Failed to refresh cup reactions', error);
      return;
    }

    const players = [];
    for (const [, user] of users) {
      if (user.bot) {
        continue;
      }

      const player = await this.buildPlayer(channel.guild, user.id);
      if (player) {
        players.push(player);
      }
    }

    const dedupedPlayers = uniqueById(players);
    state.participants = new Map(dedupedPlayers.map(player => [player.id, player]));
    await this.updateLobbyMessage(state);
  }

  async clearLobbyReactions(guild, state) {
    const channel = await this.fetchChannel(state.channelId);
    if (!channel) {
      return;
    }

    const message = await channel.messages.fetch(state.lobbyMessageId).catch(() => null);
    if (!message) {
      return;
    }

    const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
    const canManageMessages = me?.permissions.has(PermissionsBitField.Flags.ManageMessages);
    if (canManageMessages) {
      await message.reactions.removeAll().catch(() => null);
    }
  }

  async assignVespaRole(guild, vespaKillers) {
    if (!vespaKillers.length) {
      return;
    }

    const role = guild.roles.cache.get(VESPA_ROLE_ID)
      || await guild.roles.fetch(VESPA_ROLE_ID).catch(() => null);

    if (!role) {
      return;
    }

    const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (!me || !me.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
      return;
    }

    for (const stats of vespaKillers) {
      if (stats.isBot) {
        continue;
      }

      const member = await guild.members.fetch(stats.id).catch(() => null);
      if (member && !member.roles.cache.has(role.id)) {
        await member.roles.add(role).catch(() => null);
      }
    }
  }

  async fetchChannel(channelId) {
    return this.client.channels.fetch(channelId).catch(() => null);
  }

  async getPlayerAvatarUrl(guild, userId) {
    if (String(userId).startsWith('bot-')) {
      return null;
    }

    const member = await guild.members.fetch(userId).catch(() => null);
    if (member) {
      return member.displayAvatarURL({ extension: 'png', size: 256 });
    }

    const user = await this.client.users.fetch(userId).catch(() => null);
    return user ? user.displayAvatarURL({ extension: 'png', size: 256 }) : null;
  }

  async sendDripLogReceipt(payout) {
    if (!this.dripService?.logChannelId) {
      return;
    }

    const logChannel = await this.fetchChannel(this.dripService.logChannelId);
    if (!logChannel || !logChannel.isTextBased()) {
      return;
    }

    await logChannel.send({
      embeds: [this.dripService.buildLogEmbed(payout)]
    }).catch(() => null);
  }

  async sendDripLogError(state, error) {
    if (!this.dripService?.logChannelId) {
      return;
    }

    const logChannel = await this.fetchChannel(this.dripService.logChannelId);
    if (!logChannel || !logChannel.isTextBased()) {
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(0xb04a3a)
      .setTitle('DRIP Payout Error')
      .setDescription('A fight finished, but the DRIP payout flow failed before completion.')
      .addFields(
        {
          name: 'Guild',
          value: state.guildId,
          inline: true
        },
        {
          name: 'Channel',
          value: state.channelId,
          inline: true
        },
        {
          name: 'Reason',
          value: (error?.message || String(error)).slice(0, 1024),
          inline: false
        }
      );

    await logChannel.send({ embeds: [embed] }).catch(() => null);
  }
}

const CHANNEL = '1397927067739226182';
const ROLE = '972038170235531275';
const MINUTE = 60000;
const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function clock(ms) {
  const {year, month, day, hour, minute} = Object.fromEntries(
    eastern.formatToParts(ms).map(p => [p.type, p.value]));
  const date = [year, month, day].join('-');
  const dow = new Date(date).getUTCDay();
  return {date, dow, time: Number(hour)*60 + Number(minute)};
}

function nextFight(ms) {
  // Probe at 15:00 UTC, then correct for the offset on the target date.
  let probe = Date.parse(clock(ms).date) + 15*60*MINUTE;
  for (;; probe += 86400000) {
    const {dow, time} = clock(probe);
    const start = probe + (900-time)*MINUTE;
    if ([1,3,5].includes(dow) && start >= ms) return start;
  }
}

async function tick(service, db, now = Date.now()) {
  const {date, dow, time} = clock(now);
  const {rows:[row]} = await db.query('SELECT data FROM warriors_schedule WHERE id=1');
  const data = row.data;
  const save = () => db.query('UPDATE warriors_schedule SET data=$1 WHERE id=1', [JSON.stringify(data)]);
  const channel = await service.client.channels.fetch(CHANNEL);
  const guildId = channel.guildId;
  const board = service.leaderboardService;
  const ping = (message, extra = {}) => channel.send({
    content: '<@&'+ROLE+'> '+message, allowedMentions:{parse:[],roles:[ROLE]}, ...extra
  });
  const month = date.slice(0,7);
  const label = new Date(month+'-01').toLocaleString('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
  const standings = () => board.getMonthlyGlobalLeaderboard(guildId, month+'-01', 10);
  if (date > '2027-01-02' && [2,4,6].includes(dow) && time >= 900 && data.board !== date) {
    const rows = await standings();
    if (data.notice !== date) {
      await ping('☕ Time to check the **ME/CFS Warriors** leaderboard. Who’s on top this month?');
      data.notice = date;
      await save();
    }
    await channel.send({embeds:[board.buildGlobalLeaderboardEmbed(rows, 'Month: '+label)]});
    data.board = date;
    await save();
  }

  const last = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)), 0));
  const closing = date === last.toISOString().slice(0,10) && time >= 1200;
  const awardMonth = closing ? month : new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 0)).toISOString().slice(0,7);
  if (awardMonth >= '2027-01' && data.champion !== awardMonth && (closing || dow !== 0)) {
    const awardLabel = new Date(awardMonth+'-01').toLocaleString('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
    const [winner] = await board.getMonthlyGlobalLeaderboard(guildId, awardMonth+'-01', 1);
    if (winner) {
      const id = winner.user_id;
      await channel.send({
        content: '# 🏆 ME/CFS WARRIORS • '+awardLabel+' 🏆\n## 👑 <@'+id+'> takes the crown!\n'+
          '**'+winner.total_wins+' wins • '+winner.total_top3+' podiums • '+winner.total_kills+
          ' eliminations** across '+winner.total_games_played+' fights.\n\nRaise your cups for our champion and every warrior who showed up this month. ☕💙',
        allowedMentions:{parse:[],users:[id]}
      });
    }
    data.champion = awardMonth;
    await save();
  }

  // A claimed game may have paid out before a restart. Never replay it.
  if (data.running) {
    console.warn('Interrupted Warriors game, skipping replay', data.running);
    delete data.running;
    await save();
  }
  if (now < data.reopen) return;
  let state = service.activeFights.get(guildId);
  if (state && !state.automated) return;
  if (!data.start || now >= data.start + 60*MINUTE) {
    data.start = nextFight(now);
    data.warned = false;
    if (state) state.startAt = data.start;
    await save();
  }
  if (!state || state.lobbyMessageId !== data.message) {
    state = createFightState({guildId, channelId:CHANNEL, hostId:service.client.user.id,
      hostMention:'Always Tired Bot', type:'staff', lobbyMessageId:data.message});
    state.automated = true;
    state.startAt = data.start;
    if (data.message) {
      try { await channel.messages.fetch(data.message); }
      catch (error) {
        if (error.code !== 10008) throw error;
        delete data.message;
      }
    }
    if (!data.message) {
      if (!dow) return;
      const message = await ping('☕ **ME/CFS Warriors lobby is OPEN! HIT THE CUP** below to join.',
        {embeds:[service.buildLobbyEmbed(state)]});
      state.lobbyMessageId = data.message = message.id;
      await save();
    }
    const lobby = await channel.messages.fetch(data.message);
    await lobby.react(JOIN_EMOJI);
    service.activeFights.set(guildId,state);
    await service.refreshLobbyParticipants(state);
  }
  if (now < data.start) {
    if (!data.warned && now >= data.start - 5*MINUTE) {
      await ping('⚔️ ME/CFS Warriors starts <t:'+Math.floor(data.start/1000)+':R>! **HIT THE CUP** ☕ https://discord.com/channels/'+guildId+'/'+CHANNEL+'/'+data.message);
      data.warned = true;
      await save();
    }
    return;
  }
  data.running = data.message;
  delete data.message;
  delete data.start;
  data.reopen = now + 20*MINUTE;
  await save();
  try {
    await service.startFight(state);
    data.reopen = Date.now() + 20*MINUTE;
    if (!state.cancelled) {
      const podium = [...state.playerStats.values()].filter(p => !p.isBot)
        .sort((a,b) => (a.placement ?? Infinity)-(b.placement ?? Infinity) || b.kills-a.kills)
        .slice(0,3).map((p,i) => ['🥇','🥈','🥉'][i]+' <@'+p.id+'>');
      if (podium.length) await channel.send({content:'## ☕ ME/CFS Warriors • Top 3\n'+podium.join('\n'),
        allowedMentions:{parse:[]}});
    }
  } finally {
    if (service.activeFights.get(guildId) === state) service.activeFights.delete(guildId);
    delete data.running;
    data.reopen = Math.max(data.reopen, Date.now()+20*MINUTE);
    await save();
  }
}

function scheduleWarriors(service) {
  let initialized = false;
  async function poll() {
    const pool = service.leaderboardService.pool;
    if (!initialized) {
      await pool.query('CREATE TABLE IF NOT EXISTS warriors_schedule (id integer PRIMARY KEY, data jsonb NOT NULL)');
      await pool.query("INSERT INTO warriors_schedule VALUES (1, '{}') ON CONFLICT DO NOTHING");
      initialized = true;
      console.log('Warriors schedule ready • America/Toronto • 2027-01-02 15:00');
    }
    const {date,time} = clock(Date.now());
    if (date < '2027-01-02' || (date === '2027-01-02' && time < 900)) return;
    const db = await pool.connect();
    let locked = false;
    try {
      locked = (await db.query('SELECT pg_try_advisory_lock(1397927067) AS ok')).rows[0].ok;
      if (locked) await tick(service,db);
    } finally {
      try {
        if (locked) await db.query('SELECT pg_advisory_unlock(1397927067)');
      } catch (error) { db.release(error); throw error; }
      db.release();
    }
  }
  function run() {
    poll().catch(error => console.error('Warriors schedule failed',error))
      .finally(() => setTimeout(run, 10000-Date.now()%10000));
  }
  run();
}

module.exports = {
  FightService,
  JOIN_EMOJI
};
