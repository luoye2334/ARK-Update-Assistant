## ARK 更新助手 v0.8.7 · 本地修改版（非上游发布）

在 0.8.6 原位重建基础上增加**逐块校验 / 坏块重下**：解决“大文件改 1 字节就整份重下”的问题。

- `desktop.auditInstalled` 对文件哈希不一致的文件，按旧清单 `chunks` 逐块读取并校验 SHA-1（`goodChunks`），得到仍完好的块集合。
- `plan.buildPlan(old,new,rebuild,rebuildGood)`：good 块可 `keep`/`move`（含供其它文件使用），坏块或没有验证的块强制 `download`；其它文件不能使用未验证字节。
- 没有 good 块时回退全块下载；0.8.6 的原位不删、`verifyOld` 跳过 rebuild 文件、`verifyNew` 全文件校验、中断恢复保留（恢复时不保存 good 集合，退回全块下载）。
- 测试：Node 24.24.0 下 **202/202** 通过；UI 测试通过；本地 EXE 未签名。

详见 [SELF-CHECK.md](SELF-CHECK.md)。

## ARK 更新助手 v0.8.6 · 本地修改版（非上游发布）

修复 0.8.4/0.8.5「重建受损文件」的代价和风险：之前点重建会**整份删除**内容不一致的文件，再当缺失文件 `added` 整份重下，导致 2× 空间并丢失原文件。

- **原位重建，不删除**：重建名单保留在原路径；`buildPlan(old,new,rebuild)` 把这些文件的每个目标块强制 `download`，旧块从 `oldChunks` 排除，其它文件不能以 `move` 复用它们。
- **不再多算一份 grow**：重建文件不进 `added`；只算下载缓存 + 变量差值 + 余量。只读旧块不再被 hash 作为源（`verifyOld` 跳过 rebuild 文件），`verifyNew` 照常逐文件验目标哈希。
- **提示补全**：blocked 同时显示不一致与缺失的数量/大小。
- **中断恢复**：`started.json` 的 identity 行保存 `restored` 和 `rebuild`（`[文件名, 原大小]` 对）；重启后 `repairSelection` 读回重建集并核对 identity，避免把受损文件当正常旧数据。
- 0.8.5 的 3301/3206、0.8.4 的 1109 自验证接管、0.8.3 的下载与写入优化全部保留。缺失文件仍走 `restored → added` 重建。

详见 [SELF-CHECK.md](SELF-CHECK.md)。验证：Node 24.24.0 下 **200/200** 测试通过；UI 测试通过；本地 EXE 未签名；真实 Steam 环境的 166/3301 接管仍待实测。

## ARK 更新助手 v0.8.5 · 本地修改版（非上游发布）

处理 `客户端 3301 / 独立 3206` 的版本-清单失配。

- **3301**：公开 build 不比已装新（相同或回退）、TargetBuildID 对不上、同 build 但 depot 清单变了 → 只要 BytesDownloaded=BytesStaged=0、无 downloading 残留、游戏未运行，先做本地 SHA-1 自检；不一致仍要确认「重建受损文件」。核对通过后允许 **build 没变大** 也按公开清单生成计划。
- **3206**：取消“公开 build 必须大于已装”的硬性条件，只要有 changed depot 就规划；`verifyOld` / `verifyNew` 仍在。
- **仍拒绝**：无 changed、清单缺失/损坏、`totals.verify==0` 且无 layout 的空计划。

验证：Node 24.24.0 下 197/197 测试通过；0.8.4 与 0.8.3 的改动全部保留。本地 EXE 未签名。

## ARK 更新助手 v0.8.4 · 本地修改版（非上游发布）

加入「自验证接管」，处理两类常见的 ARK-1109：Steam 验证后的 `166`/含 `128 FilesCorrupt`，以及没有验证但 Steam 自动开始更新时留下的锁定/已开始状态（16 / 1044 / 1046 / 1558 等）。

- **先看有没有真正的进度**：`BytesDownloaded=0`、`BytesStaged=0`、没有 `downloading\2399830` 残留且游戏未运行，才会进入自检；有下载/暂存进度仍拒绝，只能让 Steam 完成。
- **自校验**：助手按旧清单核对变更内容库的 SHA-1。发现不一致（汉化/MOD 改过）时先停在 blocked，显示文件数和大小；用户点「重建受损文件」后才删除这些文件，并把它们当缺失文件整份下载目标版本。其余文件照旧复用；缺失的 exe 也走同一流程。
- **诊断可见**：ARK-1109 的提示与反馈草稿显示 StateFlags 位名分解、BytesDownloaded、BytesStaged。

详见 [SELF-CHECK.md](SELF-CHECK.md)。验证：Node 24.24.0 下 193/193 测试通过、UI 测试通过；真实 Steam 环境的 166 接管仍待实测。本地 EXE 未签名。

## ARK 更新助手 v0.8.3 · 本地修改版（非上游发布）

基于 v0.8.1 R2，只改性能。详见 [WRITE-PERFORMANCE.md](WRITE-PERFORMANCE.md)。

- **客户端下载流水线**　槽位一空就立即补派（不再等 `window-9`）；首块探针、18→27→36 增长、慢时缩 9、45 秒重试不变。
- **不再复制 chunk**　Steam 落盘的 content 文件经 SHA-1 校验后直接当缓存用；cleanup 按登记路径清理。
- **减少 steam.exe 调用**　每批 `+download_chunk` 上限 9 → 36；腾出的槽位合成一次调用。
- **下载缓存**　下载缓存块不再逐块 fsync；读缓存仍会校验 SHA-1。
- **写入预读**　原地写入的预读窗口从 1 块扩大到 4 块（重叠或 stash 屏障即停止）。
- **写入通道**　写入保护进程的 16 字节头与块数据合并为一次管道写入。
- **恢复日志**　journal 块不再逐块 fsync。
- **SHA-1**　整块 SHA-1 改用 Node 24 的 `crypto.hash()`。

验证：Node 24.24.0 下 186/186 测试通过；1.5 GiB 合成基准 130–137 MiB/s（原始 v0.8.1 R2 约 72.7–75.0 MiB/s）。本地 EXE 未签名。

## ARK 更新助手 v0.8.1 R2 · Windows x64

**[下载 Windows x64 免安装包](https://github.com/Sylvanysc/ARK-Update-Assistant/releases/download/v0.8.1/ARK-Update-Assistant-v0.8.1-win-x64.zip)** · [中文使用说明](https://github.com/Sylvanysc/ARK-Update-Assistant/blob/v0.8.1-r2/README.md) · [English guide](https://github.com/Sylvanysc/ARK-Update-Assistant/blob/v0.8.1-r2/README.en.md)

- **减少下载等待**　发现首个缺块就开始请求。试下载通过后，Steam 可以在助手保存上一批数据时接收新请求。
- **自动核实 54 和 566**　客户端模式下，如果已退出游戏、下载和暂存计数明确为零且暂存目录为空，助手会检查各内容库。发生变更的内容库中，目标清单仍要求的缺失文件可自动纳入下载和空间预算。安装状态不明或文件校验失败时仍需 Steam 修复。
- **减少重复操作**　客户端模式选择「备份并确认更新」，校验通过即开始更新。取消选目录或备份失败都会留在确认页。已符合目标哈希、大小未变且没有其他文件依赖旧数据的文件会跳过重复写入。

**修订记录**　当前默认 ZIP 为 R2，界面显示 v0.8.1 R2。请先结束旧任务，解压到新目录。临时自签名，请核对 SHA256SUMS.txt。已完成模拟更新和中断恢复测试，未实测完整线上补丁，不能保证公网提速。

[修订源码 ZIP](https://github.com/Sylvanysc/ARK-Update-Assistant/archive/refs/tags/v0.8.1-r2.zip) · [查看修订差异](https://github.com/Sylvanysc/ARK-Update-Assistant/compare/v0.8.1...v0.8.1-r2) · [首版说明](https://github.com/Sylvanysc/ARK-Update-Assistant/blob/v0.8.1/docs/RELEASE.md)

保留原标签以供核对。GitHub 自动生成的 Source code 对应首版。带 R1 的附件用于存档，原 ZIP 的 SHA-256 为 `79804c66b8e53d168f0939dfb02caf40013fad046f3520bbea009fd0f3928d8a`。

## English

- **Less waiting.** The first missing chunk starts the Steam request before the cache scan finishes. After the probe, the assistant can request more chunks while saving earlier results.
- **Automatic checks for 54 and 566.** Client mode checks all depots when ARK is closed, Steam explicitly reports zero downloaded and staged bytes and the staging folder is empty. Missing files in changed depots that still belong to the target can be included in download and space estimates. Uncertain or damaged installations can still require Steam repair.
- **Fewer steps.** In client mode, **Back up and confirm update** starts the update after backup verification. Cancelling the picker or failing a backup keeps the review open. The assistant skips rewriting same-size files matching the target hash when no other file needs their old data.

The default package is now **v0.8.1 R2**. Finish active tasks before extracting to a new folder. This build uses a temporary self-signed certificate. Check SHA256SUMS.txt. Simulated patches and recovery passed. A full live patch and real-world throughput remain unverified.

Use the [R2 source archive](https://github.com/Sylvanysc/ARK-Update-Assistant/archive/refs/tags/v0.8.1-r2.zip) for this revision. The original tag, automatic Source code links and R1 assets preserve the first build.
