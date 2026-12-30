// lib/planner.js —— 纯逻辑：目标 → 专属材料需求 → 缺口（含 3:1 合成抵扣）→ 任务队列
// 不依赖任何 BGI 全局对象，可在 Node 里单测。
//
// 来源与范围：
//   · 只管专属材料：天赋书/武器突破材料/首领素材/区域特产/怪物掉落/元素晶石(只报告)/周本材料(只报告)
//   · 不管通用材料：摩拉、经验书、智识之冕（统一剔除，不进需求与输出）
//   · 进度由 lib/progress.js 自动读取，本模块只接收规范化后的 progress

/** 角色/武器突破临界等级对应的已完成突破次数（20/40/50/60/70/80） */
export function ascensionStagesForLevel(level) {
  const n = Number(level);
  if (!Number.isFinite(n)) return 0;
  const caps = [20, 40, 50, 60, 70, 80];
  let out = 0;
  for (const cap of caps) if (n > cap) out++;
  return out;
}

/** 从 curLevel 升到 tgtLevel 需要补哪几阶突破：返回 [from, to) 的阶段下标。
 * 目标低于当前时返回空区间（to=from），不会把已完成的突破倒着算回来。 */
export function ascensionStagesBetween(curLevel, tgtLevel) {
  const from = Math.min(6, ascensionStagesForLevel(curLevel ?? 1));
  const to = Math.min(6, ascensionStagesForLevel(tgtLevel ?? 90));
  return { from, to: Math.max(from, to) };
}

/** 单个天赋等级目标 → 需要叠加的成本等级行（天赋 1 级 = 无消耗） */
export function talentLevelsFor(targetLevel) {
  const out = [];
  for (let lv = 2; lv <= targetLevel; lv++) out.push(String(lv));
  return out;
}

// ---------- 范围过滤 ----------
export const ALLOWED_KINDS = new Set(['talentbook', 'weaponmat', 'boss', 'specialty', 'monster', 'gem', 'weekly']);
export const CRAFTABLE_KINDS = new Set(['talentbook', 'weaponmat', 'monster']);
export const REPORT_ONLY_KINDS = new Set(['gem', 'weekly']);
const EXCLUDED_NAMES = new Set(['摩拉', '智识之冕', '大英雄的经验', '流浪者的经验', '冒险家的经验']);

/** 该材料是否属于本脚本管理的「专属材料」 */
export function isExclusiveMaterial(name, materials) {
  if (!name || EXCLUDED_NAMES.has(name)) return false;
  const m = materials?.[name];
  return !!m && ALLOWED_KINDS.has(m.kind);
}

const clampLevel = (n, max = 90) => Math.max(1, Math.min(max, Number(n) || 1));
const clampTalent = (n) => Math.max(1, Math.min(10, Number(n) || 1));

/**
 * 汇总养成目标
 * @param {object} data { characters, weapons, materials }
 * @param {Array} plan [{ character, level, talents:[a,b,c], weapon:{name, level}|null }]
 * @param {Object<string, object>} progressByName 自动读取的规范化档案（lib/progress.js）
 * @returns {{targets:Object<string,number>, detail:Array, warnings:string[]}}
 */
export function buildTargets(data, plan, progressByName = {}) {
  const targets = {};
  const detail = [];
  const warnings = [];
  const materials = data.materials || {};

  const add = (acc, name, count) => {
    if (!count) return;
    if (!isExclusiveMaterial(name, materials)) return; // 通用材料直接剔除
    acc[name] = (acc[name] || 0) + count;
  };

  for (const item of plan || []) {
    const ch = data.characters?.[item.character];
    if (!ch) { warnings.push(`未知角色：${item.character}`); continue; }
    const prof = progressByName[item.character];
    if (!prof) { warnings.push(`缺少角色「${item.character}」的自动进度档案，已跳过`); continue; }

    // 1) 角色突破：按实际等级上限算已完成阶段，不靠等级数字猜
    const curLevelForAsc = prof.levelLimit ?? prof.level ?? 1;
    const targetLevel = clampLevel(item.level, 90);
    if (targetLevel < (prof.level ?? 1)) {
      warnings.push(`${item.character} 目标等级 ${targetLevel} 低于当前等级 ${prof.level}，已忽略角色升级`);
    }
    const range = ascensionStagesBetween(curLevelForAsc, targetLevel);
    const own = {};
    for (let i = range.from; i < range.to; i++) {
      for (const it of ch.ascensionStages?.[i] || []) add(own, it.name, it.count);
    }
    for (const [n, v] of Object.entries(own)) add(targets, n, v);
    detail.push({ source: `角色:${item.character}@${prof.level}/${prof.levelLimit}→${clampLevel(item.level, 90)}`, materials: { ...own } });

    // 2) 天赋：当前自动读 → 目标
    const targetTalents = Array.isArray(item.talents) ? item.talents : [1, 1, 1];
    const curTalents = prof.talents
      ? [prof.talents.normal, prof.talents.skill, prof.talents.burst]
      : [1, 1, 1];
    if (ch.talent) {
      const tal = {};
      let lowerTalent = false;
      for (let k = 0; k < 3; k++) {
        const from = clampTalent(curTalents[k] ?? 1);
        const to = clampTalent(targetTalents[k] ?? from);
        if (to < from) lowerTalent = true;
        for (let lv = from + 1; lv <= to; lv++) {
          for (const it of ch.talent.levels?.[String(lv)] || []) add(tal, it.name, it.count);
        }
      }
      if (lowerTalent) warnings.push(`${item.character} 目标天赋低于当前天赋，低于当前的部分已忽略`);
      for (const [n, v] of Object.entries(tal)) add(targets, n, v);
      detail.push({ source: `天赋:${item.character}@${curTalents.join('/')}→${targetTalents.map(clampTalent).join('/')}`, materials: { ...tal } });
    } else if (targetTalents.some((t) => clampTalent(t) > 1)) {
      warnings.push(`${item.character} 缺少天赋数据，已忽略天赋需求`);
    }

    // 3) 武器突破（仅在计划里指定了武器或 武器=当前 时计算）
    if (item.weapon && (item.weapon.current || item.weapon.name)) {
      const wname = item.weapon.current ? (prof.weapon && prof.weapon.name) : item.weapon.name;
      if (!wname) {
        warnings.push(`${item.character} 未读取到当前佩戴武器，已忽略武器升级`);
      } else {
        const wp = data.weapons?.[wname];
        if (!wp) { warnings.push(`未知武器：${wname}`); }
        else {
          let curW = 1;
          let limW = 20;
          if (prof.weapon && prof.weapon.name === wname) {
            curW = prof.weapon.level ?? 1;
            limW = prof.weapon.levelLimit ?? curW;
          } else if (prof.weapon && prof.weapon.name) {
            warnings.push(`指定武器「${wname}」与当前佩戴「${prof.weapon.name}」不同，武器进度按 1 级计算`);
          }
          const wTargetLevel = clampLevel(item.weapon.level, 90);
          if (wTargetLevel < curW) {
            warnings.push(`武器「${wname}」目标等级 ${wTargetLevel} 低于当前 ${curW}，已忽略武器升级`);
          }
          const wRange = ascensionStagesBetween(limW ?? curW, wTargetLevel);
          const wo = {};
          for (let i = wRange.from; i < wRange.to; i++) {
            for (const it of wp.ascensionStages?.[i] || []) add(wo, it.name, it.count);
          }
          for (const [n, v] of Object.entries(wo)) add(targets, n, v);
          detail.push({ source: `武器:${wname}@${curW}/${limW}→${clampLevel(item.weapon.level, 90)}`, materials: { ...wo } });
        }
      }
    }
  }
  return { targets, detail, warnings };
}

// ---------- 3:1 合成辅助 ----------
/** 由配方数据（结果名 → {input, count}）构造可用的转换边，只保留同 kind 的可合成专属材料 */
export function buildRecipeEdges(recipes, materials) {
  const edges = {}; // high -> { input, count }
  for (const [high, r] of Object.entries(recipes || {})) {
    const low = r?.input;
    const count = Number(r?.count ?? 3);
    const hm = materials?.[high];
    const lm = materials?.[low];
    if (!hm || !lm || !count || count <= 0) continue;
    if (hm.kind !== lm.kind) continue;
    if (!CRAFTABLE_KINDS.has(hm.kind)) continue;
    edges[high] = { input: low, count };
  }
  return edges;
}

/** 目标材料所在合成链上的全部材料（用于确定库存需要扫哪些） */
export function expandCraftingNames(names, data) {
  const materials = data.materials || {};
  const edges = buildRecipeEdges(data.recipes, materials);
  const lowToHigh = new Map();
  for (const [high, r] of Object.entries(edges)) {
    if (!lowToHigh.has(r.input)) lowToHigh.set(r.input, []);
    lowToHigh.get(r.input).push({ high, count: r.count });
  }
  const out = new Set(names);
  const queue = [...names];
  while (queue.length) {
    const name = queue.pop();
    const meta = materials[name];
    if (!meta || !CRAFTABLE_KINDS.has(meta.kind)) continue;
    // 向上找（缺高阶时可看低阶）
    if (edges[name]) {
      const low = edges[name].input;
      if (!out.has(low)) { out.add(low); queue.push(low); }
    }
    // 向下找（高阶库存不能反向合成，但同一链上的低阶库存可能被用来补高阶）
    for (const nxt of lowToHigh.get(name) || []) {
      if (!out.has(nxt.high)) { out.add(nxt.high); queue.push(nxt.high); }
    }
  }
  return [...out];
}

/** 把一条合成链按 低→高 排好；返回 Map(high -> {low, count}) 供内部使用 */
function collectChains(targets, snapshot, edges, materials) {
  // 建立连通分量（链）
  const lowToHigh = new Map();
  const highToLow = new Map();
  for (const [high, r] of Object.entries(edges)) {
    if (!lowToHigh.has(r.input)) lowToHigh.set(r.input, []);
    lowToHigh.get(r.input).push(high);
    highToLow.set(high, r.input);
  }
  const relevant = new Set([...Object.keys(targets), ...Object.keys(snapshot || {})]);
  const chains = [];
  const visited = new Set();
  const startLows = new Set();
  for (const name of relevant) {
    if (!isExclusiveMaterial(name, materials)) continue;
    if (!CRAFTABLE_KINDS.has(materials[name].kind)) continue;
    // 向上找到这条链的最低阶
    let cur = name;
    const seen = new Set();
    while (highToLow.has(cur) && !seen.has(cur)) { seen.add(cur); cur = highToLow.get(cur); }
    startLows.add(cur);
  }
  for (const low of startLows) {
    if (visited.has(low)) continue;
    const chain = [low];
    const seen = new Set([low]);
    let cur = low;
    while (true) {
      const nexts = (lowToHigh.get(cur) || []).filter((n) => !seen.has(n));
      if (!nexts.length) break;
      chain.push(nexts[0]);
      seen.add(nexts[0]);
      cur = nexts[0];
    }
    // 只保留同 kind 的连续链条（防御性）
    const kind0 = materials[low]?.kind;
    const filtered = chain.filter((n) => materials[n]?.kind === kind0);
    for (const n of filtered) visited.add(n);
    if (filtered.length) chains.push({ low, names: filtered });
  }
  return chains;
}

/**
 * 目标 - 快照 → 缺口（含同系列 3:1 合成抵扣；元素晶石不做合成折算）
 * @param {object} data { materials, recipes }
 * @param {Object<string,number>} targets
 * @param {Object<string,number|null>} snapshot null/-2 = 未知（识别失败），绝不当作 0
 * @returns {{shortfall:Object<string,number>, satisfied:Object<string,number>, unknown:string[]}}
 */
export function computeShortfall(data, targets, snapshot) {
  const materials = data.materials || {};
  const edges = buildRecipeEdges(data.recipes, materials);
  const isKnown = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const shortfall = {};
  const satisfied = {};
  const unknown = [];

  const unknownTargets = new Set();
  for (const name of Object.keys(targets)) {
    if (!isKnown(snapshot?.[name])) { unknown.push(name); unknownTargets.add(name); }
  }

  const chains = collectChains(targets, snapshot, edges, materials);
  const chainNames = new Set();
  for (const chain of chains) for (const n of chain.names) chainNames.add(n);

  for (const chain of chains) {
    let carry = 0; // 低阶合成上来的数量（当前阶为单位）
    for (let i = 0; i < chain.names.length; i++) {
      const name = chain.names[i];
      const high = chain.names[i + 1];
      const rate = high ? (edges[high]?.count || 3) : null;
      if (unknownTargets.has(name)) {
        carry = 0; // 当前阶未知：不参与后续折算，避免用未知库存补高阶
        continue;
      }
      const need = Number(targets[name] || 0);
      const haveRaw = snapshot?.[name];
      const have = isKnown(haveRaw) ? Math.max(0, Number(haveRaw)) : 0;
      const avail = have + carry;
      const gap = need - avail;
      if (gap > 0) {
        shortfall[name] = gap;
      } else if (need > 0 || have > 0) {
        satisfied[name] = have;
      }
      if (rate) {
        const surplus = Math.max(0, avail - need);
        carry = Math.floor(surplus / rate);
      }
    }
  }

  for (const [name, needRaw] of Object.entries(targets)) {
    if (chainNames.has(name)) continue;
    if (unknownTargets.has(name)) continue;
    const need = Number(needRaw || 0);
    const have = Math.max(0, Number(snapshot?.[name]) || 0);
    const gap = need - have;
    if (gap > 0) shortfall[name] = gap;
    else satisfied[name] = have;
  }

  return { shortfall, satisfied, unknown };
}

// ---------- 任务队列 ----------
export const DEFAULT_DOMAIN_RATES = {
  // 精通秘境（天赋书）20 体力
  talentbook: { 2: 2.2, 3: 1.5, 4: 0.45, 5: 0 },
  // 炼武秘境（武器材料）20 体力
  weaponmat: { 2: 2.6, 3: 1.9, 4: 0.6, 5: 0.18 },
};
/** 世界 BOSS 40 体力：首领素材平均掉落 */
export const DEFAULT_BOSS_YIELD = 2.4;
export const DOMAIN_RESIN = 20;
export const BOSS_RESIN = 40;

const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
/** 当前日期对应的服务器（UTC+8）星期名 */
export function serverWeekday(today = new Date()) {
  const t = today instanceof Date ? today.getTime() : new Date(today).getTime();
  const wd = new Date(t + 8 * 3600 * 1000).getUTCDay();
  return WEEKDAY[wd];
}

/** 秘境材料今天是否开放（天赋书/武器材料每周只有 3 天，周日全开） */
export function isMaterialOpenToday(meta, today = new Date()) {
  const days = (meta && meta.days) || [];
  if (!days.length) return { open: true, weekday: serverWeekday(today), days };
  const wd = serverWeekday(today);
  return { open: days.includes(wd), weekday: wd, days };
}

const tierOf = (name, materials) => materials?.[name]?.rarity || 3;

/** 秘境材料缺口 → 需要刷几次（按稀有度等价折算） */
export function domainRunsNeeded(entries, rates) {
  const need = {};
  for (const e of entries) need[e.rarity] = (need[e.rarity] || 0) + e.count;
  const tiers = Object.keys(rates || {}).map(Number).filter((t) => (rates[t] || 0) > 0).sort((a, b) => b - a);
  if (!tiers.length) return 0;
  const top = tiers[0];
  let needEquiv = 0, runEquiv = 0;
  for (const t of tiers) {
    const factor = Math.pow(3, t - top);
    needEquiv += (need[t] || 0) / factor;
    runEquiv += (rates[t] || 0) / factor;
  }
  const lowest = tiers[tiers.length - 1];
  const byEquiv = runEquiv > 0 ? Math.ceil(needEquiv / runEquiv) : 0;
  const byLowest = (rates[lowest] || 0) > 0 ? Math.ceil((need[lowest] || 0) / rates[lowest]) : 0;
  return Math.max(0, byEquiv, byLowest);
}

/**
 * 缺口 → 任务队列（只安排专属材料中可自动获取的部分）
 * @param {object} data { materials, bossMap? }
 * @param {Object<string,number>} shortfall
 * @param {object} opts { resinBudget, gatherEnabled, fightEnabled, today, domainRates, bossMap }
 */
export function buildTasks(data, shortfall, opts = {}) {
  const materials = data.materials || {};
  const o = {
    resinBudget: 200, gatherEnabled: true, fightEnabled: true,
    domainRates: DEFAULT_DOMAIN_RATES, today: new Date(),
    bossMap: data.bossMap || {}, ...opts,
  };
  const tasks = [];
  const skipped = [];

  // 1) 秘境（天赋书 / 武器突破材料）按入口 + 系列分组（同名入口不同系列在周日需要不同的 SundaySelectedValue）
  const domainGroups = new Map();
  for (const [name, need] of Object.entries(shortfall)) {
    const m = materials[name];
    if (!m) { skipped.push({ material: name, need, reason: '材料未知' }); continue; }
    if (m.kind === 'talentbook' || m.kind === 'weaponmat') {
      const openToday = isMaterialOpenToday(m, o.today);
      if (!openToday.open) {
        skipped.push({ material: name, need, reason: `今天（${openToday.weekday}）不开本，开放：${openToday.days.join('/')}` });
        continue;
      }
      const entrance = m.domainEntrance || '';
      if (!entrance) { skipped.push({ material: name, need, reason: '缺少秘境入口映射' }); continue; }
      const key = `${entrance}|${m.domain || ''}|${m.sundaySelectedValue ?? ''}`;
      if (!domainGroups.has(key)) {
        domainGroups.set(key, {
          domain: entrance, subDomain: m.domain || '', kind: m.kind,
          sundaySelectedValue: m.sundaySelectedValue, entries: [],
        });
      }
      domainGroups.get(key).entries.push({ name, count: need, rarity: tierOf(name, materials) });
    }
  }
  for (const g of domainGroups.values()) {
    const runs = domainRunsNeeded(g.entries, o.domainRates[g.kind] || {});
    if (runs <= 0) continue;
    const t = {
      type: 'domain', domain: g.domain, subDomain: g.subDomain, kind: g.kind, runs,
      resin: runs * DOMAIN_RESIN,
      materials: g.entries.map((e) => ({ name: e.name, need: e.count })),
      reason: `${g.kind === 'talentbook' ? '天赋书' : '武器材料'}缺口`,
    };
    if (g.sundaySelectedValue !== undefined && g.sundaySelectedValue !== null && g.sundaySelectedValue !== '') {
      t.sundaySelectedValue = g.sundaySelectedValue;
    }
    tasks.push(t);
  }

  // 2) 世界首领（突破素材）
  for (const [name, need] of Object.entries(shortfall)) {
    const m = materials[name];
    if (!m || m.kind !== 'boss') continue;
    const entry = o.bossMap?.[name];
    const boss = entry && entry.boss;
    // 运行期发现的 BGI 不支持首领（runBoss 捕获「暂不支持首领」后加入本列表）：
    // 只在本轮运行内跳过，不写死数据；下次运行或升级 BGI 后会自动重新尝试。
    const runtimeUnsupported = !!(boss && Array.isArray(o.unsupportedBossNames) && o.unsupportedBossNames.includes(boss));
    if (!boss || runtimeUnsupported) {
      const why = runtimeUnsupported
        ? `BGI 当前不支持首领「${boss}」（本次运行已自动探测并跳过；升级 BetterGI 后下次运行会自动重试）`
        : (entry?.realBoss ? `真实首领「${entry.realBoss}」${entry.reason ? '：' + entry.reason : '（BGI 自动首领不支持）'}` : '缺少首领映射');
      skipped.push({ material: name, need, reason: why });
      continue;
    }
    const runs = Math.ceil(need / DEFAULT_BOSS_YIELD);
    tasks.push({ type: 'boss', bossMaterial: name, bossName: boss, runs, resin: runs * BOSS_RESIN, materials: [{ name, need }], reason: '突破首领素材缺口' });
  }

  // 3) 只报告项：元素晶石 / 周本材料
  for (const [name, need] of Object.entries(shortfall)) {
    const m = materials[name];
    if (!m) continue;
    if (m.kind === 'gem') skipped.push({ material: name, need, reason: '元素晶石：只报告缺口，不自动刷取' });
    else if (m.kind === 'weekly') skipped.push({ material: name, need, reason: '周本材料：只报告缺口，需手动获取' });
  }

  // 4) 区域特产（采集路线）
  const gather = [];
  for (const [name, need] of Object.entries(shortfall)) {
    const m = materials[name];
    if (!m || m.kind !== 'specialty') continue;
    if (!o.gatherEnabled) { skipped.push({ material: name, need, reason: '采集已关闭' }); continue; }
    gather.push({ type: 'gather', material: name, need, region: m.region || '', reason: '区域特产缺口' });
  }
  gather.sort((a, b) => b.need - a.need);

  // 5) 怪物掉落（打怪路线）
  const fight = [];
  for (const [name, need] of Object.entries(shortfall)) {
    const m = materials[name];
    if (!m || m.kind !== 'monster') continue;
    if (!o.fightEnabled) { skipped.push({ material: name, need, reason: '打怪已关闭' }); continue; }
    fight.push({ type: 'fight', material: name, need, reason: '怪物掉落缺口' });
  }
  fight.sort((a, b) => b.need - a.need);

  // 排序：秘境/首领 → 采集 → 打怪；同类按缺口/体力效率
  const order = { domain: 0, boss: 0, gather: 1, fight: 2 };
  const efficiency = (t) => {
    const need = (t.materials || [{ need: t.need || 0 }]).reduce((s, m) => s + (m.need || 0), 0);
    return t.resin > 0 ? need / t.resin : need;
  };
  tasks.push(...gather, ...fight);
  tasks.sort((a, b) => (order[a.type] - order[b.type]) || (efficiency(b) - efficiency(a)));

  // 体力预算截断
  let spent = 0;
  const budgeted = [];
  for (const t of tasks) {
    if (!t.resin) { budgeted.push(t); continue; }
    if (spent + t.resin <= o.resinBudget) {
      spent += t.resin; budgeted.push(t);
    } else {
      const remainResin = o.resinBudget - spent;
      const unit = t.type === 'boss' ? BOSS_RESIN : DOMAIN_RESIN;
      const fitRuns = Math.floor(remainResin / unit);
      if (fitRuns > 0) {
        const part = { ...t, runs: fitRuns, resin: fitRuns * unit, partial: true };
        spent += part.resin;
        budgeted.push(part);
      }
      skipped.push({
        material: (t.materials || [{ name: t.material }]).map((m) => m.name).join('/'),
        need: (t.materials || [{ need: t.need }]).reduce((s, m) => s + (m.need || 0), 0),
        reason: `体力预算不足（已在 ${o.resinBudget} 体力处截断）`,
      });
    }
  }
  return { tasks: budgeted, skipped, resinPlanned: spent };
}

/**
 * 解析目标文本（当前进度自动读，计划里只写目标）：
 *   安娜丝塔夏 90 9/9/9 银昼 90
 *   达妮卡 90 9/9/9
 *   胡桃 90 9/9/9 武器=当前 90
 *   凯亚 90 9/9/9 武器=不计算
 * 兼容旧写法 `60>90`、`6/6/6>9/9/9`（左侧当前值会被忽略，以自动读为准）。
 * 选择器扩展：`武器=当前`（按运行时读取到的当前佩戴武器计算）、`武器=不计算`。
 */
export function parsePlanText(text) {
  const plan = [];
  const errors = [];
  const entries = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/[\n|｜]+/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#') && !s.startsWith('//'));
  entries.forEach((line, idx) => {
    const tokens = line.split(/[\s,，;；]+/).filter(Boolean);
    let character = null;
    let level = null;
    let levelFrom = null;
    let levelLimitFrom = null;
    let talents = null;
    let talentsFrom = null;
    let weapon = null;
    let state = 0; // 0 等角色名 1 等等级 2 等天赋或武器名 3 等武器等级
    for (const tk of tokens) {
      if (state === 0) {
        character = tk; state = 1; continue;
      }
      if (state === 1) {
        // 目标等级 / 当前>目标 / 当前/当前上限>目标（后两种用于 BGI 读不到该角色时的显式回退）
        let m = tk.match(/^(\d{1,3})\/(\d{1,3})[>→](\d{1,3})$/);
        if (m) {
          levelFrom = Number(m[1]); levelLimitFrom = Number(m[2]); level = Number(m[3]);
          if (!(levelFrom >= 1 && levelFrom <= 90)) { errors.push(`第 ${idx + 1} 条：当前等级 ${levelFrom} 超出 1-90`); return; }
          if (![20, 40, 50, 60, 70, 80, 90, 95, 100].includes(levelLimitFrom)) { errors.push(`第 ${idx + 1} 条：当前等级上限应为 20/40/50/60/70/80/90/95/100，实际 ${levelLimitFrom}`); return; }
          if (levelFrom > levelLimitFrom) { errors.push(`第 ${idx + 1} 条：当前等级 ${levelFrom} 超过上限 ${levelLimitFrom}`); return; }
        } else if ((m = tk.match(/^(\d{1,3})[>→](\d{1,3})$/))) {
          levelFrom = Number(m[1]); level = Number(m[2]);
          if (!(levelFrom >= 1 && levelFrom <= 90)) { errors.push(`第 ${idx + 1} 条：当前等级 ${levelFrom} 超出 1-90`); return; }
        } else if ((m = tk.match(/^(\d{1,3})$/))) {
          level = Number(m[1]);
        } else {
          errors.push(`第 ${idx + 1} 条：角色「${character}」后应为目标等级（1-90），实际是「${tk}」`); return;
        }
        if (!(level >= 1 && level <= 90)) { errors.push(`第 ${idx + 1} 条：目标等级 ${level} 超出 1-90`); return; }
        state = 2; continue;
      }
      if (state === 2) {
        // 天赋 a/b/c 或 a/b/c>d/e/f（左侧作为自动读失败时的当前天赋回退）
        const mt = tk.match(/^(\d{1,2}\/\d{1,2}\/\d{1,2})(?:[>→](\d{1,2}\/\d{1,2}\/\d{1,2}))?$/);
        if (mt) {
          const left = mt[1].split('/').map(Number);
          const right = (mt[2] || mt[1]).split('/').map(Number);
          if (right.some((x) => x < 1 || x > 10)) { errors.push(`第 ${idx + 1} 条：天赋等级应在 1-10`); return; }
          if (mt[2]) {
            if (left.some((x) => x < 1 || x > 10)) { errors.push(`第 ${idx + 1} 条：当前天赋等级应在 1-10`); return; }
            talentsFrom = left;
          }
          talents = right; continue;
        }
        if (/[\/]/.test(tk)) { errors.push(`第 ${idx + 1} 条：天赋格式应为 9/9/9（实际「${tk}」）`); return; }
        if (tk.startsWith('武器=')) {
          const wv = tk.slice(3).trim();
          if (!wv || wv === '不计算' || wv === '无') { weapon = null; state = 4; continue; }
          if (wv === '当前') { weapon = { name: null, current: true, level: null }; state = 3; continue; }
          weapon = { name: wv, level: null };
          state = 3; continue;
        }
        // 否则是武器名
        weapon = { name: tk, level: null };
        state = 3; continue;
      }
      if (state === 3) {
        let m = tk.match(/^(\d{1,3})\/(\d{1,3})[>→](\d{1,3})$/);
        if (m) {
          weapon.levelFrom = Number(m[1]); weapon.levelLimitFrom = Number(m[2]); weapon.level = Number(m[3]);
        } else if ((m = tk.match(/^(\d{1,3})[>→](\d{1,3})$/))) {
          weapon.levelFrom = Number(m[1]); weapon.level = Number(m[2]);
        } else if ((m = tk.match(/^(\d{1,3})$/))) {
          weapon.level = Number(m[1]);
        } else {
          errors.push(`第 ${idx + 1} 条：武器「${weapon.name}」后应为目标等级，实际是「${tk}」`); return;
        }
        if (weapon.levelFrom !== undefined && !(weapon.levelFrom >= 1 && weapon.levelFrom <= 90)) { errors.push(`第 ${idx + 1} 条：武器当前等级超出 1-90`); return; }
        if (weapon.levelLimitFrom !== undefined && (![20, 40, 50, 60, 70, 80, 90, 95, 100].includes(weapon.levelLimitFrom) || weapon.levelFrom > weapon.levelLimitFrom)) { errors.push(`第 ${idx + 1} 条：武器当前等级/上限不合法`); return; }
        if (!(weapon.level >= 1 && weapon.level <= 90)) { errors.push(`第 ${idx + 1} 条：武器目标等级 ${weapon.level} 超出 1-90`); return; }
        state = 4; continue;
      }
      errors.push(`第 ${idx + 1} 条：多余内容「${tk}」`);
      return;
    }
    if (!character) { errors.push(`第 ${idx + 1} 条：缺少角色名`); return; }
    if (level === null) { errors.push(`第 ${idx + 1} 条：角色「${character}」缺少目标等级`); return; }
    if (weapon && weapon.level === null) { errors.push(`第 ${idx + 1} 条：武器「${weapon.name || '当前'}」缺少目标等级`); return; }
    const item = {
      character,
      level,
      talents: talents || [1, 1, 1],
      weapon: weapon ? (weapon.current ? { current: true, level: weapon.level } : { name: weapon.name, level: weapon.level }) : null,
    };
    if (levelFrom !== null) item.levelFrom = levelFrom;
    if (levelLimitFrom !== null) item.levelLimitFrom = levelLimitFrom;
    if (talentsFrom) item.talentsFrom = talentsFrom;
    if (weapon) {
      if (weapon.levelFrom !== undefined) item.weapon.levelFrom = weapon.levelFrom;
      if (weapon.levelLimitFrom !== undefined) item.weapon.levelLimitFrom = weapon.levelLimitFrom;
    }
    plan.push(item);
  });
  return { plan, errors };
}

/**
 * 由静态表单「快速配装」字段生成计划行。
 * quick: { characters: string[], level, talents:[n,s,b], weaponMode, weaponName, weaponLevel }
 * 返回 { text, warnings }；角色名不存在/等级非法等会跳过并给 warning。
 */
export function buildQuickPlanLines(quick, data) {
  const warnings = [];
  const names = [];
  for (const raw of quick?.characters || []) {
    const name = String(raw || '').trim();
    if (!name || names.includes(name)) continue;
    if (!data?.characters?.[name]) { warnings.push(`快速配装：角色「${name}」不存在，已忽略`); continue; }
    names.push(name);
  }
  if (!names.length) return { text: '', warnings };
  const levelRaw = Number(quick?.level ?? 90);
  const level = Number.isFinite(levelRaw) ? Math.max(1, Math.min(90, Math.round(levelRaw))) : 90;
  if (levelRaw !== level) warnings.push(`快速配装：目标等级 ${quick?.level} 超出 1-90，已按 ${level} 处理`);
  const tals = Array.isArray(quick?.talents) ? quick.talents : [9, 9, 9];
  const talents = [0, 1, 2].map((i) => {
    const n = Number(tals[i] ?? 9);
    if (!Number.isFinite(n)) return 9;
    return Math.max(1, Math.min(10, Math.round(n)));
  });
  const wModeRaw = String(quick?.weaponMode || '当前佩戴武器');
  const wMode = /不计算/.test(wModeRaw) ? 'none' : (/指定/.test(wModeRaw) ? 'specific' : 'current');
  const wLevelRaw = Number(quick?.weaponLevel ?? 90);
  const wLevel = Number.isFinite(wLevelRaw) ? Math.max(1, Math.min(90, Math.round(wLevelRaw))) : 90;
  if (wLevelRaw !== wLevel) warnings.push(`快速配装：武器目标等级 ${quick?.weaponLevel} 超出 1-90，已按 ${wLevel} 处理`);
  const wName = String(quick?.weaponName || '').trim();
  if (wMode === 'specific' && !wName) warnings.push('快速配装：选择了「指定武器」但未选武器，已跳过武器');
  const lines = [];
  for (const name of names) {
    const c = data.characters[name];
    const parts = [name, String(level), talents.join('/')];
    if (wMode === 'none') {
      parts.push('武器=不计算');
    } else if (wMode === 'specific') {
      const w = wName ? data.weapons?.[wName] : null;
      if (!w) {
        // 未选武器已告警；逐角色不重复刷屏
      } else if (w.type && c.weaponType && w.type !== c.weaponType) {
        warnings.push(`快速配装：指定武器「${wName}」不适用于「${name}」（${c.weaponType}），已跳过该角色武器`);
      } else {
        parts.push(wName, String(wLevel));
      }
    } else {
      parts.push('武器=当前', String(wLevel));
    }
    lines.push(parts.join(' '));
  }
  return { text: lines.join('\n'), warnings };
}

/**
 * 自动读进度失败时的显式回退：仅当计划里写了 当前等级/当前上限>目标 与 当前天赋>目标天赋。
 * 不够信息就返回 null（不猜）。
 */
export function manualProgressFromPlan(item) {
  if (!item || item.levelFrom === undefined || item.levelLimitFrom === undefined) return null;
  const caps = [20, 40, 50, 60, 70, 80, 90, 95, 100];
  const level = Number(item.levelFrom);
  const limit = Number(item.levelLimitFrom);
  const tals = item.talentsFrom;
  if (!Number.isInteger(level) || !Number.isInteger(limit) || !caps.includes(limit)) return null;
  if (level < 1 || level > 90 || level > limit) return null;
  if (!Array.isArray(tals) || tals.length !== 3 || tals.some((x) => !Number.isInteger(Number(x)) || Number(x) < 1 || Number(x) > 10)) return null;
  const out = {
    characterName: item.character,
    level,
    levelLimit: limit,
    talents: { normal: Number(tals[0]), skill: Number(tals[1]), burst: Number(tals[2]) },
    weapon: null,
    source: 'manual',
  };
  const w = item.weapon;
  if (w && w.name && w.levelFrom !== undefined && w.levelLimitFrom !== undefined && caps.includes(Number(w.levelLimitFrom))
      && Number(w.levelFrom) >= 1 && Number(w.levelFrom) <= Number(w.levelLimitFrom)) {
    out.weapon = { name: w.name, level: Number(w.levelFrom), levelLimit: Number(w.levelLimitFrom) };
  }
  return out;
}

/** 角色配装推荐（只读展示用；没有来源/数据时明确显示「暂无推荐」，不猜） */
export function formatBuildLines(characterNames, data) {
  const out = [];
  const builds = data?.builds || {};
  for (const name of [...new Set(characterNames || [])]) {
    const entry = builds[name];
    if (!entry || !Array.isArray(entry.builds) || !entry.builds.length) {
      out.push(`${name}：暂无推荐（builds.json 未收录或暂无可靠来源）`);
      continue;
    }
    out.push(`${name}：`);
    for (const b of entry.builds) {
      const weapons = (b.weapons || []).map((w) => (typeof w === 'string' ? w : w.name)).filter(Boolean).join(' / ') || '无';
      const sets = (b.artifactSets || []).map((s) => {
        const names = (s.sets || []).filter(Boolean);
        if (s.pieces === 4 && names.length) return `${names[0]}4`;
        if (s.pieces === 2 && names.length >= 2) return `${names[0]}2+${names[1]}2`;
        return names.join('+');
      }).join(' / ') || '无';
      const main = ['sands', 'goblet', 'circlet']
        .map((k) => (b.mainStats?.[k] || []).join('/'))
        .filter(Boolean).join(' | ') || '无';
      const kindLabel = { 'official-wiki': '官方 Wiki', 'manual': '人工整理', 'reference': '参考整理' }[b.source?.kind] || b.source?.kind || b.source?.id || '未知来源';
      const confLabel = { high: '高', medium: '中', low: '低' }[b.source?.confidence] || b.source?.confidence || '';
      const src = b.source
        ? `${kindLabel} ${b.source.retrievedAt || ''}${confLabel ? `（${confLabel}）` : ''}`.trim()
        : '无来源';
      out.push(`  · ${b.name || b.id || '推荐'}：武器 ${weapons}；圣遗物 ${sets}；主词条 ${main}；来源 ${src}`);
    }
  }
  return out;
}

/** 解析补映射文本：材料=敌人；素材=首领 */
export function parseMappingText(text) {
  const out = {};
  const bad = [];
  for (const raw of String(text || '').split(/[\n;；,，]+/)) {
    const line = raw.trim().replace(/^["']|["']$/g, '').replace(/\s*[:：]\s*/, '=');
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const m = line.match(/^(.+?)\s*=\s*(.+)$/);
    if (!m) { if (line.length > 1) bad.push(line); continue; }
    const key = m[1].trim().replace(/^["']|["']$/g, '');
    const val = m[2].trim().replace(/^["']|["']$/g, '');
    if (key && val && val !== '""') out[key] = val;
  }
  return { map: out, bad };
}

/** 名字打错时给建议：包含关系优先，其次编辑距离 ≤2 */
export function suggestName(input, candidates, limit = 3) {
  const s = String(input || '').trim();
  if (!s) return [];
  const lev = (a, b) => {
    const m = a.length, n = b.length;
    if (!m || !n) return Math.max(m, n);
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  };
  const commonPrefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
  const scored = [];
  for (const c of candidates || []) {
    if (!c) continue;
    let score = -1;
    if (c === s) score = 1000;
    else if (c.includes(s) || s.includes(c)) score = 100 + Math.min(c.length, s.length);
    else {
      const d = lev(s, c);
      const cp = commonPrefix(s, c);
      if (d <= 2 || cp >= 1) score = cp * 10 + (5 - d);
    }
    if (score > 0) scored.push([c, score]);
  }
  return scored.sort((a, b) => b[1] - a[1]).slice(0, limit).map((x) => x[0]);
}

/** 人读报告文本（演练/日志用） */
export function summarize({ targets, shortfall, tasks, skipped, unknown }) {
  const lines = [];
  lines.push(`目标材料 ${Object.keys(targets || {}).length} 种，缺口 ${Object.keys(shortfall || {}).length} 种`);
  for (const [name, need] of Object.entries(shortfall || {})) lines.push(`缺口 ${name}×${need}`);
  for (const t of tasks || []) {
    if (t.type === 'domain') lines.push(`秘境 ${t.domain}${t.subDomain ? `（${t.subDomain}）` : ''} ×${t.runs}（约 ${t.resin} 体力）：${t.materials.map((m) => `${m.name}×${m.need}`).join('、')}`);
    else if (t.type === 'boss') lines.push(`首领 ${t.bossName || t.bossMaterial} ×${t.runs}（约 ${t.resin} 体力）：${t.bossMaterial}`);
    else if (t.type === 'gather') lines.push(`采集 ${t.material}×${t.need}${t.region ? `（${t.region}）` : ''}`);
    else if (t.type === 'fight') lines.push(`打怪 ${t.material}×${t.need}`);
  }
  if ((unknown || []).length) lines.push(`未知（识别失败，不安排刷取）：${unknown.join('、')}`);
  for (const s of skipped || []) lines.push(`跳过 ${s.material}×${s.need ?? '?'}：${s.reason}`);
  return lines.join('\n');
}
