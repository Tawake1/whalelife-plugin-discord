/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
const lifetime = 60_000;
const normalize = text => text.normalize('NFKC').trim().toLowerCase();

export function callAliases(input = '') {
  if (typeof input !== 'string' || input.length > 512) throw Error('请缩短通话昵称列表。');
  const names = [...new Set(input.split(/[,，、\r\n]+/u).map(name => name.trim()).filter(Boolean))];
  if (names.length > 12 || names.some(name => name.length > 64 || !/[\p{L}\p{N}]/u.test(name)))
    throw Error('最多可填 12 个通话昵称，每个最多 64 个字符，并至少包含一个文字或数字。');
  return names;
}

function addressedTails(speech, names) {
  const line = normalize(speech);
  const greeting = /^(?:嘿|嗨|喂|诶|哎|hey\b|hi\b)[\s,，、!！]*/iu;
  const tails = [];
  for (const start of [line, line.replace(greeting, '')]) {
    for (const value of names) {
      const name = normalize(value);
      if (name && start.startsWith(name)) tails.push(start.slice(name.length).trimStart());
    }
  }
  return tails;
}

export function directlyAddressed(speech, names) {
  return addressedTails(speech, names).some(tail => !tail || /^[,、。.!！?？:：]/u.test(tail) ||
    /^(?:你|您|请|帮我|帮忙|在吗|在不在|能不能|可以帮|觉得呢)/u.test(tail));
}

// Match a complete request for the floor. A pause word at the start of a
// longer question (e.g. 等一下我们去哪吃饭) has a different meaning.
const floorRequests = [
  /^(?:先)?(?:等一下|等下|等一等|等等|稍等(?:一下)?|等会儿|停一停|停一下|停下|暂停(?:一下)?|打断一下)$/u,
  /^(?:先)?(?:别|不要)(?:再|继续)?(?:说|讲|念|读)(?:下去)?了?$/u,
  /^(?:先)?(?:让|听|等)我(?:先)?(?:把(?:这句|这句话|话))?(?:讲完|说完)$/u,
  /^(?:先)?(?:听我(?:先)?(?:说|讲)(?:一下|一句)?|让我(?:先)?(?:说|讲)(?:一下|一句|两句|句话)?)$/u,
  /^(?:我(?:想|要|能不能|可不可以|可以|能)?(?:先)?|(?:先)?让我(?:先)?)(?:插(?:一句(?:话)?|个(?:话|嘴))|补充(?:一下|一句|两句)|(?:说|讲)(?:两句|一句(?:话)?|句话))$/u,
  /^我(?:有句话|有话)(?:想|要)说$/u,
  /^我(?:刚才)?(?:还)?没(?:有)?(?:讲|说)完$/u,
];

function requestsFloor(tail) {
  const words = tail.replace(/[\s,、。.!?:]/gu, '')
    .replace(/^(?:不好意思|抱歉)?(?:麻烦(?:你|您)?|请)?(?:你|您)?(?:能不能|可不可以|能否|可以|能)?/u, '')
    .replace(/(?:好不好|好[吗么]|行不行|行吗|可以吗|吧|啊|呀|吗|么)$/u, '');
  if (floorRequests.some(pattern => pattern.test(words))) return true;
  // ASR can omit the comma between a brief pause and the request that follows.
  const rest = words.replace(/^(?:先)?(?:等一下|等等|稍等一下|停一下)/u, '');
  return rest !== words && floorRequests.some(pattern => pattern.test(rest));
}

export function asksToStop(speech, names) {
  return addressedTails(speech, names).some(requestsFloor);
}

export function isFollowUp(speech, invitation, sender, startedAt) {
  if (invitation?.sender !== sender || startedAt < invitation.from || startedAt >= invitation.from + 15000) return false;
  const line = normalize(speech);
  return /[?]$/u.test(line) || /(?:吗|么|呢|如何|怎么样|为什么|怎么办)[。.!]*$/u.test(line) ||
    /^(?:那|那么|所以)?(?:为什么|怎么|什么时候|有没有|能不能|可不可以|what\b|why\b|how\b)/iu.test(line);
}

export function createCallContext(dialogue) {
  const lines = [];
  function dropFirst() {
    clearTimeout(lines.shift().timer);
  }
  function clear() { while (lines.length) dropFirst(); dialogue?.consume(); }
  function remember(turn, heard) {
    const remaining = turn.at + lifetime - Date.now();
    if (remaining <= 0) return;
    while (lines.length >= 4) dropFirst();
    const line = {speaker:turn.nickname || turn.sender, id:turn.sender, text:heard.slice(0, 400), at:turn.at};
    line.timer = setTimeout(() => {
      const index = lines.indexOf(line);
      if (index >= 0) lines.splice(index, 1);
    }, remaining);
    line.timer.unref();
    lines.push(line);
  }
  function take(heard, prefix='【语音通话】', pending=dialogue?.background() ?? []) {
    const current = prefix + heard;
    const background = lines.filter(line => line.at + lifetime > Date.now()).map(({speaker,id,text}) =>
      JSON.stringify({说话人:speaker,账号:id,原话:text}));
    for (const line of pending) background.push(JSON.stringify(line));
    clear();
    while (background.length) {
      const message = '【刚才在场成员的发言】\n' + background.join('\n') + '\n' + current;
      if (message.length <= 16000) return message;
      background.shift();
    }
    return current;
  }
  return {remember, take, clear};
}
