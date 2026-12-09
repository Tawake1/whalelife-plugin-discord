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

export function asksToStop(speech, names) {
  return addressedTails(speech, names).some(tail =>
    /^(?:请)?(?:等一下|等一等|等等|稍等一下|先停一下|停一下|暂停一下|先别说了|先停下|暂停|停下)(?:吧|好吗)?$/u.test(
      tail.replace(/[\s,、。.!?:]/gu, '')));
}

export function isFollowUp(speech, invitation, sender, startedAt) {
  if (invitation?.sender !== sender || startedAt < invitation.from || startedAt >= invitation.from + 15000) return false;
  const line = normalize(speech);
  return /[?]$/u.test(line) || /(?:吗|么|呢|如何|怎么样|为什么|怎么办)[。.!]*$/u.test(line) ||
    /^(?:那|那么|所以)?(?:为什么|怎么|什么时候|有没有|能不能|可不可以|what\b|why\b|how\b)/iu.test(line);
}

export function createCallContext() {
  const lines = [];
  function dropFirst() {
    clearTimeout(lines.shift().timer);
  }
  function clear() { while (lines.length) dropFirst(); }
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
  function take(heard) {
    const current = '【语音通话】' + heard;
    const background = lines.filter(line => line.at + lifetime > Date.now()).map(({speaker,id,text}) =>
      JSON.stringify({说话人:speaker,账号:id,原话:text}));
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
