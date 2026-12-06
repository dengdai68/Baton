// Match exact and parameterized paths on already authenticated requests.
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
  const manifest = groups.flatMap((group) => group.routes.map(({ method, path, query }) => (query ? { method, path, query } : { method, path })));
  const compiled = groups.map((group) => ({
    ...group,
    routes: group.routes.map((route) => ({ ...route, match: compilePath(route.path), matchesQuery: compileQuery(route.query) }))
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
