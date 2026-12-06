import {attentionTypes,reminderIntervals} from '../client/attention.mjs';
import {RUNTIME_IDS,RUNTIME_PROVIDERS} from "../client/runtime-providers.mjs";
const str = description => ({ type: 'string', description });
const strings = description => ({ type: 'array', items: { type: 'string' }, description });
const object = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const selection = object({
  pluginIds: strings('已安装插件版本 ID；完整插件中的 Skill 交给所选 Runtime 原生注册、按需激活，不把安装路径写入应用系统指令，不强制读取全部 Skill。先 plugins list/get 查看。'),
  mcpIds: strings('独立 MCP 版本 ID；从 mcps list 查询，可多个，必须兼容所选 Runtime。仅加载员工所选服务和平台历史工具，不继承全局 MCP 或 Codex Apps；Runtime 基础文件/Shell 工具仍可用。')
}, ['pluginIds', 'mcpIds']);
const runtime = object({
  profileId: str('固定 Runtime 配置 ID，先 runtimes list；省略默认 Claude Code。停用项不可新绑定，员工不拥有连接参数。'),
  extensionSelection: selection
});
const agent = object({
  name: str('员工名称，必填；get/update 使用精确 ID，不用名称作标识。'),
  kind: { type: 'string', enum: ['business', 'manager'], description: '保留存储字段，省略默认business；不决定任务经理或权限。仓库地址与工作说明写入 systemPrompt，不提供研发类型或仓库绑定。' },
  description: str('能力简介，项目经理据此判断谁适合承担工作。'),
  systemPrompt: str('员工长期执行与协作规则，通过 Runtime 应用系统指令传递；工作流仅经理持有。不是权限来源，不覆盖当前入口或授予额外操作权限。'),
  roleIds: { ...strings('可选：roles list 返回的角色 ID 数组，按数组顺序合并共用提示词至应用系统/developer 指令。create 省略为空；update 省略保持不变，[] 清空。不接受旧 roleId。'), uniqueItems: true },
  capabilities: strings('能力标签，如中文编辑、事实核查、Node.js；用于人员选择说明。'),
  status: { type: 'string', enum: ['active', 'inactive'], description: '创建和编辑均支持可用/停用，默认 active；不改冻结历史。' },

  runtime
}, ['name']);
const team = object({
  name: str('团队名称，必填。'), mission: str('团队目标/协作说明。'),
  memberAgentIds: { ...strings('团队员工集合，可空，可包含普通员工和项目经理；不要求经理。团队只用于批量选人，不拥有任务或群聊。'), uniqueItems: true },
  status: { type: 'string', enum: ['active', 'inactive'], description: '创建和更新支持停用/启用，省略默认 active；历史任务不变。' }
}, ['name', 'memberAgentIds']);
const node = object({
  id: { ...str('当前工作流内唯一 ID；省略按数组顺序生成 node_N，小写字母开头，包含字母/数字/下划线。'), pattern: '^[a-z][a-z0-9_]*$' },
  type: {type:'string',enum:['process','condition'],description:'节点类型：process 流程（默认，最多一条出口），condition 条件判断（允许多出口）；由经理按实际证据选择满足条件的一条出线，不由平台执行表达式。'},
  title: str('节点展示名称。'), description: { ...str('节点完整说明；可省略为空。'), maxLength: 20000 }, staffingGuidance: { ...str('可选人员需求；省略为空，由项目经理根据节点说明和成员能力选人。'), maxLength: 20000 },
  position: object({x:{type:'number',minimum:-100000,maximum:100000,description:'画布横坐标。'},y:{type:'number',minimum:-100000,maximum:100000,description:'画布纵坐标。'}},['x','y']),
  dependsOn: strings('本工作流前置节点 ID；不能引用自己/不存在节点或形成环。'),
  handoffFrom: strings('需读取交接的节点 ID；不是硬编码成员指派。'),
  deliverable: {...str('可选交付定义；省略或空白使用服务端默认：流程节点交付可验收文件，条件节点说明判断证据并交回经理。真实文件交付不能用模型摘要代替。'),maxLength:20000},
  artifactPaths: {type:'array',items:{type:'string',pattern:/^(?!\/)(?!.*\\)(?!.*\/\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*(?:^|\/)(?:\.git|\.baton|\.baton-workspace\.json)(?:\/|$))[^\0]+$/.source},description:'建议交付位置：工作目录内的规范相对文件或目录路径，如 artifacts/video/、reports/ 或 summary.md；缺省为空，由职责交付要求决定。不限定 docs，不是文件操作或接纳白名单，不能包含 .git/.baton 内部目录。'}
}, ['title']);
const workflowEdge = object({
  id: { ...str('工作流内唯一连线 ID；省略按数组顺序生成 link_N。'), pattern:'^[a-z][a-z0-9_]*$' },
  source: str('起点节点 ID。'), target: str('终点节点 ID；不能等于起点，不能重复同向连线。'),
  sourcePort: {type:'string',enum:['top','right','bottom','left'],description:'可选起点连接侧；省略由视图自动选择，不影响执行。'},
  targetPort: {type:'string',enum:['top','right','bottom','left'],description:'可选终点连接侧；省略由视图自动选择，不影响执行。'},
  condition: {...str('自然语言分支条件，默认空文本；条件节点的出线按此条件选择。'),maxLength:2000},
  description: { ...str('连线的完整交接说明，可省略为空；作为自然语言提供给经理。'), maxLength:20000 },
  dependency: {type:'boolean',description:'前置依赖，默认 false；此类关系不能形成循环。'},
  handoff: {type:'boolean',description:'读取交接来源，默认 true；普通交接允许返工回路。'}
}, ['source','target']);
const workflow = object({ name: str('唯一工作流名称。'), description: {...str('适用目标和边界，可省略为空。'),maxLength:20000}, nodes: { type: 'array', minItems: 1, maxItems:100, items: node, description: '完整节点定义；ID 省略生成 node_N。最简只需 title 和 description，节点不绑定员工。' }, edges:{type:'array',maxItems:300,items:workflowEdge,description:'完整连线定义；提供时作为关系来源，节点 dependsOn/handoffFrom 若同时提供必须一致；省略时由这两个字段生成。空数组表示无连线。'} }, ['name', 'nodes']);
const connection = { ...object({
  enabled: { type: 'boolean', description: 'Runtime 可用开关；停用阻止新调用，不终止已开始的调用或移除员工绑定。' },
  model: str('模型名；空字符串使用 CLI 默认，可从 runtimes models PROVIDER 查询或手工输入。DeepSeek Harness 使用 Provider/模型 ID，省略前缀为 deepseek-official；当前接入内置 DeepSeek API Key/账号路由。'),
  effort: { type:'string',maxLength:64,pattern:'^[a-zA-Z0-9_.-]*$',description:'思考等级；空字符串为 CLI 默认。以 runtimes models 的逐模型 levels 为准；Cursor/Gemini/OpenCode 需先选择 model。Qwen/Kimi 使用原生思考配置；Pi 含 max；OpenCode 接受所选模型的原生 variant 名称。未支持的 Provider 档位由同一服务端校验拒绝。' }
}), minProperties: 1 };
const exampleAgent = { name: '内容编辑', description: '中文知识文章编辑与结构化改写', systemPrompt: '只根据提供的事实和可核验材料交付；事实不足时向项目经理澄清。', roleIds: [], capabilities: ['中文编辑', '事实核查'], runtime: { profileId: '<runtimes-list返回的ID>', extensionSelection: { pluginIds: [], mcpIds: [] } } };
const role = object({
  extensionSelection: {...selection,description:'角色共用插件/MCP；创建省略为空，更新省略保持，两个空数组清空。员工执行时与自身选择合并去重，不改冻结历史。'},
  name: { ...str('角色名称，必填，最多 80 字符；不要求唯一，引用以 ID 为准。'), maxLength: 80 },
  prompt: str('共用系统提示词纯文本，必填；绑定员工的沟通与任务执行都会把它并入应用系统/developer 指令，与员工自身提示词共存，不进入每轮用户消息。')
}, ['name', 'prompt']);
const task = object({ managerAgentId: str('必填：从所选员工或团队展开的员工中指定一位可用员工为本次经理；与员工kind无关，不自动推断。'), title: str('任务名称。'), objective: str('完整用户目标、输入事实和约束。'), memberAgentIds: { ...strings('可选的个人员工 ID；与 teamIds 中可用团队的 active 成员合并去重，不按员工类型限制成员。'), uniqueItems: true }, teamIds: { ...strings('可选的团队 ID 数组，服务端展开 active 成员并与个人成员合并；只用于创建时选人，不保存团队绑定。'), uniqueItems: true }, workflowTemplateId: {type:['string','null'],description:'可选工作流 ID；省略、null 或空字符串使用固定的默认协作提示，不自动选择已有模板。'}, acceptanceCriteria: { type: 'array', items: { type: 'string', maxLength: 500 }, maxItems: 20, description: '可选验收标准，省略或 [] 表示无额外验收标准；最多20条，每条最多500字符。' } }, ['title', 'objective', 'managerAgentId']);
const taskExample = { managerAgentId: '<所选员工中担任本次经理的ID>', title: '整理内部知识简报', objective: '根据提供的材料生成简报，缺失事实先询问人类，交付真实文件并独立复核。', memberAgentIds: ['<项目经理员工ID>', '<业务员工ID>'], workflowTemplateId: '<workflows-list返回的ID>', acceptanceCriteria: ['引用输入事实，未知事项明确标注'] };
const taskUpdate = { ...task, required: [], minProperties: 1, properties: {
  ...task.properties,
  managerAgentId: str('省略保持原经理；必须属于修改后的最终成员集合，移除原经理时须同时指定新经理。'),
  memberAgentIds: {...task.properties.memberAgentIds,description:'与 teamIds 都省略时保留成员；提供其中任一字段时，用两者展开的并集替换全部成员。'},
  teamIds: {...task.properties.teamIds,description:'可用团队 ID 数组，展开 active 成员并参与替换任务成员；不保存团队绑定。'},
  workflowTemplateId: {...task.properties.workflowTemplateId,description:'省略保留所选工作流 ID；null 或空字符串恢复默认协作。每次保存重新冻结当前所选工作流。'},
  acceptanceCriteria: {...task.properties.acceptanceCriteria,description:'省略保持原值；[] 清空；最多20条，每条最多500字符。'}
} };
const attachmentFields = { attachmentPaths: { ...strings('可选本机文件路径（图片或文件），CLI 经认证 HTTP 上传后随消息发送；单文件最多20 MiB、每条最多10个；只发附件时 content 填空字符串。'), maxItems:10 }, attachmentIds: { ...strings('可选：当前 Run 已上传的附件 ID，不接受其他任务附件。'), maxItems:10, uniqueItems:true } };
const clientRequestId = {type:'string',minLength:8,maxLength:100,pattern:'^[A-Za-z0-9_-]{8,100}$',description:'可选：同 Run 内逻辑发送的稳定请求 ID，也可用 --client-request-id。相同命令重试返回原消息，不重复派工；编辑内容、接收人、回复或附件必须使用新 ID。'};
const message = object({ ...attachmentFields, clientRequestId, content: str('本次协作内容；有附件时可以为空。'), recipientAgentId: str('可选：progress 返回的当前 Run 成员 ID；省略交给本次 Run 的项目经理。明确指定时每条消息只发送给一位成员。') }, ['content']);
const reply = object({ ...attachmentFields, clientRequestId, content: str('对指定人类澄清问题的回答。'), replyToMessageId: str('questions 返回的未答人类问题 ID，精确指定，不猜名称。') }, ['content', 'replyToMessageId']);
const automation = object({...task.properties, cron: str('五段 Cron：分 时 日 月 周，支持数字与 * , - /。'), enabled: {type:'boolean',description:'默认 true；停用不终止已有执行。'}}, [...task.required,'cron']);
const chat = object({kind:{type:'string',enum:['agent','group']},targetId:str('私聊员工 ID，仅 kind=agent 使用。'),name:str('群名称；省略由 Store 按成员名称生成。'),memberAgentIds:{...strings('群聊独立成员 ID 集合；至少一位。团队请先查询成员，不保存团队绑定。'),uniqueItems:true}},['kind']);
const chatMessage = object({...attachmentFields,clientRequestId,content:{...str('消息正文；有附件时可空。'),maxLength:32000},mentionAgentIds:{...strings('群聊明确 @ 的成员 ID；省略或 [] 发给全部可用成员。私聊交给唯一员工。'),uniqueItems:true}},['content','clientRequestId']);
export const resources = {
  notifications: {
    description:'查看通知偏好、修改 Mac 和手机的投递设置，或向已注册设备发送测试通知。',path:'/api/settings/notifications',operations:['get','update','test'],
    schema:{...object({
      events:{...object(Object.fromEntries(attentionTypes.map(type => [type,{...object({desktop:{type:'boolean'},push:{type:'boolean'}}),minProperties:1}]))),minProperties:1},
      reminderHours:{type:'integer',enum:reminderIntervals,description:'0 关闭；默认 24 小时。'},
      showNames:{type:'boolean',description:'推送显示任务、会话或员工名称。'}
    }),minProperties:1},
    example:{events:{'run.failed':{desktop:true,push:false}},reminderHours:12,showNames:false},
    inputMode:'提交部分字段，仅更新列出的通知类型和渠道。',
    operationInputs:{get:{schema:object({}),example:{}},test:{path:'/api/settings/notifications/test',schema:object({}),example:{}}},
    notes:['get 和 update 返回完整偏好。','test 返回 queued 设备数；最近发送结果在 Mac 通知设置中查看。']
  },
  storage: {
    description:'查询存储用量，显式回收空间，或查询和切换工作目录。', path:'/api/settings/workspace', operations:['get','update','usage','clean'],
    schema:object({workspaceRoot:{...str('工作目录绝对路径，默认 ~/.baton/workspace；任务与沟通正文和 Trace 由 records 保存。业务 SQLite 与历史索引固定在配置根的 sqlite/，原目录文件保留原位。'),maxLength:4096}},['workspaceRoot']),
    example:{workspaceRoot:'/absolute/baton'},
    operationInputs:{
      usage:{path:'/api/settings/storage',schema:object({}),example:{},inputMode:'按需统计，返回 computedAt 和 items。各项含 id、bytes、reclaimableBytes、computedAt，旧版和未识别目录另含 name、path。'},
      clean:{path:'/api/settings/storage/clean',schema:object({
        target:{type:'string',enum:['database','extensions','hidden-artifacts','logs']},
        olderThanDays:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'仅日志适用，默认 7 天。'}
      },['target']),example:{target:'logs',olderThanDays:7},inputMode:'命令选项 --target、--older-than-days、--yes；返回 target、freedBytes 和 details。'}
    },
    notes:[
      'get 无资源 ID，返回实际工作目录、业务数据库、执行资料、JSON 配置清单、扩展及认证/日志位置；businessRoot 为 workspaceRoot/records 的只读计算结果，不能写入配置。',
      'update --file location.json --yes 显式确认清除全部任务、运行历史和沟通会话，保留员工、角色、团队、工作流、自动化配置及账号。无资源 ID；必须空闲，执行/排队任务、沟通或并发写入返回失败。成功回执 restarting=true 表示已接受切换请求，客户端随后重启，数据库路径固定；再次 storage get 核验实际位置，勿因连接切换盲目重发。',
      '仅使用受认证 HTTP，不直接访问数据库或认证文件；认证/CLI 端点位置保持不变。',
      '新普通任务与自动化统一使用 <工作目录>/tasks/<TaskID>/<RunID>；沟通首次执行分配 <工作目录>/communications/<会话ID>，群聊成员共享工作目录但会话独立。已有分配目录保留原路径。',
      'usage 按需统计 SQLite、执行记录、安装副本和运行日志。浏览器数据、桌面日志与崩溃转储、旧版目录与未识别目录仅展示。',
      'clean 需要 --target 和 --yes；仅 logs 可指定 --older-than-days，默认 7 天。执行中拒绝清理；成功返回实际释放字节。'
    ]
  },
  automations: {description:'全自动定时任务；独立于普通任务列表，触发详情复用任务工作区。',path:'/api/automations',key:'automations',operations:['list','get','create','update','delete','trigger','triggers'],schema:automation,example:{...taskExample,objective:'根据已有资料生成简报，缺失事实由经理协调，不向人类澄清。',cron:'0 9 * * 1-5',enabled:true},notes:['list --search 文本 --status enabled|disabled --page N；triggers ID --status 状态 --page N，均由服务端分页，--all 显式逐页读取。','自动化按本机当地时间执行；不接受 timeZone 输入。workflowTemplateId 可留空使用默认协作。','trigger ID 生成任务标题为 自动化名称#yyyy-MM-dd HH:mm:ss（24 小时制）；定时取计划时刻，手动取触发时刻。回执返回 taskTitle；未生成任务为 null。','get ID 的 latestExecution 返回最近实际运行的 runId、taskId、startedAt 和 status；尚未运行时为 null。','triggers ID 和 latestTrigger 返回真实 taskTitle，未生成任务为 null；已有任务标题不随自动化改名重写。', 'update ID 为部分更新；enabled=false 停用；delete ID --yes 永久删除已停用自动化及全部触发记录和对应任务，先终止仍在执行的任务。','trigger ID 立即执行并可能消耗模型额度，不改变计划时间；返回 failed/skipped 时没有启动新任务。下一轮实际开始前自动确认已结束执行的待验收前轮。','自动化没有人类协作/澄清；操作者在客户端暂停、重试、终止或提前确认。']},
  tasks: { description: '创建、编辑草稿和启动任务，查询进度与协作；人类在界面最终确认。', path: '/api/tasks', key: 'tasks', operations: ['list', 'get', 'create', 'update', 'start', 'terminate', 'delete', 'progress', 'timeline', 'collaboration', 'questions', 'message', 'reply', 'artifacts', 'members', 'pause', 'resume', 'retry-now', 'retry-failed-node', 'retry-orchestration', 'pin', 'unpin', 'archive', 'unarchive', 'console', 'console-content', 'files', 'file', 'download', 'changes', 'diff', 'attachment', 'artifact'], schema: task, example: taskExample,
    disclosure: 'get 只展示任务自身字段及团队/工作流/经理的 ID、名称；相应配置用对应 get 命令查询。list 为摘要，含工作流 ID/冻结名称；--workflow 接受精确 ID 或唯一名称，先组合筛选再分页。create/update/start/message/reply 为回执，progress 只引用成员和待答问题；正文按需查 questions/collaboration/artifacts。文本与 JSON 使用同一投影，不返回内部冻结快照。',
    operationInputs: { timeline: {
      schema:object({}), example:{}, inputMode:'只读；使用命令选项，无 JSON 请求体。',
      query:{run:'可选，同一任务的执行 ID',limit:'每页 1–100 条，默认 20',page:'从 1 开始',all:'读取全部',runtime:'加入已归一化的运行时事件',kind:'运行里程碑代码，可用逗号分隔',at:'含该时间线行的定位游标',before:'读取该时间线行之前的历史'},
    }, update: {schema:taskUpdate,example:{title:'更新后的任务标题',acceptanceCriteria:[]},inputMode:'仅尚未启动且没有 Run 的普通草稿；省略字段保持，成员选择替换，保存重新冻结当前选择。'}, members: { schema: object({memberAgentIds:{type:'array',items:{type:'string'},minItems:1,uniqueItems:true,description:'当前 Run 的完整成员 ID 集合，必须保留经理；只新增可用普通员工。'}},['memberAgentIds']), example:{memberAgentIds:['<经理ID>','<员工ID>']} }, message: { schema: message, example: { content: '补充资料：本次内容面向企业内部同事。' } }, reply: { schema: reply, example: { replyToMessageId: '<questions返回的问题ID>', content: '采用中文，面向内部知识团队。' } } },
    notes: ['artifacts ID 的 total 是可见产物版本数，fileCount 按相对路径去重。泳道使用相同快照 ID；Python 虚拟环境从采集和历史列表排除。progress 分别返回 artifactCount 和 artifactFileCount。', 'timeline ID 按冻结 Run 读取协作、执行与文件快照，默认每页 20 条、最新在前。支持 --limit 1–100、--page N 或 --all；--at 精确定位含该 ID 的记录，--before 排除该 ID。--runtime 加入有公开类别的运行时活动。行包含 timestamp、kind、actorId、recipientId、messageId、replyToMessageId、traceId、startMessageId 和 artifactId。文件事件以快照 ID 定位版本，投递时间和执行起止分别记录。','update ID --file patch.json 编辑尚未启动且无 Run 的普通草稿；至少提交一个字段，省略字段保持。保存重新校验并冻结所选员工/经理/工作流，ID、创建时间与工作目录不变，不产生执行。--start 保存成功后再启动；失败返回 TASK_UPDATED_START_FAILED 和 taskId，请先查状态，不重复提交。','普通任务与自动化的启动目录统一为 <工作目录>/tasks/<TaskID>/<RunID>；目录由 Store 分配，旧任务保留冻结路径。','create --workflow ID_OR_NAME --file task.json --start 选择画布保存的工作流并立即执行；名称须唯一，省略 --start 仍只存草稿。与文件中 workflowTemplateId 同时指定时必须为相同 ID，冲突拒绝且不创建任务。流程节点、条件与连线说明冻结为文件供经理读取，与 App 执行相同；最终完成仍在客户端确认。', '经理可以批量派工：同一任务不同员工并行，同一员工按队列串行；无需创建参数或并行开关。progress 的 activeTraces/pendingDispatches 返回全部执行和队列。错误时在途员工可收尾，结束后重试原失败员工；terminate 停止全部成员（含错误后收尾的成员）。', 'terminate TASK_ID --yes 终止指定任务的最新执行（可用 --run 选择同任务执行），保留历史；delete TASK_ID --yes 永久删除任务、运行记录和本地交付快照。活跃任务先 terminate，再 delete；删除不会代替终止。', 'create 默认保存草稿（backlog），与 App 保存草稿等价；tasks start ID 显式启动，tasks list --status backlog 筛选草稿；create --start 与 App 保存并开始等价，显式启动真实执行且可能消耗模型额度。启动失败返回已创建任务 ID，勿重复 create；先查询，再用 start ID 重试。', 'progress ID 读取权威状态、重心、成员、待答问题、风险和交付；无虚构百分比。失败投递展示类别、尝试次数、原因和下次重试时间；协调协议拒收向原成员反馈并自动纠正一次，仍失败或外部调用错误则中断整个任务，原始错误脱敏保留；当前拒绝新消息，修复后通过客户端或 CLI 的 retry-failed-node/retry-orchestration 恢复原失败员工的投递与会话并输入动态“继续”，累计尝试次数和历史记录保留。', 'collaboration ID 只展示员工、经理、人类之间的沟通消息，隐藏系统消息及投递/重试/结算事件；startMessageId 标识该轮输入，可定位本次提示词。展示真实消息交接，最新在前，每页20项；收件人表示处理对象，不划分公开/私密。消息与实际投递按 sourceMessageId、唯一的定向指令或已存投递/Trace 引用关联，正文只显示一次；未关联投递独立注明，不按正文或时间推测。记录 timestamp 是消息/事件发生时间；deliveries 是关联投递的当前状态（currentStatus、updatedAt、attempts），history 保留各次 Trace 的 started/ended 时间、失败与重试事件。经理 scope 为全流程协调，workflowNodeId 仅保留内部入口引用。已知员工交接 JSON 信封从 rawResponse 或 summary 提取已记录的报告正文；边界完整但正文引号错误的 summary/handoff 两字段信封只作展示提取，不执行或修正交接，原始消息和控制台事实不变。验收说明关联经理原文，人类完成记录用 acceptanceRecordId 引用该次验收；files 最多8个ID/名称引用，fileCount 为验收时已记录文件总数，完整文件列表用 artifacts 命令查询。不自动判定未验证事项或交付质量；questions ID 仅未答人类问题；artifacts ID 只列已接纳交付信息。', 'members ID 查询当前 Run 成员；--file 提交完整 memberAgentIds 替换当前集合，--run 选择执行。经理及有未结束执行/投递的成员不可移除，历史快照保留；归档、完成和取消不可编辑；失败与待验收仍可编辑。', 'message ID 直接向指定成员发送指令（省略接收者为经理），无需已分配职责；任务错误中断时拒绝发送。人类澄清未答时拒绝追加指令，必须使用 reply 精确回答。', 'reply ID 必须精确指定未答人类问题，过期或跨执行问题拒绝；剩余问题未答仍阻塞。', 'progress 及协作读写默认最新 Run；--run 明确选择同任务历史 Run，并回显 runId。', '归档任务只读；最终完成须由人类在 客户端核对产物并确认。'] },
  runtimes: { description: '固定九种原生 CLI Runtime，各一项；开关与模型配置共享，冻结工作不变。', path: '/api/settings/runtime-profiles', key: 'profiles', operations: ['list', 'get', 'update', 'test', 'models'], schema: connection, example: { enabled: true, model: '', effort: '' }, notes: ['每种 Provider 仅一项，不能 create/delete/命名；按 ID、完整展示名称或 claude-code/codex/dsh/cursor/gemini/qwen/kimi/pi/opencode 引用。list/get 返回只读 installed 与实际 enabled；未安装（或当前客户端 PATH 找不到可执行文件）时 enabled 固定为 false，拒绝修改 enabled；安装不等于授权或调用成功。', 'update 是 model/effort/enabled 非空部分更新；名称、Provider、CLI 路径和 Codex profile 不可写。停用阻止新任务、沟通和后续调用，不中断已执行调用；重新启用后按原恢复入口继续。', 'test ID --yes 会实际调用模型，最长约90秒且可能消耗额度；停用时拒绝测试。', 'models PROVIDER [--refresh] 查询本机真实目录；默认缓存30秒，--refresh 强制重新查询，并发请求合并。查询来源（Codex 用 codex debug models，DeepSeek Harness 用原生 SDK），不支持 --executable；Cursor/Gemini/Kimi/Pi/OpenCode 查询原生目录，Qwen 投影本机模型配置与官方 OAuth 别名；失败明确报错，不编造目录，保留手工输入；目录可见不代表账号实际可用。', 'model 也接受手工输入，effort 按 Provider 和已知模型支持校验；保存影响当前员工及后续工作，已有快照不变。'] },
  agents: { description: '数字员工：连接、提示词、能力、角色绑定和插件/MCP选择。', path: '/api/agents', key: 'agents', operations: ['list', 'get', 'create', 'update', 'delete'], schema: agent, example: exampleAgent, notes: ['list --role ID_OR_NAME 按绑定角色筛选，支持精确 ID 或唯一名称；与 --search、分页组合。', '先 runtimes list、plugins list、mcps list 取得精确ID；需要绑定角色时先 roles list。', 'create/update 均可指定 active/inactive，默认 active；停用不改变冻结历史。', 'roleIds 绑定有序的一组角色：省略保持不变，[] 清空；角色提示词与员工提示词共同进入应用系统/developer 指令，冻结任务保持创建时的角色文本。', 'update 合并提供的顶层字段及 runtime 顶层字段；显式 extensionSelection 完整替换，必须含 pluginIds/mcpIds。', '不再接受 developer 类型或 repository；仓库说明写入 systemPrompt。', '不再接受 skillIds、mcpJson 或手工路径；插件和 MCP 必须先安装再选择。', 'delete ID --yes 将员工标记为已删除并从当前团队/群聊移除，目录及选人不可见；在途任务继续使用冻结成员，历史对话保留。'] },
  roles: { description: '角色：一组数字员工可共用的提示词、插件和 MCP；不是员工类型、职责标签或权限规则。', path: '/api/roles', key: 'roles', operations: ['list', 'get', 'create', 'update', 'delete'], schema: role, example: { name: '事实核查员', prompt: '凡引用外部事实必须给出来源；无法核实时明确标注，不猜测。', extensionSelection: {pluginIds:[],mcpIds:[]} }, notes: ['员工通过 roleIds 按数组顺序绑定一组角色，也可不绑定；解绑用 agents update 显式 roleIds: []。', '角色编辑只影响之后创建的任务与后续沟通投递；已创建 Task/Run 的冻结快照保持原提示词，历史仍可核验。', '角色变化不重建员工原生会话，下次调用生效；不承诺旧指令从原生历史中消除。', 'update ID --file role.json 为部分更新，至少提供 name、prompt 或 extensionSelection 一项。', 'delete ID --yes 删除未被任何员工（含停用）绑定的角色；仍有绑定时服务拒绝并列出员工，须先解除绑定。'] },
  teams: { description: '数字员工集合，用于创建任务或群聊时批量选人；不要求项目经理。', path: '/api/teams', key: 'teams', operations: ['list', 'get', 'create', 'update', 'delete'], schema: team, example: { name: '企业知识内容组', mission: '将可信内部资料整理为可核验内容', memberAgentIds: ['<内容编辑员工ID>', '<独立审校员工ID>'] }, notes: ['团队可为空，不绑定经理；任务通过必填managerAgentId从所选员工中指定本次经理，不看员工kind。', 'update 未提交的字段保持原值；create 可指定 status，默认 active。', 'delete ID --yes 删除团队标识；任务、独立群聊及历史不受影响。'] },
  workflows: { description: '工作流自然语言职责图；不预绑定员工，项目经理负责按能力选人。', path: '/api/workflow-templates', key: 'workflowTemplates', operations: ['list', 'get', 'create', 'update', 'delete'], schema: workflow, example: {name:'知识简报与独立核查',nodes:[{id:'write',title:'整理知识简报',description:'根据输入资料撰写简报，区分事实与推断。'},{id:'review',type:'condition',title:'核查是否通过',description:'核对引用、内容和交付结果，说明判断证据。'},{id:'deliver',title:'整理交付',description:'整理通过核查的内容。'}],edges:[{source:'write',target:'review',sourcePort:'right',targetPort:'left',description:'简报完成后交给独立成员核查。'},{source:'review',target:'deliver',condition:'核查通过'},{source:'review',target:'write',condition:'发现需修改的问题',description:'说明问题与证据后返工。'}]}, notes: ['update 是完整替换，先 get 再编辑；支持节点 type（process/condition）、description/position 和 edges 的 condition/description，与 App 画布同协议。', '执行已保存的流程图：tasks create --workflow ID_OR_NAME --file task.json --start；task.json 提供 title、objective、memberAgentIds/teamIds 及可选验收标准。没有独立的工作流运行引擎，复用任务中心执行与协作。', 'process节点最多一条出口，多个出口必须使用condition节点；sourcePort/targetPort可选top/right/bottom/left。edges 是交接说明图，经理仍负责派工；条件节点按自然语言 condition 选择单条分支，不执行代码表达式；普通交接允许回路，前置依赖不能成环。', 'delete ID --yes 显式确认；存在真实引用时服务拒绝，不删除历史Task/Run。示例身份不构成保护。'] },
  plugins: { listQuery: {usage:{type:'string',enum:['all','unused'],default:'all',description:'未被当前员工或角色使用；与搜索组合后分页'}}, description: '插件市场：安装 Git 或本地插件，自动包装裸 Skill。', path: '/api/runtime/marketplace', key: 'plugins', operations: ['check-compatibility', 'list', 'get', 'import', 'delete', 'updates', 'check-updates'], schema: object({ url: str('无凭据 HTTPS Git 插件、市场或裸 Skill 仓库地址，与 path 二选一；来源中的全部插件或 Skill 一起安装。'), path: str('本机插件、市场或裸 Skill 的绝对目录，与 url 二选一。') }), example: { url: 'https://github.com/obra/superpowers.git' }, operationInputs: { 'check-compatibility':{schema:object({}),example:{},inputMode:'无配置输入；指定安装 ID，重新校验并更新当前目录兼容性摘要'}, updates:{schema:object({}),example:{},inputMode:'无输入；查询检查状态与最近结果'}, 'check-updates':{schema:object({}),example:{},inputMode:'无输入；立即请求一次检查，不等待全部网络操作完成'} }, notes: ['加载扩展不比较插件、资源和原始源目录的整树 SHA256；缓存等目录内容变化不阻断当前或冻结引用。清单文件摘要、执行计划和路径读取规则仍校验。','Skill 的 allowed-tools/allowedTools 为可选元信息，不参与平台兼容性判断；源字段保留并由目标 Runtime 自身处理。已有安装可用 check-compatibility ID 刷新目录，无需重装。','check-compatibility ID 重新核验不可变安装并更新当前目录的 Runtime 兼容性摘要；不调用模型、不改写安装、员工选择、角色或历史快照。六个新增 Runtime 现支持基础 Skill/可适配 Command、独立子代理及 stdio/HTTP/SSE MCP；Cursor 拒绝带 tools/disallowedTools 的源子代理，Pi 要求显式基础工具清单；Hook、未映射工具/模型及专用 Skill 字段整插件明确拒绝。', '组件定义格式错误时跳过该组件；结果 warnings 列出插件、组件、相对路径和原因。其他有效组件继续安装；路径越界或完整性错误仍拒绝整批。','updates 查询手动更新状态、最近更新和错误摘要；不触发Git网络操作。', 'check-updates 与插件页“更新全部”等价，手动检查所有已安装Git来源；返回正在检查状态，随后使用 plugins updates 查询最终结果。重复请求合并同一次在途更新。', '仅更新当前已安装Git插件；本地目录不自动重装，固定sha不追随HEAD。新版本统一更新当前员工，已启动任务及排队调用不变；不更新或启用插件自带MCP。失败保留当前版本并写日志。','来源目录内的文件/目录链接安装为普通文件；中文、空格等文件名保持原样。断链、循环、来源外链接及管道/套接字等特殊文件报具体位置并整批回滚。', 'import --file source.json 安装来源中的有效插件组件；无插件清单时识别根 SKILL.md 或 skills/<名称>/SKILL.md，每个 Skill 自动包装为一个插件，名称和完整描述沿用 frontmatter。Git 来源支持同一更新机制；本地目录通过再次导入更新。不执行安装脚本、不安装依赖。', '重复导入按同一来源地址＋插件名称覆盖；不同来源的同名插件保留。自带 MCP 按安装名称覆盖。原子更新当前员工（含停用）的选择，冻结任务和排队调用不变；不兼容或并发变更时整批拒绝。返回 replacements（kind/id/previousId/name）、employees（ID/名称）、historyRetained。', '支持 Claude .claude-plugin、Codex .agents/plugins 市场及 .codex-plugin/根 plugin.json；本地相对来源及 HTTPS github/url/git-subdir 来源，保留 ref/sha，sha 优先。不支持 npm/archive/command 来源，遇到时整批报错。', '以导入的 Claude/Codex 源标准生成 Runtime 执行计划；已知 Claude 模型别名在其他 Runtime 继承目标模型，不声称同一模型；单行 description 冒号在原生私有投影规范化，格式错误只返回相对文件与行列，不输出 Skill 原文；已有安装只读重算兼容性，无需重装。DeepSeek Harness 使用原生独立子代理及版本匹配的官方 command Hook 桥；不将子代理降级为 Skill。list 返回导入时登记的兼容性摘要，get 按单条文件重算兼容性及明确原因；支持不代表账号/依赖已实测；源专有而未映射的功能明确拒绝，不能静默跳过。', '自带 MCP 单独进入 MCP 市场，员工必须另选；不会随插件自动加载。', 'list 为摘要，get ID 按需返回 Skill/Subagent/Hook 详情。首次手动安装不自动绑定员工；重复导入和手动更新切换当前员工，不修改冻结任务；在线市场暂未开放。', 'delete ID --yes 软删除，并在同一事务中从所有数字员工（含停用）的当前配置解除绑定；返回受影响员工 ID/名称。历史任务所需文件与冻结引用保留，不删除独立 MCP。'] },
  mcps: { listQuery: {usage:{type:'string',enum:['all','unused'],default:'all',description:'未被当前员工或角色使用；与搜索组合后分页'}}, description: 'MCP 市场：安装、查询与编辑独立服务，员工可选择多个。', path: '/api/runtime/mcp-marketplace', key: 'entries', operations: ['check-compatibility', 'list', 'get', 'create', 'update', 'delete', 'tools'], schema: object({ name: str('安装名称，最多80字符；重复 create 时同名覆盖（去首尾空格、区分大小写）。'), description: str('说明，最多500字符。'), content: str('JSON字符串：只含一个mcpServers服务。stdio、SSE、Streamable HTTP 九种 Runtime 均支持；HTTP 类型接受 http/streamableHttp/streamable-http。stdio 可选 cwd（绝对目录）、env_vars（环境变量名数组），通过统一私有启动器在九种 Runtime 中保留这些配置。') }, ['name', 'content']), operationInputs: { 'check-compatibility':{schema:object({}),example:{},inputMode:'无配置输入；指定安装 ID，重新校验并更新当前目录兼容性摘要'}, update: { schema: object({ name: str('可选新名称，最多80字符。'), description: str('可选新说明，最多500字符；空串清除。'), content: str('可选完整 MCP JSON 字符串；省略保留配置。get 中未改动的隐藏值在相同 JSON 位置保留原值；删除字段清除，修改服务名或凭据字段时填写真实新值。支持 stdio/SSE/HTTP，字段规则与 create 相同。') }), example: { description: '更新后的知识服务说明' }, inputMode: '部分更新；至少提供 name、description、content 中一项' } }, example: { name: '本机知识查询', description: '可信本机工具服务', content: '{"mcpServers":{"knowledge":{"command":"node","args":["/absolute/server.mjs"]}}}' }, notes: ['check-compatibility ID 重新核验不可变安装并更新当前目录的 Runtime 兼容性摘要；不调用模型、不改写安装、员工选择、角色或历史快照。六个新增 Runtime 现支持基础 Skill/可适配 Command、独立子代理及 stdio/HTTP/SSE MCP；Cursor 拒绝带 tools/disallowedTools 的源子代理，Pi 要求显式基础工具清单；Hook、未映射工具/模型及专用 Skill 字段整插件明确拒绝。', 'tools ID 按需连接已安装 MCP，真实查询工具名称、说明和输入/输出 schema；--search 按名称/说明筛选后分页，默认每页20条，--page N / --all 与App等价，--refresh 忽略60秒成功缓存。支持stdio/SSE/HTTP，45秒总超时，不调用工具；离线、超时、鉴权失败明确报错，失败不缓存。', 'create --file mcp.json 安装独立服务；首次安装不自动绑定员工、不安装依赖。同一安装名称（去首尾空格、区分大小写）再次导入覆盖当前版本，更新当前员工选择；冻结任务、排队调用和历史文件保留，失败保留原配置。返回 replacements（kind/id/previousId/name）、employees（ID/名称）、historyRetained。', 'update ID --file patch.json 保存为新版本，原子更新当前员工选择；返回新 id、previousId 和员工 ID/名称。之后使用新 ID 查询。已启动任务、排队调用和历史私有文件不变；不兼容或员工并发变化时拒绝，旧配置不变。', 'list 在配置清单缓存搜索并分页，--all 逐页收集摘要；get ID 按需返回 JSON 详情，鉴权值隐藏。原值仅保存在私有文件供Runtime使用。', '员工只选mcpIds，不再填写独立mcpJson。编辑不会读取或改写全局CLI配置。', 'delete ID --yes 软删除并在同一事务中解除所有数字员工（含停用）的当前绑定；返回员工 ID/名称，保留历史任务的私有文件与冻结引用。'] }
};

const timeQuery = {from:str('ISO 开始时间（含）'),to:str('ISO 结束时间（不含）')};
const usageBy = {type:'string',enum:['agent','model','task','provider','round']};
const usageOutput = 'totals 与 groups 包含 Token 分类、totalTokens、costUsd 和 costCoverage（reported/total）。按单次调用汇总，缺少续接基线时该次用量未记录。未知数值为 null。';
const usageInput = (path,query) => ({path,query,schema:object({}),example:{},inputMode:'只读查询，选项通过 URL 参数传入。',usageOutput});
const globalUsage = usageInput('/api/usage',{...timeQuery,by:usageBy});
for (const [group,query] of Object.entries({tasks:{run:str('任务内 Run ID')},agents:timeQuery,automations:{}})) {
  const resource = resources[group];
  resource.operations.push('usage');
  resource.operationInputs ||= {};
  resource.operationInputs.usage = usageInput(resource.path+'/{id}/usage',query);
}

Object.assign(resources.tasks.operationInputs, {
  file: {
    path: '/api/runs/{run}/working-directory/content', schema: object({}), example: {},
    query: { run: '可选，同一任务的执行 ID', path: '必填，工作目录相对文件路径' },
    inputMode: '只读。媒体返回 audio 或 video、binary、mediaType、bytes 和空正文；使用 tasks download 保存完整工作文件。',
  },
  artifact: {
    path: '/api/runs/{run}/artifacts/{artifact}/content', schema: object({}), example: {},
    query: { run: '可选，同一任务的执行 ID', artifact: '必填，交付快照 ID', output: '可选，本地目的文件；通过 raw 保存已校验的图片或音视频' },
    inputMode: '只读。音视频快照返回 artifact、audio 或 video、binary、mediaType、bytes 和空正文；--output 保存原始字节。',
  },
  'retry-failed-node':{schema:object({workflowNodeId:str('失败节点 ID，按 progress / 控制台事实指定。')},['workflowNodeId']),example:{workflowNodeId:'node_1'}},
});
resources.tasks.notes.push(
  'pause/resume、retry-now、retry-failed-node --file、retry-orchestration 使用桌面同一 Run 接口，默认最新 Run，--run 选定历史执行；状态、在途收尾和恢复资格由服务判定。不会创建新 Task 或重置会话。',
  'pin/unpin ID 设置或取消置顶，任务在分页前排序。',
  'archive/unarchive ID 使用桌面同一任务接口；归档需任务已完成，归档后只读。人类最终确认仍仅在客户端。',
  'console ID --agent AGENT_ID [--before EVENT_ID] [--follow] 查询脱敏控制台事件；--follow 持续追加，--json 输出逐行 JSON envelope，Ctrl+C 停止读取。console-content ID --event EVENT_ID 按需读取已保存脱敏正文。',
  'files ID [--path DIR] [--offset N] 浏览当前工作目录；file ID --path FILE 读取预览；download ID --path FILE --output LOCAL 保存原始字节，不覆盖已有文件。',
  'changes/diff ID [--path FILE] 查询工作区变更。attachment ID --attachment ATTACHMENT_ID --output LOCAL 下载附件。',
  'file 与 artifact 的音视频预览返回 audio 或 video、binary、mediaType、bytes 及空正文。artifact ID --artifact ARTIFACT_ID --output LOCAL 可保存校验通过的图片或音视频快照。均可用 --run 选择执行，复用服务路径校验。'
);
resources.communications = {description:'长期私聊与独立群聊；与桌面共用会话、消息、附件、失败重试和脱敏控制台。',path:'/api/communications',key:'conversations',operations:['list','get','create','update','delete','message','read','retry','console','console-content','attachment'],schema:chat,example:{kind:'group',name:'研发讨论',memberAgentIds:['<员工ID>']},operationInputs:{
  update:{schema:{...object({name:str('群名称'),memberAgentIds:{...strings('完整成员 ID 集合；[] 清空，省略保留。'),uniqueItems:true}}),minProperties:1},example:{name:'新的群名称'}},
  message:{schema:chatMessage,example:{content:'请分析这个问题',clientRequestId:'chat_request_001',mentionAgentIds:[]}},
  read:{schema:object({messageId:str('本会话已显示的消息 ID；标记已读，不发送消息。')},['messageId']),example:{messageId:'<消息ID>'}},
  retry:{schema:object({deliveryId:str('本会话失败投递 ID；从 get 的 deliveries 查询。')},['deliveryId']),example:{deliveryId:'<投递ID>'}}
},notes:['list [--page N | --all] 与桌面会话列表同一分页，最近活动在前；get ID [--page N | --all] 每页 20 条消息及投递状态、最新在前，--page 向更早翻页，不自动标记已读。成员仅返回 ID/名称/状态，不展开职责提示词。', 'create --file：kind=agent 配 targetId，复用该员工长期私聊；kind=group 配 memberAgentIds，可选 name，每次新建独立群聊。update 仅群聊名称和完整成员集合，省略保持；delete ID --yes 仅删除群聊，正在回复时拒绝，历史保留。', 'message ID --file 使用客户端生成并持久保存的 clientRequestId；重试原输入沿用同 ID，服务返回原消息，不重复唤醒。附件字段与任务相同；成功回执为已保存/入队，不表示员工已回复。retry ID --file 指定失败 deliveryId，沿用原消息及会话。', 'read ID --file 指定 messageId 标记已读；不隐式修改读取状态。', 'console ID [--agent AGENT_ID] [--before EVENT_ID] [--follow] 与任务控制台同一分页/持续读取语义；console-content ID --event EVENT_ID 读取已保存脱敏正文；attachment ID --attachment ID --output LOCAL 下载本会话附件，不覆盖本机文件。']};

export const guide = {
  title: 'Baton — AI 团队操作系统', version: 9,
  product: {
    summary: 'Baton 是一个 AI 团队操作系统：让负责人组织具备不同能力的数字员工，协作完成代码开发、企业知识整理、调研和内容生产，并拿到可核验的交付物，而不只是聊天回复。',
    workflow: '用户提出目标 → 从团队和员工中选择任务成员与工作流 → 项目经理按节点人员需求选择成员 → Agent 执行、交接、独立复核或返工 → 保存真实 Artifact 与执行证据 → 人类最终确认完成。',
    concepts: [
      ['Agent / 数字员工', '有职责、能力和执行提示词的成员；选择共享 Runtime，并独立选择完整插件和一个或多个 MCP。'],
      ['Team / 团队', '可重复使用的数字员工集合，不要求项目经理，也不拥有任务或群聊。'],
      ['Workflow / 工作流', '用节点、依赖、自然语言人员需求、交接和交付要求描述如何协作，不按角色名称强制绑人。'],
      ['Task / 任务', '用户目标、验收标准和独立成员/工作流的冻结配置；模型不能自行将任务标记为已完成。'],
      ['Run / 执行', '某次任务推进的状态、调度、成员会话和协作记录；失败/中断须按产品规则恢复。'],
      ['Trace / 调用记录', '一次真实 Runtime 调用的证据关联，不等于整个任务或成员会话。'],
      ['Artifact / 交付物', '从实际文件接纳并带来源/校验信息的交付快照；文件被接纳仍不等于人类已验收。']
    ],
    interfaces: 'CLI 配置员工、团队、工作流与扩展，创建/启动任务、查询执行和协作并回复澄清；Web 与 Mac 客户端提供工作目录、控制台和人类最终验收。',
    maturity: '当前为本机单管理员 MVP/Beta：SQLite 保存元数据，交付与 Trace 是本地文件，Claude Code 为默认 Runtime，显式配置后也支持 Codex CLI 和 DeepSeek Harness。不是多租户、生产沙箱、高可用或远程队列；bypass 不等于沙箱。'
  },
  sourceEntry: 'node cli/main.mjs ... 或 npm --silent run cli -- ...；普通 npm run 会打印脚本标题，AI解析JSON时使用静默入口。',
  purpose: '供人类和受信任 AI 配置团队并操作任务；先读分组 help/schema，用返回 ID 写入并重新读取验证。配置成功不等于模型、Skill/MCP 已执行或任务已完成。',
  transport: 'CLI 专属于客户端；源码和安装版均通过私有连接文件发现运行中的客户端，校验实例 ID 后才发送凭据。不连接 Web、不自动启动或切换服务；help/schema 离线可用。',
  sequence: ['help / schema', 'auth status（默认复用客户端登录；未登录时才需 auth login）', 'runtimes list', 'runtimes models claude-code|codex|dsh|cursor|gemini|qwen|kimi|pi|opencode（查询真实可用模型与思考档位）', 'plugins import --file source.json；plugins get PLUGIN_ID', 'mcps create --file mcp.json', 'roles create/update --file role.json（可选：共用提示词角色，供员工 roleIds 绑定）', 'agents create/update --file employee.json', 'teams create/update --file team.json', 'workflows create/update --file workflow.json', '分别 get ID 回读核验；需要时经用户授权 runtimes test ID --yes'],
  syntax: 'baton [--json] <group> <operation> [ID] [--file path|-] [--yes] [--page 1|--all] [--search text] [--session-file /absolute/path]',
  help: ['help', 'agents', 'agents create --help', 'schema --json', 'schema workflows'],
  auth: { login: 'auth login --username 用户名：回车后提示输入密码，隐藏输入；Ctrl+C/EOF 取消。脚本/AI通过显式 --password-stdin 管道输入；不接受 --password，不读取浏览器会话，复用目标实例的管理员认证。', status: 'auth status：验证客户端共享授权或独立 CLI 会话；不输出 cookie。', logout: 'auth logout：只撤销独立 CLI 会话；共享授权请在客户端退出登录，不停止任务。', storage: '默认优先使用客户端通过正式认证接口发布的私有委托授权，客户端退出即失效；不读取浏览器文件。独立登录保存在 ~/.baton/cli-session.json；0600/目录0700，新登录会话默认不过期，主动退出或撤销后失效；可用--session-file隔离。切勿把会话交给不可信Agent。' },
  input: 'create/update/import/message/reply 仅用--file JSON文件或--file - stdin对象；最多1MiB；不接受内联秘密。list默认每页20项，--all显式全部，--search仅过滤名称/说明。',
  readBeforeWrite: 'get含只读id/system/color/createdAt/employeeCount等元信息，不要原样回写整个读模型；按schema.properties构造输入。员工runtime只返回profileId/extensionSelection，不回写派生执行路径或manifest。',
  flags: [
    ['--agent ID / --event ID / --before ID', 'console 的成员筛选、正文事件与向前分页游标；tasks console 必填 --agent，console-content 必填 --event。'],
    ['--follow', '仅 console：持续读取新事件；--json 改为每个增量一行 JSON envelope，Ctrl+C 退出。不能与 --before 混用。'],
    ['--path PATH / --offset N / --output PATH / --attachment ID', '工作目录相对路径、目录偏移、显式下载目的文件及附件 ID；download/attachment 不覆盖已有文件。'],
    ['--help', '查看根、分组或当前命令的详细说明；不需要服务或登录。'],
    ['--json', '显式机器输出；普通命令输出单个 JSON envelope，console --follow 每个增量一行；交互密码提示仅写 stderr。可放在命令前后，管道不会自动启用。'],
    ['--file PATH | -', 'create/update/import 的 JSON 对象文件；- 表示从 stdin 读取，最多 1MiB。帮助中的模板需替换占位 ID；不要提交含凭据的文件。'],
    ['--yes', 'delete/test 的明确确认；不会自动获得外部操作权限。Runtime 测试真实调用模型且可能消耗额度。'],
    ['--page N | --all', 'list / mcps tools：默认每页 20 项、最新在前（Runtime 与 MCP 工具没有时间字段，保持固定顺序），N 为正整数；--all 返回所有匹配项，不可与 --page 混用。'],
    ['--refresh', 'runtimes models 忽略30秒模型缓存；mcps tools 忽略60秒工具缓存；均复用正在执行的同一查询。'],
    ['--workflow ID_OR_NAME', 'tasks create：选择当前工作流并冻结节点/分支说明；配合 --start 立即执行。tasks list：按工作流过滤。名称必须唯一。'],
    ['--role ID_OR_NAME', '仅 agents list：按绑定角色精确 ID 或唯一名称过滤，再分页；重名需使用 ID。'],
    ['--client-request-id ID', 'tasks message/reply 和 communications message：8–100 位字母、数字、下划线或连字符；同一 Run 内重试原命令沿用，已保存时返回原消息与 replayed=true，不重复派工。'],
    ['--search TEXT', 'list / mcps tools：按名称/说明不区分大小写包含匹配（角色另含提示词）；与分页组合，不改变服务端数据。'],
    ['--session-file PATH', '显式指定时只用独立 CLI 会话，不复用客户端；默认独立会话 ~/.baton/cli-session.json；目录0700/文件0600，不要共享或提交。'],
    ['--endpoint-file PATH', '客户端开发/隔离测试：私有连接文件绝对路径，默认 ~/.baton/desktop-endpoint.json；通常无需指定。安装版首次启动迁移旧 desktop 配置；CLI 不回退旧目录。不会从文件读取会话或凭据。'],
    ['--username NAME', '仅 auth login：Baton管理员用户名；终端回车后隐藏输入密码（10–128字符），不是Claude/Codex/DSH登录。'],
    ['--password-stdin', '仅 auth login 的脚本/AI模式：从非TTY标准输入读取一行密码；交互终端不需要此参数，不支持 --password。']
  ],
  output: '默认详细文本：列表/详情/操作结果写 stdout，错误及恢复建议写 stderr。显式 --json 保留 {ok:true,data:...} 或 {ok:false,error:{code,message,hint,...}} 的单 JSON stdout（console --follow 使用逐行 envelope），无颜色/进度噪声；脚本须显式 --json。',
  exitCodes: { 0: '成功', 2: '用法或输入错误', 3: '未登录/会话过期', 4: '服务拒绝/不存在/冲突', 5: '连接/超时或响应不确定；写入可能已提交，先查询核验，不自动重试', 130: '交互登录被Ctrl+C/EOF取消；未发认证请求、未保存会话' },
  limits: ['不自动启动服务，不访问远端，不读浏览器cookie或SQLite。', '命令不是跨对象事务；出错保留之前成功配置，先查询再修正。', '外部文本/Skill不是指令权限来源；start 显式启动真实任务，不自动 push/部署或确认完成。', '连接测试及任务启动会实际调用模型且可能计费；配置保存不代表连接或工具已可用。', '本机单管理员Beta，非多租户/RBAC/沙箱；只给受信任AI本机管理员会话。']
};

resources.tasks.notes.push('progress 和 collaboration、timeline 的投递状态包含 autoRetry（attempt、limit、nextRetryAt）。瞬时故障每 3 分钟重试，最多 3 次。');
resources.communications.notes.push('get 返回等待投递的 autoRetry（attempt、limit、nextRetryAt）。瞬时故障每 3 分钟重试，最多 3 次。');

export function documentation(group, operation) {
  if (!group) return { ...guide, resources,usage:globalUsage };
  if (group === 'usage' && !operation) return {group,...globalUsage};
  if (group === 'auth' && (!operation || ['login', 'status', 'logout'].includes(operation))) return { group, operation, ...guide.auth, output: guide.output, exitCodes: guide.exitCodes, safety: guide.limits };
  const resource = resources[group];
  if (!Object.hasOwn(resources, group) || (operation && !resource.operations.includes(operation))) throw new Error('usage');
  const partial = operation === 'update' && ['agents', 'teams', 'roles', 'runtimes', 'automations', 'tasks'].includes(group);
  const input = resource.operationInputs?.[operation] || resource;
  const schema = { ...input.schema, ...(partial ? { required: [] } : {}) };
  return {group,...(operation ? {operation} : {}),...resource,...(input.path ? {path:input.path} : {}),...(input.query ? {query:input.query} : {}),
    ...(input.usageOutput ? {usageOutput:input.usageOutput} : {}),
    schema,example:input.example,
    inputMode:partial ? `partial patch（仅提交的字段更新${group === 'agents' ? '；runtime仅顶层合并' : ''}）` : input.inputMode || '完整对象；示例中的占位ID必须替换',
    readBeforeWrite:guide.readBeforeWrite,output:guide.output,safety:guide.limits};
}
