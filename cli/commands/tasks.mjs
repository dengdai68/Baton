import { tasks as inputs } from '../../client/contracts/tasks.mjs';
import { usageHelp } from './usage.mjs';

export const recoveryNote = '恢复范围是同一 Run 全部尚未解决的失败投递。原员工继续原会话，已成功和手动终止的工作不会重跑。';

export const taskExample = {
  managerAgentId: "<所选员工中担任本次经理的ID>",
  title: "整理内部知识简报",
  objective: "根据提供的材料生成简报，缺失事实先询问人类，交付真实文件并独立复核。",
  memberAgentIds: ["<项目经理员工ID>", "<业务员工ID>"],
  workflowTemplateId: "<workflows-list返回的ID>",
};

export const tasks = {
  description: "创建、编辑草稿和启动任务，查询进度与协作；人类在界面最终确认。",
  path: "/api/tasks",
  key: "tasks",
  operations: [
    "list",
    "projects", "create-project", "update-project", "move",
    "get",
    "create",
    "update",
    "start",
    "terminate",
    "delete",
    "progress",
    "timeline",
    "collaboration",
    "questions",
    "message",
    "reply",
    "artifacts",
    "members",
    "pause",
    "resume",
    "retry-now",
    "retry-failed-node",
    "retry-orchestration",
    "pin",
    "unpin",
    "archive",
    "unarchive",
    "stop-execution",
    "console",
    "console-content",
    "files",
    "file",
    "download",
    "changes",
    "diff",
    "attachment",
    "artifact",
    "usage"
  ],
  schema: inputs.create.input,
  example: taskExample,
  disclosure: "get 只展示任务自身字段及团队/工作流/经理的 ID、名称；相应配置用对应 get 命令查询。list/get 展示最新一次执行的当前成员（员工 ID、名称），草稿展示所选成员。list 含工作流 ID/冻结名称；--workflow 接受精确 ID 或唯一名称，先组合筛选再分页。" +
    "create/update/start/message/reply 为回执，progress 展示 workflowNodes（节点 ID、标题和状态），成员和待答问题只返回引用；正文按需查 questions/collaboration/artifacts。文本与 JSON 使用同一投影，不返回内部冻结快照。",
  operationInputs: {
    projects: { schema: inputs.projects.body, example: {}, inputMode: "列出全部项目及任务数，支持 --search 名称。" },
    "create-project": {schema: inputs["create-project"].body, example: {name:"内容运营"}, inputMode:"名称在当前工作空间内唯一，文件夹颜色由系统随机分配。"},
    "update-project": {schema: inputs["update-project"].body, example: {archived:true}, inputMode:"--project 指定项目；可改名、归档或恢复。"},
    move: {schema:inputs.move.body, example:{taskIds:["<任务ID>"],projectId:null},inputMode:"批量修改归属；项目 ID 可用 --project 名称代填；null 移出项目。"},
    "stop-execution": { schema: inputs["stop-execution"].body, example: { traceId: "<正在运行的 Trace ID>" } },
    timeline: {
      schema: inputs.timeline.body,
      example: {},
      inputMode: "只读；使用命令选项，无 JSON 请求体。",
      query: {
        run: "可选，同一任务的执行 ID",
        limit: "每页 1–100 条，默认 20",
        page: "从 1 开始",
        all: "读取全部",
        runtime: "加入已归一化的运行时事件",
        kind: "运行里程碑代码，可用逗号分隔",
        at: "含该时间线行的定位游标",
        before: "读取该时间线行之前的历史"
      }
    },
    update: {
      schema: inputs.update.input,
      example: { title: "更新后的任务标题" },
      inputMode: "仅尚未启动且没有 Run 的普通草稿；省略字段保持，成员选择替换，保存重新冻结当前选择。"
    },
    members: { schema: inputs.members.body, example: { memberAgentIds: ["<经理ID>", "<员工ID>"] } },
    message: { schema: inputs.message.input, example: { content: "补充资料：本次内容面向企业内部同事。" } },
    reply: {
      schema: inputs.reply.input,
      example: { replyToMessageId: "<questions返回的问题ID>", answers:[{selectedIndices:[0]}, {content:"面向内部知识团队。"}] }
    },
    usage: usageHelp("/api/tasks/{id}/usage", { run: inputs.usage.query.properties.run }),
    file: {
      path: "/api/runs/{run}/working-directory/content",
      schema: inputs.file.body,
      example: {},
      query: { run: "可选，同一任务的执行 ID", path: "必填，工作目录相对文件路径或本次 Run 的 Trace output 绝对文件路径" },
      inputMode: "只读。当前 HTML/HTM 单文件最多 10 MiB；超限用 tasks download 保存完整工作文件。媒体返回 audio 或 video、binary、mediaType、bytes 和空正文。"
    },
    download: {
      path: "/api/runs/{run}/working-directory/content",
      schema: inputs.download.body,
      example: {},
      query: { run: "可选，同一任务的执行 ID", path: "必填，工作目录相对文件路径或本次 Run 的 Trace output 绝对文件路径", output: "必填，本地目的文件" },
      inputMode: "只读下载，不覆盖已有目的文件。"
    },
    artifact: {
      path: "/api/runs/{run}/artifacts/{artifact}/content",
      schema: inputs.artifact.body,
      example: {},
      query: { run: "可选，同一任务的执行 ID", artifact: "必填，交付快照 ID", output: "可选，本地目的文件；通过 raw 保存已校验的图片或音视频" },
      inputMode: "只读。音视频快照返回 artifact、audio 或 video、binary、mediaType、bytes 和空正文；--output 保存原始字节。"
    },
    "retry-failed-node": { schema: inputs['retry-failed-node'].body, example: { workflowNodeId: "node_1" } }
  },
  notes: [
    "artifacts 和 timeline 通过 hasMore、nextBefore 分页，泳道使用相同快照 ID。progress 的 acceptanceReport 返回本次提交验收的经理报告。",
    "timeline ID 按冻结 Run 读取协作、执行与文件快照，默认每页 20 条、最新在前。支持 --limit 1–100、--page N 或 --all；--at 精确定位含该 ID 的记录，--before 排除该 ID。" +
      "--runtime 加入有公开类别的运行时活动。行包含 timestamp、kind、actorId、recipientId、messageId、replyToMessageId、traceId、startMessageId 和 " +
      "artifactId。文件事件以快照 ID 定位版本，投递时间和执行起止分别记录。",
    "update ID --file patch.json 编辑尚未启动且无 Run 的普通草稿；至少提交一个字段，省略字段保持。保存重新校验并冻结所选员工/经理/工作流，ID、创建时间与工作目录不变，不产生执行。--start " +
      "保存成功后再启动；失败返回 TASK_UPDATED_START_FAILED 和 taskId，请先查状态，不重复提交。",
    "普通任务与自动化的启动目录统一为 <工作目录>/tasks/<TaskID>/<RunID>；目录由 Store 分配，旧任务保留冻结路径。",
    "create --workflow ID_OR_NAME --file task.json --start 选择画布保存的工作流并立即执行；名称须唯一，省略 --start 仍只存草稿。与文件中 workflowTemplateId " +
      "同时指定时必须为相同 ID，冲突拒绝且不创建任务。流程节点、条件与连线说明冻结为文件供经理读取，与 App 执行相同；最终完成仍在客户端确认。",
    "经理可以批量派工：同一任务不同员工并行，同一员工按队列串行；无需创建参数或并行开关。progress 的 activeTraces/pendingDispatches 返回全部执行和队列。错误时在途员工可收尾，结束后重试原失败员工；terminate 停止全部成员（含错误后收尾的成员）。",
    "terminate TASK_ID --yes 终止指定任务的最新执行（可用 --run 选择同任务执行），保留历史；delete TASK_ID --yes 永久删除任务、运行记录和本地交付快照。活跃任务先 terminate，再 delete；删除不会代替终止。",
    "create/update 的 attachmentPaths 上传图片或文件，tasks get 查看附件 ID。更新时用 attachmentIds 保留原附件，省略两个字段则保持不变。",
    "create 默认保存草稿（backlog），与 App 保存草稿等价；tasks start ID 显式启动，tasks list --status backlog 筛选草稿；create --start 与 App 保存并开始等价，" +
      "显式启动真实执行且可能消耗模型额度。启动失败返回已创建任务 ID，勿重复 create；先查询，再用 start ID 重试。",
    "progress ID 读取权威状态、重心、成员、待答问题、风险和交付；无虚构百分比。失败投递展示类别、尝试次数、原因和下次重试时间；协调协议拒收向原成员反馈并自动纠正一次，仍失败或外部调用错误则中断整个任务，原始错误脱敏保留；" +
      "当前拒绝新消息，修复后通过客户端或 CLI 的 retry-failed-node/retry-orchestration 恢复原失败员工的投递与会话并输入动态“继续”，累计尝试次数和历史记录保留。",
    "collaboration ID 只展示员工、经理、人类之间的沟通消息，隐藏系统消息及投递/重试/结算事件；startMessageId 标识该轮输入，可定位本次提示词。展示真实消息交接，最新在前，每页20项；收件人表示处理对象，" +
      "不划分公开/私密。消息与实际投递按 sourceMessageId、唯一的定向指令或已存投递/Trace 引用关联，正文只显示一次；未关联投递独立注明，不按正文或时间推测。记录 timestamp 是消息/事件发生时间；" +
      "deliveries 是关联投递的当前状态（currentStatus、updatedAt、attempts），history 保留各次 Trace 的 started/ended 时间、失败与重试事件。经理 scope 为全流程协调，" +
      "workflowNodeId 仅保留内部入口引用。员工回复原样保留，正文中的 JSON 不触发协调。验收说明关联经理原文，人类完成记录用 acceptanceRecordId 引用该次验收。交付文件用 " +
      "artifacts 命令查询。不自动判定未验证事项或交付质量；questions ID 仅未答人类问题；artifacts ID 只列已接纳交付信息。",
    "members ID 查询当前 Run 成员；--file 提交完整 memberAgentIds 替换当前集合，--run 选择执行。经理及有未结束执行/投递的成员不可移除，历史快照保留；归档、完成和取消不可编辑；失败与待验收仍可编辑。",
    "message ID 直接向指定成员发送指令（省略接收者为经理），无需已分配职责；任务错误中断时拒绝发送。人类澄清未答时拒绝追加指令，必须使用 reply 精确回答。",
    "reply ID 必须精确指定未答人类问题，过期或跨执行问题拒绝；剩余问题未答仍阻塞。",
    "progress 及协作读写默认最新 Run；--run 明确选择同任务历史 Run，并回显 runId。",
    "归档任务只读；最终完成须由人类在 客户端核对产物并确认。",
    "pause/resume、retry-now、retry-failed-node --file、retry-orchestration 使用桌面同一 Run 接口，默认最新 Run，--run 选定历史执行；状态、在途收尾和恢复资格由服务判定。不会创建新 Task 或重置会话。",
    "pin/unpin ID 设置或取消置顶，任务在分页前排序。",
    "archive/unarchive ID 使用桌面同一任务接口；归档需任务已完成，归档后只读。人类最终确认仍仅在客户端。",
    "console ID --agent AGENT_ID [--before EVENT_ID] [--follow] 查询脱敏控制台事件；--follow 持续追加，--json 输出逐行 JSON envelope，Ctrl+C " +
      "停止读取。console-content ID --event EVENT_ID 按需读取已保存脱敏正文。",
    "files ID [--path DIR] [--offset N] 浏览当前工作目录；file ID --path FILE 读取预览；download ID --path FILE --output LOCAL 保存原始字节，不覆盖已有文件。",
    "changes/diff ID [--path FILE] 查询工作区变更。attachment ID --attachment ATTACHMENT_ID --output LOCAL 下载附件。",
    "file 与 artifact 的音视频预览返回 audio 或 video、binary、mediaType、bytes 及空正文。artifact ID --artifact ARTIFACT_ID --output LOCAL " +
      "可保存校验通过的图片或音视频快照。均可用 --run 选择执行，复用服务路径校验。",
    "progress 和 collaboration、timeline 的投递状态包含 autoRetry（attempt、limit、nextRetryAt）。瞬时故障每 3 分钟重试，最多 3 次。"
  ]
};
