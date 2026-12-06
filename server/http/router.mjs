// Match paths after transport authorization and validate the declared operation.
import { queryScalar } from "../../client/contracts/queries.mjs";
import { validateInput } from "../../client/contracts/validate.mjs";
import { readJson, sendJson } from "./json.mjs";

/** Decode scalar URL values, retaining invalid types and repeated keys for the shared validator. */
function decodeQuery(searchParams, schema) {
  const result = Object.create(null);
  for (const [key, raw] of searchParams) {
    if (Object.hasOwn(result, key)) {
      // Every query field is scalar. A repeated value fails its declared type.
      result[key] = [];
      continue;
    }
    result[key] = queryScalar(raw, schema.properties[key]?.type);
  }
  return result;
}

/** Validate a decoded request and return the public diagnostic before any command runs. */
export function checkedInput(response, body, searchParams, contract) {
  const query = decodeQuery(searchParams, contract.query);
  const issue = validateInput(body, contract.body) || validateInput(query, contract.query, "query");
  if (!issue) return { body, query };
  sendJson(response, 400, { error: issue.message, field: issue.path });
  return null;
}

/** Read the bounded body once and publish only diagnostics produced by the shared contract. */
function checkedHandler({ handler, contract, bodyLimit }) {
  if (!contract) return handler;
  return async call => {
    const body = ["GET", "HEAD"].includes(call.request.method) ? {} : await readJson(call.request, bodyLimit);
    const input = checkedInput(call.response, body, call.searchParams, contract);
    return input ? handler({ ...call, ...input }) : true;
  };
}

/** Compile trusted route declarations once. URL pathname segments stay percent-encoded. */
function compilePath(path) {
  if (path === "*") return () => ({});
  if (!path.includes(":")) return (pathname) => (pathname === path ? {} : null);
  const pattern = path.split("/").map((segment) => {
    if (!segment.startsWith(":")) return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const [, name, constraint] = /^:(\w+)(?:\((.+)\))?$/.exec(segment);
    return `(?<${name}>${constraint || "[^/]+"})`;
  });
  const regex = new RegExp("^" + pattern.join("/") + "$");
  return (pathname) => regex.exec(pathname)?.groups ?? null;
}

/** A bare query key tests presence; a key/value pair checks its first value. */
function compileQuery(query) {
  if (!query) return () => true;
  const [name, value] = query.split("=");
  return value === undefined ? (search) => search.has(name) : (search) => search.get(name) === value;
}

/** Prepare an ordered dispatcher and expose the declarations used to build it. */
export function createRouter(groups) {
  const manifest = groups.flatMap(group => group.routes.map(({ method, path, query, contract }) => ({
    method, path, ...(query && { query }), ...(contract && { contract })
  })));
  const compiled = groups.map((group) => ({
    ...group,
    routes: group.routes.map((route) => ({ ...route, handler: checkedHandler(route), match: compilePath(route.path), matchesQuery: compileQuery(route.query) }))
  }));

  /** Exclusive namespaces also claim unsupported methods so their original guards and errors apply. */
  async function dispatch(call) {
    const { request, pathname, searchParams } = call;
    for (const group of compiled) {
      if (group.accepts && !group.accepts(pathname)) continue;
      group.before?.(call);
      for (const route of group.routes) {
        if (route.method !== "*" && route.method !== request.method) continue;
        const params = route.match(pathname);
        if (!params || !route.matchesQuery(searchParams)) continue;
        const matched = { ...call, params: { ...route.defaults, ...params } };
        if (group.dispatch) return (await group.dispatch(matched, route.handler)) !== false;
        await route.handler(matched);
        return true;
      }
      if (group.dispatch) return (await group.dispatch(call)) !== false;
    }
    return false;
  }
  return { manifest, dispatch };
}
