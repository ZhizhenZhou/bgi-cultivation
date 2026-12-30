# 角色-武器-圣遗物底层数据调研（一手来源为主）

> 调研日期：2026-12-30 ｜ 范围：本仓库数据约定 + 上游/官方数据源 + BetterGI 能力边界 + 可落地的数据建模与分期路线
> 方法：仓库静态阅读（不读取任何密钥）；外部来源优先官方页面/游戏内数据与上游源码仓库，尽量直接请求接口/原始文件核对字段。所有外部链接均为调研当日可访问。

---

## 0. 结论先行（TL;DR）

1. **仓库现状很「窄」但很干净**：`src/data/` 只有角色/武器/材料/秘境/合成/映射 7 个文件；角色与武器**只含突破/天赋养成材料**，没有武器白值/副属性/被动/精炼，也没有任何圣遗物表；`domains.json` 已有 92 条「圣遗物」秘境记录（含可直接传给 BGI 的 `entrance`），但目前运行期未加载、只被测试校验。
2. **客观游戏数据有成熟上游**：`genshin-db`（MIT，5.2.18，2026-12-23，已到 7.3）已包含角色/武器/圣遗物套装/秘境 `rewardPreview`，可直接覆盖本次缺口；`genshin-optimizer`（MIT）的 `libs/gi/stats/Data` 有更细的数值表（角色曲线、武器主副属性与精炼数值、圣遗物主/副词条表与成长值），并已收录 7.3 的 安娜丝塔夏/达尼卡/银昼。
3. **「推荐武器/推荐圣遗物」本质是主观数据，但存在官方一手载体**：游戏内「养成指南/提升指南」的「推荐圣遗物搭配方案」（方案一/二，带使用率 % 和秘境获取途径）是官方第一方推荐；已由 BGI 脚本 PR #3496 通过 OCR 读取并产出证据（`core/artifact-recommendation.js`）。它**没有公开 API**，只能游戏内 OCR。
4. **HoYoWiki 官方 wiki 有「武器&圣遗物推荐」模块，但覆盖不全且是 HTML 富文本**：抽测 14 个角色页，老角色（八重神子/琴/甘雨/神里绫华/胡桃/夜兰/久岐忍/妮露）有，钟离、希诺宁、梦见月瑞希、哥伦比娅、安娜丝塔夏、达妮卡没有；不是结构化字段，不应当作唯一数据源。
5. **社区数据集可用但定位要清楚**：`miao-plugin`（MIT）有 79 个角色的 `artis.js` + `artis-mark.js` 的 `usefulAttr` 权重，属于「圣遗物评分/词条权重」，不是武器排行，且需人工复核；KQM 是 HTML 长文/图片攻略，没有结构化 API，条款也不适合整库再分发，只适合人工参考。
6. **BetterGI 能读「进度」和「计数」，还读不到圣遗物词条，也没有自动换装/配装**：`characterDevelopmentTask.GetCharacter` 只读等级/武器名/天赋；`CountInventoryItem` 的 `GridScreenName` 虽含 `Weapons`/`Artifacts`，但 JS 侧只能拿到物品计数；`AutoArtifactSalvage` 的 `ArtifactStat` 仅存在于 BGI 内部任务配置，不是 JS 脚本 API；`AutoDomainParam.autoArtifactSalvage` 可让 BGI 在任务结束后自动分解（脚本落地圣遗物刷取时必须默认关闭）。
7. **建议把「客观数据」和「主观推荐」拆成两套文件**：在现有 `characters.json`/`weapons.json` 上增补字段、新增 `artifacts.json`（套装+部位+秘境映射），另建 `builds.json` 承载推荐（带 `source.kind/url/retrievedAt/gameVersion/confidence`）。推荐数据单独版本化与更新，避免与客观数据互相污染。
8. **路线建议**：P0 先补客观数据+校验与生成脚本；P1 只读展示推荐（武器/套/主词条）+ 来源标注；P2 在用户确认后做「按推荐套装刷圣遗物秘境 / 按指定武器算材料」的执行；P3 等 BGI 暴露圣遗物词条/换装能力后再谈评分与自动换装。最需要用户拍板的是：**推荐数据从哪来（游戏内指南 OCR / HoYoWiki / 社区数据集 / 纯手填）**与**是否要做自动换装/刷圣遗物**。

---

## 1. 仓库现状与数据约定（一手：本仓库源码）

### 1.1 文件清单与加载路径

| 路径 | 作用 | 现状 |
|---|---|---|
| `src/data/characters.json` | 角色 → 元素/武器类型/地区/突破材料/天赋材料 | **单行压缩 JSON**（1 行，约 720 KB；`src/data/characters.json:1`） |
| `src/data/weapons.json` | 武器 → 稀有度/类型/突破材料 | 单行压缩（1 行，约 644 KB；`src/data/weapons.json:1`） |
| `src/data/materials.json` | 材料 → id/分类/稀有度/地区/秘境/开放日/executionType | 单行压缩（约 114 KB；`src/data/materials.json:1`） |
| `src/data/domains.json` | 秘境名 → 入口/地区/类型/`inTp` | 单行压缩（约 22 KB；`src/data/domains.json:1`）；**含 92 条 `type:"圣遗物"`** |
| `src/data/boss-map.json` | 首领素材 → BGI 首领名/置信度 | 多行 JSON，有 `note`（`src/data/boss-map.json:2`） |
| `src/data/monster-map.json` | 怪物材料 → BGI 敌人目录 | 单行压缩，有 `note: "…tools/build-maps.mjs 生成，勿手改。"` |
| `src/data/crafting-recipes.json` | 同系列 3:1 合成链 | 单行压缩 |

数据加载入口：`src/lib/store.js:91-126` 的 `loadData()` 只读 `characters.json`、`weapons.json`、`materials.json`、`crafting-recipes.json`、`monster-map.json`、`boss-map.json`，并合并用户覆盖 `record/boss-map-extra.json` / `record/monster-map-extra.json`（`src/lib/store.js:102-113`）。
**注意**：`domains.json` 没有被 `loadData()` 读取；运行期秘境解析依赖 `materials.json` 里的 `domainEntrance` / `domainName`（`src/lib/planner.js:369-395`，`src/lib/executor.js:102`），`domains.json` 仅在 `tests/core.test.mjs:23,61-62,269` 用于校验入口存在。

数据维护脚本线索：`boss-map.json`/`monster-map.json` 的 `note` 都写「由 `tools/build-maps.mjs` 生成」，但仓库根目录**没有 `tools/` 目录**（`ls` 根目录只有 `dist/docs/local/scripts/src/strategies/tests`），说明生成脚本未入库，这是当前数据可维护性的一个现实约束。

### 1.2 现有 schema（字段与命名约定）

`src/data/characters.json:1`（顶层 `{source, generatedAt, count, characters}`）：

```jsonc
{
  "source": "genshin-db 5.2.15 (游戏数据 7.2) + 7.3 patch (安娜丝塔夏/达妮卡)",
  "generatedAt": "2026-11-08",
  "count": 128,
  "characters": {
    "<官方中文名>": {
      "rarity": 5,                 // 4 | 5
      "element": "冰",              // 火/水/风/雷/草/冰/岩/无
      "weaponType": "弓",           // 单手剑/双手剑/长柄武器/弓/法器（中文，已归一）
      "region": "至冬",
      "ascension": [ { "name", "count", "kind", "region", "domain" } ],      // 总计（按 kind 分类）
      "ascensionStages": [ [ ... ], ... ],                                    // 6 个阶段的材料明细
      "talent": {                                                             // 4 个角色为 null/缺失
        "bookSeries": "…",
        "oneTalent": [ ... ],
        "levels": { "2": [ ... ], "3": [ ... ] }                              // 天赋 1→10 各级材料
      }
    }
  }
}
```

- `kind` 枚举：角色侧 `mora/other/specialty/monster/gem/boss`，天赋侧 `mora/talentbook/monster/weekly/crown`（见 `src/data/characters.json:1`）。
- 无 `talent` 的 4 个角色：`空`、`荧`、`奇偶·男性`、`奇偶·女性`（与 `docs/USAGE.md` 中 126+2 的口径一致）。
- **缺失字段**：角色 `id`、英文名、别名、`substatType`（突破加成）、技能/天赋描述文本、命座、头像等。

`src/data/weapons.json:1`（顶层只有 `{count, weapons}`，**无 source/generatedAt**）：

```jsonc
{ "<官方中文名>": { "rarity": 5, "type": "法器", "ascension": [ ... ], "ascensionStages": [6 组] } }
```

- 255 把武器，`ascension[].kind` 枚举：`mora/weaponmat/monster/other`。
- **缺失字段**：武器 `id`、基础攻击力、副属性类型/数值、被动名/效果文本、精炼 1~5 数值、是否限定/获取方式。

`src/data/materials.json:1`：`materials.<材料名> = { id, kind, rarity, region, domain, days, executionType?, openDays?, domainName?, domainEntrance?, domainRegion?, sundaySelectedValue? }`；`kind` 覆盖 `talentbook(72)/weaponmat(96)/monster(159)/specialty(62)/boss(51)/weekly(43)/gem(24)/crown(1)/mora(1)/other(404)`；`executionType` 为 `domain/boss/weeklyBoss/none`。前 168 条秘境材料带 `domainEntrance` 与 `sundaySelectedValue`（`src/data/materials.json:1`，`src/lib/planner.js:369-395` 使用）。

`src/data/domains.json:1`：`{ note, count, entrances[38], domains }`；`domains.<挑战名> = { entrance, region, type, inTp }`；`type` 有 `武器突破素材(96)/天赋培养素材(96)/圣遗物(92)`；`note` 明确「`entrance` 字段即可直接传给 BGI `AutoDomainParam.DomainName`」。

`src/data/boss-map.json:1-266`：`map.<素材名> = { boss, confidence: wiki|none|manual|low, source?, reason?, realBoss?, candidates? }`。`confidence`/`source` 的设计值得复用（见 §3.3）。

`src/data/crafting-recipes.json:1`：`<高阶材料> = { input: <低阶材料>, count: 3 }` 的扁平原样映射。

### 1.3 数据如何被使用

- `src/lib/planner.js:52-125` `buildTargets()`：只使用角色 `ascensionStages`、`talent.levels` 与武器 `ascensionStages`；完全不读 `element/weaponType/rarity/region`。
- `tests/core.test.mjs:16-25,61-62,269`：读取全部数据文件做 7.3 数据与入口一致性断言（`domains.entrances` 必须含 `荒坠的圣迹`、`妄念的创痕`）。
- 运行期版本/来源注释：`docs/USAGE.md:80-88` 写明「characters.json：126 角色（genshin-db 7.2）+ 7.3 补丁…」「weapons.json：254 武器 + 7.3 补丁：银昼」「7.3 补丁的数值来源：biligame wiki 角色/武器/材料页（2026-12 抓取）+ 本仓库 `全局覆盖/官方角色补充.json`；新增材料内部 id 仅用于背包页签分组」。

### 1.4 范围与暂缓项（项目已明确）

- `docs/USAGE.md:24`：**暂缓（不是排除）**：圣遗物（推荐套装/词条/评分）、武器选型（要算武器就显式写武器名）、自动点击升级/突破/天赋（BGI 目前只读）。
- `local/legacy-role-library/文档/06-角色养成/需求文档.md:47-48,198`：同样把「圣遗物（推荐套装/词条/评分/刷圣遗物）」「武器选型」列在「暂缓（不是排除）」，并把「圣遗物（推荐套装→刷取）、武器选型」列为后续阶段。
- `docs/USAGE.md:108-112`、`README.md:87-91`：明确骨架来自 PR #3825、读进度参考 PR #3496，并保留作者署名。

### 1.5 `local/` 旧版角色库线索（只读）

- `local/legacy-role-library/` 是旧「角色库 + 战斗脚本」仓库快照：`覆盖/` 60 个角色动作覆盖、`文档/` 调研与实机记录、`BGI-角色库-Windows.zip` 交付包；**不含**武器/圣遗物推荐数据表。
- 可复用的调研规范与来源线索：
  - `local/legacy-role-library/文档/01-角色与命座/命座调研.md:3-4`：明确使用 **HoYoWiki 官方 API** `https://sg-wiki-api.hoyolab.com/hoyowiki/wapi/entry_page?entry_page_id=<ID>&lang=zh-cn`「逐角色抓取，非二手攻略」。
  - `local/legacy-role-library/全局覆盖/官方角色补充.json:3`：7.3 新角色依据 HoYoWiki `entry 13830`（安娜丝塔夏：冰・弓）与 `entry 13836`（达妮卡：五星雷・双手剑），并记录 `weapon` 代码（12=弓，11=双手剑）。
  - `local/legacy-role-library/文档/01-角色与命座/安娜丝塔夏配队.md:112-115`：已有「装备提示（攻略共识，供参考）」——列出圣遗物 4 件套/主词条/充能阈值/武器（专武 银昼、后台 柔风游弦），说明**这类推荐在旧库里是人写的 markdown，不是结构化数据**，来源是米游社/HoYoLAB/Prydwen 等攻略（同文件 5-13 行）。
- 旧库 `需求文档.md:69-82` 记录了 PR #3496 与 #3825 的对比结论（#3496「规则库大，含圣遗物推荐」），但当前仓库只借用了 #3496 的部分材料/配方数据与读进度方式。

---

## 2. 一手/上游数据源调研

### 2.1 客观游戏数据（角色 / 武器 / 圣遗物基础表）

| 来源 | 提供内容（已核对） | 许可/性质 | 更新与稳定性 | 适配建议 |
|---|---|---|---|---|
| **genshin-db**（`theBowja/genshin-db`，npm 包 & `src/data/` 原始 JSON） | 角色（`id/name/weaponType/weaponText/elementType/elementText/region/rarity/substatType/substatText/costs.ascend1-6/…`）、武器（`id/weaponType/weaponText/rarity/baseAtkValue/mainStatType/mainStatText/baseStatText/effectName/r1-r5{description,values}/costs.ascend1-6`）、圣遗物 65 套（`id/rarityList/effect2Pc/effect4Pc/flower|plume|sands|goblet|circlet{name,relicType,relicText,description,story}`）、秘境 288 条（`entranceName/recommendedLevel/rewardPreview[{id,name,rarity}]`，可推套装→秘境） | **MIT**（LICENSE）；数据说明「Sources from the fandom wiki and GenshinData repo」 | 活跃：main 分支 `package.json` **5.2.18**（2026-12-23），readme 标「Updated to version 7.3」；本仓库现有数据即来自 **5.2.15**（见 `src/data/characters.json:1`） | **首选客观数据上游**：一步补齐武器属性/被动与圣遗物套装；套装→秘境用 `domains.rewardPreview`（PR #3496 同做法） |
| **genshin-optimizer**（`frzyc/genshin-optimizer`，`libs/gi/stats/Data`） | 角色每个 `libs/gi/stats/Data/Characters/<Key>/data.json`（`ele/region/weaponType/rarity/lvlCurves/ascensionBonus`…）；武器 `Weapons/<Type>/<Key>/data.json`（`mainStat/subStat/lvlCurves/refinementBonus/ascensionBonus`…）；圣遗物 `Artifacts/artifact_set.json`（`setNum/rarities/slots`）、`artifact_main.json`、`artifact_sub.json`、`artifact_sub_rolls.json`、`artifact_sub_rolls_correction.json`；另有 `libs/gi/dm`（游戏解包表结构）与 `libs/gi/formula`（效果公式） | **MIT**（仓库 License），数据来自游戏数据文件（解包） | 很活跃：仓库 pushed `2026-12-28`；已含 `Anastasya`/`Danica` 与 `Weapon/Sword/SilverLight`（7.3） | 需要精确白值/成长曲线、圣遗物主词条数值/副词条档位（为将来评分）时使用；体量大，不建议整库拷进 JS 脚本，按需抽字段 |
| **HoYoWiki 官方 API**（`https://sg-wiki-api.hoyolab.com/hoyowiki/wapi/entry_page?entry_page_id=<ID>&lang=zh-cn`） | 角色页 `data.page.modules[]`：`属性`（`baseInfo` 键值：名字/生日/命之座/称号/神之眼/所属/CV）、`突破`、`天赋`、`命之座`、`故事`、`语音`…；武器/圣遗物条目同理（模块结构需逐条解析） | 官方第一方内容，但 API **非公开文档/SLA**；内容版权归米哈游 | 新角色页面随版本上线；模块结构会变（如 `媒体` vs 无）；旧角色有编辑差异（钟离页无「武器&圣遗物推荐」） | 适合做**新角色/新武器补丁源**与人工核对（本仓库 7.3 已用 entry 13830/13836）；不适合作为批量生成主源 |
| **Yatta / Project Amber API**（`https://gi.yatta.moe/api/v2/chs/avatar/<id>`） | 实测 `10000037`（甘雨）：`id/name/element/weaponType/specialProp/region/upgrade/ascension/items/talent/constellation/…`；同站有 weapon/artifact 端点 | 社区站点，页面未发现明确数据许可条款 | 随版本更新，非官方；接口为公开 JSON | 备选交叉校验源；许可不明确，不建议直接作为分发数据来源 |
| 原始游戏数据（`GenshinData`/`AnimeGameData`，或 GO 的 `libs/gi/dm`） | 解包 Excel 化数据 | 游戏数据版权归米哈游，通常无明确再分发许可 | 随版本 | 只作生成期参考，不做运行时依赖 |

**关于「武器适配关系所需字段」**：客观数据只能给到「类型匹配（角色 `weaponType` ↔ 武器 `weaponType`）+ 副属性/被动/精炼数值」，**「适配度/推荐」不是客观数据**，需要 §2.2 的主观来源或人工录入。

**关于「圣遗物推荐主词条/副词条所需字段」**：客观层只需要一套固定的主词条枚举（沙：攻击力%/元素精通/充能效率/生命值%/防御力%；杯：各元素伤害加成/物理伤害加成/攻击力%/元素精通/生命值%/防御力%；头：暴击率/暴击伤害/攻击力%/治疗加成/元素精通/生命值%/防御力%）和副词条枚举；若将来做评分再加 `genshin-optimizer` 的 `artifact_main.json`/`artifact_sub_rolls.json` 数值表即可。

### 2.2 主观推荐（角色 → 推荐武器 / 推荐圣遗物）

| 来源 | 形态与可复用性 | 许可/稳定性 | 结论 |
|---|---|---|---|
| **游戏内「养成指南 / 提升指南」**（官方第一方） | 游戏内角色指南的「推荐圣遗物搭配方案」区：`方案一：xxx x4`，条目右侧带使用率百分比，并显示「成功挑战…祝圣秘境…获得」的获取途径；**没有公开 API**。PR #3496 已实现 OCR 读取：`core/artifact-recommendation.js` 的 `parseArtifactRecommendation()` 校验 1920×1080、标题角色名一致、只认「方案一…x4」、从「指南秘境名」反查 `artifact-set-domains.json` 并交叉校验获取途径，两帧一致才允许执行；带 `usageRate` 字段 | 官方内容；采集依赖 BGI + OCR V6 + 简体中文 + 1920×1080 默认缩放（见 PR #3496 README「使用前准备」）；易受 UI/分辨率变化影响 | **推荐的首选一手来源**，但只适合「按需读取/离线整理后写入 `builds.json`」，不适合运行时强依赖 OCR；可同时作为 HoYoWiki/社区缺失时的权威兜底 |
| **HoYoWiki 角色页「武器&圣遗物推荐」** | 抽测 14 个 entry：有该模块（八重神子 7、琴 27、甘雨 28、神里绫华 32、胡桃 34、夜兰 2252、久岐忍 2256、妮露 2812）；无该模块（钟离 46、希诺宁 6924、梦见月瑞希 7420、哥伦比娅 9121、安娜丝塔夏 13830、达妮卡 13836）。模块内容是 **HTML 富文本**（表格+`<custom-entry epid="1991" name="流浪乐章">`），含武器推荐（星级、说明、入手方式）、圣遗物推荐（主属性：时之沙/空之杯/理之冠；套装 + 说明 + 优先词条），**非结构化字段、无机器可读 schema、未见使用率数值** | 官方 wiki 内容；API 非正式公开；覆盖「老角色有、新角色普遍无」 | 可作为**人工整理 `builds.json` 的一手参考**；不建议把它当自动数据管道（解析 HTML 不稳定且条目缺失严重） |
| **BetterGI 脚本 PR #3496「角色一键养成」**（`yunxi001/bettergi-scripts-list`，分支 `codex/genshin-cultivation-planner-0.9.0`；PR 状态 open、未合并） | 关键文件：`core/artifact-recommendation.js`（读游戏内推荐）、`data/artifact-set-domains.json`（`schemaVersion:1`，`source:"genshin-db 5.2.14 domains.rewardPreview（最高难度五星掉落）"`，`sets.<套装名> = {id, domainName, supported, evidence{domainId, name, recommendedLevel}}`）、`data/rulebook.json`（`schemaVersion:2, generatedAt, source:"genshin-db"`，`costTemplates/characters/weapons`，按 id 存模板化材料）、`data/source-candidates.json`（材料来源候选，如「推荐：奔狼领采集」，不是武器/圣遗物推荐）、`THIRD_PARTY_NOTICES.md`（声明生成期使用 genshin-db，MIT 全文 + 非官方社区声明） | 可复用其**文件 schema 与生成思路**；PR 未合并，直接抄代码需保留署名 | 强烈建议参考 `artifact-set-domains.json` 与 `rulebook.json` 的 `schemaVersion/generatedAt/source` 元数据模式（与现有仓库「data/*.json note + 补丁来源」一致） |
| **miao-plugin**（`yoimiya-kokomi/miao-plugin`，MIT） | 每个角色 `resources/meta-gs/character/<角色>/artis.js`（79 个角色；导出函数基于 `weapon.name`/`artis.is('冰套4')` 调整 `particularAttr`），`resources/meta-gs/artifact/artis-mark.js` 的 `usefulAttr` 提供每角色词条权重；角色 `data.json` 有基础属性 + 天赋/材料；`calc.js`(133) 做伤害计算 | **MIT**（LICENSE，Copyright 2023 Yoimiya；README 说明 UI 与代码开放、建议备注来源）；数据含 7.3 新角色（安娜丝塔夏/达妮卡/菲林斯等） | 可复用为**圣遗物词条权重/评分规则**的参考数据集（不是武器排行，也不是官方）；`artis.js` 是逻辑代码，需要人工审计/抽取成静态权重 |
| **KQM**（`keqingmains.com`，`kqm.gg` 跳转至此） | 攻略为 WordPress HTML 长文 + 图片 infographic（如 `https://keqingmains.com/q/neuvillette-quickguide/`），无结构化 API；武器排行/词条优先级在正文/图片里 | 版权归 KQM，要求引用时链接原指南；无开源许可；页面结构随改版变化 | 只适合**人工参考与人工录入**，不要做自动抓取入库/再分发 |
| **米游社 / HoYoLAB / Prydwen / biligame wiki** | 二手攻略/排行/配队；本仓库旧库曾用它们（`local/legacy-role-library/文档/01-角色与命座/安娜丝塔夏配队.md:5-13`；`docs/USAGE.md:88` 用 biligame 做 7.3 材料补丁） | 各异，无稳定数据许可；内容主观且时效短 | 仅作**人工核对与补丁依据**，入库时标注来源 URL + 抓取日期 |

**主/客观边界结论**：
- 「角色元素/武器类型、武器类型/白值/副属性/被动/精炼、圣遗物套装效果/部位/秘境、`weaponType` 匹配规则」= **客观游戏数据**，可批量生成、可断言、可随版本 diff。
- 「某角色推荐哪把武器、哪个 4 件套/2+2、主词条怎么选、副词条优先级、使用率、毕业阈值」= **主观/经验数据**，必须带来源、日期、版本、置信度，且允许多套方案（如不同配队/玩法）。

### 2.3 BetterGI 自身能力与数据接口（一手：源码与类型声明）

| 能力/数据 | 位置与结论 |
|---|---|
| 角色元数据 `combat_avatar.json` | `BetterGenshinImpact/GameTask/AutoFight/Assets/combat_avatar.json`：130 条，字段 `alias, id, name, nameEn, weapon, burstCD, skillCD, elementalType, normalAttack, elementalSkill, skillHoldCD`；已含 `安娜丝塔夏`、`达妮卡`。`weapon` 为代码字符串（本仓库 `local/legacy-role-library/全局覆盖/官方角色补充.json:3` 佐证 12=弓、11=双手剑；其余代码需从 BGI/AvatarProfiles 再核）。适合做**中文名/别名/ID/元素/武器类型**的规范表，但没有属性/圣遗物。 |
| 物品原型表 `item.csv` | BGI 源码 `BetterGenshinImpact/GameTask/CharacterDevelopment/WeaponNameMatcher.cs` 引用 `Assets\Model\ItemV2\item.csv`，注释说明它含食物/材料/武器，武器记录 `item_class_id` 以 `weapon:` 开头、同一武器通常有 `normal/awaken` 两条按名称去重；但该文件**不在 BGI 仓库树中**（运行时资源），只能从本地 BGI 安装目录取。`CountInventoryItem` 的 `ItemIconRecognitionMode.Item` 也依赖 ItemV2 模型。 |
| 角色进度读取 `characterDevelopmentTask.GetCharacter` | BGI 源码 `BetterGenshinImpact/GameTask/CharacterDevelopment/CharacterDevelopmentTask.cs`：`CharacterDevelopmentResult` 只有 `CharacterName/ElementType/Level/LevelLimit/WeaponName/WeaponLevel/WeaponLevelLimit/AttackLevel/SkillLevel/BurstLevel(+HasBonus)`；类别只有 `Attribute/Weapon/Talent`（`CharacterDevelopmentCategory` 第 78-82 行附近），**无圣遗物字段、只读**；武器名通过 `WeaponNameMatcher` 用 `item.csv` 编辑距离纠错。JS 类型见 PR #3496 修改后的 `bettergi.d.ts` 第 213-219、779-805 行（`characterDevelopmentTask.getCharacter/getMultiCharacters`）。 |
| 背包计数 `CountInventoryItem` | 同上 `bettergi.d.ts` 第 708、811-821、834-849 行：`GridScreenName` 枚举含 `Weapons=0, Artifacts=1, CharacterDevelopmentItems=2, Materials=4, ArtifactSalvage=9, ArtifactSetFilter=10, Crafting=11, PartySetupCharacters=12`；`CountInventoryItemParam` 只接受 `itemNames` 列表并返回 `{itemName: count|undefined}`——**能数武器/圣遗物数量，但读不到词条/主属性/等级**。注意：BGI 仓库 `main` 的 `bettergi.d.ts` 尚未包含 `characterDevelopmentTask`/`CountInventoryItem` 类型（PR #3496 才补了 260 行），但运行时（USAGE 称 0.66+，本机验证 0.68）已有；做能力探测时要按运行时存在性判断。 |
| 圣遗物识别/分解/强化 | `GameTask/AutoArtifactSalvage/ArtifactStat.cs`（`Name/MainAffix/MinorAffixes[]{Type,Value,IsUnactivated}/Level`）、`ArtifactAffix.cs`（含全部词条枚举及 `GameTextKeyDic`）、`AutoArtifactSalvageConfig.cs`（JS 规则默认按 `ArtifactStat` 筛选分解，`artifactSetFilter`、`maxArtifactStar`、`maxNumToCheck`、`RecognitionFailurePolicy`）、`View/Windows/ArtifactOcrDialog.xaml.cs`；`BetterGenshinImpact/GameTask/Macro/QuickEnhanceArtifactMacro.cs`。这些是 BGI **原生任务内部能力**（自动分解、快速强化、OCR 对话框），**不是 JS 脚本可直接调用的 API**；`AutoDomainParam`/`AutoBossParam`/`AutoStygianOnslaughtParam` 只有 `autoArtifactSalvage`/`maxArtifactStar` 开关（`bettergi.d.ts:926-929` 等）。 |
| 自动换装/配装/角色-武器-圣遗物元数据 | BGI `GameTask/` 目录清单中**没有** Equip/换装/配装/圣遗物推荐相关任务；也没有角色-武器-圣遗物 关联表（`combat_avatar.json` 是唯一角色元数据，且无武器/圣遗物清单）。`普通攻击/技能/爆发` 等战斗脚本只用于 AutoFight。 |
| 结论 | **数据层自建**（客观表 + 推荐表）；**执行层复用 BGI**：`AutoDomainParam` 刷秘境（`entrance` 直接作 `DomainName`）、`GetCharacter` 读进度、`CountInventoryItem` 做持有/缺口核对；`autoArtifactSalvage` 必须默认关闭（否则会分解刷出的圣遗物）。`提升指南` 读取如要做，需自研 OCR（PR #3496 的 `guide-reader` 可参考其导航/身份定位思路）。 |

---

## 3. 底层数据设计建议

### 3.1 设计原则

1. **主客观分离**：`characters.json`/`weapons.json`/`artifacts.json` 只放可验证的游戏事实；`builds.json` 只放推荐（主观），两者可独立版本与独立更新。
2. **沿用现有命名与中文主键**：材料/角色/武器/套装均以官方简体中文全名为键（与 `planText` 输入、BGI `GetCharacter`/`item.csv`/秘境 `entrance` 一致）；补充 `id`/`nameEn`/`aliases` 解决匹配与别名问题。
3. **元数据必填**：每个文件加 `schemaVersion`、`gameVersion`、`generatedAt`、`sources[]`；每个补丁条目（像 7.3 新角色）带 `source` + `依据`（参考 `local/legacy-role-library/全局覆盖/官方角色补充.json:3` 的写法与 `boss-map.json` 的 `confidence/source`）。
4. **生成物与手工补丁分离**：自动数据由 `scripts/` 下的生成脚本按固定上游版本产出；人工补丁单独在 `src/data/_patches/*.json`（或现有 `record/*-extra.json` 模式），生成时合并并在测试中显示「补丁覆盖了哪些条目」。**不要手改压缩单行 JSON**（现有 `boss-map.json` note 已强调）。
5. **主观数据可追溯、可缺失**：没有来源就留空，不猜；展示时必须带来源与日期；多条来源可并列并标注 `confidence`。

### 3.2 目标文件结构（草案）

#### (1) `src/data/characters.json`（在现有基础上增补字段，保持向后兼容）

```jsonc
{
  "schemaVersion": 2,
  "gameVersion": "7.3",
  "generatedAt": "2026-12-30",
  "sources": [
    { "id": "genshin-db", "version": "5.2.18", "url": "https://github.com/theBowja/genshin-db", "license": "MIT", "retrievedAt": "2026-12-30" }
  ],
  "characters": {
    "甘雨": {
      "id": 10000037,
      "nameEn": "Ganyu",
      "aliases": ["椰羊", "甘雨"],
      "rarity": 5,
      "element": "冰",
      "elementType": "Cryo",
      "weaponType": "弓",
      "weaponTypeCode": "WEAPON_BOW",
      "substat": { "type": "FIGHT_PROP_CRITICAL_HURT", "text": "暴击伤害", "value": "38.4%" },  // 90 级突破加成，来自 genshin-db substrat / GO ascensionBonus
      "region": "璃月",
      "ascension": [ /* 不变 */ ],
      "ascensionStages": [ /* 不变，6 阶段 */ ],
      "talent": { "bookSeries": "…", "oneTalent": [ /* 不变 */ ], "levels": { /* 不变 */ } },
      "source": { "id": "genshin-db", "confidence": "high" }
    }
  }
}
```

> 兼容要求：现有字段名与结构不变，只加可选字段；`tests/core.test.mjs` 现有断言继续成立。`id` 建议取 genshin-db/GO 的 `id`（HoYoWiki 也可交叉核对）。

#### (2) `src/data/weapons.json`（增补武器属性/被动/精炼）

```jsonc
{
  "schemaVersion": 2,
  "gameVersion": "7.3",
  "generatedAt": "2026-12-30",
  "sources": [ { "id": "genshin-db", "version": "5.2.18", "url": "https://github.com/theBowja/genshin-db", "license": "MIT" } ],
  "weapons": {
    "阿莫斯之弓": {
      "id": 15502,
      "nameEn": "Amos' Bow",
      "aliases": ["阿莫斯", "Amos"],
      "rarity": 5,
      "type": "弓",
      "weaponTypeCode": "WEAPON_BOW",
      "baseAtk": 45.9364,                       // 1 级基础攻击力（genshin-db baseAtkValue）
      "subStat": { "type": "FIGHT_PROP_ATTACK_PERCENT", "text": "攻击力", "value": "10.8%" },
      "passive": {
        "name": "矢志不忘",
        "description": "普通攻击与重击造成的伤害提升12%；…",  // 精 1 文本（genshin-db r1.description）
        "refinements": {                         // r1~r5 结构化数值（genshin-db r1..r5.values/description；或 GO refinementBonus）
          "1": { "description": "…", "values": ["12%", "8%"] },
          "2": { "description": "…", "values": ["15%", "10%"] }
        }
      },
      "obtain": "祈愿",                          // 可选；genshin-db 未直接给时人工/HoYoWiki 补
      "ascension": [ /* 不变 */ ],
      "ascensionStages": [ /* 不变，6 阶段 */ ],
      "source": { "id": "genshin-db", "confidence": "high" }
    }
  }
}
```

> 注意：武器 `type` 是中文（与角色 `weaponType` 对齐）；`baseAtk`/`subStat.value` 是 1 级数值。若需要 90 级白值/成长曲线，再加 `lvlCurves` 或按需读 `genshin-optimizer` 的 `Weapons/.../data.json`（`lvlCurves/mainStat/subStat/refinementBonus`）。

#### (3) `src/data/artifacts.json`（新文件：套装 + 部位 + 秘境映射）

```jsonc
{
  "schemaVersion": 1,
  "gameVersion": "7.3",
  "generatedAt": "2026-12-30",
  "sources": [
    { "id": "genshin-db", "version": "5.2.18", "url": "https://github.com/theBowja/genshin-db", "license": "MIT" },
    { "id": "bgi-domains", "url": "src/data/domains.json", "note": "entrance 已按 BGI tp.json 校验" }
  ],
  "mainStatVocabulary": {
    "sands": ["攻击力%", "元素精通", "元素充能效率", "生命值%", "防御力%"],
    "goblet": ["火元素伤害加成", "水元素伤害加成", "风元素伤害加成", "雷元素伤害加成", "草元素伤害加成", "冰元素伤害加成", "岩元素伤害加成", "物理伤害加成", "攻击力%", "元素精通", "生命值%", "防御力%"],
    "circlet": ["暴击率", "暴击伤害", "攻击力%", "治疗加成", "元素精通", "生命值%", "防御力%"]
  },
  "subStatVocabulary": ["攻击力%", "攻击力", "暴击率", "暴击伤害", "元素精通", "元素充能效率", "生命值%", "生命值", "防御力%", "防御力"],
  "sets": {
    "深林的记忆": {
      "id": 15025,
      "nameEn": "Deepwood Memories",
      "aliases": ["深林套", "草套"],
      "rarities": [4, 5],
      "slots": ["flower", "plume", "sands", "goblet", "circlet"],  // 生之花/死之羽/时之沙/空之杯/理之冠
      "effects": {
        "2pc": "获得15%草元素伤害加成。",
        "4pc": "元素战技或元素爆发命中敌人后，使命中目标的草元素抗性降低30%，持续8秒。装备者处于队伍后台时，依然能触发该效果。"
      },
      "pieces": {                                   // 来自 genshin-db 的 flower/plume/sands/goblet/circlet
        "flower": { "name": "迷宫的游人", "relicType": "EQUIP_BRACER", "relicText": "生之花" },
        "plume": { "name": "翠蔓的智者", "relicType": "EQUIP_NECKLACE", "relicText": "死之羽" },
        "sands": { "name": "贤智的定期", "relicType": "EQUIP_SHOES", "relicText": "时之沙" },
        "goblet": { "name": "迷误者之灯", "relicType": "EQUIP_RING", "relicText": "空之杯" },
        "circlet": { "name": "月桂的宝冠", "relicType": "EQUIP_DRESS", "relicText": "理之冠" }
      },
      "domain": {                                   // 由 genshin-db domains.rewardPreview 反查（最高难度五星掉落）
        "name": "祝圣秘境：七识 IV",                 // 挑战名（可映射 domains.json）
        "entrance": "缘觉塔",                        // 直接作 BGI AutoDomainParam.DomainName（需在 domains.entrances 中）
        "region": "须弥"
      },
      "source": { "id": "genshin-db", "confidence": "high" }
    }
  }
}
```

> 说明：`domain.entrance` 必须落在现有 `domains.json` 的 `entrances`（38 个）里；若某些 4.x/5.x 圣遗物本在 `entrances` 缺失，需先补 `domains.json` 或标注 `domain: null`。同一秘境可能掉两套圣遗物（如 椛染之庭掉 追忆/绝缘），所以「套装→秘境」是 `sets.<套装>.domain` 的多对一映射，不需要反向唯一。**不要**把圣遗物四件套的 `domain` 与 `materials.json` 里圣遗物材料混用（`materials.json` 当前没有圣遗物条目）。

#### (4) `src/data/builds.json`（新文件：主观推荐，独立版本与来源）

```jsonc
{
  "schemaVersion": 1,
  "gameVersion": "7.3",
  "generatedAt": "2026-12-30",
  "dataKind": "subjective",
  "sources": [
    {
      "id": "in-game-guide",
      "name": "游戏内「养成指南/提升指南」推荐圣遗物搭配方案",
      "kind": "official-guide",
      "url": "game://character-guide/artifact-recommendation",
      "retrievedAt": "2026-12-30",
      "method": "BGI + OCR V6（1920×1080，简体中文）；参考 PR #3496 core/artifact-recommendation.js",
      "note": "官方第一方，带方案一/二与使用率；无公开 API"
    },
    {
      "id": "manual",
      "name": "人工整理",
      "kind": "manual",
      "note": "登记每条的参考链接与核对人"
    }
  ],
  "characters": {
    "八重神子": {
      "builds": [
        {
          "id": "off-field-dps",
          "name": "后台副C（通用）",
          "scenario": "激化/后台挂雷",
          "weapons": [
            { "name": "神乐之真意", "rank": "S", "refinement": "1", "note": "专武", "source": "in-game-guide" },
            { "name": "流浪乐章", "rank": "A", "refinement": "5", "note": "四星优选", "source": "in-game-guide" }
          ],
          "artifactSets": [
            { "pieces": 4, "sets": ["饰金之梦"], "note": "激化队首选" },
            { "pieces": 4, "sets": ["黄金剧团"], "note": "后台战技输出" },
            { "pieces": 2, "sets": ["如雷的盛怒", "角斗士的终幕礼"], "note": "2+2 过渡" }
          ],
          "mainStats": { "sands": ["攻击力%", "元素精通"], "goblet": ["雷元素伤害加成"], "circlet": ["暴击率", "暴击伤害"] },
          "subStats": ["暴击率", "暴击伤害", "元素精通", "元素充能效率"],
          "usageRate": null,             // 游戏内指南展示的使用率（若读到则填，如 "62.4%"）
          "source": {
            "id": "in-game-guide",
            "kind": "official-guide",
            "url": "…/artifact-recommendation.js 证据",
            "retrievedAt": "2026-12-30",
            "gameVersion": "7.3",
            "confidence": "medium",
            "note": "方案一为 4 件套；方案二/二件套组合另见 raw"
          },
          "verifiedBy": "人工"
        }
      ]
    }
  }
}
```

> 字段解释：
> - `weapons[].rank`：用 `S/A/B` 等相对等级即可，不要伪造数值评分；`refinement` 指推荐精炼档（1/5）。
> - `artifactSets[]` 用 `pieces: 4 | 2` + `sets[]`（2 件时为两个不同套装），校验时禁止 4 件重复、2+2 相同套装。
> - `usageRate` 是官方指南可选展示的百分比（PR #3496 的 `rate` 正则 `^\d+(?:\.\d+)?%$`），可能为空。
> - `source.kind` 枚举：`official-guide`（游戏内指南）|`official-wiki`（HoYoWiki）|`community`（miao-plugin/KQM 等）|`manual`；`confidence`：`high|medium|low`。
> - 多来源同一角色：可写多个 `builds[]` 条目或 `source` 数组；`builds` 不覆盖客观表，只引用名称。

### 3.3 来源与可信度字段规范（沿用并扩展现有约定）

| 字段 | 适用 | 取值/格式 | 参考依据 |
|---|---|---|---|
| `schemaVersion` | 每个文件 | 整数，版本升级时 +1 | PR #3496 `artifact-set-domains.json`/`rulebook.json` 已用 |
| `gameVersion` | 每个文件 | `"7.3"`；新角色可标 `"7.3-patch"` | 本仓库 `characters.json.source` 已体现 7.2 + 7.3 patch 口径 |
| `generatedAt` | 每个文件 | ISO 日期时间 | `characters.json`、PR #3496 `rulebook.json` |
| `sources[]` | 文件级 | `{id, name, kind, url, version?, license?, retrievedAt, method?, note?}` | 本仓库 `boss-map.json` 的 `source` + `confidence` 是单条字段先例 |
| `source`（条目级） | 补丁/推荐条目 | `id` 或内联 `{id, kind, url, retrievedAt, gameVersion, confidence}` | `boss-map.json` 的 `confidence/source`；`local/.../官方角色补充.json` 的 `依据` |
| `confidence` | 条目级 | `high|medium|low|user`（与 `boss-map.json` 的 `wiki|manual|low|none` 兼容） | `src/lib/store.js:102-113` 会把用户覆盖标成 `confidence:'user'` |
| `dataKind` | `builds.json` | `"subjective"`；客观表可省略或标 `"objective"` | 防止上游生成时混入主观数据 |
| `patch` | 可选 | `{ "reason": "7.3 补丁", "依据": "...", "source": "HoYoWiki entry 13830" }` | `local/legacy-role-library/全局覆盖/官方角色补充.json` |

**约束**：`builds.json` 每条 `weapons[].name` 和 `artifactSets[].sets[]` 必须能在 `weapons.json`/`artifacts.json` 找到；主词条/副词条必须在词表里；`source` 缺失的条目不允许入库（测试强制）。

### 3.4 数据生成与校验脚本思路

当前仓库没有任何 `tools/` 生成器入库，这是首先要补的。建议：

1. **生成器（Node，零依赖或用 devDependency）**：如 `scripts/build_data.mjs`（或 `tools/build-data.mjs`，与现有 note 对齐）：
   - 输入：`genshin-db@5.2.18`（`node_modules` 或指定目录，或用 `primarySource` 下载）→ 角色/武器/圣遗物/秘境；`src/data/_patches/*.json`（7.3 之类人工补丁）覆盖合并；
   - 输出：压缩单行 JSON（与现有风格一致），写入 `src/data/*.json`；同时输出 `src/data/_meta.json`（生成时间、上游版本、各表条数、补丁清单）；
   - 可选 `--check` 模式：不写文件，只对比磁盘与重新生成结果的差（CI/本地）。
2. **校验器（纯逻辑，直接 `node tests/core.test.mjs` 风格扩展）**：新增 `tests/data.test.mjs` 或在 `core.test.mjs` 增加断言：
   - 角色/武器/圣遗物/秘境基础约束：唯一键、`rarity` 范围、`weaponType` 五枚举、`slots` 五部位、`2pc/4pc` 非空、`domain.entrance ∈ domains.entrances`。
   - 引用完整性：`builds.json` → `weapons.json`/`artifacts.json`；`mainStats` 在 `mainStatVocabulary`；`2+2` 两个不同套装；`4` 只能一个套装；`refinement` 在 `1..5`。
   - 来源完整性：每个 `builds` 条目有非空 `source`（url 或 `official-guide` 且 `retrievedAt`/`gameVersion` 合法）；不允许多个 `source` 冲突时不标 `note`。
   - 名称一致性：记录/报告时用官方中文名；别名匹配只做展示/输入解析，不作为键。
   - 回归快照：记录各表条数与关键条目（如 `安娜丝塔夏`、`银昼`、`深林的记忆`）的存在性；对上游升级做「新增/删除/改动」摘要。
3. **数据更新流程（runbook）**：
   - 升级 genshin-db 版本 → 运行生成器 → 看 diff（新增角色/武器/套装、字段变化）→ 跑 `node tests/core.test.mjs` + `node tests/sim-bgi.mjs` → 手动检查差异是否合理 → 更新 `docs/USAGE.md` 的「数据与维护」段与 `CHANGELOG.md`。
   - 新版本预览不足时（如 7.3 刚上线）：按现有惯例在 `_patches/` 写补丁（`HoYoWiki entry` / `biligame` 依据），并在 `USAGE` 明示「补丁来源 + 抓取日期」；上游更新后自动失效或人工复核删除。
   - 推荐数据更新：不随游戏版本强制全量刷新；按角色改动/新角色上线时追加，明确 `retrievedAt`；不覆盖历史来源，必要时保留多方案。

### 3.5 分期实施路线（边界清晰）

| 阶段 | 范围 | 交付物 | 不做什么 |
|---|---|---|---|
| **P0 客观数据底座** | 扩展 `characters.json`（id/英文名/别名/substat）、`weapons.json`（白值/副属性/被动/精炼）、新增 `artifacts.json`（套装/部位/2&4件套/秘境映射）、生成器 + 校验测试 | 数据 + `scripts/build_data.mjs` + `tests/data.test.mjs` + `USAGE` 数据段更新 | 不改 `planner` 行为；不引入推荐；不碰运行期加载（`store.loadData` 可暂不加载新表，或只加载 `artifacts` 供未来用） |
| **P1 只读推荐与报告** | 新增 `builds.json`（先只收录账号实际使用角色/官方指南可读角色，逐条标源）；在演练报告里输出「推荐武器 / 推荐圣遗物套装 / 主词条 / 来源与日期」；`planText` 支持显式写武器名（已有）且可在用户确认后引用推荐 | 报告字段 + 校验；推荐来源标注 | 不自动替用户选武器、不自动刷圣遗物、不做评分/毕业判定；无来源的角色报告「暂无推荐」 |
| **P2 半自动执行（需显式开启）** | ① 按显式指定的武器计算材料（已有）并可填写推荐武器名；② 按用户确认的推荐套装，生成 `AutoDomainParam` 圣遗物秘境任务（`domain.entrance`），默认关闭、单次需确认；③ 明确关闭 `autoArtifactSalvage`（或在设置里作为独立高风险开关） | 执行适配 + 演练/实际输出；保留「只报告」标记 | 不自动分解/强化/锁定圣遗物；不在没有用户确认时刷圣遗物；不做「套装分」、「圣遗物词条 OCR」 |
| **P3 评分/换装（能力驱动）** | 若 BGI 后续暴露圣遗物词条列表/自动换装 API，再评估：词条权重（可参考 miao-plugin `usefulAttr`，MIT，需复核）→ 圣遗物评分/刷取停损；否则只能做「按游戏内指南 OCR 读当前推荐」的只读增强 | 评估报告 + 可选原型 | 不在 P3 之前承诺「评分/毕业/自动换装」；不把 OCR 推荐当运行时强依赖 |

---

## 4. 关键风险与待用户决策点

### 4.1 风险

| # | 风险 | 说明与依据 |
|---|---|---|
| R1 | **推荐数据来源与版权** | 游戏内指南是官方内容但无 API；HoYoWiki 模块覆盖不全且是 HTML；KQM 无再分发许可；miao-plugin 是 MIT 但只是权重逻辑；无论选哪种，入库时都要标注来源/日期，避免把攻略正文/图片整段复制。游戏数据本身版权归米哈游，MIT 只覆盖上游代码/数据整理，不等于游戏数据授权。 |
| R2 | **版本更新成本** | 当前 `characters.json`/`weapons.json` 是单行压缩且生成脚本不入库（`tools/build-maps.mjs` 缺失），每次大版本都要手工打补丁（7.3 用 biligame + HoYoWiki patch）。若没有生成器与校验，新增圣遗物/武器/角色会持续消耗人工。上游也各有滞后：genshin-db 需等 wiki/解包整理，HoYoWiki 新角色页可能缺推荐模块，GO 更新快但字段体系不同。 |
| R3 | **BGI 能力边界** | `characterDevelopmentTask.GetCharacter` 只读且无圣遗物；`CountInventoryItem` 只能计数；`ArtifactStat` 仅在 BGI 自动分解内部；无自动换装；`bettergi.d.ts` 主仓类型尚未包含这些接口（PR #3496 才补）；`AutoDomainParam.autoArtifactSalvage` 若误开会分解刷出的圣遗物；`提升指南` OCR 依赖 1920×1080 / 简体中文 / OCR V6，UI 改动即失效。 |
| R4 | **主观推荐失真/账号差异** | 不同命座、精炼、配队、角色定位需要的套装/主词条不同（如旧库 `安娜丝塔夏配队.md` 就按主C/后台分两套）；推荐只能作为「参考方案」，不能替代账号实际（武器持有、圣遗物存量、充能需求）。缺失时必须显示「暂无」，不能猜。 |
| R5 | **数据结构兼容** | 现有 `characters.json` 已被 `planner.buildTargets` 与测试依赖；新增字段需保持原字段名与 `ascensionStages` 形状不变。单行压缩文件人工合并易冲突；应通过生成器 + 补丁文件避免手改。 |
| R6 | **维护边界膨胀** | 本仓库定位是「专属材料养成」，`docs/USAGE.md:24` 已明确圣遗物/武器选型暂缓；把推荐数据/圣遗物刷取纳入后，会扩大测试面与用户预期，需要保持默认关闭与报告优先。 |

### 4.2 待用户决策（建议按优先级回答）

1. **推荐数据从哪来？**（单选/组合）
   - A. 仅用**游戏内「养成指南」OCR 离线整理**做一手来源（最权威但采集慢、依赖本机 BGI 环境）；
   - B. 以 **HoYoWiki 人工整理 + 官方指南补缺**为主（可控、无需 OCR，但覆盖不全且 HTML 难解析）；
   - C. 引入 **miao-plugin `usefulAttr`/`artis.js`** 做社区权重（MIT，但需人工审计并转换）；
   - D. **纯手填/本地 JSON**（最稳、最慢，不带外部依赖）。
2. **第一阶段推荐做到什么程度？** 只要「推荐武器/套装/主词条只读展示」，还是要能直接驱动「按推荐武器算材料 / 按套装刷秘境」？是否允许脚本在无用户确认时自动选套装？
3. **是否要做圣遗物刷取执行？** 若做，是否默认关闭 `autoArtifactSalvage`（必须）？是否允许刷取后自动分解低星（BGI 原生能力）还是完全禁用？
4. **是否要做圣遗物评分/词条判断/自动换装？** 目前 BGI 无 JS 可用的词条读取/换装 API，若确定要做，需要先接受「暂不可执行/只能等 BGI 更新」或投入自研 OCR/UI 自动化的高成本。
5. **覆盖范围**：推荐表只覆盖账号角色池（像旧库那样按号主角色池裁剪，见 `local/.../角色池调研.md`）还是全角色（128+）？只覆盖全角色会影响维护成本。
6. **数据更新责任**：是否接受「上游版本升级 + 生成器 diff + 补丁文件」的维护流程（需要补 `tools/` 脚本并每次大版本跑一次），还是没有专职维护就只保留手写小表？
7. **验收标准**：推荐数据的置信度/来源如何验收？是否要求每条推荐都注明 `url/retrievedAt/gameVersion`，且无来源条目不进入发布包？

---

## 5. 参考链接与证据索引

**本仓库（本地路径/行号）**
- `src/lib/store.js:91-126`：`loadData()` 加载的数据文件与用户覆盖逻辑
- `src/lib/planner.js:52-125`、`src/lib/planner.js:369-395`：数据使用方式与 `domainEntrance`
- `docs/USAGE.md:24,80-88,108-112`：暂缓项、数据来源/7.3 补丁、署名
- `README.md:87-91`：PR #3825 / #3496 来源
- `local/legacy-role-library/文档/06-角色养成/需求文档.md:47-48,69-82,198`：暂缓项与 PR 对比结论
- `local/legacy-role-library/文档/01-角色与命座/命座调研.md:3-4`：HoYoWiki API URL 与使用方式
- `local/legacy-role-library/全局覆盖/官方角色补充.json:3`：7.3 角色 HoYoWiki entry 依据
- `local/legacy-role-library/文档/01-角色与命座/安娜丝塔夏配队.md:5-13,112-115`：二手攻略来源与手写装备提示
- `src/data/characters.json:1`、`src/data/weapons.json:1`、`src/data/materials.json:1`、`src/data/domains.json:1`、`src/data/boss-map.json:1-266`、`src/data/monster-map.json:1`、`src/data/crafting-recipes.json:1`

**上游/官方来源（调研当日抓取）**
- genshin-db：https://github.com/theBowja/genshin-db （MIT；`package.json` 5.2.18，2026-12-23；readme「Updated to version 7.3」；数据样例 `src/data/ChineseSimplified/artifacts/deepwoodmemories.json`、`weapons/amosbow.json`、`characters/ganyu.json`、`domains/domainofblessingautumnhunti.json`）
- genshin-optimizer：https://github.com/frzyc/genshin-optimizer （MIT；`libs/gi/stats/Data/Artifacts/*`、`Characters/*/data.json`、`Weapons/*/*/data.json`；仓库 pushed 2026-12-28；含 `Anastasya`/`Danica`/`SilverLight`）
- HoYoWiki API：`https://sg-wiki-api.hoyolab.com/hoyowiki/wapi/entry_page?entry_page_id=<ID>&lang=zh-cn`（例：8、27、28、32、34、46、2252、2256、2812、6924、7420、9121、13830、13836）
- Yatta / Project Amber：`https://gi.yatta.moe/api/v2/chs/avatar/10000037`（实测字段，许可不明确）
- BetterGI 源码：https://github.com/babalae/better-genshin-impact
  - `BetterGenshinImpact/GameTask/AutoFight/Assets/combat_avatar.json`
  - `BetterGenshinImpact/GameTask/CharacterDevelopment/CharacterDevelopmentTask.cs`、`WeaponNameMatcher.cs`
  - `BetterGenshinImpact/GameTask/AutoArtifactSalvage/ArtifactAffix.cs`、`ArtifactStat.cs`、`AutoArtifactSalvageConfig.cs`
  - `BetterGenshinImpact/View/Windows/ArtifactOcrDialog.xaml.cs`、`BetterGenshinImpact/GameTask/Macro/QuickEnhanceArtifactMacro.cs`
- bettergi-scripts-list：https://github.com/babalae/bettergi-scripts-list
  - PR #3496（open，未合并，分支 `yunxi001:codex/genshin-cultivation-planner-0.9.0`）：`repo/js/GenshinCultivationPlanner/core/artifact-recommendation.js`、`data/artifact-set-domains.json`、`data/rulebook.json`、`data/source-candidates.json`、`README.md`、`THIRD_PARTY_NOTICES.md`；`bettergi.d.ts` 中 `characterDevelopmentTask`（213-219）、`CountInventoryItemParam`/`GridScreenName`（708、811-849）
  - `bettergi.d.ts`（main）
- miao-plugin：https://github.com/yoimiya-kokomi/miao-plugin （MIT；`resources/meta-gs/character/<角色>/artis.js`、`resources/meta-gs/artifact/artis-mark.js`、`resources/meta-gs/character/<角色>/data.json`）
- KQM：https://keqingmains.com/q/neuvillette-quickguide/（HTML 攻略示例，无结构化 API）
