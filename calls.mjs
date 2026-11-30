/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { randomUUID } from 'node:crypto';
import { ChannelType, Events, PermissionFlagsBits } from 'discord.js';
import { hearAudio, synthesizeReply, VoiceNotice } from './voice.mjs';
import { snowflake } from './transport.mjs';

export function callGuestIds(value = '', owner) {
  if (typeof value !== 'string') throw new VoiceNotice('通话好友 ID 格式无效。');
  const ids = [...new Set(value.split(/[\s,，]+/).filter(Boolean))];
  if (ids.length > 4) throw new VoiceNotice('组队通话最多可填写 4 位好友，加上你共 5 人。');
  if (ids.includes(owner) || !ids.every(snowflake)) throw new VoiceNotice('请填写好友的 Discord 用户 ID，并移除你自己的 ID。');
  return ids;
}

const loadDriver = () => import('./call-driver.mjs');

// The voice-state cache includes occupants even when no GuildMember is cached.
function roomMatches(channel, speakers, bot) {
  const states = channel.guild.voiceStates.cache;
  for (const id of speakers)
    if (states.get(id)?.channelId !== channel.id) return false;
  for (const state of states.values())
    if (state.channelId === channel.id && state.id !== bot && !speakers.has(state.id)) return false;
  return true;
}

export function createCalls({ctx, client, config, signal, receive, notify, driver = loadDriver}) {
  let active;
  const recent = new Set();
  const inform = text => { if (!signal.aborted) void notify(text).catch(()=>{}); };
  function end(call, reason) {
    if (!call || active !== call) return;
    active = undefined;
    call.controller.abort();
    if (reason) inform(reason);
  }
  const onState = (before, after) => {
    const call = active;
    if (!call?.channel || call.channel.guild.id !== after.guild.id) return;
    if (!roomMatches(call.channel,call.speakers,client.user.id) ||
        (after.id === client.user.id && before.channelId === call.channel.id && after.channelId !== before.channelId))
      end(call,'频道成员已变动，通话已结束。');
  };
  const guildLost = guild => {
    if (active?.channel?.guild.id === guild.id) end(active,'服务器连接中断，通话已结束。');
  };
  const channelLost = channel => {
    if (active?.channel?.id === channel.id) end(active,'语音频道已关闭，通话已结束。');
  };
  client.on(Events.GuildUnavailable,guildLost);
  client.on(Events.GuildDelete,guildLost);
  client.on(Events.ChannelDelete,channelLost);
  client.on(Events.VoiceStateUpdate,onState);
  signal.addEventListener('abort',() => {
    client.off(Events.VoiceStateUpdate,onState);
    client.off(Events.GuildUnavailable,guildLost);
    client.off(Events.GuildDelete,guildLost);
    client.off(Events.ChannelDelete,channelLost);
    end(active);
  },{once:true});

  function speak(call,id) {
    if (active !== call || !call.speakers.has(id) || call.pending.has(id) ||
        !roomMatches(call.channel,call.speakers,client.user.id)) return;
    // Subscribe at speech start, even when the other person's turn is still playing.
    // One outstanding utterance per speaker bounds memory and preserves solo-call pacing.
    call.pending.add(id);
    const member = call.channel.guild.members?.cache.get(id);
    const user = member?.user ?? client.users?.cache.get(id);
    const nickname = member?.nickname || user?.globalName || user?.username ||
      (id === call.callerId ? call.callerNickname : undefined);
    const capture = (async () => {
      try { return {audio:await call.driver.capture(id)}; }
      catch (error) { return {error}; }
    })();
    call.tail = call.tail.then(async () => {
      const {audio,error} = await capture;
      call.signal.throwIfAborted();
      if (error) throw error;
      if (!audio) return;
      const model = config.voiceMode === 'direct' ? config.listeningModel : config.sttModel;
      const heard = await hearAudio(ctx,{mode:config.voiceMode,model,mime:'audio/wav',
        signal:call.signal,loadAudio:()=>audio});
      call.signal.throwIfAborted();
      const messageId = randomUUID();
      call.messageId = messageId;
      const result = await receive({peer:call.peer,sender:id,messageId,
        ...(nickname && {senderProfile:{nickname}}),text:'【语音通话】'+heard},{signal:call.signal});
      if (result.status !== 'sent') throw Error('通话回复未完成');
    }).catch(error => {
      if (!call.signal.aborted) inform(error instanceof VoiceNotice ? error.message : '这句通话未完成，请再说一次。');
    }).finally(() => { call.messageId = undefined; call.pending.delete(id); });
  }

  async function start(input,group) {
    if (active) return '通话正在连接或已接通。发「鲸鲸挂断」可结束。';
    const speakers = new Set([config.owner]);
    const controller = new AbortController();
    const call = {controller,speakers,pending:new Set(),tail:Promise.resolve(),signal:controller.signal,callerId:input.sender,callerNickname:input.senderProfile?.nickname};
    active = call;
    try {
      const channel = await client.channels.fetch(config.callChannel);
      call.signal.throwIfAborted();
      if (channel?.type !== ChannelType.GuildVoice || !channel.guild.available)
        throw new VoiceNotice('请在设置中填写可用的普通服务器语音频道 ID。');
      const guests = [];
      if (group) {
        const allowed = callGuestIds(config.callGuest,config.owner);
        if (!allowed.length) throw new VoiceNotice('请先在设置中填写至少一位好友的 Discord 用户 ID。');
        if (allowed.includes(client.user.id)) throw new VoiceNotice('请从通话好友名单移除鲸鲸自己的 ID。');
        for (const id of allowed) {
          if (channel.guild.voiceStates.cache.get(id)?.channelId === channel.id) guests.push(id);
        }
        if (!guests.length) throw new VoiceNotice('请和至少一位名单中的好友进入指定语音频道，再发「鲸鲸组队通话」。');
        for (const id of guests) speakers.add(id);
      }
      if (!roomMatches(channel,speakers,client.user.id))
        throw new VoiceNotice(group ? '请确认你已在指定语音频道，频道内的其他人都在通话好友名单中。' : '请先独自进入设置中指定的语音频道，再发「鲸鲸通话」。');
      if (!channel.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak]))
        throw new VoiceNotice('鲸鲸需要在该语音频道拥有查看频道、连接和说话权限。');
      call.channel = channel;
      call.peer = 'call:'+channel.guild.id+':'+channel.id+':'+config.owner;
      if (group) call.peer += ':guest:'+guests.sort().join(':');
      const sdk = await driver();
      call.signal.throwIfAborted();
      call.driver = sdk.connectRoom(channel,'whalelife-'+client.user.id,call.signal,reason=>end(call,reason));
      await call.driver.ready();
      call.signal.throwIfAborted();
      if (!roomMatches(channel,speakers,client.user.id)) throw new VoiceNotice('频道成员已变动，请重新发起通话。');
      call.driver.onSpeaker(id => { void speak(call,id); });
      if (group) return '组队通话已接通，共 '+speakers.size+' 人。发「鲸鲸挂断」可结束。';
      return '已接通，可以开始说话了。等鲸鲸答完再接着说，发「鲸鲸挂断」可结束。';
    } catch (error) {
      if (active !== call) return;
      end(call);
      return error instanceof VoiceNotice ? error.message : '未能连接语音频道。请检查 Bot 的频道权限和语音 UDP 网络，再发「鲸鲸通话」。';
    }
  }

  return {
    disconnect() { end(active,'语音通话已断开。'); },
    async control(input, command) {
      if (recent.has(input.messageId)) return;
      recent.add(input.messageId);
      if (recent.size > 128) recent.delete(recent.values().next().value);
      if (command !== '鲸鲸挂断') return start(input,command === '鲸鲸组队通话');
      const connected = Boolean(active);
      end(active);
      return connected ? '已挂断。' : '当前没有进行中的语音通话。';
    },
    async send(message, outerSignal) {
      const call = active;
      if (!call?.messageId || call.peer !== message.peer || call.messageId !== message.replyTo ||
          !roomMatches(call.channel,call.speakers,client.user.id)) throw Error('通话已经结束');
      const deliverySignal = AbortSignal.any([call.signal,outerSignal]);
      const audio = await synthesizeReply(ctx,config.ttsModel,config.ttsVoice,message.text,deliverySignal);
      deliverySignal.throwIfAborted();
      await call.driver.play(audio.data,deliverySignal);
    }
  };
}
