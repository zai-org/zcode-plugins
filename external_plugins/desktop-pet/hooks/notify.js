// hooks 转发脚本（macOS）：把 ZCode 的钩子事件转给桌面宠物。
// 用 macOS 自带的脚本引擎运行（/usr/bin/osascript -l JavaScript）：不依赖 python、node，也不需要装开发工具。
// 原则：绝不拖慢 ZCode——快读快转，任何失败都静默退出，永远返回 0。
// hooks.json 里每条命令开头都先判断 /usr/bin/osascript 在不在：不在（Windows、Linux）就什么都不做、正常退出，
// 免得 ZCode 每次触发钩子都记一条失败（这个插件目前只支持 macOS）。
// 事件追加写进数据目录里的记录文件，再用系统的「分布式通知」叫醒宠物去读（不占端口）；宠物没在跑就把它拉起来。
// 用法：osascript -l JavaScript notify.js <插件根目录>    钩子的原始数据从标准输入进来
// 移植到别的系统时，这个文件换成对应的脚本，只要往记录文件里写的每一行和这里一样（见下面的 payload），再按那个系统的办法叫醒宠物。
ObjC.import('AppKit');
ObjC.import('Foundation');

const EVENT_NAME = 'dev.zcode.plugin.desktop-pet.v2.event'; // 和外壳约定好的通知名（见 macos/pet.js）
// ZCode 钩子事件名 → 宠物事件名
const EVENT_MAP = {
  Stop: 'stop', // 一轮回复结束
  PermissionRequest: 'permission_request', // 弹权限确认等你点
  PostToolUseFailure: 'tool_failure', // 工具执行失败（含被你手动停掉）
  PostToolUse: 'busy', // 工具执行成功 → 回到「进行中」
  UserPromptSubmit: 'busy', // 你发出消息 → 该会话开始忙碌
  PreToolUse: 'busy' // 要调用工具 → 也在忙
};
// 开始调用这些工具时，智能体是在向用户提问或请用户批准方案，按「请求输入」处理
const QUESTION_TOOLS = ['AskUserQuestion', 'ExitPlanMode'];

// 读环境变量；没有返回空串
function env(name) {
  const value = $.NSProcessInfo.processInfo.environment.objectForKey(name);
  return value.isNil() ? '' : ObjC.unwrap(value);
}

const HOME = ObjC.unwrap($.NSHomeDirectory());
// 宠物的数据目录：位置、设置、日志都放这里，不放插件安装目录（升级插件不会丢）。
// ZCode 给插件分配数据目录时用它的（环境变量 ZCODE_PLUGIN_DATA），否则用自己的目录；PET_DATA_DIR 只供测试隔离
const GIVEN_DIR = env('ZCODE_PLUGIN_DATA');
const DATA_DIR = env('PET_DATA_DIR') || (GIVEN_DIR ? GIVEN_DIR.replace(/\/+$/, '') : HOME + '/Library/Application Support/zcode-desktop-pet');
const PID_FILE = DATA_DIR + '/pet.lock/pid'; // 宠物启动时把自己的进程号写在这里
// 事件写进这个记录文件（一行一条），再发系统通知叫醒宠物去读。和 macos/pet.js 里约定的一致
const SPOOL_FILE = DATA_DIR + '/events.jsonl';

// 取第一行非空文字并截断：错误信息里常带着整段命令输出，不能原样转发
function firstLine(text, limit) {
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line) return line.length <= limit ? line : line.slice(0, limit - 1) + '…';
  }
  return '';
}

// 读文本文件；没有返回 null
function readText(path) {
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(path)) return null;
  const text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  return text.isNil() ? null : ObjC.unwrap(text);
}

// 宠物是否正在运行：看它记下的进程号对应的程序还在不在
function petAlive() {
  const pid = Number(readText(PID_FILE));
  return pid > 0 && !$.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).isNil();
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
// 发一个系统通知叫醒宠物去读记录文件。不靠它传数据：系统会把挨得近的通知合并，连发的事件会丢
function pingPet() {
  $.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately(EVENT_NAME, $(), $(), true);
}

// 拉起宠物：放到后台跑，本脚本退出后它继续活着。不用等它起来——它一启动就会把记录文件里的事件读走。
// 写法上让「启动它的那个进程」立刻退出（nohup … & 后 sh 马上结束）：这样系统不会把宠物当成你亲手打开的程序、
// 不会让它变成最前面的应用（2026-12-25 实测：父进程多活几秒，宠物就会被激活，可能抢走键盘输入）
function launchPet(pluginRoot) {
  const script = pluginRoot + '/macos/pet.js';
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(script)) return; // 别的系统没有这个外壳，什么都不做
  // 用 sh 是为了借 nohup 把宠物和本脚本彻底分开；路径通过 "$1" "$2" 传进去，有空格也不怕
  const task = $.NSTask.alloc.init;
  task.setLaunchPath('/bin/sh');
  task.setArguments($(['-c', 'nohup /usr/bin/osascript -l JavaScript "$1" "$2" </dev/null >/dev/null 2>&1 &', 'sh', script, pluginRoot]));
  task.setStandardOutput($.NSPipe.pipe);
  task.setStandardError($.NSPipe.pipe);
  task.launch;
}

// 投递：事件先写进记录文件（写进去就不会丢），再叫醒宠物；宠物没在跑就拉起来
function deliver(pluginRoot, payload) {
  appendSpool(JSON.stringify(Object.assign({ ts: Date.now() }, payload)));
  pingPet();
  if (!petAlive()) launchPet(pluginRoot);
}

function run(argv) {
  const pluginRoot = argv[0];
  // 读标准输入里的钩子数据（ZCode 写进来的是一个 JSON 对象）
  let hook = {};
  try {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    if (!data.isNil()) {
      const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || '';
      if (text.length <= 256 * 1024) hook = JSON.parse(text) || {}; // 超大直接当空处理
    }
  } catch (e) {
    hook = {};
  }
  const name = hook.hook_event_name || hook.hookEventName;
  let event = EVENT_MAP[name];
  if (!event) return; // 不认识的事件，静默退出
  const tool = hook.tool_name || hook.toolName || '';
  if (name === 'PreToolUse' && QUESTION_TOOLS.indexOf(tool) >= 0) event = 'awaiting_input'; // 智能体在向用户提问

  // 项目名取工作目录的最后一级；会话编号优先取 stdin，兜底环境变量
  const cwd = hook.cwd || env('PWD');
  const project = cwd ? cwd.replace(/\/+$/, '').split('/').pop() : '';
  // 下面几项给面板判断状态用：工具名、是否被用户手动中断、错误摘要、这一轮结束时有没有回复文字、是不是你发了新消息
  const payload = {
    event: event,
    session_id: hook.session_id || env('CLAUDE_SESSION_ID') || '',
    project: project,
    tool: firstLine(tool, 64),
    is_interrupt: event === 'tool_failure' && hook.is_interrupt === true,
    error: event === 'tool_failure' ? firstLine(hook.error, 80) : '',
    has_text: event === 'stop' && String(hook.last_assistant_message || '').trim().length > 0,
    prompt: name === 'UserPromptSubmit' // 面板据此认出新一轮开始，重新计时
  };
  try {
    deliver(pluginRoot, payload);
  } catch (e) {
    // 送不出去也不能影响 ZCode
  }
}
