// 桌面宠物 · macOS 外壳
// 用 macOS 自带的脚本引擎运行（/usr/bin/osascript -l JavaScript），不用安装任何东西，插件里也不带任何二进制。
// 外壳只做和系统打交道的事：开悬浮窗、移动缩放、收钩子事件、托盘菜单、存设置、把 ZCode 调到前台。
// 界面和逻辑都在 app/index.html，和外壳之间只走两组消息（见页面里「和外壳通信」一段）：
//   页面 → 外壳  window.webkit.messageHandlers.pet.postMessage(JSON 字符串)
//   外壳 → 页面  调用页面的 window.petShellNotify(消息)
// 移植到别的系统时，照这两组消息另写一个外壳就行。
// 用法：osascript -l JavaScript pet.js <插件根目录>
//
// 两件实测得来的事（2026-12-25）：
//   1. 鼠标悬停：网页视图在这种不抢焦点的面板里收不到鼠标移动和离开的事件，页面自己的 :hover 不会变。
//      所以由外壳加一个始终生效的跟踪区，把鼠标位置报给页面，页面按位置自己算悬停（见「鼠标位置跟踪」一段）。
//   2. 输入焦点：宠物由钩子转发脚本拉起（启动它的进程立刻退出）时不会变成「最前面的应用」；
//      如果是从终端里直接运行、启动它的进程还在，系统会把它当成你亲手打开的程序而激活它，可能抢走键盘输入。
ObjC.import('AppKit');
ObjC.import('WebKit');
ObjC.import('Foundation');

// ===== 常量 =====
const WIN_W = 160; // 收起时的窗口大小
const WIN_H = 176;
const PANEL_W = 280; // 会话面板展开时的窗口大小（列表区约 197px，会话名占两行时正好显示 3 个）
const PANEL_H = 374;
const EDGE_GAP = 16; // 拖到离屏幕左右边这么近（像素）就算挂到边上
const PEEK_W = 73; // 挂边收起后留在屏幕里的宽度：27 像素留白 + 46 像素的狗头
const PEEK_DELAY = 2000; // 挂边后鼠标离开多久自动收起（毫秒）
const REVEAL_HOLD = 6000; // 被任务事件叫出来后停留多久（毫秒）
const OPACITY_OPTIONS = [0.2, 0.4, 0.6, 0.8, 1]; // 菜单里可选的平时透明度，必须包含默认的 0.4（否则默认状态下没有一项打勾）；1 = 不透明
const POINTER_INTERVAL = 40; // 鼠标在窗口里移动时，最多隔这么多毫秒给页面报一次位置（移动事件太密）
// 钩子叫醒宠物用的系统级「分布式通知」，不占端口。名字两边必须一致（见 hooks/notify.js）
const EVENT_NAME = 'dev.zcode.plugin.desktop-pet.v2.event';

// 读环境变量（测试时用它们隔离：数据目录、跟随的应用、插件配置文件）
function env(name) {
  const value = $.NSProcessInfo.processInfo.environment.objectForKey(name);
  return value.isNil() ? '' : ObjC.unwrap(value);
}

const HOME = ObjC.unwrap($.NSHomeDirectory());
// 宠物自己的数据目录：位置、设置、日志都放这里（不放插件安装目录，升级插件不会丢）
// ZCode 给插件分配了数据目录（环境变量 ZCODE_PLUGIN_DATA）就用它的，没有就用自己名下的目录；PET_DATA_DIR 只供测试隔离
const GIVEN_DATA_DIR = env('ZCODE_PLUGIN_DATA');
const DATA_DIR = env('PET_DATA_DIR') || (GIVEN_DATA_DIR ? GIVEN_DATA_DIR.replace(/\/+$/, '') : HOME + '/Library/Application Support/zcode-desktop-pet');
const SETTINGS_FILE = DATA_DIR + '/settings.json';
const POS_FILE = DATA_DIR + '/window-pos.json';
const LOG_FILE = DATA_DIR + '/pet.log';
const LOCK_DIR = DATA_DIR + '/pet.lock'; // 用「建目录」这个原子操作保证只跑一个宠物
const PID_FILE = LOCK_DIR + '/pid'; // 目录里记着宠物的进程号，钩子靠它判断宠物在不在
// 钩子 → 宠物 的事件走记录文件：钩子把每条事件追加成一行，再发一个系统通知「叫一声」。
// 不能只靠通知：系统会把挨得近的通知合并，连发的事件会丢。记录文件一行不少，通知只负责叫醒宠物
const SPOOL_FILE = DATA_DIR + '/events.jsonl';
const SPOOL_OLD = DATA_DIR + '/events.old.jsonl'; // 记录文件太长时改名成这个，新事件写进新文件
const SPOOL_LIMIT = 200000; // 记录文件超过这么多字符就轮换一次（约两千条事件）
const STALE_MS = 120000; // 启动时记录文件里比这更旧的事件不处理（上次异常退出留下的）
// 以下几项是 ZCode 自己的内部存储，不是公开接口，ZCode 升级后可能变；变了只影响对应功能
const ZCODE_CONFIG = env('PET_ZCODE_CONFIG') || HOME + '/.zcode/cli/config.json'; // 插件启用状态记在里面
const TASKS_DB = HOME + '/.zcode/v2/tasks-index.sqlite'; // 会话名的首选来源
const SESSIONS_DB = env('PET_SESSIONS_DB') || HOME + '/.zcode/cli/db/db.sqlite'; // 会话名的备用来源；同一库里的 turn_usage 表记着每一轮的结果（见 lookupTurns）
const ZCODE_BUNDLE_ID = env('PET_ZCODE_BUNDLE_ID') || 'dev.zcode.app'; // 跟随的应用
const PLUGIN_NAME = env('PET_PLUGIN_NAME') || 'desktop-pet'; // 本插件在 ZCode 里的名字
const DEBUG = env('PET_DEBUG') === '1'; // 仅测试用：开着时记录文件里的 eval 指令才生效，平时一律忽略

// ===== 基础工具 =====
// 调用系统接口时表示「没有这个参数」必须写 $()：写 JavaScript 的 null 会被当成一个「空值对象」传过去，系统会出错
const NIL = $();
// 脚本引擎的另一个习惯：不带参数的系统方法要当属性写（win.orderFrontRegardless），加了括号反而找不到
// 第三条：回调（系统要求的 block）参数要传 JavaScript 函数或 null，不能传 NIL；回调里的脚本错误没人接，会直接让进程崩溃，
//        所以交给系统的回调统一用下面的 safe() 包一层，出错只写日志


// 读文本文件；不存在或读不了返回 null
function readText(path) {
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(path)) return null;
  const text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, NIL);
  return text.isNil() ? null : ObjC.unwrap(text);
}

// 写文本文件（先写临时文件再改名，不会留下写一半的文件）
function writeText(path, text) {
  $(text).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, NIL);
}

// 建目录（含上级目录）
function mkdir(path) {
  $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(path, true, NIL, NIL);
}

// 记一行日志（带时间）到 pet.log；文件超过 256KB 先清空，免得无限长大
function log(msg) {
  try {
    if (!$.NSFileManager.defaultManager.fileExistsAtPath(LOG_FILE)) writeText(LOG_FILE, '');
    const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(LOG_FILE, NIL);
    if (!attrs.isNil() && Number(attrs.objectForKey('NSFileSize')) > 256 * 1024) writeText(LOG_FILE, '');
    const handle = $.NSFileHandle.fileHandleForWritingAtPath(LOG_FILE);
    if (handle.isNil()) return;
    handle.seekToEndOfFile;
    handle.writeData($(new Date().toISOString() + ' ' + msg + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
    handle.closeFile;
  } catch (e) {
    // 写日志失败不影响运行
  }
}

// 包一层再交给系统当回调（定时器、菜单动作、页面的消息）：里面出的错接住写进日志，不让它漏出去搞垮整个宠物。
// tag 用来说明是哪个回调出的错
function safe(fn, tag) {
  return function () {
    try {
      return fn.apply(null, arguments);
    } catch (e) {
      log('[error] ' + (tag || '系统回调') + '出错: ' + e);
    }
  };
}

// 同步执行一个系统命令并返回标准输出（只用于 sqlite3、open 这类一眨眼就完的命令）
function runTool(path, args) {
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(path)) return '';
  const task = $.NSTask.alloc.init;
  task.setLaunchPath(path);
  task.setArguments($(args));
  const out = $.NSPipe.pipe;
  task.setStandardOutput(out);
  task.setStandardError($.NSPipe.pipe);
  task.launch;
  task.waitUntilExit;
  const data = out.fileHandleForReading.readDataToEndOfFile;
  if (data.isNil() || data.length === 0) return '';
  return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || '';
}

// 某个进程号对应的程序还在不在
function processAlive(pid) {
  return !$.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).isNil();
}

// 某个文件的大小（字节），没有这个文件返回 0
function fileSize(path) {
  const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(path, NIL);
  return attrs.isNil() ? 0 : Number(attrs.objectForKey('NSFileSize'));
}

// ===== 运行状态（给下面的函数和菜单动作共用）=====
const S = {
  pluginRoot: '', // 插件根目录（app/ 所在的上一级）
  win: null, // 悬浮窗
  web: null, // 窗口里的网页视图
  pointerRelay: null, // 鼠标跟踪区的接收器（必须自己留着引用：跟踪区对它是弱引用）
  pointerInside: false, // 鼠标此刻在不在宠物窗口里
  pointerSentAt: 0, // 上一次给页面报鼠标位置的时刻（限频率用）
  loggedTurns: null, // 已记过日志的轮次（会话编号 + 结束时间），初始化在建目录之后
  firstTurnsLogged: false, // 「首次对账查询」那行日志只记一次
  statusItem: null, // 菜单栏图标
  settings: { muted: false, edgeHide: true, opacity: 0.4 }, // 设置（settings.json）
  pluginEnabled: true, // 插件是否启用：停用时窗口和菜单栏图标都收起来
  userHidden: false, // 用户是否用菜单手动隐藏了宠物
  dockSide: 'none', // 挂在哪条屏幕边：'none' 没挂 / 'left' / 'right'
  peeked: false, // 挂边后是否已收起
  panelOpen: false, // 会话面板是否开着
  expandShift: 0, // 面板展开时窗口被迫横移了多少（右边放不下时会被挤向左）
  userDragged: false, // 窗口是不是被用户拖过（程序自己挪窗口不算）
  dockedX: 0, // 挂边且完整露出时窗口的横坐标（系统坐标）
  lastHoverAt: 0, // 最近一次鼠标在宠物窗口上的时刻
  lastDragAt: 0, // 最近一次收到拖动消息的时刻
  revealUntil: 0, // 被任务事件叫出来后，到这个时刻之前不收起
  pluginEntrySeen: false, // 是否读到过本插件的启用条目
  lastZcodeStatus: '', // 上一次查到的 ZCode 运行状态，变化时才写日志
  zcodeMisses: 0, // 已经连续几次查不到 ZCode，连续两次才退出
  screenTop: 0, // 所有屏幕加起来的最上沿（系统坐标，原点在左下角、向上为正）
  offset: 0, // 记录文件已经读到第几个字符
  oldSpool: null, // 轮换前的旧记录文件：{offset 还没读到的位置, until 多久之后删掉它}
  initialDrain: true, // 是不是启动后的第一次读记录文件（这一次要滤掉太旧的事件）
  pageReady: false, // 页面加载完、初始消息送到了没有；没好之前收到的事件先排队
  queue: [], // 页面就绪前收到的事件，按先后顺序存着
  quitting: false // 是否已在退出，防止重复触发
};

// ===== 页面发来的消息的接收器 =====
// 脚本引擎注册新类时的规矩：每个方法都要写明类型（第一个是返回值，第二个是各参数的类型），
// 因为这些方法名是自定义的，系统库里查不到；也不写 protocols（脚本引擎不认那个声明），系统发消息只按方法名找。
// 实现函数拿到的只有各个参数，没有「自己」这一位（2026-12-17 实测）。
// 所以统一写成 { types: [...], implementation: 函数 } 的形式
function method(returnType, argTypes, impl) {
  return { types: [returnType, argTypes], implementation: safe(impl, '处理页面消息') };
}
const ID = 'id'; // 参数类型：任意对象

ObjC.registerSubclass({
  name: 'PetPageHandler',
  methods: {
    // 页面调用 window.webkit.messageHandlers.pet.postMessage(...) 时进来，内容是 JSON 字符串
    'userContentController:didReceiveScriptMessage:': method('void', [ID, ID], (controller, message) => onPageMessage(JSON.parse(ObjC.unwrap(message.body))))
  }
});

// ===== 菜单动作的接收器 =====
ObjC.registerSubclass({
  name: 'PetMenuActions',
  methods: {
    // 显示 / 隐藏宠物
    'toggleHide:': method('void', [ID], () => {
      S.userHidden = !S.userHidden;
      applyVisibility();
    }),
    // 静音（不弹气泡）
    'toggleMute:': method('void', [ID], (sender) => {
      S.settings.muted = !S.settings.muted;
      saveSettings();
      sender.setState(S.settings.muted ? 1 : 0);
      sendToPage({ type: 'muted', value: S.settings.muted }); // 页面立刻按新状态来（对账触发的气泡也看它）
    }),
    // 平时透明度：选中的那一档记在菜单项上
    'setOpacity:': method('void', [ID], (sender) => {
      setOpacity(Number(ObjC.unwrap(sender.representedObject)));
    }),
    // 贴边后自动收起
    'toggleEdgeHide:': method('void', [ID], (sender) => {
      S.settings.edgeHide = !S.settings.edgeHide;
      saveSettings();
      sender.setState(S.settings.edgeHide ? 1 : 0);
      if (!S.settings.edgeHide && S.peeked) applyPeek(false, true);
    }),
    // 退出宠物
    'quit:': method('void', [ID], () => quitPet('菜单退出'))
  }
});

// 换鼠标指针的形状。网页视图在这种窗口里收不到鼠标移动，自己换不了指针，所以由页面算出该用哪种、告诉外壳来换
function setCursor(name) {
  const cursor = name === 'pointer' ? $.NSCursor.pointingHandCursor : name === 'grab' ? $.NSCursor.openHandCursor : $.NSCursor.arrowCursor;
  cursor.set;
}

// ===== 鼠标位置跟踪 =====
// 网页视图在这种「不抢焦点的面板」里收不到鼠标移动和离开的事件（它自带的鼠标跟踪只在窗口是关键窗口时生效，
// 而这种面板当不了关键窗口，2026-12-17 实测），页面自己的 :hover 就不会变：鼠标放上去狗不会变不透明、面板行不高亮，
// 点过之后还会一直当成鼠标停在原处。所以由外壳加一个始终生效的跟踪区，把鼠标位置报给页面，页面按位置自己算悬停
ObjC.registerSubclass({
  name: 'PetPointerRelay',
  methods: {
    // 鼠标在窗口里移动
    'mouseMoved:': method('void', [ID], (event) => reportPointer(true, false, event)),
    // 鼠标进入窗口：立刻报一次
    'mouseEntered:': method('void', [ID], (event) => reportPointer(true, true, event)),
    // 鼠标离开窗口：告诉页面鼠标不在了
    'mouseExited:': method('void', [ID], (event) => reportPointer(false, true, event))
  }
});

// 把鼠标在不在窗口里、在窗口的哪个位置报给页面。
// force 为真时不管限频一定报（进入、离开这种变化不能漏）；event 为空时按系统当前的鼠标位置算（窗口自己挪到鼠标下面时用）
function reportPointer(inside, force, event) {
  if (S.web === null) return;
  S.pointerInside = inside;
  const now = Date.now();
  if (!force && now - S.pointerSentAt < POINTER_INTERVAL) return; // 移动事件太密，限一下频率
  S.pointerSentAt = now;
  if (!inside) {
    sendToPage({ type: 'pointer', inside: false });
    return;
  }
  // 窗口坐标 → 网页视图坐标（原点在左下角），再换成页面坐标（原点在左上角，纵向翻过来）
  // 没有事件可取时（窗口自己挪到鼠标下面）问窗口要鼠标此刻在窗口里的位置。不能用 convertPointFromBase：脚本引擎里没有这个方法，
  // 2026-12-25 线上日志里它连报了 4 次 is not a function，鼠标位置报不到页面
  const winPoint = event ? event.locationInWindow : S.win.mouseLocationOutsideOfEventStream;
  const p = S.web.convertPointFromView(winPoint, NIL);
  const h = S.web.frame.size.height;
  sendToPage({ type: 'pointer', inside: true, x: Math.round(p.x), y: Math.round(h - p.y) });
}

// ===== 设置 =====

// 读设置文件；损坏或不存在则用默认值
function loadSettings() {
  try {
    S.settings = Object.assign({ muted: false, edgeHide: true, opacity: 0.4 }, JSON.parse(readText(SETTINGS_FILE) || '{}'));
  } catch (e) {
    S.settings = { muted: false, edgeHide: true, opacity: 0.4 };
  }
}

// 写设置文件
function saveSettings() {
  try {
    writeText(SETTINGS_FILE, JSON.stringify(S.settings));
  } catch (e) {
    // 写不了不影响运行
  }
}

// 改平时的透明度：记住设置，并立刻告诉页面
function setOpacity(value) {
  S.settings.opacity = value;
  saveSettings();
  sendToPage({ type: 'opacity', value: value });
}

// ===== 几何 =====

// 造一个矩形（系统坐标：原点在屏幕左下角，向上为正）
function rect(x, y, w, h) {
  return $.NSMakeRect(x, y, w, h);
}

// 离窗口中心最近的那块屏幕（窗口可能有一半在屏幕外）
function nearestScreen() {
  const f = S.win.frame;
  const cx = f.origin.x + f.size.width / 2;
  const cy = f.origin.y + f.size.height / 2;
  const screens = $.NSScreen.screens;
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < screens.count; i++) {
    const sc = screens.objectAtIndex(i);
    const r = sc.frame;
    const dx = Math.max(r.origin.x - cx, 0, cx - (r.origin.x + r.size.width));
    const dy = Math.max(r.origin.y - cy, 0, cy - (r.origin.y + r.size.height));
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = sc;
    }
  }
  return best === null ? screens.objectAtIndex(0) : best;
}

// 窗口所在屏幕的可用区域（去掉菜单栏和程序坞）
function workArea() {
  return nearestScreen().visibleFrame;
}

// 位置文件沿用旧版格式：x、y 是窗口左上角离屏幕最上沿、最左沿的距离（y 向下数）
function topLeftY(frame) {
  return S.screenTop - (frame.origin.y + frame.size.height);
}

// 记下的位置（左上角 x、y，按收起时的大小算）是否还落在某块屏幕上。
// 位置记在外接显示器上、显示器后来拔了，照用的话宠物会出现在看不见的地方
function onSomeDisplay(x, yTop) {
  const cx = x + WIN_W / 2;
  const cy = S.screenTop - yTop - WIN_H / 2;
  const screens = $.NSScreen.screens;
  for (let i = 0; i < screens.count; i++) {
    const r = screens.objectAtIndex(i).frame;
    if (cx >= r.origin.x && cx < r.origin.x + r.size.width && cy >= r.origin.y && cy < r.origin.y + r.size.height) return true;
  }
  return false;
}

// 挂在某条边上、完整露出时窗口的横坐标
function dockX(side, wa, width) {
  if (side === 'left') return wa.origin.x;
  if (side === 'right') return wa.origin.x + wa.size.width - width;
  return S.win.frame.origin.x;
}

// 把窗口挪回屏幕内（面板放大/还原后可能越界）。以窗口现在所在的显示器为准，宠物可以放在外接显示器上
function clampIntoScreen() {
  const f = S.win.frame;
  const wa = workArea();
  const x = Math.max(wa.origin.x, Math.min(f.origin.x, wa.origin.x + wa.size.width - f.size.width));
  const y = Math.max(wa.origin.y, Math.min(f.origin.y, wa.origin.y + wa.size.height - f.size.height));
  if (x !== f.origin.x || y !== f.origin.y) S.win.setFrameDisplay(rect(x, y, f.size.width, f.size.height), true);
}

// 记住位置：挂边的把边也记下来，下次启动接着挂。记的是完整露出的位置，不是收起后的
function savePos() {
  const f = S.win.frame;
  const x = S.dockSide === 'none' ? f.origin.x : S.dockedX;
  try {
    writeText(POS_FILE, JSON.stringify({ x: x, y: topLeftY(f), dock: S.dockSide }));
  } catch (e) {
    // 记不住不影响运行
  }
}

// ===== 挂到屏幕边上 =====
// 拖到屏幕左右边缘就算挂上。挂上后鼠标离开一会儿，窗口横向移出屏幕、只留一条露出头的边；
// 鼠标碰它、点它，或者有任务事件，再滑出来。

// 用户拖动结束后调用：离左右边够近就吸到边上，别让窗口跑出屏幕，然后记住位置。
// 只处理用户拖过的那种——程序自己挪窗口（收起、滑出）不算
function finishDrag() {
  S.userDragged = false;
  const f = S.win.frame;
  const wa = workArea();
  let side = 'none';
  let x = f.origin.x;
  if (f.origin.x <= wa.origin.x + EDGE_GAP) {
    side = 'left';
    x = wa.origin.x;
  } else if (f.origin.x + f.size.width >= wa.origin.x + wa.size.width - EDGE_GAP) {
    side = 'right';
    x = wa.origin.x + wa.size.width - f.size.width;
  }
  const y = Math.max(wa.origin.y, Math.min(f.origin.y, wa.origin.y + wa.size.height - f.size.height));
  S.peeked = false; // 拖过就不算收起状态
  S.dockedX = x;
  S.lastHoverAt = Date.now(); // 刚拖完鼠标还在它身上，从现在开始算多久后收起
  if (x !== f.origin.x || y !== f.origin.y) S.win.setFrameDisplayAnimate(rect(x, y, f.size.width, f.size.height), true, true);
  if (side !== S.dockSide) log("[dock] " + (side === 'none' ? '离开屏幕边' : '挂到屏幕' + (side === 'left' ? '左' : '右') + '边'));
  S.dockSide = side;
  sendDockState();
  savePos();
}

// 收起到边上 / 从边上滑出来。收起 = 窗口横向移出屏幕，只留 PEEK_W 像素在里面（正好露出头）
function applyPeek(peek, animate) {
  if (S.dockSide === 'none' || S.win === null) return;
  if (peek && S.panelOpen) return; // 面板开着时不收
  const f = S.win.frame;
  S.dockedX = dockX(S.dockSide, workArea(), f.size.width);
  const hidden = f.size.width - PEEK_W;
  const x = peek ? (S.dockSide === 'left' ? S.dockedX - hidden : S.dockedX + hidden) : S.dockedX;
  if (peek === S.peeked && x === f.origin.x) return;
  S.peeked = peek;
  S.win.setFrameDisplayAnimate(rect(x, f.origin.y, f.size.width, f.size.height), true, !!animate);
  sendDockState();
}

// 被任务事件叫出来：滑出来并停留 REVEAL_HOLD，期间不收起
function revealPet() {
  S.revealUntil = Date.now() + REVEAL_HOLD;
  applyPeek(false, true);
}

// 面板收起后窗口变窄了，挂边的要重新贴回那条边
function restoreDock() {
  if (S.dockSide === 'none') return;
  const f = S.win.frame;
  S.dockedX = dockX(S.dockSide, workArea(), f.size.width);
  S.win.setFrameDisplay(rect(S.dockedX, f.origin.y, f.size.width, f.size.height), true);
}

// 把挂边状态告诉页面（挂在右边缘时狗要转身）
function sendDockState() {
  sendToPage({ type: 'dock', side: S.dockSide, peek: S.peeked });
}

// 鼠标此刻在不在宠物窗口里。窗口自己挪到鼠标下面（或者挪开）时不会来鼠标事件，只能这样主动查
function pointerOnWindow() {
  const f = S.win.frame;
  const p = $.NSEvent.mouseLocation;
  return p.x >= f.origin.x && p.x < f.origin.x + f.size.width && p.y >= f.origin.y && p.y < f.origin.y + f.size.height;
}

// 每 250 毫秒看一次：挂边的宠物该不该收起 / 滑出；用户拖动停没停
function watchDock() {
  try {
    drainSpool(); // 通知可能被系统合并掉，定时自查记录文件，保证事件不漏
    if (S.userDragged && Date.now() - S.lastDragAt > 400) finishDrag(); // 停 400 毫秒没再拖，算拖完
    if (S.win === null) return;
    const now = Date.now();
    const hovered = pointerOnWindow();
    if (hovered !== S.pointerInside) reportPointer(hovered, true); // 窗口自己挪到鼠标下面（或挪开）时不会有鼠标事件，靠这里补
    if (S.dockSide === 'none') return;
    if (hovered) S.lastHoverAt = now;
    if (S.peeked) {
      if (hovered || S.panelOpen || now < S.revealUntil) applyPeek(false, true);
    } else if (S.settings.edgeHide && !S.panelOpen && !S.userDragged && now - S.lastHoverAt > PEEK_DELAY && now >= S.revealUntil) {
      applyPeek(true, true);
    }
  } catch (e) {
    log('[dock] 出错: ' + e);
  }
}

// ===== 显示 / 隐藏 =====

// 把宠物叫出来（清除手动隐藏状态；插件停用期间不露面）
function showPet() {
  S.userHidden = false;
  if (S.pluginEnabled && S.win !== null) S.win.orderFrontRegardless;
}

// 去掉菜单栏图标（插件停用时）
function removeTray() {
  if (S.statusItem !== null) {
    $.NSStatusBar.systemStatusBar.removeStatusItem(S.statusItem);
    S.statusItem = null;
  }
}

// 按当前状态决定宠物窗口和菜单栏图标显示与否：
//   插件停用 → 窗口和菜单栏图标全部收起来；
//   插件启用 → 菜单栏图标在；窗口在用户没手动隐藏时显示。
function applyVisibility() {
  if (S.win === null) return;
  if (!S.pluginEnabled) {
    S.win.orderOut(NIL);
    removeTray();
    return;
  }
  setupTray();
  if (S.userHidden) S.win.orderOut(NIL);
  else S.win.orderFrontRegardless;
}

// ===== 插件开关 =====
// ZCode 把插件启用状态记在 ~/.zcode/cli/config.json 的 plugins.enabledPlugins 里（关闭写成 false）。
// 宠物实时盯着它：停用 → 窗口和菜单栏图标收起、事件不现身；重新启用 → 出现。这是隐藏宠物后最可靠的找回入口。

// 读配置里本插件是否启用。文件读不了或不是合法 JSON 时返回 null，表示状态未知，调用方保持现状
function readPluginEnabled() {
  try {
    const cfg = JSON.parse(readText(ZCODE_CONFIG) || '');
    const map = (cfg.plugins && cfg.plugins.enabledPlugins) || {};
    // 条目形如「插件名@市场名」，同一个插件可能装自多个市场，任一为启用即算启用
    const keys = Object.keys(map).filter((k) => k === PLUGIN_NAME || k.indexOf(PLUGIN_NAME + '@') === 0);
    if (keys.length === 0) return S.pluginEntrySeen ? false : true; // 从没见过条目按启用算；条目原本有、后来没了按停用算
    S.pluginEntrySeen = true;
    return keys.some((k) => map[k] === true);
  } catch (e) {
    return null;
  }
}

// 每 250 毫秒读一次插件启用状态（用户常常关了开关一秒就打开，查得太稀会错过）
function watchPlugin() {
  try {
    const enabled = readPluginEnabled();
    if (enabled === null || enabled === S.pluginEnabled) return;
    S.pluginEnabled = enabled;
    log('[plugin] 插件' + (enabled ? '已重新启用' : '已停用'));
    if (enabled) S.userHidden = false;
    applyVisibility();
  } catch (e) {
    log('[plugin] 出错: ' + e);
  }
}

// ===== 跟随 ZCode =====

// ZCode 现在是否在运行：先问系统的「正在运行的应用」列表，它说没有时再用 lsappinfo（系统自带的小工具）复核。
// 两个办法各自都可能偶尔漏报，只凭一次「没有」就退出的话，宠物会在 ZCode 开着的时候自己消失
function zcodeRunning() {
  if ($.NSRunningApplication.runningApplicationsWithBundleIdentifier(ZCODE_BUNDLE_ID).count > 0) return true;
  return runTool('/usr/bin/lsappinfo', ['find', 'bundleid=' + ZCODE_BUNDLE_ID]).trim().length > 0;
}

// 每秒问一次 ZCode 还在不在：连续两次都查不到，宠物跟着退出（宠物只在 ZCode 运行期间存在）
function watchZcode() {
  try {
    const running = zcodeRunning();
    const status = running ? 'yes' : 'no';
    if (status !== S.lastZcodeStatus) {
      log('[follow] ' + ZCODE_BUNDLE_ID + ' 运行状态: ' + status);
      S.lastZcodeStatus = status;
    }
    S.zcodeMisses = running ? 0 : S.zcodeMisses + 1;
    if (S.zcodeMisses >= 2) quitPet(ZCODE_BUNDLE_ID + ' 已退出，宠物跟着退出');
  } catch (e) {
    log('[follow] 出错: ' + e); // 查不了就不动，宁可多留一会儿
  }
}

// 退出宠物：先放掉「只跑一个」的锁
function quitPet(reason) {
  if (S.quitting) return;
  S.quitting = true;
  log('[app] 退出：' + reason);
  try {
    $.NSFileManager.defaultManager.removeItemAtPathError(LOCK_DIR, NIL);
    writeText(SPOOL_FILE, ''); // 记录里的事件都处理完了，清空
    $.NSFileManager.defaultManager.removeItemAtPathError(SPOOL_OLD, NIL);
  } catch (e) {
    // 清不干净也没关系：下次启动会按时间戳滤掉旧事件
  }
  $.NSApplication.sharedApplication.terminate(NIL);
}

// ===== 把 ZCode 调到前台 =====
// 分两步，各管一种情况（2026-12-17 逐一实测）：
//   1) 再启动一次 ZCode（不带参数）：ZCode 发现自己已在运行，会还原最小化的窗口，新进程随即退出。
//      这一步不能把 ZCode 从别的「空间」切回来——ZCode 全屏时独占一个空间，你切到别的软件后它在另一个空间里。
//   2) 用 open -b 打开 ZCode（等同于点程序坞图标）：macOS 会切到 ZCode 所在的空间并激活它。
function activateZcode() {
  const url = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(ZCODE_BUNDLE_ID);
  const bringForward = () => runTool('/usr/bin/open', ['-b', ZCODE_BUNDLE_ID]);
  if (url.isNil()) {
    bringForward();
    return;
  }
  const appPath = ObjC.unwrap(url.path);
  const exe = appPath + '/Contents/MacOS/' + appPath.split('/').pop().replace(/\.app$/, '');
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(exe)) {
    bringForward();
    return;
  }
  let done = false;
  const once = safe(() => {
    if (done) return;
    done = true;
    bringForward(); // 第 1 步做完（第二个实例已退出）再做第 2 步
  }, '把 ZCode 调到前台');
  const task = $.NSTask.alloc.init;
  task.setLaunchPath(exe);
  task.setStandardOutput($.NSPipe.pipe);
  task.setStandardError($.NSPipe.pipe);
  task.setTerminationHandler(() => once());
  task.launch;
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(1.5, false, () => once()); // 第二个实例迟迟不退出时最多等 1.5 秒
}

// ===== 会话名 =====

// 按会话编号查会话名：先查桌面端索引库，没查全再查命令行端会话库。
// 用系统自带的 sqlite3 命令行只读查询。回调收到 { 会话编号: 会话名 }，查不到的会话不在结果里
function lookupSessionNames(ids, cb) {
  // 编号只允许字母、数字、下划线、横线：编号要拼进 SQL 语句，先卡死格式防注入
  const safe = Array.from(new Set(ids)).filter((id) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id));
  if (safe.length === 0) {
    cb({});
    return;
  }
  const inList = safe.map((id) => "'" + id + "'").join(',');
  const sources = [
    [TASKS_DB, 'select task_id as id, title as name from tasks where task_id in (' + inList + ") and title <> ''"],
    [SESSIONS_DB, 'select id, title as name from session where id in (' + inList + ") and title <> ''"]
  ];
  const names = {};
  // 依次查每个来源，所有会话都拿到名字就提前停
  const tryNext = (i) => {
    const missing = safe.some((id) => !names[id]);
    if (!missing || i >= sources.length) {
      cb(names);
      return;
    }
    const out = runTool('/usr/bin/sqlite3', ['-readonly', '-cmd', '.timeout 500', '-json', sources[i][0], sources[i][1]]);
    try {
      for (const row of JSON.parse(out || '[]')) {
        if (row && row.id && typeof row.name === 'string') names[row.id] = row.name;
      }
    } catch (e) {
      // 输出不是 JSON（库文件损坏或表结构变了），当没查到
    }
    tryNext(i + 1);
  };
  tryNext(0);
}

// 按会话编号查每个会话「最近一轮」的结果。你中途手动停掉一轮时 ZCode 不发任何钩子事件，面板靠它判成「已中断」。
// ZCode 自己记在会话库的 turn_usage 表里，一轮结束才写一行：
//   status          completed 完成 / cancelled 取消 / error 出错
//   cancelled_by_user  1 = 你手动停的
// 回调收到 { 会话编号: { started_at, completed_at, status, by_user, error_type } }，没有记录的会话不在结果里。
// 查到「刚刚结束」的一轮时记一行日志（同一条只记一次），排查「面板为什么显示已中断」靠它。
// 属于 ZCode 内部存储、不是公开接口：表结构变了就查不到，面板退回只靠钩子判断
function lookupTurns(ids, cb) {
  // 编号只允许字母、数字、下划线、横线：编号要拼进 SQL 语句，先卡死格式防注入
  const safe = Array.from(new Set(ids)).filter((id) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id));
  if (S.loggedTurns === null) S.loggedTurns = {};
  if (!S.firstTurnsLogged) {
    S.firstTurnsLogged = true;
    log('[turns] 首次对账查询：' + safe.length + ' 个会话'); // 用来确认面板的定时对账在跑
  }
  if (safe.length === 0) return cb({});
  const inList = safe.map((id) => "'" + id + "'").join(',');
  const sql = 'select t.session_id as id, t.started_at, t.completed_at, t.status, t.cancelled_by_user as by_user, ifnull(t.error_type, \'\') as error_type ' +
    'from turn_usage t where t.session_id in (' + inList + ') and t.started_at = (select max(started_at) from turn_usage where session_id = t.session_id)';
  const turns = {};
  // -readonly 只读打开；.timeout 500 = 库被占用时最多等 500 毫秒；-json 让结果按 JSON 输出
  const out = runTool('/usr/bin/sqlite3', ['-readonly', '-cmd', '.timeout 500', '-json', SESSIONS_DB, sql]);
  try {
    for (const row of JSON.parse(out || '[]')) {
      if (!row || !row.id || typeof row.status !== 'string') continue;
      turns[row.id] = row;
      const key = row.id + ':' + row.completed_at;
      if (Date.now() - row.completed_at < 60000 && !S.loggedTurns[key]) {
        S.loggedTurns[key] = true;
        log('[turns] ' + row.id.slice(0, 13) + ' ZCode 记录里有一轮刚结束: ' + row.status + (row.by_user ? '（你手动停的）' : ''));
      }
    }
  } catch (e) {
    // 输出不是 JSON（库文件损坏或表结构变了），当没查到
  }
  cb(turns);
}

// ===== 页面 ↔ 外壳 =====

// 给页面送一条消息（页面里的 window.petShellNotify 接）
function sendToPage(msg) {
  if (S.web === null) return;
  // 先把消息转成 JSON 字符串，再把它写成页面里的字符串字面量，页面那头解析回来
  // 回调参数要传 JavaScript 的 null 或函数，不能传 NIL（脚本引擎会把 NIL 当函数调用，直接崩溃）；结果用不上，给个空函数
  S.web.evaluateJavaScriptCompletionHandler('window.petShellNotify&&window.petShellNotify(' + JSON.stringify(JSON.stringify(msg)) + ')', () => {});
}

// 页面加载完以后，把初始的透明度和挂边状态告诉它
function sendInitToPage() {
  if (S.pageReady) return;
  sendToPage({ type: 'opacity', value: S.settings.opacity });
  sendToPage({ type: 'muted', value: S.settings.muted });
  sendDockState();
  S.pageReady = true;
  const queued = S.queue; // 冷启动期间排队的几条，按原来的先后顺序补送
  S.queue = [];
  for (let i = 0; i < queued.length; i++) deliverEvent(queued[i]);
}

// 处理页面发来的消息
function onPageMessage(msg) {
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type !== 'drag') log('[page] 收到消息: ' + msg.type); // 拖动消息太频繁，不记
  if (msg.type === 'drag') {
    if (S.peeked) applyPeek(false, false); // 收起状态下拖它：先完整出来
    S.userDragged = true;
    S.lastDragAt = Date.now();
    S.lastHoverAt = Date.now();
    const f = S.win.frame;
    // 屏幕坐标向上为正，和页面里鼠标「向下为正」相反，所以纵向取反
    S.win.setFrameDisplay(rect(f.origin.x + (Number(msg.dx) || 0), f.origin.y - (Number(msg.dy) || 0), f.size.width, f.size.height), true);
  } else if (msg.type === 'expand') {
    // 面板展开：底边不动，往上、往右长。右边放不下时窗口会被挤向左，这时让页面把狗往反方向挪同样的距离，
    // 狗在屏幕上就原地不动（收起时窗口再回到原位）
    S.panelOpen = true;
    if (S.peeked) applyPeek(false, false); // 面板要完整显示，先出来
    const f = S.win.frame;
    const wa = workArea();
    const x = Math.max(wa.origin.x, Math.min(f.origin.x, wa.origin.x + wa.size.width - PANEL_W));
    const y = Math.max(wa.origin.y, Math.min(f.origin.y, wa.origin.y + wa.size.height - PANEL_H));
    S.expandShift = x - f.origin.x;
    S.win.setFrameDisplay(rect(x, y, PANEL_W, PANEL_H), true);
    if (S.expandShift !== 0) sendToPage({ type: 'shift', value: S.expandShift });
    const wf = S.web.frame;
    log('[panel] 展开：窗口 ' + PANEL_W + 'x' + PANEL_H + '，网页视图 ' + Math.round(wf.size.width) + 'x' + Math.round(wf.size.height));
  } else if (msg.type === 'collapse') {
    S.panelOpen = false;
    const f = S.win.frame;
    sendToPage({ type: 'shift', value: 0 }); // 狗挪回去
    S.win.setFrameDisplay(rect(f.origin.x - S.expandShift, f.origin.y, WIN_W, WIN_H), true); // 窗口回到展开前的横坐标
    S.expandShift = 0;
    clampIntoScreen();
    restoreDock(); // 面板收起后窗口变窄，挂边的重新贴回那条边
    S.lastHoverAt = Date.now();
  } else if (msg.type === 'reveal') {
    S.lastHoverAt = Date.now(); // 点了收起状态的宠物：完整滑出来
    applyPeek(false, true);
  } else if (msg.type === 'jump') {
    activateZcode();
  } else if (msg.type === 'menu') {
    const menu = buildMenu();
    // 用新版方法名 popUpMenuPositioningItem…：旧版的 popUpContextMenu… 在脚本引擎里没有带进来
    menu.popUpMenuPositioningItemAtLocationInView(NIL, $.NSEvent.mouseLocation, NIL);
    // 上面这一行要到菜单关掉才返回。菜单开着的时候鼠标事件都被菜单拿走，页面不知道鼠标去了哪里，
    // 所以关掉后告诉页面一声，再按鼠标此刻的真实位置补报一次（页面据此决定要不要自动收面板，见 app/index.html）
    sendToPage({ type: 'menuClosed' });
    reportPointer(pointerOnWindow(), true);
  } else if (msg.type === 'viewport') { // 页面视口大小：只记日志，用来确认面板展开后页面跟着变大了
    log('[panel] 页面视口 ' + msg.w + 'x' + msg.h);
  } else if (msg.type === 'names') {
    lookupSessionNames(Array.isArray(msg.ids) ? msg.ids : [], (map) => sendToPage({ type: 'names', id: msg.id, map: map }));
  } else if (msg.type === 'cursor') { // 页面说该用哪种鼠标指针（网页视图在这种窗口里自己换不了）
    setCursor(msg.name);
  } else if (msg.type === 'turns') { // 页面对账：要每个会话「最近一轮」的结果
    lookupTurns(Array.isArray(msg.ids) ? msg.ids : [], (rows) => sendToPage({ type: 'turns', id: msg.id, rows: rows }));
  }
}

// ===== 钩子事件 =====

// 读记录文件里还没处理过的行，逐条处理。钩子发来通知时调用，另外每 250 毫秒也会自查一次
// （通知可能被系统合并掉，自查保证不漏）
function drainSpool() {
  try {
    if (S.oldSpool !== null) { // 旧文件：轮换那一刻正好在写的钩子可能还往里追加了一行，一并读掉
      const oldText = readText(SPOOL_OLD) || '';
      const lines = oldText.slice(S.oldSpool.offset).split('\n');
      for (let i = 0; i + 1 < lines.length; i++) handleSpoolLine(lines[i]);
      S.oldSpool.offset += lines.slice(0, -1).join('\n').length + (lines.length > 1 ? 1 : 0);
      if (Date.now() > S.oldSpool.until) {
        $.NSFileManager.defaultManager.removeItemAtPathError(SPOOL_OLD, NIL);
        S.oldSpool = null;
      }
    }
    const text = readText(SPOOL_FILE) || '';
    if (text.length > S.offset) {
      const rest = text.slice(S.offset);
      const lines = rest.split('\n').slice(0, -1); // 最后一段要么是空、要么是还没写完的半行，都留到下次再读
      for (let i = 0; i < lines.length; i++) {
        S.offset += lines[i].length + 1;
        handleSpoolLine(lines[i]);
      }
      S.initialDrain = false;
    }
    // 文件太长就轮换：改名成旧文件，新事件写进新文件，读起来不会越来越慢
    if (S.oldSpool === null && text.length > SPOOL_LIMIT && S.offset === text.length) {
      $.NSFileManager.defaultManager.removeItemAtPathError(SPOOL_OLD, NIL);
      $.NSFileManager.defaultManager.movePathToPath(SPOOL_FILE, SPOOL_OLD);
      S.oldSpool = { offset: text.length, until: Date.now() + 60000 };
      S.offset = 0;
    }
  } catch (e) {
    log('[spool] 读记录文件出错: ' + e);
  }
}

// 处理记录文件里的一行
function handleSpoolLine(line) {
  try {
    if (!line) return;
    const data = JSON.parse(line);
    if (!data || typeof data.event !== 'string') return;
    if (S.initialDrain && Number(data.ts) && Date.now() - Number(data.ts) > STALE_MS) return; // 上次异常退出留下的旧事件
    if (data.event === 'show') { // 重复启动宠物＝想把它叫出来
      showPet();
      return;
    }
    if (data.event === 'quit') { // 测试时用来让宠物干净退出
      quitPet('收到退出通知');
      return;
    }
    if (data.event === 'eval' && DEBUG) { // 仅测试（启动时带 PET_DEBUG=1）：让页面跑一段脚本，结果写进日志，用来查页面里的真实状态
      S.web.evaluateJavaScriptCompletionHandler(String(data.js || ''), safe((result) => {
        log('[eval] ' + (result.isNil() ? '(无结果)' : ObjC.unwrap(result)));
      }, '调试脚本'));
      return;
    }
    if (!S.pageReady) { // 页面还没好：先记下来，等页面就绪再按顺序送过去（冷启动时钩子发得比页面加载快）
      S.queue.push(data);
      return;
    }
    deliverEvent(data);
  } catch (e) {
    log('[spool] 处理一行出错: ' + e + ' 原文: ' + line.slice(0, 200));
  }
}

// 把一条钩子事件交给页面（补上静音和前台状态，该现身时现身）
function deliverEvent(data) {
  try {
    data.muted = S.settings.muted;
    data.focused = isZcodeFrontmost();
    log('[event] ' + JSON.stringify(data));
    // 藏着的宠物收到「一轮结束 / 等你批准 / 等你回答」时自动现身；收在屏幕边上的先滑出来待一会儿
    const wake = data.event === 'stop' || data.event === 'permission_request' || data.event === 'awaiting_input';
    if (wake) {
      if (S.win === null || !S.win.isVisible) showPet();
      if (S.peeked) revealPet();
    }
    sendToPage({ type: 'event', data: data });
  } catch (e) {
    log('[event] 出错: ' + e);
  }
}

// ZCode 此刻是不是最前面的应用（用于「你正在看就不弹气泡」的防打扰规则）
function isZcodeFrontmost() {
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return !front.isNil() && ObjC.unwrap(front.bundleIdentifier) === ZCODE_BUNDLE_ID;
}

// ===== 菜单栏图标 =====

// 创建菜单栏图标（已存在就不重复建；插件停用时会被删掉、重新启用时重建）
// 它不是唯一的找回入口：菜单栏放不下时（刘海屏右侧已经排满），系统会把新图标排到刘海那一带，屏幕上看不到它（2026-12-25 实测）。
// 藏起来的宠物在「一轮结束 / 等你确认 / 等你回答」时会自己现身，把插件停用再启用也会
function setupTray() {
  if (S.statusItem === null) {
    S.statusItem = $.NSStatusBar.systemStatusBar.statusItemWithLength($.NSVariableStatusItemLength);
    // 图标本身的样子：优先用 2 倍图（32×32 像素，按 16×16 点来画，视网膜屏上才清楚），没有就退回 1 倍图，再没有就显示文字
    const button = S.statusItem.button;
    let image = $.NSImage.alloc.initWithContentsOfFile(S.pluginRoot + '/app/assets/tray@2x.png');
    if (!image.isNil()) image.setSize($.NSMakeSize(16, 16));
    if (image.isNil()) image = $.NSImage.alloc.initWithContentsOfFile(S.pluginRoot + '/app/assets/trayTemplate.png');
    if (image.isNil()) {
      button.setTitle('宠物'); // 没有图标文件就显示文字
    } else {
      image.setTemplate(true); // 黑白模板图，自动适配菜单栏深浅色
      button.setImage(image);
    }
    button.setToolTip('任务提醒桌宠'); // 和市场上的显示名保持一致
  }
  S.statusItem.setMenu(trayMenu()); // 每次都重建菜单，勾选状态才跟得上
}

// 往一个菜单里加满各项（右键菜单和菜单栏图标共用这一份）
// 不提供「开机自启」：宠物只在 ZCode 运行期间存在，由插件的钩子按需拉起
function addMenuItems(menu) {
  const actions = $.PetMenuActions.alloc.init;
  menu.setAutoenablesItems(false); // 勾选状态由我们自己维护，不让系统自动改
  // 加一项：title 文字；action 动作名（没有就传 null）；state 勾选状态；represented 挂在这项上的数据
  const add = (parent, title, action, state, represented) => {
    const item = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, action === null ? NIL : action, '');
    item.setTarget(actions);
    if (state !== undefined) item.setState(state);
    if (represented !== undefined) item.setRepresentedObject($(String(represented)));
    parent.addItem(item);
    return item;
  };
  add(menu, S.userHidden ? '显示宠物' : '隐藏宠物', 'toggleHide:');
  add(menu, '静音（不弹气泡）', 'toggleMute:', S.settings.muted ? 1 : 0);
  // 平时透明度：狗平时半透明免得挡住下面的内容，鼠标放到它身上或它提醒你时变实
  const opacity = add(menu, '平时透明度', null, undefined);
  const opacityMenu = $.NSMenu.alloc.init;
  opacityMenu.setAutoenablesItems(false); // 和主菜单一样，勾选状态自己维护
  for (const value of OPACITY_OPTIONS) {
    add(opacityMenu, value === 1 ? '不透明' : Math.round(value * 100) + '%', 'setOpacity:', Math.abs(S.settings.opacity - value) < 0.01 ? 1 : 0, value);
  }
  opacity.setSubmenu(opacityMenu);
  // 挂到屏幕边后，鼠标离开一会儿就横向收起来、只露出头；关掉它就只吸边、不收起
  add(menu, '贴边后自动收起', 'toggleEdgeHide:', S.settings.edgeHide ? 1 : 0);
  menu.addItem($.NSMenuItem.separatorItem);
  add(menu, '退出', 'quit:');
  return menu;
}

// 菜单栏图标点开的菜单：第一行是名字（禁用，只用来认），后面是和右键一样的各项
function trayMenu() {
  const menu = $.NSMenu.alloc.init;
  const title = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent('任务提醒桌宠', NIL, '');
  title.setEnabled(false);
  menu.addItem(title);
  return addMenuItems(menu);
}

// 生成右键用的菜单（每次右键都现建，勾选状态才跟得上）
function buildMenu() {
  return addMenuItems($.NSMenu.alloc.init);
}

// ===== 启动 =====

// 抢「只跑一个宠物」的锁：建一个目录。目录已存在时看里面的进程号——那个进程还活着就返回 false，是残留就删掉重来
function acquireLock() {
  const fm = $.NSFileManager.defaultManager;
  mkdir(DATA_DIR);
  for (let i = 0; i < 2; i++) {
    if (fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(LOCK_DIR, false, NIL, NIL)) {
      writeText(PID_FILE, String($.NSProcessInfo.processInfo.processIdentifier));
      return true;
    }
    const oldPid = Number(readText(PID_FILE));
    if (oldPid && processAlive(oldPid)) return false;
    fm.removeItemAtPathError(LOCK_DIR, NIL);
  }
  return false;
}

// 通知正在运行的宠物（钩子也用同样的方式通知，见 hooks/notify.js）
function notifyPet(payload) {
  appendSpool(JSON.stringify(Object.assign({ ts: Date.now() }, payload)));
  pingPet();
}

// 往记录文件追加一行。用系统壳的追加写（>>）：它是原子操作，多个会话的钩子同时写也各占一行。
// 不能用 createFileAtPath…：那个调用在文件已存在时会把文件清空，前面的行全没了（2026-12-17 实测）
function appendSpool(line) {
  // 数据通过 "$1" 传给壳，不拼进命令串，内容里有引号、空格也不怕
  const task = $.NSTask.alloc.init;
  task.setLaunchPath('/bin/sh');
  task.setArguments($(['-c', 'printf "%s\\n" "$1" >> "$2"', 'sh', line, SPOOL_FILE]));
  task.setStandardOutput($.NSPipe.pipe);
  task.setStandardError($.NSPipe.pipe);
  task.launch;
  task.waitUntilExit;
}
// 发一个系统通知叫醒宠物去读记录文件
function pingPet() {
  $.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately(EVENT_NAME, NIL, NIL, true);
}

// 脚本引擎的入口。出错时把位置写进数据目录的 pet-error.log（它自己的报错不带行号）
function run(argv) {
  try {
    return runApp(argv);
  } catch (e) {
    try {
      mkdir(DATA_DIR);
      writeText(DATA_DIR + '/pet-error.log', new Date().toISOString() + ' ' + e + '\n' + (e.stack || '') + '\n');
    } catch (e2) {
      // 连错误都记不了就算了
    }
    throw e;
  }
}

function runApp(argv) {
  S.pluginRoot = argv[0];
  mkdir(DATA_DIR);
  if (!acquireLock()) { // 已经有一个宠物在跑：让它现身，自己退出
    notifyPet({ event: 'show' });
    return 'already running';
  }

  // 先订阅钩子的通知再干别的：钩子一看到宠物进程就会把事件发过来，订阅晚了第一条就丢了
  $.NSDistributedNotificationCenter.defaultCenter.addObserverForNameObjectQueueUsingBlock(EVENT_NAME, NIL, NIL, () => drainSpool());

  loadSettings();
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1); // 1 = 附件模式：不显示程序坞图标、不在切换列表里
  const screens = $.NSScreen.screens;
  for (let i = 0; i < screens.count; i++) {
    const r = screens.objectAtIndex(i).frame;
    S.screenTop = Math.max(S.screenTop, r.origin.y + r.size.height);
  }

  // ---- 窗口位置：上次的位置还落在某块屏幕上才沿用，否则放主屏幕右下角 ----
  let pos = null;
  try {
    pos = JSON.parse(readText(POS_FILE) || 'null');
  } catch (e) {
    pos = null;
  }
  const mainArea = screens.objectAtIndex(0).visibleFrame;
  let x = pos && onSomeDisplay(pos.x, pos.y) ? pos.x : mainArea.origin.x + mainArea.size.width - WIN_W - 40;
  let yTop = pos && onSomeDisplay(pos.x, pos.y) ? pos.y : S.screenTop - (mainArea.origin.y + mainArea.size.height) + mainArea.size.height - WIN_H - 40;
  // 上次挂在屏幕左右边上的，这次继续挂着；位置正好贴着边的也算（旧版本存下来的位置没有挂边标记）
  let wa0 = workAreaForPoint(x, yTop);
  if (pos && onSomeDisplay(pos.x, pos.y)) {
    if (pos.dock === 'left' || pos.dock === 'right') S.dockSide = pos.dock;
    else if (x <= wa0.origin.x + EDGE_GAP) S.dockSide = 'left';
    else if (x + WIN_W >= wa0.origin.x + wa0.size.width - EDGE_GAP) S.dockSide = 'right';
  }
  if (S.dockSide !== 'none') {
    x = dockX(S.dockSide, wa0, WIN_W);
    S.dockedX = x;
    S.lastHoverAt = Date.now(); // 刚启动先完整露出，鼠标不在身上过一会儿再收
  }

  // ---- 悬浮窗：透明、无边框、置顶、不抢焦点、出现在所有桌面空间 ----
  const style = 0 | (1 << 7); // 无边框 | 不激活的面板（点它不抢走当前应用的焦点）
  const win = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    rect(x, S.screenTop - yTop - WIN_H, WIN_W, WIN_H), style, $.NSBackingStoreBuffered, false);
  win.setOpaque(false);
  win.setBackgroundColor($.NSColor.clearColor);
  win.setHasShadow(false);
  win.setLevel($.NSFloatingWindowLevel); // 盖在普通窗口之上
  win.setCollectionBehavior(1 | (1 << 8)); // 出现在所有桌面空间 + 全屏应用之上也能显示
  win.setHidesOnDeactivate(false); // 切到别的应用时不隐藏
  win.setIgnoresMouseEvents(false);
  S.win = win;

  // ---- 网页视图：显示 app/index.html，并接上「页面 → 外壳」的消息通道 ----
  const cfg = $.WKWebViewConfiguration.alloc.init;
  cfg.userContentController.addScriptMessageHandlerName($.PetPageHandler.alloc.init, 'pet');
  const web = $.WKWebView.alloc.initWithFrameConfiguration(rect(0, 0, WIN_W, WIN_H), cfg);
  web.setAutoresizingMask($.NSViewWidthSizable | $.NSViewHeightSizable); // 窗口放大缩小时跟着变（面板展开要用）
  web.setValueForKey(false, 'drawsBackground'); // 网页背景透明
  web.setUnderPageBackgroundColor($.NSColor.clearColor);
  win.setContentView(web);
  S.web = web;
  // 鼠标跟踪区：始终生效（不管窗口是不是关键窗口），事件交给 PetPointerRelay，由它把鼠标位置报给页面
  S.pointerRelay = $.PetPointerRelay.alloc.init;
  web.addTrackingArea($.NSTrackingArea.alloc.initWithRectOptionsOwnerUserInfo(rect(0, 0, WIN_W, WIN_H),
    $.NSTrackingMouseMoved | $.NSTrackingMouseEnteredAndExited | $.NSTrackingActiveAlways | $.NSTrackingInVisibleRect, S.pointerRelay, NIL));
  const pagePath = S.pluginRoot + '/app/index.html';
  const testQuery = env('PET_TEST_QUERY'); // 冒烟测试：环境变量里写 URL 查询串（如 testpanel=1），页面会自动开面板
  // 平时透明度和静音状态随页面地址带过去（页面一加载就生效，不用等外壳发消息），测试用的查询串接在后面
  const initQuery = 'opacity=' + S.settings.opacity + '&muted=' + (S.settings.muted ? '1' : '0') + (testQuery ? '&' + testQuery : '');
  const pageURL = $.NSURL.URLWithString(ObjC.unwrap($.NSURL.fileURLWithPath(pagePath).absoluteString) + '?' + initQuery);
  web.loadFileURLAllowingReadAccessToURL(pageURL, $.NSURL.fileURLWithPath(S.pluginRoot + '/app'));

  // ---- 定时任务 ----
  S.pluginEnabled = readPluginEnabled();
  if (S.pluginEnabled === null) S.pluginEnabled = true; // 启动时插件已是停用状态的话，宠物先不露面
  win.orderFrontRegardless; // 显示但不激活
  applyVisibility();
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(1.0, false, safe(sendInitToPage, '页面初始化')); // 页面加载需要一点时间
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.25, true, () => watchDock());
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.25, true, () => watchPlugin());
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(1, true, () => watchZcode());
  log('[app] 启动 pid=' + $.NSProcessInfo.processInfo.processIdentifier + '，跟随的应用=' + ZCODE_BUNDLE_ID + '，数据目录=' + DATA_DIR);
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.6, false, safe(() => { // 留一点时间让系统把激活状态送到位
    if (app.isActive) log('[focus] 启动后自己成了激活的应用，可能抢走了键盘输入（不应发生：宠物要由钩子转发脚本拉起）');
  }, '检查激活状态'));

  app.run; // 进入事件循环，直到退出
}

// 按某个位置（左上角坐标）找所在屏幕的可用区域——窗口还没建出来时用
function workAreaForPoint(x, yTop) {
  const cx = x + WIN_W / 2;
  const cy = S.screenTop - yTop - WIN_H / 2;
  const screens = $.NSScreen.screens;
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < screens.count; i++) {
    const sc = screens.objectAtIndex(i);
    const r = sc.frame;
    const dx = Math.max(r.origin.x - cx, 0, cx - (r.origin.x + r.size.width));
    const dy = Math.max(r.origin.y - cy, 0, cy - (r.origin.y + r.size.height));
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = sc;
    }
  }
  return best === null ? screens.objectAtIndex(0).visibleFrame : best.visibleFrame;
}
