// 工具执行策略层（单一权威）。
//
// 设计原则：模型发起的工具调用本身就是唯一的意图信号。
// 本模块只从三件事决定“能否执行”：
//   1. 执行范围（当前工作模式允许哪些工具）
//   2. 能力边界（开发工具是否开启 / 当前是否绑定了项目目录）
//   3. 参数结构不变量（文件名、扩展名、内容大小等可验证约束）
//
// 本模块的入参里没有用户原话，也不允许出现任何措辞匹配：
// 用户怎么说不会让一次合法调用被拦下，也不会让一次非法调用被放行。

const READ_ONLY_TOOL_NAMES = ['get_current_time', 'web_search', 'search_images', 'ask_user', 'fetch_webpage', 'search_github_ai', 'search_cinema', 'check_service_monitor', 'read_file', 'read_office', 'read_image', 'grep', 'list_files', 'load_skill', 'diagnose_app'];

// 计划模式（先方案后执行）只放行只读工具，防止模型没批准就改文件/控机
export const PLAN_MODE_TOOL_NAMES = READ_ONLY_TOOL_NAMES;

// 开发类工具（仅工作副本内活动；默认开启，由 st.devToolsEnabled 总闸控制，可在设置里关闭）
// 提醒：read_office / manage_skill 是普通用户随时可用的常驻工具，不放进本名单，否则默认关着开发工具时它们不会进入模型工具表。
// 同理，内置交付能力 write_file / list_files / html_to_pptx / extract_archive / build_app 也常驻（新用户不绑项目、不开开发工具也能做 PPT/Excel/解压、把 HTML 轻应用打包成 APK），不在本名单。
// build_app 只读取当前工作区/项目文件夹里的网页项目并在应用私有目录生成新 APK，安装必须由用户在系统弹窗里确认，不会改动本应用，因此不需要开发工具开关。
export const DEV_TOOL_NAMES = ['read_file', 'grep', 'apply_patch', 'list_checkpoints', 'restore_checkpoint', 'logcat', 'screencap', 'run_adb'];

// 在已登记项目目录内可直接使用的文件类开发工具（只读 + 项目内写）
// 注意：logcat 不放进这里，项目文件夹下不应暴露日志读取（App 自带 diagnose_app 已覆盖本进程日志诊断）。
export const PROJECT_FILE_TOOL_NAMES = ['read_file', 'grep', 'apply_patch', 'write_file', 'list_files', 'html_to_pptx', 'extract_archive'];

export const SAVE_FILE_MAX_CHARS = 8 * 1024 * 1024;

const deny = (summary, error) => ({ allow: false, summary, result: { ok: false, error: error || summary } });

/**
 * save_file 的结构化校验与归一化：只做可验证的约束，不判断用户“是不是要文件”。
 */
export function validateSaveFileArgs(rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  // 文件名：只保留 basename，去掉路径分隔符、控制字符和非法字符（防止目录穿越）
  const rawName = String(args.filename ?? args.name ?? args.title ?? '').trim();
  let filename = rawName.replace(/\\/g, '/').split('/').pop() || '';
  filename = filename.replace(/[\u0000-\u001f<>\u007c?*":]+/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  const rawDocType = String(args.docType ?? args.type ?? '').trim().toLowerCase();
  const docType = rawDocType === 'word' ? 'docx' : rawDocType === 'markdown' ? 'md' : rawDocType === 'excel' ? 'xlsx' : rawDocType;
  if (filename && !/\.[a-z0-9]{1,8}$/i.test(filename) && docType) filename = `${filename}.${docType}`;
  const rawContent = args.content ?? args.text ?? args.code;
  const content = rawContent == null ? '' : String(rawContent);
  if (content.length > SAVE_FILE_MAX_CHARS) {
    return deny(`文件内容过大（${Math.round(content.length / 1024)}KB），无法一次保存`, 'content too large');
  }
  const normalized = { ...args, filename, docType, openAfter: args.openAfter === true, shareAfter: args.shareAfter === true };
  // 只有显式给了内容才透传，缺省时交给 resolveSaveFileContent 用前文/模板兜底
  if (rawContent != null) normalized.content = content;
  return { allow: true, args: normalized };
}

const VALIDATORS = {
  save_file: validateSaveFileArgs,
};

/**
 * 统一授权入口。
 * @param {string} name 工具名
 * @param {object} args 模型给出的参数
 * @param {{mode?:'craft'|'plan'|'ask', devToolsEnabled?:boolean, projectRoot?:string}} ctx 执行上下文
 *   —— 注意：ctx 里刻意不包含用户消息文本。
 */
export function authorizeToolCall(name, args, ctx = {}) {
  const mode = ctx.mode || 'craft';
  if (mode === 'ask' || (mode === 'plan' && !PLAN_MODE_TOOL_NAMES.includes(name))) {
    return deny('当前模式不允许执行此操作', 'tool not allowed in current mode');
  }
  if (DEV_TOOL_NAMES.includes(name)) {
    const allowed = ctx.devToolsEnabled === true || (Boolean(ctx.projectRoot) && PROJECT_FILE_TOOL_NAMES.includes(name));
    if (!allowed) return deny('未开启开发工具', '未开启开发工具，请先在设置页打开「开发工具（实验）」开关');
  }
  const validate = VALIDATORS[name];
  if (validate) return validate(args);
  return { allow: true, args: args && typeof args === 'object' ? args : {} };
}
