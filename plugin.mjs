/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { callTools, supportsCallTools } from './call-tools.mjs';
import { connectAutonomy } from './autonomy.mjs';
import { ownerActivity } from './presence.mjs';
import { createSocial, socialDefaults, stickerGuide, validateSocial } from './social.mjs';
import { guildEmojis, emojiReference } from './guild-emoji.mjs';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { ChannelType, Events, PermissionFlagsBits } from 'discord.js';
import { allowedChannel, deliver, incoming, resolveReply, snowflake, typingIndicators } from './transport.mjs';
import { registerCommand, handleCommand, voiceCommand } from './commands.mjs';
import { attachmentHint, describePictures, hostImageLimitMiB, imageAttachments, effectiveImageLimit, imageNote, messagePictures, maxImageLimitMiB, validImageLimit } from './images.mjs';
import { expiredImage, scheduleReceiptCleanup } from './receipts.mjs';
import { incomingTurns, defaultQuietMs, minQuietMs, maxQuietMs } from './incoming-turns.mjs';
import { closeVoiceDispatchers, acceptsVoice, listeningConnection, synthesisConnection, synthesizeReply, speechConnection, readVoice, VoiceNotice } from './voice.mjs';
import { voiceChannelIds } from './voice-channels.mjs';
import { callAliases } from './call-address.mjs';
import { callGuestIds, createCalls } from './calls.mjs';
import { bubbleDefaults, validateBubbles } from './bubbles.mjs';
import { validateDialogue } from './call-dialogue.mjs';
import { setupPage } from './settings.mjs';
import { notice } from './locale.mjs';
import { createGuestProfiles, guestNotes } from './settings-guests.mjs';
import { liveSetting } from './settings-theme.mjs';

// The settings picker uses gateway metadata only. Never fetch messages or join a thread.
export function channelChoices(client) {
  const rows = [];
  const {GuildText, GuildAnnouncement, GuildVoice, AnnouncementThread, PublicThread, PrivateThread} = ChannelType;
  for (const [id,channel] of client.channels.cache) {
    const {type,guild} = channel;
    if (!guild?.available || !snowflake(id) || !snowflake(guild.id) || !channel.name) continue;
    const thread = [AnnouncementThread,PublicThread,PrivateThread].includes(type);
    if (!thread && ![GuildText,GuildAnnouncement,GuildVoice].includes(type)) continue;
    if (thread && (channel.archived || (type === PrivateThread && !channel.joined))) continue;
    const permissions = channel.permissionsFor?.(client.user);
    if (!permissions?.has(PermissionFlagsBits.ViewChannel)) continue;
    const voice = type === GuildVoice;
    const flags = PermissionFlagsBits;
    const checks = voice ? {连接:flags.Connect,说话:flags.Speak} :
      {发送消息:thread ? flags.SendMessagesInThreads : flags.SendMessages,读取历史:flags.ReadMessageHistory};
    const access = {查看频道:true};
    for (const [name,flag] of Object.entries(checks)) access[name] = permissions.has(flag);
    rows.push({id,serverId:guild.id,server:guild.name,name:channel.name,
      kind:voice ? 'voice' : thread ? 'thread' : 'text',
      ...(thread && snowflake(channel.parentId) ? {parentId:channel.parentId} : {}),
      permissions:access,allowed:voice ? access.连接 && access.说话 : access.发送消息});
  }
  return rows;
}

const defaults = { language:'zh-CN', social:socialDefaults, callTopicSeconds:0, stickers:true, lookupReplies:true, quoteImages:false, callPauseMs:2400, callInterrupt:'explicit', callJudge:'', callVolume:100, callNoiseFilter:'balanced', callEarlyStt:false, channelWaitMs:0, customEmojis:true, typing:true, reactions:true, bubbles:bubbleDefaults, enabled: false, callChannel:'', callGuest:'', callOnName:false, callAliases:'', finishReplyOnJoin:false, ttsModel:'', ttsVoice:'', voiceMode:'stt', listeningModel:'', sttModel:'', dmDebounce:true, dmQuietMs:defaultQuietMs, channelMerge:true, token: '', owner: '', channels: [], pausedRoutes: [], inheritThreads: false, replyIntent: false, imageReasoning: 'auto', imageTimeout: 120, imageModel: '', imageMode: 'auto', imageLimitsMiB: {}, persona: 'whale', revision: '' };

export function validate(config) {
  if (typeof config.enabled !== 'boolean' || typeof config.persona !== 'string' || !config.persona.trim() ||
      typeof config.token !== 'string' || config.token.length > 512 || /\s/.test(config.token) ||
      (config.owner !== '' && !snowflake(config.owner)) || !Array.isArray(config.channels) ||
      config.channels.length > 256 || !config.channels.every(snowflake)) throw Error('请检查人格、用户 ID 和频道 ID。');
  if (config.pausedRoutes !== undefined && (!Array.isArray(config.pausedRoutes) ||
      !config.pausedRoutes.every(key => typeof key === 'string' && /^[1-9]\d{16,19}:[1-9]\d{16,19}$/.test(key))))
    throw Error('频道暂停记录无效。');
  validateBubbles(config.bubbles);
  validateDialogue(config);
  validateSocial(config);
  callAliases(config.callAliases);
  callGuestIds(config.callGuest,config.owner);
  if (voiceChannelIds(config.callChannel).length) {
    if (!config.owner) throw Error('请在「消息接收 → 私聊」填写允许私信的用户 ID，作为通话发起人。');
    if (config.voiceMode === 'direct' ? !config.listeningModel : !config.sttModel)
      throw Error(config.voiceMode === 'direct' ? '请在「语音 → 听与说」选择原声直听模型。' : '请在「语音 → 听与说」选择语音转写模型。');
    if (!config.ttsModel) throw Error('请在「语音 → 听与说」选择语音回复模型（TTS）。');
  }
  for (const value of [config.ttsModel, config.ttsVoice])
    if (value !== undefined && (typeof value !== 'string' || value.length > 256 || /[\x00-\x1f]/.test(value))) throw Error('请检查语音合成模型和音色。');
  if (config.callVolume !== undefined && (!Number.isInteger(config.callVolume) || config.callVolume < 10 || config.callVolume > 200))
    throw Error('通话音量请填写 10 到 200 之间的整数。');
  if (!['off','balanced','strong'].includes(config.callNoiseFilter ?? 'balanced'))
    throw Error('请选择有效的环境噪声过滤强度。');
  if (!['stt','direct'].includes(config.voiceMode ?? 'stt')) throw Error('请选择有效的语音输入方式。');
  if (typeof (config.listeningModel ?? '') !== 'string' || config.listeningModel?.length > 200) throw Error('直听模型 ID 无效。');
  if (config.voiceMode === 'direct' && !config.listeningModel) throw Error('启用直听前请先选择支持音频输入的模型。');
  if (typeof (config.sttModel ?? '') !== 'string' || config.sttModel?.length > 200) throw Error('语音识别模型 ID 无效。');
  if (config.imageMode !== undefined && !['auto','describe','off'].includes(config.imageMode))
    throw Error('请选择有效的图片处理方式。');
  if (config.imageMode === 'describe' && !config.imageModel) throw Error('始终转述需要先选择图片识别模型。');
  if (config.imageModel !== undefined && (typeof config.imageModel !== 'string' || config.imageModel.length > 200))
    throw Error('图片识别模型 ID 无效。');
  if (config.imageLimitsMiB !== undefined && (!config.imageLimitsMiB || typeof config.imageLimitsMiB !== 'object' ||
      Array.isArray(config.imageLimitsMiB) || !Object.values(config.imageLimitsMiB).every(validImageLimit)))
    throw Error('单图上限可设置为 0.1 至 ' + maxImageLimitMiB + ' MiB，最多一位小数。');
  if (config.imageTimeout !== undefined && (!Number.isInteger(config.imageTimeout) || config.imageTimeout < 30 || config.imageTimeout > 300))
    throw Error('识图超时可设置为 30 至 300 秒。');
  if (config.imageReasoning !== undefined && !['auto','none','model'].includes(config.imageReasoning))
    throw Error('请选择有效的识图思考模式。');
  if (!Number.isInteger(config.dmQuietMs ?? defaultQuietMs) || (config.dmQuietMs ?? defaultQuietMs) < minQuietMs || (config.dmQuietMs ?? defaultQuietMs) > maxQuietMs)
    throw Error('私信等待时间须为 ' + minQuietMs + ' 至 ' + maxQuietMs + ' 之间的整数毫秒。');
  if (!Number.isInteger(config.channelWaitMs ?? 0) || config.channelWaitMs < 0 || config.channelWaitMs > maxQuietMs)
    throw Error('频道等待时间须为 0 至 '+maxQuietMs+' 之间的整数毫秒。');
  for (const flag of ['stickers','lookupReplies','quoteImages','customEmojis','typing','reactions','inheritThreads','replyIntent','dmDebounce','channelMerge','finishReplyOnJoin','callOnName','callEarlyStt'])
    if (config[flag] !== undefined && typeof config[flag] !== 'boolean') throw Error('频道设置无效。');
  if (config.enabled && (!config.token || !(config.owner || config.channels.length)))
    throw Error('连接前请填写 Bot Token，以及至少一个私信用户或频道 ID。');
  return config;
}

const loginRetrySeconds = [5, 15, 45];

function connectionCode(error) {
  for (const value of [error?.code, error?.cause?.code]) {
    if (Number.isFinite(value) || (typeof value === 'string' && value.trim())) return String(value).slice(0, 128);
  }
  return '';
}

export function configFromSaved(saved) {
  const fresh = Object.keys(saved).length === 0 || saved.setupPending === true;
  const legacyMode = saved.imageModel ? 'describe' : 'off';
  const config = { ...defaults, autoImageLimits:false, imageMode:fresh ? 'auto' : legacyMode, ...saved };
  delete config.setupPending;
  config.callEarlyStt = saved.callEarlyStt===true;
  config.language = saved.language === 'en' ? 'en' : 'zh-CN';
  if (fresh) {
    config.callPauseMs = saved.callPauseMs ?? 1600;
    config.bubbles = { ...bubbleDefaults, scope:'dm', rule:'line', minMs:800, maxMs:1600 };
    config.autoImageLimits = true;
  }
  // Only fresh installs get an independent group default. Keep groupListening
  // absent on older profiles so their shared naturalListening flag still applies.
  config.social = { ...socialDefaults, stickers:fresh, feedback:fresh,
    ...(fresh && {naturalListening:true,groupListening:true}), ...saved.social };
  if (!config.social.activity) config.social.groupActivity=false;
  if (!config.social.naturalListening && (config.callOnName || config.social.groupListening!==true))
    config.social.callGestures=false;
  // Old connection-local timers never grant permission to a different plugin.
  // dev.7 required an individual confirmation. Never convert that to automatic access.
  delete config.social.guestGames;
  delete config.social.dm;
  delete config.social.presence;
  return config;
}

// Use the same local compatibility checks as Save. Never return a connection
// (which can contain credentials) or contact the speech provider here.
export function voiceSuggestions(ctx, config, speech, synthesis) {
  const only = (items, check) => {
    const valid = items.filter(m => {
      try { check(ctx,m.id); return true; } catch { return false; }
    });
    return valid.length === 1 ? valid[0].id : '';
  };
  return {
    sttModel:config.sttModel ? '' : only(speech,speechConnection),
    ttsModel:config.ttsModel ? '' : only(synthesis,synthesisConnection)
  };
}

export async function startPlugin(ctx, makeClient, downloadImage = fetch, callDriver) {
  const saved = await ctx.config.read();
  let firstRun = !Object.keys(saved).length || saved.setupPending === true;
  let config = configFromSaved(saved);
  let status = '未连接';
  let active;
  let retryTimer;
  const online=()=>Boolean(active?.online && active.handle && !ctx.signal.aborted);
  const profiles = createGuestProfiles(ctx,()=>config,()=>online() ? active.client : null);
  const autonomy=connectAutonomy(ctx,()=>online() ? active : undefined,()=>config);
  // Optional host reference. No new tool permissions or extra model request.
  ctx.sessions?.registerContextProvider?.(({channel, text, sessionId}) => {
    if (channel !== 'discord' || !active) return;
    let eligible = false, list = '', stickerList = '', outcome = '';
    for (const [input, route] of active.references) {
      if (input.text !== text || (route.sessionId && route.sessionId !== sessionId)) continue;
      if (route.reference) {
        if (sessionId && route.sessionId===sessionId) return route.reference();
        continue;
      }
      eligible = true;
      if (route.sessionId === sessionId && sessionId) {
        stickerList=stickerGuide(active.social.stickers(route.guild));
        route.result ??= active.social.takeResult(input.peer,sessionId);
        if (route.result) outcome='【Discord 上次操作结果】'+route.result+'。';
      }
      // A matching session is required even if identical text came from two servers.
      if (route.guild && sessionId && route.sessionId === sessionId && config.customEmojis) {
        list = emojiReference(guildEmojis(active.client.guilds?.cache.get(route.guild)),text);
        break;
      }
    }
    if (!eligible || !config.reactions) return outcome + list + stickerList;
    return outcome + stickerList + list + 'Discord 支持给本轮来信点表情。合适时可以只回一个标准 Emoji' +
      (list ? ' 或本服务器提供的 :名称:' : '') + '，也可以把一个表情单独放在首行、从第二行开始写正文。普通回复直接写正文即可。';
  });
  let lastError = '';
  function reportError(label, error, fallback = '') {
    const code = connectionCode(error) || fallback || '未提供';
    lastError = label + ' · 错误码 ' + code;
    if (code==='4014' || code==='DisallowedIntents')
      lastError+='。请在 Discord Developer Portal → Bot 核对已请求的权限'+
        (config.social.activity || config.social.publicGuestGames ? ' Presence Intent' : '')+(config.replyIntent ? ' Message Content Intent' : '')+'，或关闭相应选项。';
    ctx.logger.warn(label, {code});
  }
  let tail = Promise.resolve();
  const serial = fn => {
    const next = tail.then(() => { ctx.signal.throwIfAborted(); return fn(); });
    tail = next.catch(() => {});
    return next;
  };

  async function stop() {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const old = active;
    active = undefined;
    autonomy.reset();
    if (!old) return;
    old.controller.abort();
    try { old.handle?.dispose(); }
    finally { await old.client.destroy(); }
  }

  async function restart(attempt = 0) {
    await stop();
    ctx.signal.throwIfAborted();
    connect(attempt);
  }

  function connect(attempt = 0) {
    if (!config.enabled) { status = '连接已关闭'; return; }
    const client = makeClient(config);
    const run = { client, online:false, controller: new AbortController(), account: '', handle: null, deliveries: [], references:new Map() };
    active = run;
    let activeImages = 0;
    const nativeQuestions = new Map();
    const spokenInputs = new Set();
    const signal = AbortSignal.any([ctx.signal, run.controller.signal]);
    const indicate = typingIndicators(client.rest,signal);
    run.turns = incomingTurns(() => run.handle, signal, () => {
      if (!signal.aborted) ctx.logger.warn('Discord 来信处理未完成');
    });
    const current = config;
    const social = run.social = createSocial({ctx,run,signal,config:()=>config,online});
    if (current.social.activity) run.activity=ownerActivity(client,current);
    const privateInputs=new Map();
    const calls = voiceChannelIds(current.callChannel).length > 0 && createCalls({ctx,client,config:current,signal,driver:callDriver,
      onControl:autonomy.invitations.clear,
      prepareTools:callTools({ctx,client,signal,config:()=>config,sessionFor:async peer=>(await run.handle.context(peer)).id}),
      interaction:()=>config, volume:()=>config.callVolume, noiseFilter:()=>config.callNoiseFilter,
      bridge:social.bridge,activity:run.activity,considerMembers:social.considerMembers,considerListening:social.considerListening,
      receive:async(input,options,picture,previous,reference)=>{
        if (run.handle.supportsSenderProfile !== true) delete input.senderProfile;
        try {
          const original=input.text;
          if (picture) await attachCallPicture(input,picture,options.signal);
          const context=reference && ctx.sessions?.registerContextProvider
            ? await run.handle.context(input.peer) : undefined;
          options.signal.throwIfAborted();
          if (picture?.attached && (!picture.valid() || picture.controller.signal.aborted)) {
            delete input.images;
            nativeQuestions.delete(input.messageId);
            input.text=original;
            picture.attached=false;
            picture.note='';
          }
          if (previous && previous.length+input.text.length<16000) input.text=previous+'\n'+input.text;
          if (context) run.references.set(input,{reference,sessionId:context.id});
          return await run.handle.receive(input,options);
        } finally {
          run.references.delete(input);
          nativeQuestions.delete(input.messageId);
        }
      },
      notify:text=>deliver(client.rest,{account:run.account,peer:'dm:'+current.owner,text:notice(text,config.language),deliveryId:randomUUID()},
        current,run.account,signal,client.channels)});
    if (calls) run.calls = calls;
    async function attachCallPicture(input,picture,turnSignal) {
      const {data,controller}=picture;
      const allowed=()=>!turnSignal.aborted && !controller.signal.aborted && picture.valid() &&
        !config.pausedRoutes.includes(run.account+':'+data.channel_id);
      if (!allowed() || current.imageMode==='off' || activeImages>=3) return;
      const direct=current.imageMode==='auto' && run.handle.supportsImageInput===true;
      if (!direct && !current.imageModel) return;
      const taskSignal=AbortSignal.any([turnSignal,controller.signal]);
      if (!picture.files) {
        let view;
        try { view=await social.wantsPicture(input.peer,input.text,data.content,taskSignal,allowed); }
        catch { return; }
        if (!view || !allowed() || activeImages>=3 || Date.now()-picture.at>60000) return;
      }
      activeImages++;
      try {
        const images=picture.files?.images ?? imageAttachments(data);
        const question=picture.files ? input.text+'\n【获准查看的频道图片，仅作参考】' :
          input.text+'\n【通话中这位发言人发来的图片】'+data.content.slice(0,320);
        const checkAccess=()=>{
          if (!allowed()) controller.abort();
          taskSignal.throwIfAborted();
        };
        const result=await imageNote({ctx,account:run.account,channel:data.channel_id,checkAccess,
          input:{text:question,messageId:data.id},images,attachments:picture.files?.attachments ?? data.attachments,temporary:Boolean(picture.files),
          onPrepared:routes=>recordImages(input.messageId,routes),model:current.imageModel,direct,
          limitMiB:direct && !current.imageModel ? hostImageLimitMiB : effectiveImageLimit(config,ctx.models,current.imageModel),
          reasoning:current.imageReasoning,timeoutSeconds:current.imageTimeout,signal:taskSignal,download:downloadImage});
        if (!allowed()) return;
        picture.attached=true;
        // Once accepted, keep edit/delete cancellation but don't expire mid-reply.
        clearTimeout(picture.timer);
        if (result.native) {
          input.images=result.native.map(p=>p.image);
          if (current.imageModel) nativeQuestions.set(input.messageId,{numbers:result.native.map(p=>p.number),question,checkAccess});
        }
        if (picture.files) picture.note=result.note;
        else input.text=(question+'\n'+(result.note || '')).slice(0,16000);
      } catch { if (allowed()) input.text+='\n【通话图片暂时无法读取】'; }
      finally { activeImages--; }
    }
    function recordImages(messageId, routes) {
      run.imageReport = {messageId, ...routes};
    }
    status = attempt ? '正在重试登录（' + attempt + '/' + loginRetrySeconds.length + '）' : '正在连接';
    function failedOriginals(messageId, reason) {
      const report = run.imageReport;
      if (report?.messageId !== messageId || !report.original.length) return;
      for (const n of report.original) report.reasons[n] = reason;
      report.skipped = [...report.skipped, ...report.original].sort((a,b) => a-b);
      report.original = [];
    }
    const gateway = (connected,label) => {
      if (signal.aborted) return;
      if (!connected && run.online) social.disconnect();
      run.online=connected;
      status=label;
      autonomy.refresh();
    };
    const connectionFailed = (label, error, disconnected=false) => {
      if (signal.aborted) return;
      run.lastCode = connectionCode(error) || run.lastCode;
      reportError(label, error, run.lastCode);
      // A nonfatal SDK error does not close a working gateway session.
      if (disconnected || !run.online) gateway(false,label);
    };
    client.on(Events.Error, error => connectionFailed('Discord 连接异常', error));
    client.on(Events.ShardError, error => connectionFailed('Discord 网关连接异常', error));
    client.on(Events.ShardReconnecting, () => { autonomy.invitations.clear(); if (calls) calls.disconnect(); gateway(false,'正在重连'); });
    client.on(Events.ShardResume, () => gateway(true,'已连接'));
    client.on(Events.ShardDisconnect, event => { autonomy.invitations.clear(); if (calls) calls.disconnect(); connectionFailed('Discord 网关连接已断开',event,true); });
    async function dispatch(packet) {
      if (signal.aborted) return;
      run.activity?.observe(packet);
      if (calls) calls.games?.observe(packet);
      if (packet.t === 'READY') {
        const user = packet.d.user;
        if (!user?.bot || !snowflake(user.id)) throw Error('无效的 Bot 身份');
        if (run.handle && run.account !== user.id) throw Error('连接账号发生变化');
        if (!run.handle) {
          run.handle = ctx.channels.register({
            id: 'discord', name: 'Discord', account: user.id, persona: current.persona, permission: 'off',
            ...(current.imageMode === 'auto' && current.imageModel && {
              async describeImages({messageId, images}, options) {
                const context = nativeQuestions.get(messageId);
                if (!context || context.numbers.length !== images.length) throw Error('原图上下文已失效，请重发。');
                if (activeImages >= 3) {
                  failedOriginals(messageId, '辅助识图正忙，请稍后重发。');
                  throw Error('辅助识图正忙，请稍后重发。');
                }
                activeImages++;
                try {
                  const answer = await describePictures(ctx, {
                    model:current.imageModel, reasoning:current.imageReasoning, timeoutSeconds:current.imageTimeout,
                    checkAccess:context.checkAccess,signal:AbortSignal.any([signal, options.signal])
                  }, context.question, images.map((image,i) => ({number:context.numbers[i], image})));
                  if (answer.state !== 'done') {
                    failedOriginals(messageId, answer.note);
                    throw Error(answer.note);
                  }
                  if (run.imageReport?.messageId === messageId) {
                    const report = run.imageReport;
                    report.described = [...new Set([...report.described, ...context.numbers])].sort((a,b) => a-b);
                    report.original = [];
                  }
                  return answer.note;
                } catch (error) {
                  if (!signal.aborted && !options.signal.aborted) failedOriginals(messageId,
                    error?.name === 'TimeoutError' ? '辅助识图超时，请稍后重发。' : '辅助识图失败，请稍后重发。');
                  throw error;
                } finally { activeImages--; }
              }
            }),
            async send(message, options) {
              const deliverySignal = AbortSignal.any([signal, options.signal]);
              if (message.peer.startsWith('call:')) {
                if (!calls || message.account !== run.account) throw Error('语音通话不可用');
                await calls.send(message,deliverySignal);
                return;
              }
              const useSpeech = current.ttsModel && spokenInputs.has(message.replyTo);
              const makeAudio = async () => {
                try { return await synthesizeReply(ctx, current.ttsModel, current.ttsVoice, message.text, deliverySignal); }
                catch (error) {
                  deliverySignal.throwIfAborted();
                  const reason = error instanceof VoiceNotice ? error.message : '语音合成服务不可用';
                  ctx.logger.warn('Discord 语音回复改发文字', {reason});
                }
              };
              const tracking=social.delivery(message);
              await deliver(client.rest, message, current, user.id, deliverySignal, client.channels, useSpeech ? makeAudio : undefined,
                {...tracking,language:config.language,invitation:autonomy.invitations.delivery(message),options:config.bubbles,store:ctx.config,history:run.deliveries,reactions:config.reactions,
                  stickers:social.stickers(message.peer.startsWith('guild:') ? message.peer.split(':')[1] : undefined),
                  confirmed:(...args)=>{if (tracking?.current()) social.confirmed(...args);},
                  catalog:config.customEmojis && message.peer.startsWith('guild:') ?
                    guildEmojis(client.guilds?.cache.get(message.peer.split(':')[1])) : undefined});
              if (tracking?.current()) {
                if (message.peer==='dm:'+current.owner)
                  social.bridge?.remember('dm',privateInputs.get(message.replyTo),message.text);
              }
            }
          });
          run.account = user.id;
          social.ready();
        }
        gateway(true,'已连接');
        if (!run.registering) {
          run.registering = true;
          try {
            if (current.channels.length && !run.commandId) {
              try {
                run.commandId = await registerCommand(client.rest,user.id,signal,undefined,true,
                  error=>reportError('命令翻译更新失败',error));
                run.commandNotice = '';
              } catch (error) {
                if (!signal.aborted) {
                  reportError('频道命令注册失败',error);
                  run.commandNotice = '请检查应用命令授权和 /whale 同名冲突，再点「重新连接」。';
                }
              }
            }
            if (!signal.aborted && !run.voiceCommandId) {
              try {
                // Recognize an existing command even after calls are disabled.
                run.voiceCommandId = await registerCommand(client.rest,user.id,signal,voiceCommand,Boolean(calls),
                  error=>reportError('命令翻译更新失败',error));
                run.voiceCommandNotice = '';
              } catch (error) {
                if (calls && !signal.aborted) {
                  reportError('通话命令注册失败',error);
                  run.voiceCommandNotice = '请检查应用命令授权和 /鲸鲸 同名冲突，再点「重新连接」。';
                }
              }
            }
          } finally { run.registering = false; }
        }
      } else if (packet.t === 'INTERACTION_CREATE') {
        if (packet.d.data?.custom_id) return autonomy.invitations.respond(packet.d,run);
        await handleCommand(packet.d, {
          rest: client.rest, commandId: run.commandId, voiceCommandId: run.voiceCommandId, calls, account: run.account, signal, serial,
          getConfig: () => config, channelManager: client.channels,
          savePaused: async pausedRoutes => {
            const next = { ...config, pausedRoutes };
            await ctx.config.save('config.json', next);
            config = next;
            if (pausedRoutes.includes(run.account+':'+packet.d.channel_id)) {
              social.clearGroup(packet.d.channel_id);
              if (calls) calls.cancelText(packet.d.channel_id);
            }
          }
        });
      } else if (run.handle && ['MESSAGE_REACTION_ADD','MESSAGE_REACTION_REMOVE','MESSAGE_REACTION_REMOVE_ALL','MESSAGE_REACTION_REMOVE_EMOJI'].includes(packet.t)) {
        social.reaction(packet.t,packet.d);
      } else if (packet.t === 'MESSAGE_CREATE' && run.handle) {
        if (!packet.d.guild_id && packet.d.author?.id===config.owner) autonomy.incoming();
        if (calls && calls.offerPicture(packet.d)) return;
        if (calls && calls.offerText(packet.d)) {
          social.clearGroup(packet.d.channel_id);
          return;
        }
        social.observe(packet.d);
        const item = messageItem(packet.d);
        if (!item) return;
        if (item.control) return item.control();
        const mode = item.guild ? (config.channelMerge ? 'live' : 'single') : (config.dmDebounce ? 'quiet' : 'single');
        run.turns.add(item, mode, item.guild ? config.channelWaitMs : config.dmQuietMs);
      } else if (packet.t === 'MESSAGE_UPDATE' || packet.t === 'MESSAGE_DELETE') {
        const data = packet.d;
        // Discord also emits updates for link previews, pins and other metadata.
        if (packet.t==='MESSAGE_UPDATE' && typeof data.content!=='string' &&
            !Array.isArray(data.attachments) && !data.edited_timestamp) return;
        autonomy.changed(data.channel_id,data.id);
        social.revise(data.channel_id,data.id);
        if (calls) { calls.forgetPicture(data.channel_id,data.id); calls.cancelText(data.channel_id,data.id,packet.t==='MESSAGE_UPDATE' ? data : undefined); }
        run.turns.revise(data.id, data.channel_id, data.guild_id, packet.t === 'MESSAGE_UPDATE' ? data : undefined);
      } else if (packet.t === 'MESSAGE_DELETE_BULK') {
        for (const id of packet.d.ids) {
          autonomy.changed(packet.d.channel_id,id);
          social.revise(packet.d.channel_id,id);
          if (calls) { calls.forgetPicture(packet.d.channel_id,id); calls.cancelText(packet.d.channel_id,id); }
          run.turns.revise(id, packet.d.channel_id, packet.d.guild_id);
        }
      }
    }
    function messageItem(data) {
      if (data.guild_id && config.pausedRoutes.includes(run.account + ':' + data.channel_id)) return;
      const listed = current.channels.includes(data.channel_id);
      const checkParent = Boolean(data.guild_id && !listed && current.inheritThreads);
      // Reserve the peer queue before looking up a thread. Inherited routes are
      // checked inside submit, before sending hints, reading images or calling receive.
      const voice = data.guild_id === undefined && Boolean(data.flags & (1 << 13));
      const supported = voice ? [] : imageAttachments(data);
      const direct = current.imageMode === 'auto' && run.handle.supportsImageInput === true;
      const canRead = current.imageMode !== 'off' && (direct || Boolean(current.imageModel));
      const limitMiB = direct && !current.imageModel ? hostImageLimitMiB : effectiveImageLimit(config,ctx.models,current.imageModel);
      const mediaSettings = config;
      if ((voice || supported.length) && expiredImage(data.id)) return;
      const hint = voice ? '' : supported.length && current.imageMode === 'auto' && !canRead
        ? '当前宿主需要辅助模型转述图片。请选择图片识别模型，或升级至 WhaleLife v0.1.5 后重发。'
        : attachmentHint(data.attachments, supported, canRead);
      const textInput = incoming(data, run.account, config, '', listed || checkParent);
      if (!voice && !textInput && !supported.length && !hint) return;
      const input = textInput ?? incoming(data, run.account, config, voice ? '语音留言' : '请看看这张图。', listed || checkParent);
      if (!input) return;
      const sendImageStatus = (text, kind = 'status') => deliver(client.rest, {account: run.account, peer: input.peer, text:notice(text,config.language),
        replyTo: input.messageId, deliveryId: 'discord-image-' + kind + ':' + input.messageId}, current, run.account, signal, client.channels);
      const rawCommand = data.content.trim();
      const command = new Map([['whale call','鲸鲸通话'],['whale group call','鲸鲸组队通话'],['whale hang up','鲸鲸挂断']])
        .get(rawCommand.toLowerCase()) ?? rawCommand;
      if (calls && input.peer === 'dm:'+current.owner && data.type === 0 && !data.attachments?.length && !data.sticker_items?.length &&
          ['鲸鲸通话','鲸鲸组队通话','鲸鲸挂断'].includes(command)) {
        return {control:async () => {
          const answer = await calls.control(input,command);
          if (answer && !signal.aborted) await sendImageStatus(answer,'call');
        }};
      }
      if (run.handle.supportsSenderProfile !== true) delete input.senderProfile;
      let fallbackContext, stopTyping;
      const startTyping = (immediate = true) => {
        if (config.typing) stopTyping ??= indicate(data.channel_id, immediate);
      };
      const route = {guild:data.guild_id};
      return {input, channel:data.channel_id, guild:data.guild_id, question:textInput?.text || '',
        ...(((data.guild_id && config.customEmojis) || config.social.stickers ||
          (ctx.sessions?.registerContextProvider && social.hasResult(input.peer))) && {admitted(id) { route.sessionId = id; }}),
        edit(patch) {
          if (patch.author && patch.author.id !== data.author.id) return;
          if (patch.edited_timestamp && data.edited_timestamp &&
              Date.parse(patch.edited_timestamp) < Date.parse(data.edited_timestamp)) return;
          const changedText = typeof patch.content === 'string' && patch.content !== data.content;
          const changedFiles = Array.isArray(patch.attachments) &&
            !isDeepStrictEqual(patch.attachments.map(file=>file.id),(data.attachments ?? []).map(file=>file.id));
          if (!changedText && !changedFiles) return;
          const next = messageItem({...data,
            ...(changedText && {content:patch.content}),
            ...(Array.isArray(patch.mentions) && {mentions:patch.mentions}),
            ...(Array.isArray(patch.attachments) && {attachments:patch.attachments}),
            edited_timestamp:patch.edited_timestamp ?? data.edited_timestamp});
          // An edit can cancel a turn, never trigger a new call command.
          return next?.input ? next : null;
        },
        async prepare(batchQuestion) {
          signal.throwIfAborted();
          if (data.guild_id && config.pausedRoutes.includes(run.account + ':' + data.channel_id)) return;
          if (checkParent) {
            const allowed = await allowedChannel(current, data.guild_id, data.channel_id, client.channels);
            if (!allowed || signal.aborted) return;
          }
          const resolved = mediaSettings.lookupReplies && config.lookupReplies && data.type === 19 ? await resolveReply(data,run.account,client.rest,signal) : data;
          signal.throwIfAborted();
          if (resolved !== data) {
            const updated = incoming(resolved,run.account,mediaSettings,voice ? '语音留言' : '请看看这张图。',true);
            if (updated) {
              if (textInput && batchQuestion) batchQuestion = batchQuestion.replace(input.text,()=>updated.text);
              input.text = updated.text;
            }
          }
          if (voice) {
            const model = current.voiceMode === 'direct' ? current.listeningModel : current.sttModel;
            if (model) startTyping();
            try {
              const result = await readVoice(ctx, {mode:current.voiceMode, model, account:run.account,
                channel:data.channel_id, messageId:input.messageId, attachment:data.attachments?.[0], signal, download:downloadImage});
              const label = result.mode === 'direct' ? '【原声听取】' : '【语音转写】';
              const spoken = incoming({...resolved, content:[data.content.trim(), label+result.text].filter(Boolean).join('\n')},
                run.account, mediaSettings).text;
              if (spoken.length > 16000) throw new VoiceNotice('这条语音和附带文字太长，请分条重发。');
              input.text = spoken;
              if (current.ttsModel) spokenInputs.add(input.messageId);
            } catch (error) {
              signal.throwIfAborted();
              await sendImageStatus(error instanceof VoiceNotice ? error.message : '未能读取语音，请重新发送。', 'voice');
              if (!textInput) return;
            }
          }
          if (hint) {
            if (!canRead && supported.length) {
              const skipped = data.attachments.flatMap((file,i) => supported.includes(file) ? [i+1] : []);
              const reason = current.imageMode === 'off' ? '图片识别已关闭。' : '当前宿主需要配置辅助识图模型。';
              recordImages(input.messageId, {original:[], described:[], skipped,
                reasons:Object.fromEntries(skipped.map(n => [n,reason]))});
            }
            const notice = sendImageStatus(hint);
            if (!textInput) { await notice; return; }
            void notice.catch(() => { if (!signal.aborted) ctx.logger.warn('Discord 附件提示发送失败'); });
          }
          const {images,attachments,caption} = canRead && !voice && !expiredImage(data.id)
            ? messagePictures(resolved,run.account,{
              stickers:mediaSettings.stickers && config.stickers,
              quoteImages:mediaSettings.quoteImages && config.quoteImages
            }) : {images:[]};
          if (images.length) {
            const question = [textInput ? input.text : '',caption].filter(Boolean).join('\n');
            const observation = [batchQuestion || input.text,caption].filter(Boolean).join('\n');
            if (caption) input.text += '\n'+caption;
            const busy = activeImages >= 3;
            if (!busy) activeImages++;
            let recognition;
            try {
              recognition = await imageNote({ctx, account:run.account, channel:data.channel_id,
                input:{...input,text:observation}, images, attachments, sendAttachmentNotice:text => sendImageStatus(text, 'size'),
                onPrepared:routes => recordImages(input.messageId, routes),
                model:current.imageModel, direct, limitMiB, reasoning:current.imageReasoning, timeoutSeconds:current.imageTimeout, signal, busy, download:downloadImage,
                startTyping});
            } finally { if (!busy) activeImages--; }
            if (recognition.skippedAll && !textInput) return;
            if (recognition.retryable) {
              // Keep this ID free in the host so a replay can submit the completed observation.
              await sendImageStatus(recognition.note);
              return;
            }
            if (recognition.native) {
              input.images = recognition.native.map(p => p.image);
              input.text = [question, recognition.note].filter(Boolean).join('\n');
              if (current.imageModel && !nativeQuestions.has(input.messageId)) {
                fallbackContext = {numbers:recognition.native.map(p => p.number), question:observation};
                nativeQuestions.set(input.messageId, fallbackContext);
              }
            } else input.text += '\n' + (recognition.note.startsWith('【图片转述】') ? recognition.note : '【Discord 图片】' + recognition.note);
          }
          signal.throwIfAborted();
          const isDM=input.peer==='dm:'+current.owner;
          if (isDM && social.bridge) privateInputs.set(input.messageId,input.text);
          const extra=[social.takeFeedback(input.peer,input.sender),isDM && social.bridge?.take('dm')].filter(Boolean).join('\n');
          if (extra && input.text.length+extra.length<16000) input.text=extra+'\n'+input.text;
          startTyping(false);
          if (!spokenInputs.has(input.messageId)) run.references.set(input,route);
          return true;
        },
        cleanup() {
          stopTyping?.();
          privateInputs.delete(input.messageId);
          run.references.delete(input);
          spokenInputs.delete(input.messageId);
          if (fallbackContext && nativeQuestions.get(input.messageId) === fallbackContext) nativeQuestions.delete(input.messageId);
        },
        async finished(result) {
          if (input.peer==='dm:'+current.owner && result.status==='sent' && !result.duplicate && !signal.aborted)
            autonomy.remember(data.channel_id,input.messageId,result.sessionId);
          if (input.images && result.status === 'generation_failed' && !result.duplicate && !signal.aborted) {
            failedOriginals(input.messageId, '主模型未能完成本轮回复，请稍后重发。');
            await sendImageStatus(current.imageModel ? '本次主模型未能完成看图，请稍后重发或切到「始终转述」。'
              : '本次主模型未能完成看图。可选择辅助识图模型，以便主模型明确不支持图片时转述。');
          }
          if (result.status !== 'sent' && !signal.aborted)
            ctx.logger.warn('Discord 消息未完成', { messageId: input.messageId, status: result.status });
        }
      };
    }
    client.on(Events.Raw, packet => {
      void dispatch(packet).catch(error => {
        if (signal.aborted) return;
        if (packet.t === 'READY') connectionFailed('注册渠道失败，请核对人格并重新连接', error,true);
        ctx.logger.warn('Discord 事件未完成', { event: packet.t });
      });
    });
    async function login() {
      try {
        await client.login(current.token);
      } catch (error) {
        await serial(async () => {
          if (active !== run || signal.aborted) return;
          reportError('Discord 登录失败', error, run.lastCode);
          await stop();
          if (ctx.signal.aborted) return;
          const seconds = loginRetrySeconds[attempt];
          if (seconds === undefined) {
            status = '登录失败，3 次自动重试已用完。可点「重新连接」。';
            return;
          }
          status = '登录失败，' + seconds + ' 秒后进行第 ' + (attempt + 1) + ' 次重试';
          const timer = setTimeout(() => {
            void serial(() => {
              if (timer !== retryTimer) return;
              retryTimer = undefined;
              connect(attempt + 1);
            }).catch(recoveryFailed);
          }, seconds * 1000);
          retryTimer = timer;
        });
      }
    }
    function recoveryFailed(error) {
      if (ctx.signal.aborted) return;
      status = '连接恢复失败，可点「重新连接」。';
      reportError('Discord 连接恢复失败', error);
    }
    void login().catch(recoveryFailed);
  }

  ctx.effect(() => scheduleReceiptCleanup(ctx));
  ctx.effect(() => async()=>{
    try { await stop(); }
    finally { await closeVoiceDispatchers(ctx); }
  });
  function voiceRooms(value) {
    const ids = voiceChannelIds(value);
    if (!online()) return {online:false, rooms:ids.map(id => ({id,kind:'offline'}))};
    const rooms = ids.map(id => {
      const channel = active.client.channels.cache.get(id);
      if (!channel?.guild?.available) return {id, kind:'unknown'};
      const permissions = channel.type === ChannelType.GuildVoice && channel.permissionsFor?.(active.client.user);
      return {id, ...(permissions && {permissions:{
        '查看频道':permissions.has(PermissionFlagsBits.ViewChannel),
        '连接':permissions.has(PermissionFlagsBits.Connect),
        '说话':permissions.has(PermissionFlagsBits.Speak)
      }}), server:channel.guild.name, name:channel.name,
        kind:channel.type === ChannelType.GuildVoice ? 'voice' : channel.isTextBased() ? 'text' : 'other'};
    });
    return {online:true, rooms};
  }
  function roomChecks() {
    try { return voiceRooms(config.callChannel).rooms; }
    catch { return []; }
  }
  const local=text=>notice(text,config.language);
  function callState() {
    const data=active?.calls?.diagnostics();
    if (!data || config.language!=='en') return data;
    return {...data,...(data.lastSpeech && {lastSpeech:{...data.lastSpeech,steps:data.lastSpeech.steps.map(local)}})};
  }
  const connectionState = () => ({
    status: [status, active?.social?.notice(), active?.commandNotice, active?.voiceCommandNotice].filter(Boolean).map(local).join(' · '), lastError:local(lastError),
    ...(active?.deliveries.length && {deliveries:active.deliveries}),
    ...(config.callChannel && {voiceDiagnostics:{rooms:roomChecks(), ...callState()}}),
    online: online(), enabled: config.enabled,
    ...(active?.imageReport && {imageReport: {
      original:active.imageReport.original, described:active.imageReport.described, skipped:active.imageReport.skipped,
      ...(active.imageReport.skipped.length && {skippedText:active.imageReport.skipped.map(n =>
        local('图')+n+' · '+local(active.imageReport.reasons[n] || '未能确认处理结果，请重发。')).join('\n')})
    }}),
    account: active?.account || '', canBind: Boolean(active?.handle && config.owner)
  });
  setupPage(ctx, {
    connectionState,
    guestProfiles:profiles.lookup,
    checkAutonomy: revision=>serial(async()=>{
      if (config.revision!==revision) return '配置已变更，请刷新设置。';
      return autonomy.check();
    }),
    channelList() {
      if (!online()) return {online:false,channels:[]};
      return {online:true,channels:channelChoices(active.client)};
    },
    voiceRooms(value) {
      const result = voiceRooms(value);
      return result.online ? result : {online:false, rooms:[]};
    },
    async sampleVoice(model, voice, signal) {
      if (!ctx.models.list('tts').some(m => m.id === model))
        throw new VoiceNotice('请先选择可用的语音回复模型。');
      if (voice.length > 256 || /[\x00-\x1f]/.test(voice)) throw new VoiceNotice('请检查音色 ID。');
      return synthesizeReply(ctx,model,voice,notice('你好，今天想聊点什么？',config.language),AbortSignal.any([ctx.signal,signal]));
    },
    state: ({recommend = false} = {}) => {
      if (!recommend) return {config, ...connectionState()};
      const speechModels = ctx.models.list('stt'), ttsModels = ctx.models.list('tts');
      const chat = ctx.models.list('chat').filter(m => m.callable);
      return { config, toolsSupported:supportsCallTools(ctx), firstRun, autonomyStatus:autonomy.status(), ...connectionState(),
        personas:ctx.personas.list(), ttsModels, speechModels,
        voiceSuggestions:voiceSuggestions(ctx,config,speechModels,ttsModels),
        listeningModels:chat.filter(acceptsVoice),
        imageModels:chat.map(m => ({ ...m, limitMiB:effectiveImageLimit(config,ctx.models,m.id) })) };
    },
    language:()=>config.language,
    setLanguage:(revision,language)=>serial(async()=>{
      if (revision!==config.revision) throw Error('配置已变更，请刷新后再保存。');
      if (!['zh-CN','en'].includes(language)) throw Error('Invalid language');
      if (language===config.language) return;
      const next={...config,language,revision:randomUUID()};
      // A language preference alone does not complete the first-run guide.
      await ctx.config.save('config.json',firstRun ? {language,revision:next.revision,setupPending:true} : next);
      config=next;
    }),
    reconnect: revision => serial(async () => {
      if (revision !== config.revision) throw Error('配置已变更，请刷新后再连接。');
      if (!config.enabled) throw Error('请先启用并保存 Discord 连接。');
      validate(config);
      await restart();
    }),
    save: (revision, fields) => serial(async () => {
      if (revision !== config.revision) throw Error('配置已变更，请刷新后再保存。');
      const next = validate({ ...fields, language:config.language, autoImageLimits:config.autoImageLimits === true, imageLimitsMiB:config.imageLimitsMiB, pausedRoutes: config.pausedRoutes, token: fields.token || config.token, revision: randomUUID() });
      next.callGuestNotes = guestNotes(fields.callGuestNotes ?? config.callGuestNotes,next.callGuest,next.owner);
      if (next.callInterrupt === 'auto' && !ctx.models.list('chat').some(m=>m.callable && m.id === next.callJudge))
        throw Error('请在「社交与陪伴 → 语音陪伴」选择已启用的判断模型。');
      if (next.ttsModel) synthesisConnection(ctx,next.ttsModel);
      if (next.voiceMode === 'direct') listeningConnection(ctx,next.listeningModel);
      else if (next.sttModel) speechConnection(ctx,next.sttModel);
      if (next.imageMode !== 'off' && next.imageModel && !ctx.models.list('chat').some(m => m.id === next.imageModel && m.callable))
        throw Error('请选择已启用、支持图像输入的对话模型。');
      const persona = ctx.personas.list().find(p => p.id === next.persona);
      if (((next.callOnName && next.callGuest) || next.social.quietCall) && !persona?.name?.trim() && !callAliases(next.callAliases).length)
        throw Error('当前人格缺少名字，请先在「语音 → 通话互动」填写通话昵称。');
      if (!persona) throw Error('请选择已存在的人格。');
      // Read these settings on the next message or playback without disconnecting active calls.
      const reconnect = Object.keys(next).some(key => key !== 'revision' && !liveSetting(key)
        && !isDeepStrictEqual(next[key], config[key]));
      await ctx.config.save('config.json', next);
      firstRun=false;
      const topicChanged = next.callTopicSeconds !== config.callTopicSeconds;
      const rosterChanged = next.callGuest !== config.callGuest;
      config = next;
      if (rosterChanged) await profiles.saved();
      if (reconnect) await restart();
      else {
        if (topicChanged) active?.calls?.topicSettingsChanged();
        autonomy.refresh();
      }
    }),
    saveImageLimit: (revision, model, limitMiB) => serial(async () => {
      if (revision !== config.revision) throw Error('配置已变更，请刷新后再保存。');
      if (!ctx.models.list('chat').some(m => m.callable && m.id === model)) throw Error('所选模型已不可用。');
      const next = validate({...config, imageLimitsMiB:{...config.imageLimitsMiB, [model]:limitMiB}, revision:randomUUID()});
      await ctx.config.save('config.json', next);
      firstRun=false;
      config = next;
    }),
    binding: (action, form) => serial(async () => {
      if (!active?.handle || !config.owner) throw Error('请先连接 Bot 并设置私信用户。');
      if (form.revision !== config.revision || form.account !== active.account) throw Error('连接或配置已变更，请刷新。');
      const peer = 'dm:' + config.owner;
      if (active.turns.busy(peer)) throw Error('私信等待或处理中，请稍后重试绑定。');
      if (action === 'preview') {
        return { old: (await active.handle.context(peer)).id, target: await ctx.sessions.current() };
      }
      if (!form.old) throw Error('请先查看当前绑定。');
      if (action === 'bind' && (form.target !== await ctx.sessions.current() || form.target.startsWith('ch_')))
        throw Error('请选择独立的网页会话，再重新预览。');
      autonomy.reset();
      active.social.rebound();
      return active.handle.rebind(peer, { expectedSessionId: form.old, ...(action === 'bind' && { sessionId: form.target }) });
    })
  });
  try { validate(config); connect(); }
  catch { status = '配置无效，请在本页修正并保存'; }
}
