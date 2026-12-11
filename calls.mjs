/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { randomUUID } from 'node:crypto';
import { ChannelType, Events, PermissionFlagsBits } from 'discord.js';
import { hearAudio, synthesizeReply, VoiceNotice } from './voice.mjs';
import { asksToStop, callAliases, createCallContext, directlyAddressed, isFollowUp } from './call-address.mjs';
import { voiceChannelIds } from './voice-channels.mjs';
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
  let lastSpeech;
  let commandNotice = '';
  let roomStatus = '尚未发起通话';
  function step(turn, message) {
    if (lastSpeech === turn.trace && !turn.signal.aborted && turn.trace.steps.at(-1) !== message)
      turn.trace.steps.push(message);
  }
  function failed(turn, error) {
    if (turn.trace.failed) return;
    turn.trace.failed = true;
    const reason = error instanceof VoiceNotice ? ' · ' + error.message : '';
    step(turn, '此步失败' + reason);
  }
  const recent = new Set();
  const inform = text => { if (!signal.aborted) void notify(text).catch(()=>{}); };
  const aliases = callAliases(config.callAliases);
  function names() {
    const name = ctx.personas.list().find(p => p.id === config.persona)?.name?.trim();
    return name ? [name, ...aliases] : aliases;
  }
  const roomIds = voiceChannelIds(config.callChannel);
  const allowedGuests = callGuestIds(config.callGuest,config.owner);
  function rosterFor(channel) {
    const states = channel.guild.voiceStates.cache;
    const guests = allowedGuests.filter(id => id !== client.user.id && states.get(id)?.channelId === channel.id).sort();
    const speakers = new Set([config.owner,...guests]);
    const base = 'call:'+channel.guild.id+':'+channel.id+':'+config.owner;
    return {speakers,probes:new Map(),capturing:new Set(),context:createCallContext(),peer:guests.length ? base+':guest:'+guests.join(':') : base};
  }
  function discardQueue(call) {
    for (const turn of call.queue.splice(0)) turn.controller.abort();
  }
  function end(call, reason) {
    if (!call || active !== call) return;
    active = undefined;
    commandNotice = '';
    roomStatus = reason || '通话已结束';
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
    for (const probe of call.roster.probes.values()) probe.controller.abort();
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
        const {heard,speech,error} = await (turn.probe ?? listen(call,turn));
        turn.signal.throwIfAborted();
        if (error) throw error;
        if (!heard) continue;
        let text = '【语音通话】' + heard;
        if (turn.addressedOnly) {
          const wakeNames = names();
          if (!wakeNames.length) throw new VoiceNotice('当前聊天人格缺少名字，请在「语音 → 通话互动」填写通话昵称。');
          const followUp = turn.invitation === turn.roster.invitation &&
            isFollowUp(speech, turn.invitation, turn.sender, turn.at);
          if (!directlyAddressed(speech, wakeNames) && !followUp) {
            step(turn, '未叫到名字，已跳过回复');
            if (speech) turn.roster.context.remember(turn, speech);
            continue;
          }
          turn.roster.invitation = undefined;
          text = turn.roster.context.take(heard);
        }
        turn.messageId = randomUUID();
        step(turn, '等待聊天模型回复');
        const result = await receive({peer:turn.roster.peer,sender:turn.sender,messageId:turn.messageId,
          ...(turn.nickname && {senderProfile:{nickname:turn.nickname}}),text},{signal:turn.signal});
        if (result.status !== 'sent') throw Error('通话回复未完成');
      } catch (error) {
        failed(turn,error);
        if (!turn.signal.aborted) inform(error instanceof VoiceNotice ? error.message : '这句通话未完成，请再说一次。');
      } finally { turn.signal.removeEventListener('abort',turn.onAbort); call.turn = undefined; }
    }
  }

  async function listen(call, turn, playback) {
    try {
      const {audio,error} = await turn.capture;
      turn.signal.throwIfAborted();
      if (error) throw error;
      if (!audio) { step(turn,'未收到有效音频，请再说一次'); return {}; }
      step(turn, config.voiceMode === 'direct' ? '原声直听' : '语音转写');
      const model = config.voiceMode === 'direct' ? config.listeningModel : config.sttModel;
      const heard = await hearAudio(ctx,{mode:config.voiceMode,model,mime:'audio/wav',
        signal:turn.signal,loadAudio:()=>audio,addressedOnly:Boolean(playback || turn.addressedOnly)});
      turn.signal.throwIfAborted();
      const speech = config.voiceMode === 'direct' ? heard.split('【听感】', 1)[0].trim() : heard;
      if (playback && asksToStop(speech, names())) {
        if (call.turn?.playback === playback && turn.roster === call.roster) playback.abort();
        step(turn, '已识别暂停指令');
        return {};
      }
      step(turn, '已听取发言');
      return {heard,speech};
    } catch (error) { return {error}; }
    finally { if (playback) turn.roster.probes.delete(turn.sender); }
  }

  function speak(call,id) {
    const roster = call.roster;
    if (active !== call || !roster.speakers.has(id) || !roomMatches(call.channel,roster.speakers,client.user.id)) return;
    const playback = call.turn?.playback;
    if (roster.capturing.has(id) || roster.probes.has(id)) return;
    const queued = call.queue.some(turn => turn.sender === id);
    const responding = call.turn?.sender === id && call.turn.roster === roster && !call.turn.played;
    if (!playback && (responding || queued)) return;
    const member = call.channel.guild.members?.cache.get(id);
    const user = member?.user ?? client.users?.cache.get(id);
    const nickname = member?.nickname || user?.globalName || user?.username ||
      (id === call.callerId ? call.callerNickname : undefined);
    const controller = new AbortController();
    const signal = AbortSignal.any([call.signal,controller.signal]);
    // Start recording immediately. The worker consumes the recordings in speech-start order.
    roster.capturing.add(id);
    const capture = (async () => {
      try { return {audio:await call.driver.capture(id,signal)}; }
      catch (error) { return {error}; }
      finally { roster.capturing.delete(id); }
    })();
    const turn = {sender:id,nickname,at:Date.now(),roster,controller,signal,capture,
      addressedOnly:config.callOnName && roster.speakers.size > 1, invitation:roster.invitation};
    turn.trace = {at:turn.at, room:call.channel.id, steps:['已收到发言']};
    lastSpeech = turn.trace;
    turn.onAbort = () => {
      if (lastSpeech === turn.trace) turn.trace.steps.push('处理已中止');
    };
    signal.addEventListener('abort', turn.onAbort, {once:true});
    if (playback) {
      // Recognize a possible stop without waiting behind the audio it needs to interrupt.
      roster.probes.set(id,turn);
      turn.probe = listen(call,turn,playback);
      if (queued) {
        // The pending chat keeps its place. Only check the newer utterance for a stop.
        void turn.probe.then(({error}) => {
          if (error) failed(turn,error);
          else step(turn, '播报中指令检查完毕');
          turn.signal.removeEventListener('abort',turn.onAbort);
          if (error && !signal.aborted) inform('没听清播报中的指令，请再说一次。');
        });
        return;
      }
    }
    call.queue.push(turn);
    void processTurns(call);
  }

  async function start(input,group,serverRoom) {
    if (active) return serverRoom ? '通话正在连接或已接通。使用 /鲸鲸 离开 可结束。' : '通话正在连接或已接通。发「鲸鲸挂断」可结束。';
    const controller = new AbortController();
    const call = {controller,guildId:serverRoom?.guild.id,queue:[],signal:controller.signal,callerId:input.sender,callerNickname:input.senderProfile?.nickname};
    active = call;
    commandNotice = '';
    lastSpeech = undefined;
    roomStatus = '正在连接语音房';
    try {
      let roomId = roomIds[0];
      if (!serverRoom && roomIds.length > 1) {
        const matches = [...client.guilds.cache.values()].map(guild => guild.voiceStates.cache.get(input.sender)?.channelId)
          .filter(id => roomIds.includes(id));
        if (matches.length !== 1)
          throw new VoiceNotice('请进入已设置的语音频道，再在同一服务器使用 /鲸鲸 加入。');
        roomId = matches[0];
      }
      const channel = serverRoom ?? await client.channels.fetch(roomId);
      call.signal.throwIfAborted();
      if (channel?.type !== ChannelType.GuildVoice || !channel.guild.available)
        throw new VoiceNotice('请在设置中填写可用的普通服务器语音频道 ID。');
      call.guildId = channel.guild.id;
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
      roomStatus = '已接通 · ' + (channel.name || channel.id);
      const count = call.roster.speakers.size;
      if (serverRoom) return (count > 1 ? '组队通话已接通，共 '+count+' 人。' : '已接通，可以开始说话了。')+'使用 /鲸鲸 离开 可结束通话。';
      if (count > 1) return '组队通话已接通，共 '+count+' 人。发「鲸鲸挂断」可结束。';
      return '已接通，可以开始说话了。等鲸鲸答完再接着说，发「鲸鲸挂断」可结束。';
    } catch (error) {
      if (active !== call) return serverRoom ? '本次呼叫已结束。' : undefined;
      end(call);
      roomStatus = error instanceof VoiceNotice ? error.message : '未能连接语音频道。请检查 Bot 的频道权限和语音 UDP 网络，再重新发起通话。';
      return roomStatus;
    }
  }

  return {
    diagnostics() { return {roomStatus: [roomStatus,commandNotice].filter(Boolean).join(' · '), lastSpeech}; },
    disconnect() { end(active,'语音通话已断开。'); },
    serverControl(input,guildId,action) {
      const guild = client.guilds.cache.get(guildId);
      const allowed = roomIds.filter(id => guild?.channels.cache.has(id));
      commandNotice = '';
      if (!allowed.length) {
        const message = '请在设置的语音房所属服务器使用这个命令。';
        if (active) commandNotice = message;
        else roomStatus = message;
        return message;
      }
      if (action === '离开') {
        if (active && active.guildId !== guildId) return '当前服务器没有进行中的语音通话。';
        return this.control(input,'鲸鲸挂断');
      }
      const roomId = guild.voiceStates.cache.get(input.sender)?.channelId;
      if (!allowed.includes(roomId)) {
        if (!active) roomStatus = '发起人尚未进入此服务器已设置的语音房。';
        return '请先进入 '+allowed.map(id => '<#'+id+'>').join(' 或 ')+'，然后再用 /鲸鲸 加入。';
      }
      const room = guild.channels.cache.get(roomId);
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
      step(turn, '回复已生成，正在合成语音');
      let audio;
      try { audio = await synthesizeReply(ctx,config.ttsModel,config.ttsVoice,message.text,deliverySignal); }
      catch (error) {
        if (!deliverySignal.aborted) turn.trace.failedStage = 'tts';
        failed(turn,error);
        throw error;
      }
      deliverySignal.throwIfAborted();
      turn.delivering = true;
      const playback = new AbortController();
      turn.playback = playback;
      try {
        step(turn, '正在播放');
        await call.driver.play(audio.data,AbortSignal.any([deliverySignal,playback.signal]));
        step(turn, playback.signal.aborted ? '播报已打断' : '播放完成');
        if (turn.addressedOnly && turn.roster === call.roster && !playback.signal.aborted)
          turn.roster.invitation = {sender:turn.sender,from:Date.now()};
      } catch (error) {
        deliverySignal.throwIfAborted();
        if (!playback.signal.aborted) { failed(turn,error); throw error; }
        step(turn, '播报已打断');
        // The listener intentionally ended delivery. Retrying would replay the stopped reply.
      } finally {
        turn.played = true;
        turn.delivering = false;
        turn.playback = undefined;
      }
    }
  };
}
