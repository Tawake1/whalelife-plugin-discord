/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
// This parser also runs in the settings page to report errors before saving.
export function voiceChannelIds(value = '') {
  if (typeof value !== 'string') throw Error('语音频道 ID 格式无效。');
  const ids = [...new Set(value.split(/[\s,，]+/u).filter(Boolean))];
  if (ids.some(id => /^\d{21,}$/.test(id)))
    throw Error('这串数字太长，请检查两个频道 ID 之间是否少了逗号或换行。');
  if (!ids.every(id => /^[1-9]\d{16,19}$/.test(id)))
    throw Error('语音频道 ID 应为 17 至 20 位数字，请从 Discord 重新复制。');
  return ids;
}
