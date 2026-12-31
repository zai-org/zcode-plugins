#!/usr/bin/env node
/**
 * Gitea MCP server (gitea plugin).
 *
 * Zero-dependency stdio JSON-RPC 2.0 server wrapping the Gitea REST API
 * (/api/v1). Requires Node >= 18 (global fetch).
 *
 * Configuration is resolved per call, env over file:
 *   - GITEA_URL   base URL of the Gitea instance (e.g. https://gitea.example.com)
 *   - GITEA_TOKEN API token with the required scopes
 *   - GITEA_MCP_CONFIG  path to a JSON config file (default ~/.config/gitea/mcp.json)
 *   The config file is {"url": "...", "token": "..."} with 0600 permissions.
 *
 * Output is deliberately minimal (modelled on github-mcp-server's "minimal"
 * types): raw Gitea objects embed full user and repository objects (a single
 * PR carries two complete repos), so every tool maps the response through a
 * shaper below, nulls/empties are pruned, JSON is compact, lists are one row
 * per line, and long text (bodies, comments, diffs) is clipped with a marker.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const SERVER_NAME = "gitea";
const SERVER_VERSION = "0.2.0";
const MAX_OUTPUT_CHARS = 40000;
const DEFAULT_LIMIT = 20;
const BODY_MAX = 6000; // issue / PR body in get_* (full=true lifts it)
const COMMENT_MAX = 1500; // per comment in get_issue (full=true lifts it)
const DEFAULT_COMMENTS = 20; // most recent comments returned by get_issue
const DIFF_MAX = 20000; // default diff cap for get_pr

class ConfigError extends Error {}
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- config ----

async function loadConfig() {
  let file = {};
  const path =
    process.env.GITEA_MCP_CONFIG ||
    join(homedir(), ".config", "gitea", "mcp.json");
  try {
    file = JSON.parse(await readFile(path, "utf8"));
  } catch {
    /* absent or invalid: env vars may still carry everything */
  }
  const url = String(process.env.GITEA_URL || file.url || "")
    .trim()
    .replace(/\/+$/, "");
  const token = String(process.env.GITEA_TOKEN || file.token || "").trim();
  return { url, token, path };
}

const CONFIG_HELP = (cfg) =>
  `Gitea is not configured. Either set GITEA_URL and GITEA_TOKEN in the ` +
  `environment, or create ${cfg.path} as {"url": "https://your-gitea", ` +
  `"token": "<api-token>"} with 0600 permissions. Mint a scoped token in ` +
  `Gitea under Settings -> Applications -> Access Tokens, then run the ` +
  `gitea setup skill or the whoami tool to verify.`;

// ------------------------------------------------------------------ http ----

function splitRepo(repo) {
  const m = /^([\w.\-]+)\/([\w.\-]+)$/.exec(String(repo || "").trim());
  if (!m) throw new Error(`Invalid repo "${repo}" — expected "owner/name".`);
  return { owner: m[1], name: m[2] };
}

async function apiCall(cfg, method, path, { query, body, raw } = {}) {
  if (!cfg.url || !cfg.token) throw new ConfigError(CONFIG_HELP(cfg));
  const url = new URL(cfg.url + path);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const headers = {
    Authorization: `token ${cfg.token}`,
    Accept: raw ? "application/vnd.gitea.raw" : "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`Cannot reach ${cfg.url}: ${e.cause?.code || e.message}`);
  }
  const meta = {
    scopes: res.headers.get("x-oauth-scopes"),
    link: res.headers.get("link"),
    total: res.headers.get("x-total-count"),
  };
  if (!res.ok) {
    let detail = "";
    try {
      const j = await res.json();
      if (j && j.message) detail = j.message;
    } catch {
      /* non-JSON error body */
    }
    let msg = `HTTP ${res.status}${detail ? `: ${detail}` : ` ${res.statusText}`}`;
    if (res.status === 401)
      msg += ` — the token was rejected. Check that it is valid and not expired (whoami shows the scopes the server sees).`;
    if (res.status === 403)
      msg += ` — the token may lack the required scope (e.g. read:issue / write:repository).`;
    if (res.status === 404)
      msg += ` — check owner/repo spelling, and that the token scope covers it. It may also be an endpoint your Gitea version does not expose.`;
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return { data: null, ...meta };
  if (raw) return { data: await res.text(), ...meta };
  return { data: await res.json(), ...meta };
}

// GET a list endpoint; unwraps the {data:[...]} / {workflow_runs:[...]} envelopes.
async function apiList(cfg, path, opts = {}) {
  const r = await apiCall(cfg, "GET", path, opts);
  const d = r.data;
  let items = d;
  if (!Array.isArray(d)) {
    if (Array.isArray(d?.data)) items = d.data;
    else if (Array.isArray(d?.workflow_runs)) items = d.workflow_runs;
    else if (Array.isArray(d?.entries)) items = d.entries;
    if (r.total == null && typeof d?.total_count === "number") r.total = d.total_count;
  }
  r.data = Array.isArray(items) ? items : [];
  return r;
}

// ---------------------------------------------------------------- helpers ---

function isoDate(value) {
  // Accept YYYY-MM-DD and pass through full ISO timestamps unchanged.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00:00Z`;
  return value;
}

function pageArgs(args) {
  return {
    limit: Math.min(Number(args.limit) || DEFAULT_LIMIT, 50),
    page: Number(args.page) || 1,
  };
}

// Drop null / undefined / "" / [] / {} recursively. false and 0 are kept.
function prune(v) {
  if (Array.isArray(v)) {
    const a = v.map(prune).filter((x) => x !== undefined);
    return a.length ? a : undefined;
  }
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x);
      if (p !== undefined) o[k] = p;
    }
    return Object.keys(o).length ? o : undefined;
  }
  if (v === null || v === undefined || v === "") return undefined;
  return v;
}

const json = (v) => JSON.stringify(prune(v) ?? null);

function cap(text) {
  if (text.length > MAX_OUTPUT_CHARS) {
    text =
      text.slice(0, MAX_OUTPUT_CHARS) +
      `\n…[truncated ${text.length - MAX_OUTPUT_CHARS} chars — narrow the query (labels, state, limit, page) and retry]`;
  }
  return text;
}

function textResult(text) {
  return { content: [{ type: "text", text: cap(text) }] };
}

// Single object or plain message → compact JSON / text.
function ok(value) {
  return textResult(typeof value === "string" ? value : json(value));
}

// Paged list → meta line, then one compact JSON row per item.
function okList(rows, q, r) {
  const more = r.link ? /rel="next"/.test(r.link) : rows.length >= q.limit;
  const meta = json({
    page: q.page,
    count: rows.length,
    more,
    total: r.total != null && r.total !== "" ? Number(r.total) : undefined,
  });
  return textResult([meta, ...rows.map(json)].join("\n"));
}

function clip(s, n) {
  if (s === null || s === undefined) return undefined;
  s = String(s);
  if (!Number.isFinite(n) || s.length <= n) return s;
  return s.slice(0, n) + `…[+${s.length - n} chars]`;
}

const login = (u) => u?.login || u?.username || undefined;
const logins = (arr) => (arr || []).map(login).filter(Boolean);
const names = (arr) => (arr || []).map((x) => (typeof x === "string" ? x : x?.name)).filter(Boolean);
const day = (s) => (s ? String(s).slice(0, 10) : undefined);
const sha10 = (s) => (s ? String(s).slice(0, 10) : undefined);
const firstLine = (s, n) => (s ? clip(String(s).split("\n")[0].trim(), n) : undefined);
const nz = (n) => (n ? n : undefined); // drop zero counters

function duration(start, end) {
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`;
}

// ---------------------------------------------------------------- shapers ---
// Each shaper keeps only what an agent needs to reason or report; the raw
// objects are 10–50x larger (avatars, emails, nested repos, API URLs, ...).

function repoRow(r) {
  return {
    full_name: r.full_name,
    description: clip(r.description, 120),
    private: r.private,
    fork: r.fork || undefined,
    archived: r.archived || undefined,
    default_branch: r.default_branch,
    stars: nz(r.stars_count),
    open_issues: nz(r.open_issues_count),
    updated: day(r.updated_at),
  };
}

function repoPerm(p) {
  if (!p) return undefined;
  return p.admin ? "admin" : p.push ? "write" : p.pull ? "read" : "none";
}

function repoDetail(r) {
  return {
    full_name: r.full_name,
    description: r.description,
    url: r.html_url,
    clone_url: r.clone_url,
    ssh_url: r.ssh_url,
    private: r.private,
    fork: r.fork || undefined,
    parent: r.parent?.full_name,
    mirror: r.mirror || undefined,
    template: r.template || undefined,
    archived: r.archived,
    default_branch: r.default_branch,
    website: r.website,
    permission: repoPerm(r.permissions),
    size_kb: r.size,
    stars: r.stars_count,
    forks: r.forks_count,
    watchers: r.watchers_count,
    open_issues: r.open_issues_count,
    open_prs: r.open_pr_counter,
    releases: r.release_counter,
    has_issues: r.has_issues,
    has_pull_requests: r.has_pull_requests,
    has_wiki: r.has_wiki,
    has_actions: r.has_actions,
    created: day(r.created_at),
    updated: r.updated_at,
  };
}

function repoRef(r) {
  return {
    full_name: r.full_name,
    url: r.html_url,
    private: r.private,
    archived: r.archived || undefined,
    default_branch: r.default_branch,
    description: clip(r.description, 120),
  };
}

function issueRow(i, withRepo = false) {
  return {
    repo: withRepo ? i.repository?.full_name : undefined,
    number: i.number,
    title: i.title,
    state: i.pull_request ? (i.pull_request.merged ? "merged" : i.state) : i.state,
    pr: i.pull_request ? true : undefined,
    author: login(i.user),
    labels: names(i.labels),
    assignees: logins(i.assignees),
    milestone: i.milestone?.title,
    comments: nz(i.comments),
    updated: day(i.updated_at),
  };
}

function issueDetail(i, bodyMax) {
  return {
    ...issueRow(i),
    url: i.html_url,
    milestone: i.milestone ? `${i.milestone.title} (id ${i.milestone.id})` : undefined,
    created: i.created_at,
    updated: i.updated_at,
    closed: i.closed_at,
    due: day(i.due_date),
    ref: i.ref,
    locked: i.is_locked || undefined,
    body: clip(i.body, bodyMax),
  };
}

function issueRef(i) {
  return {
    number: i.number,
    title: i.title,
    state: i.state,
    url: i.html_url,
    labels: names(i.labels),
    assignees: logins(i.assignees),
    milestone: i.milestone?.title,
  };
}

function commentRow(c, max) {
  return {
    id: c.id,
    author: login(c.user),
    at: c.created_at,
    edited: c.updated_at && c.updated_at !== c.created_at ? true : undefined,
    body: clip(c.body, max),
  };
}

// head as "branch" for same-repo PRs, "owner:branch" when it comes from a fork.
// After the head branch is deleted Gitea reports ref "refs/pull/N/head"; the
// label still carries the original branch name.
function prHead(p) {
  const h = p.head || {};
  const branch = h.ref && !h.ref.startsWith("refs/pull/") ? h.ref : h.label || h.ref;
  const hr = h.repo?.full_name;
  const br = p.base?.repo?.full_name;
  if (hr && br && hr !== br && branch && !branch.includes(":")) return `${hr.split("/")[0]}:${branch}`;
  return branch;
}

function prState(p) {
  return p.merged ? "merged" : p.state;
}

function prRow(p) {
  return {
    number: p.number,
    title: p.title,
    state: prState(p),
    draft: p.draft || undefined,
    author: login(p.user),
    head: prHead(p),
    base: p.base?.ref,
    labels: names(p.labels),
    reviewers: logins(p.requested_reviewers),
    comments: nz(p.comments),
    updated: day(p.updated_at),
  };
}

function prDetail(p, bodyMax) {
  const open = p.state === "open" && !p.merged;
  return {
    ...prRow(p),
    url: p.html_url,
    head_sha: sha10(p.head?.sha),
    mergeable: open ? p.mergeable : undefined,
    merged_at: p.merged_at,
    merged_by: login(p.merged_by),
    merge_commit: sha10(p.merge_commit_sha),
    assignees: logins(p.assignees),
    milestone: p.milestone?.title,
    review_comments: nz(p.review_comments),
    changed_files: p.changed_files,
    additions: p.additions,
    deletions: p.deletions,
    created: p.created_at,
    updated: p.updated_at,
    closed: p.closed_at,
    body: clip(p.body, bodyMax),
  };
}

function prRef(p) {
  return {
    number: p.number,
    title: p.title,
    state: prState(p),
    head: prHead(p),
    base: p.base?.ref,
    url: p.html_url,
  };
}

function branchRow(b) {
  return {
    name: b.name,
    sha: sha10(b.commit?.id),
    protected: b.protected || undefined,
    date: day(b.commit?.timestamp),
    msg: firstLine(b.commit?.message, 72),
  };
}

function tagRow(t) {
  return {
    name: t.name,
    sha: sha10(t.commit?.sha || t.id),
    msg: firstLine(t.message, 72),
  };
}

function labelRow(l) {
  return {
    id: l.id,
    name: l.name,
    color: l.color,
    description: clip(l.description, 100),
    exclusive: l.exclusive || undefined,
    archived: l.is_archived || undefined,
  };
}

function milestoneRow(m) {
  return {
    id: m.id,
    title: m.title,
    state: m.state,
    open: m.open_issues,
    closed: m.closed_issues,
    due: day(m.due_on),
    description: clip(m.description, 100),
  };
}

function releaseRow(r) {
  return {
    id: r.id,
    tag: r.tag_name,
    name: r.name && r.name !== r.tag_name ? r.name : undefined,
    draft: r.draft || undefined,
    prerelease: r.prerelease || undefined,
    published: day(r.published_at || r.created_at),
    author: login(r.author),
    assets: nz(r.assets?.length),
    url: r.html_url,
  };
}

function orgRow(o) {
  return {
    name: o.username || o.name,
    full_name: o.full_name && o.full_name !== (o.username || o.name) ? o.full_name : undefined,
    visibility: o.visibility,
    description: clip(o.description, 100),
  };
}

function taskRow(t) {
  const done = !["running", "waiting", "pending", "blocked"].includes(t.status);
  return {
    id: t.id,
    run: t.run_number,
    workflow: t.workflow_id || t.name,
    title: clip(t.display_title, 80),
    event: t.event,
    status: t.status,
    branch: t.head_branch,
    sha: sha10(t.head_sha),
    started: t.run_started_at || t.created_at,
    duration: done ? duration(t.run_started_at, t.updated_at) : undefined,
    url: t.status === "failure" ? t.url : undefined,
  };
}

// ------------------------------------------------------------------ tools ---

const TOOLS = [
  // ---- identity ----
  {
    name: "whoami",
    description:
      "Verify Gitea authentication and configuration. Returns the authenticated user, the scopes the server reports for the token (X-oauth-scopes), and the instance version. Run this first in any session and after changing tokens.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (a, cfg) => {
      const me = await apiCall(cfg, "GET", "/api/v1/user");
      let version = null;
      try {
        version = (await apiCall(cfg, "GET", "/api/v1/version")).data?.version ?? null;
      } catch {
        /* version endpoint unavailable on some configs */
      }
      return ok({
        user: me.data.login,
        full_name: me.data.full_name,
        is_admin: me.data.is_admin ?? undefined,
        token_scopes: (me.scopes || "").split(",").map((s) => s.trim()).filter(Boolean),
        instance_version: version,
        url: cfg.url,
      });
    },
  },

  // ---- repositories ----
  {
    name: "list_repos",
    description:
      "List repositories: your own (target=mine), an organization's (target=org + org), or another user's (target=user + username). Returns one compact row per repo.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["mine", "org", "user"], default: "mine" },
        org: { type: "string", description: "Organization name (target=org)" },
        username: { type: "string", description: "User name (target=user)" },
        ...paged(),
      },
    },
    run: async (a, cfg) => {
      const q = pageArgs(a);
      let path;
      if (a.target === "org") {
        if (!a.org) throw new Error("target=org requires 'org'.");
        path = `/api/v1/orgs/${a.org}/repos`;
      } else if (a.target === "user") {
        if (!a.username) throw new Error("target=user requires 'username'.");
        path = `/api/v1/users/${a.username}/repos`;
      } else {
        path = "/api/v1/user/repos";
      }
      const r = await apiList(cfg, path, { query: q });
      return okList(r.data.map(repoRow), q, r);
    },
  },
  {
    name: "search_repos",
    description: "Search repositories by keyword across the instance.",
    inputSchema: {
      type: "object",
      properties: { q: { type: "string" }, ...paged() },
    },
    run: async (a, cfg) => {
      const q = pageArgs(a);
      const r = await apiList(cfg, "/api/v1/repos/search", { query: { q: a.q, ...q } });
      return okList(r.data.map(repoRow), q, r);
    },
  },
  {
    name: "get_repo",
    description:
      "Get one repository's details: description, visibility, default branch, your permission level, clone URLs, size and counters.",
    inputSchema: repoParams({}),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const r = await apiCall(cfg, "GET", `/api/v1/repos/${owner}/${name}`);
      return ok(repoDetail(r.data));
    },
  },
  {
    name: "create_repo",
    description:
      "Create a repository under your account (omit org) or an organization (set org). Requires write:repository (org repos: write:organization). Returns the new repo's name and URL.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        org: { type: "string", description: "Create inside this organization instead of your account" },
        description: { type: "string" },
        private: { type: "boolean", default: true },
        default_branch: { type: "string", default: "main" },
        auto_init: { type: "boolean", default: false, description: "Initialize with a README commit" },
        license: { type: "string", description: "SPDX id, e.g. MIT (only with auto_init)" },
        gitignores: { type: "string", description: "Comma-separated template names (only with auto_init)" },
      },
    },
    run: async (a, cfg) => {
      const body = pick(a, ["name", "description", "private", "default_branch", "auto_init", "license", "gitignores"]);
      body.private = a.private !== false;
      body.default_branch = a.default_branch || "main";
      const path = a.org ? `/api/v1/orgs/${a.org}/repos` : "/api/v1/user/repos";
      const r = await apiCall(cfg, "POST", path, { body });
      return ok({ ...repoRef(r.data), clone_url: r.data.clone_url, ssh_url: r.data.ssh_url });
    },
  },
  {
    name: "edit_repo",
    description: "Edit repository settings (description, visibility, default branch, feature flags, archived state).",
    inputSchema: repoParams({
      description: { type: "string" },
      private: { type: "boolean" },
      default_branch: { type: "string" },
      archived: { type: "boolean" },
      has_issues: { type: "boolean" },
      has_pull_requests: { type: "boolean" },
      has_wiki: { type: "boolean" },
      website: { type: "string" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const fields = ["description", "private", "default_branch", "archived", "has_issues", "has_pull_requests", "has_wiki", "website"];
      const body = pick(a, fields);
      if (!Object.keys(body).length) throw new Error("Provide at least one field to change.");
      const r = await apiCall(cfg, "PATCH", `/api/v1/repos/${owner}/${name}`, { body });
      // Echo the repo ref plus the post-edit value of every field that was changed.
      return ok({ ...repoRef(r.data), ...pick(r.data, Object.keys(body)) });
    },
  },
  {
    name: "delete_repo",
    description:
      "PERMANENTLY delete a repository including issues, PRs and releases. Destructive and unrecoverable: requires confirm=true and explicit user approval first.",
    inputSchema: repoParams({
      confirm: { type: "boolean", description: "Must be true after explicit user confirmation" },
    }),
    run: async (a, cfg) => {
      if (a.confirm !== true)
        throw new Error("Refusing to delete: set confirm=true only after the user explicitly approved deleting this repository.");
      const { owner, name } = splitRepo(a.repo);
      await apiCall(cfg, "DELETE", `/api/v1/repos/${owner}/${name}`);
      return ok(`Deleted ${owner}/${name}.`);
    },
  },
  {
    name: "list_branches",
    description: "List a repository's branches (name, head SHA, protected flag, last commit date and subject).",
    inputSchema: repoParams(paged()),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/branches`, { query: q });
      return okList(r.data.map(branchRow), q, r);
    },
  },
  {
    name: "list_tags",
    description: "List a repository's tags (name and commit SHA).",
    inputSchema: repoParams(paged()),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/tags`, { query: q });
      return okList(r.data.map(tagRow), q, r);
    },
  },

  // ---- issues ----
  {
    name: "list_issues",
    description:
      "List issues (optionally by state, labels, milestone). Pull requests are excluded. Rows carry number, title, state, author, labels, assignees, milestone, comment count and last-update date — no bodies; use get_issue for one issue's body and comments. For cross-repo search use search_issues.",
    inputSchema: repoParams({
      state: { type: "string", enum: ["open", "closed", "all"], default: "open" },
      labels: { type: "string", description: "Comma-separated label names to filter by" },
      milestone: { type: "string", description: "Milestone title to filter by" },
      ...paged(),
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/issues`, {
        query: { state: a.state || "open", type: "issues", labels: a.labels, milestones: a.milestone, ...q },
      });
      return okList(r.data.map((i) => issueRow(i)), q, r);
    },
  },
  {
    name: "search_issues",
    description:
      "Search issues and/or pull requests across every repository you can access, by keyword and filters. Rows include the repo name.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Keyword(s) to match in title/body" },
        state: { type: "string", enum: ["open", "closed", "all"], default: "open" },
        type: { type: "string", enum: ["issues", "pulls"], description: "Omit for both" },
        labels: { type: "string", description: "Comma-separated label names" },
        owner: { type: "string", description: "Limit to repos of this user/org" },
        ...paged(),
      },
    },
    run: async (a, cfg) => {
      const q = pageArgs(a);
      const r = await apiList(cfg, "/api/v1/repos/issues/search", {
        query: { q: a.q, state: a.state || "open", type: a.type, labels: a.labels, owner: a.owner, ...q },
      });
      return okList(r.data.map((i) => issueRow(i, true)), q, r);
    },
  },
  {
    name: "get_issue",
    description:
      "Get one issue (or PR, same index space) with its most recent comments. Body is clipped at 6000 chars and each comment at 1500; set full=true to lift the clipping. Older comments are omitted beyond last_comments.",
    inputSchema: repoParams({
      index: { type: "integer", description: "Issue number shown in the UI" },
      last_comments: {
        type: "integer",
        minimum: 0,
        maximum: 100,
        default: DEFAULT_COMMENTS,
        description: "How many of the most recent comments to return (0 = none)",
      },
      full: { type: "boolean", default: false, description: "Return body and comments unclipped" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const base = `/api/v1/repos/${owner}/${name}/issues/${a.index}`;
      const issue = await apiCall(cfg, "GET", base);
      const want = Math.max(0, Math.min(Number(a.last_comments ?? DEFAULT_COMMENTS), 100));
      const lines = [json(issueDetail(issue.data, a.full ? Infinity : BODY_MAX))];
      if (want > 0 && issue.data.comments > 0) {
        // The comments endpoint is unpaginated and oldest-first: keep the tail.
        const all = (await apiList(cfg, `${base}/comments`)).data;
        const shown = all.slice(-want);
        lines.push(
          json({
            comments: all.length,
            shown: shown.length,
            omitted_older: nz(all.length - shown.length),
          }),
        );
        for (const c of shown) lines.push(json(commentRow(c, a.full ? Infinity : COMMENT_MAX)));
      }
      return textResult(lines.join("\n"));
    },
  },
  {
    name: "create_issue",
    description: "Create an issue. Requires write:issue scope. Returns the new issue's number and URL.",
    inputSchema: repoParams({
      title: { type: "string" },
      body: { type: "string", description: "Markdown body" },
      labels: {
        type: "array",
        items: { type: "integer" },
        description: "Label ids (from list_labels) to apply",
      },
      assignees: { type: "array", items: { type: "string" } },
      milestone: { type: "integer", description: "Milestone id (from list_milestones)" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["title", "body", "labels", "assignees", "milestone"]);
      const r = await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/issues`, { body });
      return ok(issueRef(r.data));
    },
  },
  {
    name: "edit_issue",
    description:
      "Edit an issue's title/body/milestone, or change its state (state=open reopens, state=closed closes). Returns the updated number, state and URL.",
    inputSchema: repoParams({
      index: { type: "integer" },
      title: { type: "string" },
      body: { type: "string" },
      state: { type: "string", enum: ["open", "closed"] },
      milestone: { type: "integer", description: "Milestone id (from list_milestones); 0 clears it" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["title", "body", "state", "milestone"]);
      if (!Object.keys(body).length) throw new Error("Provide title, body, state, or milestone.");
      const r = await apiCall(cfg, "PATCH", `/api/v1/repos/${owner}/${name}/issues/${a.index}`, { body });
      return ok(issueRef(r.data));
    },
  },
  {
    name: "add_comment",
    description: "Comment on an issue or pull request (both use the same index). Returns the comment id and URL.",
    inputSchema: repoParams({
      index: { type: "integer", description: "Issue or PR number" },
      body: { type: "string", description: "Markdown comment" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const r = await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/issues/${a.index}/comments`, {
        body: { body: a.body },
      });
      return ok({ id: r.data.id, url: r.data.html_url });
    },
  },

  // ---- labels & milestones ----
  {
    name: "list_labels",
    description: "List a repository's labels (id, name, color, description).",
    inputSchema: repoParams(paged()),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/labels`, { query: q });
      return okList(r.data.map(labelRow), q, r);
    },
  },
  {
    name: "create_label",
    description: "Create a label. color is a hex value with or without '#'.",
    inputSchema: repoParams({
      name: { type: "string" },
      color: { type: "string", description: "Hex color, e.g. d73a4a" },
      description: { type: "string" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["name", "color", "description"]);
      const r = await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/labels`, { body });
      return ok(labelRow(r.data));
    },
  },
  {
    name: "set_issue_labels",
    description:
      "REPLACE the complete label set of an issue or PR with the given label names (omit names to clear all labels). Returns the resulting label names.",
    inputSchema: repoParams({
      index: { type: "integer" },
      labels: { type: "array", items: { type: "string" }, description: "Full desired label set (replaces existing)" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const r = await apiCall(cfg, "PUT", `/api/v1/repos/${owner}/${name}/issues/${a.index}/labels`, {
        body: { labels: a.labels || [] },
      });
      return ok(JSON.stringify({ index: a.index, labels: names(r.data) }));
    },
  },
  {
    name: "list_milestones",
    description: "List a repository's milestones (id, title, state, open/closed issue counts, due date).",
    inputSchema: repoParams({
      state: { type: "string", enum: ["open", "closed", "all"], default: "open" },
      ...paged(),
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/milestones`, {
        query: { state: a.state || "open", ...q },
      });
      return okList(r.data.map(milestoneRow), q, r);
    },
  },
  {
    name: "create_milestone",
    description: "Create a milestone. due_on accepts YYYY-MM-DD or a full ISO timestamp.",
    inputSchema: repoParams({
      title: { type: "string" },
      description: { type: "string" },
      due_on: { type: "string", description: "YYYY-MM-DD" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["title", "description"]);
      if (a.due_on) body.due_on = isoDate(a.due_on);
      const r = await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/milestones`, { body });
      return ok(milestoneRow(r.data));
    },
  },
  {
    name: "edit_milestone",
    description: "Edit a milestone (title, description, due date) or close/reopen it (state=closed/open).",
    inputSchema: repoParams({
      number: { type: "integer", description: "Milestone id from list_milestones" },
      title: { type: "string" },
      description: { type: "string" },
      due_on: { type: "string", description: "YYYY-MM-DD" },
      state: { type: "string", enum: ["open", "closed"] },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["title", "description", "state"]);
      if (a.due_on) body.due_on = isoDate(a.due_on);
      const r = await apiCall(cfg, "PATCH", `/api/v1/repos/${owner}/${name}/milestones/${a.number}`, { body });
      return ok(milestoneRow(r.data));
    },
  },

  // ---- pull requests ----
  {
    name: "list_prs",
    description:
      "List pull requests, optionally by state. Rows carry number, title, state, author, head → base, labels, requested reviewers, comment count and last-update date — no bodies; use get_pr for details.",
    inputSchema: repoParams({
      state: { type: "string", enum: ["open", "closed", "all"], default: "open" },
      ...paged(),
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/pulls`, {
        query: { state: a.state || "open", ...q },
      });
      return okList(r.data.map(prRow), q, r);
    },
  },
  {
    name: "get_pr",
    description:
      "Get one pull request: state, mergeable, head/base, change stats, commit-status checks for the head commit, and the body (clipped at 6000 chars unless full=true). include_diff appends the raw diff, clipped at max_diff_chars. Read the comment thread with get_issue (same index).",
    inputSchema: repoParams({
      index: { type: "integer" },
      include_diff: { type: "boolean", default: false },
      max_diff_chars: {
        type: "integer",
        minimum: 1000,
        maximum: 35000,
        default: DIFF_MAX,
        description: "Clip the diff at this many characters",
      },
      full: { type: "boolean", default: false, description: "Return the body unclipped" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const base = `/api/v1/repos/${owner}/${name}`;
      const pr = (await apiCall(cfg, "GET", `${base}/pulls/${a.index}`)).data;
      const out = prDetail(pr, a.full ? Infinity : BODY_MAX);
      if (pr.head?.sha && pr.state === "open") {
        try {
          const st = (await apiCall(cfg, "GET", `${base}/commits/${pr.head.sha}/status`)).data;
          const checks = (st?.statuses || []).map((s) => `${s.context}: ${s.status}`);
          if (checks.length) out.checks = { state: st.state, items: checks.slice(0, 20) };
        } catch {
          /* status endpoint unavailable or no statuses */
        }
      }
      // Keep the (potentially long) body last so the key fields lead.
      const prBody = out.body;
      delete out.body;
      out.body = prBody;
      let text = json(out);
      if (a.include_diff) {
        const max = Math.min(Number(a.max_diff_chars) || DIFF_MAX, 35000);
        const diff = String((await apiCall(cfg, "GET", `${base}/pulls/${a.index}.diff`, { raw: true })).data || "");
        // Raw text, not JSON: escaping a diff inflates it by ~10–20%.
        text += `\n--- diff (${diff.length} chars) ---\n`;
        text +=
          diff.length > max
            ? diff.slice(0, max) + `\n…[diff truncated, ${diff.length - max} more chars — ask about specific files instead of paging]`
            : diff;
      }
      return textResult(text);
    },
  },
  {
    name: "create_pr",
    description:
      "Open a pull request. head is the source branch ('branch' within the same repo, or 'user:branch' from a fork); base is the target branch. Returns the new PR's number and URL.",
    inputSchema: repoParams({
      title: { type: "string" },
      body: { type: "string" },
      base: { type: "string", description: "Target branch" },
      head: { type: "string", description: "Source branch, or 'user:branch' for forks" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["title", "body", "base", "head"]);
      const r = await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/pulls`, { body });
      return ok(prRef(r.data));
    },
  },
  {
    name: "edit_pr",
    description:
      "Edit a pull request's title/body or change its state (state=closed closes it). Returns the updated number, state and URL.",
    inputSchema: repoParams({
      index: { type: "integer" },
      title: { type: "string" },
      body: { type: "string" },
      state: { type: "string", enum: ["open", "closed"] },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["title", "body", "state"]);
      if (!Object.keys(body).length) throw new Error("Provide title, body, or state.");
      const r = await apiCall(cfg, "PATCH", `/api/v1/repos/${owner}/${name}/pulls/${a.index}`, { body });
      return ok(prRef(r.data));
    },
  },
  {
    name: "merge_pr",
    description:
      "Merge a pull request. style: merge (merge commit), rebase, rebase-merge, squash, or fast-forward-only. Check get_pr mergeable first. Optional merge_title and merge_message.",
    inputSchema: repoParams({
      index: { type: "integer" },
      style: {
        type: "string",
        enum: ["merge", "rebase", "rebase-merge", "squash", "fast-forward-only"],
        default: "merge",
      },
      merge_title: { type: "string" },
      merge_message: { type: "string" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = { Do: a.style || "merge" };
      if (a.merge_title) body.MergeTitleField = a.merge_title;
      if (a.merge_message) body.MergeMessageField = a.merge_message;
      await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/pulls/${a.index}/merge`, { body });
      return ok(`Merged #${a.index} (${body.Do}).`);
    },
  },

  // ---- releases ----
  {
    name: "list_releases",
    description:
      "List a repository's releases (tag, name, draft/prerelease, date, author, asset count, URL — no notes). Drafts and prereleases included where visible.",
    inputSchema: repoParams(paged()),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/releases`, { query: q });
      return okList(r.data.map(releaseRow), q, r);
    },
  },
  {
    name: "create_release",
    description:
      "Create a release. tag_name creates the tag if absent (at target_commitish, defaulting to the default branch). Returns the release id, tag and URL.",
    inputSchema: repoParams({
      tag_name: { type: "string" },
      name: { type: "string", description: "Release title (defaults to tag)" },
      body: { type: "string", description: "Markdown release notes" },
      draft: { type: "boolean", default: false },
      prerelease: { type: "boolean", default: false },
      target_commitish: { type: "string", description: "Branch or SHA the tag points at (when creating the tag)" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = pick(a, ["tag_name", "name", "body", "target_commitish"]);
      body.draft = a.draft === true;
      body.prerelease = a.prerelease === true;
      const r = await apiCall(cfg, "POST", `/api/v1/repos/${owner}/${name}/releases`, { body });
      return ok(releaseRow(r.data));
    },
  },

  // ---- organizations ----
  {
    name: "list_orgs",
    description: "List organizations you belong to.",
    inputSchema: { type: "object", properties: paged() },
    run: async (a, cfg) => {
      const q = pageArgs(a);
      const r = await apiList(cfg, "/api/v1/user/orgs", { query: q });
      return okList(r.data.map(orgRow), q, r);
    },
  },

  // ---- Gitea Actions ----
  {
    name: "list_action_runs",
    description:
      "List recent Gitea Actions task runs for a repository: workflow, run number, event, status, branch, commit, start time and duration (URL included for failures). Requires Gitea >= 1.25 and read:repository.",
    inputSchema: repoParams(paged()),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const q = pageArgs(a);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/actions/tasks`, { query: q });
      return okList(r.data.map(taskRow), q, r);
    },
  },
  {
    name: "dispatch_workflow",
    description:
      "Trigger a manual (workflow_dispatch) run. workflow_id is the file name (e.g. release.yml); ref is the branch or tag to run on. The workflow must contain a workflow_dispatch trigger.",
    inputSchema: repoParams({
      workflow_id: { type: "string", description: "Workflow file name, e.g. deploy.yml" },
      ref: { type: "string", description: "Branch or tag to dispatch on" },
      inputs: { type: "object", description: "Workflow inputs as key/value strings", additionalProperties: { type: "string" } },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const body = { ref: a.ref };
      if (a.inputs && Object.keys(a.inputs).length) body.inputs = a.inputs;
      await apiCall(
        cfg,
        "POST",
        `/api/v1/repos/${owner}/${name}/actions/workflows/${encodeURIComponent(a.workflow_id)}/dispatches`,
        { body },
      );
      return ok(`Dispatched ${a.workflow_id} on ${a.ref}.`);
    },
  },
  {
    name: "list_secrets",
    description: "List a repository's Gitea Actions secret NAMES (values are never returned).",
    inputSchema: repoParams({}),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      const r = await apiList(cfg, `/api/v1/repos/${owner}/${name}/actions/secrets`);
      return ok(JSON.stringify(r.data.map((s) => (s.created_at ? `${s.name} (${day(s.created_at)})` : s.name))));
    },
  },
  {
    name: "set_secret",
    description:
      "Create or update one Gitea Actions secret. The value transits this conversation and tool logs — for high-value secrets prefer the Gitea UI.",
    inputSchema: repoParams({
      name: { type: "string", description: "Secret name" },
      value: { type: "string", description: "Secret value" },
    }),
    run: async (a, cfg) => {
      const { owner, name } = splitRepo(a.repo);
      await apiCall(cfg, "PUT", `/api/v1/repos/${owner}/${name}/actions/secrets/${encodeURIComponent(a.name)}`, {
        body: { data: a.value },
      });
      return ok(`Secret ${a.name} set.`);
    },
  },
];

// --------------------------------------------------------- schema helpers ---

function repoParams(extra) {
  // "repo"-scoped property set; `required` is derived once from REQUIRED below.
  return {
    type: "object",
    properties: { repo: { type: "string", description: 'Repository as "owner/name"' }, ...extra },
  };
}

// Required arguments per tool (every entry not listed defaults to ["repo"]).
const REQUIRED = {
  whoami: [],
  list_repos: [],
  search_repos: ["q"],
  search_issues: [],
  create_repo: ["name"],
  delete_repo: ["repo", "confirm"],
  get_issue: ["repo", "index"],
  create_issue: ["repo", "title"],
  edit_issue: ["repo", "index"],
  add_comment: ["repo", "index", "body"],
  create_label: ["repo", "name", "color"],
  set_issue_labels: ["repo", "index"],
  create_milestone: ["repo", "title"],
  edit_milestone: ["repo", "number"],
  get_pr: ["repo", "index"],
  create_pr: ["repo", "title", "base", "head"],
  edit_pr: ["repo", "index"],
  merge_pr: ["repo", "index"],
  create_release: ["repo", "tag_name"],
  list_orgs: [],
  dispatch_workflow: ["repo", "workflow_id", "ref"],
  set_secret: ["repo", "name", "value"],
};
for (const t of TOOLS) {
  t.inputSchema.required = [...(REQUIRED[t.name] ?? ["repo"])];
}

function paged() {
  return {
    limit: { type: "integer", minimum: 1, maximum: 50, default: DEFAULT_LIMIT },
    page: { type: "integer", minimum: 1, default: 1 },
  };
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) out[k] = obj[k];
  return out;
}

// ------------------------------------------------------------ jsonrpc core --

const PROTOCOL_VERSION = "2024-11-05";

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

async function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      };
    case "tools/call": {
      const name = params?.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) throw { code: -32602, message: `Unknown tool "${name}"` };
      const cfg = await loadConfig();
      try {
        return await tool.run(params.arguments || {}, cfg);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return {
          content: [{ type: "text", text: `Error: ${msg}` }],
          isError: true,
        };
      }
    }
    case "resources/list":
      return { resources: [] };
    case "prompts/list":
      return { prompts: [] };
    default:
      throw { code: -32601, message: `Method not found: ${method}` };
  }
}

let pending = 0;
let closing = false;

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg === null || typeof msg !== "object" || msg.id === undefined || msg.id === null) return; // notification
  pending++;
  handle(msg.method, msg.params).then(
    (result) => {
      reply(msg.id, result);
      done();
    },
    (e) => {
      replyError(msg.id, e?.code ?? -32603, e?.message ?? String(e));
      done();
    },
  );
});
rl.on("close", () => {
  closing = true;
  if (pending === 0) process.exit(0);
  // Safety valve: never hang on shutdown for a stuck request.
  setTimeout(() => process.exit(0), 5000).unref();
});

function done() {
  pending--;
  if (closing && pending === 0) process.exit(0);
}

process.stderr.write(`[${SERVER_NAME}] mcp server ready (${TOOLS.length} tools)\n`);
