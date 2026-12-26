import assert from 'node:assert/strict';
import test from 'node:test';
import {createGuestProfiles,guestNotes} from '../settings-guests.mjs';
import {requiresReconnect} from '../settings-theme.mjs';
import {setupPage} from '../settings.mjs';
import {configFromSaved} from '../plugin.mjs';

const [owner,a,b,c,d,e] = Array.from({length:6},(_,i)=>'10000000000000000'+i);
function fixture() {
  const config = {owner,callGuest:a};
  const files = {};
  const ctx = {signal:new AbortController().signal,config:{
    read:async f=>structuredClone(files[f] || {}),
    save:async(f,data)=>{ files[f]=structuredClone(data); }
  }};
  const requests = [];
  const client = {rest:{get:async path=>{
    requests.push(path);
    return {id:path.slice(7),username:'whale',global_name:'鲸',avatar:'a'.repeat(32)};
  }}};
  return {ctx,config,client,requests,files};
}

test('好友备注只保留已授权 ID，限制长度、清理控制符，不触发重连',()=>{
  assert.deepEqual(guestNotes({[a]:' 一\n二 ',[b]:'😺'.repeat(40),[c]:'out'},a+'，'+b,owner),
    {[a]:'一二',[b]:'😺'.repeat(32)});
  assert.deepEqual(guestNotes({[a]:'旧备注'},'',owner),{});
  assert.deepEqual(guestNotes(null,a,owner),{});
  assert.equal(requiresReconnect({name:'callGuestNotes'}),false);
  assert.equal(requiresReconnect({name:'callGuest'}),true);
});

test('预览限制四人，不查询本人和无效 ID，缓存仅在名单保存后落盘，离线重启可读',async()=>{
  const {ctx,config,client,files,requests} = fixture();
  const downloads = [];
  const store=createGuestProfiles(ctx,()=>config,()=>client,async(url,options)=>{
    downloads.push([url,options.redirect,options.credentials]);
    return new Response(Buffer.from('89504e470d0a1a0a','hex'),{headers:{'content-type':'image/png'}});
  });
  for (const value of [owner,'123','/users/@me',[a,b,c,d,e].join(',')]) await assert.rejects(store.lookup(value));
  assert.deepEqual(requests,[]);
  const rows=await store.lookup(a+','+a+' '+b);
  assert.equal(rows.length,2);
  assert.match(rows[0].avatar,/^data:image\/png;base64,/);
  assert.deepEqual(downloads[0],['https://cdn.discordapp.com/avatars/'+a+'/'+'a'.repeat(32)+'.png?size=64','error','omit']);
  assert.deepEqual(Object.keys(files['guest-profiles.json']),[a]);
  await store.lookup(a);
  assert.equal(downloads.length,2);
  config.callGuest=b;
  await store.saved();
  assert.deepEqual(Object.keys(files['guest-profiles.json']),[b]);
  const offline=createGuestProfiles(ctx,()=>config,()=>null);
  const [cached,unknown]=await offline.lookup(b+' '+a);
  assert.equal(cached.cached,true);
  assert.equal(cached.name,'鲸');
  assert.equal(cached.avatar,rows[1].avatar);
  assert.equal(unknown.name,undefined);
  config.callGuest='';
  await offline.saved();
  assert.deepEqual(files['guest-profiles.json'],{});
});

test('无效头像、越限响应和 Discord 查询失败不覆盖已保存身份，移除期间的迟到响应不能恢复资料',async()=>{
  const {ctx,config,client,files}=fixture();
  let count=0;
  const store=createGuestProfiles(ctx,()=>config,()=>client,async()=>{
    count++;
    return new Response(Buffer.alloc(25000),{headers:{'content-type':'image/png'}});
  });
  assert.equal((await store.lookup(a))[0].avatar,'');
  client.rest.get=async()=>({id:a,username:'Guest',avatar:'../somewhere'});
  assert.equal((await store.lookup(a))[0].name,'Guest');
  assert.equal(count,1);
  client.rest.get=async()=>{ throw Error('offline'); };
  assert.equal((await store.lookup(a))[0].cached,true);
  const started=Promise.withResolvers(), pending=Promise.withResolvers();
  client.rest.get=async()=>{started.resolve(); return pending.promise;};
  const lookup=store.lookup(a);
  await started.promise;
  config.callGuest='';
  await store.saved();
  pending.resolve({id:a,username:'Late'});
  await lookup;
  assert.deepEqual(files['guest-profiles.json'],{});
});

test('英文名单保留原始 ID 和中文备注，用户输入不能关闭文本框或注入脚本',()=>{
  const config=configFromSaved({language:'en',callGuest:a+'，'+b,callGuestNotes:{[a]:'通话好友</textarea><script>',[c]:'never-include'}});
  const routes=new Map();
  setupPage({web:{page:(url,fn)=>routes.set(url,fn),api(){}}},{state:()=>({config,personas:[],imageModels:[]})});
  let html;
  routes.get('/plugins/discord/settings')({},{writeHead(){},end:content=>{html=content;}});
  assert.ok(html.includes('Call guests (up to 4)'));
  assert.ok(html.includes(a+'，'+b));
  assert.ok(html.includes('&#36890;&#35805;'));
  assert.equal(html.split('<script>').length,2);
  assert.ok(!html.includes('never-include'));
});
