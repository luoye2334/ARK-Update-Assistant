'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { APP, products } = require('./catalog');
const names = Object.fromEntries(products.filter((p) => p.id).map((p) => [p.id, p.zh]));
const check = (ok, msg, code) => {
  if (!ok) throw Object.assign(new Error(msg), code ? { code } : {});
};
const system = (name) => path.join(process.env.SystemRoot, 'System32', name + '.exe');
function reg(sub, key) {
  try {
    const out = execFileSync(system('reg'), ['query', 'HKCU\\Software\\Valve\\Steam' + sub, '/v', key], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.match(/REG_(?:DWORD|SZ)\s+([^\r\n]+)/)?.[1].trim();
  } catch {
    return undefined;
  }
}
function running() {
  const rows = execFileSync(system('tasklist'), ['/NH', '/FO', 'CSV'], {
    windowsHide: true,
    timeout: 10000,
    encoding: 'utf8',
  });
  check(rows.includes('","'), '无法读取进程列表');
  return { steam: /^"steam\.exe"/im.test(rows), game: /^"ArkAscended[^"]*\.exe"/im.test(rows) };
}
function client() {
  const r = running();
  return { ...r, active: r.steam && Number(reg('\\ActiveProcess', 'ActiveUser')) > 0 };
}
function openSteam() {
  spawn(system('rundll32'), ['url.dll,FileProtocolHandler', 'steam://open/downloads'], {
    windowsHide: true,
    stdio: 'ignore',
  }).unref();
}
function parse(text) {
  const get = (key, raw = text) => raw.match(new RegExp('"' + key + '"\\s+"([^"]*)"', 'i'))?.[1];
  check(get('appid') === String(APP), '清单不属于 ARK');
  const dir = get('installdir'),
    build = get('buildid'),
    rawTarget = get('TargetBuildID');
  check(
    dir && !/[\\/:*?"<>|\x00-\x1f]/.test(dir) && !/[. ]$/.test(dir) &&
      !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(dir),
    '安装文件夹名无效',
  );
  const target = rawTarget && rawTarget !== '0' ? rawTarget : build;
  check(/^\d+$/.test(build) && /^\d+$/.test(target), '版本号缺失');
  const section = text.match(/"InstalledDepots"\s*\{((?:[^{}]|\{[^{}]*\})*)\}/i)?.[1] || '';
  const depots = Array.from(section.matchAll(/"(\d+)"\s*\{([^{}]*)\}/g), ([, id, block]) => {
    const old = get('manifest', block),
      size = Number(get('size', block)),
      owner = Number(get('dlcappid', block) || APP);
    check(
      /^\d+$/.test(old) &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        Number.isSafeInteger(owner) &&
        owner > 0,
      '内容库清单不完整',
    );
    return { id: Number(id), old, size, owner, name: names[id] || '内容库 ' + id };
  });
  check(
    depots.some((d) => d.id === 2399831) && new Set(depots.map((d) => d.id)).size === depots.length,
    '未识别本体或有重复内容库',
  );
  const branch = get('BetaKey') || 'public',
    flags = Number(get('StateFlags'));
  return {
    dir,
    build,
    target,
    depots,
    branch,
    flags,
    emptyTransfer: get('BytesDownloaded') === '0' && get('BytesStaged') === '0',
    size: Number(get('SizeOnDisk')),
    downloadedBytes: Number(get('BytesDownloaded') || 0),
    stagedBytes: Number(get('BytesStaged') || 0),
    stage: Number(get('BytesToStage') || 0),
    network: Number(get('BytesToDownload') || 0),
    pending: build !== target || !!(flags & 2),
  };
}
function locate({steam: override, selected, report = {}, repair = false} = {}) {
  const steam = path.resolve(override ||
    reg('', 'SteamPath') ||
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam'),
  );
  const libraries = path.join(steam, 'steamapps', 'libraryfolders.vdf');
  const manual = selected && path.resolve(selected);
  const libs = new Map();
  function include(dir) {
    if (!/^[a-z]:[\\/]/i.test(dir) || dir.slice(2).includes(':')) return;
    const absolute = path.resolve(dir);
    libs.set(absolute.toLowerCase(), absolute);
  }
  let problem;
  if (manual) {
    check(/^[a-z]:[\\/]/i.test(selected) && !selected.slice(2).includes(':') &&
      /\\steamapps\\common\\[^\\]+$/i.test(manual), '请选择 steamapps 下 common 中的 ARK 游戏文件夹。','ARK-1005');
    include(path.resolve(manual,'../../..'));
  } else {
    include(steam);
    try {
      if (fs.existsSync(libraries)) {
        for(const m of fs.readFileSync(libraries,'utf8').matchAll(/"path"\s+"([^"]+)"/gi))
          include(m[1].replaceAll('\\\\','\\'));
      }
    } catch(e) { problem = e; }
  }
  report.libraries = libs.size;
  report.skipped = 0;
  const found = [];
  function inspect(lib) {
    const apps = path.resolve(lib,'steamapps'),file = path.join(apps,'appmanifest_'+APP+'.acf');
    if (!fs.existsSync(file)) return;
    installPath(file);
    const text = fs.readFileSync(file,'utf8');
    let meta;
    try { meta = parse(text); }
    catch { check(false,'ARK 安装清单不完整，请在 Steam 验证安装或选择其他游戏库。','ARK-1003'); }
    const root = path.join(apps,'common',meta.dir);
    if (manual && manual.toLowerCase() !== root.toLowerCase()) return;
    const exe = path.join(root,'ShooterGame','Binaries','Win64','ArkAscended.exe');
    const parent=path.join(apps,'.ark-update-assistant',String(APP));
    let interrupted=false;
    if(fs.existsSync(parent)){
      plain(parent,true);
      for(const pair of fs.readdirSync(parent)){
        if(!/^\d+-\d+$/.test(pair)||pair.split('-')[0]!==meta.build)continue;
        const marker=path.join(parent,pair,'started.json');
        if(fs.existsSync(marker)){plain(marker);interrupted=true;}
      }
    }
    const missingExe=!fs.existsSync(exe);
    const repairBits=meta.flags & ~(2|4|16|32|64|128|512|1024);
    const selfCheck=(meta.flags&4) && !(meta.flags&(1|8|2048)) && !repairBits &&
      !!(meta.flags&(16|32|128|512|1024));
    const repairable=repair && meta.emptyTransfer && fs.existsSync(path.dirname(exe)) &&
      ([54,566].includes(meta.flags) || selfCheck);
    if(missingExe&&!interrupted&&!repairable){
      if(fs.existsSync(root))report.missingExe=true;
      return;
    }
    installPath(root,true);
    if(!missingExe)installPath(exe);
    const stat = fs.statfsSync(root);
    const work = path.join(apps, '.ark-update-assistant', APP + '', meta.build + '-' + meta.target);
    return {
      ...meta, interrupted, missingExe,
      steam,
      apps,
      file,
      text,
      root,
      work,
      capacity: stat.blocks * stat.bsize,
      free: stat.bavail * stat.bsize,
      volume: path.parse(root).root,
    };
  }
  for (const lib of libs.values()) {
    try {
      const candidate = inspect(lib);
      if(candidate) found.push(candidate);
    } catch(e) {
      report.skipped++;
      problem ??= e;
    }
  }
  if(found.length > 1) throw Object.assign(Error('检测到多个 ARK 安装，请选择本次更新的游戏目录。'),
    {code:'ARK-1004',choices:found.map(x=>x.root)});
  if(found.length) return found[0];
  if(problem) throw problem;
  if(report.missingExe)return;
  check(!manual,'所选文件夹与 Steam 安装记录不匹配，请重新选择。','ARK-1005');
  check(fs.existsSync(steam),'未找到 Steam 目录，请启动 Steam 后重新检测。','ARK-1001');
  return null;
}
function confined(root, rel) {
  check(!path.isAbsolute(rel) && !/[<>:"|?*\x00-\x1f]/.test(rel), '检测到异常路径');
  const parts = rel.split(/[\\/]/);
  check(
    parts.every(
      (p) =>
        p &&
        !/[. ]$/.test(p) &&
        !/^(?:saved|modsuserdata|mods|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p),
    ),
    '检测到受保护的文件路径',
  );
  const file = path.join(root, ...parts);
  check(path.relative(root, file).split(path.sep)[0] !== '..', '文件超出安装目录');
  return file;
}
function installPath(p, isDir = false) {
  return plain(p, isDir, true);
}
function plain(p, isDir = false, gamePath = false) {
  const a = fs.lstatSync(p);
  const redirected = a.isSymbolicLink() ||
    fs.realpathSync.native(p).toLowerCase() !== path.resolve(p).toLowerCase();
  if (gamePath && redirected) {
    throw Object.assign(Error('检测到 ARK 安装路径存在链接或重定向，助手已停止更新。请在 Steam「设置 → 存储空间」中选中 ARK，点击「移动」，移到未重定向的游戏库后重新检测。'), { code: 'INSTALL_REDIRECT' });
  }
  check(
    !redirected && (isDir ? a.isDirectory() : a.isFile() && a.nlink === 1),
    '遇到链接、重定向或非普通文件，已停止',
  );
  return a;
}
function folder(p) {
  if (!fs.existsSync(p)) {
    folder(path.dirname(p));
    fs.mkdirSync(p);
  }
  plain(p, true);
}
function sha(buf) {
  return crypto.hash('sha1', buf, 'hex');
}
function atomic(file, buf) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, buf, { flag: 'wx', flush: true });
  try {
    fs.renameSync(temp, file);
  } catch (e) {
    fs.unlinkSync(temp);
    throw e;
  }
}
module.exports = {
  APP,
  parse,
  locate,
  confined,
  installPath,
  plain,
  folder,
  atomic,
  check,
  sha,
  client,
  running,
  canShutdown: () => Number(reg("", "RunningAppID"))===0,
  openSteam,
  system,
};
