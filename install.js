const CURRENT_VERSION = "1.6.202612041315"; // 当前版本号，置于顶部方便随时修改

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const PASSWORD = ''; // 输入自定义密码

    // ==================== 登录鉴权拦截 ====================
    const expectedPassword = env.PASSWORD || PASSWORD; // 从 CF 环境变量读取密码或使用自定义密码
    if (expectedPassword) {
      const cookies = request.headers.get("Cookie") || "";
      const authHeader = request.headers.get("Authorization") || "";
      const queryPwd = url.searchParams.get("pwd");

      const isAuthed =
        cookies.includes(`cf_auth=${expectedPassword}`) ||
        authHeader === `Bearer ${expectedPassword}` ||
        queryPwd === expectedPassword;

      if (path === "/login" && request.method === "POST") {
        const formData = await request.formData().catch(() => new FormData());
        const pass = formData.get("password");
        if (pass === expectedPassword) {
          return new Response("登录成功", {
            status: 302,
            headers: {
              "Location": "/",
              "Set-Cookie": `cf_auth=${expectedPassword}; Path=/; HttpOnly; Max-Age=2592000; SameSite=Lax`
            }
          });
        }
        return new Response(getLoginPage("密码错误，请重试"), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      if (path === "/logout") {
        return new Response("已退出", {
          status: 302,
          headers: {
            "Location": "/",
            "Set-Cookie": `cf_auth=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax`
          }
        });
      }

      if (!isAuthed) {
        if (path.startsWith("/api/")) {
          return new Response(JSON.stringify({ success: false, error: "未授权，请提供正确的密码或登录" }), {
            status: 401, headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(getLoginPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }
    }
    // ======================================================

    if (path === "/api/deploy") {
      if (request.method === "POST") return handleUnifiedDeploy(request, env);
      if (request.method === "GET") return handleGetDeploy(url, env);
    }
    if (path === "/api/deploy-worker" && request.method === "POST") return handleDeployWorker(request, env);
    if (path === "/api/deploy-pages" && request.method === "POST") return handleDeployPages(request, env);
    if (path === "/api/config" && request.method === "POST") return handleSaveConfig(request, env);
    if (path === "/api/usage" && request.method === "GET") return handleGetUsage(url, env);

    if (path === "/api/records") {
      if (request.method === "GET") return handleGetRecords(env);
      if (request.method === "DELETE") return handleClearRecords(env);
    }

    if (path === "/api/accounts") {
      if (request.method === "GET") return handleGetAccounts(env);
      if (request.method === "POST") return handlePostAccount(request, env);
      if (request.method === "DELETE") return handleDeleteAccount(url, env);
    }
    if (path === "/api/accounts/reorder" && request.method === "POST") {
      try {
        const body = await request.json();
        await saveAccountsList(env, body.accounts);
        return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
      } catch (e) {
        return new Response(JSON.stringify({ success: false }), { status: 500 });
      }
    }
    if (path === "/api/projects" && request.method === "POST") {
      return handleSaveGlobalProjects(request, env);
    }

    if (path === "/api/accounts/backup") {
      if (request.method === "GET") return handleListBackups(env);
      if (request.method === "POST") return handleCreateBackup(env);
    }
    if (path === "/api/accounts/restore" && request.method === "POST") return handleRestoreBackup(request, env);
    if (path === "/api/accounts/export" && request.method === "GET") return handleExportAll(env);
    if (path === "/api/accounts/import" && request.method === "POST") return handleImportAll(request, env);

    if (path === "/" || path === "/index.html") return new Response(getMainPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    if (path === "/dashboard") return new Response(getDashboardPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    if (path === "/accounts") return new Response(getAccountsPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    if (path === "/records") return new Response(getRecordsPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });

    return new Response(getMainPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
  },
};

// ==================== 常量 ====================
const DEFAULT_WORKER_CODE_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/_worker.js";
const DEFAULT_PAGES_ZIP_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/worker.zip";
const ACCOUNTS_KEY = "accounts";
const DEPLOY_RECORDS_KEY = "deploy_records";
const MAX_DEPLOY_RECORDS = 200;
const DAILY_REQUEST_QUOTA = 100000;

// ==================== 工具函数 ====================
function formatBeijingTime(date = new Date()) {
  const d = new Date(date.getTime() + 8 * 3600000);
  const pad = n => n.toString().padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function normalizePrefixSlash(prefix) {
  const s = String(prefix || "").trim();
  if (!s) return "";
  return s.endsWith("/") ? s : `${s}/`;
}

function normalizeKvConfigs(kvs = [], kvName = "", kvAction = "keep", kvBinding = "") {
  const list = [];
  if (Array.isArray(kvs)) {
    kvs.forEach(item => {
      if (!item || typeof item !== "object") return;
      const name = String(item.name || item.kvName || item.repo || "").trim();
      const binding = String(item.binding || item.kvBinding || item.var || "").trim();
      const action = item.action === "clear" ? "clear" : "keep";
      if (name || binding) {
        list.push({ binding, name, action });
      }
    });
  }
  if (list.length === 0 && (String(kvName || "").trim() || String(kvBinding || "").trim())) {
    list.push({
      binding: String(kvBinding || "").trim(),
      name: String(kvName || "").trim(),
      action: kvAction === "clear" ? "clear" : "keep"
    });
  }
  return list;
}

function normalizeProjectGroups(groups = []) {
  if (!Array.isArray(groups)) return [];
  return groups
    .filter(g => g && typeof g === "object")
    .map((g, idx) => ({
      id: String(g.id || `grp_${Date.now()}_${idx}`),
      name: String(g.name || `分组 ${idx + 1}`).trim(),
      workerIds: Array.from(new Set(Array.isArray(g.workerIds) ? g.workerIds.filter(Boolean) : [])),
      pageIds: Array.from(new Set(Array.isArray(g.pageIds) ? g.pageIds.filter(Boolean) : []))
    }));
}

function normalizeCustomDomainsList(rawDomains) {
  if (!Array.isArray(rawDomains)) return [];
  return rawDomains.map((item, idx) => {
    if (typeof item === "string") {
      const domain = item.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
      return { id: `dom_${idx}`, domain, show: true };
    }
    if (!item || typeof item !== "object") return null;
    const domain = String(item.domain || item.name || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
    return {
      id: String(item.id || `dom_${idx}_${Math.random().toString(36).slice(2, 6)}`),
      domain,
      show: item.show === true
    };
  }).filter(d => d && d.domain);
}

function normalizeApiTokensList(rawTokens, fallbackToken = "") {
  if (Array.isArray(rawTokens) && rawTokens.length > 0) {
    const list = rawTokens.map((item, idx) => {
      if (typeof item === "string") {
        return { id: `tok_${idx}`, name: `Token ${idx + 1}`, value: item.trim(), active: idx === 0 };
      }
      if (!item || typeof item !== "object") return null;
      return {
        id: String(item.id || `tok_${idx}_${Math.random().toString(36).slice(2, 6)}`),
        name: String(item.name || `Token ${idx + 1}`).trim(),
        value: String(item.value || item.token || "").trim(),
        active: item.active === true
      };
    }).filter(t => t && (t.name || t.value));
    if (list.length > 0 && !list.some(t => t.active)) list[0].active = true;
    return list;
  }
  if (String(fallbackToken || "").trim()) {
    return [{ id: "tok_default", name: "默认 Token", value: String(fallbackToken).trim(), active: true }];
  }
  return [];
}

function resolveAccountTokenByRole(acc, role = "deploy") {
  if (!acc) return "";
  const list = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  const isQuery = role === "query";
  const modeId = isQuery ? (acc.queryTokenId || "") : (acc.deployTokenId || "");
  const customVal = String(isQuery ? (acc.queryCustomToken || "") : (acc.deployCustomToken || "")).trim();

  if (modeId === "__other__") {
    return customVal;
  }
  if (modeId) {
    const matched = list.find(t => t.id === modeId);
    if (matched && matched.value) return matched.value;
  }
  const active = list.find(t => t.active) || list[0];
  return active ? active.value : (acc.token || "");
}

function getActiveApiToken(acc) {
  return resolveAccountTokenByRole(acc, "deploy");
}

function getQueryApiToken(acc) {
  return resolveAccountTokenByRole(acc, "query");
}

function buildFullCustomDomains(subdomain, selectedDomains) {
  const sub = String(subdomain || "").trim().replace(/^\.+|\.+$/g, "").toLowerCase();
  if (!sub) return [];
  const list = Array.isArray(selectedDomains) ? selectedDomains : [];
  const result = [];
  list.forEach(d => {
    const cleanRoot = String(typeof d === "string" ? d : (d?.domain || "")).trim().replace(/^https?:\/\//i, "").replace(/^\.+|\.+$/g, "").toLowerCase();
    if (!cleanRoot) return;
    const full = cleanRoot.startsWith(sub + ".") ? cleanRoot : `${sub}.${cleanRoot}`;
    if (!result.includes(full)) result.push(full);
  });
  return result;
}

async function fetchWithTimeout(url, options = {}, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ==================== 用量查询（参考 worker用量仪表板.js） ====================
async function fetchUsageProjectMap(accountId, apiToken) {
  const headers = {
    "Authorization": `Bearer ${apiToken}`,
    "Content-Type": "application/json"
  };
  const map = {};

  const fetchAll = async (baseUrl) => {
    let page = 1;
    let all = [];
    while (page <= 10) {
      try {
        const res = await fetchWithTimeout(`${baseUrl}&page=${page}`, { headers }, 10000);
        if (!res.ok) break;
        const data = await res.json();
        const results = data.result || [];
        all = all.concat(results);
        const info = data.result_info;
        if (info && info.page < info.total_pages) {
          page++;
        } else {
          break;
        }
      } catch {
        break;
      }
    }
    return all;
  };

  try {
    const [wList, pList] = await Promise.all([
      fetchAll(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts?per_page=50`),
      fetchAll(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects?per_page=50`)
    ]);

    wList.forEach(w => {
      const id = w.id || w.script || w.name;
      const name = w.name || w.script || w.id;
      if (id) map[String(id)] = String(name);
      if (name) map[String(name)] = String(name);
    });

    pList.forEach(p => {
      const id = p.id || p.project_id || p.uid;
      const name = p.name || p.project_name || p.slug;
      const slug = p.slug || p.name;
      if (id) map[String(id)] = String(name);
      if (slug) map[String(slug)] = String(name);
      if (name) map[String(name)] = String(name);
    });
  } catch {}
  return map;
}

function resolveUsageProjectName(rawName, projectMap = {}) {
  if (!rawName) return "未知项目";
  const nameStr = String(rawName);
  if (projectMap[nameStr]) return projectMap[nameStr];

  const m = nameStr.match(/(\d{4,})/);
  if (m && projectMap[m[1]]) {
    const envLabel = nameStr.endsWith('-preview') ? " (预览)" : (nameStr.endsWith('-production') ? " (生产)" : "");
    return projectMap[m[1]] + envLabel;
  }

  if (nameStr.includes('--')) {
    const parts = nameStr.split('--');
    let cleanSlug = parts[parts.length - 1];
    let envLabel = "";
    if (cleanSlug.endsWith('-production')) {
      cleanSlug = cleanSlug.replace('-production', '');
      envLabel = " (生产)";
    } else if (cleanSlug.endsWith('-preview')) {
      cleanSlug = cleanSlug.replace('-preview', '');
      envLabel = " (预览)";
    }
    if (projectMap[cleanSlug]) return projectMap[cleanSlug] + envLabel;
  }

  let cleaned = nameStr;
  if (cleaned.startsWith('pages-worker--')) {
    cleaned = cleaned.replace('pages-worker--', '');
    let envLabel = "";
    if (cleaned.endsWith('-production')) {
      cleaned = cleaned.replace('-production', '');
      envLabel = " (生产)";
    } else if (cleaned.endsWith('-preview')) {
      cleaned = cleaned.replace('-preview', '');
      envLabel = " (预览)";
    }
    return cleaned + envLabel;
  }

  return nameStr;
}

async function fetchAccountUsageStats(accountId, apiToken) {
  const emptyResult = {
    ok: false,
    workerCount: null,
    pagesCount: null,
    totalCount: null,
    quota: DAILY_REQUEST_QUOTA,
    workersDetails: [],
    pagesDetails: [],
    error: "未配置查询 Token 或权限不足"
  };
  if (!accountId || !apiToken) return emptyResult;

  const now = new Date();
  const startOfTodayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0)).toISOString();
  const endTimeUtc = now.toISOString();

  const fetchGQL = async (q) => {
    try {
      const res = await fetchWithTimeout('https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiToken}` },
        body: JSON.stringify({ query: q })
      }, 12000);
      return await res.json();
    } catch (e) {
      return { errors: [{ message: e.message }] };
    }
  };

  const queryTotals = `
    query {
      viewer {
        accounts(filter: {accountTag: "${accountId}"}) {
          pages: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { sum { requests } }
          workers: workersInvocationsAdaptive(limit: 10000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { sum { requests } }
        }
      }
    }
  `;

  const [resTotals, projectMap] = await Promise.all([
    fetchGQL(queryTotals),
    fetchUsageProjectMap(accountId, apiToken)
  ]);

  if (resTotals.errors || !resTotals.data) {
    return { ...emptyResult, error: "查询失败或 Token 缺少 Analytics 权限" };
  }

  const acc = resTotals.data.viewer?.accounts?.[0];
  const sum = (a) => a?.reduce((t, i) => t + (i?.sum?.requests || 0), 0) || 0;
  const workerCount = sum(acc?.workers);
  const pagesCount = sum(acc?.pages);
  const totalCount = workerCount + pagesCount;

  let workersData = [];
  let pagesData = [];

  if (workerCount > 0) {
    let resW = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${accountId}"}) { details: workersInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    if (resW.errors) {
      resW = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${accountId}"}) { details: workersInvocationsGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    }
    if (!resW.errors && resW.data?.viewer?.accounts?.[0]?.details) {
      workersData = resW.data.viewer.accounts[0].details;
    }
  }

  if (pagesCount > 0) {
    let resP = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${accountId}"}) { details: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { projectName } sum { requests } } } } }`);
    if (resP.errors || !resP.data?.viewer?.accounts?.[0]?.details) {
      resP = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${accountId}"}) { details: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    }
    if (!resP.errors && resP.data?.viewer?.accounts?.[0]?.details) {
      pagesData = resP.data.viewer.accounts[0].details;
    }
  }

  let workersDetails = [];
  let pagesDetails = [];
  const processedPages = new Set();

  if (pagesData.length > 0) {
    pagesData.forEach(d => {
      const raw = d?.dimensions?.projectName || d?.dimensions?.scriptName || '未知_Pages';
      processedPages.add(raw);
      pagesDetails.push({ rawName: raw, name: resolveUsageProjectName(raw, projectMap), count: d?.sum?.requests || 0 });
    });
  }

  if (workersData.length > 0) {
    workersData.forEach(d => {
      const raw = d?.dimensions?.scriptName || '未知_Worker';
      if (raw.startsWith('pages-worker--')) {
        if (!processedPages.has(raw)) {
          processedPages.add(raw);
          pagesDetails.push({ rawName: raw, name: resolveUsageProjectName(raw, projectMap), count: d?.sum?.requests || 0 });
        }
      } else {
        workersDetails.push({ rawName: raw, name: resolveUsageProjectName(raw, projectMap), count: d?.sum?.requests || 0 });
      }
    });
  }

  workersDetails = workersDetails.filter(d => d.count > 0).sort((a, b) => b.count - a.count);
  pagesDetails = pagesDetails.filter(d => d.count > 0).sort((a, b) => b.count - a.count);

  return {
    ok: true,
    workerCount,
    pagesCount,
    totalCount,
    quota: DAILY_REQUEST_QUOTA,
    workersDetails,
    pagesDetails,
    error: ""
  };
}

async function handleGetUsage(url, env) {
  const identifier = (url.searchParams.get("identifier") || "").trim();
  const accountIdParam = (url.searchParams.get("accountId") || "").trim();
  const data = await getStoredData(env);

  const targets = data.accounts.filter(acc => {
    if (identifier) return acc.identifier === identifier;
    if (accountIdParam) return acc.accountId === accountIdParam;
    return acc.show !== false;
  });

  const items = await Promise.all(targets.map(async acc => {
    const queryToken = getQueryApiToken(acc);
    const stats = await fetchAccountUsageStats(acc.accountId, queryToken);
    return {
      identifier: acc.identifier,
      accountId: acc.accountId,
      ...stats
    };
  }));

  return new Response(JSON.stringify({ success: true, usage: items }), {
    headers: { "Content-Type": "application/json" }
  });
}

// ==================== 部署记录存储函数 ====================
async function getDeployRecords(env) {
  try {
    const raw = await env.KV.get(DEPLOY_RECORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendDeployRecord(env, record) {
  try {
    const records = await getDeployRecords(env);
    const kvItems = Array.isArray(record.kvItems) ? record.kvItems : [];
    const envItems = Array.isArray(record.envItems) ? record.envItems : [];

    const entry = {
      id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      time: record.time || formatBeijingTime(),
      status: record.status || "成功",
      server: record.server || "",
      method: record.method || "Worker",
      projectName: record.projectName || "",
      kvItems,
      envItems,
      kvVar: record.kvVar || kvItems.map(k => k.name).join(", "),
      kvRepo: record.kvRepo || kvItems.map(k => `${k.repo}${k.action ? ` (${k.action})` : ''}`).join(", "),
      envVars: record.envVars || envItems.map(e => e.name).join(", "),
      envValues: record.envValues || envItems.map(e => e.value ?? "").join(", "),
      subdomain: record.subdomain || "",
      customDomains: record.customDomains || "",
      cfDomain: record.cfDomain || "",
      sourceUrl: record.sourceUrl || "",
      triggerSource: record.triggerSource || "单次部署",
      duration: record.duration || "",
      logs: Array.isArray(record.logs) ? record.logs.slice(-120) : []
    };
    records.unshift(entry);
    if (records.length > MAX_DEPLOY_RECORDS) {
      records.length = MAX_DEPLOY_RECORDS;
    }
    await env.KV.put(DEPLOY_RECORDS_KEY, JSON.stringify(records));
  } catch (e) {
    console.error("保存部署记录失败:", e);
  }
}

async function handleGetRecords(env) {
  const records = await getDeployRecords(env);
  return new Response(JSON.stringify({ success: true, records }), { headers: { "Content-Type": "application/json" } });
}

async function handleClearRecords(env) {
  try {
    await env.KV.put(DEPLOY_RECORDS_KEY, JSON.stringify([]));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
  }
}

async function fetchAllKvNamespacesMap(accountId, headers) {
  const map = new Map();
  let page = 1;
  while (page <= 10) {
    try {
      const res = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces?per_page=100&page=${page}`,
        { headers },
        12000
      );
      if (!res.ok) break;
      const kvList = await res.json();
      if (!kvList.success) break;
      const list = kvList.result || [];
      list.forEach(item => {
        if (item && item.id) map.set(item.id, item.title || item.id);
      });
      const totalPages = kvList.result_info?.total_pages || 1;
      if (page >= totalPages || list.length < 100) break;
      page++;
    } catch {
      break;
    }
  }
  return map;
}

async function findKvNamespaceByTitle(accountId, headers, targetTitle) {
  const normalizedTarget = targetTitle.trim().toLowerCase();
  let page = 1;
  while (page <= 10) {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces?per_page=100&page=${page}`,
      { headers },
      15000
    );
    const kvList = await res.json();
    if (!kvList.success) throw new Error(`查询 KV 失败: ${JSON.stringify(kvList.errors)}`);
    const list = kvList.result || [];
    const found = list.find(i => (i.title || "").trim().toLowerCase() === normalizedTarget);
    if (found) return found;
    const totalPages = kvList.result_info?.total_pages || 1;
    if (page >= totalPages || list.length < 100) break;
    page++;
  }
  return null;
}

async function resolveKvNamespaceId(accountId, headers, targetKvName, kvAction, log) {
  let existing = await findKvNamespaceByTitle(accountId, headers, targetKvName);
  if (existing) {
    if (kvAction === 'keep') {
      log(`[提示] 找到已存在同名 KV [${existing.title}]，执行保留策略...`);
      return existing.id;
    } else {
      log(`[提示] 找到已存在同名 KV [${existing.title}]，执行清空策略 (先删后建)...`);
      const del = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${existing.id}`, { method: "DELETE", headers }, 15000)).json();
      if (!del.success) throw new Error(`删除旧 KV 失败: ${JSON.stringify(del.errors)}`);
      const create = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, { method: "POST", headers, body: JSON.stringify({ title: targetKvName }) }, 15000)).json();
      if (!create.success) throw new Error(`创建 KV 失败: ${JSON.stringify(create.errors)}`);
      return create.result.id;
    }
  } else {
    log(`[提示] 未找到同名 KV [${targetKvName}]，新建...`);
    const create = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces`, { method: "POST", headers, body: JSON.stringify({ title: targetKvName }) }, 15000)).json();
    if (!create.success) {
      if (create.errors && create.errors.some(e => e.code === 10014)) {
        log(`[提示] 检测到同名 KV 已存在，正在重新定位并复用...`);
        existing = await findKvNamespaceByTitle(accountId, headers, targetKvName);
        if (existing) return existing.id;
      }
      throw new Error(`创建 KV 失败: ${JSON.stringify(create.errors)}`);
    }
    return create.result.id;
  }
}

async function getWorkersSubdomain(accountId, headers) {
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`,
      { headers },
      10000
    );
    if (!res.ok) return "";
    const data = await res.json();
    if (data.success && data.result && data.result.subdomain) {
      return `${data.result.subdomain}.workers.dev`;
    }
  } catch {}
  return "";
}

async function fetchWorkerBoundCustomDomains(accountId, headers, workerName) {
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/domains`,
      { headers },
      12000
    );
    if (!res.ok) return [];
    const data = await res.json();
    if (data.success && Array.isArray(data.result)) {
      return data.result
        .filter(d => d.service === workerName && d.hostname)
        .map(d => `https://${d.hostname}`);
    }
  } catch {}
  return [];
}

async function fetchPagesBoundCustomDomains(accountId, headers, projectName, fallbackDomains = []) {
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/domains`,
      { headers },
      12000
    );
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.result)) {
        const list = data.result
          .map(d => (typeof d === "string" ? d : d.name))
          .filter(name => name && !name.endsWith(".pages.dev"))
          .map(name => (name.startsWith("http") ? name : `https://${name}`));
        if (list.length > 0) return list;
      }
    }
  } catch {}

  if (Array.isArray(fallbackDomains) && fallbackDomains.length > 0) {
    return fallbackDomains
      .filter(name => name && !name.endsWith(".pages.dev"))
      .map(name => (name.startsWith("http") ? name : `https://${name}`));
  }
  return [];
}

async function configureWorkerDevDomain(accountId, headers, workerName, enableCfDomain, log) {
  const payload = enableCfDomain
    ? { enabled: true, previews_enabled: false }
    : { enabled: false, previews_enabled: false };

  log(`[CF域名] 正在${enableCfDomain ? '开启' : '关闭'} Worker [${workerName}] 的 workers.dev (Production: ${enableCfDomain ? '开启' : '关闭'}, Preview: 关闭)...`);
  try {
    const res = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/subdomain`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      },
      15000
    );
    const data = await res.json();
    if (data.success) {
      const subHost = await getWorkersSubdomain(accountId, headers);
      const cfUrl = subHost ? `https://${workerName}.${subHost}` : `${workerName}.workers.dev`;
      if (enableCfDomain) {
        log(`[CF域名][已开启] workers.dev (Production: 开启, Preview: 关闭) -> ${cfUrl}`);
        return cfUrl;
      } else {
        log(`[CF域名][已关闭] workers.dev (Production: 关闭, Preview: 关闭)`);
        return "";
      }
    } else {
      log(`[警告] 设置 workers.dev 状态失败: ${JSON.stringify(data.errors)}`);
      return enableCfDomain ? `${workerName}.workers.dev` : "";
    }
  } catch (err) {
    log(`[警告] 设置 workers.dev 状态异常: ${err.message}`);
    return enableCfDomain ? `${workerName}.workers.dev` : "";
  }
}

async function findZoneIdForHostname(accountId, headers, cleanHost) {
  const parts = cleanHost.split('.');
  for (let i = 0; i <= parts.length - 2; i++) {
    const candidateZone = parts.slice(i).join('.');
    const zRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(candidateZone)}&account.id=${accountId}`,
      { headers },
      15000
    );
    const zData = await zRes.json();
    if (zData.success && Array.isArray(zData.result) && zData.result.length > 0) {
      return zData.result[0].id;
    }
  }
  return null;
}

async function bindWorkerCustomDomain(accountId, headers, workerName, hostname, log) {
  const cleanHost = String(hostname || "").trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  if (!cleanHost || !cleanHost.includes('.')) {
    log(`[警告] 自定义域名格式无效 (${hostname})，跳过绑定`);
    return "";
  }

  log(`[附加] 正在为 Worker [${workerName}] 绑定自定义域: ${cleanHost}...`);
  try {
    const zoneId = await findZoneIdForHostname(accountId, headers, cleanHost);
    if (!zoneId) {
      log(`[警告] 未在当前账户下找到域名 [${cleanHost}] 对应的 Zone，请确认域名已托管在 Cloudflare`);
      return "";
    }

    const domRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/domains`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          environment: "production",
          hostname: cleanHost,
          service: workerName,
          zone_id: zoneId
        })
      },
      15000
    );
    const domData = await domRes.json();
    if (domData.success) {
      log(`[成功] Worker 自定义域已绑定: https://${cleanHost}`);
      return `https://${cleanHost}`;
    } else {
      log(`[警告] Worker 自定义域绑定失败 (${cleanHost}): ${JSON.stringify(domData.errors)}`);
      return "";
    }
  } catch (err) {
    log(`[警告] Worker 自定义域绑定异常 (${cleanHost}): ${err.message}`);
    return "";
  }
}

async function bindPagesCustomDomain(accountId, headers, projectName, hostname, log) {
  const cleanHost = String(hostname || "").trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  if (!cleanHost || !cleanHost.includes('.')) {
    log(`[警告] 自定义域名格式无效 (${hostname})，跳过绑定`);
    return "";
  }

  log(`[附加] 正在为 Pages [${projectName}] 绑定自定义域: ${cleanHost}...`);
  try {
    const domRes = await fetchWithTimeout(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/domains`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: cleanHost })
      },
      15000
    );
    const domData = await domRes.json();
    if (domData.success) {
      log(`[成功] Pages 自定义域已绑定: https://${cleanHost}`);
      return `https://${cleanHost}`;
    } else {
      const errStr = JSON.stringify(domData.errors || domData);
      if (errStr.includes("already") || errStr.includes("8000018")) {
        log(`[提示] Pages 自定义域已存在，视为已绑定: https://${cleanHost}`);
        return `https://${cleanHost}`;
      }
      log(`[警告] Pages 自定义域绑定失败 (${cleanHost}): ${errStr}`);
      return "";
    }
  } catch (err) {
    log(`[警告] Pages 自定义域绑定异常 (${cleanHost}): ${err.message}`);
    return "";
  }
}

function parseCustomDomainsInput(customDomainInput) {
  if (Array.isArray(customDomainInput)) {
    return customDomainInput.map(d => String(d || "").trim()).filter(Boolean);
  }
  if (typeof customDomainInput === "string" && customDomainInput.trim()) {
    return customDomainInput.split(/[\s,;，；]+/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

// ==================== KV 账户与全局项目存储管理 ====================
async function getStoredData(env) {
  try {
    const raw = await env.KV.get(ACCOUNTS_KEY);
    if (!raw) return { accounts: [], workerProjects: [], pageProjects: [], projectGroups: [], defaultPrefix: "", prefixes: [] };
    const parsed = JSON.parse(raw);
    let accounts = (parsed.accounts || []).map(a => {
      const tokens = normalizeApiTokensList(a.apiTokens, a.token || "");
      const defaultTok = tokens.find(t => t.active) || tokens[0];
      const deployTokenId = a.deployTokenId || (defaultTok ? defaultTok.id : "");
      const queryTokenId = a.queryTokenId || (defaultTok ? defaultTok.id : "");
      const deployCustomToken = String(a.deployCustomToken || "");
      const queryCustomToken = String(a.queryCustomToken || "");

      let domains = normalizeCustomDomainsList(a.customDomains);
      if (domains.length === 0 && a.domain) {
        domains = String(a.domain).split(/[\s,;，；]+/).map(s => s.trim()).filter(Boolean).map((d, idx) => ({
          id: `dom_mig_${idx}`,
          domain: d.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase(),
          show: true
        }));
      }
      const accObj = {
        ...a,
        description: String(a.description || "").trim(),
        cfAccount: String(a.cfAccount || "").trim(),
        cfPassword: String(a.cfPassword || ""),
        emailPassword: String(a.emailPassword || ""),
        apiKey: String(a.apiKey || "").trim(),
        apiTokens: tokens,
        deployTokenId,
        deployCustomToken,
        queryTokenId,
        queryCustomToken,
        customDomains: domains,
        domain: domains.filter(d => d.show).map(d => d.domain).join(", "),
        cfDomain: a.cfDomain === true
      };
      accObj.token = resolveAccountTokenByRole(accObj, "deploy");
      return accObj;
    });
    let workerProjects = Array.isArray(parsed.workerProjects) ? parsed.workerProjects : [];
    let pageProjects = Array.isArray(parsed.pageProjects) ? parsed.pageProjects : [];
    let projectGroups = normalizeProjectGroups(parsed.projectGroups || []);

    const hasLegacy = accounts.some(a => (a.workers && a.workers.length > 0) || (a.pages && a.pages.length > 0));
    if (workerProjects.length === 0 && pageProjects.length === 0 && hasLegacy) {
      const wMap = new Map();
      const pMap = new Map();
      accounts.forEach(acc => {
        if (!Array.isArray(acc.attachedWorkers)) acc.attachedWorkers = [];
        if (!Array.isArray(acc.attachedPages)) acc.attachedPages = [];
        (acc.workers || []).forEach((w, idx) => {
          const key = `${w.name}|${w.kvBinding || ''}|${w.kvName || ''}|${w.codeUrl || ''}`;
          let id = wMap.get(key);
          if (!id) {
            id = `w_mig_${Date.now()}_${wMap.size}_${idx}`;
            wMap.set(key, id);
            workerProjects.push({
              id,
              name: w.name,
              kvs: normalizeKvConfigs(w.kvs, w.kvName, w.kvAction, w.kvBinding),
              kvBinding: w.kvBinding || '',
              kvName: w.kvName || '',
              kvAction: w.kvAction || 'keep',
              codeUrl: w.codeUrl || '',
              subdomain: w.subdomain || '',
              envs: w.envs || [],
              show: w.show !== false
            });
          }
          if (!acc.attachedWorkers.includes(id)) acc.attachedWorkers.push(id);
        });
        (acc.pages || []).forEach((p, idx) => {
          const key = `${p.name}|${p.kvBinding || ''}|${p.kvName || ''}|${p.codeUrl || ''}`;
          let id = pMap.get(key);
          if (!id) {
            id = `p_mig_${Date.now()}_${pMap.size}_${idx}`;
            pMap.set(key, id);
            pageProjects.push({
              id,
              name: p.name,
              kvs: normalizeKvConfigs(p.kvs, p.kvName, p.kvAction, p.kvBinding),
              kvBinding: p.kvBinding || '',
              kvName: p.kvName || '',
              kvAction: p.kvAction || 'keep',
              codeUrl: p.codeUrl || '',
              subdomain: p.subdomain || '',
              envs: p.envs || [],
              show: p.show !== false
            });
          }
          if (!acc.attachedPages.includes(id)) acc.attachedPages.push(id);
        });
      });
    }

    const defPref = normalizePrefixSlash(parsed.defaultPrefix || "");
    let prefixes = Array.isArray(parsed.prefixes) ? parsed.prefixes.map(normalizePrefixSlash).filter(Boolean) : [];
    if (defPref && !prefixes.includes(defPref)) {
      prefixes.unshift(defPref);
    }
    const activePrefix = defPref || (prefixes[0] || "");

    return {
      accounts,
      workerProjects,
      pageProjects,
      projectGroups,
      defaultPrefix: activePrefix,
      prefixes
    };
  } catch {
    return { accounts: [], workerProjects: [], pageProjects: [], projectGroups: [], defaultPrefix: "", prefixes: [] };
  }
}

// ==================== Worker 部署核心 ====================
async function deployWorkerCore(accountId, apiToken, kvName, workerName, codeUrl, kvAction = 'keep', envs = [], kvBinding = '', customDomain = '', cfDomain = false, kvs = []) {
  const logs = [];
  const log = (msg) => logs.push(msg);
  let resolvedCfDomain = "";
  const newlyBoundCustomDomains = [];
  const kvItemsMap = new Map();
  const envItemsMap = new Map();
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding);
  const targetDomains = parseCustomDomainsInput(customDomain);

  try {
    if (!codeUrl || codeUrl.trim() === "" || codeUrl.trim() === "default") codeUrl = DEFAULT_WORKER_CODE_URL;
    if (!accountId || !apiToken || !workerName) {
      return { success: false, error: "缺少必填参数", logs: ["ERR: 缺少必填参数"], status: 400, resolvedSourceUrl: codeUrl, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
    }

    const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
    log(`[1/4] 拉取代码: ${codeUrl}`);
    const res = await fetchWithTimeout(codeUrl, {}, 15000);
    if (!res.ok) throw new Error(`拉取代码失败: HTTP ${res.status}`);
    const workerCode = await res.text();
    log(`[成功] 代码大小: ${workerCode.length} 字节`);

    const isESM = workerCode.includes("export default");
    let bindings = [];
    let kvIdToTitleMap = new Map();

    log(`[2/4] 检查并处理原有配置(KV/ENV)...`);
    try {
      const get = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}/bindings`,
        { headers },
        15000
      );
      if (get.ok) {
        const data = await get.json();
        if (data.success && Array.isArray(data.result)) {
          bindings = data.result;
          const kvCount = bindings.filter(b => b.type === 'kv_namespace').length;
          const envCount = bindings.filter(b => b.type === 'plain_text' || b.type === 'secret_text').length;
          const otherCount = bindings.length - kvCount - envCount;
          let details = [];
          if (kvCount > 0) details.push(`KV ${kvCount} 个`);
          if (envCount > 0) details.push(`ENV ${envCount} 个`);
          if (otherCount > 0) details.push(`其他 ${otherCount} 个`);
          log(`[成功] 获取到原有配置: 共 ${bindings.length} 项 ${details.length > 0 ? '(' + details.join(', ') + ')' : ''}`);

          if (kvCount > 0) {
            kvIdToTitleMap = await fetchAllKvNamespacesMap(accountId, headers);
          }

          bindings.forEach(b => {
            if (b.type === 'kv_namespace') {
              const title = kvIdToTitleMap.get(b.namespace_id) || b.namespace_id || "";
              kvItemsMap.set(b.name, {
                name: b.name,
                repo: title,
                action: '原有',
                isNew: false
              });
            } else if (b.type === 'plain_text') {
              envItemsMap.set(b.name, {
                name: b.name,
                value: b.text ?? "",
                isNew: false
              });
            } else if (b.type === 'secret_text') {
              envItemsMap.set(b.name, {
                name: b.name,
                value: "(Secret 加密值)",
                isNew: false
              });
            }
          });
        } else {
          log(`[提示] 原项目没有绑定配置`);
        }
      } else if (get.status === 404) {
        log(`[提示] 属于全新项目，无旧配置`);
      } else {
        log(`[警告] 获取旧配置 API 异常: HTTP ${get.status}`);
      }
    } catch (err) {
      log(`[警告] 解析旧配置出错: ${err.message}`);
    }

    const validKvConfigs = kvConfigs.filter(c => c.name);
    if (validKvConfigs.length > 0) {
      for (let i = 0; i < validKvConfigs.length; i++) {
        const cfg = validKvConfigs[i];
        const targetKvName = cfg.name;
        const cfgAction = cfg.action === 'clear' ? 'clear' : 'keep';
        let bindName = cfg.binding;
        if (!bindName) {
          const existingKvBindings = bindings.filter(b => b.type === 'kv_namespace');
          bindName = existingKvBindings[i]?.name || existingKvBindings[0]?.name || (i === 0 ? "KV" : `KV_${i + 1}`);
        }

        log(`[提示] 正在配置 KV [${i + 1}/${validKvConfigs.length}] 仓库 [${targetKvName}] (KV变量: ${bindName})...`);
        const kvId = await resolveKvNamespaceId(accountId, headers, targetKvName, cfgAction, log);

        const newKvBindingObj = { type: "kv_namespace", name: bindName, namespace_id: kvId };
        const existBindIdx = bindings.findIndex(b => b.name === bindName);
        if (existBindIdx >= 0) {
          bindings[existBindIdx] = newKvBindingObj;
        } else {
          bindings.push(newKvBindingObj);
        }

        kvItemsMap.set(bindName, {
          name: bindName,
          repo: targetKvName,
          action: cfgAction === 'clear' ? '清空' : '保留',
          isNew: true
        });
        log(`[成功] KV 绑定配置完成 (KV变量: ${bindName}, 仓库: ${targetKvName}, ID: ${kvId})`);
      }
    } else {
      log(`[提示] 未指定新 KV仓库，保留原有 KV 绑定关系`);
    }

    log(`[3/4] 处理附加环境变量 (ENV)...`);
    if (envs && envs.length > 0) {
      envs.forEach(env => {
        if (!env.name) return;
        const existingIdx = bindings.findIndex(b => b.name === env.name);
        if (existingIdx >= 0) {
          if (env.action === 'replace') {
            bindings[existingIdx] = { type: "plain_text", name: env.name, text: env.value };
            envItemsMap.set(env.name, { name: env.name, value: env.value ?? "", isNew: true });
            log(`  - [更新] 替换已有变量: ${env.name}`);
          } else {
            if (!envItemsMap.has(env.name)) {
              const oldB = bindings[existingIdx];
              envItemsMap.set(env.name, {
                name: env.name,
                value: oldB.type === 'secret_text' ? "(Secret 加密值)" : (oldB.text ?? ""),
                isNew: false
              });
            }
            log(`  - [跳过] 保留已有变量: ${env.name}`);
          }
        } else {
          bindings.push({ type: "plain_text", name: env.name, text: env.value });
          envItemsMap.set(env.name, { name: env.name, value: env.value ?? "", isNew: true });
          log(`  - [新增] 添加新变量: ${env.name}`);
        }
      });
    } else {
      log(`[提示] 无附加环境变量，跳过。`);
    }

    const metadata = { bindings };
    if (isESM) metadata.main_module = "_worker.js"; else metadata.body_part = "script";
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
    const blob = new Blob([workerCode], { type: isESM ? "application/javascript+module" : "application/javascript" });
    if (isESM) form.append("_worker.js", blob, "_worker.js"); else form.append("script", blob);

    log(`[4/4] 提交部署 Worker [${workerName}]...`);
    const dep = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}`, { method: "PUT", headers: { "Authorization": `Bearer ${apiToken}` }, body: form }, 20000)).json();
    if (!dep.success) throw new Error(`部署失败: ${JSON.stringify(dep.errors)}`);
    log(`[成功] 部署完成`);

    resolvedCfDomain = await configureWorkerDevDomain(accountId, headers, workerName, !!cfDomain, log);

    if (targetDomains.length > 0) {
      for (const dom of targetDomains) {
        const bound = await bindWorkerCustomDomain(accountId, headers, workerName, dom, log);
        if (bound && !newlyBoundCustomDomains.includes(bound)) newlyBoundCustomDomains.push(bound);
      }
    } else {
      log(`[自定义域] 未设置项目子域名或未选择“使用”域名，跳过绑定自定义域`);
    }

    const boundCustomDomains = await fetchWorkerBoundCustomDomains(accountId, headers, workerName);
    newlyBoundCustomDomains.forEach(d => {
      if (!boundCustomDomains.includes(d)) boundCustomDomains.push(d);
    });

    if (boundCustomDomains.length > 0) {
      log(`[自定义域] 已绑定域名: ${boundCustomDomains.join(', ')}`);
    } else {
      log(`[自定义域] 暂无绑定的自定义域名`);
    }

    return {
      success: true,
      logs,
      status: 200,
      resolvedSourceUrl: codeUrl,
      cfDomain: resolvedCfDomain,
      customDomains: boundCustomDomains,
      kvItems: Array.from(kvItemsMap.values()),
      envItems: Array.from(envItemsMap.values())
    };
  } catch (err) {
    log(`[错误] ${err.message}`);
    return {
      success: false,
      error: err.message,
      logs,
      status: 500,
      resolvedSourceUrl: codeUrl,
      cfDomain: "",
      customDomains: [],
      kvItems: Array.from(kvItemsMap.values()),
      envItems: Array.from(envItemsMap.values())
    };
  }
}

// ==================== ZIP 解压 ====================
async function extractZip(buf) {
  const files = [];
  const view = new DataView(buf);
  const dec = new TextDecoder();
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error("无效 ZIP：找不到 EOCD");
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);

  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("ZIP 中央目录解析错误");
    }
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const uncompSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOff = view.getUint32(offset + 42, true);

    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF) {
      throw new Error("暂不支持 ZIP64 格式");
    }

    const nameBytes = new Uint8Array(buf, offset + 46, nameLen);
    const name = dec.decode(nameBytes);
    if (name.endsWith("/")) {
      offset += 46 + nameLen + extraLen + commentLen;
      continue;
    }

    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtraLen = view.getUint16(localOff + 28, true);
    const dataOff = localOff + 30 + localNameLen + localExtraLen;
    const compData = new Uint8Array(buf, dataOff, compSize);

    let data;
    if (method === 0) {
      data = compData.slice();
    } else if (method === 8) {
      try {
        const ds = new DecompressionStream("deflate-raw");
        const stream = new Blob([compData]).stream().pipeThrough(ds);
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch (rawError) {
        try {
          const ds2 = new DecompressionStream("deflate");
          const stream2 = new Blob([compData]).stream().pipeThrough(ds2);
          data = new Uint8Array(await new Response(stream2).arrayBuffer());
        } catch (zlibError) {
          if (compData.length > 6) {
            const stripped = compData.slice(2, compData.length - 4);
            try {
              const ds3 = new DecompressionStream("deflate-raw");
              const stream3 = new Blob([stripped]).stream().pipeThrough(ds3);
              data = new Uint8Array(await new Response(stream3).arrayBuffer());
            } catch (stripError) {
              throw new Error(`解压失败: ${stripError.message}`);
            }
          } else {
            throw new Error(`解压失败: ${rawError.message}`);
          }
        }
      }
    } else {
      throw new Error(`不支持的压缩方式：${method}`);
    }

    files.push({ path: name.replace(/^\/+/, ""), data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

async function sha256Hex(uint8array) {
  const digest = await crypto.subtle.digest("SHA-256", uint8array);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// ==================== Pages 配置读取与更新函数 ====================
async function syncAndApplyPagesConfig(accountId, apiToken, projectName, kvName, logs, log, kvAction = 'keep', envs = [], kvBinding = '', existingProjData = null, kvs = []) {
  const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
  const kvItemsMap = new Map();
  const envItemsMap = new Map();
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding).filter(c => c.name);

  try {
    let projData = existingProjData;
    if (!projData) {
      log(`  - 拉取当前 Pages 项目配置...`);
      const projRes = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}`, { headers }, 15000);
      if (!projRes.ok) throw new Error(`获取 Pages 项目信息失败`);
      projData = await projRes.json();
    }

    let productionConfig = projData.result?.deployment_configs?.production || {};
    let previewConfig = projData.result?.deployment_configs?.preview || {};

    let kvNamespacesProd = { ...(productionConfig.kv_namespaces || {}) };
    let kvNamespacesPrev = { ...(previewConfig.kv_namespaces || {}) };

    let envVarsProd = { ...(productionConfig.env_vars || {}) };
    let envVarsPrev = { ...(previewConfig.env_vars || {}) };

    const existingKvEntries = Object.entries(kvNamespacesProd);
    if (existingKvEntries.length > 0) {
      const kvIdMap = await fetchAllKvNamespacesMap(accountId, headers);
      existingKvEntries.forEach(([kVar, kObj]) => {
        const nsId = kObj?.namespace_id || "";
        const title = kvIdMap.get(nsId) || nsId;
        kvItemsMap.set(kVar, {
          name: kVar,
          repo: title,
          action: '原有',
          isNew: false
        });
      });
    }

    Object.entries(envVarsProd).forEach(([eKey, eObj]) => {
      const isSecret = eObj?.type === 'secret_text';
      envItemsMap.set(eKey, {
        name: eKey,
        value: isSecret ? "(Secret 加密值)" : (eObj?.value ?? ""),
        isNew: false
      });
    });

    const hasNewKv = kvConfigs.length > 0;
    const hasNewEnv = Array.isArray(envs) && envs.some(e => e && e.name);

    if (hasNewKv) {
      const existingKeys = Object.keys(kvNamespacesProd);
      for (let i = 0; i < kvConfigs.length; i++) {
        const cfg = kvConfigs[i];
        const cfgAction = cfg.action === 'clear' ? 'clear' : 'keep';
        let bindName = cfg.binding;
        if (!bindName) {
          bindName = existingKeys[i] || existingKeys[0] || (i === 0 ? "KV" : `KV_${i + 1}`);
        }

        const kvId = await resolveKvNamespaceId(accountId, headers, cfg.name, cfgAction, (msg) => log(`  - ${msg}`));

        kvNamespacesProd[bindName] = { namespace_id: kvId };
        kvNamespacesPrev[bindName] = { namespace_id: kvId };
        kvItemsMap.set(bindName, {
          name: bindName,
          repo: cfg.name,
          action: cfgAction === 'clear' ? '清空' : '保留',
          isNew: true
        });
        log(`  - KV [${i + 1}/${kvConfigs.length}] 绑定就绪 (KV变量: ${bindName}, 仓库: ${cfg.name}, ID: ${kvId})`);
      }
    }

    if (hasNewEnv) {
      envs.forEach(env => {
        if (!env.name) return;
        if (envVarsProd[env.name] && env.action === 'keep') {
          log(`  - [跳过] 保留原有变量: ${env.name}`);
        } else {
          envVarsProd[env.name] = { type: "plain_text", value: env.value };
          envVarsPrev[env.name] = { type: "plain_text", value: env.value };
          envItemsMap.set(env.name, {
            name: env.name,
            value: env.value ?? "",
            isNew: true
          });
          log(`  - [更新/新增] 环境变量: ${env.name}`);
        }
      });
    }

    if (hasNewKv || hasNewEnv) {
      const updatePayload = {
        deployment_configs: {
          production: {},
          preview: {}
        }
      };

      if (hasNewKv) {
        updatePayload.deployment_configs.production.kv_namespaces = kvNamespacesProd;
        updatePayload.deployment_configs.preview.kv_namespaces = kvNamespacesPrev;
      }

      if (hasNewEnv) {
        updatePayload.deployment_configs.production.env_vars = envVarsProd;
        updatePayload.deployment_configs.preview.env_vars = envVarsPrev;
      }

      const updateRes = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}`, {
        method: "PATCH", headers, body: JSON.stringify(updatePayload)
      }, 15000);

      if (!updateRes.ok) {
        const err = await updateRes.json();
        throw new Error(`更新项目配置失败: ${JSON.stringify(err.errors)}`);
      }
      log(`  - 配置更新成功！`);
    }

    return {
      kvItems: Array.from(kvItemsMap.values()),
      envItems: Array.from(envItemsMap.values())
    };
  } catch (err) {
    log(`  - [错误] 处理配置失败: ${err.message}`);
    throw err;
  }
}

// ==================== Pages 部署核心 ====================
async function deployPagesCore(accountId, apiToken, kvName, projectName, zipUrl, kvAction = 'keep', envs = [], kvBinding = '', kvs = [], customDomain = '') {
  const logs = [];
  const log = (msg) => logs.push(msg);
  let actualDomain = `${projectName}.pages.dev`;
  let projectDomainsList = [];
  let trackedKvItems = [];
  let trackedEnvItems = [];
  const newlyBoundCustomDomains = [];
  const kvConfigs = normalizeKvConfigs(kvs, kvName, kvAction, kvBinding);
  const targetDomains = parseCustomDomainsInput(customDomain);

  try {
    if (!zipUrl || zipUrl.trim() === "" || zipUrl.trim() === "default") zipUrl = DEFAULT_PAGES_ZIP_URL;
    if (!accountId || !apiToken || !projectName) {
      return { success: false, error: "缺少参数", logs: ["ERR: 缺少参数"], status: 400, resolvedSourceUrl: zipUrl, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
    }

    const headers = { "Authorization": `Bearer ${apiToken}`, "Content-Type": "application/json" };
    log(`[1/6] 下载 ZIP: ${zipUrl}`);
    const zipRes = await fetchWithTimeout(zipUrl, {}, 30000);
    if (!zipRes.ok) throw new Error(`下载失败`);
    const zipBuf = await zipRes.arrayBuffer();

    log(`[2/6] 解压...`);
    const files = await extractZip(zipBuf);

    log(`[3/6] 检查项目...`);
    let targetBranch = "main";
    let existingProjData = null;
    const check = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}`, { headers }, 30000);

    if (check.status === 404) {
      const create = await (await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects`, { method: "POST", headers, body: JSON.stringify({ name: projectName, production_branch: "main" }) }, 30000)).json();
      if (!create.success) throw new Error(`创建失败: ${JSON.stringify(create.errors)}`);
      if (create.result && create.result.subdomain) actualDomain = create.result.subdomain;
      existingProjData = create;
    } else if (check.ok) {
      const projInfo = await check.json();
      existingProjData = projInfo;
      if (projInfo.result) {
        if (projInfo.result.subdomain) actualDomain = projInfo.result.subdomain;
        if (projInfo.result.production_branch) targetBranch = projInfo.result.production_branch;
        if (Array.isArray(projInfo.result.domains)) projectDomainsList = projInfo.result.domains;
      }
    } else {
      const errText = await check.text();
      throw new Error(`检查项目状态异常 (${check.status}): ${errText}`);
    }

    const formattedDomain = actualDomain.includes(".pages.dev") ? actualDomain : `${actualDomain}.pages.dev`;

    if (kvConfigs.some(c => c.name) || (envs && envs.length > 0)) {
      log(`[4/6] 读取并更新项目配置(KV/ENV)...`);
    } else {
      log(`[4/6] 读取现有项目配置(KV/ENV)...`);
    }
    const configResult = await syncAndApplyPagesConfig(
      accountId, apiToken, projectName,
      kvName ? kvName.trim() : "",
      logs, log, kvAction, envs, kvBinding, existingProjData, kvConfigs
    );
    trackedKvItems = configResult.kvItems;
    trackedEnvItems = configResult.envItems;

    log(`[5/6] 构建 manifest...`);
    const manifest = {};
    let workerFile = null;

    for (const file of files) {
      if (file.path === "_worker.js") { workerFile = file; continue; }
      manifest["/" + file.path] = { hash: await sha256Hex(file.data), size: file.data.length };
    }

    log(`[6/6] 提交上传...`);
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));
    form.append("branch", targetBranch);

    for (const file of files) {
      if (file.path === "_worker.js") continue;
      form.append("/" + file.path, new Blob([file.data]), file.path.split("/").pop() || "file");
    }

    if (workerFile) form.append("_worker.js", new Blob([workerFile.data], { type: "application/javascript+module" }), "_worker.js");

    const deployRes = await fetchWithTimeout(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${projectName}/deployments`, { method: "POST", headers: { "Authorization": `Bearer ${apiToken}` }, body: form }, 60000);
    const deployData = await deployRes.json();
    if (!deployData.success) {
      throw new Error(`部署失败: ${JSON.stringify(deployData.errors || deployData)}`);
    }
    log(`[成功] 部署完毕 ID: ${deployData.result.id}`);
    log(`[CF域名] https://${formattedDomain}`);

    if (targetDomains.length > 0) {
      for (const dom of targetDomains) {
        const bound = await bindPagesCustomDomain(accountId, headers, projectName, dom, log);
        if (bound && !newlyBoundCustomDomains.includes(bound)) newlyBoundCustomDomains.push(bound);
      }
    } else {
      log(`[自定义域] 未设置项目子域名或未选择“使用”域名，跳过绑定自定义域`);
    }

    const boundCustomDomains = await fetchPagesBoundCustomDomains(accountId, headers, projectName, projectDomainsList);
    newlyBoundCustomDomains.forEach(d => {
      if (!boundCustomDomains.includes(d)) boundCustomDomains.push(d);
    });

    if (boundCustomDomains.length > 0) {
      log(`[自定义域] 已绑定域名: ${boundCustomDomains.join(', ')}`);
    } else {
      log(`[自定义域] 暂无绑定的自定义域名`);
    }

    return {
      success: true,
      logs,
      deploymentId: deployData.result.id,
      projectName,
      status: 200,
      resolvedSourceUrl: zipUrl,
      cfDomain: `https://${formattedDomain}`,
      customDomains: boundCustomDomains,
      kvItems: trackedKvItems,
      envItems: trackedEnvItems
    };

  } catch (err) {
    log(`[错误] ${err.message}`);
    return {
      success: false,
      error: err.message,
      logs,
      status: 500,
      resolvedSourceUrl: zipUrl,
      cfDomain: "",
      customDomains: [],
      kvItems: trackedKvItems,
      envItems: trackedEnvItems
    };
  }
}

// ==================== 缺省前缀辅助函数 ====================
async function getSystemPrefix(env) {
  const data = await getStoredData(env);
  return data.defaultPrefix || "";
}

function processSourceUrl(url, prefix) {
  if (!url || url.trim() === "" || url.trim() === "default") return url;
  if (url.toLowerCase().startsWith('http://') || url.toLowerCase().startsWith('https://')) return url.trim();
  const normPrefix = normalizePrefixSlash(prefix);
  return normPrefix ? (normPrefix + url.trim().replace(/^\/+/, '')) : url.trim();
}

async function findAccountByIdOrIdentifier(env, accountId) {
  const data = await getStoredData(env);
  if (!accountId) return null;
  return data.accounts.find(a => a.accountId === accountId || a.identifier === accountId) || null;
}

// ==================== 统一部署分发 ====================
async function deployByType(type, id, token, kv, name, source, kvAction = 'keep', envs = [], kvBinding = '', customDomain = '', cfDomain = false, kvs = []) {
  const t = String(type || "").toLowerCase();
  const src = source || "default";
  if (!t || !id || !token || !name) return { success: false, error: "参数缺失", logs: ["ERR"], status: 400, resolvedSourceUrl: src, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
  if (t === "worker") return deployWorkerCore(id, token, kv || "", name, src, kvAction, envs, kvBinding, customDomain, !!cfDomain, kvs);
  if (t === "page" || t === "pages") return deployPagesCore(id, token, kv || "", name, src, kvAction, envs, kvBinding, kvs, customDomain);
  return { success: false, error: "type 无效", logs: ["ERR"], status: 400, resolvedSourceUrl: src, cfDomain: "", customDomains: [], kvItems: [], envItems: [] };
}

async function handleUnifiedDeploy(request, env) {
  const startTime = Date.now();
  const ct = request.headers.get("Content-Type") || "";
  let p = {};
  if (ct.includes("application/json")) {
    const b = await request.json().catch(() => ({}));
    p = {
      type: b.type,
      id: b.id || b.accountid,
      token: b.token,
      kvBinding: b.kvBinding || b.kvbinding || b.kvVar || b.kvvar || '',
      kv: b.kv || b.kvname,
      kvAction: b.kvAction || b.kvaction || 'keep',
      kvs: Array.isArray(b.kvs) ? b.kvs : [],
      name: b.name || b.projectname,
      source: b.source || b.codeurl || b.zipurl || b.url,
      envs: b.envs || [],
      customDomain: b.customDomain || b.customdomain || b.domain || '',
      subdomain: b.subdomain || '',
      cfDomain: b.cfDomain,
      serverLabel: b.serverLabel || '',
      triggerSource: b.triggerSource || 'API调用'
    };
  } else if (ct.includes("application/x-www-form-urlencoded") || ct.includes("multipart/form-data")) {
    const fd = await request.formData();
    let parsedKvs = [];
    const rawKvs = fd.get("kvs");
    if (rawKvs) {
      try { parsedKvs = JSON.parse(rawKvs); } catch {}
    }
    p = {
      type: fd.get("type"),
      id: fd.get("id") || fd.get("accountid"),
      token: fd.get("token"),
      kvBinding: fd.get("kvBinding") || fd.get("kvbinding") || fd.get("kvVar") || fd.get("kvvar") || '',
      kv: fd.get("kv") || fd.get("kvname"),
      kvAction: fd.get("kvAction") || fd.get("kvaction") || 'keep',
      kvs: parsedKvs,
      name: fd.get("name") || fd.get("projectname"),
      source: fd.get("source") || fd.get("codeurl") || fd.get("zipurl") || fd.get("url"),
      envs: [],
      customDomain: fd.get("customDomain") || fd.get("customdomain") || fd.get("domain") || '',
      subdomain: fd.get("subdomain") || '',
      cfDomain: fd.get("cfDomain") === "true" || fd.get("cfDomain") === "1",
      serverLabel: fd.get("serverLabel") || '',
      triggerSource: fd.get("triggerSource") || 'API调用'
    };
  }
  const matchedAcc = await findAccountByIdOrIdentifier(env, p.id);
  const enableCf = typeof p.cfDomain === "boolean" ? p.cfDomain : (matchedAcc ? matchedAcc.cfDomain === true : false);
  const resolvedToken = p.token || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = p.serverLabel || (matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${p.id})` : (p.id || ""));

  const prefix = await getSystemPrefix(env);
  p.source = processSourceUrl(p.source, prefix);
  const result = await deployByType(p.type, p.id, resolvedToken, p.kv, p.name, p.source, p.kvAction, p.envs, p.kvBinding, p.customDomain, enableCf, p.kvs);

  const isWorker = String(p.type || "").toLowerCase() === "worker";
  const boundDomainsStr = Array.isArray(result.customDomains) ? result.customDomains.join(", ") : "";
  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: result.success ? "成功" : "失败",
    server: serverDisplay,
    method: isWorker ? "Worker" : "Pages",
    projectName: p.name || "",
    kvItems: result.kvItems || [],
    envItems: result.envItems || [],
    subdomain: p.subdomain || (typeof p.customDomain === "string" && p.customDomain.includes(".") ? p.customDomain.split(".")[0] : ""),
    customDomains: boundDomainsStr,
    cfDomain: result.cfDomain || "",
    sourceUrl: result.resolvedSourceUrl || p.source || "",
    triggerSource: p.triggerSource || "API调用",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: result.logs || []
  });

  return new Response(JSON.stringify(result), { status: result.status || 200, headers: { "Content-Type": "application/json" } });
}

async function handleGetDeploy(url, env) {
  const startTime = Date.now();
  const q = url.searchParams;
  const prefix = await getSystemPrefix(env);
  const accId = q.get("accountid") || q.get("id");
  const matchedAcc = await findAccountByIdOrIdentifier(env, accId);
  const cfParam = q.get("cfDomain");
  const enableCf = cfParam !== null ? (cfParam === "true" || cfParam === "1") : (matchedAcc ? matchedAcc.cfDomain === true : false);
  const resolvedToken = q.get("token") || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${accId})` : (accId || "");

  const source = processSourceUrl(q.get("codeurl") || q.get("source") || q.get("zipurl") || "default", prefix);
  const kvBinding = q.get("kvBinding") || q.get("kvbinding") || q.get("kvVar") || q.get("kvvar") || "";
  const kvName = q.get("kvname") || q.get("kv") || "";
  const kvAction = q.get("kvAction") || 'keep';
  let kvs = [];
  if (q.get("kvs")) {
    try { kvs = JSON.parse(q.get("kvs")); } catch {}
  }
  const projName = q.get("projectname") || q.get("name") || "";
  const customDomain = q.get("customDomain") || q.get("customdomain") || q.get("domain") || "";
  const type = q.get("type");

  const result = await deployByType(type, accId, resolvedToken, kvName, projName, source, kvAction, [], kvBinding, customDomain, enableCf, kvs);
  const boundDomainsStr = Array.isArray(result.customDomains) ? result.customDomains.join(", ") : "";

  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: result.success ? "成功" : "失败",
    server: serverDisplay,
    method: String(type || "").toLowerCase() === "worker" ? "Worker" : "Pages",
    projectName: projName,
    kvItems: result.kvItems || [],
    envItems: result.envItems || [],
    subdomain: customDomain ? customDomain.split(".")[0] : "",
    customDomains: boundDomainsStr,
    cfDomain: result.cfDomain || "",
    sourceUrl: result.resolvedSourceUrl || source,
    triggerSource: "GET API",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: result.logs || []
  });

  return new Response(JSON.stringify(result), { status: result.status || 200, headers: { "Content-Type": "application/json" } });
}

async function handleDeployWorker(request, env) {
  const startTime = Date.now();
  const b = await request.json().catch(() => ({}));
  const matchedAcc = await findAccountByIdOrIdentifier(env, b.accountId);
  const enableCf = typeof b.cfDomain === "boolean" ? b.cfDomain : (matchedAcc ? matchedAcc.cfDomain === true : false);
  const resolvedToken = b.apiToken || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = b.serverLabel || (matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${b.accountId})` : (b.accountId || ""));

  const prefix = await getSystemPrefix(env);
  const codeUrl = processSourceUrl(b.codeUrl, prefix);
  const r = await deployWorkerCore(
    b.accountId, resolvedToken, b.kvName, b.workerName, codeUrl,
    b.kvAction || 'keep', b.envs || [], b.kvBinding || '', b.customDomain || '', enableCf, b.kvs || []
  );

  const boundDomainsStr = Array.isArray(r.customDomains) ? r.customDomains.join(", ") : "";
  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: r.success ? "成功" : "失败",
    server: serverDisplay,
    method: "Worker",
    projectName: b.workerName || "",
    kvItems: r.kvItems || [],
    envItems: r.envItems || [],
    subdomain: b.subdomain || (typeof b.customDomain === "string" && b.customDomain.includes(".") ? b.customDomain.split(".")[0] : ""),
    customDomains: boundDomainsStr,
    cfDomain: r.cfDomain || "",
    sourceUrl: r.resolvedSourceUrl || codeUrl || DEFAULT_WORKER_CODE_URL,
    triggerSource: b.triggerSource || "单次部署",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: r.logs || []
  });

  return new Response(JSON.stringify(r), { status: r.status, headers: { "Content-Type": "application/json" } });
}

async function handleDeployPages(request, env) {
  const startTime = Date.now();
  const b = await request.json().catch(() => ({}));
  const matchedAcc = await findAccountByIdOrIdentifier(env, b.accountId);
  const resolvedToken = b.apiToken || (matchedAcc ? getActiveApiToken(matchedAcc) : "");
  const serverDisplay = b.serverLabel || (matchedAcc ? `${matchedAcc.identifier}${matchedAcc.description ? ' - ' + matchedAcc.description : ''} (${b.accountId})` : (b.accountId || ""));

  const prefix = await getSystemPrefix(env);
  const zipUrl = processSourceUrl(b.zipUrl, prefix);
  const r = await deployPagesCore(
    b.accountId, resolvedToken, b.kvName, b.projectName, zipUrl,
    b.kvAction || 'keep', b.envs || [], b.kvBinding || '', b.kvs || [], b.customDomain || ''
  );

  const boundDomainsStr = Array.isArray(r.customDomains) ? r.customDomains.join(", ") : "";
  await appendDeployRecord(env, {
    time: formatBeijingTime(),
    status: r.success ? "成功" : "失败",
    server: serverDisplay,
    method: "Pages",
    projectName: b.projectName || "",
    kvItems: r.kvItems || [],
    envItems: r.envItems || [],
    subdomain: b.subdomain || (typeof b.customDomain === "string" && b.customDomain.includes(".") ? b.customDomain.split(".")[0] : ""),
    customDomains: boundDomainsStr,
    cfDomain: r.cfDomain || (b.projectName ? `https://${b.projectName}.pages.dev` : ""),
    sourceUrl: r.resolvedSourceUrl || zipUrl || DEFAULT_PAGES_ZIP_URL,
    triggerSource: b.triggerSource || "单次部署",
    duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
    logs: r.logs || []
  });

  return new Response(JSON.stringify(r), { status: r.status, headers: { "Content-Type": "application/json" } });
}

// ==================== 账户与项目模板管理 API ====================
async function saveAccountsList(env, accounts) {
  const data = await getStoredData(env);
  data.accounts = accounts;
  await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
}

async function handleGetAccounts(env) {
  const data = await getStoredData(env);
  return new Response(JSON.stringify({ success: true, ...data }), { headers: { "Content-Type": "application/json" } });
}

async function handleSaveConfig(request, env) {
  try {
    const body = await request.json();
    const data = await getStoredData(env);
    const normalizedDefault = normalizePrefixSlash(body.defaultPrefix || "");
    let prefixes = Array.isArray(body.prefixes)
      ? body.prefixes.map(normalizePrefixSlash).filter(Boolean)
      : [...(data.prefixes || [])];

    if (normalizedDefault && !prefixes.includes(normalizedDefault)) {
      prefixes.unshift(normalizedDefault);
    }
    data.prefixes = prefixes;
    data.defaultPrefix = normalizedDefault || (prefixes[0] || "");
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({
      success: true,
      defaultPrefix: data.defaultPrefix,
      prefixes: data.prefixes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
  }
}

async function handleSaveGlobalProjects(request, env) {
  try {
    const body = await request.json();
    const data = await getStoredData(env);
    if (Array.isArray(body.workerProjects)) data.workerProjects = body.workerProjects;
    if (Array.isArray(body.pageProjects)) data.pageProjects = body.pageProjects;
    if (Array.isArray(body.projectGroups)) data.projectGroups = normalizeProjectGroups(body.projectGroups);
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
  }
}

async function handlePostAccount(request, env) {
  try {
    const body = await request.json();
    if (!body?.identifier) return new Response(JSON.stringify({ success: false, error: "标识必填" }), { status: 400 });
    body.cfDomain = body.cfDomain === true;
    const tokens = normalizeApiTokensList(body.apiTokens, body.token || "");
    const activeTok = tokens.find(t => t.active) || tokens[0];
    body.apiTokens = tokens;
    body.deployTokenId = body.deployTokenId || (activeTok ? activeTok.id : "");
    body.deployCustomToken = String(body.deployCustomToken || "").trim();
    body.queryTokenId = body.queryTokenId || (activeTok ? activeTok.id : "");
    body.queryCustomToken = String(body.queryCustomToken || "").trim();
    body.token = resolveAccountTokenByRole(body, "deploy");

    const domains = normalizeCustomDomainsList(body.customDomains);
    body.customDomains = domains;
    body.domain = domains.filter(d => d.show).map(d => d.domain).join(", ");
    body.description = String(body.description || "").trim();

    const data = await getStoredData(env);
    const originalId = String(body.originalIdentifier || "").trim();
    if (originalId && originalId !== body.identifier) {
      const oldIdx = data.accounts.findIndex(a => a.identifier === originalId);
      const targetIdx = data.accounts.findIndex(a => a.identifier === body.identifier);
      if (targetIdx >= 0 && targetIdx !== oldIdx) {
        return new Response(JSON.stringify({ success: false, error: "组标识名称已存在，请使用其他名称" }), { status: 400, headers: { "Content-Type": "application/json" } });
      }
      delete body.originalIdentifier;
      if (oldIdx >= 0) {
        data.accounts[oldIdx] = body;
      } else {
        data.accounts.push(body);
      }
    } else {
      delete body.originalIdentifier;
      const idx = data.accounts.findIndex(a => a.identifier === body.identifier);
      if (idx >= 0) data.accounts[idx] = body; else data.accounts.push(body);
    }
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false }), { status: 500 });
  }
}

async function handleDeleteAccount(url, env) {
  const identifier = url.searchParams.get("identifier");
  const data = await getStoredData(env);
  const idx = data.accounts.findIndex(a => a.identifier === identifier);
  if (idx >= 0) {
    data.accounts.splice(idx, 1);
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true }));
  }
  return new Response(JSON.stringify({ success: false }), { status: 404 });
}

// ==================== 数据备份管理 API ====================
async function handleCreateBackup(env) {
  try {
    const raw = await env.KV.get(ACCOUNTS_KEY);
    if (!raw) return new Response(JSON.stringify({ success: false, error: "无数据可备份" }));
    const d = new Date(); d.setTime(d.getTime() + 8 * 3600000);
    const pad = n => n.toString().padStart(2, '0');
    const key = `backup_${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
    await env.KV.put(key, raw);
    return new Response(JSON.stringify({ success: true, key }), { headers: { "Content-Type": "application/json" } });
  } catch (e) { return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 }); }
}

async function handleListBackups(env) {
  try {
    const listed = await env.KV.list({ prefix: "backup_" });
    return new Response(JSON.stringify({ success: true, backups: listed.keys.map(k => k.name) }), { headers: { "Content-Type": "application/json" } });
  } catch (e) { return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 }); }
}

async function handleRestoreBackup(request, env) {
  try {
    const { key } = await request.json();
    const raw = await env.KV.get(key);
    if (raw) { await env.KV.put(ACCOUNTS_KEY, raw); return new Response(JSON.stringify({ success: true })); }
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  } catch (e) { return new Response(JSON.stringify({ success: false }), { status: 500 }); }
}

async function handleExportAll(env) {
  try {
    const allData = {};
    for (const k of (await env.KV.list()).keys) {
      const val = await env.KV.get(k.name);
      if (val) allData[k.name] = val;
    }
    return new Response(JSON.stringify(allData, null, 2), {
      headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="cloudflare_kv_export.json"' }
    });
  } catch (e) { return new Response(JSON.stringify({ success: false }), { status: 500 }); }
}

async function handleImportAll(request, env) {
  try {
    const data = await request.json();
    for (const [k, v] of Object.entries(data)) await env.KV.put(k, typeof v === 'string' ? v : JSON.stringify(v));
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  } catch (e) { return new Response(JSON.stringify({ success: false }), { status: 500 }); }
}
// ==================== 前端共享样式 ====================
const GLOBAL_STYLE = `
  :root {
    --primary: #f38020; --primary-hover: #e06c11;
    --bg: #f0f2f5; --card-bg: #ffffff;
    --text: #2c3e50; --text-light: #7f8c8d;
    --border: #eaedf1; --shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
    --radius: 12px; --btn-radius: 8px;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: var(--bg); color: var(--text);
    min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 15px;
    -webkit-font-smoothing: antialiased;
  }
  .container { width: 100%; max-width: 1060px; }
  .card { background: var(--card-bg); border-radius: var(--radius); box-shadow: var(--shadow); padding: 25px; }
  h2 { font-size: 20px; font-weight: 600; margin-bottom: 20px; color: #1e293b; text-align: center; }

  input:not([type="checkbox"]):not([type="file"]):not([type="radio"]), select {
    width: 100%; padding: 10px 14px; border: 1px solid var(--border); border-radius: 6px; font-size: 13px;
    outline: none; transition: border-color 0.2s, box-shadow 0.2s; background: #fafbfc;
  }
  input:not([type="checkbox"]):not([type="file"]):not([type="radio"]):focus, select:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(243, 128, 32, 0.1); background: #fff; }
  select:disabled { background: #f1f2f6; color: #a4b0be; cursor: not-allowed; }

  input[type="checkbox"], input[type="radio"] { width: auto; accent-color: var(--primary); cursor: pointer; transform: scale(1.1); margin-right: 6px; padding: 0; }

  button {
    border: none; border-radius: var(--btn-radius); cursor: pointer; font-size: 14px; font-weight: 500;
    transition: all 0.2s; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  }
  .btn-primary { background: var(--primary); color: #fff; }
  .btn-primary:hover { background: var(--primary-hover); transform: translateY(-1px); }
  .btn-danger { background: #e74c3c; color: #fff; }
  .btn-danger:hover { background: #c0392b; transform: translateY(-1px); }
  .btn-icon {
    background: transparent; color: var(--text-light); padding: 6px; border-radius: 6px;
  }
  .btn-icon:hover:not(:disabled) { background: #f1f2f6; color: var(--primary); }
  .btn-icon:disabled { opacity: 0.3; cursor: not-allowed; }
  .nav-links { text-align: center; margin-top: 20px; display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  .nav-links a { display: inline-block; padding: 10px 20px; background: #fff; color: var(--text); border: 1px solid var(--border); border-radius: 8px; text-decoration: none; font-weight: 500; font-size: 13px; transition: 0.2s; box-shadow: 0 2px 4px rgba(0,0,0,0.02); }
  .nav-links a:hover { border-color: var(--primary); color: var(--primary); }
  .nav-links a.danger-link { color: #e74c3c; } .nav-links a.danger-link:hover { border-color: #e74c3c; background: #fff5f5; }
  textarea { width: 100%; height: 350px; background: #1e293b; color: #4ade80; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 12px; padding: 15px; border-radius: 8px; border: none; resize: vertical; outline: none; line-height: 1.5; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }

  .modal { display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(15,23,42,0.5); justify-content: center; align-items: center; z-index: 1000; padding: 15px; backdrop-filter: blur(2px); }
  .modal.active { display: flex; }
  .modal-content { background: #fff; padding: 20px; border-radius: 12px; width: 100%; max-width: 820px; max-height: 90vh; overflow-y: auto; box-shadow: 0 10px 25px rgba(0,0,0,0.1); }

  .pwd-wrap { position: relative; display: flex; align-items: center; width: 100%; }
  .pwd-wrap input { padding-right: 36px !important; }
  .pwd-toggle { position: absolute; right: 10px; cursor: pointer; color: var(--text-light); display: flex; align-items: center; justify-content: center; transition: 0.2s; }
  .pwd-toggle:hover { color: var(--primary); }
`;

const ICONS = {
  up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  down: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
  edit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  del: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>'
};

const EYE_CLOSED_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>';
const EYE_OPEN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';

const GLOBAL_SCRIPT = `
  function togglePwd(icon) {
    const input = icon.previousElementSibling;
    const eyeOpen = ${JSON.stringify(EYE_OPEN_SVG)};
    const eyeClosed = ${JSON.stringify(EYE_CLOSED_SVG)};
    if (input.type === 'password') {
      input.type = 'text';
      icon.innerHTML = eyeOpen;
    } else {
      input.type = 'password';
      icon.innerHTML = eyeClosed;
    }
  }
`;

// ==================== 登录页面 ====================
function getLoginPage(errorMsg = "") {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>系统安全认证</title><style>${GLOBAL_STYLE}
    body { background: #f0f2f5; }
    .login-card { max-width: 360px; text-align: center; margin: auto; }
    .form-group { margin-bottom: 20px; text-align: left; }
    button { width: 100%; padding: 12px; font-size: 15px; }
    .error { color: #e74c3c; font-size: 13px; margin-bottom: 15px; background: #fff5f5; padding: 10px; border-radius: 6px; border: 1px solid #fed7d7; }
  </style></head><body>
  <div class="card login-card">
    <h2><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2" style="vertical-align:bottom; margin-right:5px;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> 部署工具验证</h2>
    ${errorMsg ? `<div class="error">${errorMsg}</div>` : ''}
    <form method="POST" action="/login">
      <div class="form-group">
        <div class="pwd-wrap">
          <input type="password" name="password" placeholder="请输入系统访问密码" required autofocus>
          <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
        </div>
      </div>
      <button class="btn-primary" type="submit">登 录</button>
    </form>
  </div>
  <script>${GLOBAL_SCRIPT}</script>
</body></html>`;
}

// ==================== 主页面 ====================
function getMainPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .form-group { margin-bottom: 15px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; color: var(--text-light); }
    .accordion { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; margin-bottom: 10px; background: #fff; }
    .accordion-header { background: #fafbfc; padding: 14px 16px; cursor: pointer; font-weight: 500; font-size: 14px; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .accordion-header:hover { background: #f1f2f6; }
    .accordion-content { display: none; padding: 16px; border-top: 1px solid var(--border); }
    .accordion-content.active { display: block; }
    button.action-btn { width: 100%; padding: 12px; margin-top: 10px; }

    .cf-monitor-bar { display: none; margin-bottom: 8px; padding: 8px 12px; border-radius: 6px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-bar.active { display: block; }

    pre { background: #f8fafc; color: #334155; border: 1px solid #e2e8f0; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; line-height: 1.5; margin-bottom: 10px; }
    code { font-family: 'SF Mono', 'Fira Code', monospace; }
    .info-section { margin-bottom: 20px; }
    .info-section h3 { font-size: 15px; font-weight: 600; margin-bottom: 8px; color: #1e293b; }
    .info-section p { font-size: 13px; color: #475569; margin-bottom: 8px; line-height: 1.6; }
  </style></head><body>
  <div class="container" style="max-width: 620px;">
    <div class="card">
      <h2>☁️ Cloudflare 部署工具</h2>
      <div class="form-group"><label>Account ID</label><input type="text" id="accountId" placeholder="例如：8ab2...c8d0"></div>
      <div class="form-group"><label>API Token</label>
        <div class="pwd-wrap">
          <input type="password" id="apiToken" placeholder="例如：cfcut_...">
          <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
        </div>
      </div>
      <div class="form-group"><label>项目名称</label><input type="text" id="projectName" placeholder="Worker或Pages名称"></div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; margin-top: 10px; background:#fafbfc;">
        <label style="display:flex; align-items:center; cursor:pointer; color:#334155; margin-bottom:0;">
          <input type="checkbox" id="enableKv" style="margin-right:8px; width:auto;"> 附加 KV 绑定 (KV)
        </label>
        <div id="kvContainer" style="display:none; margin-top:10px;">
          <div id="kvList"></div>
          <button class="btn-primary" id="btnAddKv" style="background:#e2e8f0; color:#475569; padding:6px 12px; font-size:12px; margin-top:8px;">➕ 添加 KV</button>
        </div>
      </div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; margin-top: 10px; background:#fafbfc;">
        <label style="display:flex; align-items:center; cursor:pointer; color:#334155; margin-bottom:0;">
          <input type="checkbox" id="enableEnv" style="margin-right:8px; width:auto;"> 附加环境变量 (ENV)
        </label>
        <div id="envContainer" style="display:none; margin-top:10px;">
          <div id="envList"></div>
          <button class="btn-primary" id="btnAddEnv" style="background:#e2e8f0; color:#475569; padding:6px 12px; font-size:12px; margin-top:8px;">➕ 添加变量</button>
        </div>
      </div>

      <div class="accordion">
        <div class="accordion-header" data-target="workerPanel"><span>🚀 Worker 部署</span><span class="arrow">▼</span></div>
        <div id="workerPanel" class="accordion-content">
          <div class="form-group"><label>代码源地址</label><input type="url" id="workerCodeUrl" value="https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/_worker.js"></div>
          <div class="form-group"><label>自定义域（可选，完整域名）</label><input type="text" id="workerCustomDomain" placeholder="例如：app.example.com（留空不绑定）"></div>
          <div class="form-group">
            <label style="display:flex; align-items:center; cursor:pointer; color:#334155; margin-bottom:0;">
              <input type="checkbox" id="workerEnableCfDomain"> CF域名（开启 workers.dev：Production 开启、Preview 关闭；取消则均关闭）
            </label>
          </div>
          <button id="btnDeployWorker" class="btn-primary action-btn">开始部署 Worker</button>
        </div>
      </div>
      <div class="accordion">
        <div class="accordion-header" data-target="pagesPanel"><span>📄 Pages 部署</span><span class="arrow">▼</span></div>
        <div id="pagesPanel" class="accordion-content">
          <div class="form-group"><label>ZIP 文件地址</label><input type="url" id="pagesZipUrl" value="https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/worker.zip"></div>
          <button id="btnDeployPages" class="btn-primary action-btn">开始部署 Pages</button>
        </div>
      </div>

      <div style="margin-top: 20px;">
        <label style="font-size:13px; font-weight:500;">监视窗口 / 部署日志</label>
        <div id="cfDomainMonitor" class="cf-monitor-bar"></div>
        <textarea id="logOutput" readonly placeholder="日志输出..."></textarea>
      </div>

      <div class="accordion" style="margin-top: 15px;">
        <div class="accordion-header" data-target="infoPanel"><span>📖 使用说明</span><span class="arrow">▼</span></div>
        <div id="infoPanel" class="accordion-content">
          <div class="info-section">
            <h3>📋 服务器设置、域名绑定与分组配置说明</h3>
            <p>点击底部 <strong>📋 常用部署</strong> -> <strong>⚙️ 账户设置</strong>，支持服务器组、账户信息、域名设置、Worker/Pages 项目及项目分组：</p>
            <pre><code>1. 组标识与组说明：
   - 组标识名称与组说明平分宽度且保持展开，支持直接修改原组标识名称（不会新建残留旧标识）。

2. 账户信息与域名设置：
   - “账户信息”包含 CF 登录账号、CF 登录密码、对应邮箱登录密码、Account ID、API Key、API Token 区（支持部署使用/查询使用选择与“其它”临时输入，列表左侧显示绿色[部署]/[查询]或灰色[备用]）及默认收起的“绑定的域名区”。
   - “域名设置”整合原组项目域名与 CF域名：勾选“显示”的域名可在“组项目域名”中多选设为“使用”（未选为“备用”）。
   - 部署时若项目子域名非空，会将项目子域名作为前部、所有“使用”的域名作为后部拼接为多个完整自定义域名并绑定；若子域名为空则不绑定自定义域名。

3. 用量查看：
   - 常用部署的服务器标签中显示当日用量，点击用量所在区域可展开或收起用量详情。</code></pre>
          </div>
          <div class="info-section">
            <h3>⚡ POST 部署</h3>
            <p>向 <code>/api/deploy</code> 发送 POST 请求，支持 JSON 或表单格式。</p>
            <pre><code>fetch("https://your-worker.workers.dev/api/deploy", {
  method: "POST",
  headers: {
    "Authorization": "Bearer 您的系统访问密码",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    type: "worker",
    id: "YOUR_ACCOUNT_ID",
    token: "YOUR_API_TOKEN",
    kvs: [{ binding: "KV", name: "MY_KV", action: "keep" }],
    name: "my-worker-app",
    source: "default",
    cfDomain: true
  })
}).then(res => res.json()).then(console.log);</code></pre>
          </div>
        </div>
      </div>

      <div class="nav-links" style="align-items: center;">
        <a href="/dashboard">📋 常用部署</a>
        <a href="/records">📜 部署记录</a>
        <a href="javascript:void(0)" id="versionBtn" style="border-color: #10b981; color: #10b981; border-radius: 8px; padding: 8px 16px;">获取版本中...</a>
        <a href="/logout" class="danger-link">🚪 退出登录</a>
      </div>
    </div>
  </div>

  <div id="updateModal" class="modal">
    <div class="modal-content" style="max-width: 320px; text-align: center;">
      <h3 style="margin-bottom:15px; font-size:16px;">🔔 发现系统新版本</h3>
      <p id="updateModalText" style="font-size: 13px; color: #475569; margin-bottom: 20px; white-space: pre-wrap; line-height: 1.6;"></p>
      <div style="display:flex; gap:10px;">
        <button id="btnConfirmUpdate" class="btn-primary" style="background:#10b981; flex:1;">🔄 更新</button>
        <button id="btnCancelUpdate" class="btn-danger" style="background:#f1f5f9; color:#475569; flex:1;">忽略</button>
      </div>
    </div>
  </div>

  <script>
    ${GLOBAL_SCRIPT}
    (function () {
      let allAccountsForUpdate = [];
      let allWorkerProjectsForUpdate = [];
      fetch('/api/accounts').then(res => res.json()).then(data => {
        if (data.success) {
          allAccountsForUpdate = data.accounts || [];
          allWorkerProjectsForUpdate = data.workerProjects || [];
        }
      }).catch(err => console.error('账户列表加载失败', err));

      fetch('https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/version.json')
        .then(res => res.json())
        .then(data => {
          const vBtn = document.getElementById('versionBtn');
          if (vBtn && data.version) {
            const latestVersion = data.version;
            if (latestVersion !== '${CURRENT_VERSION}') {
              vBtn.textContent = '✨ 发现新版 v' + latestVersion;
              vBtn.style.backgroundColor = '#10b981';
              vBtn.style.color = '#fff';

              vBtn.addEventListener('click', () => {
                document.getElementById('updateModalText').innerText = '当前版本: v${CURRENT_VERSION}\\n最新版本: v' + latestVersion;
                document.getElementById('updateModal').classList.add('active');
              });
            } else {
              vBtn.textContent = 'v${CURRENT_VERSION} (已最新)';
              vBtn.style.color = '#7f8c8d';
              vBtn.style.borderColor = '#eaedf1';
              vBtn.style.cursor = 'default';
            }
          }
        }).catch(err => console.error('获取版本失败', err));

      document.getElementById('btnCancelUpdate')?.addEventListener('click', () => {
        document.getElementById('updateModal').classList.remove('active');
      });

      document.getElementById('btnConfirmUpdate')?.addEventListener('click', async () => {
        document.getElementById('updateModal').classList.remove('active');
        const output = document.getElementById('logOutput');
        output.value = '准备自动更新系统...\\n';

        const domain = window.location.hostname;
        const installProj = allWorkerProjectsForUpdate.find(w => w.name === 'install');

        let targetAcc = allAccountsForUpdate.find(a => domain.includes(a.identifier) || (a.identifier && a.identifier.includes(domain)) || (a.domain && domain.endsWith(a.domain)));
        if (!targetAcc && installProj) {
          targetAcc = allAccountsForUpdate.find(a => Array.isArray(a.attachedWorkers) && a.attachedWorkers.includes(installProj.id));
        }
        if (!targetAcc && allAccountsForUpdate.length > 0) targetAcc = allAccountsForUpdate[0];

        if (!targetAcc) {
          output.value += '[错误] 无法定位部署账户，请先在【常用部署】中配置相关 AccountID 及 Token。\\n';
          return;
        }

        output.value += '[信息] 匹配账户标识: ' + targetAcc.identifier + '\\n';
        output.value += '[信息] 目标更新项目: install\\n';
        output.scrollTop = output.scrollHeight;

        const activeTok = targetAcc.token || ((Array.isArray(targetAcc.apiTokens) && (targetAcc.apiTokens.find(t => t.active)?.value || targetAcc.apiTokens[0]?.value)) || '');
        const payload = {
          accountId: targetAcc.accountId,
          apiToken: activeTok,
          kvs: [],
          workerName: 'install',
          codeUrl: 'https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/install.js',
          cfDomain: targetAcc.cfDomain === true
        };

        try {
          const res = await fetch('/api/deploy-worker', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
          });
          const data = await res.json();
          output.value += (data.logs || []).join('\\n') + '\\n';
          if (data.success) output.value += '\\n✅ 系统自动更新成功！请稍候刷新页面即可生效。';
        } catch (err) {
          output.value += '[错误] ' + err.message + '\\n';
        }
        output.scrollTop = output.scrollHeight;
      });

      const kvContainer = document.getElementById('kvContainer');
      document.getElementById('enableKv').addEventListener('change', function () {
        kvContainer.style.display = this.checked ? 'block' : 'none';
        if (this.checked && document.getElementById('kvList').children.length === 0) addKvRow();
      });
      document.getElementById('btnAddKv').addEventListener('click', (e) => {
        e.preventDefault();
        addKvRow();
      });

      function addKvRow() {
        const div = document.createElement('div');
        div.style.cssText = 'display:flex; gap:6px; margin-bottom:8px; align-items:center;';
        div.innerHTML = \`
          <input type="text" class="kv-binding" placeholder="KV变量(如KV)" style="flex:2;">
          <input type="text" class="kv-repo" placeholder="KV仓库名" style="flex:3;">
          <select class="kv-action" style="flex:1; padding:10px 4px;"><option value="keep">保留</option><option value="clear">清空</option></select>
          <button type="button" class="btn-icon r-kv-btn" style="color:#ef4444" title="删除">✖</button>
        \`;
        div.querySelector('.r-kv-btn').addEventListener('click', () => div.remove());
        document.getElementById('kvList').appendChild(div);
      }

      const envContainer = document.getElementById('envContainer');
      document.getElementById('enableEnv').addEventListener('change', function () {
        envContainer.style.display = this.checked ? 'block' : 'none';
        if (this.checked && document.getElementById('envList').children.length === 0) addEnvRow();
      });
      document.getElementById('btnAddEnv').addEventListener('click', (e) => {
        e.preventDefault();
        addEnvRow();
      });

      function addEnvRow() {
        const div = document.createElement('div');
        div.style.cssText = 'display:flex; gap:6px; margin-bottom:8px; align-items:center;';
        div.innerHTML = \`
          <input type="text" class="env-name" placeholder="变量名(大写)" style="flex:2;">
          <input type="text" class="env-value" placeholder="变量值" style="flex:3;">
          <select class="env-action" style="flex:1; padding:10px 4px;"><option value="keep">保留原值</option><option value="replace">使用新值</option></select>
          <button type="button" class="btn-icon r-env-btn" style="color:#ef4444" title="删除">✖</button>
        \`;
        div.querySelector('.r-env-btn').addEventListener('click', () => div.remove());
        document.getElementById('envList').appendChild(div);
      }

      document.querySelectorAll('.accordion-header').forEach(h => h.addEventListener('click', function () {
        const target = document.getElementById(this.dataset.target);
        const isActive = target.classList.contains('active');
        document.querySelectorAll('.accordion-content').forEach(c => c.classList.remove('active'));
        document.querySelectorAll('.accordion-header .arrow').forEach(a => a.textContent = '▼');
        if (!isActive) { target.classList.add('active'); this.querySelector('.arrow').textContent = '▲'; }
      }));

      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
      }

      function updateMonitorBanner(lines) {
        const bar = document.getElementById('cfDomainMonitor');
        if (lines && lines.length > 0) {
          bar.innerHTML = lines.map(escapeHtml).join('<br>');
          bar.classList.add('active');
        } else {
          bar.innerHTML = '';
          bar.classList.remove('active');
        }
      }

      async function runDeploy(type) {
        const accountId = document.getElementById('accountId').value.trim();
        const apiToken = document.getElementById('apiToken').value.trim();
        const name = document.getElementById('projectName').value.trim();
        const src = document.getElementById(type === 'worker' ? 'workerCodeUrl' : 'pagesZipUrl').value.trim();
        const customDomain = type === 'worker' ? document.getElementById('workerCustomDomain').value.trim() : '';
        const enableCfDomain = type === 'worker' ? document.getElementById('workerEnableCfDomain').checked : false;
        if (!accountId || !apiToken || !name) return alert('请填写必填项');

        let kvs = [];
        if (document.getElementById('enableKv').checked) {
          document.querySelectorAll('#kvList > div').forEach(row => {
            const binding = row.querySelector('.kv-binding').value.trim();
            const repo = row.querySelector('.kv-repo').value.trim();
            const action = row.querySelector('.kv-action').value;
            if (repo || binding) kvs.push({ binding, name: repo, action });
          });
        }
        const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

        let envs = [];
        if (document.getElementById('enableEnv').checked) {
          document.querySelectorAll('#envList > div').forEach(row => {
            const envName = row.querySelector('.env-name').value.trim();
            const envValue = row.querySelector('.env-value').value.trim();
            const envAction = row.querySelector('.env-action').value;
            if (envName) envs.push({ name: envName, value: envValue, action: envAction });
          });
        }

        updateMonitorBanner([]);
        const output = document.getElementById('logOutput');
        output.value = '部署中...\\n'; output.scrollTop = output.scrollHeight;

        const payload = type === 'worker'
          ? {
              accountId, apiToken,
              kvBinding: firstKv.binding, kvName: firstKv.name, kvAction: firstKv.action, kvs,
              workerName: name, codeUrl: src, envs, customDomain, cfDomain: enableCfDomain, triggerSource: '单次部署'
            }
          : {
              accountId, apiToken,
              kvBinding: firstKv.binding, kvName: firstKv.name, kvAction: firstKv.action, kvs,
              projectName: name, zipUrl: src, envs, triggerSource: '单次部署'
            };

        const res = await fetch(type === 'worker' ? '/api/deploy-worker' : '/api/deploy-pages', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
        });
        const data = await res.json();
        output.value = (data.logs || []).join('\\n'); output.scrollTop = output.scrollHeight;

        const monitorLines = [];
        if (data.success) {
          if (type === 'worker' && enableCfDomain && data.cfDomain) {
            monitorLines.push('🌐 CF域名已开启（Production 开启 / Preview 关闭）：' + data.cfDomain);
          } else if (type === 'pages' && data.cfDomain) {
            monitorLines.push('🌐 Pages 域名：' + data.cfDomain);
          }
          if (Array.isArray(data.customDomains) && data.customDomains.length > 0) {
            monitorLines.push('🔗 已绑定自定义域名：' + data.customDomains.join(', '));
          }
        }
        updateMonitorBanner(monitorLines);
      }
      document.getElementById('btnDeployWorker').addEventListener('click', () => runDeploy('worker'));
      document.getElementById('btnDeployPages').addEventListener('click', () => runDeploy('pages'));
    })();
  </script>
</body></html>`;
}

// ==================== 常用部署页面（含服务器标签用量显示与点击展开用量详情） ====================
function getDashboardPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>常用部署</title><style>${GLOBAL_STYLE}
    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; gap: 10px; flex-wrap: wrap; }
    .account-header:hover { background: #f1f2f6; }
    .account-header-main { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; flex: 1; min-width: 180px; }
    .account-name { font-size: 14px; font-weight: 600; color: #1e293b; }
    .account-desc-tag { font-size: 11px; color: #475569; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-domain-tag { font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-cf-tag { font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 500; }
    .account-cf-tag.on { color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; }
    .account-cf-tag.off { color: #64748b; background: #f1f5f9; }

    .usage-pill-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
      background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe;
      cursor: pointer; transition: 0.2s; user-select: none; flex-shrink: 0;
    }
    .usage-pill-btn:hover { background: #dbeafe; border-color: #93c5fd; }
    .usage-pill-btn.warn { background: #fffbeb; color: #b45309; border-color: #fde68a; }
    .usage-pill-btn.danger { background: #fef2f2; color: #dc2626; border-color: #fecaca; }
    .usage-pill-btn.muted { background: #f8fafc; color: #64748b; border-color: #e2e8f0; }

    .usage-detail-panel {
      display: none; width: 100%; background: #f8fafc; border-top: 1px dashed #cbd5e1;
      padding: 12px 16px; font-size: 12px; color: #334155;
    }
    .usage-detail-panel.active { display: block; }
    .usage-bar-track {
      width: 100%; height: 14px; background: #e2e8f0; border-radius: 999px;
      overflow: hidden; display: flex; position: relative; margin-bottom: 10px;
    }
    .usage-bar-w { height: 100%; background: #10b981; transition: width 0.4s; }
    .usage-bar-p { height: 100%; background: #3b82f6; transition: width 0.4s; }
    .usage-stats-grid {
      display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; text-align: center; margin-bottom: 10px;
    }
    .usage-stat-box { background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 4px; }
    .usage-stat-lbl { font-size: 10px; color: #64748b; }
    .usage-stat-val { font-size: 13px; font-weight: 700; color: #0f172a; margin-top: 2px; font-family: monospace; }
    .usage-proj-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 6px; max-height: 170px; overflow-y: auto; }
    .usage-proj-item { display: flex; justify-content: space-between; align-items: center; background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 5px 8px; font-size: 11px; }

    .project-list { display: none; padding: 12px; border-top: 1px solid var(--border); }
    .project-list.active { display: block; }

    .project-columns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 12px; }
    .project-column { background: #fff; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; min-width: 0; }
    .column-header { background: #f8fafc; padding: 10px 10px; font-size: 12.5px; font-weight: 600; cursor: pointer; display: flex; align-items: center; border-bottom: 1px solid var(--border); color: #1e293b; }
    .column-content { padding: 6px 10px 10px 10px; }

    .dash-grp-block { border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fafbfc; overflow: hidden; }
    .dash-grp-block:last-child { margin-bottom: 0; }
    .dash-grp-header { display: flex; justify-content: space-between; align-items: center; padding: 7px 8px; background: #f1f5f9; cursor: pointer; font-size: 12px; font-weight: 600; color: #334155; user-select: none; }
    .dash-grp-header:hover { background: #e2e8f0; }
    .dash-grp-body { display: none; padding: 6px 8px; background: #fff; border-top: 1px solid #e2e8f0; }
    .dash-grp-body.active { display: block; }
    .dash-grp-sublabel { font-size: 10px; color: #94a3b8; margin: 4px 0 2px; font-weight: 600; }

    .project-item { padding: 6px 0; border-bottom: 1px solid #f1f2f6; }
    .project-item:last-child { border-bottom: none; }
    .project-title { display: flex; align-items: center; cursor: pointer; font-size: 12.5px; color: #334155; }
    .project-details { display: none; margin-top: 4px; padding-left: 20px; font-size: 11px; color: #94a3b8; line-height: 1.5; word-break: break-all; }
    .project-details.active { display: block; }

    .temp-deploy-block { background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 6px; padding: 10px; display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 8px; align-items: center; }
    .temp-cb-wrap { font-size: 13px; font-weight: 500; color: #475569; display: flex; align-items: center; }

    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }

    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 15px; }
    @media (max-width: 780px) {
      .project-columns { grid-template-columns: 1fr; gap: 8px; }
      .temp-deploy-block { grid-template-columns: 1fr 1fr; }
      .usage-stats-grid { grid-template-columns: repeat(2, 1fr); }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      <h2>📋 常用部署清单</h2>
      <div id="accountList"></div>
      <button id="btnDeploySelected" class="btn-primary deploy-btn">一键部署所选项目</button>
      <div style="margin-top: 15px;">
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="监视窗口与日志将在此输出..."></textarea>
      </div>
      <div class="nav-links">
        <a href="/accounts">⚙️ 账户设置</a>
        <a href="/records">📜 部署记录</a>
        <a href="/">🏠 返回主页</a>
        <a href="/logout" class="danger-link">🚪 退出登录</a>
      </div>
    </div>
  </div>
  <script>
    let allAccounts = [];
    let allWorkerProjects = [];
    let allPageProjects = [];
    let allProjectGroups = [];
    const usageCache = {};

    async function loadAccounts() {
      const res = await fetch('/api/accounts');
      const data = await res.json();
      if (data.success) {
        allAccounts = data.accounts || [];
        allWorkerProjects = data.workerProjects || [];
        allPageProjects = data.pageProjects || [];
        allProjectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
        renderAccounts();
        loadAllUsagesAsync();
      }
    }

    async function loadAllUsagesAsync() {
      const visibleAccounts = allAccounts.filter(a => a && a.show !== false);
      if (visibleAccounts.length === 0) return;
      try {
        const res = await fetch('/api/usage');
        const data = await res.json();
        if (data.success && Array.isArray(data.usage)) {
          data.usage.forEach(u => {
            if (u && u.identifier) usageCache[u.identifier] = u;
          });
          visibleAccounts.forEach((_, idx) => {
            const accIdx = allAccounts.indexOf(visibleAccounts[idx]);
            if (accIdx >= 0) updateAccountUsageUi(accIdx);
          });
        }
      } catch (e) {
        console.error('用量加载失败:', e);
      }
    }

    function formatUsageBadgeText(u) {
      if (!u) return '用量: 查询中...';
      if (!u.ok || u.totalCount === null || u.totalCount === undefined) {
        return '用量: ' + (u.error || '不可用');
      }
      const quota = u.quota || 100000;
      const pct = Math.min((u.totalCount / quota) * 100, 100).toFixed(1);
      return '用量: ' + Number(u.totalCount).toLocaleString() + ' / ' + Number(quota).toLocaleString() + ' (' + pct + '%)';
    }

    function renderUsageDetailHtml(u) {
      if (!u) {
        return '<div style="color:#64748b;">正在查询今日用量数据...</div>';
      }
      if (!u.ok || u.totalCount === null || u.totalCount === undefined) {
        return '<div style="color:#dc2626;">⚠️ ' + escapeHtml(u.error || '未能获取用量明细，请检查“查询使用”的 Token 及 Account Analytics: Read 权限') + '</div>';
      }
      const quota = u.quota || 100000;
      const wCnt = u.workerCount || 0;
      const pCnt = u.pagesCount || 0;
      const tot = u.totalCount || 0;
      const wPct = tot === 0 ? 0 : Math.min((wCnt / quota) * 100, 100);
      const pPct = tot === 0 ? 0 : Math.min((pCnt / quota) * 100, 100);
      const totPct = Math.min((tot / quota) * 100, 100).toFixed(1);

      const wItems = (u.workersDetails || []).map(item =>
        '<div class="usage-proj-item"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="原始: ' + escapeHtml(item.rawName) + '">🟢 ' + escapeHtml(item.name) + '</span><b style="color:#047857;font-family:monospace;margin-left:6px;">' + Number(item.count).toLocaleString() + '</b></div>'
      ).join('');
      const pItems = (u.pagesDetails || []).map(item =>
        '<div class="usage-proj-item"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="原始: ' + escapeHtml(item.rawName) + '">🔵 ' + escapeHtml(item.name) + '</span><b style="color:#1d4ed8;font-family:monospace;margin-left:6px;">' + Number(item.count).toLocaleString() + '</b></div>'
      ).join('');

      const listSection = (wItems || pItems)
        ? '<div style="font-size:11px;font-weight:600;color:#475569;margin-bottom:6px;">📊 今日项目请求明细 (UTC 当日累计 · 已占 ' + totPct + '%)</div><div class="usage-proj-list">' + wItems + pItems + '</div>'
        : '<div style="font-size:11px;color:#64748b;text-align:center;padding:6px 0;">' + (tot > 0 ? '今日有总量但暂无法获取分项目明细（可能受 Token 权限限制）' : '今日暂无请求流量') + '</div>';

      return '<div class="usage-bar-track">' +
        '<div class="usage-bar-w" style="width:' + wPct + '%" title="Workers: ' + wCnt + '"></div>' +
        '<div class="usage-bar-p" style="width:' + pPct + '%" title="Pages: ' + pCnt + '"></div>' +
      '</div>' +
      '<div class="usage-stats-grid">' +
        '<div class="usage-stat-box"><div class="usage-stat-lbl">Workers</div><div class="usage-stat-val" style="color:#047857;">' + Number(wCnt).toLocaleString() + '</div></div>' +
        '<div class="usage-stat-box"><div class="usage-stat-lbl">Pages</div><div class="usage-stat-val" style="color:#1d4ed8;">' + Number(pCnt).toLocaleString() + '</div></div>' +
        '<div class="usage-stat-box"><div class="usage-stat-lbl">今日合计</div><div class="usage-stat-val">' + Number(tot).toLocaleString() + '</div></div>' +
        '<div class="usage-stat-box"><div class="usage-stat-lbl">日配额</div><div class="usage-stat-val" style="color:#b45309;">' + Number(quota).toLocaleString() + '</div></div>' +
      '</div>' +
      listSection;
    }

    function updateAccountUsageUi(accIdx) {
      const acc = allAccounts[accIdx];
      if (!acc) return;
      const u = usageCache[acc.identifier];
      const pill = document.querySelector('.usage-pill-btn[data-acc-index="' + accIdx + '"]');
      const panel = document.querySelector('.usage-detail-panel[data-acc-index="' + accIdx + '"]');
      if (pill) {
        const isExpanded = panel && panel.classList.contains('active');
        pill.textContent = formatUsageBadgeText(u) + (isExpanded ? ' ▲' : ' ▼');
        pill.classList.remove('warn', 'danger', 'muted');
        if (!u || !u.ok || u.totalCount === null) {
          pill.classList.add('muted');
        } else {
          const pct = (u.totalCount / (u.quota || 100000)) * 100;
          if (pct >= 85) pill.classList.add('danger');
          else if (pct >= 60) pill.classList.add('warn');
        }
      }
      if (panel) {
        panel.innerHTML = renderUsageDetailHtml(u);
      }
    }

    function escapeHtml(text) { const div = document.createElement('div'); div.textContent = text || ''; return div.innerHTML; }

    function extractProjectKvs(proj) {
      if (Array.isArray(proj.kvs) && proj.kvs.length > 0) {
        return proj.kvs.filter(k => k && (k.name || k.binding)).map(k => ({
          binding: String(k.binding || '').trim(),
          name: String(k.name || '').trim(),
          action: k.action === 'clear' ? 'clear' : 'keep'
        }));
      }
      if ((proj.kvName && proj.kvName.trim()) || (proj.kvBinding && proj.kvBinding.trim())) {
        return [{
          binding: String(proj.kvBinding || '').trim(),
          name: String(proj.kvName || '').trim(),
          action: proj.kvAction === 'clear' ? 'clear' : 'keep'
        }];
      }
      return [];
    }

    function getActiveTokenForAccount(acc) {
      if (!acc) return '';
      if (acc.deployTokenId === '__other__') {
        return String(acc.deployCustomToken || '').trim();
      }
      if (acc.deployTokenId && Array.isArray(acc.apiTokens)) {
        const found = acc.apiTokens.find(t => t.id === acc.deployTokenId);
        if (found && found.value) return found.value;
      }
      if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
        const act = acc.apiTokens.find(t => t.active) || acc.apiTokens[0];
        if (act && act.value) return act.value;
      }
      return acc.token || '';
    }

    function getUsedDomainsForAccount(acc) {
      if (!acc) return [];
      const allDomObjs = Array.isArray(acc.customDomains) ? acc.customDomains : [];
      const visibleSet = new Set(allDomObjs.filter(d => d && d.show === true && d.domain).map(d => d.domain.trim().toLowerCase()));
      const selected = Array.isArray(acc.selectedDomains) ? acc.selectedDomains : [];
      const used = selected
        .map(s => String(s || '').trim().toLowerCase())
        .filter(d => d && visibleSet.has(d));
      if (used.length > 0) return Array.from(new Set(used));
      if (acc.domain) {
        return Array.from(new Set(String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean)));
      }
      return [];
    }

    function computeFullDomainsForProject(proj, account) {
      const sub = String(proj.subdomain || '').trim().replace(/^\\.+|\\.+$/g, '').toLowerCase();
      if (!sub) return [];
      const usedDomains = getUsedDomainsForAccount(account);
      const list = [];
      usedDomains.forEach(root => {
        const full = root.startsWith(sub + '.') ? root : (sub + '.' + root);
        if (!list.includes(full)) list.push(full);
      });
      return list;
    }

    function getGroupAttachedProjects(account, type) {
      if (type === 'worker') {
        const ids = Array.isArray(account.attachedWorkers) ? account.attachedWorkers : [];
        return ids.map(id => allWorkerProjects.find(w => w.id === id)).filter(w => w && w.show !== false);
      } else {
        const ids = Array.isArray(account.attachedPages) ? account.attachedPages : [];
        return ids.map(id => allPageProjects.find(p => p.id === id)).filter(p => p && p.show !== false);
      }
    }

    function getEligibleGroupsForAccount(account) {
      const attW = new Set(Array.isArray(account.attachedWorkers) ? account.attachedWorkers : []);
      const attP = new Set(Array.isArray(account.attachedPages) ? account.attachedPages : []);

      return (allProjectGroups || []).map(grp => {
        const wIds = Array.isArray(grp.workerIds) ? grp.workerIds : [];
        const pIds = Array.isArray(grp.pageIds) ? grp.pageIds : [];
        const workers = wIds.map(id => allWorkerProjects.find(w => w.id === id)).filter(w => w && w.show !== false);
        const pages = pIds.map(id => allPageProjects.find(p => p.id === id)).filter(p => p && p.show !== false);

        if (workers.length === 0 && pages.length === 0) return null;

        const allWorkersAttached = workers.every(w => attW.has(w.id));
        const allPagesAttached = pages.every(p => attP.has(p.id));
        if (!allWorkersAttached || !allPagesAttached) return null;

        return {
          id: grp.id,
          name: grp.name || '未命名分组',
          workers,
          pages
        };
      }).filter(Boolean);
    }

    function renderAccounts() {
      const container = document.getElementById('accountList');
      container.innerHTML = '';
      let visibleCount = 0;

      allAccounts.forEach((account, accIndex) => {
        if (account.show === false) return;
        visibleCount++;
        const eligibleGroups = getEligibleGroupsForAccount(account);
        const activeWorkers = getGroupAttachedProjects(account, 'worker');
        const activePages = getGroupAttachedProjects(account, 'page');
        const usedDomains = getUsedDomainsForAccount(account);
        const descBadge = account.description ? '<span class="account-desc-tag">' + escapeHtml(account.description) + '</span>' : '';
        const domainBadge = usedDomains.length > 0 ? '<span class="account-domain-tag">使用域名: ' + escapeHtml(usedDomains.join(', ')) + '</span>' : '';
        const cfBadge = account.cfDomain === true
          ? '<span class="account-cf-tag on">CF域名: 开启(Prod开/Prev关)</span>'
          : '<span class="account-cf-tag off">CF域名: 关闭</span>';

        const cachedUsage = usageCache[account.identifier];

        const accDiv = document.createElement('div');
        accDiv.className = 'account-item';
        accDiv.innerHTML =
          '<div class="account-header" data-acc-index="' + accIndex + '">' +
            '<div class="account-header-main"><input type="checkbox" class="account-checkbox" data-acc-index="' + accIndex + '"><span class="account-name">' + escapeHtml(account.identifier) + '</span>' + descBadge + domainBadge + cfBadge + '</div>' +
            '<div style="display:flex; align-items:center; gap:8px;">' +
              '<span class="usage-pill-btn ' + (!cachedUsage ? 'muted' : '') + '" data-acc-index="' + accIndex + '" title="点击展开/收起用量详情">' + formatUsageBadgeText(cachedUsage) + ' ▼</span>' +
              '<span class="arrow" style="color:#94a3b8; font-size:12px;">▼</span>' +
            '</div>' +
          '</div>' +
          '<div class="usage-detail-panel" data-acc-index="' + accIndex + '">' + renderUsageDetailHtml(cachedUsage) + '</div>' +
          '<div class="project-list">' +
            '<div class="project-columns">' +
              '<div class="project-column">' +
                '<div class="column-header" data-acc-index="' + accIndex + '" data-group="pgroup"><input type="checkbox" class="group-col-checkbox" data-acc-index="' + accIndex + '" data-group="pgroup"> 📦 项目分组</div>' +
                '<div class="column-content">' + renderDashboardProjectGroups(eligibleGroups, accIndex, account) + '</div>' +
              '</div>' +
              '<div class="project-column">' +
                '<div class="column-header" data-acc-index="' + accIndex + '" data-group="worker"><input type="checkbox" class="group-col-checkbox" data-acc-index="' + accIndex + '" data-group="worker"> 🚀 Workers</div>' +
                '<div class="column-content">' + renderProjects(activeWorkers, 'worker', accIndex, account) + '</div>' +
              '</div>' +
              '<div class="project-column">' +
                '<div class="column-header" data-acc-index="' + accIndex + '" data-group="page"><input type="checkbox" class="group-col-checkbox" data-acc-index="' + accIndex + '" data-group="page"> 📄 Pages</div>' +
                '<div class="column-content">' + renderProjects(activePages, 'page', accIndex, account) + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="temp-deploy-block">' +
              '<label class="temp-cb-wrap"><input type="checkbox" class="temp-checkbox" data-acc-index="' + accIndex + '"> 临时部署</label>' +
              '<select class="temp-type" data-acc-index="' + accIndex + '"><option value="worker">Worker</option><option value="page">Pages</option></select>' +
              '<input type="text" class="temp-name" data-acc-index="' + accIndex + '" placeholder="项目名称">' +
              '<input type="text" class="temp-kv-binding" data-acc-index="' + accIndex + '" placeholder="KV变量">' +
              '<input type="text" class="temp-kv" data-acc-index="' + accIndex + '" placeholder="KV仓库">' +
              '<select class="temp-kv-action" data-acc-index="' + accIndex + '" disabled><option value="keep">保留</option><option value="clear">清空</option></select>' +
              '<input type="text" class="temp-source" data-acc-index="' + accIndex + '" placeholder="源地址(可选)">' +
              '<div class="temp-env-wrap" style="grid-column: 1 / -1; margin-top: 5px; border-top: 1px dashed #e2e8f0; padding-top: 8px;">' +
                '<label class="temp-cb-wrap" style="margin-bottom:6px; cursor:pointer;"><input type="checkbox" class="temp-env-cb" data-acc-index="' + accIndex + '"> 为本组选中项目附加组 ENV</label>' +
                '<div class="temp-env-list" data-acc-index="' + accIndex + '" style="display:none; flex-direction:column; gap:6px;"></div>' +
                '<button class="add-env-btn" data-acc-index="' + accIndex + '" style="display:none; background:#e2e8f0; color:#475569; padding:4px 8px; font-size:12px; border-radius:4px; border:none; cursor:pointer; margin-top:6px;">➕ 增加变量</button>' +
              '</div>' +
            '</div>' +
          '</div>';
        container.appendChild(accDiv);
      });

      if (visibleCount === 0) { container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:20px 0;">暂无显示的账户，请前往设置添加。</p>'; return; }

      document.querySelectorAll('.usage-pill-btn').forEach(pill => {
        pill.addEventListener('click', async function (e) {
          e.stopPropagation();
          const accIdx = parseInt(this.dataset.accIndex);
          const acc = allAccounts[accIdx];
          const panel = document.querySelector('.usage-detail-panel[data-acc-index="' + accIdx + '"]');
          if (!panel || !acc) return;
          const nextOpen = !panel.classList.contains('active');
          panel.classList.toggle('active', nextOpen);
          updateAccountUsageUi(accIdx);

          if (nextOpen && !usageCache[acc.identifier]) {
            try {
              const res = await fetch('/api/usage?identifier=' + encodeURIComponent(acc.identifier));
              const data = await res.json();
              if (data.success && Array.isArray(data.usage) && data.usage[0]) {
                usageCache[acc.identifier] = data.usage[0];
                updateAccountUsageUi(accIdx);
              }
            } catch {}
          }
        });
      });

      document.querySelectorAll('.account-header').forEach(h => h.addEventListener('click', function (e) {
        if (e.target.tagName === 'INPUT' || e.target.closest('.usage-pill-btn')) return;
        const accIdx = this.dataset.accIndex;
        const list = document.querySelector('.account-item:nth-child(' + (parseInt(accIdx) + 1) + ') .project-list') || this.parentElement.querySelector('.project-list');
        if (!list) return;
        list.classList.toggle('active');
        this.querySelector('.arrow').textContent = list.classList.contains('active') ? '▲' : '▼';
      }));

      document.querySelectorAll('.dash-grp-header').forEach(h => {
        h.addEventListener('click', function (e) {
          if (e.target.tagName === 'INPUT') return;
          const body = this.nextElementSibling;
          const next = !body.classList.contains('active');
          body.classList.toggle('active', next);
          const ar = this.querySelector('.dgrp-arrow');
          if (ar) ar.textContent = next ? '▲' : '▼';
        });
      });

      document.querySelectorAll('.dash-grp-cb').forEach(cb => {
        cb.addEventListener('change', function (e) {
          e.stopPropagation();
          const accIdx = this.dataset.accIndex;
          const grpId = this.dataset.grpId;
          const body = this.closest('.dash-grp-block').querySelector('.dash-grp-body');
          if (this.checked && body) {
            body.classList.add('active');
            const ar = this.closest('.dash-grp-header').querySelector('.dgrp-arrow');
            if (ar) ar.textContent = '▲';
          }
          document.querySelectorAll('.dash-grp-item-cb[data-acc-index="' + accIdx + '"][data-grp-id="' + grpId + '"]').forEach(itemCb => {
            itemCb.checked = this.checked;
          });
          checkAccountSync(accIdx);
        });
      });

      document.querySelectorAll('.dash-grp-item-cb').forEach(itemCb => {
        itemCb.addEventListener('change', function () {
          const accIdx = this.dataset.accIndex;
          const grpId = this.dataset.grpId;
          const allItems = document.querySelectorAll('.dash-grp-item-cb[data-acc-index="' + accIdx + '"][data-grp-id="' + grpId + '"]');
          const checkedItems = document.querySelectorAll('.dash-grp-item-cb[data-acc-index="' + accIdx + '"][data-grp-id="' + grpId + '"]:checked');
          const grpCb = document.querySelector('.dash-grp-cb[data-acc-index="' + accIdx + '"][data-grp-id="' + grpId + '"]');
          if (grpCb) grpCb.checked = (allItems.length > 0 && allItems.length === checkedItems.length);
          checkAccountSync(accIdx);
        });
      });

      document.querySelectorAll('.project-title').forEach(t => t.addEventListener('click', function (e) {
        if (e.target.tagName === 'INPUT') return;
        this.nextElementSibling.classList.toggle('active');
      }));

      function addDashboardEnvRow(listNode, name = '', val = '', action = 'keep') {
        const div = document.createElement('div');
        div.style.cssText = 'display:flex; gap:6px; align-items:center;';
        div.innerHTML = '<input type="text" class="e-name" placeholder="变量名(如API_KEY)" value="' + escapeHtml(name) + '" style="flex:2; font-size:12px; padding:6px;">' +
                        '<input type="text" class="e-val" placeholder="变量值" value="' + escapeHtml(val) + '" style="flex:3; font-size:12px; padding:6px;">' +
                        '<select class="e-act" style="flex:1; font-size:12px; padding:6px;">' +
                          '<option value="keep" ' + (action === 'keep' ? 'selected' : '') + '>同名保留原值</option>' +
                          '<option value="replace" ' + (action === 'replace' ? 'selected' : '') + '>同名使用新值</option>' +
                        '</select>' +
                        '<span class="r-env" style="color:#ef4444; cursor:pointer; font-size:14px; padding:4px;" title="删除">✖</span>';
        div.querySelector('.r-env').addEventListener('click', () => div.remove());
        listNode.appendChild(div);
      }

      document.querySelectorAll('.temp-env-cb').forEach(cb => cb.addEventListener('change', function () {
        const idx = parseInt(this.dataset.accIndex);
        const list = document.querySelector('.temp-env-list[data-acc-index="' + idx + '"]');
        const btn = document.querySelector('.add-env-btn[data-acc-index="' + idx + '"]');
        list.style.display = this.checked ? 'flex' : 'none';
        btn.style.display = this.checked ? 'inline-block' : 'none';

        if (this.checked && list.children.length === 0) {
          const account = allAccounts[idx];
          if (account.envs && account.envs.length > 0) {
            account.envs.forEach(env => addDashboardEnvRow(list, env.name, env.value, env.action));
          } else {
            addDashboardEnvRow(list);
          }
        }
      }));

      document.querySelectorAll('.add-env-btn').forEach(btn => btn.addEventListener('click', function (e) {
        e.preventDefault();
        const list = document.querySelector('.temp-env-list[data-acc-index="' + this.dataset.accIndex + '"]');
        addDashboardEnvRow(list);
      }));

      document.querySelectorAll('.temp-kv').forEach(input => input.addEventListener('input', function () {
        const sel = document.querySelector('.temp-kv-action[data-acc-index="' + this.dataset.accIndex + '"]');
        if (sel) sel.disabled = !this.value.trim();
      }));

      document.querySelectorAll('.account-checkbox').forEach(cb => cb.addEventListener('change', function () {
        const idx = this.dataset.accIndex;
        document.querySelectorAll(
          '.normal-checkbox[data-acc-index="' + idx + '"], .group-col-checkbox[data-acc-index="' + idx + '"], .dash-grp-cb[data-acc-index="' + idx + '"], .dash-grp-item-cb[data-acc-index="' + idx + '"]'
        ).forEach(c => c.checked = this.checked);
      }));

      document.querySelectorAll('.column-header').forEach(header => header.addEventListener('click', function (e) {
        const cb = this.querySelector('.group-col-checkbox');
        if (e.target.tagName !== 'INPUT') cb.checked = !cb.checked;
        const idx = this.dataset.accIndex;
        const grp = this.dataset.group;
        if (grp === 'pgroup') {
          document.querySelectorAll('.dash-grp-cb[data-acc-index="' + idx + '"], .dash-grp-item-cb[data-acc-index="' + idx + '"]').forEach(c => c.checked = cb.checked);
        } else {
          document.querySelectorAll('.normal-checkbox[data-acc-index="' + idx + '"][data-type="' + grp + '"]').forEach(c => c.checked = cb.checked);
        }
        checkAccountSync(idx);
      }));

      document.querySelectorAll('.normal-checkbox').forEach(cb => cb.addEventListener('change', function () {
        checkColumnSync(this.dataset.accIndex, this.dataset.type);
        checkAccountSync(this.dataset.accIndex);
      }));

      function checkColumnSync(idx, type) {
        const all = document.querySelectorAll('.normal-checkbox[data-acc-index="' + idx + '"][data-type="' + type + '"]');
        const checked = document.querySelectorAll('.normal-checkbox[data-acc-index="' + idx + '"][data-type="' + type + '"]:checked');
        const gcb = document.querySelector('.group-col-checkbox[data-acc-index="' + idx + '"][data-group="' + type + '"]');
        if (gcb) gcb.checked = (all.length > 0 && all.length === checked.length);
      }

      function checkAccountSync(idx) {
        const all = document.querySelectorAll('.normal-checkbox[data-acc-index="' + idx + '"], .dash-grp-item-cb[data-acc-index="' + idx + '"]');
        const checked = document.querySelectorAll('.normal-checkbox[data-acc-index="' + idx + '"]:checked, .dash-grp-item-cb[data-acc-index="' + idx + '"]:checked');
        const accCb = document.querySelector('.account-checkbox[data-acc-index="' + idx + '"]');
        if (accCb) accCb.checked = (all.length > 0 && all.length === checked.length);
      }
    }

    function renderDashboardProjectGroups(groups, accIndex, account) {
      if (!groups || groups.length === 0) {
        return '<div style="padding:10px 0; color:#cbd5e1; text-align:center; font-size:12px;">无可用完整分组</div>';
      }
      return groups.map(grp => {
        let itemsHtml = '';
        if (grp.workers.length > 0) {
          itemsHtml += '<div class="dash-grp-sublabel">🚀 Workers</div>';
          itemsHtml += grp.workers.map(w =>
            '<label class="project-item" style="display:flex; align-items:center; cursor:pointer; font-size:12px; color:#334155;">' +
              '<input type="checkbox" class="dash-grp-item-cb" data-acc-index="' + accIndex + '" data-grp-id="' + escapeHtml(grp.id) + '" data-type="worker" data-proj-id="' + escapeHtml(w.id) + '">' +
              '<span>' + escapeHtml(w.name) + '</span>' +
            '</label>'
          ).join('');
        }
        if (grp.pages.length > 0) {
          itemsHtml += '<div class="dash-grp-sublabel">📄 Pages</div>';
          itemsHtml += grp.pages.map(p =>
            '<label class="project-item" style="display:flex; align-items:center; cursor:pointer; font-size:12px; color:#334155;">' +
              '<input type="checkbox" class="dash-grp-item-cb" data-acc-index="' + accIndex + '" data-grp-id="' + escapeHtml(grp.id) + '" data-type="page" data-proj-id="' + escapeHtml(p.id) + '">' +
              '<span>' + escapeHtml(p.name) + '</span>' +
            '</label>'
          ).join('');
        }
        return '<div class="dash-grp-block">' +
          '<div class="dash-grp-header">' +
            '<span style="display:flex; align-items:center; gap:4px; min-width:0;">' +
              '<input type="checkbox" class="dash-grp-cb" data-acc-index="' + accIndex + '" data-grp-id="' + escapeHtml(grp.id) + '">' +
              '<span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(grp.name) + '</span>' +
            '</span>' +
            '<span class="dgrp-arrow" style="color:#94a3b8; font-size:10px; flex-shrink:0;">▼</span>' +
          '</div>' +
          '<div class="dash-grp-body">' + itemsHtml + '</div>' +
        '</div>';
      }).join('');
    }

    function renderProjects(projects, type, accIndex, account) {
      if (!projects || projects.length === 0) return '<div style="padding:10px 0; color:#cbd5e1; text-align:center; font-size:12px;">未附加项目</div>';
      return projects.map(proj => {
        const kvList = extractProjectKvs(proj);
        const kvDisp = kvList.length > 0
          ? kvList.map(k => (k.binding || '(原KV变量)') + ' -> ' + (k.name || '(未填仓库)') + ' (' + (k.action === 'clear' ? '清空' : '保留') + ')').join(' ; ')
          : '(留空/保留原有关系)';

        const fullDomains = computeFullDomainsForProject(proj, account);
        let domainInfo = '';
        if (fullDomains.length > 0) {
          domainInfo = '<div>自定义域: <span style="color:#10b981;">' + escapeHtml(fullDomains.join(', ')) + '</span></div>';
        } else if (proj.subdomain && proj.subdomain.trim()) {
          domainInfo = '<div>自定义域: <span style="color:#f59e0b;">子域 ' + escapeHtml(proj.subdomain.trim()) + ' (未设“使用”域名)</span></div>';
        }

        const projEnvCount = Array.isArray(proj.envs) ? proj.envs.filter(e => e.name).length : 0;
        const envInfo = projEnvCount > 0 ? '<div>独立ENV: ' + projEnvCount + ' 项</div>' : '';

        return '<div class="project-item">' +
          '<div class="project-title"><input type="checkbox" class="project-checkbox normal-checkbox" data-acc-index="' + accIndex + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '">' +
          '<span class="name">' + escapeHtml(proj.name) + '</span></div>' +
          '<div class="project-details"><div>KV: ' + escapeHtml(kvDisp) + '</div>' + domainInfo + envInfo + '<div>源: ' + escapeHtml(proj.codeUrl || '默认') + '</div></div></div>';
      }).join('');
    }

    function mergeEnvs(groupEnvs, projectEnvs) {
      const map = new Map();
      (groupEnvs || []).forEach(e => {
        if (e && e.name) map.set(e.name, { name: e.name, value: e.value, action: e.action || 'keep' });
      });
      (projectEnvs || []).forEach(e => {
        if (e && e.name) map.set(e.name, { name: e.name, value: e.value, action: e.action || 'keep' });
      });
      return Array.from(map.values());
    }

    document.getElementById('btnDeploySelected').addEventListener('click', async function () {
      const btn = this, output = document.getElementById('logOutput'), cfBox = document.getElementById('cfMonitorBox');
      const selected = [];
      const seenKeys = new Set();

      document.querySelectorAll('.normal-checkbox:checked, .dash-grp-item-cb:checked, .temp-checkbox:checked').forEach(cb => {
        const accIndex = parseInt(cb.dataset.accIndex), account = allAccounts[accIndex];
        if (!account) return;
        if (cb.classList.contains('temp-checkbox')) {
          const type = document.querySelector('.temp-type[data-acc-index="' + accIndex + '"]').value;
          const name = document.querySelector('.temp-name[data-acc-index="' + accIndex + '"]').value.trim();
          const kvBinding = document.querySelector('.temp-kv-binding[data-acc-index="' + accIndex + '"]').value.trim();
          const kvName = document.querySelector('.temp-kv[data-acc-index="' + accIndex + '"]').value.trim();
          const kvAction = document.querySelector('.temp-kv-action[data-acc-index="' + accIndex + '"]').value;
          const codeUrl = document.querySelector('.temp-source[data-acc-index="' + accIndex + '"]').value.trim();
          const kvs = (kvName || kvBinding) ? [{ binding: kvBinding, name: kvName, action: kvAction }] : [];
          if (name) {
            const key = 'temp|' + accIndex + '|' + type + '|' + name;
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              selected.push({ type, account, proj: { name, kvBinding, kvName, kvAction, kvs, codeUrl: codeUrl || 'default', envs: [] } });
            }
          }
        } else {
          const type = cb.dataset.type, projId = cb.dataset.projId;
          const key = 'proj|' + accIndex + '|' + type + '|' + projId;
          if (seenKeys.has(key)) return;
          seenKeys.add(key);
          const proj = type === 'worker' ? allWorkerProjects.find(w => w.id === projId) : allPageProjects.find(p => p.id === projId);
          if (proj) selected.push({ type, account, proj });
        }
      });
      if (selected.length === 0) return alert('请先勾选需要部署的项目');

      btn.disabled = true; output.value = '开始批量部署...\\n';
      cfBox.innerHTML = ''; cfBox.classList.remove('active');
      const monitorSummaryItems = [];

      for (let i = 0; i < selected.length; i++) {
        const item = selected[i];
        output.value += '\\n[' + (i + 1) + '/' + selected.length + '] ' + item.account.identifier + ' <- ' + item.proj.name + '\\n';
        output.scrollTop = output.scrollHeight;
        try {
          const currentAccIndex = allAccounts.indexOf(item.account);
          const envCb = document.querySelector('.temp-env-cb[data-acc-index="' + currentAccIndex + '"]');
          let groupEnvs = [];
          if (envCb && envCb.checked) {
            document.querySelectorAll('.temp-env-list[data-acc-index="' + currentAccIndex + '"] > div').forEach(row => {
              const name = row.querySelector('.e-name').value.trim();
              const value = row.querySelector('.e-val').value.trim();
              const action = row.querySelector('.e-act').value;
              if (name) groupEnvs.push({ name, value, action });
            });
          }

          const finalEnvs = mergeEnvs(groupEnvs, item.proj.envs);
          const projKvs = extractProjectKvs(item.proj);
          const firstKv = projKvs[0] || { binding: '', name: '', action: 'keep' };
          const fullDomains = computeFullDomainsForProject(item.proj, item.account);
          const accCfEnabled = item.account.cfDomain === true;
          const activeToken = getActiveTokenForAccount(item.account);

          const payload = {
            type: item.type, id: item.account.accountId, token: activeToken,
            kvBinding: firstKv.binding, kv: firstKv.name, kvAction: firstKv.action, kvs: projKvs,
            name: item.proj.name, source: item.proj.codeUrl || 'default',
            envs: finalEnvs,
            customDomain: fullDomains,
            subdomain: item.proj.subdomain || '',
            cfDomain: accCfEnabled,
            serverLabel: item.account.identifier + (item.account.description ? ' - ' + item.account.description : '') + ' (' + item.account.accountId + ')',
            triggerSource: '常用部署'
          };
          const res = await fetch('/api/deploy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          const data = await res.json();
          output.value += (data.logs || []).join('\\n') + '\\n';

          if (data.success) {
            const parts = [];
            if (item.type === 'worker' && accCfEnabled && data.cfDomain) {
              parts.push('CF域名: ' + data.cfDomain);
            }
            if (Array.isArray(data.customDomains) && data.customDomains.length > 0) {
              parts.push('自定义域名: ' + data.customDomains.join(', '));
            }
            if (parts.length > 0) {
              monitorSummaryItems.push('[' + item.account.identifier + '] ' + item.proj.name + ' -> ' + parts.join(' | '));
            }
          }
        } catch (e) { output.value += '[错误] ' + e.message + '\\n'; }
        output.scrollTop = output.scrollHeight;
      }

      if (monitorSummaryItems.length > 0) {
        cfBox.innerHTML = '<b>🌐 域名状态汇总（CF域名 / 已绑定自定义域名）：</b><br>' + monitorSummaryItems.map(escapeHtml).join('<br>');
        cfBox.classList.add('active');
      }

      output.value += '\\n========== 部署结束 ==========\\n';
      btn.disabled = false;
    });

    loadAccounts();
  </script>
</body></html>`;
}

// ==================== 账户与项目配置管理页面 ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>账号与项目设置</title><style>${GLOBAL_STYLE}
    .header-actions { display: flex; gap: 10px; justify-content: flex-end; margin-bottom: 16px; flex-wrap: wrap; }
    .header-actions button { padding: 8px 16px; font-size: 13px; }
    .btn-secondary { background: #f8fafc; border: 1px solid var(--border); color: var(--text); }
    .btn-secondary:hover { background: #f1f5f9; border-color: #cbd5e1; }

    .section-box { background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 20px; }
    .section-title { font-size: 15px; font-weight: 600; color: #1e293b; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; }

    /* 独立分区容器（Worker / Pages / 项目分组各自独立成块，支持折叠手风琴） */
    .independent-zone { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 14px; background: #fff; overflow: hidden; }
    .independent-zone:last-child { margin-bottom: 0; }
    .zone-header {
      background: #f8fafc; padding: 12px 16px; cursor: pointer; user-select: none;
      display: flex; justify-content: space-between; align-items: center; gap: 10px;
      font-size: 14px; font-weight: 600; color: #1e293b; transition: background 0.2s;
    }
    .zone-header:hover { background: #f1f5f9; }
    .zone-header-left { display: flex; align-items: center; gap: 8px; }
    .zone-header-right { display: flex; align-items: center; gap: 10px; }
    .zone-body { display: none; padding: 14px 16px; border-top: 1px solid var(--border); background: #fafbfc; }
    .zone-body.active { display: block; }

    .item-row { display: flex; justify-content: space-between; align-items: center; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; background: #fff; transition: 0.2s; gap: 10px; }
    .item-row:hover { border-color: #cbd5e1; }
    .item-info { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13.5px; color: #334155; flex: 1; min-width: 0; }
    .item-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }

    .badge { font-size: 11px; padding: 2px 8px; border-radius: 99px; font-weight: 500; white-space: nowrap; }
    .badge-show { background: #dcfce7; color: #16a34a; }
    .badge-hide { background: #f1f5f9; color: #64748b; }
    .badge-desc { background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0; }
    .badge-domain { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .badge-cf-on { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .badge-cf-off { background: #f1f5f9; color: #64748b; }

    .proj-item { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; background: #fff; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; font-size: 13px; gap: 8px; }
    .proj-item:last-child { margin-bottom: 0; }
    .proj-item-meta { color: #64748b; font-size: 11.5px; margin-top: 3px; word-break: break-all; }

    .modal-body-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px; }
    .modal-full { grid-column: 1 / -1; }
    .form-group label { display: block; font-size: 12px; font-weight: 500; margin-bottom: 4px; color: var(--text-light); }

    /* 折叠手风琴样式 */
    .acc-block { border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; margin-bottom: 10px; background: #fff; }
    .acc-block-header {
      background: #f8fafc; padding: 10px 14px; font-size: 13px; font-weight: 600; color: #1e293b;
      display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none;
    }
    .acc-block-header:hover { background: #f1f5f9; }
    .acc-block-body { display: none; padding: 12px 14px; border-top: 1px solid #e2e8f0; background: #fff; }
    .acc-block-body.active { display: block; }

    .sub-acc-block { border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; margin-top: 10px; background: #fafbfc; }
    .sub-acc-header {
      padding: 8px 12px; font-size: 12.5px; font-weight: 600; color: #334155;
      display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none; background: #f1f5f9;
    }
    .sub-acc-header:hover { background: #e2e8f0; }
    .sub-acc-body { display: none; padding: 10px 12px; border-top: 1px solid #e2e8f0; background: #fff; }
    .sub-acc-body.active { display: block; }

    /* 保留：账户信息 - API Token 区 */
    .token-role-bar {
      display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px;
      padding: 10px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0;
    }
    .token-role-item label { display: block; font-size: 12px; font-weight: 600; color: #334155; margin-bottom: 4px; }
    .token-custom-wrap { margin-top: 6px; display: none; }
    .token-custom-wrap.active { display: block; }
    .token-row {
      display: grid; grid-template-columns: auto 130px 1fr auto; gap: 8px; align-items: center;
      padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fafbfc;
    }
    .token-row.is-active { border-color: #10b981; background: #ecfdf5; }
    .token-role-tags { display: flex; flex-direction: column; gap: 3px; min-width: 62px; }
    .token-status-tag { font-size: 11px; font-weight: 600; padding: 2px 6px; border-radius: 4px; text-align: center; white-space: nowrap; }
    .token-status-tag.used { background: #dcfce7; color: #16a34a; border: 1px solid #bbf7d0; }
    .token-status-tag.backup { background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0; }

    .domain-row {
      display: grid; grid-template-columns: 1fr auto auto; gap: 8px; align-items: center;
      padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fafbfc;
    }
    .domain-select-list {
      display: flex; flex-direction: column; gap: 6px; max-height: 180px; overflow-y: auto;
      border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px; background: #fafbfc;
    }
    .domain-select-item {
      display: flex; justify-content: space-between; align-items: center; padding: 6px 10px;
      border-radius: 6px; background: #fff; border: 1px solid #e2e8f0; font-size: 12.5px; cursor: pointer;
    }
    .domain-select-item.used { border-color: #10b981; background: #ecfdf5; }

    .attach-box { border: 1px solid var(--border); border-radius: 8px; padding: 10px; max-height: 200px; overflow-y: auto; background: #fafbfc; }
    .attach-item { display: flex; align-items: center; padding: 6px 4px; font-size: 13px; border-bottom: 1px dashed #e2e8f0; cursor: pointer; }
    .attach-item:last-child { border-bottom: none; }

    .backup-item { display: flex; justify-content: space-between; align-items: center; padding: 10px; border: 1px solid var(--border); border-radius: 6px; margin-bottom: 8px; background: #f8fafc; font-size: 13px; }
    .prefix-row { display: grid; grid-template-columns: auto 1fr auto auto; gap: 8px; align-items: center; padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fafbfc; }
    .prefix-row.is-default { border-color: var(--primary); background: #fff7ed; }

    @media (max-width: 820px) {
      .modal-body-grid { grid-template-columns: 1fr; }
      .token-row { grid-template-columns: 1fr; }
      .token-role-bar { grid-template-columns: 1fr; }
      .prefix-row { grid-template-columns: 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      <h2>⚙️ 账号与项目配置中心</h2>
      <div class="header-actions">
        <button id="btnPrefix" class="btn-secondary">🔗 缺省前缀设置</button>
        <button id="btnBackup" class="btn-secondary">💾 数据备份恢复</button>
        <button id="btnExport" class="btn-secondary">📥 导出JSON</button>
        <button id="btnImport" class="btn-secondary">📤 导入JSON</button>
        <input type="file" id="importFile" accept=".json" style="display:none;">
      </div>

      <!-- 服务器组管理 -->
      <div class="section-box">
        <div class="section-title">
          <span>🏢 服务器组管理</span>
          <button id="btnAddAccount" class="btn-primary" style="padding: 6px 14px; font-size: 13px;">➕ 新增服务器组</button>
        </div>
        <div id="accountList"></div>
      </div>

      <!-- 全局项目库：Worker / Pages / 项目分组 各自独立分区（折叠手风琴） -->
      <div class="section-box">
        <div class="section-title">
          <span>📦 全局项目库（Worker / Pages / 项目分组 独立分区）</span>
        </div>

        <!-- 独立分区 1：Worker -->
        <div class="independent-zone">
          <div class="zone-header" data-acc-target="zoneWorkerBody">
            <div class="zone-header-left">
              <span>🚀 全局 Workers</span>
              <span id="zoneWorkerCount" class="badge badge-desc">0</span>
            </div>
            <div class="zone-header-right">
              <button type="button" id="btnAddGlobalWorker" class="btn-primary" style="padding: 4px 10px; font-size: 12px;">➕ 新增 Worker</button>
              <span class="acc-arrow" style="color:#64748b; font-size:12px;">▼</span>
            </div>
          </div>
          <div id="zoneWorkerBody" class="zone-body active">
            <div id="globalWorkerList"></div>
          </div>
        </div>

        <!-- 独立分区 2：Pages -->
        <div class="independent-zone">
          <div class="zone-header" data-acc-target="zonePagesBody">
            <div class="zone-header-left">
              <span>📄 全局 Pages</span>
              <span id="zonePagesCount" class="badge badge-desc">0</span>
            </div>
            <div class="zone-header-right">
              <button type="button" id="btnAddGlobalPage" class="btn-primary" style="padding: 4px 10px; font-size: 12px;">➕ 新增 Pages</button>
              <span class="acc-arrow" style="color:#64748b; font-size:12px;">▼</span>
            </div>
          </div>
          <div id="zonePagesBody" class="zone-body active">
            <div id="globalPageList"></div>
          </div>
        </div>

        <!-- 独立分区 3：项目分组 -->
        <div class="independent-zone">
          <div class="zone-header" data-acc-target="zoneGroupBody">
            <div class="zone-header-left">
              <span>📦 项目分组 (Worker + Pages)</span>
              <span id="zoneGroupCount" class="badge badge-desc">0</span>
            </div>
            <div class="zone-header-right">
              <button type="button" id="btnAddProjectGroup" class="btn-primary" style="padding: 4px 10px; font-size: 12px;">➕ 新增分组</button>
              <span class="acc-arrow" style="color:#64748b; font-size:12px;">▼</span>
            </div>
          </div>
          <div id="zoneGroupBody" class="zone-body active">
            <div id="globalGroupList"></div>
          </div>
        </div>
      </div>

      <div class="nav-links">
        <a href="/dashboard">📋 常用部署</a>
        <a href="/records">📜 部署记录</a>
        <a href="/">🏠 返回主页</a>
        <a href="/logout" class="danger-link">🚪 退出登录</a>
      </div>
    </div>
  </div>

  <!-- 1. 账号/服务器组设置弹窗 -->
  <div id="accountModal" class="modal">
    <div class="modal-content">
      <h3 id="modalTitle" style="margin-bottom:15px;">编辑服务器组</h3>
      <input type="hidden" id="editAccOriginalId" value="">

      <div class="modal-body-grid" style="margin-bottom: 12px;">
        <div class="form-group">
          <label>组标识名称 (必填)</label>
          <input type="text" id="editAccIdentifier" placeholder="如：生产主账号">
        </div>
        <div class="form-group">
          <label>组说明 (可选，可留空)</label>
          <input type="text" id="editAccDescription" placeholder="如：主力业务服务器 / 备用线路说明">
        </div>
        <div class="form-group modal-full">
          <label style="display:flex; align-items:center; cursor:pointer; color:#1e293b;">
            <input type="checkbox" id="editAccShow" checked> 在部署面板中显示此服务器组
          </label>
        </div>
      </div>

      <!-- 账户信息折叠块 -->
      <div class="acc-block">
        <div class="acc-block-header" data-acc-target="accInfoBody">
          <span>🔐 账户信息（账号密码、Account ID、API Key / Token 与绑定的域名）</span>
          <span class="acc-arrow">▼</span>
        </div>
        <div id="accInfoBody" class="acc-block-body">
          <div class="modal-body-grid" style="margin-bottom: 8px;">
            <div class="form-group">
              <label>CF 登录账号</label>
              <input type="text" id="editCfAccount" placeholder="Cloudflare 登录邮箱或用户名">
            </div>
            <div class="form-group">
              <label>CF 登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editCfPassword" placeholder="Cloudflare 登录密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
            <div class="form-group">
              <label>对应邮箱登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editEmailPassword" placeholder="注册邮箱登录密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
            <div class="form-group">
              <label>Account ID (必填)</label>
              <input type="text" id="editAccountId" placeholder="32位字符ID">
            </div>
            <div class="form-group modal-full">
              <label>API Key (Global API Key，可选)</label>
              <div class="pwd-wrap">
                <input type="password" id="editApiKey" placeholder="Global API Key">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
          </div>

          <!-- API Token 区（完整保留改进） -->
          <div style="border-top: 1px dashed #e2e8f0; padding-top: 10px; margin-top: 4px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <label style="font-size:12.5px; font-weight:600; color:#334155;">🔑 API Token 区</label>
              <button type="button" id="btnAddApiToken" class="btn-secondary" style="padding:4px 10px; font-size:12px;">➕ 新增 Token</button>
            </div>

            <div class="token-role-bar">
              <div class="token-role-item">
                <label>🚀 部署使用</label>
                <select id="selectDeployToken"></select>
                <div id="deployCustomTokenWrap" class="token-custom-wrap">
                  <div class="pwd-wrap">
                    <input type="password" id="inputDeployCustomToken" placeholder="输入临时部署 API Token">
                    <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
                  </div>
                </div>
              </div>
              <div class="token-role-item">
                <label>📊 查询使用（用量统计）</label>
                <select id="selectQueryToken"></select>
                <div id="queryCustomTokenWrap" class="token-custom-wrap">
                  <div class="pwd-wrap">
                    <input type="password" id="inputQueryCustomToken" placeholder="输入临时查询 API Token">
                    <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
                  </div>
                </div>
              </div>
            </div>

            <div id="apiTokenList"></div>
          </div>

          <!-- 绑定的域名区（默认收起） -->
          <div class="sub-acc-block">
            <div class="sub-acc-header" data-acc-target="boundDomainsSubBody">
              <span>🌐 绑定的域名区（点击添加并勾选需在“域名设置”中显示的域名）</span>
              <span class="acc-arrow">▼</span>
            </div>
            <div id="boundDomainsSubBody" class="sub-acc-body">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                <span style="font-size:12px; color:#64748b;">勾选“显示”后，该域名将出现在下方“域名设置 -> 组项目域名”列表中</span>
                <button type="button" id="btnAddBoundDomain" class="btn-secondary" style="padding:4px 10px; font-size:12px;">➕ 添加域名</button>
              </div>
              <div id="boundDomainList"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 域名设置折叠块 -->
      <div class="acc-block">
        <div class="acc-block-header" data-acc-target="domainSettingsBody">
          <span>🌍 域名设置（组项目域名多选与 CF域名开关）</span>
          <span class="acc-arrow">▼</span>
        </div>
        <div id="domainSettingsBody" class="acc-block-body">
          <div class="form-group" style="margin-bottom: 12px;">
            <label style="font-size:12.5px; font-weight:600; color:#334155;">组项目域名（从上方勾选“显示”的域名中选择多个设为“使用”，未勾选则为“备用”）</label>
            <div id="groupDomainSelectList" class="domain-select-list"></div>
          </div>
          <div class="form-group" style="margin-bottom: 0; border-top: 1px dashed #e2e8f0; padding-top: 10px;">
            <label style="display:flex; align-items:center; cursor:pointer; color:#1e293b;">
              <input type="checkbox" id="editAccCfDomain"> 启用 CF域名（Worker 部署时开启 workers.dev：Production 开启，Preview 关闭；取消则全部关闭）
            </label>
          </div>
        </div>
      </div>

      <!-- 附加全局 Workers 独立折叠块 -->
      <div class="acc-block">
        <div class="acc-block-header" data-acc-target="accAttachWorkerBody">
          <span>🚀 附加全局 Workers</span>
          <span class="acc-arrow">▼</span>
        </div>
        <div id="accAttachWorkerBody" class="acc-block-body active">
          <div class="attach-box" id="attachWorkerList"></div>
        </div>
      </div>

      <!-- 附加全局 Pages 独立折叠块 -->
      <div class="acc-block">
        <div class="acc-block-header" data-acc-target="accAttachPageBody">
          <span>📄 附加全局 Pages</span>
          <span class="acc-arrow">▼</span>
        </div>
        <div id="accAttachPageBody" class="acc-block-body active">
          <div class="attach-box" id="attachPageList"></div>
        </div>
      </div>

      <!-- 附加项目分组提示折叠块（由全局项目分组自动匹配） -->
      <div class="acc-block">
        <div class="acc-block-header" data-acc-target="accAttachGroupBody">
          <span>📦 关联项目分组（自动匹配已附加的 Worker 与 Pages）</span>
          <span class="acc-arrow">▼</span>
        </div>
        <div id="accAttachGroupBody" class="acc-block-body">
          <div id="attachGroupHintList" style="font-size:12px; color:#64748b;">勾选下方 Workers 与 Pages 后，若某“项目分组”包含的项目均已附加到本组，该分组会自动出现在常用部署的“项目分组”列中。</div>
        </div>
      </div>

      <div class="form-group" style="border-top: 1px dashed var(--border); padding-top: 12px; margin-top: 5px;">
        <label style="font-weight:600; color:#1e293b;">⚙️ 账户级通用环境变量 (附加ENV)</label>
        <div id="editAccEnvList" style="margin-top:8px;"></div>
        <button id="btnAddAccEnv" class="btn-secondary" style="padding: 5px 12px; font-size: 12px; margin-top: 5px;">➕ 添加变量</button>
      </div>

      <div style="display:flex; gap:10px; justify-content:flex-end; margin-top:15px;">
        <button id="btnCancelModal" class="btn-secondary" style="padding:8px 16px;">取消</button>
        <button id="btnSaveAccount" class="btn-primary" style="padding:8px 20px;">保存服务器组</button>
      </div>
    </div>
  </div>

  <!-- 2. 全局 Worker / Pages 项目编辑弹窗 -->
  <div id="globalProjModal" class="modal">
    <div class="modal-content" style="max-width: 560px;">
      <h3 id="projModalTitle" style="margin-bottom:15px;">编辑全局项目</h3>
      <input type="hidden" id="editProjType" value="worker">
      <input type="hidden" id="editProjId" value="">
      <div class="form-group" style="margin-bottom:12px;">
        <label>项目名称 (必填)</label>
        <input type="text" id="editProjName" placeholder="Worker脚本名 或 Pages项目名">
      </div>
      <div class="form-group" style="margin-bottom:12px;">
        <label>代码源地址 (可选，留空用默认，支持相对前缀路径)</label>
        <input type="text" id="editProjUrl" placeholder="https://... 或 _worker.js">
      </div>
      <div class="form-group" style="margin-bottom:12px;">
        <label>项目子域名 (可选，作为完整自定义域的前部；留空则部署时不绑定自定义域名)</label>
        <input type="text" id="editProjSubdomain" placeholder="如：api 或 sub.api">
      </div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; margin-bottom:12px; background:#fafbfc;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <label style="font-weight:600; color:#1e293b; margin-bottom:0;">🗄️ 绑定 KV 命名空间 (支持多个)</label>
          <button type="button" id="btnAddProjKv" class="btn-secondary" style="padding: 4px 10px; font-size: 12px;">➕ 增加 KV</button>
        </div>
        <div id="editProjKvList"></div>
      </div>

      <div class="form-group" style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; margin-bottom:12px; background:#fafbfc;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <label style="font-weight:600; color:#1e293b; margin-bottom:0;">🔑 项目独立环境变量 (ENV)</label>
          <button type="button" id="btnAddProjEnv" class="btn-secondary" style="padding: 4px 10px; font-size: 12px;">➕ 添加环境变量</button>
        </div>
        <div id="editProjEnvList"></div>
      </div>

      <div class="form-group" style="margin-bottom:15px;">
        <label style="display:flex; align-items:center; cursor:pointer; color:#1e293b;">
          <input type="checkbox" id="editProjShow" checked> 启用此项目 (在部署清单中显示)
        </label>
      </div>
      <div style="display:flex; gap:10px; justify-content:flex-end;">
        <button id="btnCancelProj" class="btn-secondary" style="padding:8px 16px;">取消</button>
        <button id="btnSaveProj" class="btn-primary" style="padding:8px 20px;">保存项目</button>
      </div>
    </div>
  </div>

  <!-- 2.5 项目分组编辑弹窗 -->
  <div id="projectGroupModal" class="modal">
    <div class="modal-content" style="max-width: 660px;">
      <h3 id="projGroupModalTitle" style="margin-bottom:15px;">编辑项目分组</h3>
      <input type="hidden" id="editGroupId" value="">
      <div class="form-group" style="margin-bottom:12px;">
        <label>分组名称 (必填)</label>
        <input type="text" id="editGroupName" placeholder="例如：核心代理套件 / 业务全套">
      </div>
      <div class="modal-body-grid" style="margin-bottom: 12px;">
        <div class="form-group">
          <label>🚀 选择包含的 Workers</label>
          <div class="attach-box" id="groupSelectWorkers"></div>
        </div>
        <div class="form-group">
          <label>📄 选择包含的 Pages</label>
          <div class="attach-box" id="groupSelectPages"></div>
        </div>
      </div>
      <div style="display:flex; gap:10px; justify-content:flex-end;">
        <button id="btnCancelGroup" class="btn-secondary" style="padding:8px 16px;">取消</button>
        <button id="btnSaveGroup" class="btn-primary" style="padding:8px 20px;">保存分组</button>
      </div>
    </div>
  </div>

  <!-- 3. 缺省前缀设置弹窗 -->
  <div id="prefixModal" class="modal">
    <div class="modal-content" style="max-width: 580px;">
      <h3 style="margin-bottom:8px;">🔗 缺省前缀管理</h3>
      <p style="font-size:12px; color:#64748b; margin-bottom:12px;">若项目源地址未填 <code>http://</code> 或 <code>https://</code>，系统会自动拼接当前选中的默认前缀（保存时自动补全末尾斜杠 <code>/</code>）。</p>
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <span style="font-size:12.5px; font-weight:600; color:#334155;">前缀列表（点击单选按钮设为默认）</span>
        <button type="button" id="btnAddPrefixRow" class="btn-secondary" style="padding:4px 10px; font-size:12px;">➕ 新增前缀</button>
      </div>
      <div id="prefixListContainer" style="max-height:260px; overflow-y:auto; margin-bottom:15px;"></div>
      <div style="display:flex; gap:10px; justify-content:flex-end;">
        <button id="btnCancelPrefix" class="btn-secondary" style="padding:8px 16px;">取消</button>
        <button id="btnSavePrefix" class="btn-primary" style="padding:8px 20px;">保存前缀配置</button>
      </div>
    </div>
  </div>

  <!-- 4. 备份恢复弹窗 -->
  <div id="backupModal" class="modal">
    <div class="modal-content" style="max-width: 500px;">
      <h3 style="margin-bottom:15px;">💾 数据备份与恢复</h3>
      <button id="btnCreateBackup" class="btn-primary" style="width:100%; padding:10px; margin-bottom:15px;">➕ 立即创建云端 KV 备份</button>
      <div id="backupList" style="max-height:250px; overflow-y:auto; margin-bottom:15px;"></div>
      <div style="text-align:right;"><button id="btnCloseBackup" class="btn-secondary" style="padding:8px 16px;">关闭</button></div>
    </div>
  </div>

  <script>
    ${GLOBAL_SCRIPT}
    let accounts = [];
    let workerProjects = [];
    let pageProjects = [];
    let projectGroups = [];
    let currentPrefixes = [];
    let currentDefaultPrefix = "";

    const ICONS_HTML = {
      up: ${JSON.stringify(ICONS.up)},
      down: ${JSON.stringify(ICONS.down)},
      edit: ${JSON.stringify(ICONS.edit)},
      del: ${JSON.stringify(ICONS.del)}
    };

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function normalizePrefixSlash(prefix) {
      const s = String(prefix || '').trim();
      if (!s) return '';
      return s.endsWith('/') ? s : s + '/';
    }

    function normalizeKvConfigs(kvs = [], kvName = '', kvAction = 'keep', kvBinding = '') {
      const list = [];
      if (Array.isArray(kvs)) {
        kvs.forEach(item => {
          if (!item || typeof item !== 'object') return;
          const name = String(item.name || item.kvName || item.repo || '').trim();
          const binding = String(item.binding || item.kvBinding || item.var || '').trim();
          const action = item.action === 'clear' ? 'clear' : 'keep';
          if (name || binding) list.push({ binding, name, action });
        });
      }
      if (list.length === 0 && (String(kvName || '').trim() || String(kvBinding || '').trim())) {
        list.push({
          binding: String(kvBinding || '').trim(),
          name: String(kvName || '').trim(),
          action: kvAction === 'clear' ? 'clear' : 'keep'
        });
      }
      return list;
    }

    function normalizeTokensForEdit(acc) {
      const rawTokens = Array.isArray(acc.apiTokens) ? acc.apiTokens : [];
      let tokens = [];
      if (rawTokens.length > 0) {
        tokens = rawTokens.map((t, i) => ({
          id: String(t.id || ('tok_' + i + '_' + Math.random().toString(36).slice(2, 6))),
          name: String(t.name || ('Token ' + (i + 1))).trim(),
          value: String(t.value || t.token || '').trim(),
          active: t.active === true
        })).filter(t => t.name || t.value);
      } else if (acc.token && String(acc.token).trim()) {
        tokens = [{ id: 'tok_0', name: '默认 Token', value: String(acc.token).trim(), active: true }];
      }
      if (tokens.length > 0 && !tokens.some(t => t.active)) tokens[0].active = true;

      const defaultTok = tokens.find(t => t.active) || tokens[0];
      let deployTokenId = acc.deployTokenId || (defaultTok ? defaultTok.id : '');
      let queryTokenId = acc.queryTokenId || (defaultTok ? defaultTok.id : '');
      if (deployTokenId !== '__other__' && deployTokenId && !tokens.some(t => t.id === deployTokenId)) {
        deployTokenId = defaultTok ? defaultTok.id : '';
      }
      if (queryTokenId !== '__other__' && queryTokenId && !tokens.some(t => t.id === queryTokenId)) {
        queryTokenId = defaultTok ? defaultTok.id : '';
      }

      return {
        tokens,
        deployTokenId,
        deployCustomToken: String(acc.deployCustomToken || ''),
        queryTokenId,
        queryCustomToken: String(acc.queryCustomToken || '')
      };
    }

    function normalizeDomainsForEdit(acc) {
      const raw = Array.isArray(acc.customDomains) ? acc.customDomains : [];
      let domains = raw.map((d, i) => {
        if (typeof d === 'string') {
          return { id: 'dom_' + i, domain: d.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase(), show: true };
        }
        if (!d || typeof d !== 'object') return null;
        return {
          id: String(d.id || ('dom_' + i + '_' + Math.random().toString(36).slice(2, 6))),
          domain: String(d.domain || d.name || '').trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase(),
          show: d.show === true
        };
      }).filter(d => d && d.domain);

      if (domains.length === 0 && acc.domain) {
        domains = String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase()).filter(Boolean).map((dom, i) => ({
          id: 'dom_leg_' + i,
          domain: dom,
          show: true
        }));
      }

      const visibleSet = new Set(domains.filter(d => d.show).map(d => d.domain));
      let selectedDomains = Array.isArray(acc.selectedDomains)
        ? acc.selectedDomains.map(s => String(s || '').trim().toLowerCase()).filter(d => visibleSet.has(d))
        : [];
      if (selectedDomains.length === 0 && acc.domain) {
        selectedDomains = String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().toLowerCase()).filter(d => visibleSet.has(d));
      }

      return { domains, selectedDomains: Array.from(new Set(selectedDomains)) };
    }

    function setupAccordions() {
      document.querySelectorAll('.acc-block-header, .sub-acc-header, .zone-header').forEach(hdr => {
        hdr.onclick = function (e) {
          if (e.target.closest('button') || e.target.closest('input')) return;
          const targetId = this.dataset.accTarget;
          const body = document.getElementById(targetId);
          if (!body) return;
          const next = !body.classList.contains('active');
          body.classList.toggle('active', next);
          const arrow = this.querySelector('.acc-arrow');
          if (arrow) arrow.textContent = next ? '▲' : '▼';
        };
      });
    }

    async function loadData() {
      const res = await fetch('/api/accounts');
      const data = await res.json();
      if (data.success) {
        accounts = data.accounts || [];
        workerProjects = data.workerProjects || [];
        pageProjects = data.pageProjects || [];
        projectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
        currentDefaultPrefix = data.defaultPrefix || '';
        currentPrefixes = Array.isArray(data.prefixes) ? data.prefixes : [];
        renderAll();
      }
    }

    function renderAll() {
      renderAccountsList();
      renderGlobalProjectGroups();
      renderGlobalProjects('worker');
      renderGlobalProjects('page');
      setupAccordions();
    }

    function renderAccountsList() {
      const list = document.getElementById('accountList');
      list.innerHTML = '';
      if (!accounts.length) {
        list.innerHTML = '<div style="text-align:center; padding:18px; color:#94a3b8; font-size:13px;">暂无服务器组，点击右上角“新增服务器组”开始配置</div>';
        return;
      }
      accounts.forEach((acc, index) => {
        const wCount = Array.isArray(acc.attachedWorkers) ? acc.attachedWorkers.length : 0;
        const pCount = Array.isArray(acc.attachedPages) ? acc.attachedPages.length : 0;
        const { selectedDomains } = normalizeDomainsForEdit(acc);
        const domBadge = selectedDomains.length > 0
          ? '<span class="badge badge-domain">使用域名: ' + escapeHtml(selectedDomains.join(', ')) + '</span>'
          : '';
        const descBadge = acc.description
          ? '<span class="badge badge-desc">' + escapeHtml(acc.description) + '</span>'
          : '';
        const cfBadge = acc.cfDomain === true
          ? '<span class="badge badge-cf-on">CF域名: 开</span>'
          : '<span class="badge badge-cf-off">CF域名: 关</span>';

        const row = document.createElement('div');
        row.className = 'item-row';
        row.innerHTML =
          '<div class="item-info">' +
            '<span class="badge ' + (acc.show !== false ? 'badge-show' : 'badge-hide') + '">' + (acc.show !== false ? '显示' : '隐藏') + '</span>' +
            '<strong>' + escapeHtml(acc.identifier) + '</strong>' +
            descBadge +
            '<span style="color:#64748b; font-size:12px;">(' + escapeHtml(acc.accountId) + ')</span>' +
            domBadge +
            cfBadge +
            '<span style="color:#94a3b8; font-size:12px;">W:' + wCount + ' / P:' + pCount + '</span>' +
          '</div>' +
          '<div class="item-actions">' +
            '<button class="btn-icon move-acc-up" data-index="' + index + '" title="上移" ' + (index === 0 ? 'disabled' : '') + '>' + ICONS_HTML.up + '</button>' +
            '<button class="btn-icon move-acc-down" data-index="' + index + '" title="下移" ' + (index === accounts.length - 1 ? 'disabled' : '') + '>' + ICONS_HTML.down + '</button>' +
            '<button class="btn-icon edit-acc" data-index="' + index + '" title="编辑">' + ICONS_HTML.edit + '</button>' +
            '<button class="btn-icon del-acc" data-id="' + escapeHtml(acc.identifier) + '" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>' +
          '</div>';
        list.appendChild(row);
      });

      document.querySelectorAll('.move-acc-up').forEach(btn => btn.addEventListener('click', () => moveAccount(parseInt(btn.dataset.index), -1)));
      document.querySelectorAll('.move-acc-down').forEach(btn => btn.addEventListener('click', () => moveAccount(parseInt(btn.dataset.index), 1)));
      document.querySelectorAll('.edit-acc').forEach(btn => btn.addEventListener('click', () => openAccountModal(parseInt(btn.dataset.index))));
      document.querySelectorAll('.del-acc').forEach(btn => btn.addEventListener('click', () => deleteAccount(btn.dataset.id)));
    }

    async function moveAccount(index, dir) {
      const target = index + dir;
      if (target < 0 || target >= accounts.length) return;
      [accounts[index], accounts[target]] = [accounts[target], accounts[index]];
      await fetch('/api/accounts/reorder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accounts })
      });
      renderAccountsList();
    }

    async function deleteAccount(identifier) {
      if (!confirm('确定要删除服务器组 "' + identifier + '" 吗？')) return;
      const res = await fetch('/api/accounts?identifier=' + encodeURIComponent(identifier), { method: 'DELETE' });
      if ((await res.json()).success) loadData();
    }

    // ==================== 账户弹窗：Token 角色选择与左侧状态徽章 ====================
    function collectCurrentTokenRows() {
      const rows = [];
      document.querySelectorAll('#apiTokenList .token-row').forEach((row, idx) => {
        const id = row.dataset.tokenId || ('tok_' + idx + '_' + Math.random().toString(36).slice(2, 6));
        const name = row.querySelector('.tok-name').value.trim() || ('Token ' + (idx + 1));
        const value = row.querySelector('.tok-val').value.trim();
        rows.push({ id, name, value });
      });
      return rows;
    }

    function syncTokenRoleSelectsAndBadges(preserveSelections = true) {
      const tokens = collectCurrentTokenRows();
      const deploySel = document.getElementById('selectDeployToken');
      const querySel = document.getElementById('selectQueryToken');
      const deployCustomWrap = document.getElementById('deployCustomTokenWrap');
      const queryCustomWrap = document.getElementById('queryCustomTokenWrap');

      let curDeploy = preserveSelections ? deploySel.value : '';
      let curQuery = preserveSelections ? querySel.value : '';

      if (!curDeploy) {
        curDeploy = tokens[0] ? tokens[0].id : '__other__';
      } else if (curDeploy !== '__other__' && !tokens.some(t => t.id === curDeploy)) {
        curDeploy = tokens[0] ? tokens[0].id : '__other__';
      }

      if (!curQuery) {
        curQuery = tokens[0] ? tokens[0].id : '__other__';
      } else if (curQuery !== '__other__' && !tokens.some(t => t.id === curQuery)) {
        curQuery = tokens[0] ? tokens[0].id : '__other__';
      }

      const buildOptions = (selectedVal) => {
        const opts = tokens.map(t =>
          '<option value="' + escapeHtml(t.id) + '"' + (t.id === selectedVal ? ' selected' : '') + '>' + escapeHtml(t.name) + '</option>'
        );
        opts.push('<option value="__other__"' + (selectedVal === '__other__' ? ' selected' : '') + '>其它（临时输入）</option>');
        return opts.join('');
      };

      deploySel.innerHTML = buildOptions(curDeploy);
      querySel.innerHTML = buildOptions(curQuery);

      deployCustomWrap.classList.toggle('active', curDeploy === '__other__');
      queryCustomWrap.classList.toggle('active', curQuery === '__other__');

      document.querySelectorAll('#apiTokenList .token-row').forEach(row => {
        const tid = row.dataset.tokenId;
        const isDeploy = tid && curDeploy === tid;
        const isQuery = tid && curQuery === tid;
        const isUsed = isDeploy || isQuery;

        row.classList.toggle('is-active', isUsed);
        const tagBox = row.querySelector('.token-role-tags');
        if (!tagBox) return;

        if (isDeploy && isQuery) {
          tagBox.innerHTML = '<span class="token-status-tag used">[部署/查询]</span>';
        } else if (isDeploy) {
          tagBox.innerHTML = '<span class="token-status-tag used">[部署]</span>';
        } else if (isQuery) {
          tagBox.innerHTML = '<span class="token-status-tag used">[查询]</span>';
        } else {
          tagBox.innerHTML = '<span class="token-status-tag backup">[备用]</span>';
        }
      });
    }

    function addApiTokenRow(name = '', value = '', id = '') {
      const container = document.getElementById('apiTokenList');
      const tokenId = id || ('tok_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      const row = document.createElement('div');
      row.className = 'token-row';
      row.dataset.tokenId = tokenId;
      row.innerHTML =
        '<div class="token-role-tags"><span class="token-status-tag backup">[备用]</span></div>' +
        '<input type="text" class="tok-name" placeholder="Token 名称(如主Token)" value="' + escapeHtml(name) + '">' +
        '<div class="pwd-wrap"><input type="password" class="tok-val" placeholder="输入 API Token (cfcut_...)" value="' + escapeHtml(value) + '"><div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div></div>' +
        '<button type="button" class="btn-icon del-tok" style="color:#e74c3c;" title="删除 Token">' + ICONS_HTML.del + '</button>';

      row.querySelector('.tok-name').addEventListener('input', () => syncTokenRoleSelectsAndBadges(true));
      row.querySelector('.del-tok').addEventListener('click', () => {
        row.remove();
        syncTokenRoleSelectsAndBadges(true);
      });

      container.appendChild(row);
      syncTokenRoleSelectsAndBadges(true);
    }

    document.getElementById('selectDeployToken').addEventListener('change', () => syncTokenRoleSelectsAndBadges(true));
    document.getElementById('selectQueryToken').addEventListener('change', () => syncTokenRoleSelectsAndBadges(true));

    // ==================== 账号弹窗：绑定的域名区与组项目域名多选 ====================
    function syncGroupDomainSelectList(presetSelected = null) {
      const listEl = document.getElementById('groupDomainSelectList');
      const prevSelected = Array.isArray(presetSelected)
        ? new Set(presetSelected.map(s => String(s || '').trim().toLowerCase()))
        : new Set(Array.from(listEl.querySelectorAll('.grp-dom-cb:checked')).map(cb => cb.value.trim().toLowerCase()));

      const visibleDomains = [];
      document.querySelectorAll('#boundDomainList .domain-row').forEach(row => {
        const dom = row.querySelector('.dom-input').value.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase();
        const show = row.querySelector('.dom-show-cb').checked;
        if (dom && show && !visibleDomains.includes(dom)) {
          visibleDomains.push(dom);
        }
      });

      if (visibleDomains.length === 0) {
        listEl.innerHTML = '<div style="font-size:12px; color:#94a3b8; text-align:center; padding:8px;">暂无已勾选“显示”的域名，请先在上方“绑定的域名区”添加并勾选“显示”</div>';
        return;
      }

      listEl.innerHTML = visibleDomains.map(dom => {
        const isUsed = prevSelected.has(dom);
        return '<label class="domain-select-item ' + (isUsed ? 'used' : '') + '">' +
          '<span style="display:flex; align-items:center; gap:6px; font-weight:500;">' +
            '<input type="checkbox" class="grp-dom-cb" value="' + escapeHtml(dom) + '"' + (isUsed ? ' checked' : '') + '>' +
            '<span>' + escapeHtml(dom) + '</span>' +
          '</span>' +
          '<span class="grp-dom-state" style="font-size:11px; font-weight:600; color:' + (isUsed ? '#059669' : '#64748b') + ';">' + (isUsed ? '使用' : '备用') + '</span>' +
        '</label>';
      }).join('');

      listEl.querySelectorAll('.grp-dom-cb').forEach(cb => {
        cb.addEventListener('change', function () {
          const item = this.closest('.domain-select-item');
          const st = item ? item.querySelector('.grp-dom-state') : null;
          if (item) item.classList.toggle('used', this.checked);
          if (st) {
            st.textContent = this.checked ? '使用' : '备用';
            st.style.color = this.checked ? '#059669' : '#64748b';
          }
        });
      });
    }

    function addBoundDomainRow(domain = '', show = true, id = '') {
      const container = document.getElementById('boundDomainList');
      const row = document.createElement('div');
      row.className = 'domain-row';
      row.dataset.domId = id || ('dom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      row.innerHTML =
        '<input type="text" class="dom-input" placeholder="如：example.com" value="' + escapeHtml(domain) + '">' +
        '<label style="display:flex; align-items:center; gap:4px; font-size:12px; color:#334155; margin:0; cursor:pointer; white-space:nowrap;">' +
          '<input type="checkbox" class="dom-show-cb"' + (show ? ' checked' : '') + '> 显示' +
        '</label>' +
        '<button type="button" class="btn-icon del-dom" style="color:#e74c3c;" title="删除域名">' + ICONS_HTML.del + '</button>';

      row.querySelector('.dom-input').addEventListener('input', () => syncGroupDomainSelectList());
      row.querySelector('.dom-show-cb').addEventListener('change', () => syncGroupDomainSelectList());
      row.querySelector('.del-dom').addEventListener('click', () => {
        row.remove();
        syncGroupDomainSelectList();
      });

      container.appendChild(row);
      syncGroupDomainSelectList();
    }

    function addAccEnvRow(name = '', val = '', action = 'keep') {
      const div = document.createElement('div');
      div.style.cssText = 'display:flex; gap:6px; margin-bottom:6px; align-items:center;';
      div.innerHTML =
        '<input type="text" class="acc-env-name" placeholder="变量名(如ENV_KEY)" value="' + escapeHtml(name) + '" style="flex:2; font-size:12px; padding:6px;">' +
        '<input type="text" class="acc-env-val" placeholder="变量值" value="' + escapeHtml(val) + '" style="flex:3; font-size:12px; padding:6px;">' +
        '<select class="acc-env-act" style="flex:1; font-size:12px; padding:6px;">' +
          '<option value="keep" ' + (action === 'keep' ? 'selected' : '') + '>同名保留</option>' +
          '<option value="replace" ' + (action === 'replace' ? 'selected' : '') + '>同名覆盖</option>' +
        '</select>' +
        '<button type="button" class="btn-icon del-acc-env" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>';
      div.querySelector('.del-acc-env').addEventListener('click', () => div.remove());
      document.getElementById('editAccEnvList').appendChild(div);
    }

    function updateAttachGroupHint() {
      const selW = new Set(Array.from(document.querySelectorAll('.att-w-cb:checked')).map(cb => cb.value));
      const selP = new Set(Array.from(document.querySelectorAll('.att-p-cb:checked')).map(cb => cb.value));
      const matched = (projectGroups || []).filter(g => {
        const wOk = (g.workerIds || []).every(id => selW.has(id));
        const pOk = (g.pageIds || []).every(id => selP.has(id));
        return wOk && pOk && ((g.workerIds && g.workerIds.length) || (g.pageIds && g.pageIds.length));
      });
      const box = document.getElementById('attachGroupHintList');
      if (!box) return;
      if (matched.length === 0) {
        box.textContent = '当前未匹配完整项目分组。勾选下方 Workers 与 Pages 后，若某分组内项目均已附加，将自动在部署页“项目分组”列显示。';
      } else {
        box.innerHTML = '已自动匹配分组：' + matched.map(g => '<span class="badge badge-show" style="margin-right:4px;">' + escapeHtml(g.name) + '</span>').join('');
      }
    }

    function openAccountModal(index) {
      const isEdit = typeof index === 'number' && index >= 0;
      const acc = isEdit ? accounts[index] : {};

      document.getElementById('modalTitle').textContent = isEdit ? '编辑服务器组' : '新增服务器组';
      document.getElementById('editAccOriginalId').value = isEdit ? (acc.identifier || '') : '';
      document.getElementById('editAccIdentifier').value = acc.identifier || '';
      document.getElementById('editAccDescription').value = acc.description || '';
      document.getElementById('editAccShow').checked = acc.show !== false;

      document.getElementById('editCfAccount').value = acc.cfAccount || '';
      document.getElementById('editCfPassword').value = acc.cfPassword || '';
      document.getElementById('editEmailPassword').value = acc.emailPassword || '';
      document.getElementById('editAccountId').value = acc.accountId || '';
      document.getElementById('editApiKey').value = acc.apiKey || '';

      const tokInfo = normalizeTokensForEdit(acc);
      const tokenListEl = document.getElementById('apiTokenList');
      tokenListEl.innerHTML = '';
      if (tokInfo.tokens.length > 0) {
        tokInfo.tokens.forEach(t => addApiTokenRow(t.name, t.value, t.id));
      } else {
        addApiTokenRow('默认 Token', '');
      }

      document.getElementById('selectDeployToken').value = tokInfo.deployTokenId || '__other__';
      document.getElementById('selectQueryToken').value = tokInfo.queryTokenId || '__other__';
      document.getElementById('inputDeployCustomToken').value = tokInfo.deployCustomToken || '';
      document.getElementById('inputQueryCustomToken').value = tokInfo.queryCustomToken || '';
      syncTokenRoleSelectsAndBadges(true);

      const domInfo = normalizeDomainsForEdit(acc);
      const domListEl = document.getElementById('boundDomainList');
      domListEl.innerHTML = '';
      domInfo.domains.forEach(d => addBoundDomainRow(d.domain, d.show, d.id));
      syncGroupDomainSelectList(domInfo.selectedDomains);

      document.getElementById('editAccCfDomain').checked = acc.cfDomain === true;

      const attW = new Set(Array.isArray(acc.attachedWorkers) ? acc.attachedWorkers : []);
      const wBox = document.getElementById('attachWorkerList');
      wBox.innerHTML = workerProjects.length ? workerProjects.map(w =>
        '<label class="attach-item"><input type="checkbox" class="att-w-cb" value="' + escapeHtml(w.id) + '"' + (attW.has(w.id) ? ' checked' : '') + '> ' + escapeHtml(w.name) + '</label>'
      ).join('') : '<div style="color:#94a3b8; font-size:12px; text-align:center; padding:12px;">暂无全局 Worker</div>';

      const attP = new Set(Array.isArray(acc.attachedPages) ? acc.attachedPages : []);
      const pBox = document.getElementById('attachPageList');
      pBox.innerHTML = pageProjects.length ? pageProjects.map(p =>
        '<label class="attach-item"><input type="checkbox" class="att-p-cb" value="' + escapeHtml(p.id) + '"' + (attP.has(p.id) ? ' checked' : '') + '> ' + escapeHtml(p.name) + '</label>'
      ).join('') : '<div style="color:#94a3b8; font-size:12px; text-align:center; padding:12px;">暂无全局 Pages</div>';

      wBox.querySelectorAll('.att-w-cb').forEach(cb => cb.addEventListener('change', updateAttachGroupHint));
      pBox.querySelectorAll('.att-p-cb').forEach(cb => cb.addEventListener('change', updateAttachGroupHint));
      updateAttachGroupHint();

      const envListEl = document.getElementById('editAccEnvList');
      envListEl.innerHTML = '';
      if (Array.isArray(acc.envs)) acc.envs.forEach(e => addAccEnvRow(e.name, e.value, e.action));

      document.getElementById('accInfoBody').classList.remove('active');
      document.getElementById('boundDomainsSubBody').classList.remove('active');
      document.getElementById('domainSettingsBody').classList.remove('active');
      document.getElementById('accAttachGroupBody').classList.remove('active');
      document.querySelectorAll('#accountModal .acc-block-header, #accountModal .sub-acc-header').forEach(hdr => {
        const body = document.getElementById(hdr.dataset.accTarget);
        const arrow = hdr.querySelector('.acc-arrow');
        if (arrow && body) arrow.textContent = body.classList.contains('active') ? '▲' : '▼';
      });
      setupAccordions();

      document.getElementById('accountModal').classList.add('active');
    }

    document.getElementById('btnAddAccount').addEventListener('click', () => openAccountModal(-1));
    document.getElementById('btnCancelModal').addEventListener('click', () => document.getElementById('accountModal').classList.remove('active'));
    document.getElementById('btnAddApiToken').addEventListener('click', () => addApiTokenRow('', ''));
    document.getElementById('btnAddBoundDomain').addEventListener('click', () => addBoundDomainRow('', true));
    document.getElementById('btnAddAccEnv').addEventListener('click', () => addAccEnvRow());

    document.getElementById('btnSaveAccount').addEventListener('click', async () => {
      const originalIdentifier = document.getElementById('editAccOriginalId').value.trim();
      const identifier = document.getElementById('editAccIdentifier').value.trim();
      const description = document.getElementById('editAccDescription').value.trim();
      const accountId = document.getElementById('editAccountId').value.trim();
      if (!identifier || !accountId) return alert('请填写组标识名称和 Account ID');

      const apiTokens = collectCurrentTokenRows();
      const deployTokenId = document.getElementById('selectDeployToken').value;
      const queryTokenId = document.getElementById('selectQueryToken').value;
      const deployCustomToken = document.getElementById('inputDeployCustomToken').value.trim();
      const queryCustomToken = document.getElementById('inputQueryCustomToken').value.trim();

      let primaryToken = '';
      if (deployTokenId === '__other__') {
        primaryToken = deployCustomToken;
      } else {
        const found = apiTokens.find(t => t.id === deployTokenId) || apiTokens[0];
        primaryToken = found ? found.value : '';
      }
      if (!primaryToken) return alert('请配置或输入用于部署的 API Token');

      const customDomains = [];
      const seenDom = new Set();
      document.querySelectorAll('#boundDomainList .domain-row').forEach(row => {
        const dom = row.querySelector('.dom-input').value.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase();
        const show = row.querySelector('.dom-show-cb').checked;
        if (dom && !seenDom.has(dom)) {
          seenDom.add(dom);
          customDomains.push({ id: row.dataset.domId, domain: dom, show });
        }
      });

      const visibleSet = new Set(customDomains.filter(d => d.show).map(d => d.domain));
      const selectedDomains = Array.from(document.querySelectorAll('#groupDomainSelectList .grp-dom-cb:checked'))
        .map(cb => cb.value.trim().toLowerCase())
        .filter(d => visibleSet.has(d));

      const attachedWorkers = Array.from(document.querySelectorAll('.att-w-cb:checked')).map(cb => cb.value);
      const attachedPages = Array.from(document.querySelectorAll('.att-p-cb:checked')).map(cb => cb.value);

      const envs = [];
      document.querySelectorAll('#editAccEnvList > div').forEach(row => {
        const name = row.querySelector('.acc-env-name').value.trim();
        const value = row.querySelector('.acc-env-val').value.trim();
        const action = row.querySelector('.acc-env-act').value;
        if (name) envs.push({ name, value, action });
      });

      const payload = {
        originalIdentifier,
        identifier,
        description,
        cfAccount: document.getElementById('editCfAccount').value.trim(),
        cfPassword: document.getElementById('editCfPassword').value,
        emailPassword: document.getElementById('editEmailPassword').value,
        accountId,
        apiKey: document.getElementById('editApiKey').value.trim(),
        apiTokens,
        deployTokenId,
        deployCustomToken,
        queryTokenId,
        queryCustomToken,
        token: primaryToken,
        customDomains,
        selectedDomains,
        domain: selectedDomains.join(', '),
        cfDomain: document.getElementById('editAccCfDomain').checked,
        show: document.getElementById('editAccShow').checked,
        attachedWorkers,
        attachedPages,
        envs
      };

      const res = await fetch('/api/accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        document.getElementById('accountModal').classList.remove('active');
        loadData();
      } else {
        alert(data.error || '保存失败');
      }
    });

    // ==================== 全局项目分组独立分区 ====================
    function renderGlobalProjectGroups() {
      const box = document.getElementById('globalGroupList');
      const countEl = document.getElementById('zoneGroupCount');
      if (countEl) countEl.textContent = String(projectGroups.length);
      box.innerHTML = '';
      if (!projectGroups.length) {
        box.innerHTML = '<div style="color:#94a3b8; font-size:12px; text-align:center; padding:12px;">暂无项目分组</div>';
        return;
      }
      projectGroups.forEach((grp, idx) => {
        const wNames = (grp.workerIds || []).map(id => workerProjects.find(w => w.id === id)?.name).filter(Boolean);
        const pNames = (grp.pageIds || []).map(id => pageProjects.find(p => p.id === id)?.name).filter(Boolean);
        const div = document.createElement('div');
        div.className = 'proj-item';
        div.innerHTML =
          '<div style="min-width:0; flex:1;">' +
            '<div><strong>' + escapeHtml(grp.name) + '</strong></div>' +
            '<div class="proj-item-meta">W: ' + escapeHtml(wNames.join(', ') || '无') + ' | P: ' + escapeHtml(pNames.join(', ') || '无') + '</div>' +
          '</div>' +
          '<div style="display:flex; gap:2px; flex-shrink:0;">' +
            '<button class="btn-icon edit-grp" data-index="' + idx + '" title="编辑">' + ICONS_HTML.edit + '</button>' +
            '<button class="btn-icon del-grp" data-index="' + idx + '" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>' +
          '</div>';
        box.appendChild(div);
      });

      box.querySelectorAll('.edit-grp').forEach(btn => btn.addEventListener('click', () => openProjectGroupModal(parseInt(btn.dataset.index))));
      box.querySelectorAll('.del-grp').forEach(btn => btn.addEventListener('click', async () => {
        const idx = parseInt(btn.dataset.index);
        if (!confirm('确定删除分组 "' + projectGroups[idx].name + '" 吗？')) return;
        projectGroups.splice(idx, 1);
        await saveGlobalProjects();
      }));
    }

    function openProjectGroupModal(index) {
      const isEdit = typeof index === 'number' && index >= 0;
      const grp = isEdit ? projectGroups[index] : { id: '', name: '', workerIds: [], pageIds: [] };
      document.getElementById('projGroupModalTitle').textContent = isEdit ? '编辑项目分组' : '新增项目分组';
      document.getElementById('editGroupId').value = grp.id || '';
      document.getElementById('editGroupName').value = grp.name || '';

      const selW = new Set(grp.workerIds || []);
      document.getElementById('groupSelectWorkers').innerHTML = workerProjects.length ? workerProjects.map(w =>
        '<label class="attach-item"><input type="checkbox" class="grp-w-cb" value="' + escapeHtml(w.id) + '"' + (selW.has(w.id) ? ' checked' : '') + '> ' + escapeHtml(w.name) + '</label>'
      ).join('') : '<div style="color:#94a3b8; font-size:12px; text-align:center; padding:12px;">暂无全局 Worker</div>';

      const selP = new Set(grp.pageIds || []);
      document.getElementById('groupSelectPages').innerHTML = pageProjects.length ? pageProjects.map(p =>
        '<label class="attach-item"><input type="checkbox" class="grp-p-cb" value="' + escapeHtml(p.id) + '"' + (selP.has(p.id) ? ' checked' : '') + '> ' + escapeHtml(p.name) + '</label>'
      ).join('') : '<div style="color:#94a3b8; font-size:12px; text-align:center; padding:12px;">暂无全局 Pages</div>';

      document.getElementById('projectGroupModal').classList.add('active');
    }

    document.getElementById('btnAddProjectGroup').addEventListener('click', () => openProjectGroupModal(-1));
    document.getElementById('btnCancelGroup').addEventListener('click', () => document.getElementById('projectGroupModal').classList.remove('active'));
    document.getElementById('btnSaveGroup').addEventListener('click', async () => {
      const name = document.getElementById('editGroupName').value.trim();
      if (!name) return alert('请填写分组名称');
      const existingId = document.getElementById('editGroupId').value.trim();
      const workerIds = Array.from(document.querySelectorAll('.grp-w-cb:checked')).map(cb => cb.value);
      const pageIds = Array.from(document.querySelectorAll('.grp-p-cb:checked')).map(cb => cb.value);
      const item = { id: existingId || ('grp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)), name, workerIds, pageIds };
      const idx = projectGroups.findIndex(g => g.id === item.id);
      if (idx >= 0) projectGroups[idx] = item; else projectGroups.push(item);
      document.getElementById('projectGroupModal').classList.remove('active');
      await saveGlobalProjects();
    });

    // ==================== 全局 Worker / Pages 独立分区 ====================
    function renderGlobalProjects(type) {
      const isWorker = type === 'worker';
      const list = isWorker ? workerProjects : pageProjects;
      const box = document.getElementById(isWorker ? 'globalWorkerList' : 'globalPageList');
      const countEl = document.getElementById(isWorker ? 'zoneWorkerCount' : 'zonePagesCount');
      if (countEl) countEl.textContent = String(list.length);
      box.innerHTML = '';
      if (!list.length) {
        box.innerHTML = '<div style="color:#94a3b8; font-size:12px; text-align:center; padding:12px;">暂无项目</div>';
        return;
      }
      list.forEach((p, idx) => {
        const kvList = normalizeKvConfigs(p.kvs, p.kvName, p.kvAction, p.kvBinding);
        const kvText = kvList.length > 0
          ? kvList.map(k => (k.binding || '原变量') + '->' + k.name + '(' + (k.action === 'clear' ? '清空' : '保留') + ')').join(', ')
          : '无KV';
        const subText = p.subdomain ? ' | 子域: ' + p.subdomain : '';
        const div = document.createElement('div');
        div.className = 'proj-item';
        div.innerHTML =
          '<div style="min-width:0; flex:1;">' +
            '<div><span class="badge ' + (p.show !== false ? 'badge-show' : 'badge-hide') + '">' + (p.show !== false ? '启用' : '停用') + '</span> <strong>' + escapeHtml(p.name) + '</strong></div>' +
            '<div class="proj-item-meta">KV: ' + escapeHtml(kvText) + escapeHtml(subText) + '</div>' +
          '</div>' +
          '<div style="display:flex; gap:2px; flex-shrink:0;">' +
            '<button class="btn-icon edit-gproj" data-type="' + type + '" data-index="' + idx + '" title="编辑">' + ICONS_HTML.edit + '</button>' +
            '<button class="btn-icon del-gproj" data-type="' + type + '" data-index="' + idx + '" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>' +
          '</div>';
        box.appendChild(div);
      });

      box.querySelectorAll('.edit-gproj').forEach(btn => btn.addEventListener('click', () => openGlobalProjModal(btn.dataset.type, parseInt(btn.dataset.index))));
      box.querySelectorAll('.del-gproj').forEach(btn => btn.addEventListener('click', async () => {
        const t = btn.dataset.type, i = parseInt(btn.dataset.index);
        const arr = t === 'worker' ? workerProjects : pageProjects;
        if (!confirm('确定删除全局项目 "' + arr[i].name + '" 吗？')) return;
        arr.splice(i, 1);
        await saveGlobalProjects();
      }));
    }

    function addProjKvRow(binding = '', name = '', action = 'keep') {
      const div = document.createElement('div');
      div.style.cssText = 'display:flex; gap:6px; margin-bottom:6px; align-items:center;';
      div.innerHTML =
        '<input type="text" class="pkv-binding" placeholder="KV变量(如KV)" value="' + escapeHtml(binding) + '" style="flex:2; font-size:12px; padding:6px;">' +
        '<input type="text" class="pkv-name" placeholder="KV仓库名称" value="' + escapeHtml(name) + '" style="flex:3; font-size:12px; padding:6px;">' +
        '<select class="pkv-action" style="flex:1; font-size:12px; padding:6px;">' +
          '<option value="keep"' + (action === 'keep' ? ' selected' : '') + '>保留</option>' +
          '<option value="clear"' + (action === 'clear' ? ' selected' : '') + '>清空</option>' +
        '</select>' +
        '<button type="button" class="btn-icon del-pkv" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>';
      div.querySelector('.del-pkv').addEventListener('click', () => div.remove());
      document.getElementById('editProjKvList').appendChild(div);
    }

    function addProjEnvRow(name = '', val = '', action = 'keep') {
      const div = document.createElement('div');
      div.style.cssText = 'display:flex; gap:6px; margin-bottom:6px; align-items:center;';
      div.innerHTML =
        '<input type="text" class="penv-name" placeholder="变量名(大写)" value="' + escapeHtml(name) + '" style="flex:2; font-size:12px; padding:6px;">' +
        '<input type="text" class="penv-val" placeholder="变量值" value="' + escapeHtml(val) + '" style="flex:3; font-size:12px; padding:6px;">' +
        '<select class="penv-act" style="flex:1; font-size:12px; padding:6px;">' +
          '<option value="keep"' + (action === 'keep' ? ' selected' : '') + '>同名保留</option>' +
          '<option value="replace"' + (action === 'replace' ? ' selected' : '') + '>同名覆盖</option>' +
        '</select>' +
        '<button type="button" class="btn-icon del-penv" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>';
      div.querySelector('.del-penv').addEventListener('click', () => div.remove());
      document.getElementById('editProjEnvList').appendChild(div);
    }

    function openGlobalProjModal(type, index) {
      const list = type === 'worker' ? workerProjects : pageProjects;
      const isEdit = typeof index === 'number' && index >= 0;
      const p = isEdit ? list[index] : { id: '', name: '', codeUrl: '', subdomain: '', kvs: [], envs: [], show: true };

      document.getElementById('projModalTitle').textContent = (isEdit ? '编辑全局 ' : '新增全局 ') + (type === 'worker' ? 'Worker' : 'Pages');
      document.getElementById('editProjType').value = type;
      document.getElementById('editProjId').value = p.id || '';
      document.getElementById('editProjName').value = p.name || '';
      document.getElementById('editProjUrl').value = p.codeUrl || '';
      document.getElementById('editProjSubdomain').value = p.subdomain || '';
      document.getElementById('editProjShow').checked = p.show !== false;

      const kvListEl = document.getElementById('editProjKvList');
      kvListEl.innerHTML = '';
      const normKvs = normalizeKvConfigs(p.kvs, p.kvName, p.kvAction, p.kvBinding);
      normKvs.forEach(k => addProjKvRow(k.binding, k.name, k.action));

      const envListEl = document.getElementById('editProjEnvList');
      envListEl.innerHTML = '';
      if (Array.isArray(p.envs)) p.envs.forEach(e => addProjEnvRow(e.name, e.value, e.action));

      document.getElementById('globalProjModal').classList.add('active');
    }

    document.getElementById('btnAddGlobalWorker').addEventListener('click', () => openGlobalProjModal('worker', -1));
    document.getElementById('btnAddGlobalPage').addEventListener('click', () => openGlobalProjModal('page', -1));
    document.getElementById('btnCancelProj').addEventListener('click', () => document.getElementById('globalProjModal').classList.remove('active'));
    document.getElementById('btnAddProjKv').addEventListener('click', () => addProjKvRow());
    document.getElementById('btnAddProjEnv').addEventListener('click', () => addProjEnvRow());

    document.getElementById('btnSaveProj').addEventListener('click', async () => {
      const type = document.getElementById('editProjType').value;
      const name = document.getElementById('editProjName').value.trim();
      if (!name) return alert('请填写项目名称');

      const kvs = [];
      document.querySelectorAll('#editProjKvList > div').forEach(row => {
        const binding = row.querySelector('.pkv-binding').value.trim();
        const kvRepo = row.querySelector('.pkv-name').value.trim();
        const action = row.querySelector('.pkv-action').value;
        if (kvRepo || binding) kvs.push({ binding, name: kvRepo, action });
      });

      const envs = [];
      document.querySelectorAll('#editProjEnvList > div').forEach(row => {
        const eName = row.querySelector('.penv-name').value.trim();
        const eVal = row.querySelector('.penv-val').value.trim();
        const eAct = row.querySelector('.penv-act').value;
        if (eName) envs.push({ name: eName, value: eVal, action: eAct });
      });

      const existingId = document.getElementById('editProjId').value.trim();
      const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };
      const item = {
        id: existingId || ((type === 'worker' ? 'w_' : 'p_') + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
        name,
        codeUrl: document.getElementById('editProjUrl').value.trim(),
        subdomain: document.getElementById('editProjSubdomain').value.trim(),
        kvs,
        kvBinding: firstKv.binding,
        kvName: firstKv.name,
        kvAction: firstKv.action,
        envs,
        show: document.getElementById('editProjShow').checked
      };

      const targetList = type === 'worker' ? workerProjects : pageProjects;
      const idx = targetList.findIndex(x => x.id === item.id);
      if (idx >= 0) targetList[idx] = item; else targetList.push(item);

      document.getElementById('globalProjModal').classList.remove('active');
      await saveGlobalProjects();
    });

    async function saveGlobalProjects() {
      await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workerProjects, pageProjects, projectGroups })
      });
      renderAll();
    }

    // ==================== 缺省前缀设置 ====================
    function addPrefixRow(val = '', isDefault = false) {
      const container = document.getElementById('prefixListContainer');
      const row = document.createElement('div');
      row.className = 'prefix-row' + (isDefault ? ' is-default' : '');
      row.innerHTML =
        '<label style="display:flex; align-items:center; gap:4px; font-size:12px; margin:0; cursor:pointer; white-space:nowrap;">' +
          '<input type="radio" name="defaultPrefixRadio" class="pref-radio"' + (isDefault ? ' checked' : '') + '> 默认' +
        '</label>' +
        '<input type="text" class="pref-input" placeholder="例如：https://raw.githubusercontent.com/user/repo/main/" value="' + escapeHtml(val) + '">' +
        '<button type="button" class="btn-secondary set-pref-def" style="padding:4px 8px; font-size:11px;">设为缺省</button>' +
        '<button type="button" class="btn-icon del-pref" style="color:#e74c3c;" title="删除">' + ICONS_HTML.del + '</button>';

      const radio = row.querySelector('.pref-radio');
      const refreshDefaultStyles = () => {
        container.querySelectorAll('.prefix-row').forEach(r => {
          const checked = r.querySelector('.pref-radio').checked;
          r.classList.toggle('is-default', checked);
        });
      };
      radio.addEventListener('change', refreshDefaultStyles);
      row.querySelector('.set-pref-def').addEventListener('click', () => {
        radio.checked = true;
        refreshDefaultStyles();
      });
      row.querySelector('.del-pref').addEventListener('click', () => {
        const wasChecked = radio.checked;
        row.remove();
        const firstRadio = container.querySelector('.pref-radio');
        if (wasChecked && firstRadio) firstRadio.checked = true;
        refreshDefaultStyles();
      });

      container.appendChild(row);
    }

    document.getElementById('btnPrefix').addEventListener('click', () => {
      const container = document.getElementById('prefixListContainer');
      container.innerHTML = '';
      const list = [...currentPrefixes];
      if (currentDefaultPrefix && !list.includes(currentDefaultPrefix)) {
        list.unshift(currentDefaultPrefix);
      }
      if (list.length === 0) {
        addPrefixRow('', true);
      } else {
        list.forEach((p, i) => {
          const isDef = currentDefaultPrefix ? (p === currentDefaultPrefix) : (i === 0);
          addPrefixRow(p, isDef);
        });
      }
      document.getElementById('prefixModal').classList.add('active');
    });

    document.getElementById('btnAddPrefixRow').addEventListener('click', () => addPrefixRow('', false));
    document.getElementById('btnCancelPrefix').addEventListener('click', () => document.getElementById('prefixModal').classList.remove('active'));

    document.getElementById('btnSavePrefix').addEventListener('click', async () => {
      const container = document.getElementById('prefixListContainer');
      const prefixes = [];
      let chosenDefault = '';

      container.querySelectorAll('.prefix-row').forEach(row => {
        const norm = normalizePrefixSlash(row.querySelector('.pref-input').value);
        if (!norm) return;
        if (!prefixes.includes(norm)) prefixes.push(norm);
        if (row.querySelector('.pref-radio').checked) {
          chosenDefault = norm;
        }
      });

      if (prefixes.length > 0 && !chosenDefault) {
        chosenDefault = prefixes[0];
      }

      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPrefix: chosenDefault, prefixes })
      });
      const data = await res.json();
      if (data.success) {
        currentDefaultPrefix = data.defaultPrefix || '';
        currentPrefixes = Array.isArray(data.prefixes) ? data.prefixes : [];
        document.getElementById('prefixModal').classList.remove('active');
        alert('缺省前缀已保存！');
      } else {
        alert(data.error || '保存失败');
      }
    });

    // ==================== 备份与导入导出 ====================
    document.getElementById('btnBackup').addEventListener('click', () => { document.getElementById('backupModal').classList.add('active'); loadBackups(); });
    document.getElementById('btnCloseBackup').addEventListener('click', () => document.getElementById('backupModal').classList.remove('active'));

    async function loadBackups() {
      const box = document.getElementById('backupList'); box.innerHTML = '加载中...';
      const res = await fetch('/api/accounts/backup'); const data = await res.json();
      if (data.success) {
        box.innerHTML = data.backups.length ? data.backups.map(k =>
          '<div class="backup-item"><span>' + escapeHtml(k) + '</span><button class="btn-primary restore-btn" data-key="' + escapeHtml(k) + '" style="padding:4px 10px; font-size:12px;">恢复</button></div>'
        ).join('') : '<div style="text-align:center; color:#94a3b8; font-size:13px;">暂无备份记录</div>';
        document.querySelectorAll('.restore-btn').forEach(b => b.addEventListener('click', async function () {
          if (!confirm('恢复将覆盖当前账号与项目配置，确定？')) return;
          const r = await fetch('/api/accounts/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: this.dataset.key }) });
          if ((await r.json()).success) { alert('恢复成功！'); document.getElementById('backupModal').classList.remove('active'); loadData(); }
        }));
      }
    }

    document.getElementById('btnCreateBackup').addEventListener('click', async () => {
      const r = await fetch('/api/accounts/backup', { method: 'POST' }); const d = await r.json();
      if (d.success) { alert('备份成功: ' + d.key); loadBackups(); } else alert(d.error || '备份失败');
    });

    document.getElementById('btnExport').addEventListener('click', () => { window.location.href = '/api/accounts/export'; });
    document.getElementById('btnImport').addEventListener('click', () => document.getElementById('importFile').click());
    document.getElementById('importFile').addEventListener('change', async function () {
      if (!this.files.length) return;
      const text = await this.files[0].text();
      try {
        const json = JSON.parse(text);
        if (!confirm('导入将覆盖现有 KV 数据，确定继续？')) return;
        const r = await fetch('/api/accounts/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });
        if ((await r.json()).success) { alert('导入成功！'); loadData(); } else alert('导入失败');
      } catch { alert('无效的 JSON 文件'); }
      this.value = '';
    });

    loadData();
  </script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录</title><style>${GLOBAL_STYLE}
    .top-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; }
    .top-bar-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .filter-input { width: 220px !important; padding: 8px 12px !important; font-size: 13px !important; }
    .filter-select { width: auto !important; padding: 8px 12px !important; font-size: 13px !important; }
    .btn-sm { padding: 8px 14px; font-size: 13px; }
    .btn-secondary { background: #f8fafc; border: 1px solid var(--border); color: var(--text); }
    .btn-secondary:hover { background: #f1f5f9; border-color: #cbd5e1; }

    .table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; background: #fff; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; min-width: 1260px; }
    th {
      background: #f8fafc; color: #334155; font-weight: 600; text-align: left;
      padding: 11px 12px; border-bottom: 1px solid var(--border); white-space: nowrap;
    }
    td {
      padding: 10px 12px; border-bottom: 1px solid #f1f5f9; color: #334155;
      vertical-align: top; line-height: 1.5; word-break: break-all;
    }
    tr:last-child td { border-bottom: none; }
    tr:hover td { background: #fafbfc; }

    .status-pill {
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; white-space: nowrap;
    }
    .status-ok { background: #dcfce7; color: #15803d; }
    .status-fail { background: #fee2e2; color: #b91c1c; }

    .method-pill {
      display: inline-block; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 600; white-space: nowrap;
    }
    .method-worker { background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; }
    .method-pages { background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }

    .kv-item-line { margin-bottom: 3px; }
    .kv-item-line:last-child { margin-bottom: 0; }
    .kv-badge-new {
      display: inline-block; font-size: 10px; padding: 1px 5px; border-radius: 4px;
      background: #fef3c7; color: #b45309; border: 1px solid #fde68a; margin-left: 4px; font-weight: 600;
    }
    .kv-badge-old {
      display: inline-block; font-size: 10px; padding: 1px 5px; border-radius: 4px;
      background: #f1f5f9; color: #64748b; margin-left: 4px;
    }
    .env-item-line { margin-bottom: 2px; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 11.5px; }
    .env-item-line:last-child { margin-bottom: 0; }

    .btn-log {
      padding: 4px 9px; font-size: 11.5px; border-radius: 6px;
      background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; white-space: nowrap;
    }
    .btn-log:hover { background: #e2e8f0; color: var(--primary); border-color: var(--primary); }

    .empty-tip { text-align: center; padding: 36px 16px; color: #94a3b8; font-size: 13px; }
  </style></head><body>
  <div class="container" style="max-width: 1380px;">
    <div class="card">
      <h2>📜 部署历史记录</h2>

      <div class="top-bar">
        <div class="top-bar-left">
          <input type="text" id="searchInput" class="filter-input" placeholder="搜索服务器、项目、KV、环境变量、域名...">
          <select id="statusFilter" class="filter-select">
            <option value="">全部状态</option>
            <option value="成功">仅成功</option>
            <option value="失败">仅失败</option>
          </select>
          <select id="methodFilter" class="filter-select">
            <option value="">全部方式</option>
            <option value="Worker">Worker</option>
            <option value="Pages">Pages</option>
          </select>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button id="btnRefresh" class="btn-secondary btn-sm">🔄 刷新</button>
          <button id="btnClearRecords" class="btn-danger btn-sm">🗑️ 清空记录</button>
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width: 138px;">部署时间</th>
              <th style="width: 72px;">状态</th>
              <th style="width: 150px;">服务器</th>
              <th style="width: 76px;">部署方式</th>
              <th style="width: 120px;">项目名称</th>
              <th style="width: 215px;">KV仓库 (KV变量 / 仓库 / 操作)</th>
              <th style="width: 195px;">环境变量 (ENV)</th>
              <th style="width: 82px;">项目子域名</th>
              <th style="width: 165px;">自定义域名</th>
              <th style="width: 165px;">CF域名</th>
              <th style="width: 155px;">源地址</th>
              <th style="width: 82px;">触发方式</th>
              <th style="width: 68px;">耗时</th>
              <th style="width: 72px;">日志</th>
            </tr>
          </thead>
          <tbody id="recordsTbody">
            <tr><td colspan="14" class="empty-tip">加载中...</td></tr>
          </tbody>
        </table>
      </div>

      <div class="nav-links">
        <a href="/dashboard">📋 常用部署</a>
        <a href="/accounts">⚙️ 账户设置</a>
        <a href="/">🏠 返回主页</a>
        <a href="/logout" class="danger-link">🚪 退出登录</a>
      </div>
    </div>
  </div>

  <div id="logModal" class="modal">
    <div class="modal-content" style="max-width: 760px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <h3 id="logModalTitle" style="font-size:16px;">部署详细日志</h3>
        <button id="btnCloseLogModal" class="btn-secondary btn-sm">关闭</button>
      </div>
      <textarea id="modalLogText" readonly style="height: 380px;"></textarea>
    </div>
  </div>

  <script>
    let allRecords = [];

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function renderKvCell(rec) {
      const items = Array.isArray(rec.kvItems) ? rec.kvItems : [];
      if (items.length > 0) {
        return items.map(k => {
          const varName = k.name || '(未绑定变量)';
          const repoName = k.repo || '(未指定仓库)';
          const badge = k.isNew
            ? '<span class="kv-badge-new">' + escapeHtml(k.action || '操作') + '</span>'
            : '<span class="kv-badge-old">原有</span>';
          return '<div class="kv-item-line"><strong>' + escapeHtml(varName) + '</strong> → ' + escapeHtml(repoName) + badge + '</div>';
        }).join('');
      }
      const fallbackParts = [];
      if (rec.kvVar) fallbackParts.push('变量: ' + rec.kvVar);
      if (rec.kvRepo) fallbackParts.push('仓库: ' + rec.kvRepo);
      return fallbackParts.length > 0 ? escapeHtml(fallbackParts.join(' / ')) : '<span style="color:#94a3b8;">-</span>';
    }

    function renderEnvCell(rec) {
      const items = Array.isArray(rec.envItems) ? rec.envItems : [];
      if (items.length > 0) {
        return items.map(e => {
          const valDisp = (e.value === undefined || e.value === null || e.value === '') ? '(空)' : String(e.value);
          return '<div class="env-item-line"><strong>' + escapeHtml(e.name) + '</strong> = ' + escapeHtml(valDisp) + '</div>';
        }).join('');
      }
      if (rec.envVars || rec.envValues) {
        return escapeHtml((rec.envVars || '') + (rec.envValues ? ' = ' + rec.envValues : ''));
      }
      return '<span style="color:#94a3b8;">-</span>';
    }

    function renderRecords() {
      const kw = (document.getElementById('searchInput').value || '').trim().toLowerCase();
      const statusVal = document.getElementById('statusFilter').value;
      const methodVal = document.getElementById('methodFilter').value;
      const tbody = document.getElementById('recordsTbody');

      const filtered = allRecords.filter(r => {
        if (statusVal && r.status !== statusVal) return false;
        if (methodVal && r.method !== methodVal) return false;
        if (!kw) return true;
        const kvText = (Array.isArray(r.kvItems) ? r.kvItems.map(k => (k.name || '') + ' ' + (k.repo || '') + ' ' + (k.action || '')).join(' ') : '') + ' ' + (r.kvVar || '') + ' ' + (r.kvRepo || '');
        const envText = (Array.isArray(r.envItems) ? r.envItems.map(e => (e.name || '') + ' ' + (e.value || '')).join(' ') : '') + ' ' + (r.envVars || '') + ' ' + (r.envValues || '');
        const haystack = [
          r.time, r.status, r.server, r.method, r.projectName,
          kvText, envText, r.subdomain, r.customDomains, r.cfDomain,
          r.sourceUrl, r.triggerSource
        ].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(kw);
      });

      if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="14" class="empty-tip">暂无符合条件的部署记录</td></tr>';
        return;
      }

      tbody.innerHTML = filtered.map((r) => {
        const realIdx = allRecords.indexOf(r);
        const statusClass = r.status === '成功' ? 'status-ok' : 'status-fail';
        const methodClass = r.method === 'Worker' ? 'method-worker' : 'method-pages';
        return '<tr>' +
          '<td style="white-space:nowrap;">' + escapeHtml(r.time || '-') + '</td>' +
          '<td><span class="status-pill ' + statusClass + '">' + escapeHtml(r.status || '-') + '</span></td>' +
          '<td>' + escapeHtml(r.server || '-') + '</td>' +
          '<td><span class="method-pill ' + methodClass + '">' + escapeHtml(r.method || '-') + '</span></td>' +
          '<td><strong>' + escapeHtml(r.projectName || '-') + '</strong></td>' +
          '<td>' + renderKvCell(r) + '</td>' +
          '<td>' + renderEnvCell(r) + '</td>' +
          '<td>' + (r.subdomain ? escapeHtml(r.subdomain) : '<span style="color:#94a3b8;">-</span>') + '</td>' +
          '<td>' + (r.customDomains ? escapeHtml(r.customDomains) : '<span style="color:#94a3b8;">-</span>') + '</td>' +
          '<td>' + (r.cfDomain ? escapeHtml(r.cfDomain) : '<span style="color:#94a3b8;">-</span>') + '</td>' +
          '<td>' + (r.sourceUrl ? escapeHtml(r.sourceUrl) : '<span style="color:#94a3b8;">-</span>') + '</td>' +
          '<td>' + escapeHtml(r.triggerSource || '-') + '</td>' +
          '<td style="white-space:nowrap;">' + escapeHtml(r.duration || '-') + '</td>' +
          '<td><button class="btn-log view-log-btn" data-idx="' + realIdx + '">查看</button></td>' +
        '</tr>';
      }).join('');

      document.querySelectorAll('.view-log-btn').forEach(btn => {
        btn.addEventListener('click', function () {
          const rec = allRecords[parseInt(this.dataset.idx)];
          if (!rec) return;
          document.getElementById('logModalTitle').textContent = '部署日志 - ' + (rec.projectName || '') + ' (' + (rec.time || '') + ')';
          const logsArr = Array.isArray(rec.logs) && rec.logs.length > 0 ? rec.logs : ['暂无详细日志'];
          document.getElementById('modalLogText').value = logsArr.join('\\n');
          document.getElementById('logModal').classList.add('active');
        });
      });
    }

    async function loadRecords() {
      const res = await fetch('/api/records');
      const data = await res.json();
      if (data.success) {
        allRecords = Array.isArray(data.records) ? data.records : [];
        renderRecords();
      }
    }

    document.getElementById('searchInput').addEventListener('input', renderRecords);
    document.getElementById('statusFilter').addEventListener('change', renderRecords);
    document.getElementById('methodFilter').addEventListener('change', renderRecords);
    document.getElementById('btnRefresh').addEventListener('click', loadRecords);

    document.getElementById('btnClearRecords').addEventListener('click', async () => {
      if (!confirm('确定要清空所有部署历史记录吗？此操作不可恢复。')) return;
      const res = await fetch('/api/records', { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        allRecords = [];
        renderRecords();
      } else {
        alert(data.error || '清空失败');
      }
    });

    document.getElementById('btnCloseLogModal').addEventListener('click', () => {
      document.getElementById('logModal').classList.remove('active');
    });

    loadRecords();
  </script>
</body></html>`;
}
