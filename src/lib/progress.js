// lib/progress.js —— 自动读取角色当前进度（BGI characterDevelopmentTask）
// 纯规范化函数可单测；readCharacterProfile 只负责调用 BGI 宿主对象。
//
// 依赖 BetterGI ≥ 0.66.0 暴露的 characterDevelopmentTask.GetCharacter(name, categories)。
// 用法参考未合并 PR #3496（GenshinCultivationPlanner）core/character-profile.js。

const TALENT_MAX = 10;

function intValue(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

function textValue(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function talentLevel(v) {
  const n = intValue(v);
  if (n === null) return null;
  // 命座加成后可能显示 11~15，材料只算到 10 级（再往上不吃材料）
  return Math.max(1, Math.min(TALENT_MAX, n));
}

/**
 * 把 BGI CharacterDevelopmentResult 规范化为普通对象。
 * 字段名兼容 PascalCase（ClearScript 默认）与 camelCase。
 * @param {object} raw BGI 返回对象
 * @param {string} expectedName 期望角色名
 */
export function normalizeCharacterProfile(raw, expectedName) {
  if (!raw) throw new Error(`BetterGI 未返回角色「${expectedName}」的档案`);
  const name = textValue(raw.CharacterName ?? raw.characterName);
  if (!name) throw new Error('角色档案缺少 CharacterName');
  if (expectedName && name !== expectedName) {
    throw new Error(`角色档案返回「${name}」，与所选角色「${expectedName}」不一致`);
  }
  const level = intValue(raw.Level ?? raw.level);
  const levelLimit = intValue(raw.LevelLimit ?? raw.levelLimit);
  if (level === null || levelLimit === null) {
    throw new Error(`角色「${name}」档案缺少等级或等级上限（Level=${raw.Level}/${raw.level}）`);
  }
  const atk = intValue(raw.AttackLevel ?? raw.attackLevel);
  const skl = intValue(raw.SkillLevel ?? raw.skillLevel);
  const bst = intValue(raw.BurstLevel ?? raw.burstLevel);
  if (atk === null || skl === null || bst === null) {
    throw new Error(`角色「${name}」档案缺少天赋等级`);
  }
  const weaponName = textValue(raw.WeaponName ?? raw.weaponName);
  const weaponLevel = intValue(raw.WeaponLevel ?? raw.weaponLevel);
  const weaponLevelLimit = intValue(raw.WeaponLevelLimit ?? raw.weaponLevelLimit);
  return {
    characterName: name,
    level,
    levelLimit,
    weapon: weaponName ? {
      name: weaponName,
      level: weaponLevel,
      levelLimit: weaponLevelLimit,
    } : null,
    talents: {
      normal: talentLevel(atk),
      skill: talentLevel(skl),
      burst: talentLevel(bst),
    },
  };
}

function getCharacterService() {
  try {
    if (typeof characterDevelopmentTask !== 'undefined' && characterDevelopmentTask) return characterDevelopmentTask;
  } catch { /* 宿主对象不存在 */ }
  return null;
}

/**
 * 调 BGI 读取单个角色的实际进度；失败直接抛错（由 main 中止本次运行）。
 * @param {string} characterName
 * @param {object} service 可注入，单测用
 */
export async function readCharacterProfile(characterName, service = getCharacterService()) {
  if (!service || typeof service.GetCharacter !== 'function') {
    throw new Error('当前 BetterGI 未提供 characterDevelopmentTask.GetCharacter()；需要 BetterGI ≥ 0.66.0（建议 0.68.0+）');
  }
  let raw;
  try {
    raw = await service.GetCharacter(characterName, '属性;武器;天赋');
  } catch (e) {
    const msg = e?.message ?? String(e);
    let hint = '';
    if (/当前获取焦点的窗口不是原神|无法获取原神窗口焦点|未能获取原神窗口焦点|锁屏/.test(msg)) {
      hint = '（请解锁电脑并把原神切到前台后重试）';
    } else if (/OCR|识别|读取.*(角色|等级|武器|天赋)/i.test(msg)) {
      hint = '（文字识别异常：请确认 BetterGI 已开启 OCR V6）';
    } else if (/Sequence contains no matching element/i.test(msg)) {
      hint = '（BGI 头像识别库可能未收录该角色，如 BGI 0.68 未收录 7.3 的安娜丝塔夏/达妮卡；请升级 BGI，或在计划里写 当前等级/当前上限>目标等级 与 当前天赋>目标天赋 作为回退）';
    }
    throw new Error(`读取角色「${characterName}」进度失败：${msg}${hint}`);
  }
  return normalizeCharacterProfile(raw, characterName);
}

/** 批量读进度，返回 { [角色名]: profile }；任一失败即抛错（不猜测、不退回手填） */
export async function readProgressMap(names, service = getCharacterService()) {
  const out = {};
  for (const name of names) {
    out[name] = await readCharacterProfile(name, service);
  }
  return out;
}
