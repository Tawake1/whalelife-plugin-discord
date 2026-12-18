/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { readFileSync } from 'node:fs';
import { platform, arch } from 'node:process';

const project = 'https://github.com/Tawake1/whalelife-plugin-discord';
const email='haoxuanlu234@gmail.com';
const qq='3269141406';
const author = 'https://github.com/Tawake1';
function packageVersion(path, name) {
  try {
    const pkg = JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
    if ((!name || pkg.name === name) && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version)) return pkg.version;
  } catch { /* Nonstandard layouts may not have a readable host manifest. */ }
  return 'N/A';
}
const version = packageVersion('./package.json');
const host = /\/plugins\/discord\//.test(import.meta.url) ? packageVersion('../../package.json','whalelife') : 'N/A';

// Positive allowlist only. Do not stringify status objects, endpoint errors, or config.
export function connectionSummary(state) {
  const code = state.lastError?.match(/ · (?:错误码|Error code) ([0-9]{3,6}|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|DisallowedIntents|TokenInvalid)(?=。|\. |$)/)?.[1];
  return ['Bot '+(state.online?'online':state.enabled?'offline':'disabled'),
    'Connection error code '+(code || 'N/A')].join('\n');
}

export function diagnosticSummary(state) {
  return ['Discord plugin '+version, 'WhaleLife '+host, 'OS '+platform+' '+arch,
    'Node '+process.version, connectionSummary(state)].join('\n');
}

export function supportPanel(state,en) {
  const t=(zh,english)=>en?english:zh;
  const issue=(kind,body)=>project+'/issues/new?title='+encodeURIComponent('['+kind+'] ')+'&amp;body='+encodeURIComponent(body);
  const privacy=t('公开页面，请勿填写 Token、密钥、用户或频道 ID、聊天记录及私人文件。','Public issue. Omit tokens, keys, user or channel IDs, chats and private files.');
  const bug=issue('Bug',privacy+'\n\n'+t('复现步骤\n1. \n\n预期结果\n\n实际结果\n\n可选 · 请核对后粘贴诊断信息','Steps to reproduce\n1. \n\nExpected result\n\nActual result\n\nOptional · Paste reviewed diagnostics here'));
  const idea=issue('Feature',privacy+'\n\n'+t('使用场景\n\n希望改进的地方\n\n理想效果','Use case\n\nWhat could improve?\n\nDesired behavior'));
  const link=(url,label)=>`<a target="_blank" rel="noopener noreferrer" href="${url}">${label}<span aria-hidden="true">↗</span></a>`;
  return `<dialog id="support-dialog" aria-labelledby="support-heading">
    <div class="draft-head"><h2 id="support-heading">${t('支持与反馈','Help & feedback')}</h2>
    <button type="button" id="support-close" aria-label="${t('关闭','Close')}" autofocus>×</button></div>
    <div class="support-links">${link(bug,t('报告问题','Report a bug'))}${link(idea,t('功能建议','Suggest a feature'))}
    ${link(author,t('联系作者 · GitHub 主页','Author · GitHub profile'))}${link(project,t('支持项目 · GitHub','Star on GitHub'))}</div>
    <div class="contacts">
      <div><button type="button" id="copy-email" aria-label="${t('复制邮箱地址','Copy email address')}"><b>${email}</b> <span>${t('复制','Copy')}</span></button>
        ${link('https://mail.google.com/mail/?view=cm&amp;fs=1&amp;to='+encodeURIComponent(email),t('用 Gmail 写信','Compose in Gmail'))}</div>
      <div><button type="button" id="copy-qq" aria-label="${t('复制 QQ 号','Copy QQ number')}">QQ · <b>${qq}</b> <span>${t('复制','Copy')}</span></button></div>
      <small id="contact-result" role="status"></small></div>
    <p>${t('反馈会打开 GitHub 草稿，由你提交。','Feedback opens a GitHub draft for you to submit.')} ${privacy}</p>
    <details><summary>${t('预览诊断信息','Preview diagnostics')}</summary>
    <p>${t('只复制下方内容，不会自动上传。N/A 表示无法获取或暂无记录。','Only the text below is copied. Nothing is uploaded automatically. N/A means unavailable or not recorded.')}</p>
    <pre tabindex="0" id="support-data">${diagnosticSummary(state)}</pre>
    <button class="primary" type="button" id="copy-summary">${t('复制诊断信息','Copy diagnostics')}</button>
    <small id="copy-result" role="status"></small></details>
    <footer>Discord v${version} · Made with ♡ by Tawake</footer>
  </dialog>`;
}

export function setupSupport() {
  const dialog=document.getElementById('support-dialog');
  if (!dialog) return;
  const en=document.documentElement.lang==='en';
  const contact=document.getElementById('contact-result');
  const result=document.getElementById('copy-result');
  document.getElementById('support-open').addEventListener('click',()=>{
    result.textContent='';
    contact.textContent='';
    dialog.showModal();
  });
  document.getElementById('support-close').addEventListener('click',()=>dialog.close());
  function selectForCopy(data,result) {
    const range=document.createRange();
    range.selectNodeContents(data);
    const selection=window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    result.textContent=en?'Text selected. Copy it manually.':'已选中，请手动复制。';
  }
  function enableCopy(button,data,status,message) {
    button.addEventListener('click',async()=>{
      try {
        await navigator.clipboard.writeText(data.textContent);
        status.textContent=message;
      } catch { selectForCopy(data,status); }
    });
  }
  const address=document.getElementById('copy-email');
  const number=document.getElementById('copy-qq');
  enableCopy(address,address.querySelector('b'),contact,en?'Email copied':'邮箱地址已复制');
  enableCopy(number,number.querySelector('b'),contact,en?'QQ number copied':'QQ 号已复制');
  enableCopy(document.getElementById('copy-summary'),document.getElementById('support-data'),result,en?'Copied':'已复制');
}
