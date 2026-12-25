'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const { plain, confined, check, system } = require('./local');
const failure = '无法独占更新文件或写入保护已中断。请退出游戏、Steam 和占用文件的程序后重新检测。';

// Node's ordinary Windows opens share write/delete. A single local worker
// owns the actual writer handles from old-file validation through ACF commit.
// stdin is binary. No user data is interpolated into the PowerShell program.
const script = String.raw`
$ErrorActionPreference='Stop'
$inputStream=[IO.BinaryReader]::new([Console]::OpenStandardInput())
$outStream=[Console]::OpenStandardOutput()
$files=[Collections.Generic.List[IO.FileStream]]::new()
$dirty=[Collections.Generic.HashSet[int]]::new()
try {
  $n=$inputStream.ReadInt32()
  $names=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($inputStream.ReadBytes($n)))
  foreach ($name in $names) {
    if (([IO.File]::GetAttributes($name) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {throw 'link'}
    $files.Add([IO.FileStream]::new($name,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read,4096,[IO.FileOptions]::RandomAccess))
  }
  while ($true) {
    $outStream.WriteByte(1)
    $outStream.Flush()
    $id=$inputStream.ReadInt32()
    $pos=$inputStream.ReadInt64()
    $len=$inputStream.ReadInt32()
    if ($len -eq -3) {break}
    if ($len -eq -2) {
      foreach ($i in $dirty) { $files[$i].Flush($true) }
      $dirty.Clear()
      continue
    }
    if ($id -lt 0 -or $id -ge $files.Count -or $pos -lt 0) {throw 'invalid index'}
    $file=$files[$id]
    if ($len -eq -1) { $file.SetLength($pos) }
    else {
      if ($len -le 0 -or $len -gt 16777216 -or $pos+$len -gt $file.Length) {throw 'bounds'}
      $data=$inputStream.ReadBytes($len)
      if ($data.Length -ne $len) {throw 'truncated'}
      $file.Position=$pos
      $file.Write($data,0,$len)
      $file.Flush($false)
    }
    [void]$dirty.Add($id)
  }
} finally {
  foreach ($file in $files) {$file.Dispose()}
}
`;

async function guardFiles(g, jobs) {
  const names = jobs.flatMap(j => j.plan.files.map(f => confined(g.root, f.filename)));
  if (!names.length && jobs.some(j => j.layout?.length))
    return { check() {}, async sync() {}, async close() {} };
  return guardPaths(names, g.root);
}
async function guardPaths(names, base) {
  const index = new Map(names.map((p,i) => [p.toLowerCase(), i]));
  check(index.size === names.length && names.length > 0, failure);
  const snapshot = names.map(p => plain(p));
  const ps = system(path.join('WindowsPowerShell', 'v1.0', 'powershell'));
  const child = spawn(ps, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], {
    windowsHide: true, cwd: path.dirname(ps), stdio: ['pipe','pipe','ignore'],
  });
  let lost = false, pending;
  const closed = new Promise(resolve => child.once('close', resolve));
  const abort = () => {
    lost = true;
    pending?.(false);
    if (child.exitCode === null) child.kill();
  };
  child.on('error', abort);
  child.stdin.on('error', abort);
  child.stdout.on('error', abort);
  child.once('close', () => { lost = true; pending?.(false); });
  child.stdout.on('data', b => {
    if (!pending || b.length !== 1 || b[0] !== 1) abort();
    else pending(true);
  });
  const checkAlive = () => check(!lost && child.exitCode === null && !child.killed, failure);
  const exchange = (head, body) => new Promise((resolve,reject) => {
    checkAlive();
    check(!pending, failure);
    const timer = setTimeout(abort, 120000);
    pending = ok => {
      clearTimeout(timer);
      pending = null;
      if (ok) resolve();
      else reject(Error(failure));
    };
    // One write for the 16-byte header and its data instead of two pipe writes.
    child.stdin.write(body ? Buffer.concat([head, body], head.length + body.length) : head);
  });
  function header(id, pos, len) {
    const b = Buffer.alloc(16);
    b.writeInt32LE(id);
    b.writeBigInt64LE(BigInt(pos), 4);
    b.writeInt32LE(len, 12);
    return b;
  }
  function validate() {
    checkAlive();
    names.forEach((p,i) => {
      const st = plain(p);
      check(st.dev === snapshot[i].dev && st.ino === snapshot[i].ino, failure);
    });
  }
  try {
    const paths = Buffer.from(JSON.stringify(names));
    const length = Buffer.alloc(4);
    length.writeInt32LE(paths.length);
    await exchange(length, paths);
    validate();
    names.forEach((p,i) => check(plain(p).size === snapshot[i].size, failure));
  } catch (err) {
    abort();
    await closed;
    throw err;
  }
  const id = name => {
    const i = index.get((base ? confined(base, name) : name).toLowerCase());
    check(i !== undefined, failure);
    return i;
  };
  return {
    check: validate,
    truncate: (name, size) => exchange(header(id(name), size, -1)),
    write: (name, offset, buf) => exchange(header(id(name), offset, buf.length), buf),
    sync: () => exchange(header(0, 0, -2)),
    async close() {
      if (!lost && !child.stdin.destroyed) child.stdin.end(header(0,0,-3));
      const timer = setTimeout(abort, 5000);
      await closed;
      clearTimeout(timer);
    }
  };
}
module.exports = { guardFiles, guardPaths };
