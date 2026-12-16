/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { joinVoiceChannel, VoiceConnectionStatus, createAudioPlayer, createAudioResource,
  StreamType, EndBehaviorType, AudioPlayerStatus, entersState } from '@discordjs/voice';
import { recordSpeech, playbackPcm } from './call-media.mjs';

export function connectRoom(channel, group, signal, lost) {
  const connection = joinVoiceChannel({channelId:channel.id,guildId:channel.guild.id,group,
    adapterCreator:channel.guild.voiceAdapterCreator,selfDeaf:false,selfMute:false,daveEncryption:true});
  const player = createAudioPlayer();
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
    capture: (id,turnSignal,duration = 2400) => recordSpeech(connection.receiver.subscribe(id,{end:{behavior:EndBehaviorType.AfterSilence,duration}}),turnSignal),
    async play(data, deliverySignal, volume) {
      deliverySignal.throwIfAborted();
      const source = Readable.from(playbackPcm(data,deliverySignal,volume),{objectMode:false});
      const resource = createAudioResource(source,{inputType:StreamType.Raw});
      const stop = () => { if (player.state.resource === resource) player.stop(true); source.destroy(); };
      const deadline = AbortSignal.any([deliverySignal,AbortSignal.timeout(250000)]);
      deadline.addEventListener('abort',stop,{once:true});
      try {
        player.play(resource);
        await once(player, AudioPlayerStatus.Idle,{signal:deadline});
        deadline.throwIfAborted();
        if (!resource.started) throw Error('语音播放器未能启动。');
      } finally { deadline.removeEventListener('abort',stop); stop(); }
    }
  };
}
