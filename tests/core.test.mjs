// 纯逻辑离线单测（Node 运行，无需游戏）
// 运行：node tests/core.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as P from '../src/lib/planner.js';
import * as R from '../src/lib/routes.js';
import * as PR from '../src/lib/progress.js';
import { toCounts } from '../src/lib/inventory.js';
import { buildTriggerPlan, applyTriggerPlan } from '../src/lib/triggers.js';
import { domainResinFields, describeResinPolicy } from '../src/lib/resin.js';
import { resolveStrategy, OUR_STRATEGY, extractAutoFightRoot, toAbsoluteStrategyRef, toRelativeAutoFightPath } from '../src/lib/strategy.js';
import { applyStrategy } from '../src/lib/executor.js';
import * as ST from '../src/lib/store.js';

const D = fileURLToPath(new URL('../src/data/', import.meta.url)).replace(/[\\/]+$/, '');
const characters = JSON.parse(fs.readFileSync(D + '/characters.json', 'utf8')).characters;
const weapons = JSON.parse(fs.readFileSync(D + '/weapons.json', 'utf8')).weapons;
const materials = JSON.parse(fs.readFileSync(D + '/materials.json', 'utf8')).materials;
const recipes = JSON.parse(fs.readFileSync(D + '/crafting-recipes.json', 'utf8'));
const bossMap = JSON.parse(fs.readFileSync(D + '/boss-map.json', 'utf8')).map;
const monsterMap = JSON.parse(fs.readFileSync(D + '/monster-map.json', 'utf8')).map;
const domains = JSON.parse(fs.readFileSync(D + '/domains.json', 'utf8'));
const artifactsDoc = JSON.parse(fs.readFileSync(D + '/artifacts.json', 'utf8'));
const buildsDoc = JSON.parse(fs.readFileSync(D + '/builds.json', 'utf8'));
const data = { characters, weapons, materials, recipes, bossMap, artifacts: artifactsDoc.sets, builds: buildsDoc.characters };

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e.message); }
};
const tAsync = async (name, fn) => {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e.message); }
};

const dateForWeekday = (want) => {
  const d = new Date('2026-12-20T04:00:00Z');
  for (let i = 0; i < 14; i++) {
    const x = new Date(d.getTime() + i * 86400000);
    if (P.serverWeekday(x) === want) return x;
  }
  throw new Error('bad weekday ' + want);
};

const progressOf = (over = {}) => ({
  characterName: '测试', level: 1, levelLimit: 20,
  weapon: null, talents: { normal: 1, skill: 1, burst: 1 }, ...over,
});

console.log('== 1. 7.3 数据 / 需求汇总');
t('数据含 7.3 角色/武器/材料', () => {
  assert.ok(characters['安娜丝塔夏']);
  assert.ok(characters['达妮卡']);
  assert.ok(weapons['银昼']);
  for (const m of ['妖精绿艾', '破碎的稳定锚', '破损的燧石', '光溢幻象的冠冕', '雪结片心', '雪结镜心', '雪结无明心']) {
    assert.ok(materials[m], '缺材料 ' + m);
  }
  assert.equal(bossMap['破损的燧石'].boss, '嵌合海盘兽');
  assert.equal(bossMap['破碎的稳定锚'].boss, '浪涛锚定者');
  assert.equal(monsterMap['雪结片心'].enemy, '无智的凝冰体');
  assert.ok(domains.entrances.includes('荒坠的圣迹'));
  assert.ok(domains.entrances.includes('妄念的创痕'));
});

t('安娜丝塔夏 60/60 → 90（不含武器）需求正确', () => {
  const prof = progressOf({ characterName: '安娜丝塔夏', level: 60, levelLimit: 60 });
  const { targets, warnings } = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [1, 1, 1], weapon: null }], { 安娜丝塔夏: prof });
  assert.deepEqual(warnings, []);
  // 60/60→90：只做 60/70/80 三阶
  assert.equal(targets['妖精绿艾'], 30 + 45 + 60);
  assert.equal(targets['破碎的稳定锚'], 8 + 12 + 20);
  assert.equal(targets['哀叙冰玉块'], 3 + 6);
  assert.equal(targets['哀叙冰玉'], 6);
  assert.equal(targets['嵌合种'], undefined, '60 之前已完成的阶段不应计入');
  assert.equal(targets['并生嵌合胞'], 18);
  assert.equal(targets['源生嵌合体'], 12 + 24);
  // 通用材料被剔除
  assert.equal(targets['摩拉'], undefined);
  assert.equal(targets['智识之冕'], undefined);
  assert.equal(targets['大英雄的经验'], undefined);
});

t('安娜丝塔夏 1→90 突破总量 + 天赋 9/9/9 + 银昼 1→90', () => {
  const prof = progressOf({ characterName: '安娜丝塔夏', level: 1, levelLimit: 20 });
  const profW = progressOf({ characterName: '安娜丝塔夏', level: 1, levelLimit: 20, weapon: { name: '银昼', level: 1, levelLimit: 20 } });
  const { targets } = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [9, 9, 9], weapon: { name: '银昼', level: 90 } }], { 安娜丝塔夏: profW });
  assert.equal(targets['妖精绿艾'], 168);
  assert.equal(targets['破碎的稳定锚'], 46);
  assert.equal(targets['哀叙冰玉碎屑'], 1);
  assert.equal(targets['哀叙冰玉断片'], 9);
  assert.equal(targets['哀叙冰玉块'], 9);
  assert.equal(targets['哀叙冰玉'], 6);
  // 1→9/9/9：教导9 指引63 哲学66；9→10 的哲学不产生
  assert.equal(targets['「慈爱」的教导'], 9);
  assert.equal(targets['「慈爱」的指引'], 63);
  assert.equal(targets['「慈爱」的哲学'], 66);
  // 周本材料只算缺口（进入 targets，后面只报告）
  assert.equal(targets['光溢幻象的冠冕'], 12);
  // 怪物：突破 18/30/36 + 天赋 18/66/57
  assert.equal(targets['嵌合种'], 36);
  assert.equal(targets['并生嵌合胞'], 96);
  assert.equal(targets['源生嵌合体'], 93);
  // 银昼专武材料
  assert.equal(targets['凛雪帝皇的复生'], 5);
  assert.equal(targets['凛雪帝皇的庆仪'], 14);
  assert.equal(targets['凛雪帝皇的悲恤'], 14);
  assert.equal(targets['凛雪帝皇的辞决'], 6);
  assert.equal(targets['雪结片心'], 23);
  assert.equal(targets['雪结镜心'], 27);
  assert.equal(targets['雪结无明心'], 41);
  // 武器精英怪也吃幻造（与角色怪物合并）
  assert.equal(targets['幻造萤屑'], 15);
  assert.equal(targets['幻造裂晶'], 23);
  assert.equal(targets['幻造晶鳞石'], 27);
  assert.equal(targets['摩拉'], undefined);
  assert.equal(targets['智识之冕'], undefined);
  // 无武器时不算武器材料
  const noW = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [1, 1, 1], weapon: null }], { 安娜丝塔夏: prof });
  assert.equal(noW.targets['银昼'], undefined);
  assert.equal(noW.targets['雪结片心'], undefined);
});

t('达妮卡 1→90 天赋 10/10/10 全量正确', () => {
  const prof = progressOf({ characterName: '达妮卡', level: 1, levelLimit: 20 });
  const { targets } = P.buildTargets(data, [{ character: '达妮卡', level: 90, talents: [10, 10, 10], weapon: null }], { 达妮卡: prof });
  assert.equal(targets['植绒草'], 168);
  assert.equal(targets['破损的燧石'], 46);
  assert.equal(targets['最胜紫晶碎屑'], 1);
  assert.equal(targets['最胜紫晶断片'], 9);
  assert.equal(targets['最胜紫晶块'], 9);
  assert.equal(targets['最胜紫晶'], 6);
  assert.equal(targets['「荣光」的教导'], 9);
  assert.equal(targets['「荣光」的指引'], 63);
  assert.equal(targets['「荣光」的哲学'], 114);
  assert.equal(targets['扭曲的枯枝'], 18);
  assert.equal(targets['幻造萤屑'], 18 + 18);
  assert.equal(targets['幻造裂晶'], 30 + 66);
  assert.equal(targets['幻造晶鳞石'], 36 + 93);
  assert.equal(targets['智识之冕'], undefined);
  assert.equal(targets['摩拉'], undefined);
});

console.log('== 2. 突破状态与天赋阶段');
t('突破状态看等级上限，不靠数字猜', () => {
  const p80 = progressOf({ level: 80, levelLimit: 80 });
  const p80a = progressOf({ level: 80, levelLimit: 90 });
  const r1 = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [1, 1, 1] }], { 安娜丝塔夏: p80 });
  const r2 = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [1, 1, 1] }], { 安娜丝塔夏: p80a });
  assert.equal(r1.targets['破碎的稳定锚'], 20);
  assert.equal(r1.targets['妖精绿艾'], 60);
  assert.deepEqual(r2.targets, {}, '80/90 已突破过 80，只差等级不需要突破材料');
});

t('目标低于当前不回退算材料（81/90→80、天赋 1/10/10→1/9/9）', () => {
  assert.deepEqual(P.ascensionStagesBetween(90, 80), { from: 6, to: 6 });
  const prof = progressOf({
    characterName: '迪奥娜', level: 81, levelLimit: 90,
    talents: { normal: 1, skill: 10, burst: 10 },
  });
  const { targets, warnings } = P.buildTargets(data, [{ character: '迪奥娜', level: 80, talents: [1, 9, 9] }], { 迪奥娜: prof });
  assert.deepEqual(targets, {}, '不应生成任何回退材料');
  assert.ok(warnings.some((w) => /低于当前/.test(w)), '应提示目标低于当前');
});

t('武器目标低于当前不回退算材料', () => {
  const prof = progressOf({ characterName: '迪奥娜', level: 81, levelLimit: 90, weapon: { name: '白雨心弦', level: 20, levelLimit: 20 } });
  const { targets, warnings } = P.buildTargets(data, [{ character: '迪奥娜', level: 90, talents: [1, 1, 1], weapon: { name: '白雨心弦', level: 10 } }], { 迪奥娜: prof });
  assert.equal(targets['雪结片心'], undefined);
  assert.equal(targets['「自由」的哲学'], undefined);
  assert.ok(warnings.some((w) => /武器.*低于当前/.test(w)));
});

t('天赋从当前等级→目标只算差值', () => {
  const prof = progressOf({ characterName: '安娜丝塔夏', talents: { normal: 6, skill: 6, burst: 1 } });
  const { targets } = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 60, talents: [9, 9, 1] }], { 安娜丝塔夏: prof });
  // 每项 6→9：lv7-9 只用哲学 4+6+12=22；不包含 1→6 的教导/指引
  assert.equal(targets['「慈爱」的教导'], undefined);
  assert.equal(targets['「慈爱」的指引'], undefined);
  assert.equal(targets['「慈爱」的哲学'], 44);
  assert.equal(targets['光溢幻象的冠冕'], 8); // (1+1+2)*2
});

console.log('== 3. 缺口与 3:1 合成折算');
t('库存读出 0 / 满足 / 缺口', () => {
  const targets = { 嵌合种: 10, 并生嵌合胞: 5, 源生嵌合体: 3 };
  const snapshot = { 嵌合种: 10, 并生嵌合胞: 7, 源生嵌合体: 1 };
  const { shortfall, satisfied, unknown } = P.computeShortfall(data, targets, snapshot);
  assert.deepEqual(unknown, []);
  assert.equal(shortfall['嵌合种'], undefined);
  assert.equal(shortfall['并生嵌合胞'], undefined);
  assert.equal(shortfall['源生嵌合体'], 2);
  assert.equal(satisfied['嵌合种'], 10);
});

t('同系列 3:1 合成抵扣：低阶够 → 高阶缺口为 0', () => {
  const targets = { 源生嵌合体: 1 };
  const snapshot = { 嵌合种: 9, 并生嵌合胞: 0, 源生嵌合体: 0 };
  const { shortfall } = P.computeShortfall(data, targets, snapshot);
  assert.deepEqual(shortfall, {});
});

t('同系列 3:1 合成抵扣：低阶不够时保留缺口', () => {
  const targets = { 源生嵌合体: 1, 并生嵌合胞: 1 };
  const snapshot = { 嵌合种: 3, 并生嵌合胞: 0, 源生嵌合体: 0 };
  // 3 低 → 1 中（满足并生），源生仍缺 1
  const { shortfall } = P.computeShortfall(data, targets, snapshot);
  assert.equal(shortfall['并生嵌合胞'], undefined);
  assert.equal(shortfall['源生嵌合体'], 1);
});

t('合成只覆盖同系列（天赋书/武器材料），元素晶石不折算', () => {
  const targets = { 哀叙冰玉: 1 };
  const snapshot = { 哀叙冰玉碎屑: 100, 哀叙冰玉断片: 100, 哀叙冰玉块: 100, 哀叙冰玉: 0 };
  const { shortfall } = P.computeShortfall(data, targets, snapshot);
  assert.equal(shortfall['哀叙冰玉'], 1);
  // 天赋书合成
  const t2 = { '「慈爱」的哲学': 1 };
  const s2 = { '「慈爱」的教导': 9, '「慈爱」的指引': 0, '「慈爱」的哲学': 0 };
  assert.deepEqual(P.computeShortfall(data, t2, s2).shortfall, {});
});

t('识别失败（null/缺失）不当作 0', () => {
  const targets = { 妖精绿艾: 10, 破碎的稳定锚: 2 };
  const { shortfall, unknown } = P.computeShortfall(data, targets, { 妖精绿艾: null });
  assert.ok(unknown.includes('妖精绿艾'));
  assert.ok(unknown.includes('破碎的稳定锚'));
  assert.equal(shortfall['妖精绿艾'], undefined);
  assert.equal(shortfall['破碎的稳定锚'], undefined);
});

t('背包读数 -1/-2 语义（inventory.toCounts）', () => {
  const { counts, unknown } = toCounts(['a', 'b', 'c', 'd'], { a: 5, b: -1, c: -2 });
  assert.equal(counts.a, 5);
  assert.equal(counts.b, 0);
  assert.equal(counts.c, null);
  assert.equal(counts.d, 0);
  assert.deepEqual(unknown, ['c']);
});

t('expandCraftingNames 覆盖整条合成链', () => {
  const names = P.expandCraftingNames(['源生嵌合体'], data);
  assert.ok(names.includes('嵌合种') && names.includes('并生嵌合胞') && names.includes('源生嵌合体'));
  const w = P.expandCraftingNames(['雪结无明心'], data);
  assert.ok(w.includes('雪结片心') && w.includes('雪结镜心'));
  assert.ok(!w.includes('英灵之躯'), '不应跨系列');
});

console.log('== 4. 秘境开放日 / 周日系列 / 只报告项');
t('开放日判断（按 UTC+8 服务器星期）', () => {
  const ciai = materials['「慈爱」的教导'];
  assert.equal(P.isMaterialOpenToday(ciai, dateForWeekday('周一')).open, true);
  assert.equal(P.isMaterialOpenToday(ciai, dateForWeekday('周二')).open, false);
  assert.equal(P.isMaterialOpenToday(ciai, dateForWeekday('周日')).open, true);
  const rong = materials['「荣光」的教导'];
  assert.equal(P.isMaterialOpenToday(rong, dateForWeekday('周三')).open, true);
  assert.equal(P.isMaterialOpenToday(rong, dateForWeekday('周一')).open, false);
  assert.equal(P.isMaterialOpenToday(rong, dateForWeekday('周日')).open, true);
});

t('周日同一入口的两个系列分开排任务并带 SundaySelectedValue', () => {
  const shortfall = { '「慈爱」的哲学': 4, '「荣光」的哲学': 4 };
  const r = P.buildTasks(data, shortfall, { resinBudget: 200, today: dateForWeekday('周日'), bossMap });
  const ds = r.tasks.filter((x) => x.type === 'domain');
  assert.equal(ds.length, 2);
  const vals = ds.map((x) => String(x.sundaySelectedValue)).sort();
  assert.deepEqual(vals, ['1', '3']);
  for (const d of ds) {
    assert.equal(d.domain, '荒坠的圣迹');
    assert.ok(domains.entrances.includes(d.domain));
    assert.ok(d.runs > 0);
  }
});

t('非开放日只跳过不开的秘境', () => {
  const shortfall = { '「慈爱」的哲学': 4, '「荣光」的哲学': 4 };
  const r = P.buildTasks(data, shortfall, { resinBudget: 200, today: dateForWeekday('周一'), bossMap });
  const ds = r.tasks.filter((x) => x.type === 'domain');
  assert.equal(ds.length, 1);
  assert.equal(ds[0].sundaySelectedValue, '1');
  assert.ok(r.skipped.some((s) => s.material === '「荣光」的哲学' && /不开/.test(s.reason)));
});

t('元素晶石 / 周本材料只报告不排执行', () => {
  const shortfall = { 哀叙冰玉: 6, 光溢幻象的冠冕: 2, 妖精绿艾: 168, 破碎的稳定锚: 46 };
  const r = P.buildTasks(data, shortfall, { resinBudget: 400, today: dateForWeekday('周一'), bossMap, resinBudget: 400 });
  assert.ok(!r.tasks.some((x) => x.materials?.some((m) => m.name === '哀叙冰玉' || m.name === '光溢幻象的冠冕')));
  assert.ok(r.skipped.some((s) => s.material === '哀叙冰玉' && /只报告/.test(s.reason)));
  assert.ok(r.skipped.some((s) => s.material === '光溢幻象的冠冕' && /手动/.test(s.reason)));
  // Boss 用 40 体/次
  const b = r.tasks.find((x) => x.type === 'boss');
  assert.equal(b.bossMaterial, '破碎的稳定锚');
  assert.equal(b.bossName, '浪涛锚定者');
  assert.equal(b.resin, b.runs * 40);
  // 缺首领映射 / BGI 不支持的新首领 → 跳过不猜
  const r2 = P.buildTasks(data, { 兽境王器: 4 }, { today: dateForWeekday('周一'), bossMap });
  assert.equal(r2.tasks.length, 0);
  assert.ok(r2.skipped.some((s) => /首领/.test(s.reason)));
  // 运行期自动发现 BGI 不支持的首领：映射仍保留，本次运行传入 unsupportedBossNames 才跳过（下次运行自动重试）
  const bossShort = { 破损的燧石: 46 };
  const rNormal = P.buildTasks(data, bossShort, { today: dateForWeekday('周一'), bossMap });
  assert.equal(rNormal.tasks.filter((x) => x.type === 'boss').length, 1);
  const rUnsup = P.buildTasks(data, bossShort, { today: dateForWeekday('周一'), bossMap, unsupportedBossNames: ['嵌合海盘兽'] });
  assert.equal(rUnsup.tasks.filter((x) => x.type === 'boss').length, 0);
  assert.ok(rUnsup.skipped.some((s) => s.material === '破损的燧石' && /BGI 当前不支持首领「嵌合海盘兽」/.test(s.reason) && /下次运行/.test(s.reason)));
});

t('体力预算截断且不超预算', () => {
  const shortfall = { '「慈爱」的哲学': 300, 破碎的稳定锚: 46, 植绒草: 168 };
  const r = P.buildTasks(data, shortfall, { resinBudget: 40, today: dateForWeekday('周日'), bossMap });
  assert.ok(r.resinPlanned <= 40);
  const partial = r.tasks.filter((x) => x.resin > 0);
  assert.ok(partial.length >= 1);
});

console.log('== 5. 路线 / CD / 安全');
t('无已订阅路线时报告而不猜', () => {
  const idx = R.indexRoutes([]);
  const hit = R.routesForMaterial(idx, '妖精绿艾', materials['妖精绿艾'], monsterMap);
  assert.equal(hit.matched, false);
  // 有路线才能匹配
  const idx2 = R.indexRoutes(['AutoPathing/地方特产/至冬/妖精绿艾/作者/1.json']);
  const hit2 = R.routesForMaterial(idx2, '妖精绿艾', materials['妖精绿艾'], monsterMap);
  assert.equal(hit2.matched, true);
  const hit3 = R.routesForMaterial(idx2, '嵌合种', materials['嵌合种'], monsterMap);
  assert.equal(hit3.matched, false);
});

t('路线 CD / 拉黑 / 结果分类', () => {
  const routes = {};
  const now = Date.now();
  const p1 = '/x/1.json', p2 = '/x/2.json';
  const k1 = R.routeKey(p1, null), k2 = R.routeKey(p2, null);
  R.markDone(routes, k1, p1, 10000, { material: '妖精绿艾' });
  const st = R.isReady(routes, k1, 48, now + 1000);
  assert.equal(st.ready, false);
  assert.equal(R.isReady(routes, k1, 48, now + 49 * 3600 * 1000).ready, true);
  R.markStuck(routes, k2, p2, 1000);
  const picked = R.pickRunnable([p1, p2], routes, () => null, 48, 8, now + 1000, { skipStuckDays: 3 });
  assert.equal(picked.picked.length, 0, '一条在 CD、一条被拉黑');
  assert.equal(R.classifyRouteOutcome({ routeOk: false, costMs: 10000 }).failed, true);
  assert.equal(R.classifyRouteOutcome({ routeOk: false, costMs: 10000 }).blacklist, false);
  const aborted = R.classifyRouteOutcome({ routeOk: true, costMs: 500 });
  assert.equal(aborted.status, 'aborted');
  assert.equal(aborted.blacklist, false);
  const slow = R.classifyRouteOutcome({ routeOk: true, costMs: 600000, stuckMs: 8 * 60 * 1000 });
  assert.equal(slow.status, 'slow');
  assert.equal(slow.blacklist, false);
  assert.equal(R.classifyRouteOutcome({ routeOk: true, costMs: 60000 }).status, 'ok');
  // 连续 2 次失败才拉黑；成功一次清掉计数与 stuckAt
  const frMap = {};
  const f1 = R.markRouteFailure(frMap, 'r1', 'p1', 1000);
  assert.equal(f1.failCount, 1);
  assert.equal(f1.blacklisted, false);
  assert.equal(frMap.r1.stuckAt, undefined);
  const f2 = R.markRouteFailure(frMap, 'r1', 'p1', 1000);
  assert.equal(f2.failCount, 2);
  assert.equal(f2.blacklisted, true);
  assert.ok(frMap.r1.stuckAt);
  R.markDone(frMap, 'r1', 'p1', 2000);
  assert.equal(frMap.r1.stuckAt, null);
  assert.equal(frMap.r1.failCount, 0);
  // 0 增长批次释放非黑名单路线的完成 CD
  const cleared = R.releaseZeroGrowthDone(routes, [k1, k2], k2);
  assert.equal(cleared, 1);
  assert.equal(routes[k1].at, undefined);
  // 自动按队伍成员选路线
  const cNah = R.chooseRoutesByParty({ nahidaPaths: ['n1', 'n2'], plainPaths: ['p1'], partyNames: ['纳西妲', '钟离', '夜兰'] });
  assert.deepEqual(cNah.usePaths, ['n1', 'n2']);
  assert.equal(cNah.hasNahida, true);
  const cPlain = R.chooseRoutesByParty({ nahidaPaths: ['n1'], plainPaths: ['p1', 'p2'], partyNames: ['那维莱特', '芙宁娜'] });
  assert.deepEqual(cPlain.usePaths, ['p1', 'p2']);
  assert.equal(cPlain.hasNahida, false);
  const cUnknown = R.chooseRoutesByParty({ nahidaPaths: ['n1'], plainPaths: ['p1'], partyNames: null });
  assert.deepEqual(cUnknown.usePaths, ['p1']);
  assert.equal(cUnknown.partyKnown, false);
  const rr = R.releaseZeroGrowthDone({ a: { at: 1 }, b: { at: 2 } }, ['a', 'b'], 'a');
  assert.equal(rr, 1);
  // 同分片多条 CD 必须一起落盘（旧版 markDone 记录无 shard 字段，连续写只会留最后一条）
  const writes = [];
  globalThis.file = { writeTextSync(p, text) { writes.push([p, text]); return true; } };
  const pA = 'AutoPathing/地方特产/至冬/植绒草/作者A/01.json';
  const pB = 'AutoPathing/地方特产/至冬/植绒草/作者B/02.json';
  const sameShard = { a: { at: 1, path: pA }, b: { at: 2, path: pB } };
  ST.saveRouteShard(sameShard, 'a', pA);
  const saved = JSON.parse(writes.at(-1)[1]);
  assert.deepEqual(Object.keys(saved).sort(), ['a', 'b']);
  assert.equal(saved.a.shard, '植绒草');
  assert.equal(saved.b.shard, '植绒草');
  delete globalThis.file;
});

t('触发器一次性装配（自动拾取+跳过不互相顶掉）', () => {
  const plan = buildTriggerPlan({ autoPick: true, autoSkip: true });
  assert.deepEqual(plan.map((x) => x.name), ['AutoPick', 'AutoSkip']);
  const added = [];
  const disp = { clearAllTriggers() {}, addTrigger(x) { added.push(x.name); }, addTimer() { throw new Error('应使用 addTrigger'); } };
  class RT { constructor(n, c) { this.name = n; this.config = c; } }
  const r = applyTriggerPlan(disp, plan, RT);
  assert.equal(r.append, true);
  assert.deepEqual(added, ['AutoPick', 'AutoSkip']);
});

t('树脂策略默认只自动用浓缩+原粹', () => {
  const f = domainResinFields(3, { allowFragileResin: false, useTransientResin: false });
  assert.equal(f.specifyResinUse, false);
  const f2 = domainResinFields(2, { allowFragileResin: true, useTransientResin: false });
  assert.equal(f2.specifyResinUse, true);
  assert.deepEqual(f2.resinPriorityList, ['浓缩树脂', '原粹树脂', '脆弱树脂']);
  assert.match(describeResinPolicy({}), /自动/);
});

t('策略路径必须补全为 User\\AutoFight 绝对路径（BGI 0.68 首领校验直接 File.Exists）', () => {
  const root = extractAutoFightRoot('C:\\Program Files\\BetterGI\\BetterGI\\User\\AutoFight\\根据队伍自动选择.txt');
  assert.equal(root, 'C:/Program Files/BetterGI/BetterGI/User/AutoFight/');
  assert.equal(extractAutoFightRoot('C:/x/User/AutoFight/群友/foo.json'), 'C:/x/User/AutoFight/');
  assert.equal(extractAutoFightRoot(''), '');
  const abs = toAbsoluteStrategyRef(OUR_STRATEGY + '.json', root);
  assert.equal(abs, 'C:/Program Files/BetterGI/BetterGI/User/AutoFight/全角色场景通用.json');
  // 已经是绝对路径不再重复拼接
  assert.equal(toAbsoluteStrategyRef(abs, root), abs);
  // 无基准目录时退回相对名（不把反斜杠混进去）
  assert.equal(toAbsoluteStrategyRef(OUR_STRATEGY + '.json', ''), OUR_STRATEGY + '.json');
  // 给 strategyFile 探测前要剥回相对路径，否则 LimitedFile 判越界返回 false
  assert.equal(toRelativeAutoFightPath(abs), OUR_STRATEGY + '.json');
  assert.equal(toRelativeAutoFightPath('C:\\Program Files\\BetterGI\\BetterGI\\User\\AutoFight\\群友\\a.json'), '群友/a.json');
});

t('脚本设置策略：默认用我们的 JSON，探测误报也不放弃 .json；显式沿用BGI 才不传', () => {
  const existsTrue = () => true;
  const refFn = (n) => n + '.json';
  const def = resolveStrategy('', existsTrue, refFn);
  assert.equal(def.name, OUR_STRATEGY);
  assert.equal(def.ref, OUR_STRATEGY + '.json');
  const exp = resolveStrategy(OUR_STRATEGY, existsTrue, refFn);
  assert.equal(exp.name, OUR_STRATEGY);
  assert.equal(exp.ref, OUR_STRATEGY + '.json');
  // 显式沿用 BGI = 不传策略
  const bgi = resolveStrategy('沿用BGI', existsTrue, refFn);
  assert.equal(bgi.name, '');
  assert.equal(bgi.ref, '');
  // 探测误报不存在：仍然传 全角色场景通用.json，只给提示，不退回 BGI
  const miss = resolveStrategy('', () => false, refFn);
  assert.equal(miss.name, OUR_STRATEGY);
  assert.equal(miss.ref, OUR_STRATEGY + '.json');
  assert.equal(miss.missing, null);
  assert.match(miss.warning, /仍会显式传/);
  // 探测未知 → 正常传
  assert.equal(resolveStrategy(OUR_STRATEGY, () => null, refFn).ref, OUR_STRATEGY + '.json');
  // 自定义策略缺失 → 告警并退回沿用 BGI
  const customMiss = resolveStrategy('别人的策略', () => false, refFn);
  assert.equal(customMiss.name, '');
  assert.equal(customMiss.missing, '别人的策略');
});

t('applyStrategy 把带 .json 的显式引用写进已存在的 combatStrategyPath，不写 strategyName', () => {
  const param = { combatStrategyPath: 'C:/x/全角色场景通用.txt', strategyName: '' };
  const used = applyStrategy(param, { strategyName: OUR_STRATEGY, strategyRef: OUR_STRATEGY + '.json' });
  assert.equal(used, true);
  assert.equal(param.combatStrategyPath, OUR_STRATEGY + '.json');
  assert.equal(param.strategyName, '');
  // 没有属性时走兼容方法，也传带 .json 的引用
  const calls = [];
  const p2 = { setCombatStrategyPath(v) { calls.push(v); } };
  assert.equal(applyStrategy(p2, { strategyName: OUR_STRATEGY, strategyRef: OUR_STRATEGY + '.json' }), true);
  assert.deepEqual(calls, [OUR_STRATEGY + '.json']);
  // 留空 → 不动参数，沿用 BGI
  const p3 = { combatStrategyPath: 'old.txt' };
  assert.equal(applyStrategy(p3, { strategyName: '', strategyRef: '' }), false);
  assert.equal(p3.combatStrategyPath, 'old.txt');
});

console.log('== 6. 计划文本 / 自动进度读取');
t('parsePlanText 目标格式与旧写法兼容', () => {
  const r = P.parsePlanText('安娜丝塔夏 90 9/9/9 银昼 90\n达妮卡 90 9/9/9\n胡桃 60>90 6/6/6>9/9/9');
  assert.deepEqual(r.errors, []);
  assert.equal(r.plan.length, 3);
  assert.equal(r.plan[0].character, '安娜丝塔夏');
  assert.deepEqual(r.plan[0].talents, [9, 9, 9]);
  assert.deepEqual(r.plan[0].weapon, { name: '银昼', level: 90 });
  assert.equal(r.plan[1].weapon, null);
  assert.deepEqual(r.plan[1].talents, [9, 9, 9]);
  assert.equal(r.plan[2].level, 90);
  assert.deepEqual(r.plan[2].talents, [9, 9, 9]);
  const r2 = P.parsePlanText('胡桃 90 | 芙宁娜 80');
  assert.equal(r2.plan.length, 2);
  assert.deepEqual(r2.plan[1].talents, [1, 1, 1]);
});

t('parsePlanText 支持选择器武器语法（当前/不计算）', () => {
  const r = P.parsePlanText('安娜丝塔夏 90 9/9/9 武器=当前 90\n胡桃 90 9/9/9 武器=不计算\n凯亚 90 1/8/8');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.plan[0].weapon, { current: true, level: 90 });
  assert.equal(r.plan[1].weapon, null);
  assert.equal(r.plan[2].weapon, null);
  assert.ok(P.parsePlanText('胡桃 90 9/9/9 武器=当前').errors.length, '武器=当前 后缺等级');
});

t('buildTargets 武器=当前 按运行时佩戴武器计算', () => {
  const prof = progressOf({ characterName: '安娜丝塔夏', level: 1, levelLimit: 20, weapon: { name: '银昼', level: 1, levelLimit: 20 } });
  const parsed = P.parsePlanText('安娜丝塔夏 90 9/9/9 武器=当前 90');
  const withCurrent = P.buildTargets(data, parsed.plan, { 安娜丝塔夏: prof });
  const explicit = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [9, 9, 9], weapon: { name: '银昼', level: 90 } }], { 安娜丝塔夏: prof });
  assert.deepEqual(withCurrent.targets, explicit.targets);
  const noWeapon = progressOf({ characterName: '安娜丝塔夏', level: 1, levelLimit: 20 });
  const r2 = P.buildTargets(data, parsed.plan, { 安娜丝塔夏: noWeapon });
  assert.ok(r2.warnings.some((w) => /当前佩戴武器/.test(w)));
  const withoutWeapon = P.buildTargets(data, [{ character: '安娜丝塔夏', level: 90, talents: [9, 9, 9], weapon: null }], { 安娜丝塔夏: noWeapon });
  assert.deepEqual(r2.targets, withoutWeapon.targets);
});

t('快速配装字段生成计划并支持手写覆盖/指定武器', () => {
  const r = P.buildQuickPlanLines({ characters: ['胡桃', '甘雨'], level: 80, talents: [9, 9, 9], weaponMode: '当前佩戴武器', weaponLevel: 90 }, data);
  assert.deepEqual(r.warnings, []);
  assert.match(r.text, /胡桃 80 9\/9\/9 武器=当前 90/);
  assert.match(r.text, /甘雨 80 9\/9\/9 武器=当前 90/);
  const parsed = P.parsePlanText(r.text);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.plan.length, 2);
  const r2 = P.buildQuickPlanLines({ characters: ['胡桃', '甘雨'], level: 90, talents: [1, 9, 9], weaponMode: '指定武器', weaponName: '护摩之杖', weaponLevel: 90 }, data);
  assert.match(r2.text, /胡桃 90 1\/9\/9 护摩之杖 90/);
  assert.doesNotMatch(r2.text, /甘雨.*护摩之杖/);
  assert.ok(r2.warnings.some((w) => /不适用于「甘雨」/.test(w)));
  const r3 = P.buildQuickPlanLines({ characters: ['胡桃'], level: 90, talents: [9, 9, 9], weaponMode: '不计算武器' }, data);
  assert.match(r3.text, /胡桃 90 9\/9\/9 武器=不计算/);
});

t('settings.json 快速配装字段选项都在数据表中', () => {
  const settingsPath = fileURLToPath(new URL('../src/settings.json', import.meta.url));
  const items = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const byName = Object.fromEntries(items.map((x) => [x.name, x]));
  const charFields = ['quickCharPyro', 'quickCharHydro', 'quickCharAnemo', 'quickCharElectro', 'quickCharDendro', 'quickCharCryo', 'quickCharGeo', 'quickCharOther'];
  const quickChars = [];
  for (const f of charFields) {
    const item = byName[f];
    assert.ok(item && item.type === 'multi-checkbox', '缺少 ' + f);
    for (const n of item.options) {
      assert.ok(characters[n], `${f}: 角色 ${n} 不存在`);
      quickChars.push(n);
    }
  }
  assert.ok(quickChars.length >= 120);
  assert.equal(byName.planText.default, '');
  const cascade = byName.quickWeaponName.cascadeOptions;
  assert.ok(cascade && Object.keys(cascade).length === 5);
  const wNames = Object.values(cascade).flat();
  assert.ok(wNames.length >= 250);
  for (const n of wNames) assert.ok(weapons[n], '未收录武器 ' + n);
  assert.ok(byName.quickTalentNormal.options.length === 10);
  assert.ok(!quickChars.includes('奇偶·男性') && !quickChars.includes('奇偶·女性'));
});

t('manifest 声明 settings_html 并保留旧版 settings_ui 回退', () => {
  const manifestPath = fileURLToPath(new URL('../src/manifest.json', import.meta.url));
  const pagePath = fileURLToPath(new URL('../src/settings/index.html', import.meta.url));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.settings_html, 'settings/index.html');
  assert.equal(manifest.settings_ui, 'settings.json');
  assert.ok(fs.existsSync(pagePath), '缺少 src/settings/index.html');
  const page = fs.readFileSync(pagePath, 'utf8');
  assert.match(page, /__bgi\/settings/);
  assert.match(page, /__bgi\/close/);
  assert.match(page, /武器=当前/);
});

t('parsePlanText 拒绝非法输入', () => {
  assert.ok(P.parsePlanText('胡桃').errors.length);
  assert.ok(P.parsePlanText('胡桃 95').errors.length);
  assert.ok(P.parsePlanText('胡桃 90 9/9').errors.length);
  assert.ok(P.parsePlanText('胡桃 90 银昼').errors.length, '武器后缺等级');
});

t('计划支持显式当前进度回退（BGI 头像库未收录角色时）', () => {
  const r = P.parsePlanText('安娜丝塔夏 60/60>90 1/1/1>9/9/9 银昼 90\n达妮卡 1/20>90 1/1/1>9/9/9');
  assert.deepEqual(r.errors, []);
  assert.equal(r.plan[0].level, 90);
  assert.equal(r.plan[0].levelFrom, 60);
  assert.equal(r.plan[0].levelLimitFrom, 60);
  assert.deepEqual(r.plan[0].talentsFrom, [1, 1, 1]);
  const prof = P.manualProgressFromPlan(r.plan[0]);
  assert.equal(prof.level, 60);
  assert.equal(prof.levelLimit, 60);
  assert.deepEqual(prof.talents, { normal: 1, skill: 1, burst: 1 });
  assert.equal(prof.source, 'manual');
  // 用它生成需求，与自动读同等级/天赋的结果一致
  const { targets } = P.buildTargets(data, [r.plan[0]], { 安娜丝塔夏: prof });
  assert.equal(targets['哀叙冰玉碎屑'], undefined); // 60 级前突破已完成
  assert.equal(targets['哀叙冰玉块'], 9);
  assert.equal(targets['「慈爱」的哲学'], 66);
  // 只有 60>90 没写上/下限 → 信息不足，不猜
  const r2 = P.parsePlanText('安娜丝塔夏 60>90 1/1/1>9/9/9');
  assert.equal(r2.plan[0].levelFrom, 60);
  assert.equal(P.manualProgressFromPlan(r2.plan[0]), null);
  assert.equal(P.manualProgressFromPlan(r.plan[1]).levelLimit, 20);
});

t('回退语法校验非法等级上限', () => {
  assert.ok(P.parsePlanText('安娜丝塔夏 60/75>90 1/1/1>9/9/9').errors.length > 0);
  assert.ok(P.parsePlanText('安娜丝塔夏 70/60>90 1/1/1>9/9/9').errors.length > 0);
  const bad = { character: '安娜丝塔夏', level: 90, levelFrom: 70, levelLimitFrom: 60, talentsFrom: [1, 1, 1] };
  assert.equal(P.manualProgressFromPlan(bad), null);
});

t('normalizeCharacterProfile 规范化 BGI 返回', () => {
  const raw = {
    CharacterName: '安娜丝塔夏', Level: 60, LevelLimit: 60,
    WeaponName: '银昼', WeaponLevel: 12, WeaponLevelLimit: 20,
    AttackLevel: 1, SkillLevel: 6, BurstLevel: 8,
  };
  const p = PR.normalizeCharacterProfile(raw, '安娜丝塔夏');
  assert.equal(p.level, 60);
  assert.equal(p.levelLimit, 60);
  assert.equal(p.weapon.name, '银昼');
  assert.equal(p.weapon.level, 12);
  assert.deepEqual(p.talents, { normal: 1, skill: 6, burst: 8 });
  // 命座加成显示 >10 时按 10 算（材料只算到 10）
  const p2 = PR.normalizeCharacterProfile({ ...raw, SkillLevel: 13, SkillHasBonus: true }, '安娜丝塔夏');
  assert.equal(p2.talents.skill, 10);
  assert.throws(() => PR.normalizeCharacterProfile({ ...raw, CharacterName: '胡桃' }, '安娜丝塔夏'));
  assert.throws(() => PR.normalizeCharacterProfile(null, '安娜丝塔夏'));
});

await tAsync('readCharacterProfile 调 GetCharacter 并校验', async () => {
  let calledArgs = null;
  const service = {
    async GetCharacter(name, cats) {
      calledArgs = [name, cats];
      return { CharacterName: name, Level: 60, LevelLimit: 60, AttackLevel: 1, SkillLevel: 1, BurstLevel: 1 };
    },
  };
  const p = await PR.readCharacterProfile('安娜丝塔夏', service);
  assert.deepEqual(calledArgs, ['安娜丝塔夏', '属性;武器;天赋']);
  assert.equal(p.level, 60);
  await assert.rejects(() => PR.readCharacterProfile('安娜丝塔夏', {}), /GetCharacter/);
  const bad = { async GetCharacter() { throw new Error('OCR 识别失败'); } };
  await assert.rejects(() => PR.readCharacterProfile('安娜丝塔夏', bad), /OCR V6/);
});

t('summarize 可读且带跳过原因', () => {
  const s = P.summarize({
    targets: { 妖精绿艾: 168 },
    shortfall: { 妖精绿艾: 168, 哀叙冰玉: 6 },
    tasks: [{ type: 'gather', material: '妖精绿艾', need: 168, region: '至冬' }],
    skipped: [{ material: '哀叙冰玉', need: 6, reason: '元素晶石：只报告缺口，不自动刷取' }],
    unknown: [],
  });
  assert.match(s, /妖精绿艾/);
  assert.match(s, /只报告/);
});

console.log('== 7. P0 客观数据 / P1 配装推荐');
t('P0 角色/武器/圣遗物客观数据补全', () => {
  assert.equal(characters['甘雨'].id, 10000037);
  assert.equal(characters['甘雨'].nameEn, 'Ganyu');
  assert.ok(characters['甘雨'].substat.text);
  assert.ok(weapons['阿莫斯之弓'].baseAtk > 0);
  assert.equal(weapons['阿莫斯之弓'].subStat.value, '10.8%');
  assert.equal(weapons['阿莫斯之弓'].passive.name, '矢志不忘');
  assert.equal(Object.keys(weapons['阿莫斯之弓'].passive.refinements).length, 5);
  assert.ok(weapons['银昼'].passive);
  assert.ok(weapons['春潮']); // 7.3 补全武器
  const sets = artifactsDoc.sets;
  assert.ok(Object.keys(sets).length >= 65);
  assert.equal(sets['深林的记忆'].slots.length, 5);
  assert.ok(sets['深林的记忆'].effects['2pc'].includes('草元素伤害加成'));
  assert.equal(sets['深林的记忆'].domain.entrance, '缘觉塔');
  assert.ok(domains.entrances.includes(sets['深林的记忆'].domain.entrance));
  assert.equal(sets['肇史之遗'].domain.entrance, '影蚀的遗伤');
  assert.ok(domains.entrances.includes('影蚀的遗伤'));
  assert.equal(sets['角斗士的终幕礼'].domain, null);
  for (const [setName, set] of Object.entries(sets)) {
    if (!set.domain) continue;
    assert.ok(domains.entrances.includes(set.domain.entrance), `${setName}: 秘境入口不在 domains.json：${set.domain.entrance}`);
  }
});

t('P1 配装推荐数据完整且可追溯', () => {
  const builds = buildsDoc.characters;
  assert.ok(builds['胡桃'].builds.length > 0);
  assert.ok(builds['安娜丝塔夏'].builds.length >= 2);
  assert.ok(builds['钟离'].builds.length > 0);
  assert.ok(buildsDoc.count >= 120);
  assert.ok(builds['哥伦比娅'].builds.length > 0);
  const weaponNames = new Set(Object.keys(weapons));
  const setNames = new Set(Object.keys(artifactsDoc.sets));
  const vocab = artifactsDoc.mainStatVocabulary;
  for (const [charName, entry] of Object.entries(builds)) {
    assert.ok(Array.isArray(entry.builds) && entry.builds.length > 0, charName + ' 无 builds');
    for (const b of entry.builds) {
      assert.ok(b.source && b.source.kind && b.source.retrievedAt && b.source.gameVersion && b.source.confidence,
        charName + ' 推荐缺来源元数据');
      assert.ok(Array.isArray(b.weapons) && b.weapons.length > 0, charName + ' 推荐无武器');
      for (const w of b.weapons) {
        const n = typeof w === 'string' ? w : w.name;
        assert.ok(weaponNames.has(n), `${charName}: 未收录武器 ${n}`);
        assert.equal(weapons[n].type, characters[charName].weaponType, `${charName}: 推荐武器类型不匹配 ${n}`);
      }
      assert.ok(Array.isArray(b.artifactSets) && b.artifactSets.length > 0, charName + ' 推荐无圣遗物');
      for (const s of b.artifactSets) {
        assert.ok(s.pieces === 4 || s.pieces === 2, charName + ' 套装件数非法');
        assert.ok(Array.isArray(s.sets) && s.sets.length === (s.pieces === 4 ? 1 : 2), charName + ' 套装组合数量不对');
        if (s.pieces === 2) assert.notEqual(s.sets[0], s.sets[1], charName + ' 2+2 不能同套装');
        for (const n of s.sets) assert.ok(setNames.has(n), `${charName}: 未收录套装 ${n}`);
      }
      for (const [slot, vals] of Object.entries(b.mainStats || {})) {
        assert.ok(Array.isArray(vocab[slot]), `${charName}: 非法主词条部位 ${slot}`);
        for (const v of vals) assert.ok(vocab[slot].includes(v), `${charName}: 主词条词表外 ${slot}/${v}`);
      }
    }
  }
});

t('formatBuildLines 输出推荐与暂无推荐', () => {
  const lines = P.formatBuildLines(['胡桃', '达妮卡'], { builds: buildsDoc.characters });
  const text = lines.join('\n');
  assert.match(text, /胡桃：/);
  assert.match(text, /武器 .*护摩之杖/);
  assert.match(text, /圣遗物 .*炽烈的炎之魔女4/);
  assert.match(text, /来源 参考整理 2026-12-30/);
  assert.match(text, /达妮卡：暂无推荐/);
});

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
