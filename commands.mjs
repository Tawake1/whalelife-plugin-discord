/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { ApplicationCommandOptionType, ApplicationCommandType, InteractionResponseType,
  InteractionType, MessageFlags, PermissionFlagsBits, Routes } from 'discord.js';
import { notice } from './locale.mjs';
import { allowedChannel, snowflake } from './transport.mjs';

const subcommands = [
  ['status', '查看鲸鲸在当前位置的回应状态'],
  ['pause', '暂停鲸鲸在当前位置接收新的聊天消息'],
  ['resume', '恢复鲸鲸在当前位置接收新的聊天消息']
];
const definition = {
  name: 'whale', description: '管理 WhaleLife 在当前频道或讨论串的回应',
  type: ApplicationCommandType.ChatInput, contexts: [0], integration_types: [0],
  options: subcommands.map(([name, description]) => ({
    type: ApplicationCommandOptionType.Subcommand, name, description
  }))
};

export const voiceCommand = {
  name: '鲸鲸', description: '邀请鲸鲸加入或离开语音通话',
  type: ApplicationCommandType.ChatInput, contexts: [0], integration_types: [0],
  options: [
    {type: ApplicationCommandOptionType.Subcommand, name:'加入', description:'邀请鲸鲸加入你所在的指定语音房'},
    {type: ApplicationCommandOptionType.Subcommand, name:'离开', description:'结束鲸鲸在本服务器的通话'}
  ]
};

// Recognize the retired dev.7 subcommand only for removal during registration.
const gameOption={type:ApplicationCommandOptionType.Subcommand,name:'游戏',description:'通话好友可私下选择是否分享自己的公开游戏名'};

// Discord presents localized slash names, but dispatches canonical names to the bot.
const english = text => ({'en-US':notice(text,'en'),'en-GB':notice(text,'en')});
for (const command of [definition,voiceCommand]) {
  for (const item of [command,...command.options]) {
    item.description_localizations=english(item.description);
    if (command===voiceCommand) item.name_localizations=english(item.name);
  }
}

export async function registerCommand(rest, account, signal, command = definition, create = true, localizationFailed) {
  const voice=command===voiceCommand;
  const route = Routes.applicationCommands(account);
  const existing = (await rest.get(route, { signal, query:new URLSearchParams({with_localizations:'true'}) })).find(
    item => item.name === command.name && item.type === command.type);
  if (existing) {
    // Never remove a similarly named option from an unrelated command.
    const game=voice && existing.options?.find(o=>o.name===gameOption.name);
    const matches = existing.description === command.description &&
      (!game || (game.type===gameOption.type && game.description===gameOption.description && !game.options?.length)) &&
      existing.options?.length === command.options.length+Number(Boolean(game)) &&
      command.options.every(expected => existing.options.some(option =>
        option.type === expected.type && option.name === expected.name && !option.options?.length));
    if (!matches) {
      if (!create) return;
      throw Error('此 Bot 已有其他用途的 /' + command.name + ' 命令');
    }
    // Upgrade only our matching command. Keep other locales and never replace an
    // existing custom translation. Skip updates when calls are disabled.
    if (create && rest.patch && snowflake(existing.id)) {
      let changed=false;
      function translated(item,expected) {
        const patch={};
        for (const key of ['name_localizations','description_localizations']) {
          if (!expected[key]) continue;
          patch[key]={...expected[key],...item[key]};
          if (!item[key]?.['en-US'] || !item[key]?.['en-GB']) changed=true;
        }
        return patch;
      }
      const body=translated(existing,command);
      body.options=command.options.map(expected=>{
        const item=existing.options.find(o=>o.name===expected.name);
        return item ? {...item,...translated(item,expected)} : expected;
      });
      if (body.options.length!==existing.options.length) changed=true;
      if (changed) {
        try { await rest.patch(Routes.applicationCommand(account,existing.id),{body,signal}); }
        catch (error) {
          // A localized name may conflict with another command. Keep the existing ID usable.
          signal.throwIfAborted();
          if (!localizationFailed) throw error;
          localizationFailed(error);
        }
      }
    }
    return existing.id;
  }
  if (!create) return;
  const created = await rest.post(route, { body: command, signal });
  if (!snowflake(created.id)) throw Error('Discord 未确认命令注册');
  return created.id;
}

export async function handleCommand(event, { rest, commandId, voiceCommandId, calls, account, signal, serial, getConfig, channelManager, savePaused }) {
  const voice = event.data?.name === voiceCommand.name;
  const expectedId = voice ? voiceCommandId : commandId;
  if (!expectedId || event.type !== InteractionType.ApplicationCommand || event.application_id !== account ||
      event.data?.id !== expectedId || event.data.type !== ApplicationCommandType.ChatInput ||
      (!voice && event.data.name !== definition.name) || !snowflake(event.id) || !event.token) return;

  const ack = rest.post(Routes.interactionCallback(event.id, event.token), {
    auth: false, signal, body: { type: InteractionResponseType.DeferredChannelMessageWithSource,
      data: { flags: MessageFlags.Ephemeral } }
  }).then(() => true, () => false);

  async function execute() {
    if (!await ack) return;
    signal.throwIfAborted();
    if (voice) {
      const sender = event.member?.user?.id;
      if (!snowflake(event.guild_id) || !snowflake(sender) || sender !== getConfig().owner)
        return '只有配置中允许私信的用户可以控制服务器通话。';
      const option = event.data.options?.[0];
      if (event.data.options?.length !== 1 || option?.type !== ApplicationCommandOptionType.Subcommand ||
          !voiceCommand.options.some(item => item.name === option.name)) return '请选择 /鲸鲸 加入 或 /鲸鲸 离开。';
      if (!calls) return '请先在 WhaleLife 的「语音 → 频道通话」中设置语音频道。';
      const nickname = event.member.nick || event.member.user.global_name || event.member.user.username;
      return calls.serverControl({sender,messageId:event.id,senderProfile:{nickname}},event.guild_id,option.name);
    }
    const channel = event.channel_id;
    const config = getConfig();
    if (!snowflake(event.guild_id) || !snowflake(channel) || !await allowedChannel(config, event.guild_id, channel, channelManager))
      return '此位置未在 WhaleLife 的允许频道列表中。';
    const option = event.data.options?.[0];
    if (event.data.options?.length !== 1 || option.type !== ApplicationCommandOptionType.Subcommand ||
        !subcommands.some(([name]) => name === option.name)) return '请重新选择 /whale 子命令。';
    const key = account + ':' + channel;
    const paused = config.pausedRoutes.includes(key);
    if (option.name === 'status') return paused ? '鲸鲸已暂停回应当前位置的新消息。' : '鲸鲸会回应当前位置直接 @ 她或回复她的消息。';
    const permissions = event.member?.permissions;
    const required = PermissionFlagsBits.ManageChannels | PermissionFlagsBits.Administrator;
    if (!snowflake(event.member?.user?.id) || typeof permissions !== 'string' || !/^\d{1,24}$/.test(permissions) ||
        !(BigInt(permissions) & required)) return '需要当前位置的「管理频道」权限。';
    const pause = option.name === 'pause';
    if (paused !== pause) {
      const next = pause ? [...config.pausedRoutes, key] : config.pausedRoutes.filter(item => item !== key);
      try { await savePaused(next); }
      catch { return '保存失败，请重试或在 WhaleLife 控制台检查插件。'; }
    }
    return pause ? '已暂停当前位置的新消息。使用 /whale resume 恢复。' : '已恢复。直接 @鲸鲸 或回复她的消息即可聊天。';
  }
  // A leave command can cancel a connecting call without waiting for the voice handshake.
  const result = await (voice ? execute() : serial(execute));
  if (result) await rest.patch(Routes.webhookMessage(account, event.token), {
    auth: false, signal, body: { content: notice(result,getConfig().language), allowed_mentions: { parse: [] } }
  });
}
