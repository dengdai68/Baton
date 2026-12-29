import { validateInput } from "../../client/contracts/validate.mjs";

const fields = {
  wait:[], submit:[], fail:["reason"], record:["decisions"]
};

export function coordinateTool(scope, {serverValidation = false} = {}) {
  // Some constrained decoders treat a pattern as a full match. Keep the
  // non-whitespace check on the bridge, off the model-facing schema.
  const text = {type:"string",minLength:1,...(serverValidation && {pattern:"\\S"})};
  const actions = [...(scope.includes("manager") ? ["wait","submit"] : ["record"]), ...(scope.includes("automation") ? ["fail"] : [])];
  const properties = {};
  properties.decisions = {
    type:"array", minItems:1, description:"可随协调动作记录已确认的决定。" + (actions.includes("record") ? "仅记录时用 record。" : ""),
    items:{type:"object",additionalProperties:false,required:["summary"],properties:{
      summary:text, impact:text, rationale:{type:"string"}, affectedNodeIds:{type:"array",items:text,uniqueItems:true}
    }}
  };
  if (actions.includes("fail")) properties.reason = {...text,description:"仅 fail 必填，说明自动化无法继续的原因。"};
  properties.action = {type:"string",enum:actions};
  return {name:"coordinate",description:"登记任务状态或决定。点名时不执行等待或提交。与 ask_user 互斥，成功结束时提交。",
    inputSchema:{type:"object",additionalProperties:false,properties,required:["action"]}};
}

export function validateAction(tool, args) {
  const issue = validateInput(args, tool.inputSchema);
  if (issue) throw Error(issue.message);
  const required = [...fields[args.action]];
  if (args.decisions && args.action !== "record") required.push("decisions");
  if (Object.keys(args).length !== required.length + 1 || required.some(field => !Object.hasOwn(args,field)))
    throw Error(args.action + " 仅接受 action" + required.map(field => "、" + field).join(""));
}
