# 专属材料养成（[BetterGI](https://github.com/babalae/better-genshin-impact) JS 脚本）

> 最新发布包：[Releases](https://github.com/ZhizhenZhou/bgi-cultivation/releases/latest)

> 自动读取角色当前进度 → 算**专属材料**缺口（含同系列 3:1 合成抵扣）→ 自动刷秘境 / 首领 / 已订阅地图追踪路线（默认执行；需要只看计划不刷时可切「开发/调试模式（演练）」）。养成目标只在脚本配置框 `planText` 里填写，框里是什么就执行什么；留空不会跑任何默认角色。
>
## 下载与安装

- 从本仓库的 **Releases** 页面下载最新 `bgi-cultivation-v<版本>.zip`，解压到 `BetterGI\User\`（压缩包已含 `JsScript\专属材料养成\...` 和 `AutoFight\全角色场景通用*.json`）。
- 也可以克隆本仓库后运行 `python3 scripts/deploy.py` 自动部署脚本目录和两份战斗策略。
- 包含 HTML 设置页功能的 BGI 构建：在调度器右键「修改JS脚本自定义配置」会打开配装选择器网页（等级/天赋/武器/圣遗物推荐与完整属性）；修改会自动保存到配置，关闭窗口或点「保存并关闭」后直接在调度器运行。
- 当前官方 0.69.0 正式版及旧版：官方 0.69.0 可执行文件尚未编入 HTML 设置页功能，会回退到「修改JS脚本自定义配置」静态表单。静态表单已内置「快速配装选择」：按元素分组多选角色，统一设置目标等级、天赋三项、武器处理方式（当前佩戴武器/不计算武器/指定武器）和武器目标等级，脚本运行时会自动生成计划；下方 `planText` 可手写补充/覆盖同名角色（留空则只用快速配装）。也可用本地选择器查看推荐武器/圣遗物完整属性并复制 `planText` 粘贴；圣遗物不参与自动刷取。

## 范围

| 管 | 说明 |
|---|---|
| 天赋书 / 武器突破秘境材料 | 自动秘境（按开放日；周日按 `SundaySelectedValue` 选对系列） |
| 首领突破素材 | 自动首领（`data/boss-map.json` 映射；不支持的只报告） |
| 区域特产 / 怪物掉落 | 只跑你**已订阅**的地图追踪路线；找不到路线就报告，不猜、不自动下载 |
| 元素晶石 | 只算缺口、只报告，不自动刷 |
| 周本材料 | 只算缺口、提醒手动，不自动刷 |
| 角色配装推荐（只读） | 演练报告输出推荐武器 / 圣遗物套装 / 主词条 / 来源与日期；不自动选武器、不自动刷圣遗物 |

**不管**：摩拉、经验书、智识之冕（汇总时直接剔除）。
**暂缓（不是排除）**：圣遗物刷取/词条评分/自动换装、武器自动选型（要算武器就显式写武器名）、自动点击升级/突破/天赋（BGI 目前只读）。

## 前置

- [BetterGI](https://github.com/babalae/better-genshin-impact) **≥ 0.66.0**（本仓库在 0.68.0 上验证环境；依赖 `characterDevelopmentTask.GetCharacter`、`CountInventoryItem`、`AutoDomainParam` / `AutoBossParam` / `pathingScript.runFileFromUser`）
- 游戏：简体中文、1920×1080、16:9、默认界面缩放、OCR V6
- 采集/打怪：先在 BGI 里订阅地图追踪（本仓库不维护/下载路线）
- 自动拾取建议使用 BGI 自带功能（脚本默认只开启 AutoPick/AutoSkip，不做自研拾取）
- **战斗策略遵守 BGI 流程（脚本不拆路线、不代替 BGI 开打）**：
  - 采集/打怪路线由 BGI 地图追踪整条执行（含路线里的 fight 点），路线战斗策略在 BGI 配置组里设置：
    **调度器 → 配置组「专属材料养成」→ 配置组设置 →「地图追踪行走配置」→「战斗配置」→「选择战斗策略」= `全角色场景通用-地图追踪`**。
    BGI 默认的「根据队伍自动选择」只扫描 `User\AutoFight` 下的 `.txt`，不会选中 JSON 策略；所以默认会匹配到 `万能战斗策略（萌新推荐）`，这是 BGI 自身的选择逻辑，需要在 BGI 里显式指定一次。
  - 脚本设置里的 `combatStrategyName` 只传给脚本自己调用的 `AutoDomainParam` / `AutoBossParam`（秘境/首领）：**默认（留空）= 全角色场景通用**，脚本会从 `new AutoBossParam().CombatStrategyPath` 反推 `User\AutoFight` 绝对路径，再把 `...\User\AutoFight\全角色场景通用.json` 的**绝对路径**写进 BGI 的 `CombatStrategyPath` 参数（BGI 0.68 的 `AutoBossTask.Validate()` 直接 `File.Exists(CombatStrategyPath)`，传相对文件名会按进程工作目录解析而报「当前选择的自动战斗策略文件不存在」）；填 `沿用BGI` 才完全跟随 BGI 配置。
  - 不要手动在脚本配置里填绝对路径：运行中 BGI 会用内存里的配置组回写磁盘，且 `strategyFile.isFile` 只接受相对 `User\AutoFight` 路径（绝对路径会被 `LimitedFile` 判越界返回 false）；脚本内部已自动完成「探测用相对路径、传参用绝对路径」的转换。
  - `strategyFile` 探测做了直接调用 + `readPathSync` 目录枚举兜底，且对 `全角色场景通用` 永远显式传 `.json`（探测误报也不会退回 BGI）；只有自定义策略明确缺失才告警退回沿用 BGI，不硬用、不拉黑路线。
  - `User\AutoFight\全角色场景通用.json`（脚本调用的秘境/首领用）与 `User\AutoFight\全角色场景通用-地图追踪.json`（地图追踪路线战斗用）由发布 zip（`AutoFight/` 下两个文件）或 `scripts/deploy.py` 放到正确位置。
  - **非战斗场景防误放技能**：照 BGI 官方脚本仓库 `AutoHoeingOneDragon/精选战斗策略(锄地用)`（`公式化锄地-满芙` / `火芙万茜` / `龙王单人`）的做法，给地图追踪专用策略 `全角色场景通用-地图追踪.json` 在最前面（Index 0）加周期性 `检查战斗结束` 门：条件 `t>1.5 && since>0.7`、动作 `check`。BGI 地图追踪 fight 点/误触自动战斗进入策略后，战斗结束或本来非战斗时会在约 1.5~2 秒内退出，不再让钟离一直套盾、纳西妲一直长按 E；真实战斗中 `check` 判未结束则继续正常出招。**注意：主策略 `全角色场景通用.json` 不加这个高频 check 门**（秘境/首领的连续战斗会被拖慢）；所以地图追踪配置组的「选择战斗策略」必须选带 `-地图追踪` 后缀的那份。**依赖 BGI 自动战斗设置「检测战斗结束」开启（默认开启）**，仓库推荐的 `blockCheckBeforeBattleSeconds=2` 也没问题：1.5 秒的第一次 check 被阻断后会按 `since>0.7` 继续复检，2 秒后正常结束。若是在地图追踪里配置了钟离「生存位」或路线 `nahida_collect` 动作，那是 BGI 地图追踪自身行为，与本战斗策略无关，到配置组「地图追踪行走配置」里清掉生存位/关闭对应路线即可。
  - 如果之前跑过旧版并出现「战斗脚本文件不存在」：旧版会把路线误拉黑 3 天；黑名单/CD 存在 `record/cd/<材料>.json`，删对应分片 json 即可清掉（`record/state.json` 不是黑名单）。
## 使用

1. 部署脚本目录到 `BetterGI/User/JsScript/专属材料养成/`（可用 `python3 scripts/deploy.py`）。
2. 刷新 BGI 脚本列表 → 在调度器配置组里添加「专属材料养成」。
3. 右键「修改JS脚本自定义配置」：含 HTML 设置页功能的 BGI 构建会打开选择器网页；否则回退静态 `planText` 表单（当前官方 0.69.0 属于后者；可用本地选择器生成 `planText` 后粘贴）：

   ```
   安娜丝塔夏 90 9/9/9
   达妮卡 90 9/9/9
   ```

   多角色用 `|` 或换行。**`planText` 框是唯一目标来源**：框里写什么就执行什么，留空会提示「没有养成计划」并停止，不再读取 `record/plan.txt` 或隐藏默认角色。新配置默认框里会显示**多角色示例**（安娜丝塔夏、达妮卡、凯亚，含回退写法和武器写法，带 `#` 注释），直接改成自己的角色/当前进度，或者删掉不需要的行即可。
   - 不写武器名 = 只算角色 + 天赋；
   - 写武器名 + 目标等级 = 一起算武器突破材料（默认读当前佩戴武器；若与佩戴不同，武器进度按 1 级算并警告）。
   - 兼容旧写法 `60>90`、`6/6/6>9/9/9`：左侧当前值会被忽略（以自动读为准）。

4. 需要先核对计划时，把运行模式切到「**开发/调试模式（演练）**」：脚本会自动读角色进度和背包，打印缺口与计划与路线预检，并输出角色的只读配装推荐（推荐武器/圣遗物套装/主词条/来源；无可靠来源显示「暂无推荐」），不执行刷取；默认是「执行」。
5. 「执行」建议先配小预算（如 `resinBudget=40`）验证一次。
6. 单次运行**没有总时长上限**（旧版 `maxRunMinutes=90` 已移除）；如需提前结束按 F10/BGI 停止。执行模式下任意非手动停止结束时默认自动回七天神像（含开始即已满足/无任务/完成/轮数上限/熔断/异常；设置项 `returnToStatueOnFinish`，默认「是」；手动停止与演练不传送）。

## 自动进度读取

调用 `characterDevelopmentTask.GetCharacter(角色名, '属性;武器;天赋')`，取：

- 角色等级 / 等级上限（用上限判断已突破阶段，不靠等级数字猜）
- 三项天赋等级（普攻/战技/爆发；命座加成 >10 时按 10 计）
- 当前佩戴武器名 / 等级 / 等级上限

读取失败（焦点不在游戏、OCR 异常等）自动重试 2 次（每次等 2 秒），仍失败才中止并通知。
**BGI 头像库未收录的角色**（如 BGI 0.68 未收录 7.3 的安娜丝塔夏/达妮卡，会报 `Sequence contains no matching element`）：不重试、不猜；可在计划里显式写当前进度回退：
`安娜丝塔夏 60/60>90 1/1/1>9/9/9 银昼 90`（`当前等级/当前上限>目标等级 当前天赋三项>目标天赋三项`）。没有显式回退信息就中止并提示语法。
目标低于当前等级/天赋时忽略该项并写警告（不会倒算材料）。
背包有材料未识别（`-2`）时不会误报「已满足/已完成」。
用户按 F10/BGI 停止时，被取消的路线**不会**拉黑、不写 CD；卡死黑名单/CD 存在 `record/cd/<材料>.json`（`record/state.json` 只存 lastRun/history）。
宽松黑名单（v1.0.0+）：只有**连续 2 次**明确失败/异常才拉黑，默认拉黑 **1 天**（`skipStuckDays`，0=关闭）；正常跑完但耗时超过 `routeStuckTimeoutMin`（默认 20 分钟）只告警、不拉黑；<3 秒提前返回只中止本批、不拉黑；整批 0 增长只告警并释放本批全部完成 CD、不拉黑（可能只是已采集/自动拾取/队伍问题）。

## 数据与维护

- `data/characters.json`：128 角色（genshin-db 5.2.18 / 游戏数据 7.3；含 id/英文名/元素/武器类型/突破属性/突破与天赋材料）
- `data/weapons.json`：257 武器（含基础攻击、副属性、被动、精炼 1~5、突破材料；含 7.3 银昼/炎烈狮牙/春潮）
- `data/artifacts.json`：65 套圣遗物（部位、2/4 件套效果、最高档秘境入口映射）
- `data/builds.json`：**主观推荐**（与客观数据分离；账号实战会用角色 50 名，逐条标注来源/日期/版本/可信度；官方 Wiki 覆盖不全的角色用人工整理，无可靠来源角色不写入、报告显示暂无推荐）
- `data/materials.json`：材料分类/稀有度/秘境入口/开放日/`sundaySelectedValue`；补丁：妖精绿艾、破碎的稳定锚、破损的燧石、光溢幻象的冠冕、雪结片心/镜心/无明心
- `data/crafting-recipes.json`：同系列 3:1 合成链（只保留天赋书/武器材料/怪物掉落；元素晶石不折算）
- `data/boss-map.json`：素材 → BGI 首领名（补：破碎的稳定锚→浪涛锚定者、破损的燧石→嵌合海盘兽；**不按 BGI 版本写死支持/不支持**：运行时若 BGI 报 `暂不支持首领`，脚本自动捕获、本次运行后续轮次跳过并继续其他任务，下次运行/升级 BGI 自动重试）
- `data/monster-map.json`：材料 → 敌人（补：雪结*→无智的凝冰体）
- 设置里的 `bossMapExtraText` / `monsterMapExtraText` 可在不改 JSON 的前提下补映射（格式 `材料=敌人; ...`）

**7.3 补丁的数值来源**：biligame wiki 角色/武器/材料页（2026-12 抓取）+ 本仓库 `全局覆盖/官方角色补充.json`；新增材料内部 id 仅用于背包页签分组。

**数据生成脚本**：
- `python3 scripts/build_objective_data.py`：从 genshin-db 5.2.18 刷新角色/武器/圣遗物客观字段（保留现有材料表），产出 `characters.json` / `weapons.json` / `artifacts.json`，并补齐缺失的圣遗物秘境入口。
- `builds.json` 由多来源排名结论整合生成（保留排名档位与推荐值，不含外部原文）；如需刷新可参考本地参考快照流程。
- 调研依据与数据源细节见 `docs/research/character-weapon-artifact-data.md`。

## 安全设计（沿用 #3825）

- 默认执行；只有手动切「开发/调试模式（演练）」才只读预演
- 识别失败（`-2`/null）绝不当 0，该材料不参与刷取
- 默认只使用原粹/浓缩树脂（`specifyResinUse=false`）；脆弱/须臾需显式开启
- 宽松路线黑名单（连续 2 次失败才拉黑，默认 1 天；慢跑完/短返回/0增长均不拉黑）+ 连续失败熔断 + 停止按钮立即停（**不设总运行时长上限**）
- 正常执行模式下**任意非手动停止**的结束（开始即已满足、无可执行任务、完成、达到轮数上限、熔断、异常等）默认调用 BGI `genshin.tpToStatueOfTheSeven()` 回七天神像；手动按 F10/BGI 停止和开发/调试模式不传送（可在脚本设置 `returnToStatueOnFinish` 关掉；传送目标按 BGI 自己的七天神像/恢复设置）
- 路线 CD 持久化（`record/cd/<材料>.json`，崩溃最多丢一条）
- 跑前/跑后库存对比写日志；不执行任何升级/突破/天赋点击

## 离线测试

```bash
node tests/core.test.mjs
```

覆盖：7.3 数据与需求总量、突破状态看等级上限、天赋阶段差、3:1 合成抵扣、识别失败不当 0、开放日/周日系列、只报告项、预算截断、路线匹配/CD/拉黑/熔断、触发器、树脂策略、计划解析、自动进度规范化与 mock 读取、P0 客观数据完整性、P1 配装推荐来源与引用校验。

## 来源与署名

- 骨架：[BetterGI 脚本仓库 PR #3825「角色自动养成」](https://github.com/babalae/bettergi-scripts-list/pull/3825)（作者 [aipaixiatian](https://github.com/aipaixiatian/Automatic-Character-Growth)，v1.0.5）的 `lib/`（env/inventory/executor/routes/store/resin/triggers）与数据表
- 自动读进度参考：[PR #3496「角色一键养成 / GenshinCultivationPlanner」](https://github.com/babalae/bettergi-scripts-list/pull/3496)（作者 [yunxi](https://github.com/yunxi001/GenshinCultivationPlanner)）的 `core/character-profile.js` 用法与部分材料/配方数据
- 7.3 数据与自动读/3:1/范围收口为本仓库补丁与改写


## 本地离线验证（不改游戏）

```bash
node tests/core.test.mjs   # 37 通过，0 失败
node tests/sim-bgi.mjs     # 模拟 BGI 宿主跑完整流程，3 个场景全通过
```

`sim-bgi.mjs` 会按真实 BGI 0.68 行为模拟：`AutoBossTask.Validate()` 直接 `File.Exists(CombatStrategyPath)`（相对名按进程工作目录解析必失败）、`strategyFile.isFile` 只接受相对 `User\AutoFight` 的路径、ClearScript 宿主方法不能用 `.call`；跑完整 `main.js` 检查：首领拿到绝对路径 `.../User/AutoFight/全角色场景通用.json`、BGI 走 JSON 引擎且 `File.Exists` 通过、不出现 `.txt`/策略不存在报错、成功后不重复刷。含相对路径必败的反向校验。
