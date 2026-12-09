/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { randomUUID } from 'node:crypto';
import { ChannelType, Events, PermissionFlagsBits } from 'discord.js';
import { hearAudio, synthesizeReply, VoiceNotice } from './voice.mjs';
import { callAliases, createCallContext, directlyAddressed } from './call-address.mjs';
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
  const aliases = callAliases(config.callAliases);
  function names() {
    const name = ctx.personas.list().find(p => p.id === config.persona)?.name?.trim();
    return name ? [name, ...aliases] : aliases;
  }
  const allowedGuests = callGuestIds(config.callGuest,config.owner);
  function rosterFor(channel) {
    const states = channel.guild.voiceStates.cache;
    const guests = allowedGuests.filter(id => id !== client.user.id && states.get(id)?.channelId === channel.id).sort();
    const speakers = new Set([config.owner,...guests]);
    const base = 'call:'+channel.guild.id+':'+channel.id+':'+config.owner;
    return {speakers,context:createCallContext(),peer:guests.length ? base+':guest:'+guests.join(':') : base};
  }
  function discardQueue(call) {
    for (const turn of call.queue.splice(0)) turn.controller.abort();
  }
  function end(call, reason) {
    if (!call || active !== call) return;
    active = undefined;
    call.roster?.context.clear();
    call.controller.abort();
    discardQueue(call);
    if (reason) inform(reason);
  }
  const onState = (before, after) => {
    const call = active;
    if (!call?.channel || call.channel.guild.id !== after.guild.id) return;
    const channel = call.channel;
    if (before.channelId !== channel.id && after.channelId !== channel.id) return;
    if (after.id === client.user.id && before.channelId === channel.id && after.channelId !== channel.id) {
      end(call,'鲸鲸已离开语音频道，通话已结束。');
      return;
    }
    if (roomMatches(channel,call.roster.speakers,client.user.id)) return;
    const next = rosterFor(channel);
    if (!roomMatches(channel,next.speakers,client.user.id)) {
      end(call,'频道成员已变动，通话已结束。');
      return;
    }
    const joined = [...next.speakers].some(id => !call.roster.speakers.has(id));
    call.roster.context.clear();
    call.roster = next;
    discardQueue(call);
    const turn = call.turn;
    if (turn && !(turn.delivering && call.driver.isPlaying() && (!joined || config.finishReplyOnJoin)))
      turn.controller.abort();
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

  async function processTurns(call) {
    if (call.turn) return;
    while (call.queue.length && active === call) {
      const turn = call.queue.shift();
      call.turn = turn;
      try {
        const {audio,error} = await turn.capture;
        turn.signal.throwIfAborted();
        if (error) throw error;
        if (!audio) continue;
        const model = config.voiceMode === 'direct' ? config.listeningModel : config.sttModel;
        const addressedOnly = config.callOnName && turn.roster.speakers.size > 1;
        const heard = await hearAudio(ctx,{mode:config.voiceMode,model,mime:'audio/wav',
          signal:turn.signal,loadAudio:()=>audio, addressedOnly});
        turn.signal.throwIfAborted();
        let text = '【语音通话】' + heard;
        if (addressedOnly) {
          const wakeNames = names();
          if (!wakeNames.length) throw new VoiceNotice('当前聊天人格缺少名字，请在「消息接收 → 群聊」填写通话昵称。');
          const speech = config.voiceMode === 'direct' ? heard.split('【听感】', 1)[0].trim() : heard;
          if (!directlyAddressed(speech, wakeNames)) {
            if (speech) turn.roster.context.remember(turn, speech);
            continue;
          }
          text = turn.roster.context.take(heard);
        }
        turn.messageId = randomUUID();
        const result = await receive({peer:turn.roster.peer,sender:turn.sender,messageId:turn.messageId,
          ...(turn.nickname && {senderProfile:{nickname:turn.nickname}}),text},{signal:turn.signal});
        if (result.status !== 'sent') throw Error('通话回复未完成');
      } catch (error) {
        if (!turn.signal.aborted) inform(error instanceof VoiceNotice ? error.message : '这句通话未完成，请再说一次。');
      } finally { call.turn = undefined; }
    }
  }

  function speak(call,id) {
    const roster = call.roster;
    if (active !== call || !roster.speakers.has(id) || !roomMatches(call.channel,roster.speakers,client.user.id)) return;
    if ((call.turn?.sender === id && call.turn.roster === roster) || call.queue.some(turn => turn.sender === id)) return;
    const member = call.channel.guild.members?.cache.get(id);
    const user = member?.user ?? client.users?.cache.get(id);
    const nickname = member?.nickname || user?.globalName || user?.username ||
      (id === call.callerId ? call.callerNickname : undefined);
    const controller = new AbortController();
    const signal = AbortSignal.any([call.signal,controller.signal]);
    // Start recording immediately. The worker consumes the recordings in speech-start order.
    const capture = (async () => {
      try { return {audio:await call.driver.capture(id,signal)}; }
      catch (error) { return {error}; }
    })();
    call.queue.push({sender:id,nickname,at:Date.now(),roster,controller,signal,capture});
    void processTurns(call);
  }

  async function start(input,group,serverRoom) {
    if (active) return serverRoom ? '通话正在连接或已接通。使用 /鲸鲸 离开 可结束。' : '通话正在连接或已接通。发「鲸鲸挂断」可结束。';
    const controller = new AbortController();
    const call = {controller,queue:[],signal:controller.signal,callerId:input.sender,callerNickname:input.senderProfile?.nickname};
    active = call;
    try {
      const channel = serverRoom ?? await client.channels.fetch(config.callChannel);
      call.signal.throwIfAborted();
      if (channel?.type !== ChannelType.GuildVoice || !channel.guild.available)
        throw new VoiceNotice('请在设置中填写可用的普通服务器语音频道 ID。');
      const roster = rosterFor(channel);
      if (group && !serverRoom && !allowedGuests.length)
        throw new VoiceNotice('请先在设置中填写至少一位好友的 Discord 用户 ID。');
      if (group && allowedGuests.includes(client.user.id)) throw new VoiceNotice('请从通话好友名单移除鲸鲸自己的 ID。');
      if (group && !serverRoom && roster.speakers.size === 1)
        throw new VoiceNotice('请和至少一位名单中的好友进入指定语音频道，再发「鲸鲸组队通话」。');
      if ((!group && roster.speakers.size > 1) || !roomMatches(channel,roster.speakers,client.user.id)) {
        if (serverRoom) throw new VoiceNotice('频道中有通话好友名单以外的成员，暂时无法接通。');
        throw new VoiceNotice(group ? '请确认你已在指定语音频道，频道内的其他人都在通话好友名单中。' : '请先独自进入设置中指定的语音频道，再发「鲸鲸通话」。');
      }
      if (!channel.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak]))
        throw new VoiceNotice('鲸鲸需要在该语音频道拥有查看频道、连接和说话权限。');
      call.channel = channel;
      call.roster = roster;
      const sdk = await driver();
      call.signal.throwIfAborted();
      call.driver = sdk.connectRoom(channel,'whalelife-'+client.user.id,call.signal,reason=>end(call,reason));
      await call.driver.ready();
      call.signal.throwIfAborted();
      if (!roomMatches(channel,call.roster.speakers,client.user.id)) throw new VoiceNotice('频道成员已变动，请重新发起通话。');
      call.driver.onSpeaker(id => { void speak(call,id); });
      const count = call.roster.speakers.size;
      if (serverRoom) return (count > 1 ? '组队通话已接通，共 '+count+' 人。' : '已接通，可以开始说话了。')+'使用 /鲸鲸 离开 可结束通话。';
      if (count > 1) return '组队通话已接通，共 '+count+' 人。发「鲸鲸挂断」可结束。';
      return '已接通，可以开始说话了。等鲸鲸答完再接着说，发「鲸鲸挂断」可结束。';
    } catch (error) {
      if (active !== call) return serverRoom ? '本次呼叫已结束。' : undefined;
      end(call);
      return error instanceof VoiceNotice ? error.message : '未能连接语音频道。请检查 Bot 的频道权限和语音 UDP 网络，再重新发起通话。';
    }
  }

  return {
    disconnect() { end(active,'语音通话已断开。'); },
    serverControl(input,guildId,action) {
      const room = client.guilds.cache.get(guildId)?.channels.cache.get(config.callChannel);
      if (!room || room.guild.id !== guildId) return '请在设置的语音房所属服务器使用这个命令。';
      if (action === '离开') return this.control(input,'鲸鲸挂断');
      if (room.guild.voiceStates.cache.get(input.sender)?.channelId !== room.id)
        return '请先进入 <#'+room.id+'>，然后再用 /鲸鲸 加入。';
      const solo = roomMatches(room,new Set([input.sender]),client.user.id);
      return this.control(input,solo ? '鲸鲸通话' : '鲸鲸组队通话',room);
    },
    async control(input, command, serverRoom) {
      if (recent.has(input.messageId)) return;
      recent.add(input.messageId);
      if (recent.size > 128) recent.delete(recent.values().next().value);
      if (command !== '鲸鲸挂断') return start(input,command === '鲸鲸组队通话',serverRoom);
      const connected = Boolean(active);
      end(active);
      return connected ? '已挂断。' : '当前没有进行中的语音通话。';
    },
    async send(message, outerSignal) {
      const call = active;
      const turn = call?.turn;
      if (!turn?.messageId || turn.roster !== call.roster || turn.roster.peer !== message.peer ||
          turn.messageId !== message.replyTo || !roomMatches(call.channel,call.roster.speakers,client.user.id))
        throw Error('通话成员已变动或通话已经结束');
      const deliverySignal = AbortSignal.any([turn.signal,outerSignal]);
      const audio = await synthesizeReply(ctx,config.ttsModel,config.ttsVoice,message.text,deliverySignal);
      deliverySignal.throwIfAborted();
      turn.delivering = true;
      try { await call.driver.play(audio.data,deliverySignal); }
      finally { turn.delivering = false; }
    }
  };
}
