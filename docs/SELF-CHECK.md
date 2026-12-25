# v0.8.4 自验证接管（非上游发布）

Steam 的 `StateFlags` 不只会在“验证游戏文件完整性”之后变成 166：Steam 自动开始更新、上次更新失败或暂停，也会留下 `16 Locked`、`1024 UpdateStarted` 和 `BytesStaged`。本版不再只按 flags 一刀切拒绝。

## 什么时候允许接管

controller 在 `online.eligible()` 返回 ARK-1109 后检查 `online.takeoverEligible(g)`：

- `StateFlags` 有 `4 FullyInstalled`，没有 `1 Uninstalled`、`8 Encrypted`、`2048 Uninstalling`；
- 只含 `2/4/16/32/64/128/512/1024` 这些本地核对可处理的位，并至少含 `16/32/128/512/1024` 之一；
- `g.interrupted === false`；
- `g.emptyTransfer === true`：ACF 里 `BytesDownloaded`、`BytesStaged` 都明确为 `0`；
- 游戏进程没有运行（`L.client().game === false`）。

`desktop.stable(g)` 还会确认 ACF 文本未变且 `steamapps/downloading/2399830` 不存在或为空。只要 Steam 已经下载或暂存过数据（任一字节数非零、或下载目录非空），**一律不接管**，提示用户让 Steam 完成: 此时游戏目录既不是旧版本也不是新版本，助手不能拿旧清单去复用数据。

## 自检与重建

1. `desktop.auditInstalled(g)` 只读取**本次有变更的内容库**对应的已安装清单，逐个文件核对存在性、长度和 SHA-1。等价的 Steam 验证，但助手能得到具体的不一致文件列表。
2. 全部匹配（或只有缺失）→ 直接进入普通计划：缺失文件由 `repairJob()` 当作 `restored` 新增，其他文件正常复用。
3. 有“存在但内容不一致”的文件 → 暂停在 `blocked`，状态里有 `s.rebuild = {count, bytes}`，界面主按钮为「重建受损文件」；**此时不删除任何文件**。
4. 用户点「重建受损文件」（action `rebuild-damaged`）后重新确认游戏未运行、ACF/下载目录未变，**只 `unlink` 这些不一致的文件**，然后设 `takeover=true` 重新扫描。
5. 第二次扫描不重复自检：`g.reconcile=true`、`g.takeover=true`，`online.eligible(g,false,true,true)` 放行；`desktop.discover()` 用现有 `repairJob()`。现在不一致文件已经缺失，会进入 `restored` → `E.makeJob` 把它们当 `added`，完整下载目标版本；旧的损坏字节绝不作为源数据。缺失的 `ArkAscended.exe` 也支持（`local.locate` 在 `repair + emptyTransfer + 这些 flags` 时允许定位，之后同样重建）。
6. 成功后照常提交，`StateFlags` 写回 4。被删除/重建的文件会被官方目标版本覆盖，**汉化需要重新打**。

## 不变的安全约束

- 正常状态（4/6/54/566/1558 等）仍走原路径，没有改判定；`tests/online.test.js`、`tests/transfers.test.js` 的旧用例全部保留。
- `g.takeover` 时 `desktop.discover` 不会把**未变更内容库**的文件放进 `plan.audit` 再验一遍；它们不参与本次写入。变更内容库仍走原来的 `verifyOld` / `verifyNew` / 原文件校验。
- 不手改 ACF；不删 Steam 暂存文件；不绕过 `stable()`、容量检查、guard 或校验和步骤。
- 没有真实用户 StateFlags 样本也能测试：`tests/takeover.test.js` 用合成 flags 覆盖 166/132/134/198/678/54/566/1044/1046/1556/1558 及带下载位的负例。

## 诊断信息

- `diagnostics.describeFlags(flags)` 把位名展开，例如：

  `StateFlags 166 (UpdateRequired | FullyInstalled | FilesMissing | FilesCorrupt) · BytesDownloaded 0 · BytesStaged 0`

- controller 在 `s.stateInfo` 保存 text、flags、downloaded、staged、emptyTransfer；ARK-1109 的界面提示、反馈草稿和 issue 预填内容都带这段文本。`local.parse()` 新增 `downloadedBytes` 字段。

## v0.8.5：3301 / 3206 版本—清单失配

**客户端 `desktop.discover`（ARK-3301）**

- 只有在 `emptyTransfer=true`、游戏未运行、`!interrupted` 时才尝试：先 `desktop.stable(g)`，再 `desktop.auditInstalled(g)` 本地逐文件 SHA-1。
- 发现内容不一致 → 和 166 一样停在 blocked（这次诊断码是 ARK-3301），用户点「重建受损文件」确认删除并重建；`takeover` 重扫后仍会再次遇到 3301，由 `g.localAudited=true` 跳过重复核对并放行。
- 全部一致 → 用 `g.allowMismatch=true` 重试 `desktop.discover`：放宽的仅是 `build < 已装`、`TargetBuildID` 关系以及 `build === 已装` 时的拒绝；**仍然要求 changed 非空**，仍走 `load()`、`validatePlan`、`totals.verify` 等检查。若 3301 来自清单缺失/损坏（`load()` 失败），audit 本身就会失败并原样抛回 3301，不会放过。
- 也就是：**同 build 但 depot 清单变了、已装比公开新（回退）、TargetBuildID 对不上** 这三类，在本地核对（以及必要时的确认重建）后可以按公开清单生成计划并修正记录。

**独立下载 `online.discover`（ARK-3206）**

- 去掉了 `BigInt(build) > BigInt(g.build)` 的硬条件：只要 metadata 给出非空 `changed`，即使 build 相同或更低也继续生成 job。写入前仍由 controller 的 `verifyOld` / `verifyNew` 校验；旧文件不符会 ARK-4001。
- 仍会返回 3206：`changed.length===0`，或生成 job 后 `totals.verify===0 && jobs.every(j=>!j.layout.length)`（清单说有差异却没有任何文件操作）。

**新增测试**：同 build 清单变化（正常/带受损文件确认重建）、独立模式 build 等于或低于公开值时继续并完成；测试总数 197。真实 3301/3206 报告仍建议保留 `buildid` / `TargetBuildID` / `StateFlags` / depot manifest 值备查。

## 验证

- Node 24.24.0：`tests/schedule.js` 300 随机用例、`tests/crypto.js` 通过；`node --test tests/*.test.js` **197/197 通过**。
- 新增测试：
  - `166` + 汉化改过 `dlc.bin`：scan → blocked（未删文件）→ `rebuild-damaged` 删除该文件 → ready → 下载重建 → finished，`flags=4`。
  - `1044` / `1046` 且 `emptyTransfer=true`：自检后接管并成功；带 `BytesDownloaded=5` 时仍 ARK-1109 拒绝。
  - `166` 且 `ArkAscended.exe` 缺失：`locate` 不再报 1002，自检查恢复并完成。
  - `StateFlags` 分解与接管条件直接单测。
- `tools/ui-test.js --local`：`Browser test OK`。
- 没在真实 Steam 环境上验证过 166 接管（需要一台汉化过游戏的机器）；逻辑、边界与 UI 由上述合成用例覆盖。
