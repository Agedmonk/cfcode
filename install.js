const CURRENT_VERSION = "1.5.202612041338"; // 当前版本号，置于顶部方便随时修改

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
    if (path === "/api/accounts/usage-aliases" && request.method === "POST") return handleSaveUsageAliases(request, env);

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

function getActiveApiToken(acc) {
  if (!acc) return "";
  const list = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  const active = list.find(t => t.active) || list[0];
  return active ? active.value : (acc.token || "");
}

function resolveAccountDeployToken(acc) {
  if (!acc) return "";
  if (acc.deployTokenId === "__other__") {
    return String(acc.tempDeployToken || "").trim();
  }
  const tokens = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  if (acc.deployTokenId) {
    const found = tokens.find(t => t.id === acc.deployTokenId);
    if (found && found.value) return found.value;
  }
  return getActiveApiToken(acc);
}

function resolveAccountQueryToken(acc) {
  if (!acc) return "";
  if (acc.queryTokenId === "__other__") {
    return String(acc.tempQueryToken || "").trim();
  }
  const tokens = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  if (acc.queryTokenId) {
    const found = tokens.find(t => t.id === acc.queryTokenId);
    if (found && found.value) return found.value;
  }
  return getActiveApiToken(acc);
}

function normalizeUsageAliasesMap(rawAliases) {
  const map = {};
  if (rawAliases && typeof rawAliases === "object" && !Array.isArray(rawAliases)) {
    Object.entries(rawAliases).forEach(([k, v]) => {
      const key = String(k || "").trim();
      const val = String(v ?? "").trim();
      if (key && val) map[key] = val;
    });
  }
  return map;
}

// ==================== 用量查询与项目别名解析（参考 worker用量仪表板.js） ====================
async function fetchCfProjectMap(accountId, apiToken) {
  const headers = {
    'Authorization': `Bearer ${apiToken}`,
    'Content-Type': 'application/json'
  };
  const map = {};

  const fetchAll = async (baseUrl) => {
    let page = 1;
    let all = [];
    while (true) {
      try {
        const res = await fetchWithTimeout(`${baseUrl}&page=${page}`, { headers }, 12000);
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
      } catch (e) {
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
  } catch (e) {
    console.error("拉取项目列表失败:", e);
  }
  return map;
}

function resolveUsageProjectName(rawName, projectMap, aliasMap) {
  if (!rawName) return "未知项目";

  if (aliasMap && aliasMap[rawName]) return aliasMap[rawName];

  const nameStr = String(rawName);

  if (projectMap) {
    if (projectMap[nameStr]) return projectMap[nameStr];

    const m = nameStr.match(/(\d{4,})/);
    if (m && projectMap[m[1]]) {
      const envLabel = nameStr.endsWith('-preview') ? " (预览)" : (nameStr.endsWith('-production') ? " (生产)" : "");
      return projectMap[m[1]] + envLabel;
    }

    if (nameStr.includes('--')) {
      const parts = nameStr.split('--');
      const slugWithEnv = parts[parts.length - 1];
      let cleanSlug = slugWithEnv;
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

async function fetchAccountUsageStats(userId, apiKey, aliasMap = {}, rawOnly = false) {
  const defaultReturn = {
    workerCount: null,
    pagesCount: null,
    totalCount: null,
    workersDetails: [],
    pagesDetails: [],
    debugInfo: ""
  };
  if (!userId || !apiKey) return defaultReturn;

  const now = new Date();
  const startOfTodayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0)).toISOString();
  const endTimeUtc = now.toISOString();

  const fetchGQL = async (q) => {
    try {
      const res = await fetchWithTimeout('https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({ query: q })
      }, 15000);
      return await res.json();
    } catch (e) {
      return { errors: [{ message: e.message }] };
    }
  };

  const queryTotals = `
    query {
      viewer {
        accounts(filter: {accountTag: "${userId}"}) {
          pages: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { sum { requests } }
          workers: workersInvocationsAdaptive(limit: 10000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { sum { requests } }
        }
      }
    }
  `;

  const [resTotals, projectMap] = await Promise.all([
    fetchGQL(queryTotals),
    rawOnly ? Promise.resolve({}) : fetchCfProjectMap(userId, apiKey)
  ]);

  if (resTotals.errors || !resTotals.data) {
    return { ...defaultReturn, debugInfo: "基础查询失败" };
  }

  const acc = resTotals.data.viewer?.accounts?.[0];
  const sum = (a) => a?.reduce((t, i) => t + (i?.sum?.requests || 0), 0) || 0;

  const workerCount = sum(acc?.workers);
  const pagesCount = sum(acc?.pages);
  const totalCount = workerCount + pagesCount;

  let workersData = [];
  let pagesData = [];
  const debugErrors = [];

  if (workerCount > 0) {
    let resW = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: workersInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    if (resW.errors) {
      resW = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: workersInvocationsGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    }
    if (resW.errors) {
      debugErrors.push("Worker明细受限");
    } else if (resW.data?.viewer?.accounts?.[0]?.details) {
      workersData = resW.data.viewer.accounts[0].details;
    }
  }

  if (pagesCount > 0) {
    let resP = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { projectName } sum { requests } } } } }`);
    if (resP.errors || !resP.data?.viewer?.accounts?.[0]?.details) {
      resP = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    }
    if (resP.errors) {
      debugErrors.push("Pages明细受限");
    } else if (resP.data?.viewer?.accounts?.[0]?.details) {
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
      pagesDetails.push({
        rawName: raw,
        name: rawOnly ? raw : resolveUsageProjectName(raw, projectMap, aliasMap),
        count: d?.sum?.requests || 0
      });
    });
  }

  if (workersData.length > 0) {
    workersData.forEach(d => {
      const raw = d?.dimensions?.scriptName || '未知_Worker';
      if (raw.startsWith('pages-worker--')) {
        if (!processedPages.has(raw)) {
          processedPages.add(raw);
          pagesDetails.push({
            rawName: raw,
            name: rawOnly ? raw : resolveUsageProjectName(raw, projectMap, aliasMap),
            count: d?.sum?.requests || 0
          });
        }
      } else {
        workersDetails.push({
          rawName: raw,
          name: rawOnly ? raw : resolveUsageProjectName(raw, projectMap, aliasMap),
          count: d?.sum?.requests || 0
        });
      }
    });
  }

  workersDetails = workersDetails.filter(d => d.count > 0).sort((a, b) => b.count - a.count);
  pagesDetails = pagesDetails.filter(d => d.count > 0).sort((a, b) => b.count - a.count);

  return {
    workerCount,
    pagesCount,
    totalCount,
    workersDetails,
    pagesDetails,
    debugInfo: debugErrors.join(" | ")
  };
}

async function handleGetUsage(url, env) {
  try {
    const data = await getStoredData(env);
    const targetIdentifier = String(url.searchParams.get("identifier") || "").trim();
    const targetAccountId = String(url.searchParams.get("accountId") || "").trim();
    const rawOnly = url.searchParams.get("raw") === "1";

    const list = (data.accounts || []).filter(acc => {
      if (targetIdentifier) return acc.identifier === targetIdentifier;
      if (targetAccountId) return acc.accountId === targetAccountId;
      return acc.show !== false;
    });

    const items = await Promise.all(list.map(async (acc) => {
      const qToken = resolveAccountQueryToken(acc);
      const aliases = normalizeUsageAliasesMap(acc.usageAliases);
      const stats = await fetchAccountUsageStats(acc.accountId, qToken, rawOnly ? {} : aliases, rawOnly);
      return {
        identifier: acc.identifier,
        accountId: acc.accountId,
        quota: DAILY_REQUEST_QUOTA,
        hasQueryToken: !!qToken,
        usage: stats
      };
    }));

    return new Response(JSON.stringify({ success: true, quota: DAILY_REQUEST_QUOTA, items }), {
      headers: { "Content-Type": "application/json;charset=UTF-8" }
    });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), {
      status: 500, headers: { "Content-Type": "application/json;charset=UTF-8" }
    });
  }
}

async function handleSaveUsageAliases(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const identifier = String(body.identifier || "").trim();
    const aliases = normalizeUsageAliasesMap(body.usageAliases);
    if (!identifier) {
      return new Response(JSON.stringify({ success: false, error: "缺少组标识名称" }), {
        status: 400, headers: { "Content-Type": "application/json" }
      });
    }
    const data = await getStoredData(env);
    const idx = (data.accounts || []).findIndex(a => a.identifier === identifier);
    if (idx < 0) {
      return new Response(JSON.stringify({ success: false, error: "未找到对应服务器组" }), {
        status: 404, headers: { "Content-Type": "application/json" }
      });
    }
    data.accounts[idx].usageAliases = aliases;
    await env.KV.put(ACCOUNTS_KEY, JSON.stringify(data));
    return new Response(JSON.stringify({ success: true, usageAliases: aliases }), {
      headers: { "Content-Type": "application/json" }
    });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), {
      status: 500, headers: { "Content-Type": "application/json" }
    });
  }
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
      const activeTok = tokens.find(t => t.active) || tokens[0];
      let domains = normalizeCustomDomainsList(a.customDomains);
      if (domains.length === 0 && a.domain) {
        domains = String(a.domain).split(/[\s,;，；]+/).map(s => s.trim()).filter(Boolean).map((d, idx) => ({
          id: `dom_mig_${idx}`,
          domain: d.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase(),
          show: true
        }));
      }
      const deployTokenId = String(a.deployTokenId || (activeTok ? activeTok.id : "")).trim();
      const queryTokenId = String(a.queryTokenId || (activeTok ? activeTok.id : "")).trim();
      const tempDeployToken = String(a.tempDeployToken || "").trim();
      const tempQueryToken = String(a.tempQueryToken || "").trim();

      return {
        ...a,
        description: String(a.description || "").trim(),
        cfAccount: String(a.cfAccount || "").trim(),
        cfPassword: String(a.cfPassword || ""),
        emailPassword: String(a.emailPassword || ""),
        apiKey: String(a.apiKey || "").trim(),
        apiTokens: tokens,
        deployTokenId,
        tempDeployToken,
        queryTokenId,
        tempQueryToken,
        usageAliases: normalizeUsageAliasesMap(a.usageAliases),
        token: activeTok ? activeTok.value : (a.token || ""),
        customDomains: domains,
        domain: domains.filter(d => d.show).map(d => d.domain).join(", "),
        cfDomain: a.cfDomain === true
      };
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
  const resolvedToken = p.token || (matchedAcc ? resolveAccountDeployToken(matchedAcc) : "");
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
  const resolvedToken = q.get("token") || (matchedAcc ? resolveAccountDeployToken(matchedAcc) : "");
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
  const resolvedToken = b.apiToken || (matchedAcc ? resolveAccountDeployToken(matchedAcc) : "");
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
  const resolvedToken = b.apiToken || (matchedAcc ? resolveAccountDeployToken(matchedAcc) : "");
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
    body.token = activeTok ? activeTok.value : (body.token || "");
    body.deployTokenId = String(body.deployTokenId || (activeTok ? activeTok.id : "")).trim();
    body.queryTokenId = String(body.queryTokenId || (activeTok ? activeTok.id : "")).trim();
    body.tempDeployToken = String(body.tempDeployToken || "").trim();
    body.tempQueryToken = String(body.tempQueryToken || "").trim();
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
        if (!body.usageAliases && data.accounts[oldIdx].usageAliases) {
          body.usageAliases = data.accounts[oldIdx].usageAliases;
        }
        data.accounts[oldIdx] = body;
      } else {
        data.accounts.push(body);
      }
    } else {
      delete body.originalIdentifier;
      const idx = data.accounts.findIndex(a => a.identifier === body.identifier);
      if (idx >= 0) {
        if (!body.usageAliases && data.accounts[idx].usageAliases) {
          body.usageAliases = data.accounts[idx].usageAliases;
        }
        data.accounts[idx] = body;
      } else {
        data.accounts.push(body);
      }
    }
    body.usageAliases = normalizeUsageAliasesMap(body.usageAliases);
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
   - “账户信息”包含 CF 登录账号、CF 登录密码、对应邮箱登录密码、Account ID、API Key、API Token 区（支持增删改、排序、单选启用，标签显示当前使用的 Token 名称）及默认收起的“绑定的域名区”（支持增删改、排序与“显示”勾选）。
   - “域名设置”整合原组项目域名与 CF域名：勾选“显示”的域名可在“组项目域名”中多选设为“使用”（未选为“备用”）。
   - 部署时若项目子域名非空，会将项目子域名作为前部、所有“使用”的域名作为后部拼接为多个完整自定义域名并绑定（如子域 abc + xxx.com、yyy.com -> abc.xxx.com 与 abc.yyy.com）；若子域名为空则不绑定自定义域名。

3. 项目设置与默认折叠区块：
   - Worker 与 Pages 项目设置均支持“项目子域名设置”。
   - 账户信息、域名设置、默认组环境变量、附加项目分组、附加 Worker 项目、附加 Pages 项目等区块默认收起，点击展开/收起。</code></pre>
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

        const activeTok = (Array.isArray(targetAcc.apiTokens) && (targetAcc.apiTokens.find(t => t.active)?.value || targetAcc.apiTokens[0]?.value)) || targetAcc.token || '';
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

// ==================== 常用部署页面（集成今日用量条与明细展开） ====================
function getDashboardPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>常用部署</title><style>${GLOBAL_STYLE}
    .account-card { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 12px; overflow: hidden; background: #fff; }
    .account-header { background: #fafbfc; padding: 14px 16px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; border-bottom: 1px solid transparent; transition: 0.2s; }
    .account-header:hover { background: #f1f2f6; }
    .acc-header-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; cursor: pointer; flex: 1 1 220px; min-width: 0; }
    .acc-header-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }

    .usage-trigger-box { display: flex; align-items: center; gap: 8px; padding: 4px 10px; border-radius: 8px; border: 1px solid #e2e8f0; background: #fff; cursor: pointer; transition: 0.15s; user-select: none; }
    .usage-trigger-box:hover { border-color: var(--primary); background: #fff7ed; }
    .usage-bar-track { width: 112px; height: 10px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 99px; overflow: hidden; display: flex; flex-shrink: 0; }
    .usage-seg-worker { height: 100%; background: #10b981; transition: width 0.35s ease; }
    .usage-seg-pages { height: 100%; background: #3b82f6; transition: width 0.35s ease; }
    .usage-summary-txt { font-size: 11px; color: #334155; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .usage-detail-panel { display: none; background: #f8fafc; border-bottom: 1px solid var(--border); padding: 12px 16px; font-size: 12px; }
    .usage-detail-panel.active { display: block; }
    .usage-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 8px; }
    .usage-sub-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; }
    .usage-sub-title { font-weight: 600; font-size: 12px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; }
    .usage-item-row { display: flex; justify-content: space-between; align-items: center; padding: 3px 0; border-bottom: 1px dashed #f1f5f9; gap: 8px; }
    .usage-item-row:last-child { border-bottom: none; }

    .account-content { display: none; padding: 16px; border-top: 1px solid var(--border); }
    .account-content.active { display: block; }
    .account-header.active { border-bottom-color: var(--border); }

    .group-header-card { border: 1px solid #dbeafe; background: #eff6ff; border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    .group-title-area { display: flex; align-items: center; gap: 8px; cursor: pointer; user-select: none; flex: 1; }
    .group-body { padding-left: 10px; border-left: 2px solid #dbeafe; margin-bottom: 12px; }

    .item-row { display: flex; justify-content: space-between; align-items: center; padding: 12px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; transition: 0.2s; gap: 10px; flex-wrap: wrap; }
    .item-row:hover { border-color: #cbd5e1; background: #fafbfc; }
    .item-title { font-weight: 600; font-size: 14px; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .badge { display: inline-block; padding: 2px 6px; font-size: 11px; border-radius: 4px; font-weight: 500; }
    .badge-w { background: #fff7ed; color: #ea580c; border: 1px solid #ffedd5; }
    .badge-p { background: #eff6ff; color: #2563eb; border: 1px solid #dbeafe; }
    .badge-cf { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .badge-dom { background: #f3e8ff; color: #7e22ce; border: 1px solid #e9d5ff; }
    .badge-sub { background: #f0fdf4; color: #15803d; border: 1px solid #bbf7d0; }
    .badge-desc { background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0; }

    .top-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; gap: 8px; flex-wrap: wrap; }
    .btn-deploy-sm { padding: 6px 14px; font-size: 13px; border-radius: 6px; }
    .btn-deploy-group { padding: 6px 14px; font-size: 12px; border-radius: 6px; background: #2563eb; color: #fff; }
    .btn-deploy-group:hover { background: #1d4ed8; }
    .btn-deploy-all { padding: 6px 14px; font-size: 13px; border-radius: 6px; background: #10b981; color: #fff; }
    .btn-deploy-all:hover { background: #059669; }
    .btn-refresh-usage { padding: 8px 12px; font-size: 13px; border-radius: 8px; background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }
    .btn-refresh-usage:hover { background: #e2e8f0; }
    .btn-setting { padding: 8px 16px; background: #fff; border: 1px solid var(--border); border-radius: 8px; color: var(--text); text-decoration: none; font-size: 13px; font-weight: 500; }
    .btn-setting:hover { border-color: var(--primary); color: var(--primary); }

    .cf-monitor-bar { display: none; margin-bottom: 8px; padding: 8px 12px; border-radius: 6px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-bar.active { display: block; }
  </style></head><body>
  <div class="container" style="max-width: 740px;">
    <div class="card">
      <div class="top-bar">
        <h2 style="margin:0;">📋 常用部署</h2>
        <div style="display:flex; gap:8px; align-items:center;">
          <button type="button" id="btnRefreshAllUsage" class="btn-refresh-usage" title="刷新全部账户今日额度">📊 刷新用量</button>
          <a href="/accounts" class="btn-setting">⚙️ 账户设置</a>
        </div>
      </div>
      <div id="accountList"><p style="text-align:center;color:var(--text-light);padding:20px;">加载中...</p></div>
      <div style="margin-top: 20px;">
        <label style="font-size:13px; font-weight:500; display:block; margin-bottom:6px; color:var(--text-light);">部署日志</label>
        <div id="cfDomainMonitor" class="cf-monitor-bar"></div>
        <textarea id="logOutput" style="height:220px;" readonly placeholder="点击上方【部署】按钮开始任务..."></textarea>
      </div>
      <div class="nav-links"><a href="/">🏠 返回主页</a><a href="/records">📜 部署记录</a></div>
    </div>
  </div>
  <script>
    (function () {
      let cachedAccounts = [];
      let cachedWorkerProjects = [];
      let cachedPageProjects = [];
      let cachedProjectGroups = [];
      let usageCacheMap = {};
      let usageLoadingMap = {};
      let expandedUsageSet = new Set();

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

      function getAccountDomainsSummary(acc) {
        if (Array.isArray(acc.customDomains) && acc.customDomains.length > 0) {
          return acc.customDomains.filter(d => d && d.show).map(d => d.domain).join(', ');
        }
        return acc.domain || '';
      }

      function getAccountDeployToken(acc) {
        if (acc.deployTokenId === '__other__') return acc.tempDeployToken || '';
        const list = Array.isArray(acc.apiTokens) ? acc.apiTokens : [];
        if (acc.deployTokenId) {
          const found = list.find(t => t.id === acc.deployTokenId);
          if (found && found.value) return found.value;
        }
        const act = list.find(t => t.active) || list[0];
        return act ? act.value : (acc.token || '');
      }

      function fmtNum(n) {
        if (n === null || n === undefined || isNaN(n)) return '-';
        return Number(n).toLocaleString();
      }

      function renderUsageBadgeAndPanel(acc, idx) {
        const uEntry = usageCacheMap[acc.identifier];
        const isLoading = !!usageLoadingMap[acc.identifier];
        const quota = uEntry?.quota || 100000;
        const usage = uEntry?.usage;

        let wPct = 0, pPct = 0;
        let summaryText = isLoading ? '查询中...' : '点击查用量';
        let titleTip = '点击展开/收起今日请求用量明细 (UTC 0点至今)';

        if (usage && usage.totalCount !== null && usage.totalCount !== undefined) {
          const wCnt = Number(usage.workerCount || 0);
          const pCnt = Number(usage.pagesCount || 0);
          const tCnt = Number(usage.totalCount || 0);
          wPct = Math.min(100, (wCnt / quota) * 100);
          pPct = Math.min(Math.max(0, 100 - wPct), (pCnt / quota) * 100);
          const pctStr = ((tCnt / quota) * 100).toFixed(1);
          summaryText = fmtNum(tCnt) + ' / 10万 (' + pctStr + '%)';
          titleTip = 'Worker: ' + fmtNum(wCnt) + ' | Pages: ' + fmtNum(pCnt) + ' | 剩余: ' + fmtNum(Math.max(0, quota - tCnt));
        } else if (uEntry && uEntry.hasQueryToken === false) {
          summaryText = '未设查询Token';
        } else if (usage && usage.debugInfo) {
          summaryText = usage.debugInfo;
        }

        const barHtml = \`
          <div class="usage-trigger-box" onclick="event.stopPropagation(); toggleUsagePanel('\${escapeHtml(acc.identifier)}')" title="\${escapeHtml(titleTip)}">
            <div class="usage-bar-track">
              <div class="usage-seg-worker" style="width:\${wPct}%;"></div>
              <div class="usage-seg-pages" style="width:\${pPct}%;"></div>
            </div>
            <span class="usage-summary-txt">\${escapeHtml(summaryText)}</span>
          </div>
        \`;

        const isExpanded = expandedUsageSet.has(acc.identifier);
        let detailInner = '';
        if (isLoading && !usage) {
          detailInner = '<div style="color:#64748b;">正在向 Cloudflare GraphQL 查询今日请求用量...</div>';
        } else if (!usage || usage.totalCount === null || usage.totalCount === undefined) {
          detailInner = \`<div style="color:#64748b; display:flex; justify-content:space-between; align-items:center;">
            <span>\${uEntry && uEntry.hasQueryToken === false ? '请先在【账户设置】中为此服务器组配置“查询使用”API Token。' : '暂无用量数据（点击右侧刷新按钮重试）'}</span>
            <button type="button" class="btn-refresh-usage" style="padding:3px 8px; font-size:11px;" onclick="refreshSingleUsage('\${escapeHtml(acc.identifier)}')">🔄 重试</button>
          </div>\`;
        } else {
          const wCnt = Number(usage.workerCount || 0);
          const pCnt = Number(usage.pagesCount || 0);
          const tCnt = Number(usage.totalCount || 0);
          const remCnt = Math.max(0, quota - tCnt);

          const renderSubItems = (items, emptyTxt) => {
            if (!Array.isArray(items) || items.length === 0) {
              return \`<div style="color:#94a3b8; font-size:11px;">\${emptyTxt}</div>\`;
            }
            return items.map(it => \`
              <div class="usage-item-row">
                <span style="color:#334155; word-break:break-all;" title="原始标识: \${escapeHtml(it.rawName || it.name)}">\${escapeHtml(it.name)}</span>
                <span style="font-weight:600; color:#0f172a; font-variant-numeric:tabular-nums; flex-shrink:0;">\${fmtNum(it.count)}</span>
              </div>
            \`).join('');
          };

          detailInner = \`
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
                <span><span style="display:inline-block;width:9px;height:9px;background:#10b981;border-radius:2px;margin-right:4px;"></span>Worker: <strong>\${fmtNum(wCnt)}</strong></span>
                <span><span style="display:inline-block;width:9px;height:9px;background:#3b82f6;border-radius:2px;margin-right:4px;"></span>Pages: <strong>\${fmtNum(pCnt)}</strong></span>
                <span><span style="display:inline-block;width:9px;height:9px;background:#ffffff;border:1px solid #cbd5e1;border-radius:2px;margin-right:4px;"></span>剩余额度: <strong>\${fmtNum(remCnt)}</strong></span>
                <span style="color:#64748b;">合计: \${fmtNum(tCnt)} / \${fmtNum(quota)}</span>
              </div>
              <button type="button" class="btn-refresh-usage" style="padding:3px 8px; font-size:11px;" onclick="refreshSingleUsage('\${escapeHtml(acc.identifier)}')">🔄 刷新</button>
            </div>
            <div class="usage-detail-grid">
              <div class="usage-sub-card">
                <div class="usage-sub-title" style="color:#059669;"><span>⚡ Worker 项目明细</span><span>\${fmtNum(wCnt)}</span></div>
                \${renderSubItems(usage.workersDetails, '今日暂无 Worker 请求')}
              </div>
              <div class="usage-sub-card">
                <div class="usage-sub-title" style="color:#2563eb;"><span>📄 Pages 项目明细</span><span>\${fmtNum(pCnt)}</span></div>
                \${renderSubItems(usage.pagesDetails, '今日暂无 Pages 请求')}
              </div>
            </div>
          \`;
        }

        const panelHtml = \`<div id="usagePanel_\${idx}" class="usage-detail-panel \${isExpanded ? 'active' : ''}">\${detailInner}</div>\`;
        return { barHtml, panelHtml };
      }

      window.toggleUsagePanel = function(identifier) {
        if (expandedUsageSet.has(identifier)) {
          expandedUsageSet.delete(identifier);
        } else {
          expandedUsageSet.add(identifier);
          if (!usageCacheMap[identifier] && !usageLoadingMap[identifier]) {
            refreshSingleUsage(identifier);
          }
        }
        renderDashboardList();
      };

      window.refreshSingleUsage = async function(identifier) {
        usageLoadingMap[identifier] = true;
        renderDashboardList();
        try {
          const res = await fetch('/api/usage?identifier=' + encodeURIComponent(identifier));
          const data = await res.json();
          if (data.success && Array.isArray(data.items) && data.items[0]) {
            usageCacheMap[identifier] = data.items[0];
          }
        } catch (e) {
          console.error('查询用量失败', e);
        } finally {
          usageLoadingMap[identifier] = false;
          renderDashboardList();
        }
      };

      async function refreshAllAccountsUsage() {
        const visibleAccs = cachedAccounts.filter(a => a.show !== false);
        visibleAccs.forEach(a => { usageLoadingMap[a.identifier] = true; });
        renderDashboardList();
        try {
          const res = await fetch('/api/usage');
          const data = await res.json();
          if (data.success && Array.isArray(data.items)) {
            data.items.forEach(item => {
              usageCacheMap[item.identifier] = item;
            });
          }
        } catch (e) {
          console.error('批量查询用量失败', e);
        } finally {
          visibleAccs.forEach(a => { usageLoadingMap[a.identifier] = false; });
          renderDashboardList();
        }
      }

      document.getElementById('btnRefreshAllUsage').addEventListener('click', refreshAllAccountsUsage);

      function renderProjectRow(acc, item, type) {
        const isW = type === 'worker';
        const badgeHtml = isW ? '<span class="badge badge-w">Worker</span>' : '<span class="badge badge-p">Pages</span>';
        const subBadge = item.subdomain ? \`<span class="badge badge-sub">子域: \${escapeHtml(item.subdomain)}</span>\` : '';
        return \`
          <div class="item-row">
            <div style="flex:1; min-width:180px;">
              <div class="item-title">\${escapeHtml(item.name)} \${badgeHtml} \${subBadge}</div>
            </div>
            <button class="btn-primary btn-deploy-sm single-dep-btn"
              data-acc-id="\${escapeHtml(acc.identifier)}"
              data-type="\${type}"
              data-proj-id="\${escapeHtml(item.id)}">部署</button>
          </div>
        \`;
      }

      function renderDashboardList() {
        const container = document.getElementById('accountList');
        const visibleAccs = cachedAccounts.filter(a => a.show !== false);
        if (visibleAccs.length === 0) {
          container.innerHTML = '<p style="text-align:center;color:var(--text-light);padding:20px;">暂无可用账户，请前往【账户设置】添加。</p>';
          return;
        }

        const openAccSet = new Set();
        container.querySelectorAll('.account-content.active').forEach(el => openAccSet.add(el.id));

        let html = '';
        visibleAccs.forEach((acc, idx) => {
          const wIds = Array.isArray(acc.attachedWorkers) ? acc.attachedWorkers : [];
          const pIds = Array.isArray(acc.attachedPages) ? acc.attachedPages : [];
          const gIds = Array.isArray(acc.attachedGroups) ? acc.attachedGroups : [];

          const groupSections = [];
          const groupedWSet = new Set();
          const groupedPSet = new Set();

          gIds.forEach(gid => {
            const grp = cachedProjectGroups.find(g => g.id === gid);
            if (!grp) return;
            const grpWorkers = (grp.workerIds || [])
              .map(id => cachedWorkerProjects.find(w => w.id === id && w.show !== false))
              .filter(Boolean);
            const grpPages = (grp.pageIds || [])
              .map(id => cachedPageProjects.find(p => p.id === id && p.show !== false))
              .filter(Boolean);

            if (grpWorkers.length === 0 && grpPages.length === 0) return;
            grpWorkers.forEach(w => groupedWSet.add(w.id));
            grpPages.forEach(p => groupedPSet.add(p.id));
            groupSections.push({ grp, workers: grpWorkers, pages: grpPages });
          });

          const standaloneWorkers = wIds
            .filter(id => !groupedWSet.has(id))
            .map(id => cachedWorkerProjects.find(w => w.id === id && w.show !== false))
            .filter(Boolean);

          const standalonePages = pIds
            .filter(id => !groupedPSet.has(id))
            .map(id => cachedPageProjects.find(p => p.id === id && p.show !== false))
            .filter(Boolean);

          const totalCount = groupSections.reduce((sum, s) => sum + s.workers.length + s.pages.length, 0) + standaloneWorkers.length + standalonePages.length;
          if (totalCount === 0) return;

          const domStr = getAccountDomainsSummary(acc);
          const cfBadge = acc.cfDomain ? '<span class="badge badge-cf">CF域名:开</span>' : '';
          const domBadge = domStr ? \`<span class="badge badge-dom">使用域: \${escapeHtml(domStr)}</span>\` : '';
          const descBadge = acc.description ? \`<span class="badge badge-desc">\${escapeHtml(acc.description)}</span>\` : '';
          const { barHtml, panelHtml } = renderUsageBadgeAndPanel(acc, idx);
          const contentId = 'accContent_' + idx;
          const isOpen = openAccSet.has(contentId);

          html += \`
            <div class="account-card">
              <div class="account-header \${isOpen ? 'active' : ''}" data-target="\${contentId}">
                <div class="acc-header-left" onclick="toggleAccBox('\${contentId}', this.parentElement)">
                  <span>👤 <strong>\${escapeHtml(acc.identifier)}</strong> \${descBadge} \${cfBadge} \${domBadge}</span>
                </div>
                <div class="acc-header-right">
                  \${barHtml}
                  <button class="btn-deploy-all deploy-all-btn" data-acc-id="\${escapeHtml(acc.identifier)}">🚀 全部部署</button>
                  <span class="arrow" style="cursor:pointer;" onclick="toggleAccBox('\${contentId}', this.closest('.account-header'))">\${isOpen ? '▲' : '▼'}</span>
                </div>
              </div>
              \${panelHtml}
              <div id="\${contentId}" class="account-content \${isOpen ? 'active' : ''}">
          \`;

          groupSections.forEach((sec, gIdx) => {
            const grpBodyId = \`grpBody_\${idx}_\${gIdx}\`;
            html += \`
              <div class="group-header-card">
                <div class="group-title-area" onclick="toggleGroupBox('\${grpBodyId}', this)">
                  <span style="font-size:14px;">📁</span>
                  <strong style="font-size:13px; color:#1e3a8a;">\${escapeHtml(sec.grp.name)}</strong>
                  <span class="badge badge-p">共 \${sec.workers.length + sec.pages.length} 项</span>
                  <span class="grp-arrow" style="font-size:11px; color:#3b82f6;">▼</span>
                </div>
                <button class="btn-deploy-group deploy-group-btn"
                  data-acc-id="\${escapeHtml(acc.identifier)}"
                  data-grp-id="\${escapeHtml(sec.grp.id)}">⚡ 部署本组</button>
              </div>
              <div id="\${grpBodyId}" class="group-body">
            \`;
            sec.workers.forEach(w => { html += renderProjectRow(acc, w, 'worker'); });
            sec.pages.forEach(p => { html += renderProjectRow(acc, p, 'page'); });
            html += '</div>';
          });

          standaloneWorkers.forEach(w => { html += renderProjectRow(acc, w, 'worker'); });
          standalonePages.forEach(p => { html += renderProjectRow(acc, p, 'page'); });

          html += '</div></div>';
        });

        container.innerHTML = html || '<p style="text-align:center;color:var(--text-light);padding:20px;">暂无可用任务，请前往【账户设置】勾选关联项目或分组。</p>';
        bindEvents();
      }

      async function loadAccounts() {
        const res = await fetch('/api/accounts');
        const data = await res.json();
        cachedAccounts = data.accounts || [];
        cachedWorkerProjects = data.workerProjects || [];
        cachedPageProjects = data.pageProjects || [];
        cachedProjectGroups = data.projectGroups || [];
        renderDashboardList();
        refreshAllAccountsUsage();
      }

      window.toggleAccBox = function(contentId, headerEl) {
        const target = document.getElementById(contentId);
        if (!target) return;
        const isActive = target.classList.contains('active');
        target.classList.toggle('active', !isActive);
        headerEl.classList.toggle('active', !isActive);
        const arrow = headerEl.querySelector('.arrow');
        if (arrow) arrow.textContent = isActive ? '▼' : '▲';
      };

      window.toggleGroupBox = function(bodyId, titleEl) {
        const body = document.getElementById(bodyId);
        if (!body) return;
        const isHidden = body.style.display === 'none';
        body.style.display = isHidden ? 'block' : 'none';
        const arrow = titleEl.querySelector('.grp-arrow');
        if (arrow) arrow.textContent = isHidden ? '▼' : '▶';
      };

      function mergeEnvs(accEnvs, projEnvs) {
        const map = new Map();
        (accEnvs || []).forEach(e => { if (e && e.name) map.set(e.name, e); });
        (projEnvs || []).forEach(e => { if (e && e.name) map.set(e.name, e); });
        return Array.from(map.values());
      }

      function computeFullDomainsForProject(acc, projSubdomain) {
        const sub = String(projSubdomain || '').trim().replace(/^\\.+|\\.+$/g, '').toLowerCase();
        if (!sub) return [];
        let domains = [];
        if (Array.isArray(acc.customDomains) && acc.customDomains.length > 0) {
          domains = acc.customDomains.filter(d => d && d.show).map(d => d.domain);
        } else if (acc.domain) {
          domains = String(acc.domain).split(/[\\s,;，；]+/).map(s => s.trim()).filter(Boolean);
        }
        const res = [];
        domains.forEach(d => {
          const clean = String(d).replace(/^https?:\\/\\//i, '').replace(/^\\.+|\\.+$/g, '').toLowerCase();
          if (!clean) return;
          const full = clean.startsWith(sub + '.') ? clean : (sub + '.' + clean);
          if (!res.includes(full)) res.push(full);
        });
        return res;
      }

      async function deploySingleItem(acc, type, item, output, triggerSource = '常用部署') {
        const mergedEnvs = mergeEnvs(acc.envs, item.envs);
        const itemKvs = Array.isArray(item.kvs) && item.kvs.length > 0
          ? item.kvs
          : (item.kvName ? [{ binding: item.kvBinding || '', name: item.kvName, action: item.kvAction || 'keep' }] : []);
        const firstKv = itemKvs[0] || { binding: '', name: '', action: 'keep' };
        const serverLabel = acc.identifier + (acc.description ? ' - ' + acc.description : '') + ' (' + acc.accountId + ')';
        const fullDomains = computeFullDomainsForProject(acc, item.subdomain || '');
        const customDomainStr = fullDomains.join(', ');
        const deployToken = getAccountDeployToken(acc);

        const isW = type === 'worker';
        const url = isW ? '/api/deploy-worker' : '/api/deploy-pages';
        const payload = isW ? {
          accountId: acc.accountId,
          apiToken: deployToken,
          kvBinding: firstKv.binding || '',
          kvName: firstKv.name || '',
          kvAction: firstKv.action || 'keep',
          kvs: itemKvs,
          workerName: item.name,
          codeUrl: item.codeUrl || 'default',
          envs: mergedEnvs,
          subdomain: item.subdomain || '',
          customDomain: customDomainStr,
          cfDomain: acc.cfDomain === true,
          serverLabel,
          triggerSource
        } : {
          accountId: acc.accountId,
          apiToken: deployToken,
          kvBinding: firstKv.binding || '',
          kvName: firstKv.name || '',
          kvAction: firstKv.action || 'keep',
          kvs: itemKvs,
          projectName: item.name,
          zipUrl: item.codeUrl || 'default',
          envs: mergedEnvs,
          subdomain: item.subdomain || '',
          customDomain: customDomainStr,
          serverLabel,
          triggerSource
        };

        try {
          const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          const data = await res.json();
          output.value += (data.logs || []).join('\\n') + '\\n';
          output.scrollTop = output.scrollHeight;
          return data;
        } catch (err) {
          output.value += '[错误] ' + err.message + '\\n';
          output.scrollTop = output.scrollHeight;
          return { success: false, error: err.message };
        }
      }

      function bindEvents() {
        document.querySelectorAll('.single-dep-btn').forEach(btn => btn.addEventListener('click', async function (e) {
          e.stopPropagation();
          const acc = cachedAccounts.find(a => a.identifier === this.dataset.accId);
          const type = this.dataset.type;
          const projId = this.dataset.projId;
          const item = type === 'worker'
            ? cachedWorkerProjects.find(w => w.id === projId)
            : cachedPageProjects.find(p => p.id === projId);
          if (!acc || !item) return;

          updateMonitorBanner([]);
          const output = document.getElementById('logOutput');
          output.value = \`>>> 开始部署 [\${item.name}]...\\n\`;

          const data = await deploySingleItem(acc, type, item, output, '常用部署');
          const monitorLines = [];
          if (data.success) {
            if (type === 'worker' && acc.cfDomain && data.cfDomain) {
              monitorLines.push(\`🌐 [\${item.name}] CF域名已开启（Production 开启 / Preview 关闭）：\${data.cfDomain}\`);
            } else if (type === 'page' && data.cfDomain) {
              monitorLines.push(\`🌐 [\${item.name}] Pages 域名：\${data.cfDomain}\`);
            }
            if (Array.isArray(data.customDomains) && data.customDomains.length > 0) {
              monitorLines.push(\`🔗 [\${item.name}] 已绑定自定义域名：\${data.customDomains.join(', ')}\`);
            }
          }
          updateMonitorBanner(monitorLines);
        }));

        document.querySelectorAll('.deploy-group-btn').forEach(btn => btn.addEventListener('click', async function (e) {
          e.stopPropagation();
          const acc = cachedAccounts.find(a => a.identifier === this.dataset.accId);
          const grp = cachedProjectGroups.find(g => g.id === this.dataset.grpId);
          if (!acc || !grp) return;

          const tasks = [];
          (grp.workerIds || []).forEach(id => {
            const w = cachedWorkerProjects.find(x => x.id === id && x.show !== false);
            if (w) tasks.push({ type: 'worker', item: w });
          });
          (grp.pageIds || []).forEach(id => {
            const p = cachedPageProjects.find(x => x.id === id && x.show !== false);
            if (p) tasks.push({ type: 'page', item: p });
          });

          if (tasks.length === 0) return alert('该分组下暂无可部署的项目');
          if (!confirm(\`确定要一键部署 [\${acc.identifier}] 下的分组【\${grp.name}】（共 \${tasks.length} 个项目）吗？\`)) return;

          updateMonitorBanner([]);
          const output = document.getElementById('logOutput');
          output.value = \`=== ⚡ 开始分组部署 [\${acc.identifier} / \${grp.name}] (共 \${tasks.length} 项) ===\\n\\n\`;

          const monitorLines = [];
          for (let i = 0; i < tasks.length; i++) {
            const t = tasks[i];
            output.value += \`[\${i + 1}/\${tasks.length}] 部署 \${t.type === 'worker' ? 'Worker' : 'Pages'}: \${t.item.name}...\\n\`;
            output.scrollTop = output.scrollHeight;
            const data = await deploySingleItem(acc, t.type, t.item, output, \`分组部署:\${grp.name}\`);
            if (data.success) {
              if (t.type === 'worker' && acc.cfDomain && data.cfDomain) {
                monitorLines.push(\`🌐 [\${t.item.name}] CF域名已开启：\${data.cfDomain}\`);
              } else if (t.type === 'page' && data.cfDomain) {
                monitorLines.push(\`🌐 [\${t.item.name}] Pages 域名：\${data.cfDomain}\`);
              }
              if (Array.isArray(data.customDomains) && data.customDomains.length > 0) {
                monitorLines.push(\`🔗 [\${t.item.name}] 已绑定自定义域名：\${data.customDomains.join(', ')}\`);
              }
            }
            output.value += '----------------------------------------\\n\\n';
          }
          output.value += \`=== ✅ 分组【\${grp.name}】部署任务完成 ===\\n\`;
          output.scrollTop = output.scrollHeight;
          updateMonitorBanner(monitorLines);
        }));

        document.querySelectorAll('.deploy-all-btn').forEach(btn => btn.addEventListener('click', async function (e) {
          e.stopPropagation();
          const acc = cachedAccounts.find(a => a.identifier === this.dataset.accId);
          if (!acc) return;

          const taskMap = new Map();
          const gIds = Array.isArray(acc.attachedGroups) ? acc.attachedGroups : [];
          gIds.forEach(gid => {
            const grp = cachedProjectGroups.find(g => g.id === gid);
            if (!grp) return;
            (grp.workerIds || []).forEach(id => {
              const w = cachedWorkerProjects.find(x => x.id === id && x.show !== false);
              if (w) taskMap.set('w_' + w.id, { type: 'worker', item: w });
            });
            (grp.pageIds || []).forEach(id => {
              const p = cachedPageProjects.find(x => x.id === id && x.show !== false);
              if (p) taskMap.set('p_' + p.id, { type: 'page', item: p });
            });
          });
          (acc.attachedWorkers || []).forEach(id => {
            const w = cachedWorkerProjects.find(x => x.id === id && x.show !== false);
            if (w && !taskMap.has('w_' + w.id)) taskMap.set('w_' + w.id, { type: 'worker', item: w });
          });
          (acc.attachedPages || []).forEach(id => {
            const p = cachedPageProjects.find(x => x.id === id && x.show !== false);
            if (p && !taskMap.has('p_' + p.id)) taskMap.set('p_' + p.id, { type: 'page', item: p });
          });

          const tasks = Array.from(taskMap.values());
          if (tasks.length === 0) return;
          if (!confirm(\`确定要一键部署 [\${acc.identifier}] 下的全部 \${tasks.length} 个任务吗？\`)) return;

          updateMonitorBanner([]);
          const output = document.getElementById('logOutput');
          output.value = \`=== 🚀 开始批量部署 [\${acc.identifier}] (共 \${tasks.length} 项) ===\\n\\n\`;

          const monitorLines = [];
          for (let i = 0; i < tasks.length; i++) {
            const t = tasks[i];
            output.value += \`[\${i + 1}/\${tasks.length}] 部署 \${t.type === 'worker' ? 'Worker' : 'Pages'}: \${t.item.name}...\\n\`;
            output.scrollTop = output.scrollHeight;
            const data = await deploySingleItem(acc, t.type, t.item, output, '批量部署');
            if (data.success) {
              if (t.type === 'worker' && acc.cfDomain && data.cfDomain) {
                monitorLines.push(\`🌐 [\${t.item.name}] CF域名已开启：\${data.cfDomain}\`);
              } else if (t.type === 'page' && data.cfDomain) {
                monitorLines.push(\`🌐 [\${t.item.name}] Pages 域名：\${data.cfDomain}\`);
              }
              if (Array.isArray(data.customDomains) && data.customDomains.length > 0) {
                monitorLines.push(\`🔗 [\${t.item.name}] 已绑定自定义域名：\${data.customDomains.join(', ')}\`);
              }
            }
            output.value += '----------------------------------------\\n\\n';
          }
          output.value += \`=== ✅ 批量部署任务完成 ===\\n\`;
          output.scrollTop = output.scrollHeight;
          updateMonitorBanner(monitorLines);
        }));
      }
      loadAccounts();
    })();
  </script>
</body></html>`;
}

// ==================== 账户与项目设置页面 ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>账户设置</title><style>${GLOBAL_STYLE}
    .header-actions { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; flex-wrap: wrap; gap: 10px; }
    .btn-group { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn-sm { padding: 8px 14px; font-size: 13px; border-radius: 6px; }
    .acc-item { display: flex; justify-content: space-between; align-items: center; padding: 14px; border: 1px solid var(--border); border-radius: 10px; margin-bottom: 10px; background: #fff; gap: 10px; flex-wrap: wrap; }
    .acc-info { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 1; }
    .acc-actions { display: flex; gap: 4px; align-items: center; flex-shrink: 0; }

    .section-box { margin-bottom: 16px; padding: 14px; border-radius: 8px; border: 1px solid var(--border); background: #fafbfc; }
    .section-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px; }
    .section-header-clickable { display: flex; justify-content: space-between; align-items: center; cursor: pointer; user-select: none; }
    .section-title { font-size: 14px; font-weight: 600; color: #1e293b; display: flex; align-items: center; gap: 6px; }
    .sub-card { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; background: #fff; margin-bottom: 10px; }

    .badge { display: inline-block; padding: 2px 6px; font-size: 11px; border-radius: 4px; font-weight: 500; }
    .badge-w { background: #fff7ed; color: #ea580c; border: 1px solid #ffedd5; }
    .badge-p { background: #eff6ff; color: #2563eb; border: 1px solid #dbeafe; }
    .badge-g { background: #eef2ff; color: #4f46e5; border: 1px solid #c7d2fe; }
    .badge-cf { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .badge-dom { background: #f3e8ff; color: #7e22ce; border: 1px solid #e9d5ff; }
    .badge-tok { background: #fef9c3; color: #a16207; border: 1px solid #fde047; }
    .badge-desc { background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0; }

    .tag-role { display: inline-block; padding: 1px 5px; font-size: 10px; border-radius: 4px; font-weight: 600; white-space: nowrap; }
    .tag-role-deploy { background: #ffedd5; color: #c2410c; border: 1px solid #fed7aa; }
    .tag-role-query { background: #dbeafe; color: #1d4ed8; border: 1px solid #bfdbfe; }
    .tag-role-backup { background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0; }

    .proj-item-card { border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; background: #fff; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    .attach-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; max-height: 220px; overflow-y: auto; padding: 4px; }
    .attach-checkbox-card { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border: 1px solid #e2e8f0; border-radius: 6px; background: #fff; cursor: pointer; font-size: 13px; transition: 0.15s; }
    .attach-checkbox-card:hover { border-color: var(--primary); background: #fff7ed; }

    .token-row-card { display: flex; align-items: center; gap: 6px; padding: 8px; border: 1px solid #e2e8f0; border-radius: 6px; background: #fff; margin-bottom: 6px; flex-wrap: wrap; }
    .domain-chip-list { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .domain-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border: 1px solid #cbd5e1; border-radius: 6px; background: #fff; font-size: 12px; cursor: pointer; user-select: none; }
    .domain-chip.used { border-color: #7e22ce; background: #f3e8ff; color: #6b21a8; font-weight: 600; }

    .alias-row { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; flex-wrap: wrap; }

    .form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 580px) { .form-grid { grid-template-columns: 1fr; } }
    .field-label { display: block; font-size: 12px; font-weight: 500; color: #475569; margin-bottom: 4px; }
  </style></head><body>
  <div class="container" style="max-width: 820px;">
    <div class="card">
      <div class="header-actions">
        <h2 style="margin:0;">⚙️ 服务器及项目配置</h2>
        <div class="btn-group">
          <button id="btnManageProjects" class="btn-primary btn-sm" style="background:#3b82f6;">📦 项目设置</button>
          <button id="btnAdd" class="btn-primary btn-sm">➕ 新增服务器</button>
          <button id="btnBackup" class="btn-primary btn-sm" style="background:#64748b;">💾 备份/导出</button>
        </div>
      </div>

      <div class="section-box" style="background: #f8fafc; border: 1px dashed #cbd5e1;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
          <span style="font-size:13px; font-weight:600; color:#334155;">🔗 缺省链接前缀（可多条管理，单选启用）</span>
          <span id="prefixSavedTip" style="font-size:12px; color:#10b981; display:none;">✅ 已保存</span>
        </div>
        <div style="display:flex; gap:8px; margin-bottom:10px; flex-wrap:wrap;">
          <input type="text" id="newPrefixInput" placeholder="输入新的前缀地址，如 https://raw.githubusercontent.com/user/repo/main/" style="flex:1; min-width:220px;">
          <button type="button" id="btnAddPrefix" class="btn-primary btn-sm" style="background:#0ea5e9;">➕ 添加前缀</button>
        </div>
        <div id="prefixListContainer" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>

      <div id="accountsContainer"></div>
      <div class="nav-links"><a href="/dashboard">⬅️ 返回常用部署</a><a href="/records">📜 部署记录</a><a href="/">🏠 返回主页</a></div>
    </div>
  </div>

  <!-- 1. 服务器编辑弹窗 -->
  <div id="editModal" class="modal">
    <div class="modal-content">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <h3 id="modalTitle" style="margin:0;">编辑服务器配置</h3>
        <button type="button" class="btn-icon closeModalBtn" style="font-size:16px;">✖</button>
      </div>
      <input type="hidden" id="editOriginalIdentifier">

      <!-- 组标识与组说明（保持展开，平分宽度） -->
      <div class="form-grid" style="margin-bottom:12px;">
        <div>
          <label class="field-label">组标识名称 *</label>
          <input type="text" id="editIdentifier" placeholder="例如：主账号1 / 备用节点">
        </div>
        <div>
          <label class="field-label">组说明</label>
          <input type="text" id="editDescription" placeholder="例如：主力生产账号 / 专用测试组">
        </div>
      </div>

      <!-- 1. 账户信息（默认收起） -->
      <div class="section-box">
        <div class="section-header-clickable" data-collapse="secAccountInfoBody">
          <div class="section-title">
            <span>👤 账户信息</span>
            <span id="activeTokenBadge" class="badge badge-tok">当前使用: 未设置</span>
          </div>
          <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
        </div>
        <div id="secAccountInfoBody" style="display:none; margin-top:12px; border-top:1px solid #e2e8f0; padding-top:12px;">
          <div class="form-grid" style="margin-bottom:10px;">
            <div>
              <label class="field-label">CF 登录账号</label>
              <input type="text" id="editCfAccount" placeholder="Cloudflare 登录邮箱/账号">
            </div>
            <div>
              <label class="field-label">CF 登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editCfPassword" placeholder="Cloudflare 登录密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
            <div>
              <label class="field-label">对应邮箱登录密码</label>
              <div class="pwd-wrap">
                <input type="password" id="editEmailPassword" placeholder="注册邮箱登录密码">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
            </div>
            <div>
              <label class="field-label">Account ID *</label>
              <input type="text" id="editAccountId" placeholder="Cloudflare Account ID">
            </div>
          </div>

          <div style="margin-bottom:12px;">
            <label class="field-label">API Key (Global API Key)</label>
            <div class="pwd-wrap">
              <input type="password" id="editApiKey" placeholder="Global API Key（选填）">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>

          <!-- API Token 区 -->
          <div class="sub-card">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; flex-wrap:wrap; gap:6px;">
              <span style="font-size:13px; font-weight:600; color:#334155;">🔑 API Token 区</span>
              <span id="tokenSectionActiveHint" class="badge badge-tok">当前使用: 未设置</span>
            </div>

            <!-- 部署使用 / 查询使用 角色分配 -->
            <div class="form-grid" style="margin-bottom:10px; background:#f8fafc; padding:8px; border-radius:6px; border:1px solid #e2e8f0;">
              <div>
                <label class="field-label" style="color:#c2410c;">🚀 部署使用</label>
                <select id="editDeployTokenSelect"></select>
                <div id="editTempDeployTokenWrap" class="pwd-wrap" style="display:none; margin-top:6px;">
                  <input type="password" id="editTempDeployToken" placeholder="输入临时部署 API Token">
                  <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
                </div>
              </div>
              <div>
                <label class="field-label" style="color:#1d4ed8;">📊 查询使用</label>
                <select id="editQueryTokenSelect"></select>
                <div id="editTempQueryTokenWrap" class="pwd-wrap" style="display:none; margin-top:6px;">
                  <input type="password" id="editTempQueryToken" placeholder="输入临时查询 API Token">
                  <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
                </div>
              </div>
            </div>

            <div style="display:flex; gap:6px; margin-bottom:8px; flex-wrap:wrap;">
              <input type="text" id="newTokenName" placeholder="Token 名称 (如: 全权限Token)" style="flex:2; min-width:130px;">
              <div class="pwd-wrap" style="flex:3; min-width:180px;">
                <input type="password" id="newTokenValue" placeholder="API Token 值">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
              <button type="button" id="btnAddApiToken" class="btn-primary btn-sm" style="background:#0ea5e9;">➕ 添加</button>
            </div>
            <div id="apiTokenListContainer"></div>
          </div>

          <!-- 额度项目标签设置区（默认收起） -->
          <div class="sub-card" style="margin-bottom:0; margin-top:10px;">
            <div class="section-header-clickable" data-collapse="secUsageAliasBody">
              <span style="font-size:13px; font-weight:600; color:#334155;">🏷️ 额度项目标签设置区</span>
              <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
            </div>
            <div id="secUsageAliasBody" style="display:none; margin-top:10px; border-top:1px dashed #e2e8f0; padding-top:10px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; flex-wrap:wrap;">
                <span style="font-size:12px; color:#64748b;">将今日查询到的原始项目名/ID 映射为易读别名（留空则显示真实项目名）</span>
                <div style="display:flex; gap:6px;">
                  <button type="button" id="btnFetchUsageAliasProjects" class="btn-primary btn-sm" style="background:#0ea5e9; padding:5px 10px; font-size:12px;">🔄 加载今日项目</button>
                  <button type="button" id="btnAddManualUsageAlias" class="btn-primary btn-sm" style="background:#64748b; padding:5px 10px; font-size:12px;">➕ 手动添加</button>
                </div>
              </div>
              <div id="usageAliasListContainer"></div>
            </div>
          </div>

          <!-- 绑定的域名区（默认收起） -->
          <div class="sub-card" style="margin-bottom:0; margin-top:10px;">
            <div class="section-header-clickable" data-collapse="secBoundDomainsBody">
              <span style="font-size:13px; font-weight:600; color:#334155;">🌐 绑定的域名区</span>
              <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
            </div>
            <div id="secBoundDomainsBody" style="display:none; margin-top:10px; border-top:1px dashed #e2e8f0; padding-top:10px;">
              <div style="display:flex; gap:6px; margin-bottom:8px; flex-wrap:wrap;">
                <input type="text" id="newCustomDomainInput" placeholder="输入主域名，例如：example.com" style="flex:1; min-width:180px;">
                <button type="button" id="btnAddCustomDomain" class="btn-primary btn-sm" style="background:#8b5cf6;">➕ 添加域名</button>
              </div>
              <div id="customDomainListContainer"></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 2. 域名设置（默认收起） -->
      <div class="section-box">
        <div class="section-header-clickable" data-collapse="secDomainSettingsBody">
          <div class="section-title">
            <span>🔗 域名设置</span>
            <span id="domainSettingsSummaryBadge" class="badge badge-dom">已选使用: 0 个</span>
          </div>
          <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
        </div>
        <div id="secDomainSettingsBody" style="display:none; margin-top:12px; border-top:1px solid #e2e8f0; padding-top:12px;">
          <div style="margin-bottom:12px;">
            <label class="field-label">组项目域名（点击切换“使用 / 备用”，可多选；仅展示上方勾选“显示”的域名）</label>
            <div id="groupDomainSelector" class="domain-chip-list"></div>
          </div>
          <div>
            <label style="display:flex; align-items:center; cursor:pointer; font-size:13px; color:#065f46; font-weight:500;">
              <input type="checkbox" id="editCfDomain"> CF域名（Worker 部署时开启 workers.dev：Production 开启，Preview 关闭；取消则均关闭）
            </label>
          </div>
        </div>
      </div>

      <!-- 3. 默认组环境变量（默认收起） -->
      <div class="section-box">
        <div class="section-header-clickable" data-collapse="secGroupEnvsBody">
          <span class="section-title">🌿 默认组环境变量 (全局生效)</span>
          <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
        </div>
        <div id="secGroupEnvsBody" style="display:none; margin-top:12px; border-top:1px solid #e2e8f0; padding-top:12px;">
          <div style="display:flex; justify-content:flex-end; margin-bottom:8px;">
            <button type="button" id="btnAddAccEnv" class="btn-primary btn-sm" style="background:#64748b; padding:5px 10px; font-size:12px;">➕ 添加环境变量</button>
          </div>
          <div id="accEnvList"></div>
        </div>
      </div>

      <!-- 4. 附加项目分组（默认收起） -->
      <div class="section-box">
        <div class="section-header-clickable" data-collapse="secAttachGroupsBody">
          <span class="section-title">📁 附加项目分组 (一键部署整组)</span>
          <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
        </div>
        <div id="secAttachGroupsBody" style="display:none; margin-top:12px; border-top:1px solid #e2e8f0; padding-top:12px;">
          <div id="attachGroupContainer" class="attach-list"></div>
        </div>
      </div>

      <!-- 5. 附加 Worker 项目（默认收起） -->
      <div class="section-box">
        <div class="section-header-clickable" data-collapse="secAttachWorkersBody">
          <span class="section-title">🚀 附加 Worker 项目</span>
          <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
        </div>
        <div id="secAttachWorkersBody" style="display:none; margin-top:12px; border-top:1px solid #e2e8f0; padding-top:12px;">
          <div id="attachWorkerContainer" class="attach-list"></div>
        </div>
      </div>

      <!-- 6. 附加 Pages 项目（默认收起） -->
      <div class="section-box">
        <div class="section-header-clickable" data-collapse="secAttachPagesBody">
          <span class="section-title">📄 附加 Pages 项目</span>
          <span class="collapse-arrow" style="font-size:12px; color:#64748b;">▼</span>
        </div>
        <div id="secAttachPagesBody" style="display:none; margin-top:12px; border-top:1px solid #e2e8f0; padding-top:12px;">
          <div id="attachPageContainer" class="attach-list"></div>
        </div>
      </div>

      <label style="display:flex; align-items:center; cursor:pointer; font-size:14px; margin-bottom:15px;">
        <input type="checkbox" id="editShow"> 在“常用部署”界面中显示该服务器
      </label>

      <div style="display:flex; gap:10px;">
        <button id="btnSaveAccount" class="btn-primary" style="flex:1; padding:12px;">💾 保存配置</button>
        <button class="btn-danger closeModalBtn" style="flex:1; padding:12px; background:#f1f2f6; color:var(--text);">取消</button>
      </div>
    </div>
  </div>

  <!-- 2. 项目设置（全局 Worker/Pages 模板 + 项目分组 管理弹窗） -->
  <div id="projectManagerModal" class="modal">
    <div class="modal-content" style="max-width: 780px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
        <h3 style="margin:0;">📦 项目设置 (全局项目模板与分组)</h3>
        <button type="button" class="btn-icon closeProjectManagerBtn" style="font-size:16px;">✖</button>
      </div>

      <div class="section-box" style="border-color:#c7d2fe; background:#eef2ff;">
        <div class="section-header">
          <span class="section-title" style="color:#3730a3;">📁 项目分组管理</span>
          <button type="button" id="btnNewGroupTpl" class="btn-primary btn-sm" style="background:#4f46e5;">➕ 新增分组</button>
        </div>
        <div id="globalGroupList"></div>
      </div>

      <div class="section-box">
        <div class="section-header">
          <span class="section-title">🚀 Worker 项目库</span>
          <button type="button" id="btnNewWorkerTpl" class="btn-primary btn-sm">➕ 新增 Worker</button>
        </div>
        <div id="globalWorkerList"></div>
      </div>

      <div class="section-box">
        <div class="section-header">
          <span class="section-title">📄 Pages 项目库</span>
          <button type="button" id="btnNewPageTpl" class="btn-primary btn-sm">➕ 新增 Pages</button>
        </div>
        <div id="globalPageList"></div>
      </div>

      <div style="text-align:right; margin-top:10px;">
        <button type="button" class="btn-primary btn-sm closeProjectManagerBtn" style="padding:10px 24px;">完成关闭</button>
      </div>
    </div>
  </div>

  <!-- 3. 新增/编辑单个全局项目弹窗 -->
  <div id="projectItemModal" class="modal" style="z-index: 1050;">
    <div class="modal-content" style="max-width: 580px;">
      <h3 id="projModalTitle" style="margin-bottom:15px;">新增项目</h3>
      <input type="hidden" id="projModalType">
      <input type="hidden" id="projModalId">
      <div style="margin-bottom:10px;">
        <label style="font-size:12px; color:var(--text-light); display:block; margin-bottom:4px;">项目名称 *</label>
        <input type="text" id="projNameInput" placeholder="Worker 或 Pages 项目名">
      </div>
      <div style="margin-bottom:10px;">
        <label style="font-size:12px; color:var(--text-light); display:block; margin-bottom:4px;">项目子域名设置（可选，如：app；部署时自动拼接服务器组中所有“使用”域名）</label>
        <input type="text" id="projSubdomainInput" placeholder="例如：api 或 sub（留空则部署时不绑定自定义域名）">
      </div>

      <div style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; margin-bottom:10px; background:#fafbfc;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <span style="font-size:12px; font-weight:600; color:#475569;">🗄️ KV 绑定列表 (支持多组绑定)</span>
          <button type="button" id="btnAddProjKv" class="btn-primary btn-sm" style="background:#0ea5e9; padding:4px 10px; font-size:12px;">➕ 添加 KV</button>
        </div>
        <div id="projKvList"></div>
      </div>

      <div style="margin-bottom:10px;">
        <label id="projUrlLabel" style="font-size:12px; color:var(--text-light); display:block; margin-bottom:4px;">代码源地址 (支持填相对路径配合缺省前缀)</label>
        <input type="text" id="projUrlInput" placeholder="https://... 或 相对文件名 (留空使用默认)">
      </div>

      <div style="border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; margin-bottom:12px; background:#fafbfc;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <span style="font-size:12px; font-weight:600; color:#475569;">环境变量 (ENV)</span>
          <button type="button" id="btnAddProjEnv" class="btn-primary btn-sm" style="background:#64748b; padding:4px 10px; font-size:12px;">➕ 添加变量</button>
        </div>
        <div id="projEnvList"></div>
      </div>

      <label style="display:flex; align-items:center; cursor:pointer; font-size:13px; margin-bottom:15px;">
        <input type="checkbox" id="projShowInput" checked> 启用该项目 (取消勾选则不在常用部署中显示)
      </label>

      <div style="display:flex; gap:10px;">
        <button type="button" id="btnSaveProjectItem" class="btn-primary" style="flex:1; padding:10px;">保存项目</button>
        <button type="button" id="btnCancelProjectItem" class="btn-danger" style="flex:1; padding:10px; background:#f1f2f6; color:var(--text);">取消</button>
      </div>
    </div>
  </div>

  <!-- 4. 新增/编辑项目分组弹窗 -->
  <div id="groupItemModal" class="modal" style="z-index: 1050;">
    <div class="modal-content" style="max-width: 580px;">
      <h3 id="groupModalTitle" style="margin-bottom:15px;">新增项目分组</h3>
      <input type="hidden" id="groupModalId">
      <div style="margin-bottom:12px;">
        <label style="font-size:12px; color:var(--text-light); display:block; margin-bottom:4px;">分组名称 *</label>
        <input type="text" id="groupNameInput" placeholder="例如：核心业务组 / 节点全家桶">
      </div>
      <div class="section-box" style="margin-bottom:10px;">
        <div class="section-title" style="margin-bottom:8px;">🚀 选择包含的 Worker 项目</div>
        <div id="groupSelectWorkers" class="attach-list"></div>
      </div>
      <div class="section-box" style="margin-bottom:14px;">
        <div class="section-title" style="margin-bottom:8px;">📄 选择包含的 Pages 项目</div>
        <div id="groupSelectPages" class="attach-list"></div>
      </div>
      <div style="display:flex; gap:10px;">
        <button type="button" id="btnSaveGroupItem" class="btn-primary" style="flex:1; padding:10px;">保存分组</button>
        <button type="button" id="btnCancelGroupItem" class="btn-danger" style="flex:1; padding:10px; background:#f1f2f6; color:var(--text);">取消</button>
      </div>
    </div>
  </div>

  <!-- 5. 备份与数据恢复弹窗 -->
  <div id="backupModal" class="modal">
    <div class="modal-content" style="max-width: 520px;">
      <h3 style="margin-bottom:15px;">💾 备份与数据管理</h3>
      <div style="display:flex; gap:10px; margin-bottom:20px;">
        <button id="btnCreateCloudBackup" class="btn-primary" style="flex:1; padding:10px; font-size:13px;">☁️ 生成 KV 备份</button>
        <button id="btnExportJson" class="btn-primary" style="flex:1; padding:10px; font-size:13px; background:#10b981;">📤 导出 JSON 文件</button>
      </div>
      <div style="margin-bottom: 20px;">
        <h4 style="font-size:14px; margin-bottom:10px; color:var(--text-light);">云端 KV 备份历史：</h4>
        <div id="cloudBackupsList" style="max-height:180px; overflow-y:auto; border:1px solid var(--border); border-radius:8px; padding:10px;">加载中...</div>
      </div>
      <div style="margin-bottom: 20px; border-top: 1px solid var(--border); padding-top: 15px;">
        <h4 style="font-size:14px; margin-bottom:10px; color:var(--text-light);">从本地文件恢复数据：</h4>
        <div style="display:flex; gap:10px; align-items:center;">
          <input type="file" id="importFileInput" accept=".json" style="flex:1; font-size:12px;">
          <button id="btnImportJson" class="btn-primary" style="padding:8px 16px; font-size:13px; background:#f59e0b;">📥 导入恢复</button>
        </div>
      </div>
      <button class="btn-danger closeBackupBtn" style="width:100%; padding:10px; background:#f1f2f6; color:var(--text);">关闭</button>
    </div>
  </div>

  <script>
    ${GLOBAL_SCRIPT}
    (function () {
      let accounts = [];
      let workerProjects = [];
      let pageProjects = [];
      let projectGroups = [];
      let prefixes = [];
      let defaultPrefix = '';

      let currentEditTokens = [];
      let currentEditDomains = [];
      let currentDeployTokenId = '';
      let currentTempDeployToken = '';
      let currentQueryTokenId = '';
      let currentTempQueryToken = '';
      let currentUsageAliases = [];

      const icons = ${JSON.stringify(ICONS)};

      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
      }

      document.querySelectorAll('.section-header-clickable').forEach(header => {
        header.addEventListener('click', function () {
          const targetId = this.dataset.collapse;
          const body = document.getElementById(targetId);
          if (!body) return;
          const isHidden = body.style.display === 'none';
          body.style.display = isHidden ? 'block' : 'none';
          const arrow = this.querySelector('.collapse-arrow');
          if (arrow) arrow.textContent = isHidden ? '▲' : '▼';
        });
      });

      function collapseAllEditSections() {
        ['secAccountInfoBody', 'secUsageAliasBody', 'secBoundDomainsBody', 'secDomainSettingsBody', 'secGroupEnvsBody', 'secAttachGroupsBody', 'secAttachWorkersBody', 'secAttachPagesBody'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.style.display = 'none';
        });
        document.querySelectorAll('#editModal .collapse-arrow').forEach(a => a.textContent = '▼');
      }

      function normalizePrefixClient(p) {
        const s = String(p || '').trim();
        if (!s) return '';
        return s.endsWith('/') ? s : (s + '/');
      }

      function renderPrefixes() {
        const container = document.getElementById('prefixListContainer');
        if (!prefixes || prefixes.length === 0) {
          container.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:4px 0;">暂无缺省前缀，可在上方输入并添加。</div>';
          return;
        }
        container.innerHTML = prefixes.map((p, idx) => {
          const isChecked = p === defaultPrefix;
          return \`
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; background:#fff; border:1px solid \${isChecked ? 'var(--primary)' : '#e2e8f0'}; padding:7px 10px; border-radius:6px;">
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer; flex:1; font-size:12px; color:#334155; word-break:break-all; margin:0;">
                <input type="radio" name="activePrefixRadio" class="prefix-radio" data-idx="\${idx}" \${isChecked ? 'checked' : ''}>
                <span>\${escapeHtml(p)}</span>
                \${isChecked ? '<span class="badge badge-w" style="margin-left:4px;">当前启用</span>' : ''}
              </label>
              <button type="button" class="btn-icon del-prefix-btn" data-idx="\${idx}" style="color:#ef4444; padding:2px 6px;" title="删除该前缀">\${icons.del}</button>
            </div>
          \`;
        }).join('');

        container.querySelectorAll('.prefix-radio').forEach(radio => {
          radio.addEventListener('change', async function () {
            const idx = parseInt(this.dataset.idx);
            defaultPrefix = prefixes[idx] || '';
            await persistPrefixes();
            renderPrefixes();
          });
        });

        container.querySelectorAll('.del-prefix-btn').forEach(btn => {
          btn.addEventListener('click', async function () {
            const idx = parseInt(this.dataset.idx);
            const removed = prefixes[idx];
            prefixes.splice(idx, 1);
            if (defaultPrefix === removed) {
              defaultPrefix = prefixes[0] || '';
            }
            await persistPrefixes();
            renderPrefixes();
          });
        });
      }

      async function persistPrefixes() {
        const res = await fetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ defaultPrefix, prefixes })
        });
        const data = await res.json();
        if (data.success) {
          defaultPrefix = data.defaultPrefix || '';
          prefixes = data.prefixes || [];
          const tip = document.getElementById('prefixSavedTip');
          tip.style.display = 'inline';
          setTimeout(() => { tip.style.display = 'none'; }, 1800);
        }
      }

      document.getElementById('btnAddPrefix').addEventListener('click', async () => {
        const input = document.getElementById('newPrefixInput');
        const val = normalizePrefixClient(input.value);
        if (!val) return alert('请输入有效的前缀地址');
        if (!prefixes.includes(val)) {
          prefixes.push(val);
        }
        if (!defaultPrefix) {
          defaultPrefix = val;
        }
        input.value = '';
        await persistPrefixes();
        renderPrefixes();
      });

      // ==================== Token 角色分配与列表渲染 ====================
      function syncTokenRoleSelects() {
        const deploySel = document.getElementById('editDeployTokenSelect');
        const querySel = document.getElementById('editQueryTokenSelect');
        const deployWrap = document.getElementById('editTempDeployTokenWrap');
        const queryWrap = document.getElementById('editTempQueryTokenWrap');

        if (!currentDeployTokenId) {
          const act = currentEditTokens.find(t => t.active) || currentEditTokens[0];
          currentDeployTokenId = act ? act.id : '__other__';
        }
        if (!currentQueryTokenId) {
          const act = currentEditTokens.find(t => t.active) || currentEditTokens[0];
          currentQueryTokenId = act ? act.id : '__other__';
        }

        const buildOpts = (selectedId) => {
          let opts = currentEditTokens.map((t, i) => {
            const label = (t.name || ('Token ' + (i + 1))) + (t.active ? ' (默认)' : '');
            return \`<option value="\${escapeHtml(t.id)}" \${t.id === selectedId ? 'selected' : ''}>\${escapeHtml(label)}</option>\`;
          }).join('');
          opts += \`<option value="__other__" \${selectedId === '__other__' ? 'selected' : ''}>其它（临时输入Token）</option>\`;
          return opts;
        };

        deploySel.innerHTML = buildOpts(currentDeployTokenId);
        querySel.innerHTML = buildOpts(currentQueryTokenId);

        deployWrap.style.display = currentDeployTokenId === '__other__' ? 'flex' : 'none';
        queryWrap.style.display = currentQueryTokenId === '__other__' ? 'flex' : 'none';
      }

      document.getElementById('editDeployTokenSelect').addEventListener('change', function () {
        currentDeployTokenId = this.value;
        syncTokenRoleSelects();
        renderApiTokenList();
      });

      document.getElementById('editQueryTokenSelect').addEventListener('change', function () {
        currentQueryTokenId = this.value;
        syncTokenRoleSelects();
        renderApiTokenList();
      });

      document.getElementById('editTempDeployToken').addEventListener('input', function () {
        currentTempDeployToken = this.value;
        renderApiTokenList();
      });

      document.getElementById('editTempQueryToken').addEventListener('input', function () {
        currentTempQueryToken = this.value;
        renderApiTokenList();
      });

      function updateActiveTokenLabels() {
        const activeTok = currentEditTokens.find(t => t.active) || currentEditTokens[0];
        const deployName = currentDeployTokenId === '__other__'
          ? '其它(临时)'
          : (currentEditTokens.find(t => t.id === currentDeployTokenId)?.name || activeTok?.name || '未设置');
        const queryName = currentQueryTokenId === '__other__'
          ? '其它(临时)'
          : (currentEditTokens.find(t => t.id === currentQueryTokenId)?.name || activeTok?.name || '未设置');

        const labelText = \`部署: \${deployName} | 查询: \${queryName}\`;
        const b1 = document.getElementById('activeTokenBadge');
        const b2 = document.getElementById('tokenSectionActiveHint');
        if (b1) b1.textContent = labelText;
        if (b2) b2.textContent = labelText;
      }

      function renderApiTokenList() {
        const container = document.getElementById('apiTokenListContainer');
        syncTokenRoleSelects();
        updateActiveTokenLabels();
        if (currentEditTokens.length === 0) {
          container.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:4px 0;">暂无 API Token，请在上方添加。</div>';
          return;
        }
        container.innerHTML = currentEditTokens.map((t, idx) => {
          const isDeploy = currentDeployTokenId === t.id;
          const isQuery = currentQueryTokenId === t.id;
          let roleTags = '';
          if (isDeploy) roleTags += '<span class="tag-role tag-role-deploy">[部署]</span>';
          if (isQuery) roleTags += '<span class="tag-role tag-role-query">[查询]</span>';
          if (!isDeploy && !isQuery) roleTags += '<span class="tag-role tag-role-backup">[备用]</span>';

          return \`
            <div class="token-row-card" style="border-color:\${t.active ? 'var(--primary)' : '#e2e8f0'};">
              <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;" title="设为默认启用 Token">
                <input type="radio" name="activeApiTokenRadio" class="tok-active-radio" data-idx="\${idx}" \${t.active ? 'checked' : ''}>
                \${roleTags}
              </div>
              <input type="text" class="tok-name-inp" data-idx="\${idx}" value="\${escapeHtml(t.name)}" placeholder="Token 名称" style="flex:2; min-width:100px; padding:7px 10px;">
              <div class="pwd-wrap" style="flex:3; min-width:150px;">
                <input type="password" class="tok-val-inp" data-idx="\${idx}" value="\${escapeHtml(t.value)}" placeholder="Token 值" style="padding:7px 32px 7px 10px;">
                <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
              </div>
              <div style="display:flex; gap:2px; align-items:center;">
                <button type="button" class="btn-icon tok-up-btn" data-idx="\${idx}" \${idx === 0 ? 'disabled' : ''} title="上移">\${icons.up}</button>
                <button type="button" class="btn-icon tok-down-btn" data-idx="\${idx}" \${idx === currentEditTokens.length - 1 ? 'disabled' : ''} title="下移">\${icons.down}</button>
                <button type="button" class="btn-icon tok-del-btn" data-idx="\${idx}" style="color:#ef4444;" title="删除">\${icons.del}</button>
              </div>
            </div>
          \`;
        }).join('');

        container.querySelectorAll('.tok-active-radio').forEach(r => {
          r.addEventListener('change', function () {
            const idx = parseInt(this.dataset.idx);
            currentEditTokens.forEach((item, i) => { item.active = (i === idx); });
            renderApiTokenList();
          });
        });
        container.querySelectorAll('.tok-name-inp').forEach(inp => {
          inp.addEventListener('input', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentEditTokens[idx]) currentEditTokens[idx].name = this.value;
            syncTokenRoleSelects();
            updateActiveTokenLabels();
          });
        });
        container.querySelectorAll('.tok-val-inp').forEach(inp => {
          inp.addEventListener('input', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentEditTokens[idx]) currentEditTokens[idx].value = this.value;
          });
        });
        container.querySelectorAll('.tok-up-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            if (idx > 0) {
              [currentEditTokens[idx - 1], currentEditTokens[idx]] = [currentEditTokens[idx], currentEditTokens[idx - 1]];
              renderApiTokenList();
            }
          });
        });
        container.querySelectorAll('.tok-down-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            if (idx < currentEditTokens.length - 1) {
              [currentEditTokens[idx], currentEditTokens[idx + 1]] = [currentEditTokens[idx + 1], currentEditTokens[idx]];
              renderApiTokenList();
            }
          });
        });
        container.querySelectorAll('.tok-del-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            const removed = currentEditTokens[idx];
            const wasActive = removed?.active;
            currentEditTokens.splice(idx, 1);
            if (wasActive && currentEditTokens.length > 0) currentEditTokens[0].active = true;
            if (removed && currentDeployTokenId === removed.id) {
              currentDeployTokenId = currentEditTokens[0]?.id || '__other__';
            }
            if (removed && currentQueryTokenId === removed.id) {
              currentQueryTokenId = currentEditTokens[0]?.id || '__other__';
            }
            renderApiTokenList();
          });
        });
      }

      document.getElementById('btnAddApiToken').addEventListener('click', () => {
        const nameInp = document.getElementById('newTokenName');
        const valInp = document.getElementById('newTokenValue');
        const name = nameInp.value.trim() || \`Token \${currentEditTokens.length + 1}\`;
        const value = valInp.value.trim();
        if (!value) return alert('请输入 API Token 值');
        const isFirst = currentEditTokens.length === 0;
        const newId = 'tok_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
        currentEditTokens.push({
          id: newId,
          name,
          value,
          active: isFirst
        });
        if (isFirst) {
          if (!currentDeployTokenId || currentDeployTokenId === '__other__') currentDeployTokenId = newId;
          if (!currentQueryTokenId || currentQueryTokenId === '__other__') currentQueryTokenId = newId;
        }
        nameInp.value = '';
        valInp.value = '';
        renderApiTokenList();
      });

      // ==================== 额度项目标签设置区 ====================
      function renderUsageAliasList() {
        const container = document.getElementById('usageAliasListContainer');
        if (!currentUsageAliases || currentUsageAliases.length === 0) {
          container.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:4px 0;">暂无项目标签映射，点击“加载今日项目”自动拉取或手动添加。</div>';
          return;
        }
        container.innerHTML = currentUsageAliases.map((row, idx) => \`
          <div class="alias-row">
            <span class="badge \${row.type === 'Pages' ? 'badge-p' : (row.type === 'Worker' ? 'badge-w' : 'badge-desc')}">\${escapeHtml(row.type || '项目')}</span>
            <input type="text" class="alias-raw-inp" data-idx="\${idx}" value="\${escapeHtml(row.rawName)}" placeholder="原始项目名/ID" style="flex:3; min-width:140px; padding:6px 10px;">
            <span style="color:#94a3b8;">→</span>
            <input type="text" class="alias-label-inp" data-idx="\${idx}" value="\${escapeHtml(row.alias)}" placeholder="自定义显示名称 (留空则用真实名)" style="flex:3; min-width:140px; padding:6px 10px;">
            <button type="button" class="btn-icon alias-del-btn" data-idx="\${idx}" style="color:#ef4444;" title="删除">\${icons.del}</button>
          </div>
        \`).join('');

        container.querySelectorAll('.alias-raw-inp').forEach(inp => {
          inp.addEventListener('input', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentUsageAliases[idx]) currentUsageAliases[idx].rawName = this.value;
          });
        });
        container.querySelectorAll('.alias-label-inp').forEach(inp => {
          inp.addEventListener('input', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentUsageAliases[idx]) currentUsageAliases[idx].alias = this.value;
          });
        });
        container.querySelectorAll('.alias-del-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            currentUsageAliases.splice(idx, 1);
            renderUsageAliasList();
          });
        });
      }

      document.getElementById('btnAddManualUsageAlias').addEventListener('click', () => {
        currentUsageAliases.push({ type: '自定义', rawName: '', alias: '' });
        renderUsageAliasList();
      });

      document.getElementById('btnFetchUsageAliasProjects').addEventListener('click', async function () {
        const identifier = document.getElementById('editOriginalIdentifier').value.trim() || document.getElementById('editIdentifier').value.trim();
        if (!identifier) return alert('请先填写并保存组标识名称后再加载今日项目');
        const oldText = this.textContent;
        this.textContent = '⏳ 加载中...';
        this.disabled = true;
        try {
          const res = await fetch('/api/usage?identifier=' + encodeURIComponent(identifier) + '&raw=1');
          const data = await res.json();
          const item = data.items && data.items[0];
          if (!item || !item.usage) {
            alert('未获取到今日项目，请确认已保存 Account ID 和查询使用的 API Token');
            return;
          }
          const existingMap = new Map(currentUsageAliases.map(r => [r.rawName, r]));
          (item.usage.workersDetails || []).forEach(w => {
            if (w.rawName && !existingMap.has(w.rawName)) {
              existingMap.set(w.rawName, { type: 'Worker', rawName: w.rawName, alias: '' });
            }
          });
          (item.usage.pagesDetails || []).forEach(p => {
            if (p.rawName && !existingMap.has(p.rawName)) {
              existingMap.set(p.rawName, { type: 'Pages', rawName: p.rawName, alias: '' });
            }
          });
          currentUsageAliases = Array.from(existingMap.values());
          renderUsageAliasList();
        } catch (e) {
          alert('加载失败: ' + e.message);
        } finally {
          this.textContent = oldText;
          this.disabled = false;
        }
      });

      // ==================== 绑定的域名区 & 组项目域名多选 ====================
      function renderCustomDomainLists() {
        const listContainer = document.getElementById('customDomainListContainer');
        const groupSelector = document.getElementById('groupDomainSelector');
        const usedCount = currentEditDomains.filter(d => d.show).length;
        const summaryBadge = document.getElementById('domainSettingsSummaryBadge');
        if (summaryBadge) summaryBadge.textContent = \`已选使用: \${usedCount} 个\`;

        if (currentEditDomains.length === 0) {
          listContainer.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:4px 0;">暂无绑定域名，请在上方输入主域名添加。</div>';
          groupSelector.innerHTML = '<div style="font-size:12px; color:#94a3b8;">请先在“账户信息 -> 绑定的域名区”中添加域名</div>';
          return;
        }

        listContainer.innerHTML = currentEditDomains.map((d, idx) => \`
          <div class="token-row-card">
            <label style="display:flex; align-items:center; gap:4px; cursor:pointer; font-size:12px; color:#334155; margin:0; flex-shrink:0;">
              <input type="checkbox" class="dom-show-chk" data-idx="\${idx}" \${d.show ? 'checked' : ''}> 显示
            </label>
            <input type="text" class="dom-val-inp" data-idx="\${idx}" value="\${escapeHtml(d.domain)}" placeholder="example.com" style="flex:1; min-width:150px; padding:7px 10px;">
            <div style="display:flex; gap:2px; align-items:center;">
              <button type="button" class="btn-icon dom-up-btn" data-idx="\${idx}" \${idx === 0 ? 'disabled' : ''} title="上移">\${icons.up}</button>
              <button type="button" class="btn-icon dom-down-btn" data-idx="\${idx}" \${idx === currentEditDomains.length - 1 ? 'disabled' : ''} title="下移">\${icons.down}</button>
              <button type="button" class="btn-icon dom-del-btn" data-idx="\${idx}" style="color:#ef4444;" title="删除">\${icons.del}</button>
            </div>
          </div>
        \`).join('');

        groupSelector.innerHTML = currentEditDomains.map((d, idx) => {
          const isUsed = d.show === true;
          return \`
            <div class="domain-chip \${isUsed ? 'used' : ''}" data-idx="\${idx}" title="点击切换 使用 / 备用">
              <span>\${isUsed ? '✅ [使用]' : '⏸️ [备用]'}</span>
              <span>\${escapeHtml(d.domain)}</span>
            </div>
          \`;
        }).join('');

        listContainer.querySelectorAll('.dom-show-chk').forEach(chk => {
          chk.addEventListener('change', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentEditDomains[idx]) currentEditDomains[idx].show = this.checked;
            renderCustomDomainLists();
          });
        });
        listContainer.querySelectorAll('.dom-val-inp').forEach(inp => {
          inp.addEventListener('input', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentEditDomains[idx]) {
              currentEditDomains[idx].domain = this.value.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase();
            }
          });
          inp.addEventListener('blur', () => renderCustomDomainLists());
        });
        listContainer.querySelectorAll('.dom-up-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            if (idx > 0) {
              [currentEditDomains[idx - 1], currentEditDomains[idx]] = [currentEditDomains[idx], currentEditDomains[idx - 1]];
              renderCustomDomainLists();
            }
          });
        });
        listContainer.querySelectorAll('.dom-down-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            if (idx < currentEditDomains.length - 1) {
              [currentEditDomains[idx], currentEditDomains[idx + 1]] = [currentEditDomains[idx + 1], currentEditDomains[idx]];
              renderCustomDomainLists();
            }
          });
        });
        listContainer.querySelectorAll('.dom-del-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            currentEditDomains.splice(idx, 1);
            renderCustomDomainLists();
          });
        });

        groupSelector.querySelectorAll('.domain-chip').forEach(chip => {
          chip.addEventListener('click', function () {
            const idx = parseInt(this.dataset.idx);
            if (currentEditDomains[idx]) {
              currentEditDomains[idx].show = !currentEditDomains[idx].show;
              renderCustomDomainLists();
            }
          });
        });
      }

      document.getElementById('btnAddCustomDomain').addEventListener('click', () => {
        const inp = document.getElementById('newCustomDomainInput');
        const clean = inp.value.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase();
        if (!clean) return alert('请输入有效的主域名');
        if (currentEditDomains.some(d => d.domain === clean)) return alert('该域名已存在');
        currentEditDomains.push({
          id: 'dom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
          domain: clean,
          show: true
        });
        inp.value = '';
        renderCustomDomainLists();
      });

      function addEnvItem(containerId, item = {}) {
        const div = document.createElement('div');
        div.style.cssText = 'display:flex; gap:6px; margin-bottom:6px; align-items:center; flex-wrap:wrap;';
        div.innerHTML = \`
          <input type="text" class="env-name" placeholder="变量名" value="\${escapeHtml(item.name || '')}" style="flex:2; min-width:100px;">
          <input type="text" class="env-value" placeholder="变量值" value="\${escapeHtml(item.value || '')}" style="flex:3; min-width:120px;">
          <select class="env-action" style="flex:1; min-width:95px; padding:10px 4px;">
            <option value="keep" \${item.action !== 'replace' ? 'selected' : ''}>保留原值</option>
            <option value="replace" \${item.action === 'replace' ? 'selected' : ''}>使用新值</option>
          </select>
          <button type="button" class="btn-icon r-btn" style="color:#ef4444" title="删除">\${icons.del}</button>
        \`;
        div.querySelector('.r-btn').addEventListener('click', () => div.remove());
        document.getElementById(containerId).appendChild(div);
      }

      function addProjKvItem(item = {}) {
        const div = document.createElement('div');
        div.style.cssText = 'display:flex; gap:6px; margin-bottom:6px; align-items:center; flex-wrap:wrap;';
        div.innerHTML = \`
          <input type="text" class="pkv-binding" placeholder="KV变量(如KV)" value="\${escapeHtml(item.binding || '')}" style="flex:2; min-width:100px;">
          <input type="text" class="pkv-name" placeholder="KV仓库名" value="\${escapeHtml(item.name || '')}" style="flex:3; min-width:120px;">
          <select class="pkv-action" style="flex:1; min-width:85px; padding:10px 4px;">
            <option value="keep" \${item.action !== 'clear' ? 'selected' : ''}>保留</option>
            <option value="clear" \${item.action === 'clear' ? 'selected' : ''}>清空</option>
          </select>
          <button type="button" class="btn-icon r-kv-btn" style="color:#ef4444" title="删除">\${icons.del}</button>
        \`;
        div.querySelector('.r-kv-btn').addEventListener('click', () => div.remove());
        document.getElementById('projKvList').appendChild(div);
      }

      document.getElementById('btnAddAccEnv').addEventListener('click', () => addEnvItem('accEnvList'));
      document.getElementById('btnAddProjEnv').addEventListener('click', () => addEnvItem('projEnvList'));
      document.getElementById('btnAddProjKv').addEventListener('click', () => addProjKvItem());

      async function loadData() {
        const res = await fetch('/api/accounts');
        const data = await res.json();
        accounts = data.accounts || [];
        workerProjects = data.workerProjects || [];
        pageProjects = data.pageProjects || [];
        projectGroups = data.projectGroups || [];
        prefixes = data.prefixes || [];
        defaultPrefix = data.defaultPrefix || '';
        renderPrefixes();
        renderAccounts();
      }

      function getAccountDomainsSummary(acc) {
        if (Array.isArray(acc.customDomains) && acc.customDomains.length > 0) {
          return acc.customDomains.filter(d => d && d.show).map(d => d.domain).join(', ');
        }
        return acc.domain || '';
      }

      function renderAccounts() {
        const container = document.getElementById('accountsContainer');
        if (accounts.length === 0) {
          container.innerHTML = '<p style="text-align:center;color:var(--text-light);padding:20px;">暂无配置记录</p>';
          return;
        }
        container.innerHTML = accounts.map((a, idx) => {
          const wCount = (a.attachedWorkers || []).length;
          const pCount = (a.attachedPages || []).length;
          const gCount = (a.attachedGroups || []).length;
          const cfBadge = a.cfDomain ? '<span class="badge badge-cf">CF域名:开</span>' : '';
          const domStr = getAccountDomainsSummary(a);
          const domBadge = domStr ? \`<span class="badge badge-dom">使用域: \${escapeHtml(domStr)}</span>\` : '';
          const descBadge = a.description ? \`<span class="badge badge-desc">\${escapeHtml(a.description)}</span>\` : '';
          const activeTokName = Array.isArray(a.apiTokens) ? (a.apiTokens.find(t => t.active)?.name || a.apiTokens[0]?.name || '') : '';
          const tokBadge = activeTokName ? \`<span class="badge badge-tok">Token: \${escapeHtml(activeTokName)}</span>\` : '';
          return \`
            <div class="acc-item">
              <div class="acc-info">
                <strong>\${escapeHtml(a.identifier)}</strong>
                \${descBadge}
                \${a.show === false ? '<span class="badge" style="background:#f1f2f6;color:#7f8c8d;">已隐藏</span>' : '<span class="badge" style="background:#e8f8f5;color:#10b981;">显示中</span>'}
                \${cfBadge}
                \${domBadge}
                \${tokBadge}
                <span class="badge badge-g">分组:\${gCount}</span>
                <span class="badge badge-w">Worker:\${wCount}</span>
                <span class="badge badge-p">Pages:\${pCount}</span>
              </div>
              <div class="acc-actions">
                <button class="btn-icon up-btn" data-idx="\${idx}" \${idx === 0 ? 'disabled' : ''} title="上移">\${icons.up}</button>
                <button class="btn-icon down-btn" data-idx="\${idx}" \${idx === accounts.length - 1 ? 'disabled' : ''} title="下移">\${icons.down}</button>
                <button class="btn-icon edit-btn" data-idx="\${idx}" title="编辑">\${icons.edit}</button>
                <button class="btn-icon del-btn" data-idx="\${idx}" style="color:#ef4444;" title="删除">\${icons.del}</button>
              </div>
            </div>
          \`;
        }).join('');

        container.querySelectorAll('.up-btn').forEach(btn => btn.addEventListener('click', () => moveAccount(parseInt(btn.dataset.idx), -1)));
        container.querySelectorAll('.down-btn').forEach(btn => btn.addEventListener('click', () => moveAccount(parseInt(btn.dataset.idx), 1)));
        container.querySelectorAll('.edit-btn').forEach(btn => btn.addEventListener('click', () => openEditModal(parseInt(btn.dataset.idx))));
        container.querySelectorAll('.del-btn').forEach(btn => btn.addEventListener('click', () => deleteAccount(accounts[parseInt(btn.dataset.idx)].identifier)));
      }

      async function moveAccount(idx, dir) {
        const target = idx + dir;
        if (target < 0 || target >= accounts.length) return;
        [accounts[idx], accounts[target]] = [accounts[target], accounts[idx]];
        renderAccounts();
        await fetch('/api/accounts/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accounts }) });
      }

      function renderAttachCheckboxes(acc) {
        const attG = new Set(acc?.attachedGroups || []);
        const attW = new Set(acc?.attachedWorkers || []);
        const attP = new Set(acc?.attachedPages || []);

        const gContainer = document.getElementById('attachGroupContainer');
        if (projectGroups.length === 0) {
          gContainer.innerHTML = '<div style="font-size:12px;color:var(--text-light);grid-column:1/-1;">暂无项目分组，请先前往【项目设置】创建分组。</div>';
        } else {
          gContainer.innerHTML = projectGroups.map(g => {
            const total = (g.workerIds || []).length + (g.pageIds || []).length;
            return \`
              <label class="attach-checkbox-card">
                <input type="checkbox" class="att-g-chk" value="\${escapeHtml(g.id)}" \${attG.has(g.id) ? 'checked' : ''}>
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="\${escapeHtml(g.name)}">📁 \${escapeHtml(g.name)} (\${total}项)</span>
              </label>
            \`;
          }).join('');
        }

        const wContainer = document.getElementById('attachWorkerContainer');
        if (workerProjects.length === 0) {
          wContainer.innerHTML = '<div style="font-size:12px;color:var(--text-light);grid-column:1/-1;">暂无全局 Worker 项目，请先前往【项目设置】添加。</div>';
        } else {
          wContainer.innerHTML = workerProjects.map(w => \`
            <label class="attach-checkbox-card">
              <input type="checkbox" class="att-w-chk" value="\${escapeHtml(w.id)}" \${attW.has(w.id) ? 'checked' : ''}>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="\${escapeHtml(w.name)}">\${escapeHtml(w.name)} \${w.show === false ? '(停用)' : ''}</span>
            </label>
          \`).join('');
        }

        const pContainer = document.getElementById('attachPageContainer');
        if (pageProjects.length === 0) {
          pContainer.innerHTML = '<div style="font-size:12px;color:var(--text-light);grid-column:1/-1;">暂无全局 Pages 项目，请先前往【项目设置】添加。</div>';
        } else {
          pContainer.innerHTML = pageProjects.map(p => \`
            <label class="attach-checkbox-card">
              <input type="checkbox" class="att-p-chk" value="\${escapeHtml(p.id)}" \${attP.has(p.id) ? 'checked' : ''}>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="\${escapeHtml(p.name)}">\${escapeHtml(p.name)} \${p.show === false ? '(停用)' : ''}</span>
            </label>
          \`).join('');
        }
      }

      function openEditModal(idx = -1) {
        const isEdit = idx >= 0;
        const acc = isEdit ? accounts[idx] : {
          identifier: '', description: '', cfAccount: '', cfPassword: '', emailPassword: '',
          accountId: '', apiKey: '', apiTokens: [], customDomains: [], domain: '', cfDomain: false,
          show: true, envs: [], attachedGroups: [], attachedWorkers: [], attachedPages: [],
          deployTokenId: '', tempDeployToken: '', queryTokenId: '', tempQueryToken: '', usageAliases: {}
        };
        document.getElementById('modalTitle').textContent = isEdit ? '编辑服务器配置' : '新增服务器配置';
        document.getElementById('editOriginalIdentifier').value = isEdit ? (acc.identifier || '') : '';
        document.getElementById('editIdentifier').value = acc.identifier || '';
        document.getElementById('editDescription').value = acc.description || '';
        document.getElementById('editCfAccount').value = acc.cfAccount || '';
        document.getElementById('editCfPassword').value = acc.cfPassword || '';
        document.getElementById('editEmailPassword').value = acc.emailPassword || '';
        document.getElementById('editAccountId').value = acc.accountId || '';
        document.getElementById('editApiKey').value = acc.apiKey || '';
        document.getElementById('editCfDomain').checked = acc.cfDomain === true;
        document.getElementById('editShow').checked = acc.show !== false;

        currentEditTokens = Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0
          ? JSON.parse(JSON.stringify(acc.apiTokens))
          : (acc.token ? [{ id: 'tok_init', name: '默认 Token', value: acc.token, active: true }] : []);

        const firstTokId = currentEditTokens.find(t => t.active)?.id || currentEditTokens[0]?.id || '__other__';
        currentDeployTokenId = acc.deployTokenId || firstTokId;
        currentTempDeployToken = acc.tempDeployToken || '';
        currentQueryTokenId = acc.queryTokenId || firstTokId;
        currentTempQueryToken = acc.tempQueryToken || '';
        document.getElementById('editTempDeployToken').value = currentTempDeployToken;
        document.getElementById('editTempQueryToken').value = currentTempQueryToken;

        const rawAliases = (acc.usageAliases && typeof acc.usageAliases === 'object') ? acc.usageAliases : {};
        currentUsageAliases = Object.entries(rawAliases).map(([rawName, alias]) => ({
          type: rawName.startsWith('pages-worker--') ? 'Pages' : '项目',
          rawName,
          alias
        }));

        currentEditDomains = Array.isArray(acc.customDomains) && acc.customDomains.length > 0
          ? JSON.parse(JSON.stringify(acc.customDomains))
          : (acc.domain ? String(acc.domain).split(/[\\s,;，；]+/).filter(Boolean).map((d, i) => ({ id: 'dom_' + i, domain: d, show: true })) : []);

        renderApiTokenList();
        renderUsageAliasList();
        renderCustomDomainLists();

        const accEnvList = document.getElementById('accEnvList');
        accEnvList.innerHTML = '';
        (acc.envs || []).forEach(e => addEnvItem('accEnvList', e));

        renderAttachCheckboxes(acc);
        collapseAllEditSections();
        document.getElementById('editModal').classList.add('active');
      }

      document.getElementById('btnAdd').addEventListener('click', () => openEditModal(-1));
      document.querySelectorAll('.closeModalBtn').forEach(b => b.addEventListener('click', () => document.getElementById('editModal').classList.remove('active')));

      document.getElementById('btnSaveAccount').addEventListener('click', async () => {
        const originalIdentifier = document.getElementById('editOriginalIdentifier').value.trim();
        const identifier = document.getElementById('editIdentifier').value.trim();
        const description = document.getElementById('editDescription').value.trim();
        const cfAccount = document.getElementById('editCfAccount').value.trim();
        const cfPassword = document.getElementById('editCfPassword').value;
        const emailPassword = document.getElementById('editEmailPassword').value;
        const accountId = document.getElementById('editAccountId').value.trim();
        const apiKey = document.getElementById('editApiKey').value.trim();
        const cfDomain = document.getElementById('editCfDomain').checked;
        const show = document.getElementById('editShow').checked;

        if (!identifier || !accountId) return alert('组标识名称和 Account ID 为必填项');

        const validTokens = currentEditTokens
          .map((t, i) => ({
            id: t.id || \`tok_\${i}\`,
            name: String(t.name || \`Token \${i + 1}\`).trim(),
            value: String(t.value || '').trim(),
            active: t.active === true
          }))
          .filter(t => t.value);

        const tempDeployToken = document.getElementById('editTempDeployToken').value.trim();
        const tempQueryToken = document.getElementById('editTempQueryToken').value.trim();

        if (validTokens.length === 0 && !tempDeployToken) {
          return alert('请至少添加一个 API Token，或在“部署使用”中选择其它并填写临时 Token');
        }
        if (validTokens.length > 0 && !validTokens.some(t => t.active)) validTokens[0].active = true;
        const activeTokenObj = validTokens.find(t => t.active) || validTokens[0];

        const usageAliasesObj = {};
        currentUsageAliases.forEach(row => {
          const r = String(row.rawName || '').trim();
          const a = String(row.alias || '').trim();
          if (r && a) usageAliasesObj[r] = a;
        });

        const validDomains = currentEditDomains
          .map((d, i) => ({
            id: d.id || \`dom_\${i}\`,
            domain: String(d.domain || '').trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase(),
            show: d.show === true
          }))
          .filter(d => d.domain);

        const envs = [];
        document.querySelectorAll('#accEnvList > div').forEach(r => {
          const name = r.querySelector('.env-name').value.trim();
          const value = r.querySelector('.env-value').value.trim();
          const action = r.querySelector('.env-action').value;
          if (name) envs.push({ name, value, action });
        });

        const attachedGroups = Array.from(document.querySelectorAll('.att-g-chk:checked')).map(c => c.value);
        const attachedWorkers = Array.from(document.querySelectorAll('.att-w-chk:checked')).map(c => c.value);
        const attachedPages = Array.from(document.querySelectorAll('.att-p-chk:checked')).map(c => c.value);

        const payload = {
          originalIdentifier,
          identifier,
          description,
          cfAccount,
          cfPassword,
          emailPassword,
          accountId,
          apiKey,
          apiTokens: validTokens,
          deployTokenId: currentDeployTokenId || (activeTokenObj ? activeTokenObj.id : '__other__'),
          tempDeployToken,
          queryTokenId: currentQueryTokenId || (activeTokenObj ? activeTokenObj.id : '__other__'),
          tempQueryToken,
          usageAliases: usageAliasesObj,
          token: activeTokenObj ? activeTokenObj.value : tempDeployToken,
          customDomains: validDomains,
          domain: validDomains.filter(d => d.show).map(d => d.domain).join(', '),
          cfDomain,
          show,
          envs,
          attachedGroups,
          attachedWorkers,
          attachedPages
        };
        const res = await fetch('/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        const result = await res.json();
        if (!result.success) return alert(result.error || '保存失败');
        document.getElementById('editModal').classList.remove('active');
        loadData();
      });

      async function deleteAccount(identifier) {
        if (!confirm(\`确定删除服务器 [\${identifier}] 吗？\`)) return;
        await fetch(\`/api/accounts?identifier=\${encodeURIComponent(identifier)}\`, { method: 'DELETE' });
        loadData();
      }

      // ==================== 项目设置与分组 管理逻辑 ====================
      function renderGlobalProjectsList() {
        const gListEl = document.getElementById('globalGroupList');
        if (projectGroups.length === 0) {
          gListEl.innerHTML = '<p style="font-size:12px;color:#4f46e5;">暂无项目分组，点击右上角新增分组可将多个 Worker / Pages 归为一组。</p>';
        } else {
          gListEl.innerHTML = projectGroups.map((g, idx) => {
            const wNames = (g.workerIds || []).map(id => workerProjects.find(w => w.id === id)?.name).filter(Boolean);
            const pNames = (g.pageIds || []).map(id => pageProjects.find(p => p.id === id)?.name).filter(Boolean);
            return \`
              <div class="proj-item-card" style="border-color:#c7d2fe;">
                <div style="flex:1; min-width:200px;">
                  <div style="font-weight:600; font-size:14px; color:#312e81;">📁 \${escapeHtml(g.name)}</div>
                  <div style="font-size:11px; color:#64748b; margin-top:4px; line-height:1.5;">
                    \${wNames.length > 0 ? \`<span class="badge badge-w">Worker: \${escapeHtml(wNames.join(', '))}</span> \` : ''}
                    \${pNames.length > 0 ? \`<span class="badge badge-p">Pages: \${escapeHtml(pNames.join(', '))}</span>\` : ''}
                    \${wNames.length === 0 && pNames.length === 0 ? '暂无关联项目' : ''}
                  </div>
                </div>
                <div style="display:flex; gap:4px; align-items:center;">
                  <button type="button" class="btn-icon edit-grp-tpl" data-idx="\${idx}" title="编辑分组">\${icons.edit}</button>
                  <button type="button" class="btn-icon del-grp-tpl" data-idx="\${idx}" style="color:#ef4444;" title="删除分组">\${icons.del}</button>
                </div>
              </div>
            \`;
          }).join('');
        }

        const wListEl = document.getElementById('globalWorkerList');
        if (workerProjects.length === 0) {
          wListEl.innerHTML = '<p style="font-size:12px;color:var(--text-light);">暂无 Worker 项目</p>';
        } else {
          wListEl.innerHTML = workerProjects.map((w, idx) => {
            const kvs = Array.isArray(w.kvs) && w.kvs.length > 0 ? w.kvs : (w.kvName ? [{ binding: w.kvBinding, name: w.kvName }] : []);
            const kvStr = kvs.map(k => (k.binding ? \`\${k.binding}:\` : '') + k.name).filter(Boolean).join(', ');
            return \`
              <div class="proj-item-card">
                <div style="flex:1; min-width:180px;">
                  <div style="font-weight:600; font-size:14px;">
                    \${escapeHtml(w.name)}
                    \${w.subdomain ? \`<span class="badge" style="background:#f0fdf4;color:#15803d;border:1px solid #bbf7d0;">子域: \${escapeHtml(w.subdomain)}</span>\` : ''}
                    \${w.show === false ? '<span class="badge" style="background:#f1f2f6;color:#7f8c8d;">已停用</span>' : ''}
                  </div>
                  <div style="font-size:11px; color:var(--text-light); margin-top:2px;">
                    \${kvStr ? \`KV: \${escapeHtml(kvStr)} | \` : ''}源: \${escapeHtml(w.codeUrl || '默认')}
                  </div>
                </div>
                <div style="display:flex; gap:4px; align-items:center;">
                  <button type="button" class="btn-icon edit-w-tpl" data-idx="\${idx}" title="编辑">\${icons.edit}</button>
                  <button type="button" class="btn-icon del-w-tpl" data-idx="\${idx}" style="color:#ef4444;" title="删除">\${icons.del}</button>
                </div>
              </div>
            \`;
          }).join('');
        }

        const pListEl = document.getElementById('globalPageList');
        if (pageProjects.length === 0) {
          pListEl.innerHTML = '<p style="font-size:12px;color:var(--text-light);">暂无 Pages 项目</p>';
        } else {
          pListEl.innerHTML = pageProjects.map((p, idx) => {
            const kvs = Array.isArray(p.kvs) && p.kvs.length > 0 ? p.kvs : (p.kvName ? [{ binding: p.kvBinding, name: p.kvName }] : []);
            const kvStr = kvs.map(k => (k.binding ? \`\${k.binding}:\` : '') + k.name).filter(Boolean).join(', ');
            return \`
              <div class="proj-item-card">
                <div style="flex:1; min-width:180px;">
                  <div style="font-weight:600; font-size:14px;">
                    \${escapeHtml(p.name)}
                    \${p.subdomain ? \`<span class="badge" style="background:#f0fdf4;color:#15803d;border:1px solid #bbf7d0;">子域: \${escapeHtml(p.subdomain)}</span>\` : ''}
                    \${p.show === false ? '<span class="badge" style="background:#f1f2f6;color:#7f8c8d;">已停用</span>' : ''}
                  </div>
                  <div style="font-size:11px; color:var(--text-light); margin-top:2px;">
                    \${kvStr ? \`KV: \${escapeHtml(kvStr)} | \` : ''}ZIP: \${escapeHtml(p.codeUrl || '默认')}
                  </div>
                </div>
                <div style="display:flex; gap:4px; align-items:center;">
                  <button type="button" class="btn-icon edit-p-tpl" data-idx="\${idx}" title="编辑">\${icons.edit}</button>
                  <button type="button" class="btn-icon del-p-tpl" data-idx="\${idx}" style="color:#ef4444;" title="删除">\${icons.del}</button>
                </div>
              </div>
            \`;
          }).join('');
        }

        gListEl.querySelectorAll('.edit-grp-tpl').forEach(b => b.addEventListener('click', () => openGroupItemModal(parseInt(b.dataset.idx))));
        gListEl.querySelectorAll('.del-grp-tpl').forEach(b => b.addEventListener('click', () => deleteGroupTpl(parseInt(b.dataset.idx))));

        wListEl.querySelectorAll('.edit-w-tpl').forEach(b => b.addEventListener('click', () => openProjectItemModal('worker', parseInt(b.dataset.idx))));
        wListEl.querySelectorAll('.del-w-tpl').forEach(b => b.addEventListener('click', () => deleteProjectTpl('worker', parseInt(b.dataset.idx))));
        pListEl.querySelectorAll('.edit-p-tpl').forEach(b => b.addEventListener('click', () => openProjectItemModal('page', parseInt(b.dataset.idx))));
        pListEl.querySelectorAll('.del-p-tpl').forEach(b => b.addEventListener('click', () => deleteProjectTpl('page', parseInt(b.dataset.idx))));
      }

      async function saveGlobalProjectsToServer() {
        await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workerProjects, pageProjects, projectGroups })
        });
      }

      document.getElementById('btnManageProjects').addEventListener('click', () => {
        renderGlobalProjectsList();
        document.getElementById('projectManagerModal').classList.add('active');
      });
      document.querySelectorAll('.closeProjectManagerBtn').forEach(b => b.addEventListener('click', () => {
        document.getElementById('projectManagerModal').classList.remove('active');
        loadData();
      }));

      function openGroupItemModal(idx = -1) {
        const isEdit = idx >= 0;
        const grp = isEdit ? projectGroups[idx] : { id: '', name: '', workerIds: [], pageIds: [] };
        document.getElementById('groupModalTitle').textContent = isEdit ? '编辑项目分组' : '新增项目分组';
        document.getElementById('groupModalId').value = grp.id || '';
        document.getElementById('groupNameInput').value = grp.name || '';

        const wSet = new Set(grp.workerIds || []);
        const pSet = new Set(grp.pageIds || []);

        const wBox = document.getElementById('groupSelectWorkers');
        wBox.innerHTML = workerProjects.length === 0
          ? '<div style="font-size:12px;color:var(--text-light);">暂无 Worker 项目</div>'
          : workerProjects.map(w => \`
              <label class="attach-checkbox-card">
                <input type="checkbox" class="grp-w-chk" value="\${escapeHtml(w.id)}" \${wSet.has(w.id) ? 'checked' : ''}>
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\${escapeHtml(w.name)}</span>
              </label>
            \`).join('');

        const pBox = document.getElementById('groupSelectPages');
        pBox.innerHTML = pageProjects.length === 0
          ? '<div style="font-size:12px;color:var(--text-light);">暂无 Pages 项目</div>'
          : pageProjects.map(p => \`
              <label class="attach-checkbox-card">
                <input type="checkbox" class="grp-p-chk" value="\${escapeHtml(p.id)}" \${pSet.has(p.id) ? 'checked' : ''}>
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\${escapeHtml(p.name)}</span>
              </label>
            \`).join('');

        document.getElementById('groupItemModal').classList.add('active');
      }

      document.getElementById('btnNewGroupTpl').addEventListener('click', () => openGroupItemModal(-1));
      document.getElementById('btnCancelGroupItem').addEventListener('click', () => {
        document.getElementById('groupItemModal').classList.remove('active');
      });

      document.getElementById('btnSaveGroupItem').addEventListener('click', async () => {
        const id = document.getElementById('groupModalId').value;
        const name = document.getElementById('groupNameInput').value.trim();
        if (!name) return alert('分组名称必填');

        const workerIds = Array.from(document.querySelectorAll('.grp-w-chk:checked')).map(c => c.value);
        const pageIds = Array.from(document.querySelectorAll('.grp-p-chk:checked')).map(c => c.value);

        if (id) {
          const idx = projectGroups.findIndex(g => g.id === id);
          if (idx >= 0) projectGroups[idx] = { id, name, workerIds, pageIds };
        } else {
          projectGroups.push({ id: \`grp_\${Date.now()}_\${Math.random().toString(36).slice(2, 6)}\`, name, workerIds, pageIds });
        }
        await saveGlobalProjectsToServer();
        document.getElementById('groupItemModal').classList.remove('active');
        renderGlobalProjectsList();
      });

      async function deleteGroupTpl(idx) {
        const g = projectGroups[idx];
        if (!g || !confirm(\`确定删除项目分组 [\${g.name}] 吗？\`)) return;
        projectGroups.splice(idx, 1);
        await saveGlobalProjectsToServer();
        renderGlobalProjectsList();
      }

      function openProjectItemModal(type, idx = -1) {
        const isW = type === 'worker';
        const list = isW ? workerProjects : pageProjects;
        const item = idx >= 0 ? list[idx] : { id: '', name: '', kvs: [], kvBinding: '', kvName: '', kvAction: 'keep', codeUrl: '', subdomain: '', envs: [], show: true };

        document.getElementById('projModalTitle').textContent = (idx >= 0 ? '编辑' : '新增') + (isW ? ' Worker 项目' : ' Pages 项目');
        document.getElementById('projModalType').value = type;
        document.getElementById('projModalId').value = item.id || '';
        document.getElementById('projNameInput').value = item.name || '';
        document.getElementById('projSubdomainInput').value = item.subdomain || '';
        document.getElementById('projUrlLabel').textContent = isW ? '代码源地址 (支持填相对路径配合缺省前缀)' : 'ZIP 地址 (支持填相对路径配合缺省前缀)';
        document.getElementById('projUrlInput').value = item.codeUrl || '';
        document.getElementById('projShowInput').checked = item.show !== false;

        const kvListEl = document.getElementById('projKvList');
        kvListEl.innerHTML = '';
        const kvs = Array.isArray(item.kvs) && item.kvs.length > 0
          ? item.kvs
          : ((item.kvName || item.kvBinding) ? [{ binding: item.kvBinding || '', name: item.kvName || '', action: item.kvAction || 'keep' }] : []);
        if (kvs.length > 0) {
          kvs.forEach(k => addProjKvItem(k));
        } else {
          addProjKvItem();
        }

        const envListEl = document.getElementById('projEnvList');
        envListEl.innerHTML = '';
        (item.envs || []).forEach(e => addEnvItem('projEnvList', e));

        document.getElementById('projectItemModal').classList.add('active');
      }

      document.getElementById('btnNewWorkerTpl').addEventListener('click', () => openProjectItemModal('worker', -1));
      document.getElementById('btnNewPageTpl').addEventListener('click', () => openProjectItemModal('page', -1));
      document.getElementById('btnCancelProjectItem').addEventListener('click', () => document.getElementById('projectItemModal').classList.remove('active'));

      document.getElementById('btnSaveProjectItem').addEventListener('click', async () => {
        const type = document.getElementById('projModalType').value;
        const id = document.getElementById('projModalId').value;
        const name = document.getElementById('projNameInput').value.trim();
        if (!name) return alert('项目名称必填');

        const kvs = [];
        document.querySelectorAll('#projKvList > div').forEach(r => {
          const binding = r.querySelector('.pkv-binding').value.trim();
          const kName = r.querySelector('.pkv-name').value.trim();
          const action = r.querySelector('.pkv-action').value;
          if (kName || binding) kvs.push({ binding, name: kName, action });
        });
        const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

        const envs = [];
        document.querySelectorAll('#projEnvList > div').forEach(r => {
          const eName = r.querySelector('.env-name').value.trim();
          const eVal = r.querySelector('.env-value').value.trim();
          const eAct = r.querySelector('.env-action').value;
          if (eName) envs.push({ name: eName, value: eVal, action: eAct });
        });

        const obj = {
          id: id || \`\${type === 'worker' ? 'w' : 'p'}_\${Date.now()}_\${Math.random().toString(36).slice(2, 6)}\`,
          name,
          kvs,
          kvBinding: firstKv.binding,
          kvName: firstKv.name,
          kvAction: firstKv.action,
          codeUrl: document.getElementById('projUrlInput').value.trim(),
          subdomain: document.getElementById('projSubdomainInput').value.trim(),
          envs,
          show: document.getElementById('projShowInput').checked
        };

        const list = type === 'worker' ? workerProjects : pageProjects;
        if (id) {
          const idx = list.findIndex(x => x.id === id);
          if (idx >= 0) list[idx] = obj;
        } else {
          list.push(obj);
        }

        await saveGlobalProjectsToServer();
        document.getElementById('projectItemModal').classList.remove('active');
        renderGlobalProjectsList();
      });

      async function deleteProjectTpl(type, idx) {
        const list = type === 'worker' ? workerProjects : pageProjects;
        const item = list[idx];
        if (!item || !confirm(\`确定删除全局项目 [\${item.name}] 吗？\`)) return;
        list.splice(idx, 1);
        projectGroups.forEach(g => {
          if (type === 'worker') g.workerIds = (g.workerIds || []).filter(id => id !== item.id);
          else g.pageIds = (g.pageIds || []).filter(id => id !== item.id);
        });
        await saveGlobalProjectsToServer();
        renderGlobalProjectsList();
      }

      // ==================== 备份与导出逻辑 ====================
      document.getElementById('btnBackup').addEventListener('click', () => { document.getElementById('backupModal').classList.add('active'); loadCloudBackups(); });
      document.querySelector('.closeBackupBtn').addEventListener('click', () => document.getElementById('backupModal').classList.remove('active'));

      async function loadCloudBackups() {
        const listEl = document.getElementById('cloudBackupsList');
        listEl.innerHTML = '查询中...';
        const res = await fetch('/api/accounts/backup');
        const data = await res.json();
        if (data.success && data.backups.length > 0) {
          listEl.innerHTML = data.backups.map(k => \`<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);"><span style="font-size:12px;">\${k}</span><button class="btn-primary btn-sm res-btn" data-key="\${k}" style="background:#f59e0b;">还原</button></div>\`).join('');
          listEl.querySelectorAll('.res-btn').forEach(b => b.addEventListener('click', async function () {
            if (!confirm(\`覆盖当前数据并还原 [\${this.dataset.key}]？\`)) return;
            await fetch('/api/accounts/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: this.dataset.key }) });
            alert('还原成功！'); document.getElementById('backupModal').classList.remove('active'); loadData();
          }));
        } else listEl.innerHTML = '<p style="font-size:12px;color:var(--text-light);text-align:center;">暂无云端备份</p>';
      }

      document.getElementById('btnCreateCloudBackup').addEventListener('click', async () => {
        const res = await fetch('/api/accounts/backup', { method: 'POST' });
        const data = await res.json();
        if (data.success) { alert(\`备份成功: \${data.key}\`); loadCloudBackups(); } else alert(data.error);
      });

      document.getElementById('btnExportJson').addEventListener('click', () => { window.location.href = '/api/accounts/export'; });
      document.getElementById('btnImportJson').addEventListener('click', async () => {
        const f = document.getElementById('importFileInput').files[0];
        if (!f) return alert('请先选择 JSON 文件');
        const reader = new FileReader();
        reader.onload = async (e) => {
          try {
            const json = JSON.parse(e.target.result);
            const res = await fetch('/api/accounts/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });
            if ((await res.json()).success) { alert('导入成功！'); document.getElementById('backupModal').classList.remove('active'); loadData(); }
          } catch { alert('JSON 格式解析失败'); }
        };
        reader.readAsText(f);
      });

      loadData();
    })();
  </script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录</title>
  <script src="https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js"></script>
  <style>${GLOBAL_STYLE}
    .header-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; flex-wrap: wrap; gap: 10px; }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; align-items: center; }
    .toolbar input, .toolbar select { width: auto; flex: 1; min-width: 140px; padding: 8px 12px; font-size: 13px; }
    .btn-sm { padding: 8px 14px; font-size: 13px; border-radius: 6px; }
    .btn-export-xlsx { background: #10b981; color: #fff; }
    .btn-export-xlsx:hover { background: #059669; }
    .btn-export-json { background: #3b82f6; color: #fff; }
    .btn-export-json:hover { background: #2563eb; }

    .table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; background: #fff; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; text-align: left; }
    th, td { padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { background: #f8fafc; color: #475569; font-weight: 600; white-space: nowrap; }
    tr:last-child td { border-bottom: none; }
    tr:hover td { background: #fafbfc; }

    .badge { display: inline-block; padding: 2px 7px; font-size: 11px; border-radius: 4px; font-weight: 500; white-space: nowrap; }
    .badge-ok { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .badge-fail { background: #fef2f2; color: #dc2626; border: 1px solid #fecaca; }
    .badge-w { background: #fff7ed; color: #ea580c; border: 1px solid #ffedd5; }
    .badge-p { background: #eff6ff; color: #2563eb; border: 1px solid #dbeafe; }

    .kv-chip { display: inline-block; background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 4px; padding: 2px 6px; margin: 2px 0; font-size: 11px; }
    .kv-chip-new { background: #fff7ed; border-color: #fed7aa; color: #c2410c; }
    .env-chip { display: inline-block; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: 2px 6px; margin: 2px 0; font-size: 11px; }
    .env-chip-new { background: #ecfdf5; border-color: #a7f3d0; color: #047857; }

    .url-cell { max-width: 190px; word-break: break-all; color: #334155; }
    .domain-link { color: #2563eb; text-decoration: none; word-break: break-all; display: block; margin-bottom: 2px; }
    .domain-link:hover { text-decoration: underline; }
    .stats-bar { font-size: 12px; color: var(--text-light); margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; }
  </style></head><body>
  <div class="container" style="max-width: 1220px;">
    <div class="card">
      <div class="header-bar">
        <h2 style="margin:0;">📜 部署记录</h2>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button id="btnRefreshRecords" class="btn-primary btn-sm" style="background:#64748b;">🔄 刷新</button>
          <button id="btnExportXlsx" class="btn-export-xlsx btn-sm">📊 导出 XLSX</button>
          <button id="btnExportJsonRecords" class="btn-export-json btn-sm">📥 导出 JSON</button>
          <button id="btnClearRecords" class="btn-danger btn-sm">🗑️ 清空记录</button>
        </div>
      </div>

      <div class="toolbar">
        <input type="text" id="filterKeyword" placeholder="搜索项目名称 / 服务器 / 域名 / KV / 环境变量 / 地址...">
        <select id="filterMethod" style="max-width: 140px;">
          <option value="">全部部署方式</option>
          <option value="Worker">Worker</option>
          <option value="Pages">Pages</option>
        </select>
        <select id="filterStatus" style="max-width: 130px;">
          <option value="">全部状态</option>
          <option value="成功">成功</option>
          <option value="失败">失败</option>
        </select>
      </div>

      <div class="stats-bar">
        <span id="recordCountInfo">共 0 条记录</span>
        <span>注：记录保留最近 200 条部署明细；清空需连续点击两次确认</span>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>部署时间</th>
              <th>状态</th>
              <th>部署服务器</th>
              <th>部署方式</th>
              <th>项目名称</th>
              <th>KV变量</th>
              <th>KV仓库</th>
              <th>环境变量名</th>
              <th>环境变量值</th>
              <th>项目子域名</th>
              <th>绑定自定义域名</th>
              <th>绑定CF域名</th>
              <th>文件地址</th>
              <th>触发来源</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="recordsTableBody">
            <tr><td colspan="15" style="text-align:center; padding:24px; color:var(--text-light);">加载中...</td></tr>
          </tbody>
        </table>
      </div>

      <div class="nav-links">
        <a href="/dashboard">📋 常用部署</a>
        <a href="/accounts">⚙️ 账户设置</a>
        <a href="/">🏠 返回主页</a>
      </div>
    </div>
  </div>

  <div id="logDetailModal" class="modal">
    <div class="modal-content" style="max-width: 650px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <h3 id="logModalTitle" style="margin:0; font-size:16px;">部署日志详情</h3>
        <button id="closeLogModal" class="btn-icon" style="font-size:16px;">✖</button>
      </div>
      <textarea id="logDetailText" readonly style="height: 360px;"></textarea>
    </div>
  </div>

  <script>
    (function () {
      let allRecords = [];
      let filteredRecords = [];
      let clearConfirmTimer = null;
      let isClearArmed = false;

      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
      }

      function normalizeKvItems(r) {
        if (Array.isArray(r.kvItems) && r.kvItems.length > 0) return r.kvItems;
        if (r.kvVar || r.kvRepo) {
          return [{ name: r.kvVar || '-', repo: r.kvRepo || '-', action: '', isNew: false }];
        }
        return [];
      }

      function normalizeEnvItems(r) {
        if (Array.isArray(r.envItems) && r.envItems.length > 0) return r.envItems;
        if (r.envVars || r.envValues) {
          return [{ name: r.envVars || '-', value: r.envValues || '-', isNew: false }];
        }
        return [];
      }

      function renderTable() {
        const kw = document.getElementById('filterKeyword').value.trim().toLowerCase();
        const methodFilter = document.getElementById('filterMethod').value;
        const statusFilter = document.getElementById('filterStatus').value;

        filteredRecords = allRecords.filter(r => {
          if (methodFilter && r.method !== methodFilter) return false;
          if (statusFilter && r.status !== statusFilter) return false;
          if (kw) {
            const kvs = normalizeKvItems(r);
            const envs = normalizeEnvItems(r);
            const hay = [
              r.time, r.server, r.method, r.projectName,
              r.subdomain, r.customDomains, r.cfDomain, r.sourceUrl, r.triggerSource,
              ...kvs.map(k => \`\${k.name} \${k.repo} \${k.action}\`),
              ...envs.map(e => \`\${e.name} \${e.value}\`)
            ].join(' ').toLowerCase();
            if (!hay.includes(kw)) return false;
          }
          return true;
        });

        document.getElementById('recordCountInfo').textContent = \`显示 \${filteredRecords.length} / 共 \${allRecords.length} 条记录\`;
        const tbody = document.getElementById('recordsTableBody');

        if (filteredRecords.length === 0) {
          tbody.innerHTML = '<tr><td colspan="15" style="text-align:center; padding:24px; color:var(--text-light);">暂无符合条件的部署记录</td></tr>';
          return;
        }

        tbody.innerHTML = filteredRecords.map((r, idx) => {
          const isOk = r.status === '成功';
          const isW = r.method === 'Worker';
          const customDomHtml = r.customDomains
            ? r.customDomains.split(',').map(d => d.trim()).filter(Boolean).map(d => {
                const href = d.startsWith('http') ? d : 'https://' + d;
                return \`<a class="domain-link" href="\${escapeHtml(href)}" target="_blank" rel="noopener">\${escapeHtml(d)}</a>\`;
              }).join('')
            : '<span style="color:#94a3b8;">-</span>';

          const cfDomHtml = r.cfDomain
            ? (r.cfDomain.startsWith('http')
                ? \`<a class="domain-link" href="\${escapeHtml(r.cfDomain)}" target="_blank" rel="noopener">\${escapeHtml(r.cfDomain)}</a>\`
                : \`<span style="color:#059669;">\${escapeHtml(r.cfDomain)}</span>\`)
            : '<span style="color:#94a3b8;">-</span>';

          const kvs = normalizeKvItems(r);
          const kvVarHtml = kvs.length > 0
            ? kvs.map(k => \`<div><span class="kv-chip \${k.isNew ? 'kv-chip-new' : ''}">\${escapeHtml(k.name || '-')}</span></div>\`).join('')
            : '<span style="color:#94a3b8;">-</span>';

          const kvRepoHtml = kvs.length > 0
            ? kvs.map(k => {
                const actTxt = k.action ? \` [\${escapeHtml(k.action)}]\` : '';
                return \`<div><span class="kv-chip \${k.isNew ? 'kv-chip-new' : ''}">\${escapeHtml(k.repo || '-')}\${actTxt}</span></div>\`;
              }).join('')
            : '<span style="color:#94a3b8;">-</span>';

          const envs = normalizeEnvItems(r);
          const envNameHtml = envs.length > 0
            ? envs.map(e => \`<div><span class="env-chip \${e.isNew ? 'env-chip-new' : ''}">\${escapeHtml(e.name || '-')}</span></div>\`).join('')
            : '<span style="color:#94a3b8;">-</span>';

          const envValHtml = envs.length > 0
            ? envs.map(e => \`<div style="max-width:160px; word-break:break-all;"><span class="env-chip \${e.isNew ? 'env-chip-new' : ''}">\${escapeHtml(e.value ?? '-')}</span></div>\`).join('')
            : '<span style="color:#94a3b8;">-</span>';

          return \`
            <tr>
              <td style="white-space:nowrap;">\${escapeHtml(r.time)}<div style="font-size:11px;color:#94a3b8;">\${escapeHtml(r.duration || '')}</div></td>
              <td><span class="badge \${isOk ? 'badge-ok' : 'badge-fail'}">\${escapeHtml(r.status)}</span></td>
              <td class="url-cell">\${escapeHtml(r.server || '-')}</td>
              <td><span class="badge \${isW ? 'badge-w' : 'badge-p'}">\${escapeHtml(r.method)}</span></td>
              <td><strong>\${escapeHtml(r.projectName || '-')}</strong></td>
              <td>\${kvVarHtml}</td>
              <td>\${kvRepoHtml}</td>
              <td>\${envNameHtml}</td>
              <td>\${envValHtml}</td>
              <td>\${r.subdomain ? escapeHtml(r.subdomain) : '<span style="color:#94a3b8;">-</span>'}</td>
              <td class="url-cell">\${customDomHtml}</td>
              <td class="url-cell">\${cfDomHtml}</td>
              <td class="url-cell">\${escapeHtml(r.sourceUrl || '-')}</td>
              <td style="white-space:nowrap;">\${escapeHtml(r.triggerSource || '-')}</td>
              <td><button class="btn-primary btn-sm view-log-btn" data-idx="\${idx}" style="padding:4px 10px; font-size:12px; background:#475569;">日志</button></td>
            </tr>
          \`;
        }).join('');

        tbody.querySelectorAll('.view-log-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const rec = filteredRecords[parseInt(this.dataset.idx)];
            if (!rec) return;
            document.getElementById('logModalTitle').textContent = \`日志详情 - \${rec.projectName} (\${rec.time})\`;
            document.getElementById('logDetailText').value = (rec.logs || []).join('\\n') || '暂无日志';
            document.getElementById('logDetailModal').classList.add('active');
          });
        });
      }

      async function loadRecords() {
        const res = await fetch('/api/records');
        const data = await res.json();
        allRecords = data.records || [];
        renderTable();
      }

      document.getElementById('filterKeyword').addEventListener('input', renderTable);
      document.getElementById('filterMethod').addEventListener('change', renderTable);
      document.getElementById('filterStatus').addEventListener('change', renderTable);
      document.getElementById('btnRefreshRecords').addEventListener('click', loadRecords);
      document.getElementById('closeLogModal').addEventListener('click', () => {
        document.getElementById('logDetailModal').classList.remove('active');
      });

      const clearBtn = document.getElementById('btnClearRecords');
      clearBtn.addEventListener('click', async () => {
        if (!isClearArmed) {
          isClearArmed = true;
          clearBtn.textContent = '⚠️ 再次点击确认清空';
          clearBtn.style.background = '#b91c1c';
          clearConfirmTimer = setTimeout(() => {
            isClearArmed = false;
            clearBtn.textContent = '🗑️ 清空记录';
            clearBtn.style.background = '';
          }, 4000);
          return;
        }
        clearTimeout(clearConfirmTimer);
        isClearArmed = false;
        clearBtn.textContent = '🗑️ 清空记录';
        clearBtn.style.background = '';
        await fetch('/api/records', { method: 'DELETE' });
        loadRecords();
      });

      document.getElementById('btnExportJsonRecords').addEventListener('click', () => {
        const exportPayload = filteredRecords.map(r => {
          const kvs = normalizeKvItems(r);
          const envs = normalizeEnvItems(r);
          return {
            部署时间: r.time,
            状态: r.status,
            部署服务器: r.server,
            部署方式: r.method,
            项目名称: r.projectName,
            KV变量: kvs.map(k => k.name).join(', '),
            KV仓库: kvs.map(k => \`\${k.repo}\${k.action ? ' (' + k.action + ')' : ''}\`).join(', '),
            环境变量名: envs.map(e => e.name).join(', '),
            环境变量值: envs.map(e => e.value ?? '').join(', '),
            项目子域名: r.subdomain || '',
            绑定自定义域名: r.customDomains,
            绑定CF域名: r.cfDomain,
            文件地址: r.sourceUrl,
            触发来源: r.triggerSource,
            耗时: r.duration
          };
        });
        const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = \`deploy_records_\${new Date().toISOString().slice(0, 10)}.json\`;
        a.click();
        URL.revokeObjectURL(url);
      });

      document.getElementById('btnExportXlsx').addEventListener('click', () => {
        if (typeof XLSX === 'undefined') {
          alert('XLSX 库加载失败，请检查网络连接或使用 JSON 导出');
          return;
        }
        const rows = filteredRecords.map(r => {
          const kvs = normalizeKvItems(r);
          const envs = normalizeEnvItems(r);
          return {
            '部署时间': r.time || '',
            '状态': r.status || '',
            '部署服务器': r.server || '',
            '部署方式': r.method || '',
            '项目名称': r.projectName || '',
            'KV变量': kvs.map(k => k.name).join('\\n'),
            'KV仓库': kvs.map(k => \`\${k.repo}\${k.action ? ' (' + k.action + ')' : ''}\`).join('\\n'),
            '环境变量名': envs.map(e => e.name).join('\\n'),
            '环境变量值': envs.map(e => e.value ?? '').join('\\n'),
            '项目子域名': r.subdomain || '',
            '绑定自定义域名': r.customDomains || '',
            '绑定CF域名': r.cfDomain || '',
            '文件地址': r.sourceUrl || '',
            '触发来源': r.triggerSource || '',
            '耗时': r.duration || ''
          };
        });
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '部署记录');
        XLSX.writeFile(wb, \`deploy_records_\${new Date().toISOString().slice(0, 10)}.xlsx\`);
      });

      loadRecords();
    })();
  </script>
</body></html>`;
}
