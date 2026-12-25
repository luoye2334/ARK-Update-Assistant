'use strict';
const version = require('../package.json').version;
// EAppState bits used by Steam's appmanifest StateFlags field.
const flagBits = [
  [1, 'Uninstalled'], [2, 'UpdateRequired'], [4, 'FullyInstalled'], [8, 'Encrypted'],
  [16, 'Locked'], [32, 'FilesMissing'], [64, 'AppRunning'], [128, 'FilesCorrupt'],
  [256, 'UpdateRunning'], [512, 'UpdatePaused'], [1024, 'UpdateStarted'],
  [2048, 'Uninstalling'], [4096, 'BackupRunning'], [8192, 'Reconfiguring'],
  [16384, 'Validating'], [32768, 'AddingFiles'], [65536, 'Preallocating'],
  [131072, 'Downloading'], [262144, 'Staging'], [524288, 'Committing'],
  [1048576, 'UpdateStopping'], [2097152, 'SteamBit2097152'], [4194304, 'SteamBit4194304'],
];
function describeFlags(flags) {
  if (!Number.isFinite(flags) || flags < 0) return '';
  const names = [];
  let left = flags;
  for (const [bit, name] of flagBits) if (flags & bit) { names.push(name); left &= ~bit; }
  if (left) names.push('0x' + left.toString(16));
  return names.join(' | ');
}
const stages = {
  scan: '检测安装',
  ready: '更新前检查',
  auth: '登录授权',
  review: '更新前检查',
  metadata: '核对清单',
  download: '下载数据',
  old: '检查原始文件',
  patch: '原地写入',
  verify: '校验新版本',
  commit: '提交安装记录',
  blocked: '检查更新条件',
  missing: '查找游戏',
};
const systemCodes = [
  'INSTALL_REDIRECT',
  'ENOSPC',
  'EACCES',
  'EPERM',
  'EBUSY',
  'EIO',
  'ENOENT',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENETUNREACH',
];
function codeOf(e) {
  if (/^ARK-(?:100[1-5]|110[1-9]|200[1-6]|300[1-6]|310[1-5]|320[1-7]|330[1-8]|400[12]|5001)$/.test(e?.code)) return e.code;
  const text = String(e?.message || '');
  const http =
    e?.statusCode ??
    e?.response?.status ??
    (Number.isInteger(e?.code) && e.code>=300 && e.code<600 ? e.code : undefined) ??
    text.match(/\bHTTP(?:\/[\d.]+)?(?:\s+(?:error|status))?[\s:]+([3-5]\d\d)\b/i)?.[1];
  if (/Proxy CONNECT|establish tunnel|proxy authentication/i.test(text)) return 'PROXY';
  if (/^[3-5]\d\d$/.test(String(http))) return 'HTTP ' + http;
  if (Number.isInteger(e?.eresult) && e.eresult > 0 && e.eresult <= 999)
    return 'Steam EResult ' + e.eresult;
  if (['EACCES','EPERM'].includes(e?.code) && !e.path && (e.syscall==='connect' || /^connect (EACCES|EPERM)\b/.test(text))) return 'NET_ACCESS';
  if (systemCodes.includes(e?.code)) return e.code;
  if (/socket hang up|ECONNRESET/i.test(text)) return 'ECONNRESET';
  if (/^(ERR_TLS_|CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO)/.test(e?.code||'')) return 'TLS';
  if (/timeout|timed out/i.test(text)) return 'TIMEOUT';
  if (text.startsWith('已取消')) return 'CANCELLED';
  return 'UNKNOWN';
}
// No raw exception text, URL, credentials, file names or log data in issue links.
function diagnostic(phase, e) {
  const raw = codeOf(e);
  const msg=String(e?.message||'');
  const code = phase === 'auth' && raw === 'UNKNOWN' && /CM list|GetCMListForConnect|no (?:available )?CMs|no Steam servers available/i.test(msg) ? 'ARK-3002'
    : phase === 'auth' && raw === 'UNKNOWN' && /登录初始化或续期失败/.test(msg) ? 'ARK-3003'
    : phase === 'auth' && raw === 'UNKNOWN' && /本次授权不可用|需要重新扫码/.test(msg) ? 'ARK-3004'
    : phase === 'auth' && raw === 'UNKNOWN' && /交互式控制台|不能为空/.test(msg) ? 'ARK-3005'
    : phase === 'auth' && raw === 'UNKNOWN' && /代理地址|代理配置/.test(msg) ? 'ARK-3006'
    : phase === 'scan' && raw === 'UNKNOWN' ? 'ARK-1099'
    : phase === 'auth' && raw === 'UNKNOWN' ? 'ARK-3001'
    : phase === 'download' && !e?.directory && raw === 'HTTP 403' ? 'ARK-3101'
    : raw === 'EBUSY' ? 'ARK-4002' : raw;
  return { stage: Object.hasOwn(stages, phase) ? stages[phase] : '其他', code };
}
module.exports = { version, codeOf, diagnostic, describeFlags };
