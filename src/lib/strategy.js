// lib/strategy.js —— 战斗策略选择（纯逻辑，可单测）
//
// 遵守 BGI 流程：
//   · 默认使用本仓库的 `全角色场景通用`（JSON），以显式文件名 `全角色场景通用.json` 传给 BGI；
//   · 显式填 `沿用BGI` 才不传策略、完全跟随 BGI 自己的配置；
//   · 自定义策略文件不存在时告警并退回沿用 BGI，不硬用不存在的文件；
//   · 对已知的 `全角色场景通用` 不因文件探测失败而放弃传 .json —— BGI 0.68 的
//     strategyFile 探测在脚本里可能不可靠，必须显式传路径，否则 BGI 会按策略名拼成 .txt。
export const OUR_STRATEGY = '全角色场景通用';

/** 是否 Windows 绝对路径（盘符或 UNC） */
export function isAbsolutePathLike(p) {
  const s = String(p || '');
  return /^[a-zA-Z]:[\\/]/.test(s) || /^\\\\/.test(s);
}

/** 从 BGI 默认 CombatStrategyPath（Global.Absolute 生成）提取 User\AutoFight 根目录，统一为正斜杠并带结尾 / */
export function extractAutoFightRoot(defaultStrategyPath) {
  const p = String(defaultStrategyPath || '').replace(/\\/g, '/');
  if (!p) return '';
  const low = p.toLowerCase();
  const key = '/autofight/';
  const idx = low.lastIndexOf(key);
  if (idx >= 0) return p.slice(0, idx + key.length);
  if (low.endsWith('/autofight')) return p + '/';
  const slash = p.lastIndexOf('/');
  return slash > 0 ? p.slice(0, slash + 1) : '';
}

/** 相对策略引用补成 User\AutoFight 下的绝对路径：BGI 0.68 首领校验直接 File.Exists，不接受相对名 */
export function toAbsoluteStrategyRef(ref, autoFightRoot) {
  const r = String(ref || '').trim();
  if (!r) return '';
  if (isAbsolutePathLike(r)) return r.replace(/\\/g, '/');
  const rel = r.replace(/\\/g, '/').replace(/^\.\//, '');
  const base = String(autoFightRoot || '').replace(/\\/g, '/');
  if (!base) return rel;
  return base.endsWith('/') ? base + rel : base + '/' + rel;
}

/** 把绝对/相对路径还原成 strategyFile（LimitedFile）能接受的、相对 User\AutoFight 的路径 */
export function toRelativeAutoFightPath(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const m = s.match(/\/autofight\/(.*)$/i);
  if (m) return m[1];
  if (/^[a-zA-Z]:\//.test(s)) return s.replace(/^[a-zA-Z]:\/+/, '');
  return s.replace(/^\.\//, '');
}

/**
 * @param {string} requestedRaw 脚本设置 combatStrategyName 原始值
 * @param {(name:string)=>(boolean|null)} existsFn 策略文件是否存在（null=无法判断）
 * @param {(name:string)=>string} refFn 生成给 BGI 的显式策略引用（如 全角色场景通用.json）
 * @returns {{name:string, ref:string, missing:string|null, warning:string}}
 */
export function resolveStrategy(requestedRaw, existsFn, refFn) {
  const raw = String(requestedRaw ?? '').trim();
  if (raw === '沿用BGI' || raw === '沿用 BGI') {
    return { name: '', ref: '', missing: null, warning: '' };
  }
  const want = raw || OUR_STRATEGY;
  const exists = typeof existsFn === 'function' ? existsFn(want) : null;

  if (want === OUR_STRATEGY) {
    const ref = typeof refFn === 'function' ? refFn(want) : want + '.json';
    return {
      name: want,
      ref: ref || want + '.json',
      missing: null,
      // 文件探测在 BGI 0.68 里可能误报，仍显式传 .json；只有明确 false 才提醒，不阻止
      warning: exists === false
        ? `未检测到 User\AutoFight\${want}.json，仍会显式传 ${want}.json 给 BGI；若报策略不存在，请从仓库 产出\全角色场景通用.json 复制过去。`
        : '',
    };
  }

  if (exists === false) {
    return {
      name: '', ref: '', missing: want,
      warning: `战斗策略「${want}」不在 User\AutoFight（应为 ${want}.json）；已暂时沿用 BGI 自己的战斗策略配置。`,
    };
  }
  const ref = typeof refFn === 'function' ? refFn(want) : want;
  return { name: want, ref: ref || want, missing: null, warning: '' };
}
