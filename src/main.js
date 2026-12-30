// 专属材料养成 —— 主流程
// 输入：角色 + 目标（等级/天赋）[+ 指定武器 + 目标等级]
// 自动读当前进度 → 汇总专属材料需求 → 扣背包库存/3:1 合成 → 缺口 → 演练计划 →（授权后）自动刷取
//
// 骨架来源：BetterGI 脚本仓库未合并 PR #3825「角色自动养成」(aipaixiatian, v1.0.5)
// 自动读进度参考：#3496「角色一键养成」(yunxi) core/character-profile.js
import {
  parsePlanText, buildQuickPlanLines, expandCraftingNames, buildTargets, computeShortfall, buildTasks,
  summarize, parseMappingText, suggestName, manualProgressFromPlan, formatBuildLines,
} from './lib/planner.js';
import { readCharacterProfile, readProgressMap } from './lib/progress.js';
import { countItems } from './lib/inventory.js';
import { loadData, loadState, saveState, loadRouteShards, saveAllRouteShards } from './lib/store.js';
import {
  info, warn, err, notify, flush, bootMetrics, checkVersion, isCancelled, isCancellationError, enableRuntimeAssist,
} from './lib/env.js';
import { runDomain, runBoss, runRouteTask, calibrateEnemies, getRouteIndex } from './lib/executor.js';
import { routesForMaterial } from './lib/routes.js';
import { describeResinPolicy } from './lib/resin.js';
import { resolveStrategy, extractAutoFightRoot, toAbsoluteStrategyRef, toRelativeAutoFightPath } from './lib/strategy.js';

const TAG = '[专属养成]';

function setting(name, def) {
  try {
    const v = settings[name];
    if (v === undefined || v === null || v === '') return def;
    return v;
  } catch { return def; }
}
function intSetting(name, def) {
  const v = parseInt(String(setting(name, def)), 10);
  return Number.isFinite(v) ? v : def;
}
function yesSetting(name, def = true) {
  const v = setting(name, def ? '是' : '否');
  return v === '是' || v === 'true' || v === true || v === '1';
}
function listSetting(name) {
  try {
    const v = settings[name];
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v.map((x) => String(x));
    return Array.from(v).map((x) => String(x));
  } catch { return []; }
}
function quickPlanConfig() {
  const fields = ['quickCharPyro', 'quickCharHydro', 'quickCharAnemo', 'quickCharElectro', 'quickCharDendro', 'quickCharCryo', 'quickCharGeo', 'quickCharOther'];
  const characters = [];
  for (const f of fields) {
    for (const name of listSetting(f)) {
      if (name && !characters.includes(name)) characters.push(name);
    }
  }
  return {
    characters,
    level: intSetting('quickLevel', 90),
    talents: [
      intSetting('quickTalentNormal', 9),
      intSetting('quickTalentSkill', 9),
      intSetting('quickTalentBurst', 9),
    ],
    weaponMode: String(setting('quickWeaponMode', '当前佩戴武器') || '当前佩戴武器'),
    weaponName: String(setting('quickWeaponName', '') || ''),
    weaponLevel: intSetting('quickWeaponLevel', 90),
  };
}

function manuallyStopped(flag) {
  if (flag) return true;
  try { return isCancelled(); } catch { return false; }
}

/** 非手动停止结束时回七天神像：使用 BGI 宿主能力（不存在时仅告警，不影响结束通知） */
async function returnToStatue() {
  try {
    if (typeof genshin === 'undefined' || !genshin) {
      warn(`${TAG} 当前环境没有 genshin 宿主，跳过返回七天神像`);
      return false;
    }
    const lower = typeof genshin.tpToStatueOfTheSeven === 'function';
    const upper = !lower && typeof genshin.TpToStatueOfTheSeven === 'function';
    if (!lower && !upper) {
      warn(`${TAG} 当前 BetterGI 不支持 tpToStatueOfTheSeven，跳过返回七天神像`);
      return false;
    }
    info(`${TAG} 运行结束（非手动停止），按 BGI 传送配置返回七天神像…`);
    // 直接作为宿主对象方法调用，保持 this=genshin（且不用 Function.prototype.call）
    if (lower) await genshin.tpToStatueOfTheSeven();
    else await genshin.TpToStatueOfTheSeven();
    info(`${TAG} 已返回七天神像 ✅`);
    return true;
  } catch (e) {
    warn(`${TAG} 返回七天神像失败（不影响已完成结果）：${e?.message || e}`);
    return false;
  }
}

/** 直接调用 strategyFile 宿主方法：ClearScript 的宿主方法不要用 .call，且异常不能当成“文件不存在” */
function probeStrategyFile(candidate) {
  try {
    if (typeof strategyFile === 'undefined' || !strategyFile) return null;
  } catch { return null; }

  let sawBoolean = false;
  for (const m of ['isFile', 'IsFile', 'isExists', 'IsExists']) {
    try {
      const fn = strategyFile[m];
      if (typeof fn !== 'function') continue;
      const r = strategyFile[m](candidate); // 直接调用，保持 this = strategyFile
      if (r === true) return true;
      if (r === false) sawBoolean = true;
    } catch { /* 该宿主方法不可用/调用失败，试下一个或退回目录枚举 */ }
  }

  // 兜底：readPathSync('./') 列出 AutoFight 根目录文件（BGI 官方脚本也这样用）
  try {
    const list = strategyFile.readPathSync ? strategyFile.readPathSync('./') : null;
    if (list) {
      const target = String(candidate).replace(/\\/g, '/');
      const arr = Array.from(list).map((x) => String(x).replace(/\\/g, '/'));
      return arr.some((p) => p === target || p.endsWith('/' + target));
    }
  } catch { /* noop */ }

  return sawBoolean ? false : null;
}

/** 从 BGI 宿主取 User\AutoFight 的绝对路径（AutoBossParam 等默认参数路径由 Global.Absolute 生成） */
function autoFightAbsDir() {
  const ctors = [];
  try { if (typeof AutoBossParam !== 'undefined') ctors.push(AutoBossParam); } catch { /* noop */ }
  try { if (typeof AutoFightParam !== 'undefined') ctors.push(AutoFightParam); } catch { /* noop */ }
  try { if (typeof AutoDomainParam !== 'undefined') ctors.push(AutoDomainParam); } catch { /* noop */ }
  for (const Ctor of ctors) {
    if (typeof Ctor !== 'function') continue;
    try {
      const obj = new Ctor();
      const raw = obj.CombatStrategyPath ?? obj.combatStrategyPath ?? obj.StrategyPath ?? obj.strategyPath ?? '';
      const root = extractAutoFightRoot(raw);
      if (/^[a-zA-Z]:[\\/]/.test(root) || /^\\\\/.test(root)) return root;
    } catch { /* 尝试下一个构造器 */ }
  }
  return '';
}

/** 检查 User\AutoFight 里是否有该策略文件；拿不准时返回 null（未知，按可用处理） */
function hostStrategyExists(name) {
  try {
    if (typeof strategyFile === 'undefined' || !strategyFile) return null;
    const cands = /\.(json|txt)$/i.test(name) ? [name] : [name + '.json', name + '.txt', name];
    let sawUnknown = false;
    for (const c of cands) {
      // strategyFile 只接受相对 User\AutoFight 的路径；绝对路径会被 LimitedFile 判越界返回 false
      const rel = toRelativeAutoFightPath(c);
      const r = probeStrategyFile(rel);
      if (r === true) return true;
      if (r === null) sawUnknown = true;
    }
    return sawUnknown ? null : false;
  } catch { return null; }
}

/** 给 BGI 的显式策略引用：默认我们的 .json；自定义策略按探测优先 .json 再 .txt。
 *  必须补全为 User\AutoFight 下的绝对路径（BGI 0.68 AutoBossTask.Validate() 直接 File.Exists，
 *  传相对文件名会按进程工作目录解析而报“当前选择的自动战斗策略文件不存在”）。 */
function hostStrategyRef(name) {
  if (!name) return '';
  let ref;
  if (/\.(json|txt)$/i.test(name)) ref = name;
  else if (name === '全角色场景通用') ref = name + '.json';
  else {
    ref = name;
    try {
      if (typeof strategyFile !== 'undefined' && strategyFile) {
        if (probeStrategyFile(name + '.json') === true) ref = name + '.json';
        else if (probeStrategyFile(name + '.txt') === true) ref = name + '.txt';
      }
    } catch { /* noop */ }
  }
  return toAbsoluteStrategyRef(ref, autoFightAbsDir());
}

function readConfig() {
  // 默认正常执行；只有选「开发/调试模式（演练）」或旧值含「演练」时才只读演练
  const runMode = String(setting('runMode', '执行') || '执行');
  const dryRun = /调试|演练/.test(runMode);
  // 养成目标只认配置框 planText：框里是什么就执行什么，不再读取 record/plan.txt 或任何隐藏默认角色
  const planText = String(setting('planText', '') || '');
  const strat = resolveStrategy(setting('combatStrategyName', ''), hostStrategyExists, hostStrategyRef);
  return {
    strategyName: strat.name,
    strategyRef: strat.ref || strat.name,
    unsupportedBossNames: [],
    strategyMissing: strat.missing || '',
    strategyWarning: strat.warning || '',
    dryRun,
    planText,
    resinBudget: Math.max(0, intSetting('resinBudget', 200)),
    allowFragileResin: yesSetting('allowFragileResin', false),
    useTransientResin: yesSetting('useTransientResin', false),
    gatherEnabled: yesSetting('gatherEnabled', true),
    fightEnabled: yesSetting('fightEnabled', true),
    partyName: String(setting('partyName', '') || '').trim(),
    bossPartyName: String(setting('bossPartyName', '') || '').trim(),
    gatherTeam: String(setting('gatherTeam', '') || '').trim(),
    fightTeam: String(setting('fightTeam', '') || '').trim(),
    forceSwitchTeam: yesSetting('forceSwitchTeam', false),
    autoSkipPopup: yesSetting('autoSkipPopup', true),
    routeLimit: Math.max(1, intSetting('routeLimit', 8)),
    bossTimeoutSec: Math.max(60, intSetting('bossTimeoutSec', 240)),
    routeStuckTimeoutMin: Math.max(1, intSetting('routeStuckTimeoutMin', 20)),
    skipStuckDays: Math.max(0, intSetting('skipStuckDays', 1)),
    maxConsecutiveFailures: Math.max(1, intSetting('maxConsecutiveFailures', 3)),
    maxRounds: Math.min(10, Math.max(1, intSetting('maxRounds', 3))),
    returnToStatueOnFinish: yesSetting('returnToStatueOnFinish', true),
    cdSpecialtyHours: intSetting('cdSpecialtyHours', 48),
    cdMonsterHours: intSetting('cdMonsterHours', 12),
    calibrateDirs: Math.max(0, Math.min(20, intSetting('calibrateDirs', 0))),
    fallbackPickup: false,
  };
}

/** 读背包数量（含合成链）；未知（-2）返回 null，不当作 0。
 * 不手动指定页签：交给 BGI 按物品元数据自动分页，避免把怪物掉落/区域特产
 * 误送到 Materials 页导致整组读不到（BGI 自动页签与 executor 的单材料计数一致）。 */
async function snapshot(names) {
  const merged = {};
  const unknown = [];
  if (names.length) {
    const r = await countItems(names);
    Object.assign(merged, r.counts);
    unknown.push(...r.unknown);
    info(`${TAG} 背包统计（自动页签）：${names.length - r.unknown.length}/${names.length} 项`);
  }
  info(`${TAG} 背包统计完成：有效 ${names.length - unknown.length}/${names.length}`
    + (unknown.length ? `，未识别 ${unknown.length} 项（本轮视为「未知」，不参与刷取）` : ''));
  if (unknown.length) warn(`${TAG} 未识别（不参与刷取、不重试）：${unknown.join('、')}`);
  return { counts: merged, unknown };
}

/** 自动读单个角色进度：偶发 OCR/列表失败重试 2 次；头像库未收录（Sequence contains...）不重试 */
async function readOneWithRetry(name) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await readCharacterProfile(name);
    } catch (e) {
      lastErr = e;
      if (isCancellationError(e)) throw e;
      const msg = String(e?.message || e);
      if (/Sequence contains no matching element/i.test(msg)) break; // 头像库缺角色，重试无意义
      if (attempt < 3) {
        warn(`${TAG} 读取「${name}」失败（${msg}），2 秒后重试（${attempt}/2）`);
        try { await sleep(2000); } catch { /* noop */ }
      }
    }
  }
  throw lastErr;
}

function formatPlanLine(p, prof) {
  const lv = `${prof.level}/${prof.levelLimit}→${p.level}`;
  const cur = prof.talents ? `${prof.talents.normal}/${prof.talents.skill}/${prof.talents.burst}` : '?/?/?';
  const tal = `${cur}→${p.talents.join('/')}`;
  let wp = '';
  if (p.weapon) {
    const wname = p.weapon.current ? (prof.weapon && prof.weapon.name) : p.weapon.name;
    const label = wname || '当前武器';
    const known = prof.weapon && prof.weapon.name === wname;
    const curW = known ? `${prof.weapon.level}/${prof.weapon.levelLimit}` : '1/20(非佩戴)';
    wp = ` +${label}${p.weapon.current ? '(当前)' : ''} ${curW}→${p.weapon.level}`;
  }
  return `${p.character} Lv${lv} 天赋${tal}${wp}`;
}

(async function main() {
  const startedAt = Date.now();
  let triggersAdded = [];
  let cfg = null;
  let allowReturnStatue = false;
  let manualStop = false;
  try {
    bootMetrics();
    cfg = readConfig();
    if (cfg.strategyWarning) {
      warn(`${TAG} ${cfg.strategyWarning}`);
      notify(`⚠ ${cfg.strategyWarning}`);
    }
    const data = loadData();
    cfg.data = data;
    cfg.bossMap = data.bossMap;
    data.monsterMaterials = Object.entries(data.materials).filter(([, v]) => v.kind === 'monster').map(([k]) => k);

    const ver = checkVersion(0, 66);
    info(`${TAG} BetterGI 版本：${ver.version}${ver.reason ? '（' + ver.reason + '）' : ''}`);
    if (!ver.ok) { notify(`❌ ${ver.reason}`, { immediate: true }); return; }

    // 设置里的补映射
    const monsterExtra = parseMappingText(setting('monsterMapExtraText', ''));
    const bossExtra = parseMappingText(setting('bossMapExtraText', ''));
    let appliedExtra = 0;
    for (const [m, enemy] of Object.entries(monsterExtra.map)) {
      if (data.materials[m]) { data.monsterMap[m] = { enemy, confidence: 'user' }; appliedExtra++; }
      else warn(`${TAG} 补映射里的材料「${m}」不在材料表里，已忽略`);
    }
    for (const [m, boss] of Object.entries(bossExtra.map)) {
      data.bossMap[m] = { boss, confidence: 'user' };
      appliedExtra++;
    }
    if (appliedExtra) info(`${TAG} 已应用设置里的补映射 ${appliedExtra} 条`);

    info(`${TAG} 战斗交给 BGI：秘境/首领用内置自动秘境/自动首领，采集/打怪用已订阅地图追踪；`
      + `秘境队伍${cfg.partyName ? `「${cfg.partyName}」` : '沿用 BGI'}、首领队伍${cfg.bossPartyName ? `「${cfg.bossPartyName}」` : '沿用 BGI'}、`
      + `采集队伍${cfg.gatherTeam ? `「${cfg.gatherTeam}」` : '不切'}、打怪队伍${cfg.fightTeam ? `「${cfg.fightTeam}」` : '不切'}、`
      + `策略${cfg.strategyName ? `「${cfg.strategyName}」（秘境/首领显式指定）` : '沿用 BGI'}；`
      + `打怪/采集路线战斗由 BGI 地图追踪执行，策略看 BGI 配置组「地图追踪行走配置 → 战斗配置 → 选择战斗策略」`
      + (cfg.strategyMissing ? '（设置里的策略文件缺失，已退回沿用 BGI）' : ''));

    // 解析目标计划：快速勾选角色自动生成 + 手写 planText（同名角色手写优先）
    const quickBuilt = buildQuickPlanLines(quickPlanConfig(), data);
    for (const w of quickBuilt.warnings) warn(`${TAG} ${w}`);
    const quickParsed = parsePlanText(quickBuilt.text);
    const manualParsed = parsePlanText(cfg.planText);
    const parsed = {
      plan: [],
      errors: [
        ...quickParsed.errors.map((e) => `快速配装：${e}`),
        ...manualParsed.errors,
      ],
    };
    for (const e of parsed.errors) err(`${TAG} 计划格式错误：${e}`);
    if (parsed.errors.length) {
      notify(`❌ 养成计划有格式错误：\n${parsed.errors.slice(0, 3).join('\n')}`, { immediate: true });
      return;
    }
    const mergedPlan = new Map();
    for (const p of quickParsed.plan) mergedPlan.set(p.character, p);
    for (const p of manualParsed.plan) mergedPlan.set(p.character, p);
    parsed.plan = Array.from(mergedPlan.values());
    if (!parsed.plan.length) {
      notify(`❌ 没有养成计划：在上方「快速配装」勾选角色，或在「养成目标 planText」框里填写「角色 目标等级 天赋a/b/c [武器名 目标等级]」（留空不会跑任何默认角色）`, { immediate: true });
      return;
    }
    const unknownChars = parsed.plan.filter((p) => !data.characters[p.character]);
    if (unknownChars.length) {
      const lines = unknownChars.map((p) => {
        const s = suggestName(p.character, Object.keys(data.characters));
        return `「${p.character}」${s.length ? ' → 是不是：' + s.join(' / ') : ''}`;
      });
      notify(`❌ 认不出这些角色：\n${lines.join('\n')}\n请写全名`, { immediate: true });
      return;
    }
    const badWeapon = parsed.plan.filter((p) => p.weapon && !p.weapon.current && !data.weapons[p.weapon.name]);
    if (badWeapon.length) {
      const lines = badWeapon.map((p) => {
        const s = suggestName(p.weapon.name, Object.keys(data.weapons));
        return `「${p.weapon.name}」${s.length ? ' → 是不是：' + s.join(' / ') : ''}`;
      });
      notify(`❌ 认不出这些武器：\n${lines.join('\n')}\n写全名；不算武器就把武器名去掉`, { immediate: true });
      return;
    }

    // 自动读当前进度（任一失败即中止，不猜、不退回手填）
    const names = [...new Set(parsed.plan.map((p) => p.character))];
    info(`${TAG} 自动读取角色进度（属性/武器/天赋）：${names.join('、')}…`);
    const progressByName = {};
    const seenNames = new Set();
    for (const item of parsed.plan) {
      if (seenNames.has(item.character)) continue;
      seenNames.add(item.character);
      try {
        progressByName[item.character] = await readOneWithRetry(item.character);
      } catch (e) {
        if (isCancellationError(e)) throw e;
        const fb = manualProgressFromPlan(item);
        if (fb) {
          warn(`${TAG} 自动读取「${item.character}」失败（${e?.message || e}）；使用计划里手填的当前进度：`
            + `Lv${fb.level}/${fb.levelLimit} 天赋 ${fb.talents.normal}/${fb.talents.skill}/${fb.talents.burst}（${fb.weapon ? `武器 ${fb.weapon.name} ${fb.weapon.level}/${fb.weapon.levelLimit}` : '武器按默认 1/20'}）`);
          progressByName[item.character] = fb;
        } else {
          err(`${TAG} 读取进度失败：${e?.message || e}`);
          notify(`❌ ${e?.message || e}\n`
            + `若 BGI 头像识别库尚未收录该角色（BGI 0.68 未收录 7.3 的安娜丝塔夏/达妮卡），可升级 BGI，或在计划里显式写当前进度：\n`
            + `  角色名 当前等级/当前上限>目标等级 当前天赋三项>目标天赋三项 [武器名 目标等级]\n`
            + `  例：安娜丝塔夏 60/60>90 1/1/1>9/9/9 银昼 90`, { immediate: true });
          return;
        }
      }
    }
    for (const [n, p] of Object.entries(progressByName)) {
      info(`${TAG} 进度「${n}」：Lv${p.level}/${p.levelLimit} 天赋 ${p.talents.normal}/${p.talents.skill}/${p.talents.burst}`
        + (p.weapon ? `  佩戴武器：${p.weapon.name} Lv${p.weapon.level}/${p.weapon.levelLimit}` : '  （未读到佩戴武器）')
        + (p.source === 'manual' ? '  【计划手填回退】' : ''));
    }
    info(`${TAG} 计划：${parsed.plan.map((p) => formatPlanLine(p, progressByName[p.character])).join(' | ')}`);
    // 正常执行模式下：配置/读进度都成功后，此后任何非手动停止的结束都在 finally 统一回七天神像
    allowReturnStatue = !cfg.dryRun;

    // 汇总目标（只含专属材料）
    const built = buildTargets(data, parsed.plan, progressByName);
    for (const w of built.warnings) warn(`${TAG} ${w}`);
    const targetNames = Object.keys(built.targets);
    if (!targetNames.length) {
      info(`${TAG} 目标已达成或没有需要获取的专属材料，无需刷取 🎉`);
      notify(`✅ 没有需要刷取的专属材料（${parsed.plan.map((p) => p.character).join('、')}）`);
      return;
    }
    info(`${TAG} 专属材料需求 ${targetNames.length} 种，共 ${Object.values(built.targets).reduce((a, b) => a + b, 0)} 个：`
      + targetNames.map((n) => `${n}×${built.targets[n]}`).join('、'));

    // 背包统计（目标 + 合成链上的低/高阶，供 3:1 折算用）
    const scanNames = expandCraftingNames(targetNames, data);
    const startSnap = await snapshot(scanNames);
    if (scanNames.length && Object.keys(startSnap.counts).length && startSnap.unknown.length === scanNames.length) {
      err(`${TAG} 背包统计全部失败（截图器/识别异常），直接停止`);
      notify('❌ 背包统计全部失败，已停止（检查 BGI 是否被取消/游戏窗口是否丢失）', { immediate: true });
      return;
    }

    const { shortfall, satisfied, unknown } = computeShortfall(data, built.targets, startSnap.counts);
    info(`${TAG} 已满足 ${Object.keys(satisfied).length} 种，缺口 ${Object.keys(shortfall).length} 种，未知 ${unknown.length} 种`);
    if (!Object.keys(shortfall).length) {
      if (unknown.length) {
        warn(`${TAG} 有 ${unknown.length} 种材料背包未识别（${unknown.slice(0, 6).join('、')}${unknown.length > 6 ? '…' : ''}），无法确认是否已满足，未执行刷取`);
        notify(`⚠ 有 ${unknown.length} 种材料未识别，无法确认目标是否达成；请重跑或手动确认`, { immediate: true });
        return;
      }
      info(`${TAG} 所有专属材料已满足 🎉`);
      notify(`✅ 养成目标已全部满足：${parsed.plan.map((p) => p.character).join('、')}`);
      return;
    }

    const planOpts = {
      resinBudget: cfg.resinBudget,
      gatherEnabled: cfg.gatherEnabled,
      fightEnabled: cfg.fightEnabled,
      today: new Date(),
      bossMap: data.bossMap,
      unsupportedBossNames: cfg.unsupportedBossNames,
    };
    const { tasks, skipped, resinPlanned } = buildTasks({ ...data, bossMap: data.bossMap }, shortfall, planOpts);

    // 开发/调试模式：只打印计划（含路线可用性预检，不执行刷取）
    if (cfg.dryRun) {
      const reportSkipped = [...skipped];
      const reportTasks = tasks.filter((t) => t.type !== 'gather' && t.type !== 'fight');
      const routeTasks = tasks.filter((t) => t.type === 'gather' || t.type === 'fight');
      if (routeTasks.length) {
        let index = null;
        try { index = getRouteIndex().index; } catch (e) {
          warn(`${TAG} 地图追踪路线预检跳过：${e?.message || e}`);
        }
        for (const t of routeTasks) {
          if (!index) {
            reportSkipped.push({ material: t.material, need: t.need, reason: '找不到已订阅的地图追踪路线（执行时会跳过）' });
            continue;
          }
          const hit = routesForMaterial(index, t.material, data.materials[t.material], data.monsterMap);
          if (hit.matched) {
            reportTasks.push(t);
          } else {
            warn(`${TAG} 「${t.material}」无可用路线：${hit.reason || '未匹配到已订阅路线'}`);
            reportSkipped.push({ material: t.material, need: t.need, reason: `${hit.reason || '未匹配到已订阅路线'}（执行时会跳过）` });
          }
        }
      }
      info(`${TAG} 【开发/调试模式】计划如下（只读预检，不会刷取/消耗体力）：`);
      if (unknown.length) info(`${TAG}   未知（识别失败，已跳过）：${unknown.join('、')}`);
      for (const line of summarize({ targets: built.targets, shortfall, tasks: reportTasks, skipped: reportSkipped, unknown }).split('\n')) info(`${TAG}   ${line}`);
      if (reportTasks.some((t) => t.type === 'domain')) info(`${TAG}   秘境队伍：${cfg.partyName || '沿用 BGI 配置'}`);
      if (reportTasks.some((t) => t.type === 'boss')) info(`${TAG}   首领队伍：${cfg.bossPartyName || '沿用 BGI 配置'}`);
      if (reportTasks.some((t) => t.type === 'gather')) info(`${TAG}   采集队伍：${cfg.gatherTeam || '不切队'}（执行时会先切过去）`);
      if (reportTasks.some((t) => t.type === 'fight')) info(`${TAG}   打怪队伍：${cfg.fightTeam || '不切队'}（执行时会先切过去）`);
      info(`${TAG}   树脂策略：${describeResinPolicy(cfg)}；预分配约 ${resinPlanned} 体力（上限 ${cfg.resinBudget}）`);
      info(`${TAG}   角色配装推荐（只读，不自动换装/不自动选武器）：`);
      for (const line of formatBuildLines(parsed.plan.map((p) => p.character), data)) {
        info(`${TAG}     ${line}`);
      }
      notify(`🧪 开发/调试模式完成：缺口 ${Object.keys(shortfall).length} 种，预计 ${resinPlanned} 体力。改成「执行」即可真跑。`);
      return;
    }

    if (!tasks.length) {
      warn(`${TAG} 没有可自动执行的获取任务；跳过原因：${skipped.map((s) => `${s.material}:${s.reason}`).join('；') || '无'}`);
      notify(`⚠ 没有可自动执行的任务（元素晶石/周本等需手动）`, { immediate: true });
      return;
    }

    // 执行模式：装配 BGI 触发器（用户在脚本期间被停用的自动拾取/跳过要自己加回来）
    const wantPick = cfg.gatherEnabled || cfg.fightEnabled;
    if (wantPick || cfg.autoSkipPopup) {
      const tr = enableRuntimeAssist({ autoPick: wantPick, autoSkip: !!cfg.autoSkipPopup });
      triggersAdded = tr.added;
      if (tr.added.includes('AutoSkip')) info(`${TAG} 已开启 BGI 自动跳过（弹窗/对话）`);
      if (tr.added.includes('AutoPick')) info(`${TAG} 已开启 BGI 自动拾取`);
      for (const f of tr.failed || []) warn(`${TAG} 开启 ${f.name} 失败：${f.reason}`);
    }

    const state = loadState();
    const shards = loadRouteShards();
    if (shards.shards === 0 && state.routes && Object.keys(state.routes).length) saveAllRouteShards(state.routes);
    state.routes = shards.routes;
    if (state.running && state.running.at) {
      warn(`${TAG} 上次运行没有正常结束（第 ${state.running.round} 轮、任务 ${state.running.taskIndex}/${state.running.totalTasks}）；已完成路线的 CD 已落盘，不会重复跑`);
      state.running = null;
    }

    let round = 0;
    let lastShortfallCount = Number.MAX_SAFE_INTEGER;
    let currentSnap = startSnap;
    const executionLog = [];
    let completedOk = false;
    let stoppedByCancel = false;
    let anyExecuted = false;

    while (round < cfg.maxRounds) {
      if (isCancelled()) { warn(`${TAG} 检测到 BGI 已停止，结束运行`); stoppedByCancel = true; break; }
      round++;
      info(`\n${TAG} ===== 第 ${round} 轮 =====`);
      if (round > 1) {
        try { await sleep(3000); } catch {}
        currentSnap = await snapshot(scanNames);
      }
      if (isCancelled()) { warn(`${TAG} 检测到 BGI 已停止，结束本轮`); stoppedByCancel = true; break; }
      if (scanNames.length && Object.keys(currentSnap.counts).length === scanNames.length && currentSnap.unknown.length === scanNames.length) {
        warn(`${TAG} 本轮背包统计全部失败/未识别（${currentSnap.unknown.length}/${scanNames.length}），不判断完成、不再刷取`);
        notify(`⚠ 背包统计全部失败/未识别，已停止（不会误报完成）`, { immediate: true });
        break;
      }
      const sfRes = computeShortfall(data, built.targets, currentSnap.counts);
      const roundShortfall = sfRes.shortfall;
      const roundUnknown = sfRes.unknown;
      const shortfallCount = Object.keys(roundShortfall).length;
      if (roundUnknown.length) warn(`${TAG} 未识别材料不参与本轮刷取：${roundUnknown.join('、')}`);
      if (!shortfallCount) {
        if (roundUnknown.length) {
          warn(`${TAG} 已知材料无缺口，但仍有 ${roundUnknown.length} 种未识别，无法确认目标达成；停止且不报完成`);
          notify(`⚠ 有 ${roundUnknown.length} 种材料未识别，无法确认是否完成`, { immediate: true });
          break;
        }
        info(`${TAG} 所有专属材料已满足 🎉`);
        completedOk = true;
        notify(`✅ 养成目标已完成：${parsed.plan.map((p) => p.character).join('、')}`);
        break;
      }
      const roundPlan = buildTasks({ ...data, bossMap: data.bossMap }, roundShortfall, { ...planOpts, today: new Date() });
      if (!roundPlan.tasks.length) {
        warn(`${TAG} 本轮没有可执行任务；跳过原因：${roundPlan.skipped.map((s) => `${s.material}:${s.reason}`).join('；') || '无'}`);
        break;
      }

      // 打怪映射自学习（默认关闭）
      if (cfg.calibrateDirs > 0) {
        try {
          const cal = await calibrateEnemies(cfg, state, cfg.calibrateDirs);
          if (cal.done) info(`${TAG} 本轮校准了 ${cal.done} 个敌人目录`);
        } catch (e) { warn(`${TAG} 校准异常（不影响主流程）：${e?.message || e}`); }
        saveState(state);
      }

      let executed = 0;
      let consecutiveFailures = 0;
      let stopped = false;
      for (let ti = 0; ti < roundPlan.tasks.length; ti++) {
        const task = roundPlan.tasks[ti];
        if (isCancelled()) { warn(`${TAG} 检测到 BGI 已停止，退出任务队列`); stopped = true; break; }

        state.running = {
          at: Date.now(), round, taskIndex: ti + 1, totalTasks: roundPlan.tasks.length,
          taskType: task.type, material: task.material || task.domain || task.bossMaterial || '',
        };
        saveState(state);

        let r = null;
        try {
          if (task.type === 'domain') {
            r = await runDomain(task, cfg);
            executionLog.push({ round, task: 'domain', domain: task.domain, r });
          } else if (task.type === 'boss') {
            if (cfg.unsupportedBossNames.includes(task.bossName)) {
              warn(`${TAG} 首领「${task.bossName}」已在本次运行的跳过名单（BGI 不支持），跳过`);
              r = { skipped: true, reason: 'bgi-unsupported-boss', bossName: task.bossName };
            } else {
              r = await runBoss(task, cfg);
            }
            executionLog.push({ round, task: 'boss', mat: task.bossMaterial, r });
          } else if (task.type === 'gather' || task.type === 'fight') {
            r = await runRouteTask(task, cfg, state);
            executionLog.push({ round, task: task.type, mat: task.material, r });
          }
          if (r && r.reason === 'bgi-unsupported-boss' && r.bossName) {
            if (!cfg.unsupportedBossNames.includes(r.bossName)) cfg.unsupportedBossNames.push(r.bossName);
            info(`${TAG} 已将「${r.bossName}」加入本次运行的首领跳过名单；升级 BetterGI 后下次运行会自动再次尝试`);
          }
          if (r && !r.skipped && !r.error) { executed++; anyExecuted = true; }
        } catch (e) {
          if (isCancellationError(e)) { warn(`${TAG} 任务被停止：${e?.message || e}`); stopped = true; break; }
          err(`${TAG} 任务异常：${e?.message || e}`);
          r = { error: String(e?.message || e) };
        }

        const failed = !!(r && (r.error || (r.failed > 0 && !r.ok)));
        consecutiveFailures = failed ? consecutiveFailures + 1 : 0;
        if (consecutiveFailures >= cfg.maxConsecutiveFailures) {
          err(`${TAG} 连续 ${consecutiveFailures} 个任务失败/卡住，熔断退出（检查游戏是否掉线、路线是否卡墙）`);
          stopped = true;
          break;
        }
      }
      saveState(state);
      if (stopped) { if (isCancelled()) stoppedByCancel = true; break; }
      if (isCancelled()) { stoppedByCancel = true; break; }
      if (executed === 0) { warn(`${TAG} 本轮没有真正执行任何任务，退出`); break; }
      if (shortfallCount >= lastShortfallCount) { warn(`${TAG} 缺口没有下降（${lastShortfallCount} → ${shortfallCount}），熔断退出`); break; }
      lastShortfallCount = shortfallCount;
    }

    // 跑前/跑后库存对比（一个任务都没成功执行就不浪费一轮 50 秒的背包扫描）
    if (anyExecuted) {
      try {
        const endSnap = await snapshot(scanNames);
        const gained = [];
        for (const n of targetNames) {
          const before = startSnap.counts[n];
          const after = endSnap.counts[n];
          if (typeof before === 'number' && typeof after === 'number' && after > before) gained.push(`${n} ${before}→${after}`);
        }
        info(`${TAG} 库存对比（开始→结束）：${gained.length ? gained.join('、') : '无增长或读数未知'}`);
      } catch (e) {
        warn(`${TAG} 结束库存复核失败（不影响已执行结果）：${e?.message || e}`);
      }
    } else {
      info(`${TAG} 本次没有任何任务成功执行，跳过结束库存对比`);
    }

    state.lastRun = { at: Date.now(), plan: parsed.plan, rounds: round, completedOk, log: executionLog.slice(-20) };
    state.running = null;
    state.history = (state.history || []).slice(-30).concat([{ at: Date.now(), plan: parsed.plan.map((p) => p.character), rounds: round, completedOk }]);
    saveState(state);
    if (stoppedByCancel) manualStop = true;
    if (stoppedByCancel) notify(`⏹ 专属材料养成 已停止：${parsed.plan.map((p) => p.character).join('、')}，共 ${round} 轮`, { immediate: true });
    else if (completedOk) notify(`✅ 执行结束（目标已完成）：${parsed.plan.map((p) => p.character).join('、')}，共 ${round} 轮，用时 ${Math.round((Date.now() - startedAt) / 60000)} 分钟`);
    else notify(`⚠ 执行结束（未确认全部完成）：${parsed.plan.map((p) => p.character).join('、')}，共 ${round} 轮，用时 ${Math.round((Date.now() - startedAt) / 60000)} 分钟`);
  } catch (e) {
    if (isCancellationError(e)) {
      manualStop = true;
      warn(`${TAG} 已被手动停止`);
      notify(`⏹ 专属材料养成 已停止`, { immediate: true });
    } else {
      err(`${TAG} 脚本异常：${e?.message || e}`);
      if (e?.stack) err(String(e.stack).split('\n').slice(0, 6).join('\n'));
      notify(`❌ 专属材料养成 出错：${e?.message || e}`, { immediate: true });
    }
  } finally {
    if (manuallyStopped(manualStop)) {
      if (allowReturnStatue) warn(`${TAG} 手动停止，跳过返回七天神像`);
    } else if (allowReturnStatue && cfg && cfg.returnToStatueOnFinish) {
      await returnToStatue();
    }
    if (triggersAdded.length) info(`${TAG} 本次启用的 BGI 触发器：${triggersAdded.join(' / ')}（脚本不清理，避免改到你的 BGI 设置）`);
    flush();
  }
})();
