// lib/routes.js —— 纯逻辑：地图追踪路线索引、材料→路线匹配、CD 记录
// 输入是路径字符串数组（由 main.js 用 BGI 的 file API 递归枚举后传入），本模块不碰文件系统。

export const GATHER_CATEGORIES = ['地方特产', '矿物', '食材与炼金'];
export const ENEMY_CATEGORIES = ['敌人与魔物', '锄地专区'];

/** 统一成 / 分隔、去掉 BGI 根目录前缀之前的无关部分 */
export function normalizePath(p) {
  return String(p || '').replace(/\\/g, '/');
}

/** 拆出 AutoPathing 之后的分段，例如 ['地方特产','璃月','霓裳花','作者','x.json'] */
export function segmentsAfterAutoPathing(p) {
  const s = normalizePath(p);
  const i = s.lastIndexOf('/AutoPathing/');
  if (i >= 0) return s.slice(i + '/AutoPathing/'.length).split('/').filter(Boolean);
  // 兼容相对路径 用户目录/AutoPathing/... 或直接 地方特产/璃月/...
  const parts = s.split('/').filter(Boolean);
  const j = parts.indexOf('AutoPathing');
  return j >= 0 ? parts.slice(j + 1) : parts;
}

const isJson = (p) => /\.json$/i.test(p);

/**
 * 建立路线索引
 * @param {string[]} paths AutoPathing 下所有 .json 路径
 * @param {object} opts {excludeKeywords:string[]}
 */
export function indexRoutes(paths, opts = {}) {
  const exclude = opts.excludeKeywords || [];
  const specialty = new Map();   // material -> {region, paths[]}
  const enemies = new Map();     // enemy -> paths[]
  const gatherOther = new Map(); // material -> paths[]（矿物/食材）
  const all = [];

  for (const raw of paths || []) {
    if (!isJson(raw)) continue;
    const seg = segmentsAfterAutoPathing(raw);
    if (seg.length < 3) continue;
    const cat = seg[0];
    if (exclude.some((k) => k && normalizePath(raw).includes(k))) continue;

    if (cat === '地方特产' && seg.length >= 4) {
      const [, region, material] = seg;
      if (!specialty.has(material)) specialty.set(material, { region, paths: [] });
      specialty.get(material).paths.push(normalizePath(raw));
      all.push(raw);
    } else if (ENEMY_CATEGORIES.includes(cat) && seg.length >= 3) {
      const [, enemy] = seg;
      if (!enemies.has(enemy)) enemies.set(enemy, []);
      enemies.get(enemy).push(normalizePath(raw));
      all.push(raw);
    } else if (GATHER_CATEGORIES.includes(cat) && seg.length >= 3) {
      const [, material] = seg;
      if (!gatherOther.has(material)) gatherOther.set(material, []);
      gatherOther.get(material).push(normalizePath(raw));
      all.push(raw);
    }
  }
  return { specialty, enemies, gatherOther, allCount: all.length, fileCount: (paths || []).length };
}

/**
 * 材料 → 路线
 * @param {object} index indexRoutes 的返回
 * @param {string} material
 * @param {object} materialMeta data/materials.json 的条目（含 kind/region）
 * @param {Map|object} monsterMap data/monster-map.json 的 map
 * @returns {{matched:boolean, kind:'specialty'|'monster'|'gather'|'none', paths:string[], enemy?:string, reason?:string}}
 */
export function routesForMaterial(index, material, materialMeta, monsterMap) {
  if (index.specialty.has(material)) {
    const e = index.specialty.get(material);
    return { matched: true, kind: 'specialty', paths: e.paths, region: e.region };
  }
  if (index.gatherOther.has(material)) {
    return { matched: true, kind: 'gather', paths: index.gatherOther.get(material) };
  }
  const meta = materialMeta || {};
  if (meta.kind === 'monster') {
    const entry = monsterMap ? monsterMap[material] : null;
    if (!entry || !entry.enemy) {
      return { matched: false, kind: 'monster', paths: [], reason: '缺少「材料→敌人」映射，请在 data/monster-map.json 补上或配置覆盖' };
    }
    const paths = index.enemies.get(entry.enemy) || [];
    if (!paths.length) {
      return { matched: false, kind: 'monster', paths: [], enemy: entry.enemy, reason: `未订阅敌人「${entry.enemy}」的任何路线` };
    }
    return { matched: true, kind: 'monster', paths, enemy: entry.enemy, confidence: entry.confidence };
  }
  return { matched: false, kind: 'none', paths: [], reason: '没有对应的地图追踪路线' };
}

/** djb2：与「背包材料统计」的路径检测码同源，用于路径改名后仍能匹配历史记录 */
export function djb2(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h >>> 0;
}

/** 路线内容指纹：位置坐标 + 传送点，2 位小数。没有任何坐标时返回 null（不能用空指纹，否则所有路线撞同一个 key） */
export function routeFingerprint(routeObject) {
  const positions = routeObject?.positions || routeObject?.Positions || [];
  if (!Array.isArray(positions) || positions.length === 0) return null;
  const parts = [];
  for (const p of positions) {
    if (!p) continue;
    const x = Number(p.x ?? p.X ?? 0).toFixed(2);
    const y = Number(p.y ?? p.Y ?? 0).toFixed(2);
    parts.push(`${p.type ?? p.Type ?? 0},${x},${y}`);
  }
  if (!parts.length) return null;
  const info = routeObject?.info || routeObject?.Info || {};
  return djb2(parts.join(';') + '|' + (info.name || info.Name || ''));
}

/** CD 记录键：优先用内容指纹（改名不丢），退化到「相对路径」 */
export function routeKey(path, routeObject) {
  try {
    const fp = routeFingerprint(routeObject);
    if (fp !== null && fp !== undefined) return `fp_${fp.toString(16)}`;
  } catch { /* ignore */ }
  const seg = segmentsAfterAutoPathing(path).join('/');
  const s = seg.replace(/\.json$/i, '');
  return `path_${djb2(s).toString(16)}_${s.split('/').pop()}`;
}

export const DEFAULT_CD_HOURS = { specialty: 48, monster: 12, mineral: 72, gather: 24 };

/** 该路线现在能不能跑 */
export function isReady(recordMap, key, cdHours, nowMs = Date.now()) {
  const rec = recordMap?.[key];
  if (!rec || !rec.at) return { ready: true };
  const hours = cdHours ?? 48;
  const next = Number(rec.at) + hours * 3600 * 1000;
  if (nowMs >= next) return { ready: true };
  return { ready: false, nextAt: next, remainMs: next - nowMs };
}

/** 从路线文件名/描述里抠「这一次大概能采多少个」（社区路线普遍写成 -14个 / _12 / （3个）） */
export function parseRouteYield(pathOrName, description) {
  const sources = [String(pathOrName || '').split('/').pop() || '', String(description || '')];
  for (const s of sources) {
    let m = s.match(/(\d{1,3})\s*[个個]/);
    if (m) { const n = Number(m[1]); if (n > 0 && n < 500) return n; }
    m = s.match(/[-_](\d{1,3})(?=\.json$)/);
    if (m) { const n = Number(m[1]); if (n > 0 && n < 500) return n; }
    m = s.match(/[×xX](\d{1,3})/);
    if (m) { const n = Number(m[1]); if (n > 0 && n < 500) return n; }
  }
  return null;
}

/** 从候选路线里挑出可跑的（未在 CD 内），并按「上次执行时间早的优先」排序 */
export function pickRunnable(paths, recordMap, routeLoader, cdHours, limit, nowMs = Date.now(), opts = {}) {
  const out = [];
  const deferred = [];
  const stuckSkipped = [];
  const skipStuckDays = opts.skipStuckDays ?? 3;
  for (const p of paths || []) {
    let obj = null;
    try { obj = routeLoader ? routeLoader(p) : null; } catch { obj = null; }
    const key = routeKey(p, obj);
    const rec = recordMap?.[key];
    // 「卡过/失败过」的路线先关 3 天小黑屋（这是 BGI 不能掐断卡死的替代方案）
    if (rec && rec.stuckAt && skipStuckDays > 0) {
      const until = Number(rec.stuckAt) + skipStuckDays * 86400000;
      if (nowMs < until) { stuckSkipped.push({ path: p, key, until }); continue; }
    }
    const st = isReady(recordMap, key, cdHours, nowMs);
    const yield_ = parseRouteYield(p, obj?.info?.description || obj?.Info?.Description);
    if (st.ready) out.push({ path: p, key, yield: yield_ });
    else deferred.push({ path: p, key, nextAt: st.nextAt, remainMs: st.remainMs });
  }
  const byYield = opts.byYield !== false;
  out.sort((a, b) => {
    if (byYield && (a.yield || 0) !== (b.yield || 0)) return (b.yield || 0) - (a.yield || 0);
    const ta = recordMap?.[a.key]?.at || 0;
    const tb = recordMap?.[b.key]?.at || 0;
    return ta - tb;
  });
  const picked = limit && limit > 0 ? out.slice(0, limit) : out;
  const pickedYield = picked.reduce((s, x) => s + (x.yield || 0), 0);
  const totalYield = out.reduce((s, x) => s + (x.yield || 0), 0);
  return {
    picked, deferred, stuckSkipped,
    remaining: Math.max(0, out.length - picked.length),
    pickedYield, totalYield, runnable: out.length,
  };
}

/** 记录一次「这条路线卡住/失败」：标记 stuckAt，往后 N 天不再排它 */
export function markStuck(recordMap, key, path, costMs) {
  if (!recordMap || !key) return null;
  const prev = recordMap[key] || {};
  recordMap[key] = {
    ...prev,
    at: prev.at || Date.now(),
    path: path || prev.path,
    stuckAt: Date.now(),
    stuckCount: (prev.stuckCount || 0) + 1,
    lastCostMs: costMs || null,
  };
  return recordMap[key];
}

/** 记录一次「这条路线成功跑完」，同时清掉卡死标记与连续失败计数 */
export function markDone(recordMap, key, path, costMs, extra = {}) {
  if (!recordMap || !key) return null;
  const prev = recordMap[key] || {};
  recordMap[key] = {
    ...prev,
    at: Date.now(),
    path: path || prev.path,
    costMs: costMs || prev.costMs || null,
    stuckAt: null,
    failCount: 0,
    ...extra,
  };
  return recordMap[key];
}

/** 记录一次路线失败/异常：默认连续 2 次才真正拉黑；首次只记录并告警 */
export function markRouteFailure(recordMap, key, path, costMs, opts = {}) {
  if (!recordMap || !key) return { record: null, blacklisted: false, failCount: 0 };
  const blacklistFrom = Math.max(1, Number(opts.blacklistFrom) || 2);
  const prev = recordMap[key] || {};
  const failCount = (prev.failCount || 0) + 1;
  const rec = {
    ...prev,
    path: path || prev.path,
    failCount,
    lastFailAt: Date.now(),
    lastCostMs: costMs || null,
  };
  const blacklisted = failCount >= blacklistFrom;
  if (blacklisted) {
    rec.stuckAt = Date.now();
    rec.stuckCount = (prev.stuckCount || 0) + 1;
  }
  recordMap[key] = rec;
  return { record: rec, blacklisted, failCount };
}

/**
 * 判定一次路线执行的结果（纯函数，可单测）
 *
 * BGI 的 pathingScript.runFileFromUser 实际返回 bool（整条路线是否完整执行），
 * 但 bettergi.d.ts 里声明成 Promise<void>；旧版 BGI 也真的返回 undefined。
 * 所以这里：false = 明确「没跑完整」，undefined/null/true = 按成功处理。
 * @param {{routeOk?:boolean|null, costMs?:number, stuckMs?:number, skipStuckDays?:number}} opts
 * @returns {{status:'ok'|'slow'|'aborted'|'partial', failed:boolean, blacklist:boolean, abortBatch:boolean, note:string}}
 */
export function classifyRouteOutcome({ routeOk, costMs, stuckMs, skipStuckDays = 3 } = {}) {
  const ms = Number(costMs) || 0;
  const limit = Number(stuckMs) || 8 * 60 * 1000;
  const minutes = Math.max(1, Math.round(limit / 60000));
  if (routeOk === false) {
    return {
      status: 'partial', failed: true, blacklist: false, abortBatch: false,
      note: `路线未完整执行（BGI 返回 false，多半中段放弃）；首次只记录不拉黑，连续第 2 次才拉黑 ${skipStuckDays} 天`,
    };
  }
  if (ms < 3000) {
    return {
      status: 'aborted', failed: true, blacklist: false, abortBatch: true,
      note: `路线 ${Math.round(ms)} 毫秒就返回（疑似被取消/内部异常被 BGI 吞掉），本批中止（不拉黑路线）`,
    };
  }
  if (ms > limit) {
    return {
      status: 'slow', failed: false, blacklist: false, abortBatch: false,
      note: `这条路线跑了 ${Math.round(ms / 1000)} 秒（超过告警阈值 ${minutes} 分钟），但已正常跑完，不拉黑`,
    };
  }
  return { status: 'ok', failed: false, blacklist: false, abortBatch: false, note: '' };
}

/** 整批路线 0 增长时，释放非黑名单路线的完成 CD（删除 at），便于修复队伍/路线后重试 */
export function releaseZeroGrowthDone(recordMap, keys, keepKey = null) {
  let cleared = 0;
  for (const k of new Set(keys || [])) {
    if (!k || k === keepKey) continue;
    const rec = recordMap?.[k];
    if (rec && rec.at) {
      delete rec.at;
      cleared++;
    }
  }
  return cleared;
}

/** 按当前队伍成员自动选择采集路线：有纳西妲优先纳西妲路线；无纳西妲只用普通路线；识别失败优先普通路线 */
export function chooseRoutesByParty({ nahidaPaths = [], plainPaths = [], partyNames = null } = {}) {
  const known = Array.isArray(partyNames);
  const hasNahida = known && partyNames.some((n) => /纳西妲|草神/.test(String(n || '')));
  if (!known) {
    const usePaths = plainPaths.length ? plainPaths : nahidaPaths;
    return { usePaths, mode: 'unknown', partyKnown: false, hasNahida: false, note: '队伍识别失败，按无纳西妲处理（优先普通路线）' };
  }
  if (hasNahida) {
    return {
      usePaths: nahidaPaths.length ? nahidaPaths : plainPaths,
      mode: 'nahida', partyKnown: true, hasNahida: true,
      note: nahidaPaths.length ? '检测到队伍有纳西妲，优先纳西妲采集路线' : '检测到队伍有纳西妲，但没有纳西妲专用路线，改用普通路线',
    };
  }
  return {
    usePaths: plainPaths,
    mode: 'plain', partyKnown: true, hasNahida: false,
    note: plainPaths.length ? '未检测到纳西妲，只用普通路线' : '未检测到纳西妲，且没有普通路线',
  };
}
