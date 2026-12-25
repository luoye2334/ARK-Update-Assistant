# v0.8.3 本地性能修改（非上游发布）

本 fork 基于 **v0.8.1 R2**（commit `d3e2296`），版本号依次更新为 0.8.2 → **0.8.3**。只改性能，没有改功能、清单校验、写入顺序和恢复判定。

## 本轮（0.8.3 新增）

1. **`src/desktop.js` — 客户端下载改成“回收一个、补一个”的流水线**
   - 原来的派发条件是 `active.size <= window - 9`：窗口 18 时要等只剩 9 个才补 9 个；窗口 36 时要等剩 27 个。空档大，窗口大小不是根子。
   - 现在：扫描完 active 后，只要 `active.size < window` 就立刻补齐到窗口（`capacity = window - active.size`）。首块探针、18→27→36 增长、慢/卡时缩到 9、45 秒超时重试和 3 次 3304 的判断都保留。
   - 校验（`collect()`）通过就在原位置登记缓存，不再 `await persist` / 不再等 `writes.size>=4` 的缓存写；`writeFailure`/`writes` 背景写机制随“不复制”一起移除。
2. **不再复制 Steam 落盘的 chunk（`src/engine.js` + `src/desktop.js`）**
   - `collect()` 读出 Steam 的 `steamapps\content\…chunk`、校验大小和 SHA-1 后，登记 `j.cachePaths[sha] = 该文件路径`（`cacheFile()` 优先用它）。
   - `cacheFile()` 还会在 work 缓存不存在时回退到 `g.apps\content\…chunk`，所以重新扫描后 `E.cached()` / `cacheSize()` 也能认出这些文件（否则重试时会算成“缓存为 0”）。
   - `E.cleanup()` 按 `cacheFile()` 的路径把这些 chunk 删掉；安全依据：`cached()` 每次读取都验大小和 SHA-1。
3. **减少 steam.exe 的重复调用**
   - `command()` 的 `+download_chunk` 批量上限 **9 → 36**（窗口最大 36）；腾出的多个槽位合成一次 `steam.exe -url` 调用。
   - 注意：放宽这个上限要配合真实 Steam 验证（现在只是测试通过）。

## 之前本地已包含（0.8.2）

4. **`src/engine.js` — 下载缓存块不再逐块 fsync**：`storeChunk()` 去掉 `await handle.sync()`（仍写临时文件后 rename）；`cached()` 读时校验 SHA-1。
5. **`src/engine.js` — 写入预读窗口 1 → 4 块**：源区间与在途写重叠、或遇到 stash 屏障就停止；`recover` 串行；步骤顺序不变。
6. **`src/guard.js` — 头+数据一次管道写**：`Buffer.concat([head, body])`，一次 `stdin.write`。
7. **`src/recovery.js` — journal 块不再逐块 fsync**：`persist()` 普通写 + rename；`journal.read()` 仍校验 SHA-1。
8. **`src/local.js` — 一次性 SHA-1**：`crypto.hash('sha1', buf, 'hex')`。

试过把 checkpoint 间隔从 64 MiB 改成 256 MiB，`guard.sync` 总耗时几乎不变，已撤回。

## 验证结果

- Node 24.24.0：`tests/schedule.js`（300 个随机用例）、`tests/crypto.js` 通过；`node --test tests/*.test.js` **186/186 通过**。
- `tools/ui-test.js --local` 通过（`Browser test OK`）。
- 1.5 GiB 合成写入基准（1536.4 MiB、1232 块随机搬运，真实 PowerShell 写保护进程、journal 开启）：
  - 原始 v0.8.1 R2：约 72.7–75.0 MiB/s
  - 本地修改版：**130–137 MiB/s**
  - 该 SSD 连续写数 GB 后会因缓存/回收掉速，测试需要在盘冷却后对比。
- **下载流水线的改动没有端到端基准**（需要真实下载时机）；已有单元测试覆盖新行为：
  - 探针 → 18 块窗口 → 每释放一个槽位就补 1 块；`[1,18,1,1…]` 的派发序列。
  - 客户端下载不调用 `storeChunk`，验证通过后 `cacheFile()` 指向 Steam content 文件；`E.cleanup()` 会删掉它。
  - `+download_chunk` 批量可到 36，超过会拒绝。

## 实测经验

- 2026-12-24 的一次真实补丁（27587035 → 27640054，9.89 GiB write）用当地修改版 + SATA/600 跑通：old ~419 MiB/s、patch 平均 ~57 MiB/s、verify ~418 MiB/s，finished 无错误。
- 本地构建的 EXE 未签名（本机没有 Windows SDK 的 signtool）；不是官方发布。
