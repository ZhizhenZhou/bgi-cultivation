// lib/executor.js —— 执行器：秘境 / 首领 / 采集 / 打怪
import { info, warn, err, isCancellationError, isCancelled, startPickupLoop } from './env.js';
import { countItems } from './inventory.js';
import { routesForMaterial, pickRunnable, indexRoutes, markRouteFailure, markDone, classifyRouteOutcome, releaseZeroGrowthDone, chooseRoutesByParty } from './routes.js';
import { listJsonRecursive, findAutoPathingRoot, saveRouteShard, saveAllRouteShards, listAutoPathingJson, readAutoPathingText } from './store.js';
import { domainResinFields, leylineResinFields } from './resin.js';

/** 兼容 camelCase / PascalCase 两种属性写法 */
function setProp(obj, name, value) {
  const cands = [name, name[0].toUpperCase() + name.slice(1)];
  for (const k of cands) {
    try { obj[k] = value; return true; } catch { /* next */ }
  }
  try { obj[name] = value; return true; } catch { return false; }
}

/**
 * 跑一条地图追踪路线。
 * 关键：pathingScript.runFile 是相对「脚本目录」读文件，跑 AutoPathing 里的路径必须用 runFileFromUser，
 * 否则 C# 内部吞掉"文件不存在"的异常直接返回 → 看起来成功、实际什么都没跑。
 */
async function runPath(relPath) {
  if (typeof pathingScript.runFileFromUser === 'function') return await pathingScript.runFileFromUser(relPath);
  return await pathingScript.runFile(relPath);
}

const routeJsonCache = new Map();
/** 读路线 json（缓存），给 CD 指纹用；读失败返回 null，退化成路径 key */
function loadRouteJson(p) {
  if (routeJsonCache.has(p)) return routeJsonCache.get(p);
  let o = null;
  // 必须走 pathingScript 的 AutoPathing 读取接口；用 file.readTextSync 会被限制在脚本目录并打 ReadTextSync 异常日志
  try { const t = readAutoPathingText(p); if (t) o = JSON.parse(t); } catch { o = null; }
  routeJsonCache.set(p, o);
  return o;
}

/** 读取当前队伍角色名（BGI 全局 getAvatars）；识别失败/为空返回 null */
function readPartyNames() {
  try {
    if (typeof getAvatars === 'function') {
      const arr = getAvatars();
      if (arr && arr.length) {
        const names = Array.from(arr).map((x) => String((x && x.name) || x || '').trim()).filter(Boolean);
        if (names.length) return names;
      }
    }
  } catch (e) { /* fallthrough */ }
  try {
    if (typeof genshin !== 'undefined' && genshin && typeof genshin.getAvatars === 'function') {
      const arr = genshin.getAvatars();
      if (arr && arr.length) {
        const names = Array.from(arr).map((x) => String((x && x.name) || x || '').trim()).filter(Boolean);
        if (names.length) return names;
      }
    }
  } catch (e) { /* ignore */ }
  return null;
}

function makeParam(Ctor, fields) {
  const p = new Ctor();
  for (const [k, v] of Object.entries(fields)) setProp(p, k, v);
  return p;
}

/** 战斗策略：留空 = 沿用 BGI 自己的策略；否则显式传策略引用（如 全角色场景通用.json）
 *  必须把带扩展名的显式路径写入 CombatStrategyPath；BGI 0.68 按未带扩展名的策略名解析时会拼成 .txt。
 *  这里不做依赖 strategyFile 的强制预检（该宿主 API 在 0.68 的 JS 环境里探测不可靠）。 */
export function applyStrategy(param, cfg) {
  const name = (cfg.strategyName || '').trim();
  if (!name) return false;
  const ref = String(cfg.strategyRef || name).trim() || name;

  // 1) 直接写 BGI 官方 JS 兼容属性 CombatStrategyPath（仅当属性已存在时写，避免误建 expando）
  for (const key of ['combatStrategyPath', 'CombatStrategyPath']) {
    try {
      const cur = param[key];
      if (cur === undefined || cur === null) continue;
      param[key] = ref;
      return true;
    } catch { /* next */ }
  }
  // 2) 退回 BGI 兼容方法（传完整 .json 引用）
  for (const fn of ['setCombatStrategyPath', 'SetCombatStrategyPath']) {
    try {
      if (typeof param[fn] === 'function') { param[fn](ref); return true; }
    } catch { /* next */ }
  }
  // 3) 最后退回 strategyName（仅当没有 CombatStrategyPath 属性的老环境）
  setProp(param, 'strategyName', name);
  return true;
}

/** 秘境：返回 BGI 的奖励识别字典（材料名 → 数量） */
export async function runDomain(task, cfg) {
  info(`▶ 秘境「${task.domain}」×${task.runs} 次（约 ${task.resin} 体力）  需求：${task.materials.map((m) => `${m.name}×${m.need}`).join('、')}`);
  if (cfg.dryRun) return { dryRun: true };
  if (!task.domain) { err('秘境名为空，跳过（材料→秘境映射缺失）'); return { skipped: true }; }

  const fields = {
    domainName: task.domain,
    domainRoundNum: task.runs,
    rewardRecognitionEnabled: true,
    // 树脂：默认「自动」（BGI 先浓缩后原粹，见底即停），只有要用须臾/脆弱才指定优先级
    ...domainResinFields(task.runs, cfg),
  };
  if (task.sundaySelectedValue !== undefined && task.sundaySelectedValue !== null && task.sundaySelectedValue !== '') {
    fields.sundaySelectedValue = Number(task.sundaySelectedValue) || task.sundaySelectedValue;
  }
  if (cfg.partyName) fields.partyName = cfg.partyName;

  try {
    const param = makeParam(AutoDomainParam, fields);
    applyStrategy(param, cfg);
    const rewards = await dispatcher.runAutoDomainTask(param);
    const rewardText = rewards && typeof rewards === 'object' && Object.keys(rewards).length
      ? JSON.stringify(rewards)
      : 'BGI 接口未返回明细（奖励识别结果见 BGI 主日志「本轮奖励识别结果」）';
    info(`✔ 秘境完成，奖励：${rewardText}`);
    return { rewards };
  } catch (e) {
    err(`秘境执行失败：${e?.message || e}`);
    return { error: String(e?.message || e) };
  }
}

/** 首领：需要 boss-map.json 里的高置信映射 */
export async function runBoss(task, cfg) {
  const entry = cfg.bossMap?.[task.bossMaterial];
  const bossName = entry?.boss;
  const trusted = !!bossName && ['high', 'wiki', 'user', 'learned'].includes(entry.confidence || 'high');
  if (!trusted) {
    const hint = entry?.realBoss
      ? `真实首领是「${entry.realBoss}」，但 ${entry.reason || 'BGI 自动首领不支持它'}，需手动刷取`
      : '缺少可信的首领映射，可在设置里补「素材=首领」，或改 data/_manual-maps.json 后重跑 tools/build-maps.mjs';
    warn(`⏭ 首领素材「${task.bossMaterial}」跳过：${hint}`);
    return { skipped: true, reason: 'no-boss-mapping' };
  }
  info(`▶ 首领「${bossName}」×${task.runs} 次（约 ${task.resin} 体力）  素材：${task.bossMaterial}`);
  if (cfg.dryRun) return { dryRun: true };

  const fields = {
    bossName,
    specifyRunCount: true,
    runCount: task.runs,
    useFragileResin: !!cfg.allowFragileResin,
    rewardRecognitionEnabled: true,
    timeout: cfg.bossTimeoutSec || 240,
  };
  if (cfg.bossPartyName) fields.teamName = cfg.bossPartyName;
  try {
    const param = makeParam(AutoBossParam, fields);
    applyStrategy(param, cfg);
    const rewards = await dispatcher.runAutoBossTask(param);
    const rewardText = rewards && typeof rewards === 'object' && Object.keys(rewards).length
      ? JSON.stringify(rewards)
      : 'BGI 接口未返回明细（奖励识别结果见 BGI 主日志「本轮奖励识别结果」）';
    info(`✔ 首领完成，奖励：${rewardText}`);
    return { rewards };
  } catch (e) {
    const msg = String(e?.message || e);
    if (/暂不支持首领/.test(msg)) {
      warn(`⏭ 首领「${bossName}」被当前 BetterGI 拒绝：${msg}；已自动跳过（不算失败；本次运行后续轮次不再重试，升级 BetterGI 后下次运行自动恢复）`);
      return { skipped: true, reason: 'bgi-unsupported-boss', bossName, message: msg };
    }
    err(`首领执行失败：${msg}`);
    return { error: msg };
  }
}

/** 切队伍：采集队 / 打怪队分开配置，切换前先看记录里是不是已经在目标队伍 */
export async function ensureParty(name, cfg, state, label = '') {
  const team = (name || '').trim();
  if (!team) return { switched: false, reason: 'no-team' };
  if (!cfg.forceSwitchTeam && state && state.lastParty === team) {
    info(`   ${label}队伍已是「${team}」，跳过切换`);
    return { switched: false, reason: 'already' };
  }
  if (cfg.dryRun) { info(`   【演练】会切到${label}队伍「${team}」`); return { switched: false, reason: 'dry-run' }; }
  try {
    const ok = await genshin.switchParty(team);
    if (ok && state) state.lastParty = team;
    if (ok) info(`   ↔ 已切换到${label}队伍「${team}」`);
    else warn(`   ⚠ 切换到${label}队伍「${team}」失败：队伍名对吗？（BGI 队伍界面里的自定义队伍名）`);
    return { switched: !!ok };
  } catch (e) {
    warn(`   ⚠ 切队伍异常：${e?.message || e}`);
    return { switched: false, error: String(e?.message || e) };
  }
}

/** 打怪映射自学习：跑某敌人目录前后对比背包，涨了的材料就是它掉的 */
export async function calibrateEnemies(cfg, state, maxDirs = 3) {
  const names = cfg.data.monsterMaterials || [];
  if (!names.length) return { done: 0, remaining: 0 };
  let index;
  try { index = getRouteIndex().index; } catch (e) { err(`校准失败，路线索引不可用：${e?.message || e}`); return { done: 0, remaining: 0 }; }

  if (cfg.dryRun) {
    const todo = [...index.enemies.keys()].filter((e) => !(state.calibrated && state.calibrated[e]));
    info(`【演练】可校准的敌人目录 ${todo.length} 个，本轮会校准 ${Math.min(maxDirs, todo.length)} 个：${todo.slice(0, maxDirs).join('、')}`);
    return { done: 0, remaining: todo.length, dryRun: true };
  }

  state.calibrated = state.calibrated || {};
  state.learned = state.learned || {};
  const todo = [...index.enemies.keys()].filter((e) => !state.calibrated[e]);
  let done = 0;
  for (const enemy of todo.slice(0, maxDirs)) {
    const paths = index.enemies.get(enemy) || [];
    if (!paths.length) { state.calibrated[enemy] = Date.now(); continue; }
    const pick = pickRunnable(paths, state.routes, loadRouteJson, cfg.cdMonsterHours, 2);
    if (!pick.picked.length) { warn(`校准「${enemy}」：路线都在 CD 内，跳过`); continue; }

    try { await ensureParty(cfg.fightTeam, cfg, state, '打怪'); } catch { /* 切队失败不阻塞校准 */ }
    const before = (await countItems(names)).counts;
    let okRoutes = 0;
    for (const p of pick.picked) {
      try {
        await runPath(p.path);
        state.routes[p.key] = { at: Date.now(), path: p.path, enemy };
        okRoutes++;
      } catch (e) { warn(`校准路线失败：${e?.message || e}`); }
    }
    if (!okRoutes) {
      warn(`校准「${enemy}」全部路线都失败/卡住，本次不标记已校准（下次再试）`);
      continue;
    }
    const after = (await countItems(names)).counts;
    const gained = {};
    for (const n of names) {
      const d = (after[n] || 0) - (before[n] || 0);
      if (d > 0) gained[n] = d;
    }
    const keys = Object.keys(gained);
    if (keys.length) {
      for (const m of keys) {
        const prev = state.learned[m];
        const sameEnemy = prev && prev.enemy === enemy;
        const hits = sameEnemy ? (prev.hits || 1) + 1 : 1;
        state.learned[m] = { enemy, hits, at: Date.now(), lastGain: gained[m] };
        // 保守：要么本来没映射，要么同一条映射被实测确认过 2 次，才真正覆盖
        const cur = cfg.data.monsterMap[m];
        if (!cur || !cur.enemy || hits >= 2 || cur.confidence === 'none') {
          cfg.data.monsterMap[m] = { enemy, confidence: 'learned', hits };
        }
      }
      info(`🧪 校准「${enemy}」→ 实测获得：${keys.map((m) => `${m}×${gained[m]}`).join('、')}`);
    } else {
      warn(`🧪 校准「${enemy}」前后背包没变化（没打怪/没拾取/或掉落已被过滤），本目录标记已校准`);
    }
    state.calibrated[enemy] = Date.now();
    saveAllRouteShards(state.routes);   // 校准跑过的路线也立刻分片落盘
    done++;
  }
  return { done, remaining: todo.length - done };
}

let routeIndexCache = null;
let routeRootUsed = null;
const fightPointCache = new Map();

/** 路线里有没有 action=fight 的点（战斗由 BGI 原生执行，本脚本只做判断提示） */
export function routeHasFightPoint(p) {
  if (fightPointCache.has(p)) return fightPointCache.get(p);
  let has = false;
  try {
    const o = JSON.parse(file.readTextSync(p));
    const pos = o.positions || o.Positions || [];
    has = pos.some((x) => String(x.action || x.Action || '').toLowerCase().includes('fight'));
  } catch { has = false; }
  fightPointCache.set(p, has);
  return has;
}

export function getRouteIndex() {
  if (routeIndexCache) return { index: routeIndexCache, root: routeRootUsed };
  const root = findAutoPathingRoot();
  if (!root) throw new Error('找不到地图追踪目录，请先在 BGI 里订阅「地图追踪」任务');
  const files = root === '(pathingScript)' ? listAutoPathingJson() : listJsonRecursive(root);
  info(`扫描地图追踪路线 ${files.length} 个 json`);
  routeIndexCache = indexRoutes(files, { excludeKeywords: ['锄地', '整活', '测试'] });
  routeRootUsed = root;
  return { index: routeIndexCache, root };
}

/** 地脉花：藏金之花=摩拉，启示之花=经验书 */
export async function runLeyLine(leyType, runs, cfg) {
  info(`▶ 地脉花「${leyType}」×${runs} 次（约 ${runs * 20} 体力）`);
  if (cfg.dryRun) return { dryRun: true };
  const fields = {
    leyLineOutcropType: leyType,
    ...leylineResinFields(runs, cfg),
    timeout: cfg.bossTimeoutSec || 120,
  };
  if (cfg.leyLineCountry) fields.country = cfg.leyLineCountry;
  if (cfg.leyLineTeam) fields.team = cfg.leyLineTeam;
  try {
    const param = makeParam(AutoLeyLineOutcropParam, fields);
    await dispatcher.runAutoLeyLineOutcropTask(param);
    info(`✔ 地脉花「${leyType}」完成 ${runs} 次`);
    return { ok: true };
  } catch (e) {
    err(`地脉花执行失败：${e?.message || e}`);
    return { error: String(e?.message || e) };
  }
}

/** 采集 / 打怪：跑地图追踪路线 */
export async function runRouteTask(task, cfg, state) {
  const label = task.type === 'gather' ? '采集' : '打怪';
  let routes;
  try { routes = getRouteIndex().index; } catch (e) { err(`路线索引失败：${e?.message || e}`); return { skipped: true }; }

  const m = cfg.data.materials[task.material] || {};
  const hit = routesForMaterial(routes, task.material, m, cfg.data.monsterMap);
  if (!hit.matched) {
    warn(`⏭ ${label}「${task.material}」×${task.need}：${hit.reason || '无可用路线'}`);
    return { skipped: true, reason: hit.reason };
  }

  // 先切到对应队伍，再按实际队伍成员自动决定是否用纳西妲采集路线
  await ensureParty(task.type === 'gather' ? cfg.gatherTeam : cfg.fightTeam, cfg, state, label);

  // 纳西妲路线分类：路径含「有草神」或 action 里带 nahida_collect
  const isNahidaRoute = (p) => {
    if (/有草神|草神|纳西妲|nahida/i.test(p)) return true;
    const o = loadRouteJson(p) || {};
    const pos = o.positions || o.Positions || [];
    return pos.some((x) => String(x.action || x.Action || '').includes('nahida_collect'));
  };
  const allPaths = hit.paths;
  const nahidaPaths = allPaths.filter(isNahidaRoute);
  const plainPaths = allPaths.filter((p) => !isNahidaRoute(p));
  const partyNames = readPartyNames();
  const choice = chooseRoutesByParty({ nahidaPaths, plainPaths, partyNames });
  const usePaths = choice.usePaths;
  info(`   路线分类：纳西妲 ${nahidaPaths.length} 条 / 普通 ${plainPaths.length} 条 → 本轮用 ${usePaths.length} 条`
    + `（当前队伍：${choice.partyKnown ? (choice.hasNahida ? '检测到纳西妲' : '未检测到纳西妲') : '识别失败'}；${choice.note}）`);
  if (!usePaths.length) {
    warn(`⏭ ${label}「${task.material}」没有符合当前队伍的路线，跳过（${choice.note}）`);
    return { skipped: true, reason: 'no-route-for-party' };
  }
  const cdHours = task.type === 'gather' ? cfg.cdSpecialtyHours : cfg.cdMonsterHours;
  if (hit.confidence === 'med' || hit.confidence === 'low') {
    warn(`   注意：${task.material} → 敌人「${hit.enemy}」的映射未完全证实，若跑完数量没涨请修正 data/monster-map.json`);
  }
  const { picked, deferred, remaining, pickedYield, totalYield, stuckSkipped } =
    pickRunnable(usePaths, state.routes, loadRouteJson, cdHours, cfg.routeLimit, Date.now(), {
      byYield: task.type === 'gather',
      skipStuckDays: cfg.skipStuckDays ?? 1,
    });
  info(`▶ ${label}「${task.material}」需 ${task.need}：命中 ${hit.paths.length} 条路线，本轮可跑 ${picked.length} 条`
    + (deferred.length ? `（${deferred.length} 条在 CD 内）` : '') + (remaining ? `，还有 ${remaining} 条下轮` : '')
    + (stuckSkipped.length ? `，跳过 ${stuckSkipped.length} 条最近卡住过的` : '')
    + '；战斗/队伍/策略全部由 BGI 自带（地图追踪里的 fight 点 + 自动战斗配置）');
  if (stuckSkipped.length) {
    const names = stuckSkipped.slice(0, 3).map((x) => x.path.split('/').pop()).join('、');
    warn(`   卡死黑名单：${names}${stuckSkipped.length > 3 ? ` 等 ${stuckSkipped.length} 条` : ''}（${cfg.skipStuckDays ?? 1} 天后再试；想立刻重试就删 record/cd/ 下对应材料 json 里的该条记录，或直接删那个 json）`);
  }
  if (task.type === 'gather' && (pickedYield || totalYield)) {
    info(`   产量估算：本轮约 ${pickedYield} 个，订阅路线全部可采约 ${totalYield} 个，目标还差 ${task.need} 个`
      + (totalYield && totalYield < task.need ? `（一轮跑不满，预计需 ${Math.ceil(task.need / totalYield)} 轮，注意 ${cdHours}h 刷新 CD）` : ''));
  }
  if (task.type === 'fight') {
    const learned = state.learned && state.learned[task.material];
    const perPass = learned && learned.lastGain ? learned.lastGain : null;
    info(`   路线存量：该敌人共 ${hit.paths.length} 条路线`
      + (perPass ? `，实测上一趟约 ${perPass} 个 → 目标 ${task.need} 个约需 ${Math.ceil(task.need / perPass)} 趟` : '，还没实测过产量（打开「打怪映射自学习」跑一次就会记录）'));
    if (hit.paths.length <= 2) warn(`   ⚠「${hit.enemy}」只有 ${hit.paths.length} 条路线，一轮大概率打不满，需要多轮或自己补路线`);
  }
  // 战斗由 BGI 地图追踪自行处理（遇敌即战），不再据此告警
  if (cfg.dryRun) {
    for (const p of picked.slice(0, 5)) info(`   · ${p.path}`);
    return { dryRun: true, picked: picked.length };
  }

  // 采集与打怪用两套队伍：批次开始前先切好
  // 路线若用「纳西妲采集(nahida_collect)」就不需要按 F；只有纯手动拾取路线才开 F 循环
  const needF = !!cfg.fallbackPickup && picked.length > 0 && !picked.some((it) => { const o = loadRouteJson(it.path) || {}; return (o.positions || o.Positions || []).some((x) => String(x.action || x.Action || "").includes("nahida_collect")); });
  // 我们自己的 F 循环只是兜底：BGI 自带的自动拾取会区分「聊天气泡」并跳过 NPC，
  // 而裸的 F 模板匹配分不出来，所以这里必须带上「只认这些材料名」的白名单。
  const wanted = [task.material].filter(Boolean);
  try {
    const mm = cfg.monsterMap || {};
    for (const [name, e] of Object.entries(mm)) {
      if (e && e.enemy && hit.enemy && e.enemy === hit.enemy) wanted.push(name);
    }
  } catch (e) { /* 映射拿不到就只认单体材料 */ }
  const picker = needF
    ? startPickupLoop({ intervalMs: 1200, wanted: [...new Set(wanted)] })
    : { stop: async () => {}, stats: null };
  if (needF) {
    const names = [...new Set(wanted)];
    info(`   已开启智能拾取（兜底）：F 旁文字是「${names.slice(0, 4).join('/')}${names.length > 4 ? '…' : ''}」才按，NPC 对话不按`);
  }

  let ok = 0, failed = 0, stuckMarked = 0;
  const stuckMs = (cfg.routeStuckTimeoutMin || 20) * 60 * 1000;
  const costs = [];
  // 撞墙检测（事后判据）：整批跑完这个材料一点没涨 → 说明那条路线白跑了，多半卡在墙上
  let matBefore = null;
  try { matBefore = (await countItems([task.material])).counts[task.material]; } catch { matBefore = null; }
  for (const item of picked) {
    const t0 = Date.now();
    try {
      info(`   → 路跑：${item.path.split('/').pop()}`);
      // BGI 真正返回的是 bool（整条路线是否完整执行）；d.ts 写的是 void，旧版确实返回 undefined。
      // 只把明确的 false 当作「没跑完整」，避免老版本被误判。
      const routeOk = await runPath(item.path);
      const costMs = Date.now() - t0;
      if (isCancelled()) {
        warn('   检测到 BGI 已停止，本批中止（取消不拉黑路线、不写 CD）');
        break;
      }
      const verdict = classifyRouteOutcome({ routeOk, costMs, stuckMs, skipStuckDays: cfg.skipStuckDays ?? 1 });
      if (verdict.status === 'ok' || verdict.status === 'slow') {
        // 慢但完整跑完：只告警，不拉黑；照常记完成 CD
        if (verdict.note) warn(`   ${verdict.note}`);
        costs.push({ item, costMs });
        markDone(state.routes, item.key, item.path, costMs, { material: task.material });
        ok++;
        saveRouteShard(state.routes, item.key, item.path);   // 分片落盘：崩溃最多丢这一片
        continue;
      }
      if (verdict.status === 'partial') {
        // 明确未跑完：首次只记录，连续第 2 次才拉黑
        const fr = markRouteFailure(state.routes, item.key, item.path, costMs, { blacklistFrom: 2 });
        failed++;
        if (fr.blacklisted) {
          stuckMarked++;
          warn(`   路线失败（连续第 ${fr.failCount} 次，已加入卡死黑名单，${cfg.skipStuckDays ?? 1} 天内跳过）：${verdict.note}`);
        } else {
          warn(`   路线未完整执行（第 ${fr.failCount} 次，暂不拉黑；连续第 2 次才拉黑）：BGI 返回 false`);
        }
        saveRouteShard(state.routes, item.key, item.path);
        continue;
      }
      // aborted（<3 秒返回）：疑似取消/BGI 内部异常，仅中止本批，不拉黑
      if (verdict.failed) failed++;
      if (verdict.note) warn(`   ${verdict.note}`);
      if (verdict.abortBatch) break;
    } catch (e) {
      if (isCancellationError(e) || isCancelled()) {
        warn('   检测到 BGI 停止请求：本批中止（取消不拉黑路线、不写 CD）');
        break;
      }
      const emsg = String(e?.message || e);
      if (/战斗脚本|策略|AutoFightParam/.test(emsg)) {
        // 战斗策略配置错误不是路线卡死/撞墙，不能把正常路线拉黑
        failed++;
        warn(`   战斗配置失败（不拉黑路线，本批中止）：${emsg}`);
        break;
      }
      const fr = markRouteFailure(state.routes, item.key, item.path, Date.now() - t0, { blacklistFrom: 2 });
      failed++;
      if (fr.blacklisted) {
        stuckMarked++;
        warn(`   路线异常（连续第 ${fr.failCount} 次，已加入卡死黑名单，${cfg.skipStuckDays ?? 1} 天内跳过）：${emsg}`);
      } else {
        warn(`   路线执行异常（第 ${fr.failCount} 次，暂不拉黑；连续第 2 次才拉黑）：${emsg}`);
      }
      saveRouteShard(state.routes, item.key, item.path);
    }
  }
  try { await picker.stop(); } catch (e) { /* noop */ }
  if (picker.stats && picker.stats.pressed + picker.stats.skippedDialogue + picker.stats.skippedNotWanted > 0) {
    const s = picker.stats;
    info(`   拾取统计：按键 ${s.pressed} 次，跳过交互 ${s.skippedDialogue} 次、非目标 ${s.skippedNotWanted} 次、读不到文字 ${s.skippedNoText} 次`);
  }
  if (stuckMarked) warn(`   本轮有 ${stuckMarked} 条路线被拉黑；如果拉黑太多，检查游戏分辨率/弹窗/队伍`);

  // 撞墙/空跑检测：跑完了但目标材料一个没涨 → 把最耗时那条拉黑，下一轮换别的路线
  if (matBefore !== null && ok > 0 && costs.length) {
    let matAfter = null;
    try { matAfter = (await countItems([task.material])).counts[task.material]; } catch { matAfter = null; }
    const batchMs = costs.reduce((s, c) => s + c.costMs, 0);
    // 只有「跑了很久（>3分钟）还一点没涨」才告警，避免误伤（拾取过滤/材料已够/已采集等）
    if (matAfter !== null && matAfter <= matBefore && costs.length >= 2 && batchMs > 180000) {
      // 0 增长不能说明路线本身坏了（可能已采集/队伍/自动拾取/读数问题）：本批不拉黑任何路线，释放全部完成 CD 便于重试
      const cleared = releaseZeroGrowthDone(state.routes, costs.map((c) => c.item.key), null);
      for (const k of new Set(costs.map((c) => c.item.key))) {
        const c = costs.find((x) => x.item.key === k);
        if (c) saveRouteShard(state.routes, c.item.key, c.item.path);
      }
      warn(`   跑了 ${ok} 条路线但「${task.material}」${matBefore}→${matAfter} 完全没涨：本次不拉黑路线，已释放 ${cleared} 条路线的完成 CD`
        + `（下轮可重试；反复 0 增长请检查采集队伍/自动拾取/是否已采集/路线是否匹配）`);
    } else if (matAfter !== null) {
      info(`   本批实测产出：${task.material} ${matBefore} → ${matAfter}`);
    }
  }
  return { ok, failed, stuckMarked, deferred: deferred.length, remaining, stuckSkipped: stuckSkipped.length };
}
