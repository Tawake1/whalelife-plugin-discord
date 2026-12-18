/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { clientText, settingsText, systemText } from './english.mjs';

// Serialized into the CSP-protected settings script as well as used in Node tests.
// Only explicit labels go through this function, never channel or persona names.
export function ui(label) {
  return typeof discordLabels !== 'undefined' && Object.hasOwn(discordLabels,label) ? discordLabels[label] : label;
}
export const browserLabels = JSON.stringify({...clientText,...Object.fromEntries(
  Object.entries(systemText).filter(([key])=>key.includes('频道 ID'))
)}).replaceAll('<','\\u003c');

function translator(catalog) {
  const keys = Object.keys(catalog).sort((a,b)=>b.length-a.length);
  const phrases = new RegExp(keys.map(key=>key.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'gu');
  return text=>Object.hasOwn(catalog,text) ? catalog[text] : text.replace(phrases,key=>catalog[key]);
}
const translateNotice = translator({...systemText,
  '识图模型没有返回完整描述，请重新发送图片，或用文字补充。':'Incomplete image description. Resend or add text.',
  '请重新选择语音陪伴模式。':'Select a companion mode.',
  '请选择主动陪伴的等待时间。':'Choose a topic delay.',
  '附带图片超过单图上限。':'Attachment exceeds the image limit.',
  '【附件状态】':'Attachments · ',
  '，内容未知。':'. Contents unknown.',
  '本次没有图片识别结果。':'No images recognized.',
  ' MiB，未送入识图模型，内容未知。':' MiB. Not sent to the vision model.',
  '。这些图片未送入识图模型，内容未知。':'. These images were not sent to the vision model.'
});

// Only for plugin-generated notices. Never use for a normal chat reply or model input.
export function notice(text,language) {
  if (language!=='en' || !text) return text;
  if (Object.hasOwn(settingsText,text)) return settingsText[text];
  return translateNotice(text);
}

const translateLabel=translator(settingsText);
export function englishMarkup(markup) {
  // Interpolated text is entity-escaped by settings.mjs before this pass. Translate
  // only template labels, never form values, data attributes, code or scripts.
  const label=text=>text.replace(/^(\s*)([\s\S]*?)(\s*)$/,(_,left,body,right)=>{
    if (!/[\u3400-\u9fff。]/u.test(body)) return text;
    const en=translateLabel(body);
    return left+en+right;
  });
  return markup.replace(/<[^>]+>|[^<]+/g,chunk=>chunk.startsWith('<')
    ? chunk.replace(/( (?:title|placeholder|aria-label)=")([^"]*)"/g,(_,prefix,value)=>prefix+label(value)+'"')
    : label(chunk))
    .replace(/([a-zA-Z0-9.])(<a href="#)/g,'$1 $2')
    .replace(/(<\/(?:a|strong|code)>)([A-Za-z0-9])/g,'$1 $2')
    .replace(/(<\/a>)\s*([,.])(<a )/g,'$1$2 $3');
}
