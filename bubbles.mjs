/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { Script } from 'node:vm';

export const bubbleDefaults = Object.freeze({
  scope:'off', rule:'sentence', pattern:'', limit:150, minMs:1500, maxMs:3500
});

export function bubbleDelay({minMs,maxMs}) {
  return minMs + Math.random() * (maxMs - minMs);
}

export function validateBubbles(value = bubbleDefaults) {
  if (!value || !['off','dm','guild','all'].includes(value.scope) || !['sentence','line','custom'].includes(value.rule))
    throw Error('请选择有效的分段范围和规则。');
  if (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 2000)
    throw Error('分段字数上限须为 1 至 2000 的整数。');
  if (![value.minMs,value.maxMs].every(n => Number.isInteger(n) && n >= 0 && n <= 5000) || value.minMs > value.maxMs)
    throw Error('段间等待须在 0 至 5000 毫秒之间，最短时间不能大于最长时间。');
  if (typeof value.pattern !== 'string' || value.pattern.length > 500) throw Error('分段正则最多 500 个字符。');
  if (value.rule === 'custom') {
    if (!value.pattern.trim()) throw Error('请填写自定义分段正则。');
    try { new RegExp(value.pattern,'gmsu'); } catch { throw Error('分段正则无效，请填写 JavaScript 正则正文。'); }
  }
  return value;
}

// The configurable expression runs only on bounded input with a time limit.
const customCuts = new Script(`Array.from(text.matchAll(new RegExp(pattern,'gmsu')),
  match => [match.index, match[0].length])`);
const sentences = new Intl.Segmenter('zh',{granularity:'sentence'});

export function replyBubbles(text, kind, options = bubbleDefaults) {
  const {scope,rule,limit,pattern} = options;
  if ((scope !== 'all' && scope !== kind) || text.length > 2000 || [...text].length > limit) return [text];
  // Keep Discord formatting, code, lists and link targets together.
  if (/[`*_|]|~~/u.test(text) || /(?:https?:\/\/|\]\(|^\s*(?:>|#|[-+]\s|\d+[.)]\s))/mu.test(text)) return [text];
  const cuts = new Set([0,text.length]);
  if (rule === 'custom') {
    let matches;
    try { matches = customCuts.runInNewContext({text,pattern},{timeout:100,contextCodeGeneration:{strings:false,wasm:false}}); }
    catch { throw Error('分段正则执行超时，请简化后再试。'); }
    for (const [start,length] of matches) if (length) { cuts.add(start); cuts.add(start + length); }
  } else {
    for (const line of text.matchAll(/[^\r\n]+(?:\r\n|\r|\n)*/gu)) {
      cuts.add(line.index);
      if (rule !== 'sentence') continue;
      for (const part of sentences.segment(line[0])) cuts.add(line.index + part.index);
      for (const mark of line[0].matchAll(/[。！？!?～~…]+[”’」』）)]*/gu)) cuts.add(line.index + mark.index + mark[0].length);
    }
  }
  const boundaries = [...cuts].sort((a,b) => a-b);
  const parts = [];
  let start = 0;
  for (const end of boundaries.slice(1)) {
    const part = text.slice(start,end).trim();
    if (part) {
      if (parts.length === 7) { parts.push(text.slice(start).trim()); break; }
      parts.push(part);
    }
    start = end;
  }
  return parts.length ? parts : [text];
}
