# v0.8.7 自验证接管与受损文件逐块抢救（非上游发布）

Steam 的 `StateFlags` 不只会在“验证游戏文件完整性”之后变成 166：Steam 自动开始更新、上次更新失败或暂停，也会留下 `16 Locked`、`1024 UpdateStarted` 和 `BytesStaged`。v0.8.4 起不再只按 flags 一刀切拒绝；v0.8.6 把重建改成原位、不删文件；v0.8.7 进一步改成**逐块校验**（`rebuildGood`）。

> v0.8.6 对不一致文件仍强制下载全部目标块：190 GiB 文件改 1 字节也要下 190 GiB。v0.8.7 先对不一致文件按旧清单的 `chunks` 逐块校验 SHA-1；完好的块继续 `keep` 或作为 `move` 源（也可供其它文件用），只有坏块/未验证的块才 `download`。没有 good 块或中断恢复未保存 good 时，保守退回全块下载。

## 什么时候允许接管

controller 在 `online.eligible()` 返回 ARK-1109 后检查 `online.takeoverEligible(g)`：

- `StateFlags` 有 `4 FullyInstalled`，没有 `1 Uninstalled`、`8 Encrypted`、`2048 Uninstalling`；
- 只含 `2/4/16/32/64/128/512/1024` 这些本地核对可处理的位，并至少含 `16/32/128/512/1024` 之一；
- `g.interrupted === false`（中断恢复时例外：只有 `started.json` 里确实保存了 restored/rebuild 名单，才用 `resumingSaved=true` 按保存的计划恢复）；
- `g.emptyTransfer === true`：ACF 里 `BytesDownloaded`、`BytesStaged` 都明确为 `0`；
- 游戏进程没有运行（`L.client().game === false`）。

`desktop.stable(g)` 还会确认 ACF 文本未变且 `steamapps/downloading/2399830` 不存在或为空。只要 Steam 已经下载或暂存过数据（任一字节数非零、或下载目录非空），**一律不接管**。

## 自检与受损文件重建（v0.8.6）

1. `desktop.auditInstalled(g)` 只读取**本次有变更的内容库**对应的已安装清单，逐个文件核对存在性、长度和 SHA-1。等价的 Steam 验证，但助手能得到具体的不一致文件列表。对不一致文件还会调 `goodChunks()`：按旧清单 `chunks` 的 `offset/cb_original` 逐块读文件算 SHA-1，得到仍匹配的块 SHA 集合 `good`。
2. 全部匹配（或只有缺失）→ 直接进入普通计划：缺失文件由 `repairJob()` 当作 `restored` 新增，其他文件正常复用。
3. 有“存在但内容不一致”的文件 → 停在 `blocked`，状态为 `s.rebuild = {count, bytes, missing, missingBytes}`，界面主按钮变成「重建受损文件」；**此时不删、不改任何文件**。提示同时显示不一致文件和缺失文件的数量/大小。
4. 点「重建受损文件」（action `rebuild-damaged`）后只做三件事：重新确认游戏未运行、`desktop.stable(g)` 未变；为每个不一致文件记录 `Map<depot.id, Map<小写文件名, 当前实际字节数>>` 以及 `g.rebuildGood = Map<depot.id, Map<小写文件名, Set<good chunk sha>>>`；把 `takeover=true` 后重新扫描。**没有 `unlink`，没有删文件。**
5. 重扫：`g.reconcile=true`、`g.takeover=true`、`g.rebuild=<上面的 Map>`、`g.rebuildGood=<good 集合>`，`public` 的 `online.eligible(g,false,true,true)` 放行；`desktop.discover()` 走 `repairJob()`。`repairJob` 把 rebuild 文件留在旧清单里传给 `E.makeJob(d, prev, dest, rebuild, rebuildGood)`，不把它们加入 `restored`，也不放进 `audit`。
6. `plan.buildPlan(old,new,rebuild,rebuildGood)`：
   - 对 rebuild 文件，构造 `oldChunks` 只收录 `good` 中的旧块 → 其它文件最多 `move` 自已验证块，不能引用坏块；没有 good 的 rebuild 文件整个不进入 `oldChunks`。
   - 该文件目标块的 `op.type`：有 good 集合时，旧输出仍好（同 offset 且 SHA 在 good）→ `keep`；能在 `oldChunks` 找到好块 → `move`；否则 `download`。没有 good 时**全部 `download`**（0.8.6 的保守做法仍用于全坏/恢复后未知）。
   - `oldSize` 用该文件当前实际字节数（允许汉化改了长度的情况），并标 `rebuild:true`；
   - `classify` 仍把它当 `retained`/在原有路径，**不产生 `added`** → 不再多算一份完整 `grow`，也不需要先删文件。空间只算下载缓存（`cache`）+ 变大差值 + 正常安全余量。
7. `E.verifyOld()` 跳过 `f.rebuild` 的旧文件哈希（旧内容不可信且不用作源）；`E.verifyNew()` 仍逐文件校验目标哈希，`writeJob`/`layout` 的原有写入保护照常。
8. 成功后提交，`StateFlags` 写回 4。原位置的受损文件被下载的目标块覆盖，**汉化需要重新打**。缺失的 `ArkAscended.exe` 仍走缺失重建（`local.locate` 在 `repair + emptyTransfer + 这些 flags` 时允许定位）。

## 中断恢复

- `E.identityOf(plan)` 现在把 `job.restored` 和 `job.rebuild`（已排序的 `[文件名, 旧实际大小]` 对）写进 `started.json` 的身份串；`desktop.repairSelection()` 读回两者。**`rebuildGood` 不存入 identity**：中断恢复时没有 good 集合，会保守退回全块下载（正确，只是可能多下）。
- 中断后重新扫描：controller 若发现 `g.interrupted` 且 `started.json` 里确有 restored/rebuild 名单，则 `resumingSaved=true`，走同一 `takeover` + `repairJob` 分支，`online.eligible(g,false,true,true,true)` 放行；`selection.rebuild` 恢复重建集，`identity` 与 marker 一致后才允许继续/恢复。
- 没有 restored/rebuild 名单的普通中断仍走原路径。重启后不会把受损文件当成正常旧数据来复用。

## 不变的安全约束

- 正常状态（4/6/54/566/1558 等）仍走原路径；`tests/online.test.js`、`tests/transfers.test.js` 的旧用例全部保留。
- `g.takeover` 时 `desktop.discover` 不把**未变更内容库**的文件再放进 `plan.audit` 验证；它们不参与本次写入。变更内容库仍走 `verifyOld` / `verifyNew` / 原文件校验。
- 不手改 ACF；不删 Steam 暂存文件；不绕过 `stable()`、容量检查、guard 或校验和步骤。
- 有 `BytesStaged`/`BytesDownloaded` 进度的状态仍拒绝接管。
- 重建文件若在更新后被 **重命名** 且旧名不再出现在目标清单，当前设计不把它当成 in-place rebuild（这是保守边界，可能退回 3301/4001 让 Steam 处理）；实际更新极少发生。

## 诊断信息

- `diagnostics.describeFlags(flags)` 把位名展开，例如：
  `StateFlags 166 (UpdateRequired | FullyInstalled | FilesMissing | FilesCorrupt) · BytesDownloaded 0 · BytesStaged 0`
- controller 在 `s.stateInfo` 保存 text、flags、downloaded、staged、emptyTransfer；ARK-1109/3301 的界面提示、反馈草稿和 issue 预填内容都带这段文本。`local.parse()` 新增 `downloadedBytes` 字段。
- blocked 提示现在列出：内容不一致文件的数量/大小 **以及** 缺失文件的数量/大小；`s.rebuild` 带 `count/bytes/missing/missingBytes`。

## v0.8.5：3301 / 3206 版本—清单失配

- **客户端 3301**：公开 build 不比已装新、`TargetBuildID` 对不上、或同 build 但 depot 清单变了 → 只要 `emptyTransfer`、游戏未运行、非恢复模式，先做本地 SHA-1 自检。有不一致仍要确认「重建受损文件」（现在改为原位重建）；核对通过后 `g.allowMismatch=true` 重试 `desktop.discover`。仍要求 changed 非空；清单缺失/损坏导致的 3301 照旧报错。
- **独立下载 3206**：不再要求 `build > 已装`，只要 metadata 里 changed 非空就继续规划；写入前仍 `verifyOld` / `verifyNew`。`changed` 为空或生成空计划仍报 3206。

## 验证

- Node 24.24.0：`tests/schedule.js` 300 随机用例、`tests/crypto.js` 通过；`node --test tests/*.test.js` **202/202 通过**。
- 新增测试：
  - `166` + 汉化改过 `dlc.bin`：scan → blocked（未删文件）→ `rebuild-damaged` 后原文件仍在 → 原位覆盖成目标 → finished，`flags=4`。
  - “无 good 时 rebuild 强制所有 chunk 下载（即使哈希相同）”；“good 集合可 keep 好块、只下载坏块”；“坏块不能成为其它文件的 move 源”；`goodChunks()` 对部分损坏/越过文件尾的块判定。
  - 原位重建中断后恢复：`started.json` 保存 rebuild 名单，重扫仍按 rebuild 计划并完成。
  - `1044`/`1046` 且 `emptyTransfer=true` 自检后接管；带 `BytesDownloaded=5` 仍 ARK-1109 拒绝。
  - `166` 且 `ArkAscended.exe` 缺失：自检恢复成功。
  - 3301 同 build 清单变化（正常/带受损文件确认重建）、独立模式 build 等于或低于公开值时继续并完成。
  - `StateFlags` 分解与接管条件直接单测。
- `tools/ui-test.js --local`：`Browser test OK`；`tools/smoke.js --versioned`：`Portable smoke test OK`。
- 没在真实 Steam 环境上验证过 166/3301 接管（需要一台汉化过游戏的机器）；逻辑、边界与 UI 由上述合成用例覆盖。
