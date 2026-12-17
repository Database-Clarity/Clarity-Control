// esbuild injects this `fetch` into the real Worker modules for the LOCAL scheduled-batch CPU gate
// (schedule.mjs). There is NO network fallback. The state is set by the runner on
// globalThis.__scheduleCpu = { files: Map<path, value> } and never changes, so every invocation
// sees the same head. Responses are cached by request body: after warm-up the harness costs a
// Map lookup per subrequest and the measured CPU is the Worker's own (parsing included).
const sha = 'a'.repeat(40);
const cache = new Map();
const text = (value) => JSON.stringify(value);

function listTree(files, dir, depth) {
  const prefix = `${dir}/`;
  const paths = [...files.keys()].filter((path) => path.startsWith(prefix));
  if (!paths.length) return null;
  const level = (base, left) => {
    const children = new Map();
    for (const path of paths) {
      if (!path.startsWith(base)) continue;
      const rest = path.slice(base.length);
      const slash = rest.indexOf('/');
      const name = slash < 0 ? rest : rest.slice(0, slash);
      children.set(name, children.get(name) || slash >= 0);
    }
    return {
      entries: [...children].map(([name, isDir]) =>
        left <= 1 ? { name } : { name, object: isDir ? level(`${base}${name}/`, left - 1) : {} },
      ),
    };
  };
  return { object: level(prefix, depth) };
}

function graphql(body) {
  const { files } = globalThis.__scheduleCpu;
  const { query, variables } = JSON.parse(body);
  const blob = (value) =>
    value === undefined ? null : { oid: sha, isTruncated: false, text: text(value) };
  if (variables.branch) {
    const target = { oid: sha, tree: { oid: sha } };
    for (const [name, path] of Object.entries(variables)) {
      if (/^p\d+$/.test(name)) {
        const value = files.get(path);
        const i = name.slice(1);
        target[`o${i}`] =
          value === undefined
            ? null
            : query.includes(`o${i}:file(path:$p${i}){object{... on Blob{oid}}}`)
              ? { object: { oid: sha } }
              : { object: blob(value) };
      } else if (/^t\d+$/.test(name)) {
        const start = query.indexOf(`${name}:file(path:$${name})`);
        const end = query.indexOf(' t', start + 1);
        const depth = (query.slice(start, end < 0 ? undefined : end).match(/entries\{/g) ?? [])
          .length;
        target[name] = listTree(files, path, depth);
      }
    }
    return { data: { repository: { ref: { target } } } };
  }
  const repository = {};
  for (const [name, expression] of Object.entries(variables)) {
    if (!/^e\d+$/.test(name)) continue;
    repository[`o${name.slice(1)}`] = blob(
      files.get(expression.slice(expression.indexOf(':') + 1)),
    );
  }
  return { data: { repository } };
}

/** A pipeline run as GitHub returns it (~5 KB with its repository objects), all completed. */
function pipelineRuns() {
  const repository = {
    id: 1,
    node_id: 'R'.repeat(20),
    name: 'Live-Clarity-Database',
    full_name: 'Database-Clarity/Live-Clarity-Database',
    private: false,
    owner: Object.fromEntries(
      ['login', 'node_id', 'avatar_url', 'url', 'html_url', 'type'].map((k) => [k, `${k}`.repeat(8)]),
    ),
    ...Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`url_${i}`, `https://api.github.com/repos/x/y/${i}{/z}`]),
    ),
  };
  return {
    total_count: 5000,
    workflow_runs: Array.from({ length: 10 }, (_, i) => ({
      id: 9000 + i,
      name: 'Editor data pipeline',
      head_branch: 'editor-data',
      head_sha: sha,
      path: '.github/workflows/pipeline.yml',
      status: 'completed',
      conclusion: 'success',
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:05:00Z',
      run_attempt: 1,
      head_commit: { id: sha, message: 'Kick publish', author: { name: 'x', email: 'y' } },
      actor: repository.owner,
      triggering_actor: repository.owner,
      repository,
      head_repository: repository,
    })),
  };
}

export async function fetch(input, init) {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  globalThis.__scheduleCpu.calls = (globalThis.__scheduleCpu.calls ?? 0) + 1;
  const respond = (key, make, status = 200) => {
    let body = cache.get(key);
    if (body === undefined) cache.set(key, (body = text(make())));
    return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
  };
  if (url.hostname === 'raw.githubusercontent.com' && url.pathname.endsWith('/aliases.json'))
    return respond('aliases', () => globalThis.__scheduleCpu.aliases ?? {});
  if (url.origin !== 'https://api.github.com') throw new Error(`CPU fixture blocked ${url.href}`);
  if (url.pathname.endsWith('/access_tokens') && method === 'POST')
    return respond('token', () => ({ token: 'synthetic' }));
  if (url.pathname === '/graphql' && method === 'POST')
    return respond(init.body, () => graphql(init.body));
  if (url.pathname.endsWith('/git/trees') && method === 'POST')
    return respond('sha', () => ({ sha }));
  if (url.pathname.endsWith('/git/commits') && method === 'POST')
    return respond('sha', () => ({ sha }));
  if (url.pathname.includes('/git/refs/heads/') && method === 'PATCH')
    return respond('ref', () => ({ object: { sha } }));
  if (url.pathname.includes('/contents/schedule/batches/') && method === 'GET') {
    const dir = url.pathname.slice(url.pathname.indexOf('/contents/') + '/contents/'.length);
    return respond(`contents:${dir}`, () => {
      const { files } = globalThis.__scheduleCpu;
      const prefix = `${dir}/tooltips/`;
      return [...files.keys()].some((path) => path.startsWith(prefix))
        ? [{ name: 'tooltips', type: 'dir', sha }]
        : [];
    });
  }
  if (url.pathname.endsWith('/actions/workflows/pipeline.yml/runs') && method === 'GET')
    return respond('runs', pipelineRuns);
  if (url.pathname.includes('/contents/publish/kicks/') && method === 'PUT')
    return respond('kick', () => ({ commit: { sha } }), 201);
  throw new Error(`CPU fixture blocked ${method} ${url.pathname}`);
}
