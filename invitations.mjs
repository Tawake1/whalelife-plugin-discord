/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { notice } from './locale.mjs';
import { randomUUID } from 'node:crypto';
import { ButtonStyle, ChannelType, ComponentType, PermissionFlagsBits as F, InteractionResponseType, InteractionType, Routes } from 'discord.js';
import { snowflake } from './transport.mjs';
import { voiceChannelIds } from './voice-channels.mjs';
import { quietHours } from './social.mjs';

const prefix='whale-call:';
const ttl=10*60_000;
const englishFooter='\n\n-# Join a configured voice channel alone, then select Answer. This invitation expires in 10 minutes.';
const footer='\n\n-# 请先独自进入已设置的语音房，再点「接听」。邀请 10 分钟内有效。';

// Only Discord's cached, configured voice rooms may supply a navigation link.
// Prefer the owner's current solo room, otherwise the first empty one in settings order.
function voiceRoomLink(client,{callChannel,owner}) {
  let firstEmpty;
  for (const id of voiceChannelIds(callChannel)) {
    const room=client.channels?.cache.get(id);
    const guild=room?.guild;
    if (room?.id!==id || room.type!==ChannelType.GuildVoice || !guild?.available ||
        !snowflake(guild.id) || !guild.voiceStates?.cache ||
        !room.permissionsFor?.(client.user)?.has([F.ViewChannel,F.Connect,F.Speak])) continue;
    const member=guild.members?.cache.get(owner);
    if (member && !room.permissionsFor(member)?.has([F.ViewChannel,F.Connect])) continue;
    const states=guild.voiceStates.cache;
    if ([...states.values()].some(state=>state.channelId===id && state.id!==owner)) continue;
    const url='https://discord.com/channels/'+guild.id+'/'+id;
    if (states.get(owner)?.channelId===id) return url;
    firstEmpty??=url;
  }
  return firstEmpty;
}

// The host records the outbound DM. Only a matching in-flight delivery may carry
// buttons. The nonce and Discord message identity never come from the model.
export function createInvitations(ctx,online,config) {
  let sending, pending;
  function clear() {
    sending?.controller.abort();
    sending=pending=undefined;
  }
  function available(run) {
    return Boolean(run && run===online() && config().social.callInvite && run.calls?.voiceStatus()==='未通话' &&
      !sending && (!pending || Date.now()>=pending.until));
  }
  async function send(run,session,message,signal,valid) {
    if (!available(run)) throw Error('通话或邀请正在进行');
    const controller=new AbortController();
    const language=config().language;
    const request={run,session,peer:message.peer,language,text:message.text+(language==='en'?englishFooter:footer),valid,controller};
    sending=request;
    try {
      return await run.handle.send({...message,text:request.text},{
        signal:AbortSignal.any([signal,controller.signal]),confirmedText:message.text
      });
    } finally {
      if (sending===request) sending=undefined;
    }
  }
  function delivery(message) {
    const req=sending;
    if (!req || message.replyTo || message.transient || message.sessionId!==req.session ||
        message.peer!==req.peer || message.text!==req.text) return;
    const id=prefix+randomUUID();
    return {
      components() {
        if (sending!==req || !req.valid() || req.run.calls.voiceStatus()!=='未通话') throw Error('通话邀请已取消');
        const url=voiceRoomLink(req.run.client,config());
        const buttons=[
          {type:ComponentType.Button,style:ButtonStyle.Success,label:notice('接听',req.language),custom_id:id+':accept'},
          {type:ComponentType.Button,style:ButtonStyle.Secondary,label:notice('暂不',req.language),custom_id:id+':decline'}
        ];
        if (url) buttons.unshift({type:ComponentType.Button,style:ButtonStyle.Link,label:notice('前往语音房',req.language),url});
        return [{type:ComponentType.ActionRow,components:buttons}];
      },
      confirmed(room,messageId) {
        if (sending===req) pending={id,room,messageId,session:req.session,until:Date.now()+ttl};
      }
    };
  }

  async function respond(event,run) {
    const custom=event.data?.custom_id;
    if (event.type!==InteractionType.MessageComponent || event.data?.component_type!==ComponentType.Button ||
        typeof custom!=='string' || !custom.startsWith(prefix) || event.application_id!==run.account ||
        event.guild_id || !event.user || event.user.id!==config().owner || event.user.bot || !snowflake(event.id) ||
        event.message?.author?.id!==run.account || !event.token) return;
    const {rest}=run.client, signal=run.controller.signal;
    const invite=pending;
    const suffix=[footer,englishFooter].find(item=>event.message.content?.endsWith(item));
    const accept=invite && custom===invite.id+':accept';
    const matches=invite && (accept || custom===invite.id+':decline') &&
      event.message.id===invite.messageId && event.channel_id===invite.room;
    const callback=Routes.interactionCallback(event.id,event.token);
    const ack=()=>rest.post(callback,{auth:false,signal,body:{type:InteractionResponseType.DeferredMessageUpdate}});
    if (!matches || invite.busy) {
      await ack();
      if (!matches && suffix)
        await rest.patch(Routes.webhookMessage(run.account,event.token),{auth:false,signal,
          body:{components:[],content:event.message.content.slice(0,-suffix.length)+'\n\n-# '+notice('邀请已失效。',config().language),allowed_mentions:{parse:[]}}});
      return;
    }
    invite.busy=true;
    try {
      await ack();
      const live=()=>pending===invite && Date.now()<invite.until && !signal.aborted &&
        online()===run && config().social.callInvite && !quietHours(config().social) &&
        run.calls?.voiceStatus()==='未通话';
      let status='邀请已失效。';
      if (!accept) status='这次先不接。';
      else if (live()) {
        const peer='dm:'+config().owner;
        if ((await run.handle.context(peer)).id===invite.session && await ctx.sessions.current()===invite.session &&
            (!ctx.sessions.currentPersona || await ctx.sessions.currentPersona()===config().persona) && live()) {
          pending=undefined;
          status=await run.calls.control({sender:config().owner,peer,messageId:event.id},'鲸鲸通话') || '本次呼叫已结束。';
        }
      }
      if (pending===invite) pending=undefined;
      const original=event.message.content||'';
      const text=suffix ? original.slice(0,-suffix.length) : original;
      await rest.patch(Routes.webhookMessage(run.account,event.token),{auth:false,signal,
        body:{content:text+'\n\n-# '+notice(status,config().language),components:[],allowed_mentions:{parse:[]}}});
    } finally { invite.busy=false; }
  }
  return {clear,available,send,delivery,respond};
}
