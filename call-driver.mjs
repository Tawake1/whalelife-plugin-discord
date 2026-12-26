/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { joinVoiceChannel, VoiceConnectionStatus, createAudioPlayer, createAudioResource,
  StreamType, EndBehaviorType, AudioPlayerStatus, entersState } from '@discordjs/voice';
import { recordSpeech, playbackPcm } from './call-media.mjs';

export function connectRoom(channel, group, signal, lost) {
  const connection = joinVoiceChannel({channelId:channel.id,guildId:channel.guild.id,group,
    adapterCreator:channel.guild.voiceAdapterCreator,selfDeaf:false,selfMute:false,daveEncryption:true});
  const player = callPlayer();
  const close = () => {
    player.stop(true);
    if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
  };
  signal.addEventListener('abort', close, {once:true});
  connection.on('error', () => lost('语音连接出错，请检查网络后重拨。'));
  connection.on(VoiceConnectionStatus.Disconnected, () => lost('语音连接中断。'));
  // Player errors also reject the pending once() in play().
  player.on('error', () => {});
  connection.subscribe(player);
  return {
    ready: () => entersState(connection, VoiceConnectionStatus.Ready,
      AbortSignal.any([signal,AbortSignal.timeout(20000)])),
    onSpeaker: fn => connection.receiver.speaking.on('start',fn),
    isPlaying: () => player.state.status === AudioPlayerStatus.Playing && player.state.resource.playbackDuration > 0,
    capture(id,turnSignal,duration = 2400,hooks) {
      // The local timer handles shorter pauses, even if playback starts mid-subscription.
      const end={behavior:EndBehaviorType.AfterSilence,duration};
      const stream=connection.receiver.subscribe(id,{end});
      if (!hooks || hooks.mode==='off') return recordSpeech(stream,turnSignal);
      // Keep the subscription open for the longest configurable pause only
      // while streaming detection is available. Fallback uses the caller's pause.
      end.duration=3500;
      return recordSpeech(stream,turnSignal,{...hooks,onFallback() {
        end.duration=duration;
        hooks.onFallback();
      }});
    },
    resume(id,fn) {
      // On roster changes wait for the SDK to remove the old subscription.
      const restart=()=>setImmediate(()=>{
        if (!signal.aborted && connection.receiver.speaking.users.has(id)) fn(id);
      });
      const stream=connection.receiver.subscriptions.get(id);
      if (stream) stream.once('close',restart);
      else restart();
    },
    play:(data,deliverySignal,volume,timing)=>playAudio(player,data,deliverySignal,volume,timing)
  };
}

// A short network gap is not EOF. The SDK otherwise stops after just five
// missing packets (100 ms). Keep a bounded stall limit as well as the call deadline.
export function callPlayer() {
  return createAudioPlayer({behaviors:{maxMissedFrames:500}});
}

export async function playAudio(player,data,deliverySignal,volume,timing) {
  deliverySignal.throwIfAborted();
  const deadline=AbortSignal.any([deliverySignal,AbortSignal.timeout(250000)]);
  const source=Readable.from(playbackPcm(data,deadline,volume,timing),{objectMode:false});
  const resource=createAudioResource(source,{inputType:StreamType.Raw});
  // Observe this resource's first real Opus read. A data listener would
  // consume the stream, and the player can be Playing before it has a packet.
  if (timing) {
    const read=resource.read;
    resource.read=function() {
      const packet=read.call(this);
      if (packet && this.playbackDuration>0) {
        this.read=read;
        timing.packet();
      }
      return packet;
    };
  }
  const stop=()=>{
    if (player.state.resource===resource) player.stop(true);
    source.destroy();
  };
  deadline.addEventListener('abort',stop,{once:true});
  try {
    player.play(resource);
    await once(player,AudioPlayerStatus.Idle,{signal:deadline});
    deadline.throwIfAborted();
    if (!resource.started) throw Error('语音播放器未能启动。');
    if (!source.readableEnded || !resource.playStream.readableEnded) throw Error('语音播放提前结束。');
  } finally {
    deadline.removeEventListener('abort',stop);
    stop();
  }
}
