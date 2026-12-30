// 离线模拟 BGI 0.68 JS 宿主与 AutoBossTask，跑一遍完整 main.js 首领获取流程。
// 按真实 0.68.0 行为模拟（2026-12 证据包核对）：
//  · AutoBossTask 构造函数只看 CombatStrategyPath 是否以 .json 结尾；
//  · Validate() 直接 File.Exists(CombatStrategyPath)，不对相对名补全（按进程工作目录 C:\Program Files\BetterGI\BetterGI\ 解析）；
//  · AutoBossParam 默认 CombatStrategyPath 由 Global.Absolute 生成绝对路径，可用来反推 User\AutoFight 根目录；
//  · strategyFile.isFile 只接受相对 User\AutoFight 的路径，绝对路径会被 LimitedFile 判越界返回 false；
//  · ClearScript 宿主方法不能用 JS 的 .call。
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_DIR = path.resolve(HERE, '..', 'src');
const BGI_DIR = 'C:/Program Files/BetterGI/BetterGI/';
const AUTO_FIGHT_ROOT = BGI_DIR + 'User/AutoFight/';
const AUTO_FIGHT_FILES = ['全角色场景通用.json', '万能战斗策略（萌新推荐）.txt'];

function norm(p) { return String(p || '').replace(/\\/g, '/').replace(/^\.\//, ''); }
function isAbs(p) { return /^[a-zA-Z]:\//.test(norm(p)); }

/** 模拟 BGI 0.68 的 File.Exists(CombatStrategyPath) + 相对路径按进程工作目录解析 */
function bgiPathExists(rawPath) {
  const raw = norm(rawPath);
  if (!raw) return false;
  const full = isAbs(raw) ? raw : BGI_DIR + raw;
  if (!full.startsWith(AUTO_FIGHT_ROOT)) return false;
  const rel = full.slice(AUTO_FIGHT_ROOT.length);
  return AUTO_FIGHT_FILES.includes(rel);
}

let hostObj = null;
function makeHostMethod(fn) {
  const wrapped = function (...args) { return fn.apply(hostObj, args); };
  // 模拟 ClearScript 宿主方法没有 JS Function.prototype.call 的情况
  wrapped.call = undefined;
  return wrapped;
}
function makeStrategyFile(kind) {
  const list = () => Array.from(AUTO_FIGHT_FILES);
  hostObj = {};
  if (kind === 'direct') {
    hostObj.isFile = makeHostMethod((c) => AUTO_FIGHT_FILES.includes(norm(c)));
    hostObj.IsFile = hostObj.isFile;
    hostObj.isFolder = makeHostMethod(() => false);
    hostObj.readPathSync = makeHostMethod(() => list());
  } else if (kind === 'list-only') {
    hostObj.isFolder = makeHostMethod(() => false);
    hostObj.readPathSync = makeHostMethod(() => list());
  } else if (kind === 'throw-then-list') {
    hostObj.isFile = makeHostMethod(() => { throw new Error('host call failed'); });
    hostObj.readPathSync = makeHostMethod(() => list());
  }
  return hostObj;
}

let importSeq = 0;

async function runScenario(label, strategyFileKind) {
  const scriptLog = [];
  const notifications = [];
  const bgiLog = [];
  const virtualFiles = new Map();
  const inventory = { '破碎的稳定锚': 0 };
  let bossCalls = 0;
  let bossPathSeen = '';
  let statueCalls = 0;

  const settings = {
    runMode: '执行',
    resinBudget: '40',
    gatherEnabled: '否',
    fightEnabled: '否',
    allowFragileResin: '否',
    useTransientResin: '否',
    autoSkipPopup: '否',
    maxRounds: '2',
    planText: '安娜丝塔夏 70/70>90 1/1/1>9/9/9',
    combatStrategyName: '',
  };

  globalThis.settings = settings;
  globalThis.strategyFile = makeStrategyFile(strategyFileKind);
  hostObj = globalThis.strategyFile;

  globalThis.file = {
    isFile(p) {
      p = norm(p);
      if (p.startsWith('data/')) return fs.existsSync(path.join(SCRIPT_DIR, p));
      return virtualFiles.has(p);
    },
    IsFile(p) { return this.isFile(p); },
    isFolder() { return false; },
    readTextSync(p) {
      p = norm(p);
      if (virtualFiles.has(p)) return virtualFiles.get(p);
      return fs.readFileSync(path.join(SCRIPT_DIR, p), 'utf8');
    },
    writeTextSync(p, text, append) {
      p = norm(p);
      if (append && virtualFiles.has(p)) virtualFiles.set(p, virtualFiles.get(p) + text);
      else virtualFiles.set(p, text);
      return true;
    },
    readPathSync() { return []; },
    IsFolder() { return false; },
  };

  globalThis.log = {
    info(msg) { scriptLog.push({ level: 'INFO', msg }); },
    warn(msg) { scriptLog.push({ level: 'WARN', msg }); },
    error(msg) { scriptLog.push({ level: 'ERROR', msg }); },
  };
  globalThis.notification = { send(msg) { notifications.push(msg); }, Send(msg) { notifications.push(msg); } };
  globalThis.setGameMetrics = () => {};
  globalThis.getVersion = () => '0.68.0';
  globalThis.sleep = () => {};
  globalThis.genshin = {
    async tpToStatueOfTheSeven() { statueCalls++; },
  };

  globalThis.characterDevelopmentTask = {
    async GetCharacter() { throw new Error('Sequence contains no matching element'); },
  };
  globalThis.SoloTask = class SoloTask {
    constructor(name, config) { this.name = name; this.config = config; }
  };
  globalThis.RealtimeTimer = class RealtimeTimer { constructor(name) { this.name = name; } };

  globalThis.AutoBossParam = class AutoBossParam {
    constructor() {
      // 模拟 BGI 默认值：Global.Absolute(@"User\AutoFight\" + strategyName + ".txt") 生成的绝对路径
      this.bossName = '';
      this.strategyName = '全角色场景通用';
      this.combatStrategyPath = AUTO_FIGHT_ROOT + '全角色场景通用.txt';
      this.specifyRunCount = false;
      this.runCount = 1;
      this.useFragileResin = false;
      this.useTransientResin = false;
      this.rewardRecognitionEnabled = false;
      this.timeout = 240;
    }
    // 旧式按名字补全：相对名按 User\AutoFight 拼接
    setCombatStrategyPath(v) {
      const raw = norm(v);
      this.combatStrategyPath = isAbs(raw)
        ? raw
        : AUTO_FIGHT_ROOT + raw + (raw.toLowerCase().endsWith('.json') ? '' : '.txt');
    }
  };
  globalThis.AutoFightParam = class AutoFightParam {
    constructor(strategyName = '全角色场景通用') {
      this.combatStrategyPath = AUTO_FIGHT_ROOT + strategyName + '.json';
    }
  };
  globalThis.AutoDomainParam = class AutoDomainParam {
    constructor() { this.combatStrategyPath = AUTO_FIGHT_ROOT + '全角色场景通用.txt'; }
  };

  const materialKinds = JSON.parse(fs.readFileSync(path.join(SCRIPT_DIR, 'data/materials.json'), 'utf8')).materials;
  globalThis.dispatcher = {
    async runTask(task) {
      const cfg = task?.config || {};
      const out = {};
      for (const n of cfg.itemNames || []) {
        // 模拟真实 BGI 的分页：怪物掉落/区域特产在「养成道具」页；
        // 若像旧版那样强行指定 Materials 页，这些材料会整组扫不到（不进返回字典）。
        const kind = materialKinds[n]?.kind;
        const needsDevPage = kind === 'monster' || kind === 'specialty';
        if (needsDevPage && cfg.gridScreenName && cfg.gridScreenName !== 'CharacterDevelopmentItems') continue;
        out[n] = n === '破碎的稳定锚' ? inventory['破碎的稳定锚'] : 99999;
      }
      return out;
    },
    async runAutoBossTask(param) {
      bossCalls++;
      bossPathSeen = String(param.combatStrategyPath || '');
      bgiLog.push('▶ 首领「' + param.bossName + '」×' + param.runCount + ' 次');
      const isJson = bossPathSeen.toLowerCase().endsWith('.json');
      // 忠实复现 0.68：构造函数只看后缀
      if (isJson) bgiLog.push('自动首领讨伐：检测到JSON策略文件，将使用JSON战斗引擎');
      // Validate() 直接 File.Exists(CombatStrategyPath)，相对路径按进程工作目录解析
      if (!bgiPathExists(bossPathSeen)) {
        bgiLog.push('首领执行失败：当前选择的自动战斗策略文件不存在');
        throw new Error('当前选择的自动战斗策略文件不存在');
      }
      if (isJson) {
        bgiLog.push('JSON 战斗策略加载完成："全角色场景通用"');
        inventory['破碎的稳定锚'] = 99999; // 模拟一次首领掉够材料
        return { '破碎的稳定锚': '32' };
      }
      bgiLog.push('战斗脚本文件不存在："' + bossPathSeen + '"');
      throw new Error('战斗脚本文件不存在');
    },
    async runAutoDomainTask() { throw new Error('本次模拟不应调用秘境'); },
    getLinkedCancellationToken() { return { isCancellationRequested: false }; },
    clearAllTriggers() {},
    addTrigger() {},
  };

  const mainUrl = pathToFileURL(path.join(SCRIPT_DIR, 'main.js')).href + '?sim=' + (++importSeq);
  await import(mainUrl);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const joined = notifications.join('\n') + '\n' + scriptLog.map((x) => x.msg).join('\n');
    if (/执行结束|养成目标已完成|出错|已停止|没有需要|已满足|没有养成计划|认不出/.test(joined)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await new Promise((r) => setTimeout(r, 30));

  const allLog = scriptLog.map((x) => `[${x.level}] ${x.msg}`).join('\n');
  const errors = scriptLog.filter((x) => x.level === 'ERROR');
  const bgi = bgiLog.join('\n');
  const absExpected = AUTO_FIGHT_ROOT + '全角色场景通用.json';

  const checks = [
    ['启动日志声明显式指定策略', allLog.includes('策略「全角色场景通用」（秘境/首领显式指定）')],
    ['不误报策略文件缺失', !allLog.includes('不在 User\\AutoFight')],
    ['无脚本 ERROR', errors.length === 0],
    ['首领参数 combatStrategyPath 为 User\\AutoFight 绝对路径 .json', bossPathSeen === absExpected],
    ['调用首领 1 次（成功后第二轮不重复）', bossCalls === 1],
    ['模拟 BGI 走 JSON 引擎且 File.Exists 通过',
      bgi.includes('检测到JSON策略文件，将使用JSON战斗引擎') && bgi.includes('JSON 战斗策略加载完成')],
    ['模拟 BGI 不出现策略文件不存在报错',
      !bgi.includes('当前选择的自动战斗策略文件不存在') && !bgi.includes('战斗脚本文件不存在')],
    ['最终正常报完成',
      notifications.join('\n').includes('养成目标已完成') || notifications.join('\n').includes('执行结束（目标已完成）')],
    ['非手动停止结束调用 tpToStatueOfTheSeven 回七天神像 1 次', statueCalls === 1 && allLog.includes('已返回七天神像')],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\n=== 模拟场景：${label} ===`);
  for (const [name, ok] of checks) console.log(`${ok ? '  ✔' : '  ✘'} ${name}`);
  if (failed.length) {
    console.log('\n--- 脚本日志 ---\n' + allLog);
    console.log('\n--- BGI 模拟日志 ---\n' + bgi);
    console.log('\n--- 通知 ---\n' + notifications.join('\n'));
    throw new Error(`模拟场景失败：${label}`);
  }
}

// 反向校验：模拟本身能复现 BGI 0.68 对相对路径的失败，避免测试变成橡皮图章
if (bgiPathExists('全角色场景通用.json')) throw new Error('模拟器反向校验失败：相对路径不应被 BGI 0.68 判为存在');
if (!bgiPathExists(AUTO_FIGHT_ROOT + '全角色场景通用.json')) throw new Error('模拟器反向校验失败：绝对路径应存在');

await runScenario('strategyFile.isFile 存在但宿主方法无 .call', 'direct');
await runScenario('strategyFile 只有 readPathSync（isFile 缺失）', 'list-only');
await runScenario('strategyFile.isFile 抛异常，退回 readPathSync', 'throw-then-list');
console.log('\n模拟全部通过（含相对路径必败的反向校验）');
