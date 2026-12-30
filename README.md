# bgi-cultivation

- 下载最新安装包：[Releases](https://github.com/ZhizhenZhou/bgi-cultivation/releases/latest)

[BetterGI](https://github.com/babalae/better-genshin-impact) JS 脚本「专属材料养成」：自动读取角色当前进度 → 计算专属材料缺口（含 3:1 合成抵扣）→ 自动刷秘境 / 首领 / 已订阅地图追踪路线。

> 当前版本：**v1.4.0**。
>
> 详细使用说明见 [`docs/USAGE.md`](docs/USAGE.md)。

## 仓库结构

```text
.
├── src/                    # BetterGI 脚本源文件（部署到 User/JsScript/专属材料养成/）
│   ├── manifest.json
│   ├── main.js
│   ├── settings.json       # 旧版 BGI 静态配置（回退用）
│   ├── settings/index.html # HTML 配置页（需包含该功能的 BGI 构建；当前官方 0.69.0 未包含）
│   ├── lib/
│   ├── data/
│   └── record/             # 额外映射模板（不含运行期 state/CD/日志）
├── strategies/
│   ├── default.json        # → User/AutoFight/全角色场景通用.json
│   └── map-tracking.json   # → User/AutoFight/全角色场景通用-地图追踪.json
├── scripts/
│   ├── build_release.py        # 生成 dist/bgi-cultivation-v<version>.zip
│   ├── build_objective_data.py # P0 客观数据生成（genshin-db 5.2.18）
│   ├── serve_selector.py       # 本地启动配装选择器（每次刷新读取最新数据）
│   ├── build_builds.py         # 旧版配装推荐生成脚本
│   ├── builds_manual.json      # 人工整理配装（缺官方 Wiki 模块的角色）
│   └── deploy.py               # 部署到 BetterGI/User
├── prototype/
│   └── selector-prototype.html # 本地配装选择器（开发用，读取 src/data；BGI 配置页在 src/settings/）
├── tests/
│   ├── core.test.mjs       # 纯逻辑离线单测
│   └── sim-bgi.mjs         # 模拟 BGI 0.68 宿主的完整流程测试
├── docs/
│   ├── USAGE.md
│   └── research/           # 调研记录与数据来源说明
├── CHANGELOG.md
└── .gitignore
```

> `strategies/` 使用英文文件名；部署/打包时会映射为 BGI 要求的 `User/AutoFight/全角色场景通用.json` 与 `全角色场景通用-地图追踪.json`，脚本里的策略名无需改动。

## 快速安装

从 **[Releases](https://github.com/ZhizhenZhou/bgi-cultivation/releases/latest)** 下载最新 `bgi-cultivation-v<version>.zip`，解压到 `BetterGI\User\`：

- `User\JsScript\专属材料养成\`：脚本本体
- `User\AutoFight\全角色场景通用.json`：秘境/首领用 JSON 战斗策略
- `User\AutoFight\全角色场景通用-地图追踪.json`：地图追踪路线战斗策略

或克隆仓库后部署：

```bash
python3 scripts/deploy.py
python3 scripts/deploy.py --deploy-dir "X:/BetterGI/User/JsScript"
```

## 使用要点

1. BGI 调度器添加「专属材料养成」。
2. 右键脚本选择「修改JS脚本自定义配置」：
   - **包含 HTML 设置页功能的 BGI 构建**：会直接打开配装选择器网页；选好角色/等级天赋/武器后会自动保存，关闭窗口（或点「保存并关闭」）即可在 BGI 直接运行。圣遗物选择仅记录，不会自动刷取。
   - **当前官方 0.69.0 正式版及旧版**：官方 0.69.0 的可执行文件尚未编入 HTML 设置页功能（源码里有、正式包未含），会回退到静态表单。静态表单已内置「快速配装选择」：按元素分组勾选角色，设置统一的等级/天赋/武器处理方式（当前佩戴/不计算/指定武器），脚本会自动生成计划；手写 `planText` 可补充或覆盖同名角色。
   - 也可用本地选择器 `prototype/selector-prototype.html`（或 `python3 scripts/serve_selector.py`）查看推荐武器/圣遗物完整属性并复制生成的 `planText` 粘贴到静态表单。圣遗物选择仅记录，不参与自动刷取。
   - 静态表单与快速配装都留空时不会跑任何角色。手写格式如下：

```text
# 示例：支持多角色，一行写一个；改成自己的角色/当前进度，不需要哪行就删掉
安娜丝塔夏 70/70>90 1/1/1>9/9/9 银昼 20/20>90
达妮卡 60/60>90 1/1/1>9/9/9
凯亚 80 1/8/8
```

3. 配置组「地图追踪行走配置 → 战斗配置 → 选择战斗策略」选 **`全角色场景通用-地图追踪`**。
4. 采集/打怪路线需先在 BGI 订阅地图追踪；脚本不联网下载路线。
5. 运行模式默认「执行」；只想看计划/预检不刷取时选「开发/调试模式（演练）」。

### 范围

- **管**：天赋书/武器突破秘境材料、首领突破素材、区域特产、怪物掉落（秘境/首领/已订阅路线）
- **只算缺口/报告**：元素晶石、周本材料
- **不管**：摩拉、经验书、智识之冕、自动点击升级/突破/天赋（BGI 当前只读）
- **只读展示（P1）**：演练报告按角色输出推荐武器、圣遗物套装、主词条与来源；不自动选武器、不刷圣遗物、不评分/换装
- **BGI 配置页**：`settings_html` 指向 `settings/index.html`，选择器输出 `planText`（支持 `武器=当前 / 武器=不计算`）并保留其他运行选项；未包含 HTML 设置页功能的 BGI（含官方 0.69.0 正式版）自动使用静态 `settings.json` 表单
- 默认只用原粹/浓缩树脂；脆弱/须臾需在设置里显式开启

## 开发与测试

要求：Node.js 18+、Python 3.8+（仅脚本打包/部署/测试用，运行 BGI 脚本不需要 Python/Node）。

```bash
node tests/core.test.mjs
node tests/sim-bgi.mjs
python3 scripts/build_release.py
```

## 来源与署名

- 骨架参考 [BetterGI 脚本仓库 PR #3825「角色自动养成」](https://github.com/babalae/bettergi-scripts-list/pull/3825)（[aipaixiatian](https://github.com/aipaixiatian/Automatic-Character-Growth)）
- 自动读进度参考 [PR #3496「角色一键养成」](https://github.com/babalae/bettergi-scripts-list/pull/3496)（[yunxi](https://github.com/yunxi001/GenshinCultivationPlanner)）
- BetterGI 本体：[babalae/better-genshin-impact](https://github.com/babalae/better-genshin-impact)；脚本仓库：[babalae/bettergi-scripts-list](https://github.com/babalae/bettergi-scripts-list)
