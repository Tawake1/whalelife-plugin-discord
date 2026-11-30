import test from 'node:test';
import assert from 'node:assert/strict';
import { readVoice } from '../voice.mjs';

const channel = '100000000000000002', messageId = '100000000000000003';
const attachment = {id:messageId,url:'https://cdn.discordapp.com/attachments/'+channel+'/'+messageId+'/voice.ogg',size:100};
const ctx = {config:{read:async()=>({}),save:async()=>assert.fail('invalid input was saved')},
  models:{connection:()=>({type:'stt',protocol:'openai-compatible',base_url:'http://127.0.0.1:1/v1'})}};
const args = {model:'stt',channel,account:channel,messageId,attachment,signal:new AbortController().signal};

test('语音只从所属 Discord 频道附件下载，并校验文件头和下载后的大小', async () => {
  for (const item of [{...attachment,url:attachment.url.replace(channel,messageId)}, {...attachment,url:'https://example.org/audio'},
    {...attachment,size:18*1024*1024}]) {
    let downloaded = false;
    await assert.rejects(readVoice(ctx,{...args,attachment:item,download:async()=>{downloaded=true;}}));
    assert.equal(downloaded,false);
  }
  const transcribe = response => readVoice(ctx,{...args,download:async()=>response});
  await assert.rejects(transcribe(new Response('hello')), /录音按钮/);
  await assert.rejects(transcribe(new Response('tiny',{headers:{'content-length':17*1024*1024}})),/16 MiB/);
  await assert.rejects(transcribe(new Response(Buffer.alloc(16*1024*1024+1))),/16 MiB/);
});

test('断开连接会取消语音，已有收据复用原文',async () => {
  const controller = new AbortController();
  await assert.rejects(readVoice(ctx,{...args,signal:controller.signal,download:async()=>{
    controller.abort(); throw controller.signal.reason;
  }}),{name:'AbortError'});
  const cached = {...ctx,config:{read:async()=>({text:'旧转写'})}};
  assert.deepEqual(await readVoice(cached,{...args,download:()=>assert.fail('unexpected download')}),{mode:'stt',text:'旧转写'});
});
