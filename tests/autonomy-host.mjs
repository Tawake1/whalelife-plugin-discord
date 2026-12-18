// Run with WHALELIFE_TEST_HOST and WHALELIFE_AUTONOMY pointing to unmodified checkouts.
// Uses actual plugin workers, a synthetic model, and an in-process Discord transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile,cp,readdir,copyFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const host=resolve(process.env.WHALELIFE_TEST_HOST), autonomy=resolve(process.env.WHALELIFE_AUTONOMY);
const {boot}=await import(pathToFileURL(join(host,'core/index.ts')));
const {temporaryDirectory}=await import(pathToFileURL(join(host,'tests/temporary-directory.ts')));
const source=fileURLToPath(new URL('../',import.meta.url));
const bot='100000000000000001', owner='100000000000000002';
const hidden=(html,name)=>html.match(new RegExp('name="'+name+'" value="([^"]*)"'))?.[1];
async function waitFor(check){
  for(let i=0;i<120;i++){ if(await check())return; await delay(100); }
  assert.fail('等待宿主事件超时');
}
for (const invite of [false,true]) test('真实自主性插件手动唤醒 · '+(invite?'通话邀请和本人接听':'工具授权与私信投递'),async t=>{
  const root=await temporaryDirectory('whale-discord-autonomy-');
  const folder=join(root,'plugins/discord');
  await mkdir(join(folder,'data'),{recursive:true});
  await mkdir(join(root,'plugins/autonomy'));
  await mkdir(join(root,'config'));
  for(const name of ['index.ts','src','package.json','plugin.yaml'])
    await cp(join(autonomy,name),join(root,'plugins/autonomy',name),{recursive:true});
  for(const name of await readdir(source))
    if(name.endsWith('.mjs') || ['plugin.yaml','package.json'].includes(name)) await copyFile(join(source,name),join(folder,name));
  await cp(join(source,'node_modules'),join(folder,'node_modules'),{recursive:true});
  const config=JSON.parse(await readFile(join(host,'config.example.json'),'utf8'));
  Object.assign(config,{web:{port:0},log:{level:'error'},providers:[{id:'test',base_url:'http://127.0.0.1:1/v1',api_key:'test'}],
    models:[{id:'chat',name:'Test',provider:'test',model:'test',type:'chat',enabled:true,context_window:32000}],model_bindings:{chat:'chat'}});
  await writeFile(join(root,'config/config.json'),JSON.stringify(config));
  await writeFile(join(folder,'data/config.json'),JSON.stringify({enabled:true,token:'mock',owner,persona:'whale',revision:'first',
    callChannel:'100000000000000033',ttsModel:'synth',sttModel:'speech',
    channels:['100000000000000022'],social:{callInvite:invite,activity:true,voiceStatus:true,whisper:true,autoReact:true,stickers:true,publicStatus:true}}));
  await writeFile(join(folder,'index.ts'),`
    import {EventEmitter} from 'node:events';
    import {startPlugin} from './plugin.mjs';
    export function apply(ctx) {
      const sent=[],presence=[],updates=[],rooms=[];
      let client;
      ctx.provide('discord-test',{sent:()=>sent,presence:()=>presence,updates:()=>updates,rooms:()=>rooms,click:d=>{client.emit('raw',{t:'INTERACTION_CREATE',d});}});
      return startPlugin(ctx,()=>{
        const c=client=new EventEmitter();
        c.user={id:'${bot}',setPresence:p=>presence.push(p)};
        c.rest={get:async path=>path==='/sticker-packs'?{sticker_packs:[{stickers:[{name:'晚安',id:'100000000000000014'}]}]}:[],
          patch:async(path,{body})=>{updates.push(body);},
          post:async(path,{body})=>{
            if(path==='/users/@me/channels')return {id:'100000000000000003',type:1,recipients:[{id:body.recipient_id}]};
            if(!path.startsWith('/channels/'))return {id:'100000000000000004'};
            sent.push({path,body});
            return {id:'100000000000000005',channel_id:path.split('/')[2]};
          }};
        c.channels={cache:new Map([['100000000000000022',{guild:{id:'g'}}]])};
        c.channels.fetch=async id=>({id,type:2,guild:{id:'g',available:true,voiceStates:{cache:new Map([
          ['${owner}',{id:'${owner}',channelId:id}]])}},permissionsFor:()=>({has:()=>true})});
        const voice={id:'100000000000000033',type:2,guild:{available:true,voiceStates:{cache:new Map()}},permissionsFor:()=>({has:()=>true})};
        voice.guild.id='100000000000000044';
        c.channels.cache.set(voice.id,voice);
        c.login=async()=>{
          c.emit('raw',{t:'READY',d:{user:{bot:true,id:c.user.id}}});
          c.emit('raw',{t:'PRESENCE_UPDATE',d:{guild_id:'g',user:{id:'${owner}'},status:'idle',activities:[{type:0,name:'模拟游戏'}]}});
        };
        c.destroy=async()=>{};
        return c;
      },fetch,async()=>({connectRoom(channel){
        rooms.push(channel.id);
        return {ready:async()=>{},onSpeaker(){},isPlaying:()=>false};
      }}));
    }`);
  const app=await boot(root);
  t.after(()=>app.close());
  for(const id of ['discord','autonomy'])assert.equal(app.runtime.records.get(id)?.status,'active',app.runtime.records.get(id)?.error);
  const url='http://127.0.0.1:'+app.web.server.address().port;
  const Cookie=(await fetch(url+'/api/login',{method:'POST',body:'{}'})).headers.get('set-cookie').split(';')[0];
  const request=(path,body)=>fetch(url+'/plugins/'+path,{headers:{Cookie,...(typeof body==='string'?{'Content-Type':'application/json'}:{})},...(body&&{method:'POST',body})});
  const session=await app.sessions.current();
  const form={account:bot,revision:'first'};
  const preview=await (await request('discord/binding',new URLSearchParams({...form,action:'preview'}))).text();
  const bind=await request('discord/binding',new URLSearchParams({...form,old:hidden(preview,'old'),target:session,action:'bind'}));
  assert.equal(bind.status,200,await bind.text());
  const service=app.runtime.services.get('discord-test').value;
  const state=async()=> (await request('autonomy/state')).json();
  const outputs=[],offered=new Set();
  const tasks=[['discord_get_voice_status',{}],['discord_send_sticker',{}],invite?['discord_invite_call',{text:'想跟我聊两句吗？'}]:['discord_send_message',{text:'模拟悄悄话'}],
    ['discord_send_message',{text:'重复不应送达'}],['discord_set_presence',{status:'idle'}],['discord_get_activity',{}]];
  let step=0;
  app.llm.chat=async input=>{
    for(const tool of input.tools??[])offered.add(tool.function.name);
    const runId=input.messages.map(m=>m.content).join('\n').match(/本轮ID：([\w-]+)/)?.[1];
    const prev=input.messages.at(-1);
    if(prev.role==='tool')outputs.push(prev.content);
    const [name,args]=tasks[step]??['autonomy_finish',{runId,decision:'acted',reason:'核对测试结果'}];
    if(step>tasks.length)return {text:'结束',toolCalls:[],usage:{}};
    return {text:'',toolCalls:[{id:'call_'+(++step),name,arguments:JSON.stringify(args)}],usage:{}};
  };
  await waitFor(async()=> (await (await request('discord/settings')).text()).includes('已开放 '+(invite?7:6)+' 项工具'));
  const check=await request('discord/autonomy-check',new URLSearchParams(form));
  assert.match((await check.json()).message,/会话和人格匹配/);
  assert.equal((await service.sent()).length,0);
  const wake=await request('autonomy/state',JSON.stringify({action:'wake',session}));
  assert.equal(wake.status,202,await wake.text());
  await waitFor(async()=>['completed','failed','interrupted'].includes((await state()).runs.at(0)?.phase));
  const result=(await state()).runs.at(0);
  assert.equal(result.phase,'completed',JSON.stringify([result,outputs]));
  assert.equal([...offered].filter(n=>n.startsWith('discord_')).length,invite?7:6);
  assert.match(outputs[0],/未通话/);
  assert.match(outputs[1],/晚安/);
  assert.match(outputs[2],/sent/);
  assert.match(outputs[3],/skipped/);
  assert.match(outputs[4],/submitted/);
  assert.match(outputs[5],/模拟游戏/);
  const messages=await service.sent();
  assert.equal(messages.length,1);
  if (invite) {
    assert.match(messages[0].body.content,/想跟我聊两句吗？/);
    const [go,accept,decline]=messages[0].body.components[0].components;
    assert.deepEqual(go,{type:2,style:5,label:'前往语音房',url:'https://discord.com/channels/100000000000000044/100000000000000033'});
    assert.deepEqual([accept.label,decline.label],['接听','暂不']);
    assert.deepEqual(await service.rooms(),[]);
    const click={type:3,id:'100000000000000008',application_id:bot,user:{id:owner},token:'fake',
      data:{component_type:2,custom_id:accept.custom_id},channel_id:'100000000000000003',
      message:{author:{id:bot},id:'100000000000000005',content:messages[0].body.content}};
    await service.click(click);
    await waitFor(async()=> (await service.updates()).length>0);
    assert.match((await service.updates())[0].content,/已接通/);
    assert.deepEqual(await service.rooms(),['100000000000000033']);
  } else assert.equal(messages[0].body.content,'模拟悄悄话');
  assert.equal((await service.presence())[0].status,'idle');
});
