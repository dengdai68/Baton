import { validateInput } from "../../client/contracts/validate.mjs";

export function coordinateTool(scope, {serverValidation = false} = {}) {
  const actions = [];
  if (scope.includes("manager")) actions.push("submit");
  if (scope.includes("automation")) actions.push("fail");
  if (!actions.length) return null;

  const properties = {action:{type:"string",enum:actions}};
  // Constrained decoders may interpret patterns as full matches. Check whitespace on the bridge.
  if (actions.includes("fail")) properties.reason = {
    type:"string",minLength:1,...(serverValidation && {pattern:"\\S"}),description:"仅 fail 必填，说明自动化无法继续的原因。"
  };
  return {name:"coordinate",description:[
    actions.includes("submit") && "工作全部结束后用 submit 提交验收，点名时不提交。",
    actions.includes("fail") && "自动化无法继续时用 fail 报告失败。",
    "与 ask_user 互斥，本轮正常结束后生效。"
  ].filter(Boolean).join(""),inputSchema:{type:"object",additionalProperties:false,properties,required:["action"]}};
}

export function validateAction(tool, args) {
  const issue = validateInput(args, tool.inputSchema);
  if (issue) throw Error(issue.message);
  if (args.action === "fail" && !Object.hasOwn(args,"reason")) throw Error("fail 必须提供 reason");
  if (args.action === "submit" && Object.hasOwn(args,"reason")) throw Error("submit 仅接受 action");
}
