import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { mkdir, writeFile, cp, copyFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const source = fileURLToPath(new URL('../', import.meta.url));
const host = resolve(process.env.WHALELIFE_TEST_HOST || join(source, '../whalelife'));
const { boot } = await import(pathToFileURL(join(host, 'core/index.ts')));
const { temporaryDirectory } = await import(pathToFileURL(join(host, 'tests/temporary-directory.ts')));
const bot = '100000000000000001', owner = '100000000000000002', channel = '100000000000000003';
const thread = '100000000000000004', server = '100000000000000005', friend = '100000000000000006';
const dmChannel = '100000000000000007';
const commandId = '100000000000000022';
const settings = '/plugins/discord/settings';
const hidden = (html, key) => {
  const match = html.match(new RegExp('name="' + key + '" value="([^"]*)"'));
  assert.ok(match, 'missing field ' + key + ' in ' + html);
  return match[1];
};
// Nine valid 1×1 RGB PNGs with distinct pixels, checked byte-for-byte at the model boundary.
function swatchPng(number) {
  function chunk(name, data) {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    chunk.write(name, 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return chunk;
  }
  const header = Buffer.from('00000001000000010802000000', 'hex');
  const scanline = Buffer.from([0, number * 25, 255 - number * 25, number * 7]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanline)), chunk('IEND', Buffer.alloc(0))]);
}
const swatches = Array.from({length:9}, (_,i) => swatchPng(i+1));
async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await delay(25);
  }
  assert.fail('等待模拟消息处理超时');
}

test('独立宿主进程：配置、网页续聊、频道/讨论串隔离、多人、重复投递及重启', async t => {
  const root = await temporaryDirectory('whale-discord-');
  const folder = join(root, 'plugins/discord');
  await mkdir(folder, { recursive: true });
  await mkdir(join(root, 'config'));
  for (const name of ['plugin.yaml', 'package.json', 'english.mjs', 'locale.mjs', 'support.mjs', 'index.ts', 'plugin.mjs', 'autonomy.mjs', 'invitations.mjs', 'presence.mjs', 'social.mjs', 'guild-emoji.mjs', 'voice-activity.mjs', 'bubbles.mjs', 'incoming-turns.mjs', 'images.mjs', 'commands.mjs', 'vision.mjs', 'voice.mjs', 'voice-channels.mjs', 'call-address.mjs', 'call-dialogue.mjs', 'call-listening.mjs', 'call-tools.mjs', 'calls.mjs', 'call-timing.mjs', 'call-driver.mjs', 'call-media.mjs', 'receipts.mjs', 'transport.mjs', 'settings.mjs', 'settings-theme.mjs', 'settings-dialogs.mjs', 'settings-channels.mjs', 'settings-guests.mjs'])
    await copyFile(join(source, name), join(folder, name));
  await cp(join(source, 'node_modules'), join(folder, 'node_modules'), { recursive: true });
  const config = JSON.parse(await readFile(join(host, 'config.example.json'), 'utf8'));
  const observed = [], speechRequests = [], directRequests = [];
  const synthesisRequests = [];
  const mp3 = Buffer.from("SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYxLjcuMTAzAAAAAAAAAAAAAAD/8yjEAAAAA0gAAAAATEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/8yjEOwAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/8yjEdgAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/8yjEsQAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/8yjExAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=","base64");
  let synthesisStatus = 200, invalidAudio = false;
  let spokenLine, directLine, holdSpeechResult;
  let directStatus = 200;
  config.personas.whale.name = '小小鱼';
  let speechStatus = 200;
  // 100 ms of silence, encoded as an Ogg Opus voice message.
  const audio64 = "T2dnUwACAAAAAAAAAAAf5TAcAAAAAJ0PlNoBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAB/lMBwBAAAAK53P7gE9T3B1c1RhZ3MMAAAATGF2ZjYxLjcuMTAzAQAAAB0AAABlbmNvZGVyPUxhdmM2MS4xOS4xMDEgbGlib3B1c09nZ1MABPgTAAAAAAAAH+UwHAIAAADehCrVBgMDAwMDA/j//vj//vj//vj//vj//vj//g==";
  const endpoint = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/v1/audio/speech') {
      synthesisRequests.push({body:JSON.parse(Buffer.concat(chunks)), auth:req.headers.authorization});
      res.writeHead(synthesisStatus,{'Content-Type':'audio/mpeg'});
      return res.end(invalidAudio ? Buffer.from('invalid audio') : mp3);
    }
    if (req.url === '/v1/audio/transcriptions') {
      const form = await new Response(Buffer.concat(chunks), {headers:{'content-type':req.headers['content-type']}}).formData();
      speechRequests.push({model:form.get('model'), audio:Buffer.from(await form.get('file').arrayBuffer()).toString('base64'),
        auth:req.headers.authorization, format:form.get('response_format')});
      await delay(100);
      await holdSpeechResult;
      res.writeHead(speechStatus,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({text:spokenLine ?? (Buffer.from(await form.get('file').arrayBuffer()).length === 44+16*640 ? '好友想去看海' : '我说的是月亮')}));
    }
    const json = JSON.parse(Buffer.concat(chunks));
    if (json.model === 'Qwen/Qwen3-Omni-30B-A3B-Instruct') {
      directRequests.push({path:req.url, body:json});
      res.writeHead(directStatus,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:directLine ?? '她轻声说今天下雨了。'}}]}));
    }
    observed.push(json);
    res.setHeader('Content-Type','application/json');
    if (observed.length === 2) {
      res.statusCode = 422;
      return res.end(JSON.stringify({error:{message:'unsupported reasoning_effort'}}));
    }
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'图1是蓝色，图2是红色。'}}]}));
  });
  await new Promise(resolve => endpoint.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => endpoint.close(resolve)));
  Object.assign(config, {
    web: { port: 0 }, log: { level: 'error' },
    providers: [{ id: 'test', base_url: 'http://127.0.0.1:'+endpoint.address().port+'/v1', api_key: 'synthetic' }],
    models: [{ id: 'chat', name: 'Test', provider: 'test', model: 'test', type: 'chat', enabled: true, context_window: 32000 },
      {id:'omni',name:'Test Omni',provider:'test',model:'Qwen/Qwen3-Omni-30B-A3B-Instruct',type:'chat',enabled:true,context_window:32000},
      {id:'synth',name:'Reply voice',provider:'test',model:'test-tts',type:'tts',enabled:true,parameters:{voice:'provider-default'}},
      {id:'speech',name:'Test Speech',provider:'test',model:'example-stt',type:'stt',enabled:true},
      {id:'vision',name:'Vision',provider:'test',model:'deepseek-flash',type:'chat',enabled:true,context_window:32000}],
    model_bindings: { chat: 'chat' }
  });
  await writeFile(join(root, 'config/config.json'), JSON.stringify(config));
  const judgments = [], socialTasks = [];
  let decision = 'KEEP', listeningAnswer;
  const listeningTasks=[],toolDecisions=[];
  let pick;
  let app, cookie, url, chatReply = '模拟回复';
  const calls = [], visionRequests = [], nativeCalls = [];
  const modelHttp = await import(pathToFileURL(join(host, 'core/model-http.ts')));
  let nativeError, blockNextChat, truncateCaption = false;
  async function open() {
    app = await boot(root);
    assert.equal(app.runtime.records.get('discord')?.status, 'active', app.runtime.records.get('discord')?.error);
    app.llm.chat = async input => {
      const prompt=input.messages.map(m=>m.content).join('\n');
      if (prompt.includes('这是 Discord 通话工具选择')) {
        const names=input.tools?.map(t=>t.function.name)??[];
        if (input.messages.at(-1)?.role==='tool') return {text:'{"action":"reply"}',toolCalls:[],usage:{}};
        toolDecisions.push({names,prompt});
        return {text:'',toolCalls:pick?[{id:'pick_'+toolDecisions.length,name:pick[0],arguments:JSON.stringify(pick[1])}]:[],usage:{}};
      }
      if (prompt.includes('你正在 Discord 语音房自然倾听')) {
        listeningTasks.push(prompt);
        return {text:JSON.stringify(await listeningAnswer),toolCalls:[],usage:{}};
      }
      if (prompt.includes('获准的通话好友刚刚进出语音房')) {
        socialTasks.push(prompt);
        return {text:'{"action":"text","value":"模拟自主接话"}',toolCalls:[],usage:{}};
      }
      // Route the group mock by task data so wording changes don't turn into delivery timeouts.
      const groupTask=prompt.includes('"你近期的发言"') && prompt.includes('"发言人"');
      if (groupTask || prompt.includes('同一个人刚发了图片')) {
        socialTasks.push(prompt);
        return {text:groupTask ? '{"action":"text","value":"模拟自主回复","target":1}':'{"view":true}',toolCalls:[],usage:{}};
      }
      if (input.messages[0]?.content?.startsWith?.('你是语音房的轮流发言裁判')) {
        judgments.push({model:input.model,data:JSON.parse(input.messages[1].content)});
        return {text:await decision,toolCalls:[]};
      }
      if (input.messages.some(message => Array.isArray(message.content))) {
        if (input.privateChannelImages && !input.model) {
          nativeCalls.push(input);
          if (nativeError) throw nativeError;
          return {text:'模拟直接看到了图', toolCalls:[], usage:{}};
        }
        visionRequests.push(input);
        if (truncateCaption || visionRequests.length <= 2) return {text:'主体特征：', finish_reason:'length', toolCalls:[], usage:{}};
        return { text:'模拟图像观察：红色标记', toolCalls:[], usage:{} };
      }
      calls.push(input.messages.map(m => m.content).join('\n'));
      if (blockNextChat) {
        const gate = blockNextChat;
        blockNextChat = undefined;
        await gate;
      }
      return { text: chatReply, toolCalls: [], usage: { prompt_tokens: 15, completion_tokens: 4 } };
    };
    url = 'http://127.0.0.1:' + app.web.server.address().port;
    cookie = (await fetch(url + '/api/login', { method:'POST', body:'{}' })).headers.get('set-cookie').split(';')[0];
  }
  t.after(async () => { await app?.close(); });
  const request = (path, form) => fetch(url + path, { headers: { Cookie: cookie }, redirect: 'manual',
    ...(form && { method: 'POST', body: new URLSearchParams(form) }) });
  await open(); // Load the unmodified production entry first, with networking disabled by default.
  assert.equal((await fetch(url + settings)).status, 401);
  assert.deepEqual(await (await request('/plugins/discord/voice-rooms',{rooms:channel})).json(),{online:false,rooms:[]});
  assert.equal((await fetch(url+'/plugins/discord/channel-list')).status,401);
  assert.deepEqual(await (await request('/plugins/discord/channel-list')).json(),{online:false,channels:[]});
  const freshSettings = await (await request(settings)).text();
  assert.match(freshSettings, /连接已关闭/);
  assert.match(freshSettings, /id="first-guide" open/);
  assert.match(freshSettings, /value="dm" selected>仅私聊/);
  assert.match(freshSettings, /value="line" selected>仅按换行/);
  assert.match(freshSettings, /value="natural" selected>自然参与/);
  assert.match(freshSettings, /<input name="social_naturalListening"[^>]*checked/);
  assert.match(freshSettings, /name="callVolume"[^>]+value="100"/);
  assert.match(freshSettings, /name="dmDebounce" type="checkbox" checked/);
  assert.match(freshSettings, /name="channelMerge" type="checkbox" checked/);
  assert.match(freshSettings, /name="dmQuietMs"[^>]+value="1500"/);
  assert.match(freshSettings, /value="auto" selected>自动（优先直看）/);
  assert.equal((await request('/plugins/discord/save', { revision:'', enabled:'on', persona:'whale', owner:'123' })).status, 400);
  const languageRoute='/plugins/discord/language';
  assert.equal((await request(languageRoute,{revision:'',language:'invalid'})).status,400);
  assert.equal((await request(languageRoute,{revision:'',language:'en'})).status,200);
  const firstEnglish=await (await request(settings)).text();
  assert.match(firstEnglish,/<html lang="en">/);
  assert.match(firstEnglish,/What would you like to learn about/);
  assert.match(firstEnglish,/id="first-guide" open/);
  assert.equal((await request(languageRoute,{revision:'',language:'zh-CN'})).status,400);
  const englishRevision=hidden(firstEnglish,'revision');
  await app.close();
  await open();
  const reopened=await (await request(settings)).text();
  assert.match(reopened,/<html lang="en">/);
  assert.match(reopened,/id="first-guide" open/);
  assert.match(reopened,/value="natural" selected>Join naturally/);
  assert.match(reopened,/<input name="social_naturalListening"[^>]*checked/);
  const bad=await request('/plugins/discord/save',{revision:englishRevision,persona:'whale',owner:'123'});
  assert.equal(bad.status,400);
  assert.match(await bad.text(),/Check the persona, user ID and channel IDs/);
  assert.equal((await request(languageRoute,{revision:englishRevision,language:'zh-CN'})).status,200);
  const restored=await (await request(settings)).text();
  assert.match(restored,/<html lang="zh-CN">/);
  const setupSave = await request('/plugins/discord/save',{revision:hidden(restored,'revision'),persona:'whale',imageMode:'auto'});
  assert.equal(setupSave.status,303,await setupSave.text());
  const afterSetup = await (await request(settings)).text();
  assert.match(afterSetup,/class="shortcuts">[\s\S]*?id="first-guide">\s*<summary><span>使用指南<\/span>/);
  assert.doesNotMatch(afterSetup,/想先了解哪些功能|先在下方填写 Token/);
  const firstConfig=JSON.parse(await readFile(join(folder,'data/config.json'),'utf8'));
  assert.equal(firstConfig.autoImageLimits,true);
  assert.equal(firstConfig.callOnName,false);
  assert.equal(firstConfig.callPauseMs,1600);
  assert.equal(firstConfig.callEarlyStt,false);
  assert.equal(firstConfig.social.naturalListening,true);
  assert.equal(firstConfig.social.groupListening,true);
  assert.equal(firstConfig.social.callGestures,false);
  assert.equal(firstConfig.bubbles.scope,'dm');
  assert.equal(firstConfig.enabled,false);
  for (const [input,expected] of [[{earlySttSettings:'1',callEarlyStt:'on'},true],[{},true],[{earlySttSettings:'1'},false]]) {
    const page=await (await request(settings)).text();
    const saved=await request('/plugins/discord/save',{revision:hidden(page,'revision'),persona:'whale',imageMode:'auto',...input});
    assert.equal(saved.status,303);
    const config=JSON.parse(await readFile(join(folder,'data/config.json'),'utf8'));
    assert.equal(config.callEarlyStt,expected);
    const html=await (await request(settings)).text();
    assert.equal(/name="callEarlyStt"[^>]*checked/.test(html),expected);
  }
  await app.close();
  // Swap only the client factory for an in-process Gateway/REST double in the isolated fixture.
  await writeFile(join(folder, 'index.ts'), `
    import { EventEmitter } from 'node:events';
    import { startPlugin } from './plugin.mjs';
    export async function apply(ctx) {
      let client, onSpeaker, holdNext = false, finishAudio, stopped = 0;
      const roomId = '100000000000001234';
      const states = new Map([['${owner}',{id:'${owner}',channelId:roomId}]]);
      const members = new Map();
      const guild = {id:'${server}',name:'测试服务器',available:true,voiceStates:{cache:states},members:{cache:members}};
      const joined = [], played = [], volumes = [], pauses = [];
      let noise = false;
      function speechSample(friend) {
        const length = 320*(friend ? 16 : 14);
        const audio = Buffer.alloc(44+length*2);
        audio.write('RIFF'); audio.write('WAVE',8);
        if (!noise) for(let i=0;i<length;i++) {
          const t = i*Math.PI*2*168/16000;
          audio.writeInt16LE(Math.round(Math.sin(i*Math.PI/length)*(2700*Math.sin(t)+1600*Math.sin(2*t)+1500*Math.sin(3*t))),44+2*i);
        }
        noise=false;
        return audio;
      }
      const sent = [], commandReplies = [], typing = [], reactions = [];
      ctx.provide('discord-test', { emit(packet) { client.emit('raw', packet); }, speak(id){onSpeaker?.(id);},
        noise(id){noise=true; onSpeaker?.(id);}, played:()=>played, pauses:()=>pauses, volumes:()=>volumes, joined:()=>joined, holdAudio(){holdNext=true;}, finishAudio(){finishAudio?.();},
        playbackStatus:()=>({playing:Boolean(finishAudio),stopped}), nickname(name) {
          if (name === null) members.delete('${owner}');
          else members.set('${owner}',{nickname:name,user:{id:'${owner}',globalName:'测试显示名'}});
        }, signals(next){Object.assign(states.get('${owner}'),next);}, pairSpeak(){ onSpeaker?.('${owner}'); onSpeaker?.('${friend}'); }, visitor(id='${friend}',channelId=roomId) {
          const next = {id,channelId,guild};
          members.set(id,{nickname:'港口月亮',user:{id}});
          const previous = states.get(id)?.channelId;
          states.set(next.id,next);
          client.emit('voiceStateUpdate',{channelId:previous,guild},next);
        }, sent: () => sent, reactions: () => reactions, typing: () => typing, commandReplies: () => commandReplies });
      await startPlugin(ctx, () => {
        client = new EventEmitter(); client.user={id:'${bot}'};
        guild.emojis={cache:new Map([['${friend}',{name:'happyfish',id:'${friend}',available:true,animated:true}]])};
        client.guilds={cache:new Map([['${server}',guild]])};
        client.login = async () => client.emit('raw', { t:'READY', d:{ user:{ bot:true, id:'${bot}' } } });
        client.destroy = async () => {};
        let firstLookup = true;
        client.channels = {cache:new Map([[roomId,{type:2,name:'语音大厅',guild}],
          ['${channel}',{id:'${channel}',type:0,name:'闲聊',guild,permissionsFor:()=>({has:()=>true}),isTextBased:()=>true}]]), async fetch(id) {
          if(id===roomId) return {id,type:2,guild,permissionsFor:()=>({has:()=>true})};
          if (firstLookup) { firstLookup = false; await new Promise(resolve => setTimeout(resolve,100)); }
          return {id, guildId:'${server}',parentId:'${channel}',isThread:()=>id==='${thread}'}; }};
        client.rest = { async get(path) {
            if (path==='/users/${friend}') return {id:'${friend}',username:'guest-account',global_name:'好友资料'};
            if (path==='/channels/${channel}/messages') return [{
              type:0,author:{id:'${friend}',username:'海狮'},content:'约好周六去滑冰',
              attachments:[{id:'${friend}',content_type:'image/png',size:68,
                url:'https://cdn.discordapp.com/attachments/${channel}/${friend}/photo.png'}],
              id:String(BigInt(Date.now()-1420070400000)<<22n),channel_id:'${channel}',guild_id:'${server}'}];
            if (path==='/channels/${dmChannel}/messages/${friend}')
              return {id:'${friend}',channel_id:'${dmChannel}',author:{id:'${bot}'},content:'补回的老消息'};
            return [];
          }, async put(path) { reactions.push(path); },
          async patch(path, {body}) { commandReplies.push(body.content); },
          async post(path, {body,files}) {
          if (path === '/applications/${bot}/commands') return {id:'${commandId}'};
          if (path.startsWith('/interactions/')) return;
          if (path.endsWith('/typing')) { typing.push(path); return; }
          if (path === '/users/@me/channels') return { type:1, id:'${dmChannel}', recipients:[{id:body.recipient_id}] };
          sent.push({path, body, ...(files && {audio:files[0].data.toString("base64")})});
          return { id:'${dmChannel}', channel_id:path.split('/')[2] };
        } };
        return client;
      }, async url => url.pathname.endsWith(".ogg") ? new Response(Buffer.from("${audio64}","base64")) : url.pathname.includes("/swatch-")
        ? new Response(Buffer.from(${JSON.stringify(swatches.map(b=>b.toString('base64')))}[Number(url.pathname.split("swatch-")[1].split(".")[0])-1], "base64"))
        : url.pathname.endsWith("large.png") ? new Response(Buffer.concat([Buffer.from("89504e470d0a1a0a","hex")], 5 * 1024 * 1024)) : url.pathname.endsWith(".gif") ? new Response("GIF89a") : new Response(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/96kAAAAASUVORK5CYII=", "base64")), async()=>({connectRoom(room,group,signal){
        joined.push(room.id);
        signal.addEventListener('abort',()=>{onSpeaker=null;joined.push('left');});
        return {ready:async()=>{},onSpeaker(fn){onSpeaker=fn;},capture:async (id,signal,pause)=>{pauses.push(pause);if(id==='${owner}') await new Promise(resolve=>setTimeout(resolve,50)); return speechSample(id==='${friend}');},
          isPlaying:()=>Boolean(finishAudio),play:async (audio,delivery,volume,timing)=>{
            volumes.push(volume);
            const bytes=Buffer.isBuffer(audio) ? audio : Buffer.concat(await Array.fromAsync(audio));
            timing?.decoded();
            timing?.packet();
            played.push(bytes.toString('base64'));
            if (!holdNext) return;
            holdNext=false;
            await new Promise((resolve,reject)=>{
              const stop=()=>{stopped++;finishAudio=null;reject(delivery.reason);};
              finishAudio=()=>{delivery.removeEventListener('abort',stop);finishAudio=null;resolve();};
              delivery.addEventListener('abort',stop,{once:true});
            });
          }};
      }}));
    }`);
  // Migrate a saved pre-mode configuration without changing the owner's image preference.
  await mkdir(join(folder, 'data'), {recursive:true});
  const configFile = join(folder, 'data/config.json');
  await writeFile(configFile, JSON.stringify({imageModel:''}));
  await open();
  assert.match(await (await request(settings)).text(), /value="off" selected>关闭/);
  await app.close();
  await writeFile(configFile, JSON.stringify({imageModel:'chat'}));
  await open();
  assert.match(await (await request(settings)).text(), /value="describe" selected>始终转述/);
  const save = { dmQuietMs:'600', revision: '', enabled:'on', token:'offline-only-synthetic-token', persona:'whale', imageModel:'chat', owner, channels:channel+'\n'+thread };
  const saved = await request('/plugins/discord/save', save);
  assert.equal(saved.status, 303, await saved.text());
  const html = await (await request(settings)).text();
  assert.match(html,/id="first-guide">\s*<summary><span>使用指南<\/span>/);
  assert.doesNotMatch(html,/私聊默认等你停下|也已默认开启/);
  assert.match(html,/value="off" selected>关闭<\/option><option value="dm"/);
  assert.match(html, /已连接/);
  assert.doesNotMatch(html,/<input name="social_naturalListening"[^>]*checked/);
  assert.ok(!html.includes(save.token));
  assert.equal((await request('/plugins/discord/save', save)).status, 400);
  const binding = { revision:hidden(html, 'revision'), account:bot };
  const statusPath = '/plugins/discord/status';
  assert.equal((await fetch(url + statusPath)).status, 401);
  const stateResponse = await request(statusPath);
  assert.equal(stateResponse.headers.get('cache-control'), 'no-store');
  const state = await stateResponse.json();
  assert.deepEqual(state, {status:'已连接', lastError:'', online:true, enabled:true, account:bot, canBind:true});
  const reconnectPath = '/plugins/discord/reconnect';
  const jsonReconnect = await fetch(url + reconnectPath, {method:'POST', redirect:'manual',
    headers:{Cookie:cookie, Accept:'application/json'}, body:new URLSearchParams({revision:binding.revision})});
  assert.equal(jsonReconnect.status, 200);
  assert.equal((await jsonReconnect.json()).enabled, true);
  assert.equal((await request(reconnectPath, {revision:'stale'})).status, 409);
  assert.equal((await request(reconnectPath, {revision:binding.revision})).status, 303);
  assert.equal(hidden(await (await request(settings)).text(), 'revision'), binding.revision);
  const web = await app.sessions.current();
  await app.channels.web(web, '网页私信暗号', () => {});
  const preview = await (await request('/plugins/discord/binding', { ...binding, action:'preview' })).text();
  const form = { ...binding, old:hidden(preview, 'old'), target:hidden(preview, 'target'), action:'bind' };
  assert.equal(form.target, web);
  assert.equal((await request('/plugins/discord/binding', form)).status, 200);
  assert.equal((await request('/plugins/discord/binding', form)).status, 409);
  const service = () => app.runtime.services.get('discord-test').value;
  const dm = { id:'100000000000000008', type:0, channel_id:dmChannel, author:{id:owner, username:'一'}, content:'私信继续' };
  const send = data => service().emit({ t:'MESSAGE_CREATE', d:data });
  await Promise.all([send(dm),send(dm)]);
  await until(async () => (await service().sent()).length === 1);
  assert.equal(calls.length, 2);
  assert.match(calls.at(-1), /网页私信暗号/);
  const group = { ...dm, guild_id:server, channel_id:channel, mentions:[{ id:bot }], id:'100000000000000009',
    content:'<@'+bot+'> 频道第一句' };
  await send(group);
  await until(async () => (await service().sent()).length === 2);
  assert.doesNotMatch(calls.at(-1), /网页私信暗号|私信继续/);
  const followup = { ...group, type:19, id:'100000000000000010', author:{id:friend, username:'二'},
    content:'<@'+bot+'> 频道第二句', message_reference:{message_id:group.id, channel_id:channel},
    referenced_message:{...group, content:'被引用的专属句子'} };
  await Promise.all([send(followup), send(followup)]);
  await until(async () => (await service().sent()).length === 3);
  assert.match(calls.at(-1), /频道第一句/);
  assert.match(calls.at(-1), new RegExp(friend));
  assert.match(calls.at(-1), /被引用的专属句子/);
  await send({ ...group, id:'100000000000000011', channel_id:thread, content:'<@'+bot+'> 讨论串第一句' });
  await until(async () => (await service().sent()).length === 4);
  assert.doesNotMatch(calls.at(-1), /频道第一句|频道第二句|网页私信暗号|被引用的专属句子/);
  const invoke = async (action, channelId, permissions, expected) => {
    const before = (await service().commandReplies()).length;
    await service().emit({ t:'INTERACTION_CREATE', d:{
      id:'100000000000000030', type:2, application_id:bot, token:'synthetic-interaction',
      channel_id:channelId, guild_id:server, member:{user:{id:friend}, permissions},
      data:{type:1, id:commandId, name:'whale', options:[{type:1, name:action}]}
    }});
    const message = await until(async () => (await service().commandReplies())[before]);
    assert.match(message, expected);
  };
  await invoke('pause', channel, '0', /需要/);
  await invoke('status', channel, '0', /直接 @/);
  await invoke('pause', dmChannel, '16', /未在/);
  await invoke('pause', channel, '16', /已暂停/);
  await invoke('status', thread, '0', /直接 @/);
  await invoke('status', channel, '0', /已暂停/);
  await app.close();
  await open();
  await invoke('status', channel, '0', /已暂停/);
  await send({ ...group, id:'100000000000000031', content:'<@'+bot+'> 暂停期间' });
  const countBefore = calls.length;
  await send(dm);
  await send({ ...dm, id:'100000000000000012', content:'重启后继续' });
  await until(async () => (await service().sent()).length === 1);
  assert.equal(calls.length, countBefore + 1);
  assert.match(calls.at(-1), /私信继续/);
  await invoke('resume', channel, '8', /已恢复/);
  await send({ ...group, id:'100000000000000032', content:'<@'+bot+'> 恢复之后' });
  await until(async () => (await service().sent()).length === 2);
  assert.match(calls.at(-1), /恢复之后/);
  assert.doesNotMatch(calls.at(-1), /暂停期间/);
  const fresh = suffix => ((BigInt(Date.now() - 1420070400000) << 22n) + BigInt(suffix)).toString();
  const imgId = fresh(39);
  const media = {type:0, channel_id:dmChannel, id:fresh(40), author:dm.author, content:'',
    attachments:[{id:imgId, content_type:'image/png', size:74, url:'https://cdn.discordapp.com/attachments/'+dmChannel+'/'+imgId+'/photo.png?ex=test'}]};
  media.attachments[0].size = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/96kAAAAASUVORK5CYII=', 'base64').length;
  // Slow fixture I/O can trigger the regular 300 ms typing indicator on earlier replies.
  const beforeImageTyping = (await service().typing()).length;
  const beforeImage = calls.length;
  await send(media);
  await until(async () => (await service().sent()).length === 3);
  assert.deepEqual((await service().typing()).slice(beforeImageTyping), ['/channels/'+dmChannel+'/typing']);
  assert.equal(calls.length, beforeImage);
  assert.deepEqual(visionRequests.map(call => call.max_tokens), [2000, 4000]);
  await Promise.all([send(media), send(media)]);
  await until(async () => (await service().sent()).length === 4);
  assert.equal(visionRequests.length, 3);
  assert.equal(calls.length, beforeImage + 1);
  assert.match(calls.at(-1), /红色标记/);
  assert.doesNotMatch(calls.at(-1), /主体特征/);
  assert.doesNotMatch(calls.at(-1), /base64|cdn\.discordapp/);
  await app.close(); await open();
  await send(media);
  await send({ ...dm, id:'100000000000000041', content:'再说说那张图' });
  await until(async () => (await service().sent()).length === 1);
  assert.equal(visionRequests.length, 3);
  assert.match(calls.at(-1), /红色标记/);
  // REST can confirm before the host finishes committing the turn receipt.
  const confirmed = await until(async()=>{
    const html=await (await request('/plugins/discord/binding', { ...binding, action:'preview' })).text();
    return html.includes('私信等待或处理中') ? undefined : html;
  });
  assert.equal(hidden(confirmed, 'old'), web);
  const reset = await request('/plugins/discord/binding', { ...binding, old:web, action:'independent' });
  assert.equal(reset.status, 200, await reset.text());

  const beforeHintsTyping = (await service().typing()).length;
  const file = attachments => ({...media, attachments});
  const gif = file([{...media.attachments[0],url:media.attachments[0].url.replace('photo.png','photo.gif'),content_type:'image/gif',size:6}]);
  const beforeHints = calls.length;
  await send({...gif, author:{id:friend}});
  await send({...group, content:'', attachments:gif.attachments});
  await send({...gif, id:fresh(42)});
  await until(async () => (await service().sent()).length === 2);
  assert.match((await service().sent()).at(-1).body.content, /转成 PNG/);
  assert.equal(calls.length, beforeHints);
  const currentForm = await (await request(settings)).text();
  assert.equal((await request('/plugins/discord/save', {...save, revision:hidden(currentForm,'revision'), imageModel:''})).status, 303);
  await send({...media, id:fresh(43)});
  await until(async () => (await service().sent()).length === 3);
  assert.match((await service().sent()).at(-1).body.content, /图片识别已关闭/);
  // GIF inspection emits immediately. A disabled image alone must not trigger typing.
  const dmTyping='/channels/'+dmChannel+'/typing';
  assert.deepEqual((await service().typing()).slice(beforeHintsTyping),[dmTyping]);
  // A caption is a regular text turn. Hold it past the 300 ms threshold deterministically.
  const textGate=Promise.withResolvers();
  blockNextChat=textGate.promise;
  try {
    await send({...media, id:fresh(44), content:'这段文字照常处理'});
    await until(async () => (await service().typing()).length===beforeHintsTyping+2);
  } finally { textGate.resolve(); }
  await until(async () => (await service().sent()).length === 5);
  assert.match(calls.at(-1), /这段文字照常处理/);
  assert.equal(calls.length, beforeHints + 1);
  assert.equal(visionRequests.length, 3);
  assert.deepEqual((await service().typing()).slice(beforeHintsTyping),[dmTyping,dmTyping]);

  const latest = await (await request(settings)).text();
  assert.equal((await request('/plugins/discord/save', {...save, revision:hidden(latest,'revision'),
    channels:channel, inheritThreads:'on', replyIntent:'on', imageTimeout:'180', imageReasoning:'model'})).status, 303);
  const after = (await service().sent()).length;
  const threadImage = {...media, id:fresh(45), guild_id:server, channel_id:thread, type:19,
    message_reference:{message_id:imgId,channel_id:thread}, referenced_message:{id:imgId,channel_id:thread,author:{id:bot},content:'对比一下？'},
    attachments:Array.from({length:9}).map(() => ({...media.attachments[0],filename:'image.png',content_type:'image/webp',url:media.attachments[0].url.replace(dmChannel,thread)}))};
  const secondThreadMessage = {...threadImage, id:fresh(47), content:'补充一下，先看第一张', attachments:[]};
  await send(threadImage);
  await send(secondThreadMessage);
  await until(async () => (await service().sent()).length === after + 2);
  const ordered = (await service().sent()).slice(after).map(item=>item.body.message_reference.message_id);
  assert.deepEqual(ordered,[threadImage.id,secondThreadMessage.id]);
  assert.equal((await service().sent()).at(-1).path, '/channels/'+thread+'/messages');
  assert.equal(visionRequests.at(-1).messages[1].content.filter(p=>p.type==='image_url').length, 9);
  assert.ok(visionRequests.at(-1).messages[1].content.filter(p=>p.type==='image_url').every(p=>p.image_url.url.startsWith('data:image/png;base64,')));
  assert.match(calls.at(-1), /【图片转述】/);
  await invoke('pause', thread, '16', /已暂停/);
  await send({...threadImage,id:fresh(46)});
  await invoke('status', thread, '0', /已暂停/);
  assert.equal((await service().sent()).length, after + 2);

  const finalForm = await (await request(settings)).text();
  await request('/plugins/discord/save', {...save, revision:hidden(finalForm,'revision'), imageModel:'vision'});
  const baseline = (await service().sent()).length;
  await send({...media,id:fresh(60)});
  await until(async () => (await service().sent()).length === baseline + 1);
  assert.match(calls.at(-1), /【图片转述】图1是蓝色/);
  assert.equal(observed[0].reasoning_effort, 'none');
  assert.equal(observed[0].max_tokens, 2000);
  await send({...media,id:fresh(61)});
  await until(async () => (await service().sent()).length === baseline + 2);
  assert.equal(observed.length, 2);
  assert.equal(visionRequests.at(-1).model, 'vision');
  assert.match(calls.at(-1), /红色标记/);

  const large = {...media.attachments[0], size:2097153};
  const mixed = {...media, id:fresh(70), attachments:[media.attachments[0],large,media.attachments[0]]};
  const chatCount = calls.length;
  await send(mixed);
  await until(async () => (await service().sent()).length === baseline + 4);
  assert.match((await service().sent())[baseline + 2].body.content, /图2超过 2 MiB/);
  assert.deepEqual(observed.at(-1).messages[1].content.filter(p=>p.type==='text').slice(1).map(p=>p.text), ['图1','图3']);
  assert.match(calls.at(-1), /图2超过 2 MiB，未送入识图模型/);
  await send(mixed);
  const allLarge = {...media,id:fresh(71),attachments:[large,large,large]};
  await send(allLarge);
  await until(async () => (await service().sent()).length === baseline + 5);
  assert.match((await service().sent()).at(-1).body.content, /图1、图2、图3超过/);
  assert.equal(calls.length, chatCount + 1);
  await send({...allLarge,id:fresh(72),content:'另一个文字问题'});
  await until(async () => (await service().sent()).length === baseline + 7);
  assert.match(calls.at(-1),/另一个文字问题/);
  assert.match(calls.at(-1),/本次没有图片识别结果/);
  const revision = async () => hidden(await (await request(settings)).text(), 'revision');
  const limitPath = '/plugins/discord/image-limit';
  const original = await revision();
  for (const limitMiB of ['', 'NaN', '-2', '0.01', '32.1']) {
    assert.equal((await request(limitPath, {revision:original, model:'vision', limitMiB})).status, 400);
  }
  assert.equal((await request(limitPath, {revision:original, model:'missing', limitMiB:'8'})).status, 400);
  assert.equal((await request(limitPath, {revision:original, model:'vision', limitMiB:'4'})).status, 303);
  assert.equal((await request(limitPath, {revision:original, model:'chat', limitMiB:'8'})).status, 400);
  assert.equal((await request(limitPath, {revision:await revision(), model:'chat', limitMiB:'8'})).status, 303);

  const fiveMiB = {...large, size:5 * 1024 * 1024, url:large.url.replace('photo.png','large.png')};
  const sendLarge = suffix => send({...media,id:fresh(suffix),attachments:[fiveMiB]});
  await sendLarge(73);
  await until(async () => (await service().sent()).length === baseline + 8);
  assert.match((await service().sent()).at(-1).body.content, /图1超过 4 MiB/);

  assert.equal((await request('/plugins/discord/save', {...save, revision:await revision(), imageModel:'chat'})).status, 303);
  await app.close(); await open();
  const reloaded = await (await request(settings)).text();
  for (const [model, limit] of [['chat',8], ['vision',4]]) {
    const form = reloaded.split('<form ').find(f => f.includes('name="model" value="'+model+'"'));
    assert.ok(form?.includes('required value="'+limit+'"'));
  }
  await sendLarge(74);
  await until(async () => (await service().sent()).length === 1);
  const visionCall = visionRequests.at(-1);
  assert.equal(visionCall.model, 'chat');
  const dataUrl = visionCall.messages[1].content.find(part => part.type === 'image_url').image_url.url;
  assert.equal(Buffer.from(dataUrl.split(',')[1], 'base64').length, fiveMiB.size);

  assert.equal((await request(limitPath, {revision:await revision(), model:'vision', limitMiB:'8'})).status, 303);
  const setAuto = async model => {
    const response = await request('/plugins/discord/save', {...save, revision:await revision(), imageModel:model, imageMode:'auto', imageReasoning:'model'});
    assert.equal(response.status, 303, await response.text());
    await until(async () => (await (await request(statusPath)).json()).online);
  };
  const sendAndRead = async packet => {
    const before = (await service().sent()).length;
    await send(packet);
    await until(async () => (await service().sent()).length > before);
    return (await service().sent()).at(-1).body.content;
  };
  await setAuto('vision');
  const beforeMixed = visionRequests.length;
  await sendAndRead({...media,id:fresh(81),content:'比较这两张照片',attachments:[media.attachments[0], fiveMiB]});
  const parts = visionRequests.at(-1).messages[1].content;
  assert.equal(visionRequests.length,beforeMixed + 1);
  const labels = parts.filter(p => p.type === 'text').slice(1).map(p => p.text);
  if (modelHttp.ModelImageInputUnsupportedError) {
    assert.deepEqual(labels, ['图2']);
    assert.equal(nativeCalls.length,1);
    const mixed = nativeCalls[0].messages.find(m => Array.isArray(m.content)).content;
    assert.equal(mixed.filter(p => p.type === 'image_url').length,1);
    assert.match(mixed[0].text, /比较这两张照片/);
    assert.match(mixed[0].text, /【图片转述】/);
    assert.match(mixed[0].text, /原图依次是图1/);

    nativeError = new modelHttp.ModelImageInputUnsupportedError('unsupported image input');
    assert.equal(await sendAndRead({...media,id:fresh(82),content:'这个是什么'}), '模拟回复');
    assert.equal(visionRequests.length,beforeMixed + 2);
    assert.equal(visionRequests.at(-1).messages[1].content[0].text, '这个是什么');
    assert.match(calls.at(-1), /渠道辅助识图/);
    assert.deepEqual((await (await request(statusPath)).json()).imageReport, {original:[],described:[1],skipped:[]});
    nativeError = Error('429');
    assert.match(await sendAndRead({...media,id:fresh(83)}), /主模型未能完成看图/);
    assert.equal(visionRequests.length,beforeMixed + 2);
    const failedNative = (await (await request(statusPath)).json()).imageReport;
    assert.deepEqual(failedNative.skipped,[1]);
    assert.match(failedNative.skippedText,/图1 · 主模型未能完成本轮回复/);
    nativeError = new modelHttp.ModelImageInputUnsupportedError('unsupported image input');
    truncateCaption = true;
    await sendAndRead({...media,id:fresh(86)});
    const failedCaption = (await (await request(statusPath)).json()).imageReport;
    assert.deepEqual(failedCaption.original,[]);
    assert.match(failedCaption.skippedText,/图1 · 图片识别结果被截断/);
    truncateCaption = false;
    nativeError = undefined;
    await setAuto('');
    assert.equal(await sendAndRead({...media,id:fresh(84)}), '模拟直接看到了图');
    const only = nativeCalls.at(-1).messages.find(m => Array.isArray(m.content)).content;
    assert.doesNotMatch(only[0].text,/请看看这张图/);
    assert.equal(visionRequests.length,beforeMixed + 4);
  } else {
    assert.deepEqual(labels,['图1','图2']);
    assert.equal(nativeCalls.length,0);
    await setAuto('');
    assert.match(await sendAndRead({...media,id:fresh(85)}), /宿主需要辅助模型/);
  }

  const policy = {...save, dmQuietMs:'300', dmDebounce:'on', channelMerge:'on', imageMode:'auto', imageModel:'vision', imageReasoning:'model'};
  for (const bad of ['', '99', '101.5', '5001', 'hello']) {
    assert.equal((await request('/plugins/discord/save', {...policy, revision:await revision(), dmQuietMs:bad})).status,400);
  }
  assert.equal((await request('/plugins/discord/save', {...policy, revision:await revision()})).status,303);
  await app.close(); await open();
  const preferences = await (await request(settings)).text();
  assert.match(preferences,/name="dmQuietMs"[^>]+value="300"/);
  let chatBefore = calls.length;
  const burst = ['分段甲','分段乙','分段丙'].map((content,i) => ({...dm,id:fresh(100+i),content}));
  for (const packet of burst) {
    await send(packet);
    await delay(115);
    assert.equal(calls.length,chatBefore);
  }
  await until(async () => (await service().sent()).length === 1);
  assert.equal(calls.length,chatBefore + 1);
  assert.match(calls.at(-1),/分段甲[\s\S]*分段乙[\s\S]*分段丙/);
  assert.equal((await service().sent())[0].body.message_reference.message_id,burst[0].id);

  // Replay a merged member by itself after restart, followed by a genuinely new message.
  await app.close(); await open();
  chatBefore = calls.length;
  await send(burst[1]);
  await send({...dm,id:fresh(104),content:'下一问'});
  await until(async () => (await service().sent()).length === 1);
  assert.equal(calls.length,chatBefore + 1);
  assert.match(calls.at(-1),/下一问/);

  const beforePhoto = (await service().sent()).length;
  const beforeAux = visionRequests.length;
  const beforeNative = nativeCalls.length;
  const pictures = swatches.map((bytes,i) => {
    const id = fresh(200+i);
    return {id,content_type:'image/png',filename:'swatch-'+(i+1)+'.png',size:bytes.length,
      url:'https://cdn.discordapp.com/attachments/'+dmChannel+'/'+id+'/swatch-'+(i+1)+'.png'};
  });
  const dataUrls = swatches.map(b => 'data:image/png;base64,'+b.toString('base64'));
  const imageUrls = parts => parts.filter(p=>p.type==='image_url').map(p=>p.image_url.url);
  const nativeParts = () => nativeCalls.at(-1).messages.flatMap(m=>Array.isArray(m.content)?m.content:[]);
  await send({...media,id:fresh(105),attachments:pictures});
  await delay(80);
  await send({...dm,id:fresh(106),content:'只看右下角'});
  await until(async () => (await service().sent()).length === beforePhoto+1);
  if (modelHttp.ModelImageInputUnsupportedError) {
    assert.equal(nativeCalls.length, beforeNative+1);
    assert.deepEqual(imageUrls(nativeParts()), dataUrls);
    assert.ok(nativeCalls.at(-1).messages.some(m => typeof m.content === 'string' && m.content.includes('只看右下角')));
  } else {
    assert.equal(visionRequests.length,beforeAux+1);
    assert.match(visionRequests.at(-1).messages[1].content[0].text,/只看右下角/);
  }

  const validIndices = [0,1,2,3,5,6,7,8];
  const beforeBroken = (await service().sent()).length;
  const mixedAlbum = pictures.map((picture,i) => i===4 ? {...picture,url:picture.url.replace('swatch-5.png','invalid.gif')} : picture);
  const albumMessage = {...media,id:fresh(120),attachments:mixedAlbum};
  await send(albumMessage);
  await delay(80);
  const question = '比较第一张和第九张的颜色';
  await send({...dm,id:fresh(121),content:question});
  await until(async () => (await service().sent()).length >= beforeBroken+2);
  const responses = (await service().sent()).slice(beforeBroken);
  assert.equal(responses.length,2);
  assert.equal(responses.filter(row=>row.body.content.includes('图5的文件头')).length,1);
  assert.ok(responses.every(row=>row.body.message_reference.message_id===albumMessage.id));
  if (modelHttp.ModelImageInputUnsupportedError) {
    assert.equal(nativeCalls.length,beforeNative+2);
    assert.deepEqual(imageUrls(nativeParts()),validIndices.map(i=>dataUrls[i]));
    assert.ok(nativeParts().some(part=>part.text?.includes('原图依次是图1、图2、图3、图4、图6、图7、图8、图9')));
    assert.ok(nativeCalls.at(-1).messages.some(m=>typeof m.content==='string' && m.content.includes(question)));
  } else {
    assert.equal(visionRequests.length,beforeAux+2);
    const parts = visionRequests.at(-1).messages[1].content;
    assert.deepEqual(imageUrls(parts),validIndices.map(i=>dataUrls[i]));
    assert.deepEqual(parts.filter(p=>p.type==='text').slice(1).map(p=>p.text),validIndices.map(i=>'图'+(i+1)));
    assert.ok(parts[0].text.includes(question));
  }

  const report = (await (await request(statusPath)).json()).imageReport;
  const ids = validIndices.map(i => i+1);
  const {skippedText, ...routes} = report;
  assert.match(skippedText, /图5 · 文件头无法识别/);
  assert.deepEqual(routes, modelHttp.ModelImageInputUnsupportedError
    ? {original:ids, described:[], skipped:[5]}
    : {original:[], described:ids, skipped:[5]});
  assert.match(await (await request(settings)).text(), /id="report-skipped">图5 · 文件头无法识别/);
  // A channel starts without the private timer. Keep generation open while a supplement arrives.
  let releaseChat;
  blockNextChat = new Promise(resolve => { releaseChat = resolve; });
  const beforeChannel = (await service().sent()).length;
  chatBefore = calls.length;
  const head = {...group,id:fresh(110),content:'<@'+bot+'> 开始频道测试'};
  const follow = {...head,id:fresh(111),content:'<@'+bot+'> 再补一句'};
  await send(head);
  await until(() => calls.length > chatBefore);
  await send(follow);
  await delay(150);
  releaseChat();
  await until(async () => (await service().sent()).length === beforeChannel + 1);
  assert.match(calls.at(-1),/再补一句/);
  assert.equal((await service().sent()).at(-1).body.message_reference.message_id,head.id);

  // Saving only the duration must not tear down a waiting DM or reset the client.
  assert.equal((await request('/plugins/discord/save', {...policy, revision:await revision(), dmQuietMs:'2000'})).status,303);
  const timingRevision = await revision();
  const beforeSave = (await service().sent()).length;
  chatBefore = calls.length;
  await send({...dm,id:fresh(114),content:'调时间之前'});
  assert.equal((await request('/plugins/discord/save', {...policy, revision:timingRevision, dmQuietMs:'120'})).status,303);
  await send({...dm,id:fresh(115),content:'调时间之后'});
  await until(async () => (await service().sent()).length === beforeSave + 1);
  assert.equal(calls.length,chatBefore+1);
  assert.match(calls.at(-1),/调时间之前[\s\S]*调时间之后/);
  assert.match(await (await request(settings)).text(),/name="dmQuietMs"[^>]+value="120"/);

  const voice = {...dm, flags:8192, content:'', id:fresh(200), attachments:[{id:owner, size:200,
    url:'https://cdn.discordapp.com/attachments/'+dmChannel+'/'+owner+'/voice.ogg',content_type:'audio/ogg'}]};
  assert.match(await sendAndRead(voice), /私信语音转写已关闭/);
  assert.equal(speechRequests.length,0);
  assert.equal((await request('/plugins/discord/save',{...policy,sttModel:'chat',revision:await revision()})).status,400);
  assert.equal((await request('/plugins/discord/save',{...policy,sttModel:'speech',revision:await revision()})).status,303);
  assert.match(await (await request(settings)).text(),/value="speech" selected>Test Speech/);
  await send({...voice,id:fresh(201),author:{id:friend}});
  await send({...voice,id:fresh(202),guild_id:server,channel_id:channel});
  await delay(400);
  assert.equal(speechRequests.length,0);
  const spoken = {...voice,id:fresh(203)};
  const beforeSpeech = (await service().sent()).length;
  await send(spoken);
  await send({...dm,id:fresh(204),content:'不是太阳'});
  await until(async () => (await service().sent()).length > beforeSpeech);
  assert.equal((await service().sent()).length,beforeSpeech+1);
  assert.match(calls.at(-1),/【语音转写】我说的是月亮[\s\S]*不是太阳/);
  assert.deepEqual(speechRequests,[{model:'example-stt',audio:audio64,auth:'Bearer synthetic',format:'json'}]);
  await app.close(); await open();
  const replayBefore = (await service().sent()).length;
  await send(spoken);
  await delay(700);
  assert.equal((await service().sent()).length,replayBefore);
  assert.equal(speechRequests.length,1);
  speechStatus = 503;
  const broken = {...voice,id:fresh(205)};
  await send(broken);
  await send({...dm,id:fresh(206),content:'转写失败也要收到这句'});
  await until(async () => (await service().sent()).length >= replayBefore+2);
  const afterFail = (await service().sent()).slice(replayBefore);
  assert.ok(afterFail.some(row=>row.body.message_reference.message_id===broken.id && row.body.content.includes('HTTP 503')));
  assert.match(calls.at(-1),/转写失败也要收到这句/);

  const setMode = (mode,model) => revision().then(rev=>request('/plugins/discord/save',
    {...policy,voiceMode:mode,listeningModel:model,sttModel:'speech',revision:rev}));
  const beforeSwitch = await (await request(settings)).text();
  assert.match(beforeSwitch,/value="stt" selected>语音转写/);
  assert.match(beforeSwitch,/value="omni">Test Omni/);
  assert.equal(directRequests.length,0);
  assert.equal((await setMode('direct','')).status,400);
  assert.equal((await setMode('direct','chat')).status,400);
  assert.equal((await setMode('direct','omni')).status,303);
  const previousStt = speechRequests.length;
  const directVoice = {...voice,id:fresh(207)};
  await sendAndRead(directVoice);
  assert.match(calls.at(-1),/【原声听取】她轻声说今天下雨了/);
  assert.equal(directRequests.length,1);
  assert.equal(directRequests[0].path,'/v1/chat/completions');
  assert.deepEqual(directRequests[0].body.messages[1].content,[{type:'audio_url',audio_url:{url:'data:audio/ogg;base64,'+audio64}}]);
  assert.equal(speechRequests.length,previousStt);
  directStatus = 400;
  assert.match(await sendAndRead({...voice,id:fresh(208)}),/HTTP 400/);
  assert.equal(directRequests.length,2);
  assert.equal(speechRequests.length,previousStt);
  await app.close(); await open();
  assert.match(await (await request(settings)).text(),/value="direct" selected/);
  assert.equal((await setMode('stt','omni')).status,303);
  await send(directVoice);
  await delay(700);
  assert.equal(directRequests.length,2);
  assert.equal(speechRequests.length,previousStt);
  speechStatus = 200;
  await sendAndRead({...voice,id:fresh(209)});
  assert.equal(speechRequests.length,previousStt+1);
  assert.equal(directRequests.length,2);

  assert.equal(synthesisRequests.length,0);
  const setSpeech = async (ttsModel,ttsVoice,voiceMode='stt') => request('/plugins/discord/save',{
    ...policy,voiceMode,listeningModel:'omni',sttModel:'speech',ttsModel,ttsVoice,revision:await revision()});
  assert.equal((await setSpeech('speech','wrong-type')).status,400);
  assert.equal((await setSpeech('synth','my-voice')).status,303);
  await app.close(); await open();
  assert.match(await (await request(settings)).text(),/value="synth" selected>Reply voice/);
  const audioReply = {...voice,id:fresh(211)};
  await sendAndRead(audioReply);
  const sentAudio = (await service().sent()).at(-1);
  assert.equal(sentAudio.audio,mp3.toString('base64'));
  assert.equal(sentAudio.body.message_reference.message_id,audioReply.id);
  assert.equal(sentAudio.body.content,undefined);
  assert.deepEqual(synthesisRequests,[{auth:'Bearer synthetic',body:{
    model:'test-tts',voice:'my-voice',input:'模拟回复',response_format:'mp3'}}]);
  await sendAndRead({...dm,id:fresh(212),content:'只回文字'});
  assert.equal(synthesisRequests.length,1);
  await send(audioReply);
  await delay(600);
  assert.equal(synthesisRequests.length,1);
  synthesisStatus = 503;
  assert.equal(await sendAndRead({...voice,id:fresh(213)}),'模拟回复');
  synthesisStatus = 200; invalidAudio = true;
  assert.equal(await sendAndRead({...voice,id:fresh(214)}),'模拟回复');
  invalidAudio = false; directStatus = 200;
  assert.equal((await setSpeech('synth','','direct')).status,303);
  const sttCount = speechRequests.length;
  await sendAndRead({...voice,id:fresh(215)});
  assert.equal(speechRequests.length,sttCount);
  assert.equal(synthesisRequests.at(-1).body.voice,'provider-default');
  assert.equal((await service().sent()).at(-1).audio,mp3.toString('base64'));
  assert.equal((await setSpeech('','','direct')).status,303);
  assert.equal(await sendAndRead({...voice,id:fresh(216)}),'模拟回复');
  assert.equal(synthesisRequests.length,4);

  const room='100000000000001234';
  const list = await request('/plugins/discord/channel-list');
  assert.equal(list.headers.get('cache-control'),'no-store');
  assert.deepEqual(await list.json(),{online:true,channels:[
    {id:channel,kind:'text',server:'测试服务器',serverId:server,name:'闲聊',permissions:{查看频道:true,发送消息:true,读取历史:true},allowed:true}]});
  const roomInfo = await (await request('/plugins/discord/voice-rooms',{rooms:[room,channel,friend].join(',')})).json();
  assert.deepEqual(roomInfo,{online:true,rooms:[
    {id:room,kind:'voice',server:'测试服务器',name:'语音大厅'},
    {id:channel,kind:'text',server:'测试服务器',name:'闲聊'},{id:friend,kind:'unknown'}]});
  const sampleUrl = url+'/plugins/discord/voice-sample';
  const previewTts = (model,voice) => fetch(sampleUrl,{method:'POST',headers:{Cookie:cookie,'X-Discord-Preview':'1'},
    body:new URLSearchParams({model,voice})});
  const beforePreview = await revision();
  assert.equal((await request('/plugins/discord/voice-sample',{model:'synth'})).status,400);
  assert.equal((await previewTts('speech','')).status,400);
  const sample = await previewTts('synth','试听音色');
  assert.equal(sample.status,200);
  assert.equal(sample.headers.get('content-type'),'audio/mpeg');
  assert.deepEqual(Buffer.from(await sample.arrayBuffer()),mp3);
  assert.equal(synthesisRequests.length,5);
  assert.equal(synthesisRequests.at(-1).body.voice,'试听音色');
  assert.equal(await revision(),beforePreview);
  synthesisStatus = 503;
  assert.match((await (await previewTts('synth','')).json()).error,/HTTP 503/);
  synthesisStatus = 200;
  assert.match(await (await request(settings)).text(),/value="balanced" selected>均衡/);
  assert.equal((await request('/plugins/discord/save',{...policy,callNoiseFilter:'invalid',revision:await revision()})).status,400);
  for (const callVolume of ['9','201','90.5','NaN',''])
    assert.equal((await request('/plugins/discord/save',{...policy,callVolume,revision:await revision()})).status,400);
  const roomSettings = {...policy,voiceMode:'stt',sttModel:'speech',ttsModel:'synth',callChannel:room};
  assert.equal((await request('/plugins/discord/save',{...roomSettings,ttsModel:'',revision:await revision()})).status,400);
  assert.equal((await request('/plugins/discord/save',{...roomSettings,revision:await revision()})).status,303);
  const dial = () => sendAndRead({...dm,id:fresh(540),content:'鲸鲸通话'});
  await send({...dm,id:fresh(541),author:{id:friend},content:'鲸鲸通话'});
  await delay(60);
  assert.deepEqual(await service().joined(),[]);
  assert.match(await dial(),/已接通/);
  assert.match(await dial(),/正在连接或已接通/);
  const speechBeforeCall = speechRequests.length;
  await service().speak(friend);
  await delay(60);
  assert.equal(speechRequests.length,speechBeforeCall);
  await service().nickname('港口月亮');
  await service().speak(owner);
  await until(async()=>(await service().played()).length===1);
  assert.equal((await service().played())[0],mp3.toString('base64'));
  assert.match(calls.at(-1),/【语音通话】我说的是月亮/);
  assert.match(calls.at(-1),/"nickname":"港口月亮"/);
  assert.ok(calls.at(-1).includes('"sender":"'+owner+'"'));
  assert.doesNotMatch(calls.at(-1),/网页私信暗号/);
  assert.equal(speechRequests.length,speechBeforeCall+1);
  const diagnostics = async () => (await request('/plugins/discord/status')).json();
  const trace = (await diagnostics()).voiceDiagnostics.lastSpeech;
  assert.ok(trace.at > 0);
  for (const phase of ['queue','stt','host','tts','output','first']) assert.ok(trace.timing[phase]>=0,phase);
  assert.deepEqual(trace.steps,['已收到发言','语音转写','已听取发言','等待聊天模型回复','回复已生成，正在合成语音','正在播放','播放完成']);
  assert.doesNotMatch(JSON.stringify(trace),/港口月亮|我说的是月亮/);
  const checkNoise = async () => {
    const count = [speechRequests.length,directRequests.length,calls.length,synthesisRequests.length];
    const before=(await diagnostics()).voiceDiagnostics;
    await service().noise(owner);
    await until(async()=>(await diagnostics()).voiceDiagnostics.filtered===before.filtered+1);
    assert.deepEqual((await diagnostics()).voiceDiagnostics.lastSpeech,before.lastSpeech);
    assert.deepEqual([speechRequests.length,directRequests.length,calls.length,synthesisRequests.length],count);
  };
  assert.deepEqual(await service().volumes(),[100]);
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callVolume:'65',revision:await revision()})).status,303);
  assert.match(await (await request(settings)).text(),/name="callVolume"[^>]+value="65"/);
  await checkNoise();
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callNoiseFilter:'strong',revision:await revision()})).status,303);
  assert.match(await (await request(settings)).text(),/value="strong" selected>加强/);
  assert.deepEqual(await service().joined(),[room]);
  await checkNoise();
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callNoiseFilter:'off',revision:await revision()})).status,303);
  const afterFiltering = speechRequests.length;
  await service().noise(owner);
  await until(async()=>(await service().played()).length===2);
  assert.equal(speechRequests.length,afterFiltering+1);
  // Older settings forms omit callVolume and must keep the saved gain.
  assert.deepEqual(await service().volumes(),[100,65]);
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callNoiseFilter:'balanced',revision:await revision()})).status,303);
  synthesisStatus = 503;
  await service().speak(owner);
  await until(async () => (await diagnostics()).voiceDiagnostics.lastSpeech.steps.some(step=>step.includes('HTTP 503')));
  synthesisStatus = 200;
  assert.equal((await diagnostics()).voiceDiagnostics.lastSpeech.failedStage,'tts');
  assert.match(await sendAndRead({...dm,id:fresh(542),content:'鲸鲸挂断'}),/已挂断/);
  assert.deepEqual(await service().joined(),[room,'left']);
  assert.equal((await request('/plugins/discord/save',{...roomSettings,voiceMode:'direct',listeningModel:'omni',revision:await revision()})).status,303);
  const sttBeforeDirectCall = speechRequests.length;
  const playCount = (await service().played()).length;
  await service().nickname(null);
  assert.match(await sendAndRead({...dm,id:fresh(545),author:{id:owner,global_name:'拨号时的名字'},content:'鲸鲸通话'}),/已接通/);
  await service().speak(owner);
  await until(async()=>(await service().played()).length===playCount+1);
  // The caller name is the fallback when this connection has no cached member.
  assert.match(calls.at(-1),/"nickname":"拨号时的名字"/);
  assert.ok(directRequests.at(-1).body.messages[1].content[0].audio_url.url.startsWith('data:audio/wav;base64,'));
  assert.equal(speechRequests.length,sttBeforeDirectCall);
  await checkNoise();
  await service().visitor();
  await until(async()=>(await service().sent()).at(-1).body.content.includes('通话已结束'));
  assert.match(await dial(),/独自进入/);
  await service().speak(owner);
  await delay(60);
  assert.equal(speechRequests.length,sttBeforeDirectCall);

  const groupDial = () => sendAndRead({...dm,id:fresh(546),content:'鲸鲸组队通话'});
  assert.match(await groupDial(),/填写至少一位好友/);
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callGuest:owner,revision:await revision()})).status,400);
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callGuest:friend,revision:await revision()})).status,303);
  assert.match(await (await request(settings)).text(),new RegExp('name="callGuest"[^>]*>'+friend+'</textarea>'));
  assert.match(await dial(),/独自进入/);
  assert.match(await groupDial(),/组队通话已接通/);
  const guestEndpoint = '/plugins/discord/guest-profiles';
  assert.equal((await request(guestEndpoint,{ids:owner})).status,400);
  const profiles = (await (await request(guestEndpoint,{ids:friend})).json()).profiles;
  assert.deepEqual(profiles,[{id:friend,name:'好友资料',username:'guest-account',avatar:''}]);
  assert.equal(JSON.parse(await readFile(join(folder,'data/guest-profiles.json'),'utf8'))[friend].name,'好友资料');
  const callGuestNotes = JSON.stringify({[friend]:'  设置私有备注  ',[owner]:'名单外备注'});
  assert.equal((await request('/plugins/discord/save',{...roomSettings,callGuest:friend,callGuestNotes,revision:await revision()})).status,303);
  assert.deepEqual(JSON.parse(await readFile(configFile,'utf8')).callGuestNotes,{[friend]:'设置私有备注'});
  // The same live group call must survive saving a note.
  await service().nickname('港口月亮');
  const firstGroup = calls.length;
  const groupPlays = (await service().played()).length;
  await service().pairSpeak();
  await until(async()=>(await service().played()).length===groupPlays+2);
  assert.equal(calls.length,firstGroup+2);
  // The friend's recording finishes before the owner's delayed capture.
  assert.ok(calls[firstGroup].includes('"sender":"'+friend+'"'));
  assert.match(calls[firstGroup],/【语音通话】好友想去看海/);
  assert.doesNotMatch(calls[firstGroup],/拨号时的名字|轻声说今天下雨|网页私信暗号|设置私有备注|好友资料/);
  assert.ok(calls.at(-1).includes('"sender":"'+owner+'"'));
  assert.match(calls.at(-1),/"nickname":"港口月亮"/);
  assert.equal(calls.at(-1).split('【语音通话】我说的是月亮').length-1,1);
  assert.match(calls.at(-1),/【语音通话】好友想去看海/);
  // Cancel both the pending recording and any completed turn on a roster change.
  await service().pairSpeak();
  await service().visitor(channel);
  await until(async()=>(await service().sent()).at(-1).body.content.includes('通话已结束'));
  assert.match(await groupDial(),/都在通话好友名单/);
  await delay(200);
  assert.equal(calls.length,firstGroup+2);
  assert.equal((await service().played()).length,groupPlays+2);
  await service().visitor(channel,null);
  assert.match(await groupDial(),/组队通话已接通/);
  await service().visitor(friend,null);
  assert.match(await dial(),/正在连接或已接通/);
  assert.match(await sendAndRead({...dm,id:fresh(549),content:'鲸鲸挂断'}),/已挂断/);
  assert.match(await groupDial(),/至少一位名单中的好友/);
  assert.match(await dial(),/已接通/);

  const guests = [friend, '100000000000000041', '100000000000000042', '100000000000000043'];
  const saveGuests = async ids => request('/plugins/discord/save',{...roomSettings,callGuest:ids.join('\n'),revision:await revision()});
  assert.equal((await saveGuests([...guests, channel])).status,400);
  assert.equal((await saveGuests([...guests.slice(0,3), 'oops'])).status,400);
  assert.equal((await saveGuests(guests)).status,303);
  // With four allowed friends, the original pair can still resume its dev.6 conversation.
  await service().visitor(friend);
  assert.match(await groupDial(),/共 2 人/);
  const pairPlays = (await service().played()).length;
  await service().speak(owner);
  await until(async()=>(await service().played()).length===pairPlays+1);
  assert.match(calls.at(-1),/好友想去看海/);
  for (const guest of guests.slice(1)) {
    await service().visitor(guest);
    assert.match(await groupDial(),/正在连接或已接通/);
  }

  const speakers = [owner,...guests];
  const beforeFive = calls.length;
  const fivePlays = (await service().played()).length;
  for (const speaker of speakers) await service().speak(speaker);
  await until(async()=>(await service().played()).length===fivePlays+5);
  assert.equal(calls.length,beforeFive+5);
  // Only the friend's new line is present. The earlier pair's history must not leak.
  assert.doesNotMatch(calls[beforeFive],/我说的是月亮/);
  assert.equal(calls[beforeFive].split('好友想去看海').length-1,1);
  for (const [index,speaker] of [...guests,owner].entries()) {
    const turn = calls[beforeFive+index];
    assert.equal(Array.from(turn.matchAll(/"sender":"([0-9]+)"/g)).at(-1)?.[1],speaker);
  }
  await service().visitor(channel);
  await until(async()=>(await service().sent()).at(-1).body.content.includes('通话已结束'));
  assert.match(await groupDial(),/都在通话好友名单/);
  await service().visitor(channel,null);

  // Reordering the saved list keeps the five-person conversation and its history.
  assert.equal((await saveGuests(guests.toReversed())).status,303);
  assert.match(await groupDial(),/共 5 人/);
  const resumedPlays = (await service().played()).length;
  await service().speak(owner);
  await until(async()=>(await service().played()).length===resumedPlays+1);
  for (const guest of guests) assert.ok(calls.at(-1).includes('"sender":"'+guest+'"'));

  // The voice recognizer sees each utterance. Only a direct address starts a chat turn.
  const wakeSettings = {...roomSettings,callGuest:friend,callOnName:'on',callAliases:'鱼宝'};
  assert.equal((await request('/plugins/discord/save',{...wakeSettings,revision:await revision()})).status,303);
  const wakePage = await (await request(settings)).text();
  assert.match(wakePage,/value="name" selected>叫我再回应/);
  assert.match(wakePage,/name="callAliases"[^>]*>鱼宝</);
  for (const guest of guests.slice(1)) await service().visitor(guest,null);
  assert.match(await groupDial(),/共 2 人/);
  async function say(sender, line, wake) {
    spokenLine = line;
    const before = calls.length, played = (await service().played()).length, count = speechRequests.length;
    await service().speak(sender);
    await until(()=>speechRequests.length === count+1);
    if (wake) await until(async()=>(await service().played()).length === played+1);
    else {
      await delay(180);
      assert.equal((await service().played()).length,played);
    }
    assert.equal(calls.length,before+Number(wake));
  }
  await say(friend,'鲸鲸，你好',false);
  await say(friend,'昨天和小小鱼聊过火锅',false);
  await say(owner,'鱼宝，你觉得呢？',true);
  assert.match(calls.at(-1),/昨天和小小鱼聊过火锅/);
  assert.ok(calls.at(-1).includes(friend));
  await say(friend,'那明天呢？',false);
  await say(owner,'那明天呢？',true);
  await service().holdAudio();
  await say(owner,'鱼宝，继续讲讲',true);
  const stopBaseline = (await service().playbackStatus()).stopped;
  assert.ok((await service().playbackStatus()).playing);
  await say(friend,'我昨天跟鱼宝说等一下',false);
  assert.ok((await service().playbackStatus()).playing);
  // A friend with a queued remark can still stop the same playback.
  await say(friend,'小小鱼，等一下我们去哪吃饭？',false);
  assert.ok((await service().playbackStatus()).playing);
  await say(friend,'小小鱼，先让我说完好吗？',false);
  assert.deepEqual(await service().playbackStatus(),{playing:false,stopped:stopBaseline+1});
  await say(owner,'那后来呢？',false);
  // The original asker can interrupt their own reply as well.
  await service().holdAudio();
  await say(owner,'鱼宝，讲个故事',true);
  await say(owner,'鱼宝，停一下',false);
  assert.equal((await service().playbackStatus()).stopped,stopBaseline+2);
  // A slow recognition from the previous playback must not stop the next one.
  await service().holdAudio();
  await say(owner,'鱼宝，再讲一段',true);
  await say(friend,'小小鱼，你觉得呢？',false);
  const heardBeforeLate = speechRequests.length, playedBeforeLate = (await service().played()).length;
  const late = Promise.withResolvers();
  holdSpeechResult = late.promise;
  try {
    spokenLine = '鱼宝，等一下';
    await service().speak(friend);
    await until(()=>speechRequests.length === heardBeforeLate+1);
    await service().holdAudio();
    await service().finishAudio();
    await until(async()=>(await service().played()).length === playedBeforeLate+1);
    late.resolve();
    await delay(200);
    assert.deepEqual(await service().playbackStatus(),{playing:true,stopped:stopBaseline+2});
  } finally {
    late.resolve();
    holdSpeechResult = undefined;
    await service().finishAudio();
  }
  await say(owner,'鱼宝，你还在吗？',true);
  await say(friend,'还未提起的暗号是苹果冻',false);
  await service().visitor(friend,null);
  await service().visitor(friend);
  await say(owner,'那后天呢？',false);
  await until(async()=> (await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('未叫到名字，已跳过回复'));
  await say(owner,'小小鱼，你在吗？',true);
  assert.doesNotMatch(calls.at(-1),/苹果冻/);
  await service().visitor(friend,null);
  await say(owner,'一对一不用叫名字',true);
  await service().visitor(friend);
  const beforeStt = speechRequests.length;
  assert.equal((await request('/plugins/discord/save',{...wakeSettings,voiceMode:'direct',listeningModel:'omni',revision:await revision()})).status,303);
  assert.match(await groupDial(),/共 2 人/);
  directLine = '他们还在商量。\n【听感】鱼宝，你好。';
  const beforeIncidental = calls.length, directCount = directRequests.length;
  await service().speak(friend);
  await until(()=>directRequests.length === directCount+1);
  await delay(150);
  assert.equal(calls.length,beforeIncidental);
  directLine = '鱼宝，你想吃什么？\n【听感】语气轻快。';
  const beforeVoice = (await service().played()).length, beforeDirect = directRequests.length;
  await service().speak(friend);
  await until(async()=>(await service().played()).length === beforeVoice+1);
  assert.equal(directRequests.length,beforeDirect+1);
  assert.match(calls.at(-1),/语气轻快/);
  assert.match(directRequests.at(-1).body.messages[0].content,/原话/);
  await service().holdAudio();
  directLine = '那明天呢？';
  await service().speak(friend);
  await until(async()=>(await service().playbackStatus()).playing);
  const beforeStop = calls.length;
  directLine = '鱼宝，我先说两句。';
  await service().speak(friend);
  await until(async()=>!(await service().playbackStatus()).playing);
  assert.equal(calls.length,beforeStop);
  assert.equal(directRequests.length,beforeDirect+3);
  assert.equal(speechRequests.length,beforeStt);

  assert.equal(judgments.length,0);
  const smart = {...wakeSettings,callInterrupt:'auto',callJudge:'vision',callPauseMs:'3500'};
  for (const invalid of [{callInterrupt:'invalid'},{callJudge:''},{callJudge:'missing'},{callPauseMs:'7'}])
    assert.equal((await request('/plugins/discord/save',{...smart,...invalid,revision:await revision()})).status,400);
  assert.equal((await request('/plugins/discord/save',{...smart,revision:await revision()})).status,303);
  assert.match(await groupDial(),/共 2 人/);
  const smartPage = await (await request(settings)).text();
  assert.match(smartPage,/value="auto" selected>自主判断/);
  assert.match(smartPage,/value="3500" selected>慢慢说/);
  const startStory = async () => {
    chatReply='我去散步了。看见一只小狗！';
    await service().holdAudio();
    await say(owner,'鱼宝，说个故事',true);
    assert.equal((await service().pauses()).at(-1),3500);
    chatReply='听你说';
  };
  await startStory();
  const firstStory = (await service().played()).length;
  // The mock transcriber delays its response. Wait for each actual floor decision
  // before finishing playback, even on hosts where the judge takes longer.
  await say(friend,'小明，过来一下',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自主判断 · 继续播报，不接话'));
  assert.equal((await service().pauses()).at(-1),800);
  assert.equal(judgments.at(-1).model,'vision');
  assert.equal(judgments.at(-1).data.当前句,'我去散步了。');
  assert.notEqual(judgments.at(-1).data.开口者,judgments.at(-1).data.正在回答);
  assert.equal((await service().playbackStatus()).playing,true);
  decision='FINISH';
  await say(owner,'鱼宝，这是真的吗？',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自主判断 · 说完这句再让话'));
  assert.equal((await service().playbackStatus()).playing,true);
  await service().finishAudio();
  await until(async()=>(await service().played()).length===firstStory+1);
  assert.match(calls.at(-1),/尚未开讲.*看见一只小狗/);
  assert.equal(synthesisRequests.at(-1).body.input,'听你说');
  await startStory();
  decision='YIELD';
  const stoppedBefore = (await service().playbackStatus()).stopped;
  await say(friend,'给我等一下，外卖到了',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自主判断 · 立即让话'));
  assert.equal((await service().playbackStatus()).stopped,stoppedBefore+1);
  // An unaddressed speaker can take the floor without waking the bot.
  await say(owner,'鱼宝，我回来了',true);
  assert.match(calls.at(-1),/中途停下的片段.*我去散步了/);
  await startStory();
  const judgeGate = Promise.withResolvers();
  decision=judgeGate.promise;
  spokenLine='小王，几点了';
  const judgmentsBefore=judgments.length;
  await service().speak(friend);
  await until(()=>judgments.length===judgmentsBefore+1);
  await say(friend,'鱼宝，先听我说',false);
  // The speech request may finish before the stop reaches the playback driver.
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('已识别暂停指令'));
  assert.equal((await service().playbackStatus()).stopped,stoppedBefore+2);
  assert.equal(judgments.length,judgmentsBefore+1);
  judgeGate.resolve('YIELD');
  await service().visitor(friend,null);
  await say(owner,'说点别的吧',true);
  assert.doesNotMatch(calls.at(-1),/通话播放提示/);
  await startStory();
  decision='KEEP';
  for (const line of ['嗯嗯','哈哈','对对对']) {
    await say(owner,line,false);
    await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自主判断 · 继续播报，不接话'));
  }
  assert.equal((await service().playbackStatus()).playing,true);
  decision='YIELD';
  await say(owner,'等等，我的外卖到了！',true);
  assert.match(calls.at(-1),/中途停下的片段.*我去散步了/);
  assert.match(calls.at(-1),/我的外卖到了/);
  assert.equal((await service().playbackStatus()).stopped,stoppedBefore+3);
  assert.doesNotMatch(JSON.stringify((await diagnostics()).voiceDiagnostics),/外卖|散步|小狗/);

  // Use the actual host's transient session and its own clock, without forging a user message.
  const setTopic = callTopicSeconds=>revision().then(rev=>request('/plugins/discord/save',
    {...smart,callTopicSeconds,revision:rev}));
  assert.equal((await setTopic('5')).status,400);
  assert.equal((await setTopic('15')).status,303);
  await say(owner,'刚才聊到的薄荷茶很好喝',true);
  const beforeTopic = (await service().played()).length;
  chatReply = '我忽然想起花园里的薄荷了。';
  await delay(15100);
  await until(async()=>(await service().played()).length===beforeTopic+1);
  assert.match(calls.at(-1),/语音房里安静了一会儿/);
  assert.match(calls.at(-1),/薄荷茶很好喝/);
  assert.equal(synthesisRequests.at(-1).body.input,chatReply);
  assert.equal((await setTopic('0')).status,303);
  chatReply='在呀';
  await say(owner,'那片花园怎么样了？',true);
  assert.match(calls.at(-1),/我忽然想起花园里的薄荷了/);
  assert.doesNotMatch(calls.at(-1),/语音房里安静了一会儿/);

  const bubbleForm = {bubbleScope:'dm',bubbleRule:'sentence',bubbleLimit:'150',bubblePattern:'',bubbleMinMs:'0',bubbleMaxMs:'0'};
  chatReply = '好呀！你想吃什么？我陪你去。';
  const bubblePreview = await request('/plugins/discord/bubble-preview',{...bubbleForm,sample:chatReply});
  assert.deepEqual(await bubblePreview.json(),{parts:['好呀！','你想吃什么？','我陪你去。'],delays:[0,0]});
  const timed = await request('/plugins/discord/bubble-preview',{...bubbleForm,sample:chatReply,bubbleMinMs:'520',bubbleMaxMs:'520'});
  assert.deepEqual((await timed.json()).delays,[520,520]);
  const unsplit = await request('/plugins/discord/bubble-preview',{...bubbleForm,sample:chatReply,bubbleScope:'off'});
  assert.deepEqual(await unsplit.json(),{parts:[chatReply],delays:[]});
  assert.equal((await request('/plugins/discord/save',{...policy,...bubbleForm,revision:await revision()})).status,303);
  const messageCount = (await service().sent()).length, beforeBubbles = calls.length;
  const bubbleId = fresh(700);
  await send({...dm,id:bubbleId,content:'一起去吃点东西吗？'});
  await until(async()=>(await service().sent()).length === messageCount+3);
  const bubbles = (await service().sent()).slice(messageCount);
  assert.deepEqual(bubbles.map(row=>row.body.content),['好呀！','你想吃什么？','我陪你去。']);
  assert.equal(bubbles[0].body.message_reference.message_id,bubbleId);
  assert.ok(bubbles.slice(1).every(row=>!row.body.message_reference));
  assert.equal(calls.length,beforeBubbles+1);
  const latestReply = await until(async () => {
    const row = (await diagnostics()).deliveries?.[0];
    return row?.state === 'sent' && row;
  });
  assert.ok(Number.isFinite(latestReply.at));
  assert.deepEqual(latestReply,{at:latestReply.at,scope:'dm',format:'text',state:'sent',confirmed:3,total:3});
  assert.match(await (await request(settings)).text(),/id="delivery-log"/);
  assert.equal((await request(reconnectPath,{revision:await revision()})).status,303);
  assert.equal((await diagnostics()).deliveries,undefined);
  const interactions = {...policy,interactionSettings:'1',typing:'on',reactions:'on'};
  const flags = await (await request(settings)).text();
  assert.match(flags,/name="typing" type="checkbox" checked/);
  assert.match(flags,/name="reactions" type="checkbox" checked/);
  const firstReaction = fresh(800);
  const count = (await service().sent()).length;
  const typingBefore = (await service().typing()).length;
  const gate = Promise.withResolvers();
  chatReply = '🎉\n辛苦了！';
  blockNextChat = gate.promise;
  try {
    await send({...dm,id:firstReaction,content:'今天项目上线啦'});
    await until(async () => (await service().typing()).length > typingBefore);
    if (app.sessions.contextProviders) assert.match(calls.at(-1),/Discord 支持给本轮来信点表情/);
    assert.equal((await service().reactions()).length,0);
  } finally { gate.resolve(); }
  await until(async () => (await service().sent()).length > count);
  assert.equal((await service().sent()).at(-1).body.content,'辛苦了！');
  assert.equal((await service().reactions()).at(-1),'/channels/'+dmChannel+'/messages/'+firstReaction+'/reactions/'+encodeURIComponent('🎉')+'/@me');
  chatReply = '👍';
  const only = fresh(801);
  await send({...group,id:only,content:'<@'+bot+'> 收到啦'});
  await until(async () => (await diagnostics()).deliveries?.[0]?.format === 'reaction');
  assert.equal((await service().reactions()).at(-1),'/channels/'+channel+'/messages/'+only+'/reactions/'+encodeURIComponent('👍')+'/@me');
  assert.equal((await service().sent()).length,count+1);
  assert.equal((await request('/plugins/discord/save',{...interactions,typing:'',reactions:'',revision:await revision()})).status,303);
  const off = await (await request(settings)).text();
  assert.doesNotMatch(off,/name="(?:reactions|typing)" type="checkbox" checked/);
  const afterToggle = (await service().sent()).length, reacted = (await service().reactions()).length;
  const pulses = (await service().typing()).length;
  blockNextChat = delay(900);
  await send({...dm,id:fresh(802),content:'再来一次'});
  await until(async () => (await service().sent()).length > afterToggle);
  assert.equal((await service().sent()).at(-1).body.content,'👍');
  assert.equal((await service().reactions()).length,reacted);
  assert.equal((await service().typing()).length,pulses);
  assert.doesNotMatch(calls.at(-1),/Discord 支持给本轮来信点表情/);

  const waiting = {...interactions,channelWaitMs:'500',customEmojis:'on'};
  assert.equal((await request('/plugins/discord/save',{...waiting,channelWaitMs:'5001',revision:await revision()})).status,400);
  assert.equal((await request('/plugins/discord/save',{...waiting,revision:await revision()})).status,303);
  const mutate = (t, data) => service().emit({t,d:data});
  const oldCount = calls.length;
  chatReply='改好啦';
  const one = fresh(900), two=fresh(901), three=fresh(902);
  await send({...dm,id:one,content:'待撤回口令橙子'});
  await send({...dm,id:two,content:'旧口令葡萄'});
  await send({...dm,id:three,content:'保留口令西柚'});
  await mutate('MESSAGE_UPDATE',{id:two,channel_id:dmChannel,content:'新口令蓝莓'});
  await mutate('MESSAGE_DELETE',{id:one,channel_id:dmChannel});
  await until(async () => (await service().sent()).at(-1)?.body.content==='改好啦');
  assert.equal(calls.length,oldCount+1);
  assert.match(calls.at(-1),/新口令蓝莓[\s\S]*保留口令西柚/);
  assert.doesNotMatch(calls.at(-1),/待撤回口令橙子|旧口令葡萄|happyfish/);
  assert.equal((await service().sent()).at(-1).body.message_reference.message_id,two);
  await mutate('MESSAGE_UPDATE',{id:two,channel_id:dmChannel,content:'发送后编辑'});
  chatReply=':happyfish:\n嘿嘿 :happyfish:';
  const groupLoc={guild_id:server,channel_id:channel};
  const editId=fresh(903), dropId=fresh(904), unmentionId=fresh(905);
  await send({...group,id:editId,content:'<@'+bot+'> 最初的句子'});
  await send({...group,id:dropId,content:'<@'+bot+'> 批量撤销'});
  await send({...group,id:unmentionId,content:'<@'+bot+'> 撤掉提及'});
  await mutate('MESSAGE_DELETE_BULK',{...groupLoc,ids:[dropId]});
  await mutate('MESSAGE_UPDATE',{...groupLoc,id:unmentionId,content:'不再叫你了',mentions:[]});
  await mutate('MESSAGE_UPDATE',{...groupLoc,id:editId,content:'<@'+bot+'> 修改后的句子 <a:happyfish:'+friend+'>'});
  await until(async () => (await service().sent()).at(-1)?.body.content==='嘿嘿 <a:happyfish:'+friend+'>');
  assert.equal(calls.length,oldCount+2);
  assert.match(calls.at(-1),/修改后的句子 :happyfish:/);
  assert.doesNotMatch(calls.at(-1),/最初的句子|批量撤销|撤掉提及|不再叫你了|发送后编辑/);
  if (app.sessions.contextProviders) assert.match(calls.at(-1),/本服务器可用的自定义表情名称包括 :happyfish:/);
  assert.equal((await service().reactions()).at(-1),'/channels/'+channel+'/messages/'+editId+'/reactions/'+encodeURIComponent('a:happyfish:'+friend)+'/@me');
  await delay(400);
  assert.equal(calls.length,oldCount+2);


  const mediaConfig={...policy,imageMode:'describe',mediaSettings:'1',stickers:'on',lookupReplies:'on'};
  const applyMedia = async fields=>{
    assert.equal((await request('/plugins/discord/save',{...mediaConfig,...fields,revision:await revision()})).status,303);
    await until(async () => (await (await request(statusPath)).json()).online);
  };
  await applyMedia({quoteImages:'on'});
  chatReply='看到了';
  const missingQuote={...dm,id:fresh(950),type:19,message_reference:{channel_id:dmChannel,message_id:friend},content:'你说的这个呢？'};
  await sendAndRead(missingQuote);
  assert.match(calls.at(-1),/补回的老消息/);
  const stickersOnly={...dm,id:fresh(951),content:'',sticker_items:[{name:'摇尾巴',format_type:1,id:bot}]};
  const previousVision = visionRequests.length;
  await sendAndRead(stickersOnly);
  assert.equal(visionRequests.length,previousVision+1);
  assert.match(visionRequests.at(-1).messages[1].content[0].text,/当前消息的贴纸.*摇尾巴/);
  assert.match(calls.at(-1),/摇尾巴/);
  const oldPicture={...media,author:{id:bot},channel_id:dmChannel,id:friend};
  await sendAndRead({...missingQuote,id:fresh(952),referenced_message:oldPicture});
  assert.match(visionRequests.at(-1).messages[1].content[0].text,/引用原文的图片/);
  assert.equal(visionRequests.length,previousVision+2);
  await applyMedia({quoteImages:'',lookupReplies:''});
  await sendAndRead({...missingQuote,id:fresh(953),referenced_message:oldPicture});
  assert.equal(visionRequests.length,previousVision+2);
  await applyMedia({imageMode:'off'});
  await sendAndRead({...stickersOnly,id:fresh(954),sticker_items:[{name:'打哈欠',format_type:1,id:bot}]});
  assert.match(calls.at(-1),/打哈欠/);
  assert.equal(visionRequests.length,previousVision+2);

  await applyMedia({...roomSettings,channels:channel,callAliases:'鱼宝',imageMode:'describe',replyIntent:'on',
    socialSettings:'1',socialChannels:channel,social_pictures:'on',social_share:'on',social_quietCall:'on'});
  const painting=fresh(960);
  assert.equal(await sendAndRead({...group,id:painting,mentions:[],content:'大家来欣赏一下刚画的水彩'}),'模拟自主回复');
  const proactive=(await service().sent()).at(-1).body;
  assert.equal(proactive.message_reference.message_id,painting);
  assert.equal(proactive.message_reference.fail_if_not_exists,true);
  assert.equal(proactive.allowed_mentions.replied_user,false);
  assert.match(socialTasks.at(-1),/刚画的水彩/);
  assert.match(socialTasks.at(-1),/"发言人"\s*:\s*"成员1"/);
  assert.match(socialTasks.at(-1),/你是群聊中的一员/);
  assert.doesNotMatch(socialTasks.at(-1),/网页私信暗号|私信继续|薄荷茶/);
  await sendAndRead({...dm,id:fresh(961),content:'等会聊一下星空画展'});
  assert.match(await dial(),/已接通/);
  await say(owner,'这个颜色好看',false);
  await send({...media,channel_id:channel,guild_id:server,id:fresh(962),
    attachments:media.attachments.map(a=>({...a,url:a.url.replace(dmChannel,channel)}))});
  const imagesBefore=visionRequests.length;
  await say(owner,'鱼宝，看看刚发的这幅画',true);
  assert.equal(visionRequests.length,imagesBefore+1);
  assert.doesNotMatch(socialTasks.at(-1),/星空画展/);
  assert.match(calls.at(-1),/星空画展/);
  assert.match(calls.at(-1),/模拟图像观察/);
  await sendAndRead({...dm,id:fresh(963),content:'继续聊吧'});
  assert.match(calls.at(-1),/一对一通话.*刚发的这幅画/);

  // The new group choice must work independently of one-on-one listening.
  const grouped={...roomSettings,callGuest:friend,callAliases:'鱼宝',socialSettings:'2',companionMode:'normal'};
  await applyMedia({...grouped,groupResponse:'natural'});
  assert.match(await dial(),/已接通/);
  await say(owner,'一个人说话直接答复',true);
  assert.equal(listeningTasks.length,0);
  await service().visitor(friend);
  listeningAnswer={action:'silent'};
  await say(friend,'多人时听一听',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 安静听着'));
  assert.equal(listeningTasks.length,1);
  assert.match(listeningTasks.at(-1),/多人互聊不替人回答/);
  assert.doesNotMatch(listeningTasks.at(-1),/一对一时默认对方在跟你说话/);
  await applyMedia({...grouped,groupResponse:'always',social_naturalListening:'on'});
  assert.match(await groupDial(),/共 2 人/);
  await say(friend,'多人时每句都回',true);
  assert.equal(listeningTasks.length,1);
  await service().visitor(friend,null);
  listeningAnswer={action:'silent',reason:'wait'};
  await say(owner,'现在一个人安静听',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 按你的要求暂不回应'));
  assert.equal(listeningTasks.length,2);
  assert.match(listeningTasks.at(-1),/一对一时默认对方在跟你说话/);
  assert.doesNotMatch(listeningTasks.at(-1),/多人互聊不替人回答/);
  listeningAnswer={action:'silent'};
  await say(owner,'刚才那个语气词是转写加的，我没说那个字……',true);
  assert.equal(listeningTasks.length,3);
  assert.match(calls.at(-1),/刚才那个语气词是转写加的/);
  assert.match(listeningTasks.at(-1),/你刚才还没回应/);
  assert.ok((await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 静听原因不明，正常回应'));
  await say(owner,'你听到我说话了吗？',true);
  assert.equal(listeningTasks.length,3);
  assert.ok((await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 确认通话，直接回应'));
  listeningTasks.length=0;
  // Run the selected persona through the host's real isolated transient task path.
  await applyMedia({...roomSettings,callGuest:friend,callAliases:'鱼宝',socialSettings:'1',social_naturalListening:'on',social_callGestures:'on',social_activity:'on',social_voiceSignals:'on',companionMode:'active',callTopicSeconds:'15'});
  assert.match(await dial(),/已接通/);
  await service().signals({mute:false,deaf:false,streaming:true});
  await service().emit({t:'PRESENCE_UPDATE',d:{user:{id:owner},guild_id:server,status:'online',
    activities:[{type:0,name:'月球漫步',details:'秘密关卡'}]}});
  assert.equal(listeningTasks.length,0);
  listeningAnswer={action:'silent',reason:'unfinished'};
  await say(owner,'今天散步走了好久',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 等你说完'));
  assert.match(listeningTasks.at(-1),/一对一.*你的称呼.*鱼宝/);
  assert.doesNotMatch(listeningTasks.at(-1),/星空画展|网页私信暗号|刚发的这幅画/);
  const supportsStatus=typeof app.sessions.contextProviders?.collect==='function';
  if (supportsStatus) {
    assert.match(listeningTasks.at(-1),/"游戏名":"月球漫步"/);
    assert.match(listeningTasks.at(-1),/"成员":"成员1","闭麦":false,"耳聋":false,"正在共享屏幕":true/);
  } else assert.doesNotMatch(listeningTasks.at(-1),/本轮状态|月球漫步/);
  assert.doesNotMatch(listeningTasks.at(-1),/秘密关卡/);
  const beforeAside=calls.length;
  listeningAnswer={action:'ack',value:'哇，好远呀'};
  spokenLine='走了整整十公里';
  const asideCount=(await service().played()).length;
  await service().speak(owner);
  await until(async()=>(await service().played()).length===asideCount+1);
  assert.equal(synthesisRequests.at(-1).body.input,'哇，好远呀');
  assert.match(listeningTasks.at(-1),/今天散步走了好久/);
  assert.equal(calls.length,beforeAside);
  await say(owner,'鱼宝，你觉得呢？',true);
  assert.equal(listeningTasks.length,2);
  assert.match(calls.at(-1),/今天散步走了好久/);
  assert.match(calls.at(-1),/走了整整十公里/);
  assert.match(calls.at(-1),/哇，好远呀/);
  listeningAnswer={action:'ack',value:'嗯哼'};
  await service().holdAudio();
  spokenLine='说起来路上还遇到了';
  await service().speak(owner);
  await until(async()=>(await service().playbackStatus()).playing);
  listeningAnswer={action:'reply'};
  await say(owner,'一只猫，怎么给它找主人？',true);
  assert.equal((await service().playbackStatus()).playing,false);
  assert.match(calls.at(-1),/说起来路上还遇到了/);
  assert.doesNotMatch(calls.at(-1),/嗯哼/);
  const beforeGesture=(await service().sent()).length;
  listeningAnswer={action:'emoji',value:'🐾'};
  await say(owner,'小猫自己回家了',false);
  await until(async()=>(await service().sent()).length===beforeGesture+1);
  const gesture=(await service().sent()).at(-1);
  assert.equal(gesture.path,'/channels/'+room+'/messages');
  assert.equal(gesture.body.content,'🐾');
  assert.deepEqual(gesture.body.allowed_mentions.parse,[]);
  // A deliberate stop should survive both silent listening and a short acknowledgement.
  await service().holdAudio();
  chatReply='被打断的火星结局。';
  await say(owner,'鱼宝，讲个故事',true);
  await say(owner,'鱼宝，停一下',false);
  await until(async()=>!(await service().playbackStatus()).playing);
  chatReply='听你说。';
  const storyStart=listeningTasks.length;
  listeningAnswer={action:'silent',reason:'game'};
  await say(owner,'左边有人，快退',false);
  // The speech endpoint can finish before the isolated listening task. Wait for this
  // decision before changing the mock answer or starting the next recording.
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 判断为游戏报点'));
  assert.equal(listeningTasks.length,storyStart+1);
  listeningAnswer={action:'ack',value:'好'};
  spokenLine='等会再说';
  const ackBefore=(await service().played()).length;
  await service().speak(owner);
  await until(async()=>(await service().played()).length===ackBefore+1);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 已轻声回应'));
  assert.equal(listeningTasks.length,storyStart+2);
  listeningAnswer={action:'reply'};
  await say(owner,'刚才讲到哪了？',true);
  assert.equal(listeningTasks.length,storyStart+3);
  for (const task of listeningTasks.slice(storyStart)) {
    assert.match(task,/"你有未说完的话":\{"原先回答":"成员1"/);
    assert.doesNotMatch(task,/火星结局/);
  }
  assert.match(calls.at(-1),/通话播放提示.*火星结局/s);
  listeningAnswer={action:'silent',reason:'aside'};
  await say(owner,'新话题',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 判断为自言自语'));
  assert.equal(listeningTasks.length,storyStart+4);
  assert.match(listeningTasks.at(-1),/"刚听到":"新话题"/);
  assert.doesNotMatch(listeningTasks.at(-1),/你有未说完的话|火星结局/);
  // Switching to a group must start a fresh, numbered listening window.
  await service().visitor(friend);
  listeningAnswer={action:'invalid'};
  await say(friend,'等我先过去',false);
  await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('自然倾听 · 判断不可用，继续听'));
  listeningAnswer={action:'silent'};
  const beforeGroup=listeningTasks.length;
  await say(friend,'左边两个，先别过去！',false);
  await until(()=>listeningTasks.length===beforeGroup+1);
  assert.match(listeningTasks.at(-1),/"通话类型":"多人"/);
  assert.doesNotMatch(listeningTasks.at(-1),/小猫自己回家了|十公里|月球漫步|本人的公开状态|秘密关卡|港口月亮/);
  if (supportsStatus) assert.match(listeningTasks.at(-1),/"成员":"成员1","闭麦":false/);
  listeningAnswer={action:'reply'};
  await say(owner,'大家觉得刚才这局怎么样？',true);
  assert.match(listeningTasks.at(-1),/"开口者":"成员1".*"发言人":"成员2".*左边两个/s);
  assert.match(calls.at(-1),/等我先过去.*左边两个.*大家觉得刚才这局/s);
  // A participant can take the lead without waiting. Neither action re-arms the quiet timer.
  const formalCount=calls.length;
  const leadCount=(await service().played()).length;
  const leadChecks=listeningTasks.length;
  for (const [index,action,value] of [[1,'guide','你们俩的思路好像能配合起来！'],[2,'start','说起来，周末大家想去哪玩？']]) {
    listeningAnswer={action,value};
    spokenLine=index===1?'我也觉得刚才那招挺好的':'这把就先到这儿吧';
    await service().speak(friend);
    await until(async()=>(await service().played()).length===leadCount+index);
    assert.equal(synthesisRequests.at(-1).body.input,value);
    assert.equal(listeningTasks.length,leadChecks+index);
    assert.equal(calls.length,formalCount);
  }
  await delay(15500);
  assert.equal((await service().played()).length,leadCount+2);
  assert.equal(calls.length,formalCount);
  assert.equal(listeningTasks.length,leadChecks+2);
  await say(owner,'鱼宝，去公园怎么样？',true);
  assert.match(calls.at(-1),/周末大家想去哪玩/);
  await service().visitor(friend,null);
  assert.match(await sendAndRead({...dm,id:fresh(968),content:'鲸鲸挂断'}),/已挂断/);

  if (supportsStatus) {
    await applyMedia({...roomSettings,callGuest:friend,callAliases:'鱼宝',socialSettings:'2',social_naturalListening:'on',
      social_presenceEnabled:'on',social_activity:'on',social_groupActivity:'on',social_publicGuestGames:'on',companionMode:'normal'});
    assert.match(await dial(),/已接通/);
    const status=(id,name)=>service().emit({t:'PRESENCE_UPDATE',d:{user:{id},guild_id:server,status:'online',
      activities:[{type:0,name,details:'秘密任务'}]}});
    await status(owner,'雨夜探险');
    await status(friend,'进房前就已在玩');
    listeningAnswer={action:'silent',reason:'aside'};
    await say(owner,'我先一个人逛逛',false);
    await until(()=>listeningTasks.at(-1)?.includes('我先一个人逛逛'));
    assert.doesNotMatch(listeningTasks.at(-1),/进房前就已在玩|好友公开的游戏/);
    await service().visitor(friend);
    listeningAnswer={action:'silent'};
    await say(friend,'这次换个方向走',false);
    await until(()=>listeningTasks.at(-1)?.includes('这次换个方向走'));
    assert.match(listeningTasks.at(-1),/"成员":"成员1","状态":"在线","游戏名":"雨夜探险"/);
    assert.match(listeningTasks.at(-1),/"成员":"成员2","游戏名":"进房前就已在玩"/);
    assert.doesNotMatch(listeningTasks.at(-1),/秘密任务|港口月亮/);
    await status(friend,'航海小队');
    listeningAnswer={action:'reply'};
    await say(friend,'大家最近都在玩什么？',true);
    assert.match(listeningTasks.at(-1),/"成员":"成员2","游戏名":"航海小队"/);
    assert.doesNotMatch(listeningTasks.at(-1),/秘密任务|港口月亮/);
    assert.match(calls.at(-1),/雨夜探险.*当前发言人.*航海小队/s);
    assert.doesNotMatch(calls.at(-1),/秘密任务/);
    await until(async()=>(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('播放完成'));
    await service().emit({t:'PRESENCE_UPDATE',d:{user:{id:friend},guild_id:server,status:'online',activities:[]}});
    listeningAnswer={action:'silent'};
    await say(owner,'先往前走',false);
    await until(()=>listeningTasks.at(-1)?.includes('先往前走'));
    assert.doesNotMatch(listeningTasks.at(-1),/进房前就已在玩|好友公开的游戏|航海小队/);
    await service().visitor(friend,null);
    assert.match(await sendAndRead({...dm,id:fresh(3020),content:'鲸鲸挂断'}),/已挂断/);
  }

  await applyMedia({...roomSettings,channels:room,callGuest:friend,callAliases:'鱼宝',replyIntent:'on',
    socialSettings:'2',social_presenceEnabled:'on',social_textVoice:'on',social_memberChanges:'on',social_activity:'on',social_voiceSignals:'on'});
  assert.match(await dial(),/已接通/);
  await service().signals({mute:true,deaf:false,streaming:true});
  await service().emit({t:'PRESENCE_UPDATE',d:{user:{id:owner},guild_id:server,status:'online',
    activities:[{type:0,name:'星球探险',details:'隐藏任务关卡'}]}});
  const playedBefore=(await service().played()).length, sentBefore=(await service().sent()).length;
  const typed={...group,id:fresh(969),channel_id:room,mentions:[],content:'闭麦时打字'};
  await send(typed);
  await send(typed);
  await until(async()=>(await service().played()).length===playedBefore+1);
  assert.match(calls.at(-1),/语音房文字.*闭麦时打字/);
  assert.doesNotMatch(calls.at(-1),/隐藏任务关卡/);
  if (typeof app.sessions.contextProviders?.collect==='function') {
    assert.match(calls.at(-1),/星球探险/);
    const reference=calls.at(-1).split('\n').find(line=>line.startsWith('[{"plugin":"discord"'));
    assert.match(JSON.parse(reference)[0].text,/"闭麦":true.*"正在共享屏幕":true/);
  }
  await service().visitor(friend);
  await until(async()=>(await service().played()).length===playedBefore+2);
  assert.match(socialTasks.at(-1),/加入.*港口月亮/);
  assert.doesNotMatch(socialTasks.at(-1),/星球探险|闭麦时打字|星空画展/);
  await send({...typed,id:fresh(970),author:{id:friend},mentions:[{id:bot}],content:'<@'+bot+'> 我加入啦'});
  await until(async()=>(await service().played()).length===playedBefore+3);
  assert.match(calls.at(-1),/我加入啦/);
  assert.doesNotMatch(calls.at(-1),/星球探险|闭麦时打字/);
  assert.equal((await service().sent()).length,sentBefore);
  assert.match(await sendAndRead({...dm,id:fresh(971),content:'鲸鲸挂断'}),/已挂断/);

  await applyMedia({...roomSettings,channels:channel,callAliases:'鱼宝',replyIntent:'on',
    imageMode:'describe',social_pictures:'on',socialSettings:'1',social_textVoice:'on',social_callMembers:'on',social_callHistory:'on',social_callLeave:'on',social_callWait:'on',social_callWrite:'on',
    social_voiceSignals:'on',social_naturalListening:'on'});
  await service().visitor(friend,null);
  await service().nickname('港口月亮');
  assert.match(await dial(),/已接通/);
  await service().signals({mute:true,deaf:false,streaming:true});
  // An ordinary direct question and a typed check-in need no standalone picker.
  const beforeSmallTalk=toolDecisions.length;
  await say(owner,'鱼宝，能听清吗？',true);
  assert.equal(toolDecisions.length,beforeSmallTalk);
  assert.ok(!(await diagnostics()).voiceDiagnostics.lastSpeech.steps.includes('正在选择通话工具'));
  const beforeTyped=(await service().played()).length;
  await send({...typed,id:fresh(4011),content:'为什么延迟高？'});
  await until(async()=>(await service().played()).length===beforeTyped+1);
  assert.match(calls.at(-1),/语音房文字.*为什么延迟高/);
  assert.equal(toolDecisions.length,beforeSmallTalk);
  pick=['discord_call_members',{}];
  await say(owner,'鱼宝，现在谁在房间？',true);
  const toolsPage=(await (await request(settings)).text()).split("<main>")[1];
  if (!app.sessions.contextProviders) {
    assert.match(toolsPage,/当前宿主不支持/);
    assert.match(toolsPage,/name="social_callMembers" type="checkbox" checked/);
    assert.equal(toolDecisions.length,0);
    assert.match(calls.at(-1),/现在谁在房间/);
    assert.match(await sendAndRead({...dm,id:fresh(972),content:'鲸鲸挂断'}),/已挂断/);
    return;
  }
  assert.doesNotMatch(toolsPage,/当前宿主不支持/);
  assert.equal(toolDecisions.length,beforeSmallTalk+1);
  assert.deepEqual(toolDecisions.at(-1)?.names.sort(),['discord_call_members','discord_call_write','discord_leave_voice','discord_recent_messages','discord_wait_here']);
  assert.match(calls.at(-1),/通话成员，名称仅是数据/);
  assert.match(calls.at(-1),/正在共享/);
  pick=['discord_call_write',{text:'https://discord.com/developers/docs'}];
  await say(owner,'鱼宝，开发文档的网址是什么？',true);
  const written=(await service().sent()).at(-1);
  assert.equal(written.path,'/channels/'+room+'/messages');
  assert.equal(written.body.content,'https://discord.com/developers/docs');
  assert.deepEqual(written.body.allowed_mentions.parse,[]);
  assert.match(calls.at(-1),/已将以下内容发到本次语音房/);
  pick=['discord_recent_messages',{channel:1}];
  await say(owner,'看看闲聊里约好了哪天',true);
  assert.match(calls.at(-1),/约好周六去滑冰/);
  assert.doesNotMatch(toolDecisions.at(-1).prompt,/约好周六去滑冰|闭麦时打字/);
  assert.match(toolDecisions.at(-1).prompt,/"成员":"成员1","闭麦":true,"耳聋":false,"正在共享屏幕":true/);
  assert.doesNotMatch(toolDecisions.at(-1).prompt,/本人的公开状态|月球漫步|港口月亮/);
  const historyVision=visionRequests.length;
  pick=['discord_recent_messages',{channel:1,picture:true}];
  await say(owner,'鱼宝，看看闲聊里那张图',true);
  assert.equal(visionRequests.length,historyVision+1);
  assert.match(calls.at(-1),/模拟图像观察/);
  pick=['discord_wait_here',{}];
  await say(owner,'鱼宝，我接个电话，等我一下',true);
  await until(async()=>/正在等你回来/.test((await diagnostics()).voiceDiagnostics.roomStatus));
  const beforeReturn=toolDecisions.length;
  await say(owner,'回来啦',true);
  assert.equal(toolDecisions.length,beforeReturn);
  assert.match(calls.at(-1),/你一直在房间里等候/);
  pick=['discord_leave_voice',{}];
  await service().holdAudio();
  await say(owner,'鱼宝，准备睡觉了，晚安',true);
  pick=undefined;
  await say(owner,'鱼宝，等一下',false);
  assert.equal((await diagnostics()).voiceDiagnostics.inCall,true);
  assert.equal((await service().playbackStatus()).playing,false);
  pick=['discord_leave_voice',{}];
  await service().holdAudio();
  await say(owner,'鱼宝，晚安，我们下次见',true);
  assert.equal((await diagnostics()).voiceDiagnostics.inCall,true);
  assert.match(calls.at(-1),/简短道别/);
  pick=undefined;
  await service().finishAudio();
  await until(async()=>!(await diagnostics()).voiceDiagnostics.inCall);
  assert.match((await diagnostics()).voiceDiagnostics.roomStatus,/自主离场/);

  // With listening off and only the wait tool available, ordinary speech can
  // bypass the picker, but an indirect request still requires a nomination.
  await applyMedia({...roomSettings,callAliases:'鱼宝',socialSettings:'1',social_callWait:'on'});
  assert.match(await dial(),/已接通/);
  const beforeCheck=toolDecisions.length;
  await say(owner,'为什么延迟高？',true);
  assert.equal(toolDecisions.length,beforeCheck);
  pick=['discord_wait_here',{}];
  await say(owner,'我先拿个外卖',true);
  assert.equal(toolDecisions.length,beforeCheck+1);
  assert.deepEqual(toolDecisions.at(-1).names,['discord_wait_here']);
  await until(async()=>/正在等你回来/.test((await diagnostics()).voiceDiagnostics.roomStatus));
  assert.match(await sendAndRead({...dm,id:fresh(4012),content:'鲸鲸挂断'}),/已挂断/);
});
