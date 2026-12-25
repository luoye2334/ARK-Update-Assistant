'use strict';
const $ = (id) => document.getElementById(id);
let language = 'zh', languageMode = 'system', switching = false;
const tr = (value) => translate(value, language);
const selectors = [$('language'), $('noticeLanguage')];
// Bind the original static text once. Retain nested controls, SVG icons and runtime state.
const staticLabels = [];
const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
for (let node = walker.nextNode(); node; node = walker.nextNode()) {
  const source = node.data;
  if (/\p{Script=Han}/u.test(source)) staticLabels.push(() => {
    node.data = language === 'zh' ? source : source.replace(source.trim(), tr(source));
  });
}
for (const node of document.querySelectorAll('[aria-label]')) {
  const source = node.getAttribute('aria-label');
  staticLabels.push(() => node.setAttribute('aria-label', tr(source)));
}
function applyLanguage(data) {
  const changed = language !== data.language;
  language = data.language;
  languageMode = data.languageMode;
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  for (const update of staticLabels) update();
  for (const selector of selectors) {
    selector.replaceChildren(new Option(tr('跟随系统语言'), 'system'),
      new Option('简体中文', 'zh'), new Option('English', 'en'));
    selector.value = languageMode;
  }
  if (changed && notice.open) resetReading();
}
for (const selector of selectors) {
  selector.onchange = async () => {
    if (switching || closed) return;
    switching = true;
    for (const control of selectors) control.disabled = true;
    try {
      actual = await request('lang-' + selector.value);
      applyLanguage(actual);
      paint(sim || actual);
    } catch {
      selector.value = languageMode;
      const error = '无法保存语言设置，请检查本机目录权限。';
      if (notice.open) text('readHint', error);
      else window.alert(tr(error));
    } finally {
      switching = false;
      for (const control of selectors) control.disabled = false;
    }
  };
}
const token = location.hash.slice(1) || sessionStorage.getItem('page');
sessionStorage.setItem('page', token);
history.replaceState(null, '', '/');
const GiB = 2 ** 30;
const bytes = (n) =>
  n == null
    ? '—'
    : !n
      ? '0 MiB'
      : n >= GiB
        ? (n / GiB).toFixed(2) + ' GiB'
        : (n / 2 ** 20).toFixed(1) + ' MiB';
const text = (id, value) => {
  $(id).textContent = tr(value);
};
const element = (name, value, cls) => {
  const el = document.createElement(name);
  el.textContent = tr(value);
  if (cls) el.className = cls;
  return el;
};
let actual,
  sim,
  frame,
  dialog = '',
  seen = '',
  closed = false,
  polling = false;
const titles = {
  scan: '正在检测本机安装',
  online: '在线检查更新',
  missing: '尚未找到游戏',
  current: '本机暂无待更新项',
  ready: '有可用更新',
  blocked: '还需要一点准备',
  auth: '等待 Steam 授权',
  review: '等待确认更新',
  metadata: '核对内容清单',
  download: '正在下载增量数据',
  old: '检查原始文件',
  patch: '正在原地写入',
  verify: '正在验证新版本',
  commit: '正在提交安装记录',
  finished: '更新已完成',
  error: '任务已停止',
};
async function request(action) {
  const res = await fetch(action ? '/action' : '/status', {
    method: action ? 'POST' : 'GET',
    headers: { 'X-ARK-Page': token },
    body: action || null,
    cache: 'no-store',
  });
  if (!res.ok) throw Error('request');
  return res.json();
}
function modal(type, title) {
  dialog = type;
  text('modalTitle', title);
  $('content').replaceChildren();
  if (!$('modal').open) $('modal').showModal();
}
function close() {
  if (dialog === 'qr') $('content').replaceChildren();
  if ($('modal').open) $('modal').close();
  dialog = '';
}
function note(t) {
  $('content').append(element('p', t));
}
function button(t, cb) {
  const b = element('button', t, 'cta');
  b.onclick = cb;
  $('content').append(b);
  return b;
}
function repairHelp(s) {
  modal('repair','如何检查安装');
  note(s.message);
  if(s.failedFile)note(tr('校验失败的文件')+' · '+s.failedFile);
  note('先备份存档并退出游戏。检查游戏盘剩余空间和安全软件的隔离记录。');
  note('在 Steam 库中右键 ARK → 属性 → 已安装文件 → 验证游戏文件的完整性。验证可能触发下载，请预留空间。');
  note('等待 Steam 修复结束，再重新检测。不要手改 StateFlags、删除安装记录或替换主程序。');
  button('Steam 下载页 ↗',()=>{close();send('steam');});
  button('知道了',close);
}
function scratchSummary(t) {
  if (!t?.ramPeak && !t?.spill) return '';
  return tr('调度内存峰值') + ' ' + bytes(t.ramPeak) + ' · ' +
    tr('磁盘临时缓存') + ' ' + bytes(t.spill);
}
function detail() {
  const s = sim || actual;
  modal('logs', '活动记录');
  if (!s?.log?.length) note('当前没有事件。');
  for (const item of s?.log || []) {
    const row = element('div', '', 'entry');
    row.append(element('time', item.at), document.createTextNode(item.directory?directoryLine(item.directory):tr(item.text)));
    $('content').append(row);
  }
}
function networkSettings() {
  if (sim || !actual?.network || actual.busy) return;
  modal('network', '网络设置');
  if(actual.mode==='client')note('这里的代理和并发设置仅用于独立下载。客户端下载由 Steam 管理。');
  const current = actual.network;
  const choices = element('div', '', 'methods');
  const help = element('p', '', 'methodHint');
  const input = element('input', '', 'proxyAddress');
  input.type = 'text';
  input.id = 'proxyAddress';
  input.placeholder = 'http://127.0.0.1:7890';
  input.setAttribute('aria-label', tr('手动代理地址'));
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 300;
  input.value = current.address;
  const warning = element('div', '', 'proxyError');
  warning.setAttribute('role', 'alert');
  note(tr('当前连接方式 ·') + ' ' + tr(current.label));
  $('content').append(choices, help, input, warning);
  const compat=element('label',''),httpChunks=element('input','');
  httpChunks.type='checkbox';
  httpChunks.id='httpChunks';
  httpChunks.checked=current.httpChunks===true;
  compat.append(httpChunks,document.createTextNode(tr('允许 HTTP 备用下载（仅限直连）')));
  const explanation=element('p','仅 HTTPS 数据节点连接失败时尝试免令牌的加密数据块。HTTP 会暴露请求路径，可能被干扰。登录和清单始终加密。','methodHint');
  $('content').append(compat,explanation);
  const transfer=element('div','','transferSettings');
  const parallel=element('select',''), parallelLabel=element('label','下载并发');
  parallel.id=parallelLabel.htmlFor='parallel';
  const presets=[0,4,8,12,16,24,32,48,64];
  for (const n of presets) {
    const option=element('option',n?String(n):'自动');
    option.value=String(n);
    parallel.append(option);
  }
  const other=element('option','自定义');
  other.value='custom';
  parallel.append(other);
  const custom=element('input','');
  custom.id='customParallel';
  custom.type='number';
  custom.min='1';
  custom.step='1';
  custom.required=true;
  custom.setAttribute('aria-label',tr('自定义下载并发'));
  custom.value=String(current.parallel||32);
  parallel.value=presets.includes(current.parallel||0)?String(current.parallel||0):'custom';
  parallel.onchange=()=>{ custom.hidden=parallel.value!=='custom'; };
  parallel.onchange();
  const slowLabel=element('label',''), slowSwitch=element('input','');
  slowSwitch.id='slowSwitch';
  slowSwitch.type='checkbox';
  slowSwitch.checked=current.slowSwitch!==false;
  slowLabel.append(slowSwitch,document.createTextNode(tr('多节点并行与自动切换')));
  transfer.append(parallelLabel,parallel,custom,slowLabel);
  const directLabel=element('label','','chunkRoute'),directChunks=element('input','');
  directChunks.type='checkbox';
  directChunks.id='directChunks';
  directChunks.checked=current.directChunks===true;
  directLabel.append(directChunks,document.createTextNode(tr('仅游戏数据块直连')));
  const routeHint=element('p','登录和清单仍按上方设置连接。启用后，Steam 下载节点可看到直连 IP。','methodHint');
  $('content').append(transfer,element('p','建议先用自动模式。自定义可输入正整数，内存紧张时会降低实际并发。','methodHint'),directLabel,routeHint);
  const hints = {
    system:
      '优先读取 Windows 的自动配置脚本或已启用的代理。未设置时读取 HTTPS_PROXY、HTTP_PROXY，没有代理则直连。',
    direct: '本次选择将用于后续更新，助手不使用系统或环境变量代理。',
    manual: '填写可信的 HTTP 或 HTTPS 代理地址。请勿填写账号、密码、路径或参数。',
  };
  let mode = current.mode;
  function choose(value) {
    mode = value;
    input.hidden = value !== 'manual';
    compat.hidden=explanation.hidden=value!=='direct';
    directLabel.hidden=routeHint.hidden=value==='direct';
    help.textContent = tr(hints[value]);
    warning.textContent = '';
    for (const b of choices.children) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  }
  for (const [key, label] of [
    ['system', '跟随系统'],
    ['direct', '直连'],
    ['manual', '手动指定'],
  ]) {
    const b = element('button', label);
    b.dataset.mode = key;
    b.onclick = () => choose(key);
    choices.append(b);
  }
  choose(mode);
  note(
    '仅影响助手的 Steam 登录、清单请求和下载。不会修改 Windows 或 Steam 设置。手动地址仅存本机，更新期间不可切换。',
  );
  const save = button('保存网络设置', async () => {
    if (!custom.hidden && !custom.reportValidity()) return;
    save.disabled = true;
    try {
      const res = await fetch('/network', {
        method: 'POST',
        headers: { 'X-ARK-Page': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, address: mode === 'manual' ? input.value.trim() : '', httpChunks:mode==='direct' && httpChunks.checked,
          parallel:custom.hidden?Number(parallel.value):custom.valueAsNumber,slowSwitch:slowSwitch.checked,
          directChunks:mode!=='direct' && directChunks.checked }),
      });
      if (!res.ok) throw Error();
      actual = await res.json();
      if (dialog === 'network') close();
      paint(actual);
    } catch {
      warning.textContent = tr('无法保存，请检查代理地址、目录权限与当前任务状态。');
    } finally {
      save.disabled = false;
    }
  });
}
$('network').onclick = networkSettings;
const numberId = x=>/^[1-9]\d{0,19}$/.test(String(x))?String(x):'—';
function manifestRows(s) {
  const m=s.manifestCheck,c=s.comparison,rows=[];
  if(m) rows.push(tr('本体内容库')+' 2399831   ·   Build '+numberId(m.from)+' → '+numberId(m.to),
    tr('已安装清单')+'  '+numberId(m.installed),tr('更新计划')+'  '+numberId(m.planned),
    tr('本机缓存的目标')+'  '+numberId(m.cached));
  if(c) rows.push(tr('在线核对')+'  '+numberId(c.depot)+'   ·   Build '+numberId(c.build),
    tr('已安装清单')+'  '+numberId(c.installed),tr('核对目标')+'  '+numberId(c.planned),
    tr('在线清单')+'  '+numberId(c.online));
  return rows;
}
$('inspectManifest').onclick=()=>{
  modal('manifest','清单对照');
  const hints={
    match:'本机计划与缓存一致，仍需在线验证。',
    different:'本机计划与缓存不一致。请在 Steam 重新准备更新。',
    multiple:'发现多个更新目标。请在 Steam 重新准备更新。',
    unchanged:'本体清单未变，更新可能只涉及其他内容库。',
    source:'差分文件的起始清单与安装记录不同，请在 Steam 重新准备更新。',
    missing:'未找到本体的差分文件。请等待 Steam 完成准备。',
    unknown:'没有与目标版本对应的完整缓存，暂时无法离线判断。'
  };
  if(actual.manifestCheck) note(hints[actual.manifestCheck.status]||hints.unknown);
  if(actual.comparison && actual.diagnostic) note(actual.message);
  $('content').append(element('pre',manifestRows(actual).join('\n'),'summary'));
  note('「—」表示没有可用数据。离线结果仅供参考，无法代替在线校验。');
  button('知道了',close);
};
function directoryLine(r){
  const source={primary:'原始目录',expanded:'扩展目录',region:'备用区域',session:'Steam 会话目录'};
  const prefix=tr(source[r.source]||'内容目录')+' '+r.cell+' · App '+r.app+' · ';
  if(r.code)return prefix+r.code;
  return prefix+[
    ['原始返回',r.total],['HTTPS 可用',r.accepted],['类型不符',r.type],
    ['不支持 HTTPS',r.transport],['域名异常',r.host],['应用不符',r.scope],
    ['重复',r.duplicate],['已尝试',r.excluded],['其中 HTTP 候选',r.http]
  ].map(([key,n])=>tr(key)+' '+n).join(' · ');
}
function probeRows(p) {
  if(!p?.login||!p.content)return [];
  return [[tr('登录服务器目录'),p.login],[tr('HTTPS 内容目录'),p.content]].map(([name,r])=>{
    const code=/^(OK|ARK-3\d{3}|PROXY|TLS|TIMEOUT|HTTP [345]\d\d|E[A-Z_]{2,20})$/.test(r.code)?r.code:'UNKNOWN';
    const count=Number.isSafeInteger(r.count)?'   ·   '+tr('节点数')+' '+r.count:'';
    return name+'   '+code+count+(Number.isSafeInteger(r.ms)?'   ·   '+r.ms+' ms':'');
  });
}
function showProbe(p){
  if(dialog!=='probe'||p?.checking||!p?.login||$('probeDone'))return;
  const result=$('probeStatus');
  result.id='probeDone';
  const details=(p.content.attempts||[]).map(directoryLine);
  result.textContent=[probeRows(p).join('\n'),...details].join('\n\n');
  if(p.login.code==='OK'&&p.content.code==='OK')note('两个目录均可访问。可关闭此窗口继续。');
  else if([p.login.code,p.content.code].includes('TLS'))note('无法验证安全连接。请检查系统时间和代理，不要关闭证书验证。');
  else note('请检查网络设置。未使用代理时可尝试直连或切换手机热点。遇到 403 或 429 请勿反复重试。');
  button('知道了',close);
}
$('probe').onclick=async()=>{
  modal('probe','网络检测');
  note('仅通过当前网络设置查询 Steam 公开目录，不登录、不下载游戏。检测结果不能保证账号授权或实际下载成功。');
  const status=element('pre','正在检测网络…','summary');
  status.id='probeStatus';
  status.setAttribute('role','status');
  $('content').append(status);
  await send('probe');
  if(dialog==='probe'&&!actual.probe)status.textContent=tr('检测未启动，请在空闲时重试。');
};
let expanded = false, lastScan = '', lastHistory = '', lastChoices = '';
function checks(s) {
  const a = s.prep || {};
  const steps = [['Steam 游戏库',a.libraries>0],['游戏安装',!!a.installed],['已安装内容库',a.depots>0]];
  if(s.mode==='client' && a.installed && s.phase!=='current'){
    steps.push(['目标版本',!!a.target],['内容清单',!!a.manifests],['磁盘空间',!!a.space]);
  } else if (s.mode==='online' && a.installed && s.phase!=='current') {
    steps.push(['在线目标版本',!!a.target],['官方内容清单',!!a.manifests],['磁盘空间',!!a.space]);
  } else if (a.pending) steps.push(['目标版本',!!a.target],['差分文件',!!a.delta],
    ['内容清单',!!a.manifests],['磁盘空间',!!a.space]);
  return steps;
}
function paintPrep(s) {
  $('prep').hidden = !!sim;
  if (sim) return;
  $('inspectManifest').hidden=!(s.manifestCheck||s.comparison);
  const legacy=s.mode==='legacy';
  const clientMode=s.mode==='client';
  $('switchClient').hidden=!s.install || s.phase==='finished';
  $('switchClient').disabled=!!s.busy;
  text('switchClient',clientMode?'备用 · 独立下载':'切回 Steam 客户端');
  $('switchClient').onclick=()=>send(clientMode?'scan-online':'scan-client');
  $('changeMode').hidden=clientMode || !s.install || s.phase==='finished';
  $('changeMode').disabled=!!s.busy;
  text('changeMode',legacy?'切回在线规划':'备用方案 · Steam 预下载');
  $('changeMode').onclick=()=>send(legacy?'scan-online':'scan-legacy');
  $('probe').disabled=!!s.busy;
  if(dialog==='probe')showProbe(s.probe);
  const key = [s.phase,s.diagnostic?.code,s.manual].join('/');
  if (key !== lastScan) {
    expanded = ['blocked','missing','error'].includes(s.phase);
    lastScan = key;
  }
  const list = checks(s);
  text('prepToggle',tr('更新准备')+'   '+list.filter(row=>row[1]).length+' / '+list.length+(expanded?'  ▴':'  ▾'));
  $('prepToggle').setAttribute('aria-expanded',String(expanded));
  $('checks').hidden = !expanded;
  const first = list.findIndex(row=>!row[1]);
  $('checks').replaceChildren(...list.map(([label,ok],i)=>element('span',
    (ok?'✓  ':i===first?'◷  ':'○  ')+tr(label),ok?'pass':i===first?'pending':'')));
  if (s.prep?.skipped) $('checks').append(element('span',tr('跳过异常库')+' '+s.prep.skipped,'pending'));
  if (s.manual) $('checks').append(element('span','已手动选择，仅本次运行有效'));
  $('pickGame').disabled = $('autoGame').disabled = !!s.busy;
  text('pickGame',s.picking?'请在 Windows 中选择…':'选择游戏目录');
  $('autoGame').hidden = !s.manual;
  $('history').disabled = !s.install || s.busy || s.checkingMods || s.phase==='finished';
  const choiceKey = JSON.stringify([s.choices,s.busy]);
  if (lastChoices!==choiceKey) {
    lastChoices=choiceKey;
    $('choices').replaceChildren(...(s.choices||[]).map((root,i)=>{
      const b=element('button',root);
      b.disabled=!!s.busy;
      b.onclick=()=>send('select-'+i);
      return b;
    }));
  }
  if (dialog==='history') showHistory(s.history);
}
$('prepToggle').onclick=()=>{expanded=!expanded;paintPrep(actual);};
async function selectGame(key) {
  close();
  $('pickGame').disabled=true;
  text('pickGame',key==='pick-game'?'请在 Windows 中选择…':'正在检查…');
  await send(key);
  // Keep the UI responsive on return from the native dialog.
  for (let i=0; i<100 && !closed && actual?.picking; i++) {
    await new Promise(resolve=>setTimeout(resolve,i<20?180:450));
    await poll();
  }
}
$('pickGame').onclick=()=>{
  modal('picker','选择游戏目录');
  const roots=actual.gameRoot?[actual.gameRoot]:actual.choices||[];
  if(roots.length) {
    note('直接选择已识别的安装，或浏览其他文件夹。');
    roots.forEach((root,i)=>{
      const option=button(root,()=>selectGame(actual.gameRoot?'use-current':'select-'+i));
      option.classList.add('gameChoice');
    });
  } else note('请选择 steamapps 下 common 中的 ARK 游戏文件夹。');
  button('浏览其他文件夹…',()=>selectGame('pick-game'));
};
$('autoGame').onclick=()=>send('auto-game');
$('history').onclick=async()=>{
  lastHistory='';
  modal('history','缓存管理');
  note('正在核对历史缓存…');
  await send('cache-scan');
};
function showHistory(h) {
  if(!h || lastHistory===JSON.stringify(h)) return;
  lastHistory=JSON.stringify(h);
  modal('history','缓存管理');
  if (h.status==='checking') return note('正在核对历史缓存…');
  if (h.status==='cleaning') return note('正在清理已确认的缓存…');
  if (h.status==='failed') return note('缓存操作未完成。请确认没有其他更新任务，重新检测后再试。');
  note('仅清理已完成更新且校验通过的历史数据块。保留当前补丁、恢复数据、备份和未知文件。');
  const done=h.status==='done';
  $('content').append(element('pre',[
    tr(done?'已释放':'预计可释放')+'  '+bytes(done?h.removed:h.bytes),
    tr('受保护的任务')+'  '+h.protectedJobs,tr('跳过的异常项')+'  '+h.skipped
  ].join('\n'),'summary'));
  if (!done && h.bytes>0) button('确认清理',()=>send('cache-clean'));
  else button('知道了',close);
}
function feedback(experience = false) {
  const success = actual?.phase === 'finished' && !actual?.diagnostic;
  const sharing = experience || success;
  modal('feedback',sharing?'分享使用体验':'反馈问题');
  if (sharing) note('项目还在开发阶段，你的体验对我很重要。欢迎到 GitHub 仓库留言。');
  note('请勿在公开反馈中分享账号、验证码、二维码、路径或原始日志。');
  const info = actual?.diagnostic;
  const stage = tr(info?.stage || titles[actual?.phase] || '界面或启动');
  const code = info?.code || tr('无错误码');
  const version = actual?.version ? actual.version + (actual.revision?' R'+actual.revision:'') : tr('未知');
  const count = n=>Number.isSafeInteger(n)?n:'—';
  const summary = sharing ? tr('助手版本')+'  '+version : [
    tr('助手版本')+'  '+version, tr('发生阶段')+'  '+stage, tr('错误代码')+'  '+code,
    ...(code==='ARK-1109'?[actual.stateInfo?.flags===actual.install?.flags?actual.stateInfo.text:('StateFlags  '+count(actual.install?.flags))]:[]),
    'Windows x64',tr('游戏库数量')+'  '+count(actual.prep?.libraries),
    tr('跳过异常库')+'  '+count(actual.prep?.skipped),
    tr('已安装内容库')+'  '+count(actual.install?.depots?.length),
    tr('恢复模式')+'  '+(actual.recovery?'ON':'OFF'),
    tr('网络设置')+'  '+(['manual','direct','system'].includes(actual.network?.mode)?actual.network.mode:'—'),
    ...manifestRows(actual), ...probeRows(actual.probe),
    ...checks(actual).map(([name,ok])=>(ok?'✓  ':'○  ')+tr(name))
  ].join('\n');
  note('将前往公开的 GitHub Issues。下列信息会预填到草稿中，提交前仍可编辑。');
  $('content').append(element('pre', summary, 'summary'));
  if (!sharing) note('请补充复现步骤。不要上传原始日志、路径、账号、密码、验证码、二维码或控制台链接。');
  const dest = new URL('https://github.com/luoye2334/ARK-Update-Assistant/issues/new');
  dest.searchParams.set('title',sharing
    ? tr(success?'[更新成功]':'[使用体验]')+' v'+version
    : tr('[反馈]') + ' ' + stage + ' · ' + code);
  dest.searchParams.set(
    'body',
    sharing ? summary+'\n\n'+tr('这次更新顺利吗？有哪些地方值得改进？')+'\n\n' : summary +
      tr('\n\n### 操作步骤\n\n### 实际现象与预期结果\n\n<!-- 公开反馈前请删除账号、凭据、本机路径等隐私信息。 -->'),
  );
  const link = element('a', '前往 GitHub 填写反馈 ↗', 'issueLink');
  link.href = dest.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  $('content').append(link);
}
$('feedback').onclick = $('reportError').onclick = () => feedback();
$('shareThoughts').onclick = () => feedback(true);
const demoChannel = new BroadcastChannel('ark-demo-progress');
function broadcastDemo() {
  if (!sim) return;
  const { phase, done, speed, paused, totals, trace } = sim;
  demoChannel.postMessage({ language, phase, done, speed, paused, totals, trace });
}
demoChannel.onmessage = broadcastDemo;
setInterval(broadcastDemo, 1800);
$('terminal').onclick = () => {
  const tab = window.open(sim ? '/terminal#demo' : '/terminal', '_blank');
  if (!tab) window.alert(tr('请允许本机页面打开新标签页。'));
};

const backupErrors = {
  folder: '请选择游戏目录以外的本机文件夹，不能使用链接或重定向目录。',
  running: '请先关闭 ARK，再备份存档。',
  empty: '未找到可备份的存档，请检查游戏目录。',
  link: '发现链接或特殊文件，备份已停止。',
  space: '备份盘空间不足，请另选文件夹。',
  changed: '存档已变化或校验失败，请退出游戏后重试。',
  preference: '副本已校验，但未能记住文件夹。',
  failed: '备份未完成。请检查文件夹权限和剩余空间后重试。',
};
const countDescription='助手只从 GitHub 读取公开的安装包下载量，不上报更新结果，也不发送设备标识。GitHub 可能看到请求的来源 IP。';
$('countInfo').onclick=()=>{
  modal('metrics','下载统计');
  note('统计所有公开版本的 Windows x64 ZIP 安装包，含预览版。重复下载也可能计入，无法据此判断独立用户数或成功更新次数。');
  note('GitHub 定时汇总，数字可能延迟。连接失败时显示本机缓存，统计不可用时仍可更新。');
  note(countDescription);
  button('知道了',close);
};
function paintCount(s) {
  $('downloadStats').hidden=!!sim;
  if(sim) return;
  const m=s.metrics || {};
  const has=Number.isSafeInteger(m.total) && m.total>=0;
  text('downloadTotal',has?m.total.toLocaleString(language==='zh'?'zh-CN':'en-US'):'—');
  const syncNote = has ? (m.status==='online'?'':'上次同步结果') :
    m.status==='loading'?'正在同步 GitHub…':'暂未同步';
  text('downloadSource',syncNote);
  $('downloadSource').hidden=!syncNote;
}
let reviewShown = false;
function showBackup(review) {
  modal(review ? 'review' : 'backup', review ? '更新前备份' : '备份存档');
  if (review) {
    reviewShown = true;
    if (!sim && actual.mode!=='legacy') {
      const {install,totals,recovery}=actual;
      if(actual.reconcile)note(tr('Steam 标记缺失，助手将核验所有内容库并补齐可恢复的文件。待补文件数')+' '+actual.reconcile.missing);
      if(actual.rebuilt)note(tr('已核对本地文件，将重建受损或缺失文件数')+' '+actual.rebuilt.count);
      if(actual.localSource)note('旧版清单取自 Steam 本机缓存，目标清单已在线核对。');
      note([tr(recovery?'继续未完成的更新':actual.mode==='client'?'Steam 客户端下载':'在线规划'),install.build+' → '+install.target].join(' · '));
      note([tr('网络下载')+' '+bytes(totals.download),tr('建议预留空间')+' '+bytes(totals.needed)].join('  ·  '));
      if (scratchSummary(totals)) note(scratchSummary(totals));
    }
    note(!sim && actual.mode==='client'?'确认后由 Steam 下载，完成后会请求退出 Steam。请先保存其他游戏并备份存档。':'已通过 Steam 授权，尚未开始更新。正常更新不会改写存档，仍建议先备份。');
  }
  note(sim ? '演示模式 · 仅模拟备份，不会写入文件。' :
    '请先退出游戏。每次单独保存地图、角色、跨图数据和配置，跳过缓存与日志。备份可能包含私人设置，请妥善保管。');
  const content = $('content');
  const folder = element('div', '', 'backupFolder');
  folder.id = 'backupPath';
  content.append(folder);
  const group = element('div', '', 'backupTools');
  const choose = button('选择文件夹', () => send('choose-folder'));
  choose.id = 'pickFolder';
  const combined=review && !sim && actual.mode==='client';
  const save = button(sim ? '模拟备份' : combined?'备份并确认更新':'立即备份', () => {
    if (!sim) return send(combined?'confirm-backup':'backup');
    sim.backup.status = 'verified';
    paint(sim);
  });
  save.id = 'saveNow';
  group.append(choose, save);
  content.append(group);
  const status = element('p', '', 'backupStatus');
  status.id = 'backupStatus';
  status.setAttribute('role', 'status');
  content.append(status);
  if (review) {
    const totals = (sim || actual).totals;
    if (totals && (totals.added || totals.removed || totals.renamed))
      note([tr('新增')+' '+totals.added,tr('移除')+' '+totals.removed,tr('重命名')+' '+totals.renamed].join('  ·  '));
    const label = element('label', '');
    const skip = element('input', '');
    skip.type = 'checkbox';
    skip.id = 'skipBackup';
    skip.onchange = () => refreshBackup(sim || actual);
    label.append(skip, document.createTextNode(tr('本次跳过备份，我已了解风险')));
    content.append(label);
    const start = button('确认更新', () => {
      start.disabled = true;
      if (sim) startDemoDownload();
      else send(skip.checked ? 'confirm-skip' : 'confirm-update');
    });
    start.id = 'confirmUpdate';
    const cancel = button('取消本次更新', () => sim ? demo() : send('cancel'));
    cancel.id = 'cancelReview';
  }
  refreshBackup(sim || actual);
}
function refreshBackup(s) {
  const b = s.backup;
  const lock = ['choosing', 'copying'].includes(b.status);
  const ok = b.status === 'verified';
  const skip = $('skipBackup');
  if (skip) {
    if (ok || lock) skip.checked = false;
    skip.disabled = lock || ok;
    skip.parentElement.hidden = ok;
    $('confirmUpdate').disabled = lock || (!ok && !skip.checked);
    const auto=!sim && s.mode==='client';
    $('confirmUpdate').hidden=auto && !ok && !skip.checked;
    $('saveNow').hidden=auto && (ok || skip.checked);
    $('cancelReview').disabled = lock;
  }
  $('pickFolder').disabled = lock || !!sim || !!skip?.checked;
  $('saveNow').disabled = lock || !!skip?.checked;
  $('backupPath').textContent = b.folder || tr('首次备份请选择保存位置');
  const status = $('backupStatus');
  status.className = 'backupStatus ' + b.status;
  const r = b.result;
  status.textContent = ok
    ? tr('备份完成，校验通过') + (r ? ' · ' + bytes(r.bytes) + '\n' + r.name : '')
    : b.status === 'choosing' ? tr('请在 Windows 窗口中选择文件夹…')
    : b.status === 'copying' ? tr('正在复制并校验…') + (b.progress ? ' ' + b.progress.count + ' / ' + b.progress.files : '')
    : '';
  if (b.error) status.textContent += ' ' + tr(backupErrors[b.error] || backupErrors.failed);
}
$('backup').onclick = () => showBackup(false);
function authorize() {
  modal('confirm', '授权登录 Steam');
  note(!sim && actual.mode==='online' ?
    '请退出游戏和 Steam。登录后先获取官方清单，显示更新版本和空间需求。确认更新后才会下载游戏数据。' :
    '请正常退出游戏和 Steam 客户端。登录后可先备份存档，确认后才会更新。');
  const saved = (sim || actual).saved;
  if (sim) note('演示模式 · 不会保存授权或连接 Steam。');
  let password = false;
  const qrMethod = element('button', '扫码登录'),
    pwMethod = element('button', '账号密码');
  const methodHint = element('p', '', 'methodHint');
  const remember = element('input', '');
  remember.type = 'checkbox';
  remember.id = 'remember';
  if (saved) note('将用上次保存的助手授权自动登录。若要更换账号，请先关闭此窗口并点击「忘记登录」。');
  else {
    const choices = element('div', '', 'methods');
    choices.append(qrMethod, pwMethod);
    $('content').append(choices, methodHint);
    const saveLabel = element('label', '', 'saveChoice');
    saveLabel.append(remember, document.createTextNode(tr('记住登录 · 仅限个人电脑')));
    $('content').append(saveLabel);
    note('可用 Windows 加密保存助手授权，供下次自动登录。助手不保存账号密码和验证码。');
  }
  note('如遇异常登录提示，请取消。写入开始后不能暂停，中断可能需要修复或重新下载。');
  const label = element('label', ''),
    box = element('input', '');
  box.type = 'checkbox';
  label.append(box, document.createTextNode(tr('我已了解风险，同意授权登录')));
  $('content').append(label);
  const b = button(saved ? '使用已保存的授权' : '继续到 Steam Guard', () => {
    close();
    if (sim && password) {
      modal('demo-password', '账号密码登录演示');
      note('实际登录会在助手控制台提示输入账号名、密码和 Steam 要求的验证信息。演示不收集任何输入。');
      button('模拟登录成功', () => {
        sim.phase = 'auth';
        sim.busy = true;
        demoReview();
      });
    } else if (sim) previewQr();
    else if (password) send(remember.checked ? 'start-pw-save' : 'start-pw');
    else send(saved || remember.checked ? 'start-remember' : 'start');
  });
  function choose(pw) {
    password = pw;
    qrMethod.setAttribute('aria-pressed', String(!pw));
    pwMethod.setAttribute('aria-pressed', String(pw));
    methodHint.textContent = tr(pw
      ? '继续后请切换到助手控制台，依次输入账号名和密码。输入不回显。验证方式由 Steam 决定，可能仍需手机。'
      : '请用手机 Steam 扫码，核对设备和登录地点后确认。');
    b.textContent = tr(pw ? '前往控制台登录' : '继续到 Steam Guard');
    box.checked = false;
    b.disabled = true;
  }
  qrMethod.onclick = () => choose(false);
  pwMethod.onclick = () => choose(true);
  if (!saved) choose(false);
  b.disabled = true;
  box.onchange = () => {
    b.disabled = !box.checked;
  };
}
function sampleCode() {
  // Decorative placeholder only. No login URL or encoded data.
  const canvas = element('canvas', '');
  canvas.width = canvas.height = 282;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 282, 282);
  let seed = 119;
  for (let y = 0; y < 41; y++)
    for (let x = 0; x < 41; x++) {
      seed = (seed * 16807) % 2147483647;
      const dx = Math.min(x, 40 - x),
        dy = Math.min(y, 40 - y);
      const marker = dx < 8 && dy < 8 && (x < 8 || y < 8);
      const r = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
      if (marker ? r === 3 || r < 2 : seed % 2) {
        ctx.fillStyle = '#182826';
        ctx.fillRect(18 + 6 * x, 18 + 6 * y, 6, 6);
      }
    }
  canvas.setAttribute('aria-label', tr('演示图案，无登录功能'));
  return canvas;
}
function previewQr() {
  if (!sim || sim.phase !== 'ready') return;
  sim.phase = 'auth';
  sim.message = '等待 Steam Guard 扫码授权。';
  sim.busy = true;
  paint(sim);
  qr(sim);
}
function qr(s) {
  if (dialog === 'qr') return;
  const preview = !!sim;
  modal('qr', 'Steam Guard 授权');
  const layout = element('div', '', 'qrLayout'),
    code = element('div', '', 'qrCode'),
    guide = element('div', '', 'qrGuide');
  if (preview) code.append(sampleCode(), element('strong', '演示码 · 无法登录'));
  else if (s.qr) {
    const image = element('img', '');
    image.alt = tr('Steam Guard 授权二维码');
    image.src = s.qr;
    code.append(image);
  }
  guide.append(
    element('h3', '用手机 Steam 扫码'),
    element('p', '打开 Steam 手机应用，进入「Steam 令牌」扫描此二维码。', 'scanHow'),
    element('p', '扫码确认后，助手将登录你的 Steam 账号。备份和更新仍需你在助手中确认。', 'scanWhy'),
  );
  layout.append(code, guide);
  $('content').append(layout);
  note('请核对手机上的设备和登录地点。若提示异常，请取消登录。请勿转发二维码或验证码。');
  const actions = element('div', '', 'qrActions');
  const cancel = button('取消登录', () => {
    close();
    if (preview) demo();
    else send('cancel');
  });
  actions.append(cancel);
  if (preview) actions.append(button('模拟扫码成功', demoReview));
  $('content').append(actions);
}
function bind(id, title, fn) {
  const b = $(id);
  b.hidden = !title;
  b.disabled = !fn;
  b.onclick = fn || null;
  if (title) b.textContent = tr(title);
}
async function send(key) {
  if (sim || closed) return;
  try {
    actual = await request(key);
    if (key === 'quit') {
      closed = true;
      modal('quit', '助手已退出');
      note('本机服务已关闭，可以关闭这个标签页。');
      return;
    }
    paint(actual);
  } catch {
    await poll();
  }
}
let listMode = 'installed';
function paint(s) {
  const g = s.install,
    t = s.totals,
    p = s.phase,
    d = s.done || {},
    items = g?.depots || [];
  const support = $('support');
  const complete = !sim && p === 'finished';
  if (support.classList.contains('complete') !== complete) {
    support.classList.toggle('complete',complete);
    const anchor = complete ? $('prep') : document.querySelector('footer');
    anchor.before(support);
  }
  text('supportTitle',complete?'更新完成，感谢你试用助手！':'和我聊聊这次更新');
  $('shareThoughts').disabled=!!sim;
  paintCount(s);
  paintPrep(s);
  $('banner').hidden = !sim;
  if (sim) broadcastDemo();
  const saving = ['choosing', 'copying'].includes(s.backup?.status);
  $('backup').disabled = !!sim || !g || s.busy;
  $('terminal').disabled = !!s.noticeRequired;
  const recent = s.trace?.at(-1);
  $('liveFile').hidden = !recent || recent.phase !== p;
  $('liveFile').textContent = recent?.file || '';
  text('brandVersion', actual?.version ? 'v' + actual.version + (actual.revision?' R'+actual.revision:'') : '');
  text('appVersion', 'ARK Update Assistant · ' + (actual?.version || ''));
  $('feedback').disabled = !!sim;
  $('network').disabled = !!sim || s.busy;
  text('network', sim ? '网络 · 演示' : tr(s.network?.label || '网络设置') + ' ⚙');
  $('failure').hidden =
    !!sim || (!['blocked', 'error', 'missing'].includes(p) && s.diagnostic?.code!=='ARK-5001') || s.diagnostic?.code === 'CANCELLED';
  text('fault', s.diagnostic ? tr(s.diagnostic.stage) + ' · ' + s.diagnostic.code + (s.comparison?.depot?' · '+numberId(s.comparison.depot):'') : titles[p]);
  $('demo').disabled = s.busy && !sim;
  text('demo', sim ? '退出演示' : '体验演示');
  $('quit').disabled = !!sim || s.busy;
  const redirect = p === 'blocked' && s.diagnostic?.code === 'INSTALL_REDIRECT';
  text('title', redirect ? '不支持重定向安装路径' :
    s.paused ? '下载已暂停' : s.recovery && p === 'ready' ? '继续未完成的更新' : titles[p]);
  text('message', s.diagnostic?.code==='ARK-1099'?'无法完成扫描，请重新检测或选择游戏目录。仍然失败时，请在反馈中补充操作步骤。':
    s.diagnostic?.code==='ARK-1109' ? tr(s.message)+' · '+(s.stateInfo?.flags===g?.flags?s.stateInfo.text:'StateFlags '+(g?.flags??'—')) : s.message);
  text('version', g ? tr('版本') + ' ' + tr(g.build) + (g.build !== g.target ? ' → ' + tr(g.target) : '') : '版本未知');
  text(
    'steam',
    s.steam.active ? 'Steam 已登录' : s.steam.steam ? 'Steam 运行中 · 登录未确认' : 'Steam 已退出',
  );
  $('dot').className = s.steam.active ? 'ok' : '';
  text(
    'auth',
    s.mode==='client' ? 'Steam 客户端下载' : s.authorized ? '助手已授权' : p === 'auth' ? '助手登录中' : s.saved ? '已保存登录' : '助手未授权',
  );
  $('forget').hidden = !s.saved;
  $('forget').disabled = !!s.busy;
  $('review').disabled = !!sim || s.busy;
  $('warning').hidden = !s.alert;
  text('warning', s.alert || '');
  text('disk', g ? tr('安装于') + ' ' + g.volume.slice(0, 2).toUpperCase() : '未检测到安装盘');
  if (!s.qr) seen = '';
  if (dialog === 'qr' && ((!sim && !s.qr) || p !== 'auth')) close();
  if (p !== 'review') {
    reviewShown = false;
    if (dialog === 'review') close();
  }
  if (dialog === 'review' || dialog === 'backup') refreshBackup(s);
  $('previewQr').hidden = !sim || p !== 'ready';
  if (p === 'review') {
    bind('main', '更新前备份', () => showBackup(true));
    bind('alt', '取消本次更新', saving ? null : sim ? demo : () => send('cancel'));
    if (!reviewShown) showBackup(true);
  } else if (saving) {
    bind('main', '查看备份进度', () => showBackup(false));
    bind('alt', '', null);
  } else if (sim && p === 'ready') {
    bind('main', '登录并准备更新', authorize);
    bind('alt', '重新检测', demo);
  } else if (sim && p === 'auth') {
    bind('main', '显示二维码', () => qr(s));
    bind('alt', '取消', demo);
  } else if (sim) {
    bind(
      'main',
      p === 'finished'
        ? '再看一次'
        : p === 'download'
          ? s.paused
            ? '继续演示'
            : '暂停演示'
          : '演示进行中',
      p === 'finished'
        ? demo
        : p === 'download'
          ? () => {
              s.paused = !s.paused;
              paint(s);
            }
          : null,
    );
    bind('alt', '退出演示', leave);
  } else if (s.probe?.checking) {
    bind('main','正在检测网络…',null);
    bind('alt','',null);
  } else if (p === 'online') {
    bind('main', '登录并检查更新', authorize);
    bind('alt', '重新检测', () => send('scan'));
  } else if (p === 'blocked' && s.rebuild && !s.busy) {
    bind('main', '重建受损文件', () => send('rebuild-damaged'));
    bind('alt', '重新检测', () => send('scan'));
  } else if (p === 'ready') {
    if(s.mode==='client')bind('main',s.recovery?'恢复更新':'准备更新',()=>send('start'));
    else bind('main', s.recovery ? '恢复更新' : '登录并准备更新', authorize);
    bind('alt', '重新检测', () => send('scan'));
  } else if (p === 'auth') {
    bind('main', s.qr ? '显示二维码' : '正在连接…', s.qr ? () => qr(s) : null);
    if (s.qr && seen !== s.qr) {
      seen = s.qr;
      qr(s);
    }
    bind('alt', '取消', () => send('cancel'));
  } else if (p === 'download') {
    bind('main', s.paused ? '继续下载' : '暂停下载', () => send('pause'));
    bind('alt', '取消下载', () => send('cancel'));
  } else if (s.busy) {
    bind('main', ['patch', 'verify', 'commit'].includes(p) ? '请保持程序运行' : '正在检查…', null);
    bind('alt', ['old', 'metadata'].includes(p) ? '取消' : '', () => send('cancel'));
  } else {
    bind('main', '重新检测', () => send('scan'));
    const code=s.diagnostic?.code;
    if(code==='ARK-4001' || code==='ARK-1002' && s.prep?.missingExe ||
      code==='ARK-1109' && ((g?.flags&48)===48 || (g?.flags&128)))
      bind('alt','如何检查安装',()=>repairHelp(s));
    else if(s.mode==='client' && ['ARK-3301','ARK-3302','ARK-3304','ARK-3306','ARK-3307'].includes(code))
      bind('alt','备用 · 独立下载',()=>send('scan-online'));
    else if(code==='ARK-3207' && s.mode==='online')bind('alt','备用方案 · Steam 预下载',()=>send('scan-legacy'));
    else if(s.mode!=='client' && ['TIMEOUT','ETIMEDOUT','NET_ACCESS','TLS'].includes(code))bind('alt','切回 Steam 客户端',()=>send('scan-client'));
    else bind('alt', 'Steam 下载页 ↗', () => send('steam'));
  }
  text(
    'speed',
    s.speed && !s.paused && s.busy
      ? bytes(s.speed) + '/s'
      : p === 'current'
        ? '暂无任务'
        : s.paused
          ? '已暂停'
          : '',
  );
  const bars = [];
  for (const [key, label] of [
    ['download', '网络下载'],
    ['patch', '原地写入'],
    ['verify', '文件校验'],
  ]) {
    const row = element('div', '', 'bar'),
      bar = element('progress', '');
    bar.max = t?.[key] || 1;
    bar.value = p === 'finished' ? bar.max : d[key] || 0;
    bar.setAttribute('aria-label', tr(label));
    row.append(
      element('span', label),
      bar,
      element('b', t ? bytes(d[key] || 0) + ' / ' + bytes(t[key]) : '—'),
    );
    bars.push(row);
  }
  $('bars').replaceChildren(...bars);
  text(
    'hint',
    p === 'download' && s.mode==='client' ? tr('Steam 客户端下载')+' · '+tr('等待返回的数据块')+' '+(s.downloadWindow||0)+' · '+
      (!s.paused && s.deliveryLag>=20 ? tr('暂未收到有效数据。请检查 Steam 下载地区和限速设置，持续缓慢可取消后切换独立下载。') : tr('已验证的数据块可续用')) : p === 'download' && s.downloadWindow
      ? tr('下载并发上限') + ' ' + s.downloadWindow + ' · ' +
        (s.network?.parallel ? tr('手动设置')+' '+s.network.parallel : tr('根据网络和可用内存自动调整')) +
        (!s.paused && s.speed>0 && t?.download>d.download ?
          ' · '+tr('预计下载剩余')+' '+Math.ceil((t.download-d.download)/s.speed/60)+' '+tr('分钟') : '')
      : p === 'old'
      ? tr('旧文件检查') + ' ' + Math.floor((100 * (d.old || 0)) / (t.old || 1)) + '%'
      : p === 'current'
        ? s.mode!=='legacy' ? s.message : '依据本机记录。若 Steam 刚发布更新，请先刷新下载页。'
        : '写入和校验显示处理量，不计入额外空间。',
  );
  text('free', g ? (g.free / GiB).toFixed(1) : '—');
  text('used', bytes(g?.size));
  text('drive', g ? g.volume.slice(0, 2).toUpperCase() + ' ' + tr('盘') : '未知');
  text('cache', bytes(t?.cache == null ? null : Math.max(0,t.cache-(t.cached||0))));
  text('reserve', bytes(t?.needed ?? t?.reserve));
  $('arc').setAttribute(
    'stroke-dasharray',
    (g ? Math.min(100, (100 * g.free) / (g.capacity || g.size + g.free)) : 0) + ' 100',
  );
  text(
    'spaceHint',
    t
      ? tr('预留余量') + ' ' + bytes(t.margin ?? 2*GiB) + ' · ' + tr('已缓存') + ' ' + bytes(t.cached || 0) +
        (t.allocated ? ' · '+tr('已抵扣写入空间')+' '+bytes(t.allocated) : '') + (language === 'en' ? '. ' : '。') + scratchSummary(t)
      : '检测到补丁清单后，自动估算临时空间。',
  );
  const layoutChanges = !!(t?.added || t?.removed || t?.renamed);
  $('layoutInfo').hidden = !layoutChanges;
  if (layoutChanges) text('layoutInfo', [tr('新增')+' '+t.added,tr('移除')+' '+t.removed,tr('重命名')+' '+t.renamed].join('  ·  '));
  paintCatalog(s, items);
  paintMods(s);
}
const modPairs = [
  ['空间不足', '模组安装时可能同时保留下载包、解压文件和原版本。先看游戏盘与系统盘的可用空间，再检查同盘备份和补丁缓存。没有已确认的固定空间门槛。'],
  ['下载很慢或停住', '连接 CurseForge 超时或节点拥堵，可能拖慢下载。助手的 Steam 代理不影响游戏内模组。先重试一个小模组，再核对连接和超时记录。'],
  ['小模组也装不上', '外观动态下载缓存或中断的安装可能占用空间。退出游戏再检测，对比模组目录和索引。文件大小不同也可能只是正在更新。'],
  ['先保护存档', '请勿直接删除模组目录、索引或恢复缓存。如需反馈，可导出仅含版本、时间和统计数据的报告，自行检查后分享。'],
];
$('modHelp').onclick = () => {
  modal('modHelp', '模组下载常见问题');
  for (const [title, body] of modPairs) {
    const item = element('div', '', 'modTip');
    item.append(element('strong', title), element('p', body));
    $('content').append(item);
  }
  button('知道了', close);
};
$('modCheck').onclick = () => {
  $('modCheck').disabled = true;
  send('mod-check');
};
$('modExport').onclick = () => {
  if (!actual?.modHealth || sim || actual.checkingMods || actual.modError) return;
  // Never serialize the controller, local paths, mod names, or raw log lines.
  const h = actual.modHealth;
  const fields = (object, keys) => object ? Object.fromEntries(keys.split(' ').map(key => [
    key, Number.isSafeInteger(object[key]) || typeof object[key] === 'boolean' ? object[key] : null,
  ])) : null;
  const report = {
    version: actual.version, checked: new Date(h.at).toISOString(), units: 'bytes',
    system: fields(h.system, 'capacity free'), game: fields(h.game, 'capacity free'),
    mods: fields(h.mods, 'count bytes partialFiles partialBytes'),
    library: fields(h.library, 'records missing changed extra unknown pending outdated'),
    recentLogLines: fields(h.logs, 'sampled unreachable timeout space partial'),
    patchCache: fields(h.patch, 'files bytes'), steam: fields(h, 'stagingBytes'),
    updateFreeSpace: fields(actual.updateSpace, 'before after at'),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.download = 'ARK-mod-check-' + report.checked.slice(0,10) + '.json';
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
let modSignature;
function paintMods(s) {
  const h = s.modHealth, last = s.updateSpace;
  $('modCheck').disabled = !!(sim || !s.install || s.busy || s.checkingMods || s.noticeRequired);
  $('modExport').disabled = !!(sim || !h || s.modError || s.checkingMods || s.busy || s.noticeRequired);
  const signature = JSON.stringify([language, !!sim, h, last, s.checkingMods, s.modError, !!s.install, s.busy]);
  if (signature === modSignature) return;
  modSignature = signature;
  text('modCheck', s.checkingMods ? '检测中…' : h ? '重新检测模组' : '开始检测');
  const out = $('modReadout');
  out.replaceChildren();
  const stamp = at => new Date(at).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN', {hour12:false});
  text('modStatus', sim ? '演示数据' : s.checkingMods ? '正在检查目录、索引和近期日志…'
    : s.modError ? '检测未完成，请重试。' : !s.install ? '等待检测本机安装'
    : h ? tr('检测时间') + ' ' + stamp(h.at)
    : s.busy ? '任务结束后可检测模组。' : '建议退出游戏后检测。报告只包含版本、时间和统计数据。');
  const size = n => n == null ? '—' : n === 0 ? '0 B' : n < 1024 ? n + ' B'
    : n < 2 ** 20 ? (n/1024).toFixed(1)+' KiB' : bytes(n);
  const row = (parent, label, value, warn) => {
    const div = element('div', '', 'modRow');
    div.append(element('span', label), element('b', String(value ?? '—'), warn ? 'modWarn' : ''));
    parent.append(div);
  };
  if (h && !s.modError) {
    const grid = element('div', '', 'modGrid');
    out.append(grid);
    const group = title => {
      const section = element('div', '', 'modGroup');
      section.append(element('strong', title));
      grid.append(section);
      return section;
    };
    const m = h.mods, l = h.library, stats = h.logs;
    const volume = group('磁盘可用空间');
    for (const [key,label] of [['game','游戏盘'],['system','系统盘']]) {
      const d = h[key];
      row(volume, label, d ? size(d.free) + ' · ' + (100*d.free/d.capacity).toFixed(1)+'%' : '—');
    }
    row(volume,'补丁缓存', size(h.patch?.bytes));
    row(volume,'Steam 暂存',size(h.stagingBytes));
    const mods = group('模组文件');
    row(mods,'目录数 / 占用', m ? m.count + ' / ' + size(m.bytes) : '—');
    row(mods,'临时文件 / 占用', m ? m.partialFiles + ' / ' + size(m.partialBytes) : '—', m?.partialFiles);
    row(mods,'未完成下载',l?.pending,l?.pending);
    row(mods,'待更新模组',l?.outdated);
    const idx = group('索引对照');
    row(idx, '索引记录', l?.records);
    row(idx, '缺少目录 / 未登记', l ? l.missing + ' / ' + l.extra : '—', l?.missing || l?.extra);
    row(idx, '大小不符',l?.changed,l?.changed);
    row(idx, '无法核对',l?.unknown,l?.unknown);
    const log = group('CurseForge 日志');
    const read = stats?.sampled > 0;
    row(log,'已读日志',stats?.sampled);
    for (const [key,label] of [['unreachable','连接失败'],['timeout','请求超时'],['space','空间不足记录']])
      row(log,label,read ? stats[key] : null, stats?.[key]);
    out.append(element('p', '日志仅统计最近 8 份文件末尾的警告和错误行，可能包含历史记录。破折号表示没有可用数据。', 'modNote'));
    if (stats?.partial || !l || !m || !stats || !h.patch || h.stagingBytes == null || !h.game || !h.system)
      out.append(element('p','部分数据不可用，请检查目录、索引格式和读取权限。','modWarn'));
  }
  const info = element('div', '', 'modChange');
  info.append(element('strong','上次更新前后'));
  if (last) {
    const delta = last.after - last.before;
    info.append(element('b',size(last.before)+' → '+size(last.after)+'  ('+(delta > 0 ? '+' : delta < 0 ? '−' : '')+size(Math.abs(delta))+')'));
    if (last.at) info.append(element('span',stamp(last.at)));
    info.append(element('span','游戏盘可用空间变化，包含同期其他磁盘活动。'));
  } else info.append(element('span','助手首次完成更新后显示本次游戏版本的空间记录。'));
  out.append(info);
}
function paintCatalog(s, items) {
  const p = s.phase;
  const catalog = sim ? actual.demoCatalog : s.catalog || [];
  const byId = new Map(catalog.filter((v) => v.id).map((v) => [v.id, v]));
  const installed = new Set(items.map((v) => v.id));
  const pending = items.filter((item) => item.counts && p !== 'finished');
  const missing = catalog.filter((v) => v.id && !installed.has(v.id));
  const extra = catalog.filter((v) => !v.id);
  const uncertain = !s.totals && !['current', 'finished'].includes(p);
  const lists = { installed: items, pending, missing, extra };
  text('amount', items.length);
  text('pendingCount', uncertain ? '—' : pending.length);
  text('missingCount', missing.length);
  text('extraCount', extra.length);
  text('depotHeading', listMode === 'extra' ? 'App ID' : '内容库 ID');
  const hints = {
    installed: uncertain && items.length ? '无法确认更新状态' : '',
    pending: '仅统计本机补丁计划中有变更文件的内容。',
    missing: '只列出独立内容库。未安装的内容不会下载，也不计入预留空间。',
    extra: '通行证、外观等可能没有独立文件。这里不判断购买或解锁状态。',
  };
  text('catalogHint', hints[listMode]);
  $('catalogHint').hidden = !hints[listMode];
  for (const b of document.querySelectorAll('[data-list]'))
    b.setAttribute('aria-pressed', String(b.dataset.list === listMode));
  const rows = [];
  for (const item of lists[listMode]) {
    const product = byId.get(item.id) || item;
    const row = element('tr', ''),
      name = element('td', ''),
      pair = element('span', '', 'label');
    pair.textContent = product[language] || tr(item.name);
    pair.title = language === 'zh' ? product.en || '' : product.zh || '';
    pair.append(element('span', item.id === 2399831 ? 'BASE' : 'DLC', 'tag'));
    name.append(pair);
    const badge = element('td', ''),
      active = s.busy && item.id && item.id === s.depot;
    let label = '已安装';
    if (listMode === 'extra') label = item.unknown ? '资料待同步' : '无独立内容库';
    else if (listMode === 'missing') label = '未安装';
    else if (p === 'finished' && item.counts) label = '已校验';
    else if (active) label = '处理中';
    else if (item.counts) {
      const unit = language === 'en' && item.files === 1 ? 'changed file' : tr('个变更文件');
      label = tr('需要更新') + ' · ' + item.files + ' ' + unit;
    }
    const style = !installed.has(item.id) ? ' inactive' : item.counts && p !== 'finished' ? ' pending' : '';
    badge.append(element('span', label, 'status' + style));
    row.append(
      name,
      element('td', item.id || item.owner),
      element('td', bytes(item.size)),
      element('td', bytes(item.counts?.download)),
      badge,
    );
    rows.push(row);
  }
  $('depots').replaceChildren(...rows);
  $('empty').hidden = !!rows.length;
  const empty = {
    installed: '尚未检测到已安装内容',
    pending: uncertain ? '尚无可用的补丁计划' : '本次没有需要更新的内容',
    missing: '已安装所有已识别的独立内容',
    extra: '未发现其他 DLC',
  };
  text('empty', s.install ? empty[listMode] : '等待检测本机安装');
}
function demo() {
  listMode = 'installed';
  clearInterval(frame);
  close();
  const depots = ['游戏本体', '焦土', '畸变', '灭绝'].map((name, i) => ({
    id: [2399831, 2849450, 3059650, 3349320][i],
    name,
    files: i ? 3 : 13,
    size: [213.6, 5.52, 6.32, 4.96][i] * GiB,
    counts: { download: [1.2, 0.2, 0.03, 0.27][i] * GiB },
  }));
  sim = {
    modHealth: {
      mods: { count: 16, bytes: 807403520, partialFiles: 0, partialBytes: 0 },
      library: { records: 16, missing: 0, changed: 0, extra: 0, unknown: 0, pending: 0, outdated: 1 },
      logs: { sampled: 8, unreachable: 2, timeout: 0, space: 0 },
      game: { capacity: 512 * GiB, free: 26 * GiB },
      system: { capacity: 256 * GiB, free: 60 * GiB },
      patch: { files: 0, bytes: 0 }, stagingBytes: 0,
    },
    updateSpace: { before: 28 * GiB, after: 26 * GiB },
    phase: 'ready',
    trace: [],
    message: '已生成本机更新计划，请退出 Steam 和游戏，再授权下载。',
    steam: {},
    authorized: false,
    busy: false,
    install: {
      build: '示例 A',
      target: '示例 B',
      volume: 'D:',
      size: 230.4 * GiB,
      capacity: 512 * GiB,
      free: 26 * GiB,
      depots,
    },
    totals: {
      download: 1.7 * GiB,
      patch: 188 * GiB,
      verify: 207 * GiB,
      cache: 2.2 * GiB,
      reserve: 4.2 * GiB,
      added: 3, removed: 1, renamed: 2,
    },
    done: {},
    log: [],
    depot: null,
  };
  paint(sim);
}
function demoReview() {
  if (!sim || sim.phase !== 'auth') return;
  close();
  sim.authorized = true;
  sim.phase = 'review';
  sim.message = '授权成功。请选择是否备份存档，然后确认更新。';
  sim.backup = { status: 'idle', folder: 'D:\\ARK-Backups' };
  paint(sim);
}
function startDemoDownload() {
  if (!sim || sim.phase !== 'review') return;
  close();
  sim.message = '正在演示增量下载，可试用暂停和继续。';
  const depots = sim.install.depots;
  let tick = 8;
  function draw() {
    if (sim.paused) return;
    const idx = Math.floor(tick / 40),
      key = ['download', 'patch', 'verify'][idx];
    sim.phase = key || 'finished';
    if (idx)
      sim.message = [
        '',
        '模拟写入，实际更新时请勿关闭程序。',
        '模拟核对文件哈希。',
        '演示结束，未更改本机文件。',
      ][idx];
    if (!key) {
      clearInterval(frame);
      sim.busy = false;
      sim.authorized = false;
      sim.depot = null;
    } else {
      sim.done[key] = sim.totals[key] * (((tick % 40) + 1) / 40);
      sim.speed = sim.totals[key] / 12;
      sim.depot = depots[Math.floor((tick % 40) / 10)].id;
      const chunk = [0, 4, 5, 6][Math.floor((tick % 40) / 10)];
      sim.trace.push({ at: Date.now(), phase: key, done: sim.done[key],
        file: 'pakchunk' + chunk + '-Windows.' + (tick % 10 === 9 ? 'utoc' : 'ucas') });
      if (sim.trace.length > 80) sim.trace.shift();
    }
    if (tick === 8 || tick % 40 === 0) sim.log.unshift({ at: '演示', text: sim.message });
    tick++;
    paint(sim);
  }
  draw();
  frame = setInterval(draw, 300);
}
function leave() {
  listMode = 'installed';
  clearInterval(frame);
  sim = null;
  close();
  paint(actual);
  poll();
}
$('leave').onclick = leave;
$('demo').onclick = () => (sim ? leave() : demo());
for (const b of document.querySelectorAll('[data-list]')) {
  b.onclick = () => {
    listMode = b.dataset.list;
    paint(sim || actual);
  };
}
$('logs').onclick = detail;
$('close').onclick = close;
$('modal').onclose = () => {
  if (!$('modal').open) close();
};
$('quit').onclick = () => send('quit');
$('forget').onclick = () => {
  modal('forget', '忘记本机登录');
  note(
    '这会删除本机加密保存的助手授权，下次更新需重新扫码。Steam 客户端的登录状态不受影响，也不会撤销服务器上的会话。',
  );
  button('确认删除', async () => {
    try {
      actual = await request('forget');
      close();
      paint(actual);
    } catch {
      note('无法删除，请确认任务已停止并检查本机目录权限。');
    }
  });
};
let initialized = false;
const notice = $('notice'),
  reading = $('reading'),
  understood = $('understood'),
  dismiss = $('dismiss');
let lastAttempt = null;
for (const gate of document.querySelectorAll('.readGate')) {
  gate.onclick = () => {
    if (!gate.querySelector('button').disabled) return;
    syncReading();
    if (!gate.querySelector('button').disabled) return;
    const now = performance.now();
    if (lastAttempt !== null && now - lastAttempt < 2000) {
      text('readHint', '你确定你看完了？');
      $('readHint').classList.add('reminder');
    }
    lastAttempt = now;
  };
}
$('previewQr').onclick = previewQr;
function showNotice() {
  if (notice.open) return;
  notice.showModal();
  resetReading();
  reading.focus({ preventScroll: true });
}
function resetReading() {
  lastAttempt = null;
  understood.disabled = true;
  $('readHint').classList.remove('reminder');
  dismiss.disabled = !actual.noticeHidden;
  text('dismiss', actual.noticeHidden ? '恢复每次显示' : '不再显示');
  $('exitNotice').hidden = !actual.noticeRequired;
  $('exitNotice').disabled = !!actual.busy;
  text(
    'readHint',
    actual.noticeHidden
      ? '启动时已隐藏。请滚动到底部后确认阅读。'
      : '请向下滚动到底部，解锁「不再显示」和「我已了解」。',
  );
  $('readProgress').value = 0;
  reading.scrollTop = 0;
  requestAnimationFrame(syncReading);
}
function syncReading() {
  if (!notice.open || !reading.clientHeight || !understood.disabled) return;
  const limit = reading.scrollHeight - reading.clientHeight;
  // Scroll offsets can be fractional while the two heights are integers.
  // Never unlock at the top of a scrollable notice, even with tiny overflow.
  const end = limit <= 0 || (reading.scrollTop > 0 && limit - reading.scrollTop <= 3);
  $('readProgress').value = end ? 100 : Math.min(99, 100 * reading.scrollTop / limit);
  if (end) {
    understood.disabled = dismiss.disabled = false;
    $('readHint').classList.remove('reminder');
    text('readHint', '已到达底部，可以确认阅读。');
  }
}
reading.addEventListener('scroll', syncReading);
reading.addEventListener('scrollend', syncReading);
window.addEventListener('resize', syncReading);
if (typeof ResizeObserver === 'function') {
  const observer = new ResizeObserver(syncReading);
  observer.observe(reading);
  observer.observe(reading.lastElementChild);
}
async function setNotice(key) {
  try {
    actual = await request(key);
    notice.close();
    paint(actual);
  } catch {
    text('readHint', '无法保存设置。可选择「我已了解」仅关闭本次提示。');
  }
}
notice.oncancel = (e) => {
  if (actual.noticeRequired) e.preventDefault();
};
$('review').onclick = showNotice;
understood.onclick = () => {
  if (!understood.disabled) setNotice('notice-once');
};
dismiss.onclick = () => {
  if (!dismiss.disabled) setNotice(actual.noticeHidden ? 'notice-reset' : 'notice-hide');
};
$('exitNotice').onclick = async () => {
  if (actual.busy) return;
  notice.close();
  await send('quit');
  if (!closed) showNotice();
};
$('privacy').onclick = () => {
  modal('privacy', '网络与隐私');
  note('本机面板只监听 127.0.0.1。请勿分享面板链接、二维码、验证码或授权文件。');
  note('登录与更新会连接 Steam 和内容服务器，发送授权请求、内容库与版本编号、所需数据块的哈希。代理可能看到目标主机。');
  note(countDescription);
  note('记住登录使用 Windows 当前用户加密。能以该用户运行的程序仍可能读取授权。忘记登录只删除本机副本。');
  note('助手不自动上传存档或模组报告。备份到同步文件夹时，其他软件可能上传副本。打开 GitHub 反馈链接会发送预览中的诊断摘要，请先检查。');
  button('知道了', close);
};
$('help').onclick = () => {
  modal('help', '使用与隐私');
  note('1. 保持 Steam 登录，暂停 ARK 下载并退出游戏。助手会核对本体和所有已安装 DLC 的清单。');
  note(
    '2. 选择备份或跳过，确认后由 Steam 下载。完成后助手将请求退出 Steam。写入时请勿启动 Steam 或游戏。',
  );
  note('3. 客户端缺少清单或无法下载时，切换独立下载并退出 Steam，再登录助手。网络设置仅控制助手自身的请求。');
  note(
    '本工具只监听本机。可在状态栏忘记登录，在页脚重新打开安全声明。中断后若版本或清单已变化，请使用 Steam 验证文件。',
  );
};
async function poll() {
  if (closed || sim || polling) return;
  polling = true;
  try {
    const data = await request();
    if (!sim && !closed && !switching) {
      actual = data;
      if (!initialized || data.languageMode !== languageMode) applyLanguage(data);
      paint(data);
      $('exitNotice').disabled = !!data.busy;
      if (!initialized) {
        document.body.classList.remove('loading');
        initialized = true;
        if (data.noticeRequired) showNotice();
      }
    }
  } catch {
    if (!closed && !sim) {
      document.body.classList.remove('loading');
      text('title', '本机服务未连接');
      text('message', '请重新打开助手，使用新打开的页面。');
      bind('main', '重试连接', poll);
      bind('alt', '', null);
    }
  } finally {
    polling = false;
  }
}
poll();
setInterval(poll, 1100);
