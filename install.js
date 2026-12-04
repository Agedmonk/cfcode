const CURRENT_VERSION = "1.5.202612041508"; // 当前版本号，置于顶部方便随时修改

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
    if (path === "/api/usage" && request.method === "POST") return handleQueryUsage(request, env);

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
const DAILY_USAGE_QUOTA = 100000;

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

function normalizeUsageAliases(rawAliases) {
  const map = {};
  if (!rawAliases || typeof rawAliases !== "object") return map;
  Object.entries(rawAliases).forEach(([k, v]) => {
    const rawName = String(k || "").trim();
    const alias = String(v || "").trim();
    if (rawName && alias) {
      map[rawName] = alias;
    }
  });
  return map;
}

function getDeployApiToken(acc) {
  if (!acc) return "";
  const tokens = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  const deployMode = acc.deployTokenMode || "selected";
  if (deployMode === "other") {
    return String(acc.deployOtherToken || "").trim();
  }
  if (deployMode && deployMode !== "selected") {
    const found = tokens.find(t => t.id === deployMode);
    if (found && found.value) return found.value;
  }
  const active = tokens.find(t => t.active) || tokens[0];
  return active ? active.value : (acc.token || "");
}

function getQueryApiToken(acc) {
  if (!acc) return "";
  const tokens = normalizeApiTokensList(acc.apiTokens, acc.token || "");
  const queryMode = acc.queryTokenMode || "selected";
  if (queryMode === "other") {
    return String(acc.queryOtherToken || "").trim();
  }
  if (queryMode && queryMode !== "selected") {
    const found = tokens.find(t => t.id === queryMode);
    if (found && found.value) return found.value;
  }
  const active = tokens.find(t => t.active) || tokens[0];
  return active ? active.value : (acc.token || "");
}

function getActiveApiToken(acc) {
  return getDeployApiToken(acc);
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

// ==================== 用量查询与项目别名解析逻辑（参考 worker用量仪表板.js） ====================
async function fetchUsageProjectMap(accountId, apiToken) {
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
    console.error("拉取用量项目映射失败:", e);
  }
  return map;
}

function resolveUsageProjectDisplayName(rawName, projectMap, aliasMap) {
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

  if (nameStr.startsWith('pages-worker--')) {
    let cleaned = nameStr.replace('pages-worker--', '');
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

async function fetchAccountUsageStats(userId, apiKey, aliasMap = {}) {
  const defaultReturn = {
    workerCount: null,
    pagesCount: null,
    totalCount: null,
    workersDetails: [],
    pagesDetails: [],
    error: ""
  };
  if (!userId || !apiKey) return { ...defaultReturn, error: "缺少 Account ID 或查询 Token" };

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
    fetchUsageProjectMap(userId, apiKey)
  ]);

  if (resTotals.errors || !resTotals.data) {
    return { ...defaultReturn, error: "查询失败或 Token 权限不足" };
  }

  const acc = resTotals.data.viewer?.accounts?.[0];
  if (!acc) {
    return { ...defaultReturn, error: "未获取到账户用量数据" };
  }

  const sum = (a) => a?.reduce((t, i) => t + (i?.sum?.requests || 0), 0) || 0;
  const workerCount = sum(acc.workers);
  const pagesCount = sum(acc.pages);
  const totalCount = workerCount + pagesCount;

  let workersData = [];
  let pagesData = [];

  if (workerCount > 0) {
    let resW = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: workersInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    if (resW.errors) {
      resW = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: workersInvocationsGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    }
    if (!resW.errors && resW.data?.viewer?.accounts?.[0]?.details) {
      workersData = resW.data.viewer.accounts[0].details;
    }
  }

  if (pagesCount > 0) {
    let resP = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { projectName } sum { requests } } } } }`);
    if (resP.errors || !resP.data?.viewer?.accounts?.[0]?.details) {
      resP = await fetchGQL(`query { viewer { accounts(filter: {accountTag: "${userId}"}) { details: pagesFunctionsInvocationsAdaptiveGroups(limit: 1000, filter: {datetime_geq: "${startOfTodayUtc}", datetime_leq: "${endTimeUtc}"}) { dimensions { scriptName } sum { requests } } } } }`);
    }
    if (!resP.errors && resP.data?.viewer?.accounts?.[0]?.details) {
      pagesData = resP.data.viewer.accounts[0].details;
    }
  }

  const workerAgg = new Map();
  const pageAgg = new Map();
  const processedPages = new Set();

  if (pagesData.length > 0) {
    pagesData.forEach(d => {
      const raw = String(d?.dimensions?.projectName || d?.dimensions?.scriptName || '未知_Pages');
      processedPages.add(raw);
      const cnt = Number(d?.sum?.requests || 0);
      pageAgg.set(raw, (pageAgg.get(raw) || 0) + cnt);
    });
  }

  if (workersData.length > 0) {
    workersData.forEach(d => {
      const raw = String(d?.dimensions?.scriptName || '未知_Worker');
      const cnt = Number(d?.sum?.requests || 0);
      if (raw.startsWith('pages-worker--')) {
        if (!processedPages.has(raw)) {
          pageAgg.set(raw, (pageAgg.get(raw) || 0) + cnt);
        }
      } else {
        workerAgg.set(raw, (workerAgg.get(raw) || 0) + cnt);
      }
    });
  }

  const workersDetails = Array.from(workerAgg.entries())
    .map(([rawName, count]) => ({
      rawName,
      originalName: projectMap[rawName] || rawName,
      displayName: resolveUsageProjectDisplayName(rawName, projectMap, aliasMap),
      count
    }))
    .filter(d => d.count > 0)
    .sort((a, b) => b.count - a.count);

  const pagesDetails = Array.from(pageAgg.entries())
    .map(([rawName, count]) => ({
      rawName,
      originalName: rawName,
      displayName: resolveUsageProjectDisplayName(rawName, projectMap, aliasMap),
      count
    }))
    .filter(d => d.count > 0)
    .sort((a, b) => b.count - a.count);

  return {
    workerCount,
    pagesCount,
    totalCount,
    quota: DAILY_USAGE_QUOTA,
    workersDetails,
    pagesDetails,
    error: ""
  };
}

async function handleQueryUsage(request, env) {
  try {
    const body = await request.json().catch(() => ({}));
    const identifier = String(body.identifier || "").trim();
    const data = await getStoredData(env);
    let acc = identifier ? data.accounts.find(a => a.identifier === identifier) : null;

    const accountId = String(body.accountId || (acc ? acc.accountId : "") || "").trim();
    const queryMode = body.queryTokenMode || (acc ? acc.queryTokenMode : "selected");
    const queryOtherToken = body.queryOtherToken !== undefined ? String(body.queryOtherToken || "").trim() : (acc ? acc.queryOtherToken : "");
    const apiTokens = Array.isArray(body.apiTokens) ? body.apiTokens : (acc ? acc.apiTokens : []);
    const fallbackToken = body.token !== undefined ? String(body.token || "").trim() : (acc ? acc.token : "");

    const tempAcc = {
      ...(acc || {}),
      apiTokens,
      token: fallbackToken,
      queryTokenMode: queryMode,
      queryOtherToken
    };
    const token = String(body.queryToken || "").trim() || getQueryApiToken(tempAcc);
    const aliases = body.usageAliases && typeof body.usageAliases === "object"
      ? normalizeUsageAliases(body.usageAliases)
      : (acc ? normalizeUsageAliases(acc.usageAliases) : {});

    const usage = await fetchAccountUsageStats(accountId, token, aliases);
    return new Response(JSON.stringify({ success: usage.totalCount !== null, usage }), {
      headers: { "Content-Type": "application/json" }
    });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500 });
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
      const showOnDashboard = a.show !== false;
      const showUsage = showOnDashboard && (a.showUsage === true);
      const validTokenIds = new Set(tokens.map(t => t.id));
      const rawDeployMode = a.deployTokenMode || "selected";
      const deployTokenMode = (rawDeployMode === "selected" || rawDeployMode === "other" || validTokenIds.has(rawDeployMode))
        ? rawDeployMode
        : "selected";
      const rawQueryMode = a.queryTokenMode || "selected";
      const queryTokenMode = (rawQueryMode === "selected" || rawQueryMode === "other" || validTokenIds.has(rawQueryMode))
        ? rawQueryMode
        : "selected";

      return {
        ...a,
        description: String(a.description || "").trim(),
        cfAccount: String(a.cfAccount || "").trim(),
        cfPassword: String(a.cfPassword || ""),
        emailPassword: String(a.emailPassword || ""),
        apiKey: String(a.apiKey || "").trim(),
        apiTokens: tokens,
        token: activeTok ? activeTok.value : (a.token || ""),
        deployTokenMode,
        deployOtherToken: String(a.deployOtherToken || "").trim(),
        queryTokenMode,
        queryOtherToken: String(a.queryOtherToken || "").trim(),
        usageAliases: normalizeUsageAliases(a.usageAliases),
        customDomains: domains,
        domain: domains.filter(d => d.show).map(d => d.domain).join(", "),
        cfDomain: a.cfDomain === true,
        show: showOnDashboard,
        showUsage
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
  const resolvedToken = p.token || (matchedAcc ? getDeployApiToken(matchedAcc) : "");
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
  const resolvedToken = q.get("token") || (matchedAcc ? getDeployApiToken(matchedAcc) : "");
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
  const resolvedToken = b.apiToken || (matchedAcc ? getDeployApiToken(matchedAcc) : "");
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
  const resolvedToken = b.apiToken || (matchedAcc ? getDeployApiToken(matchedAcc) : "");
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
    body.deployTokenMode = body.deployTokenMode || "selected";
    body.deployOtherToken = String(body.deployOtherToken || "").trim();
    body.queryTokenMode = body.queryTokenMode || "selected";
    body.queryOtherToken = String(body.queryOtherToken || "").trim();
    body.usageAliases = normalizeUsageAliases(body.usageAliases);
    body.show = body.show !== false;
    body.showUsage = body.show && (body.showUsage === true);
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
            <h3>📋 服务器设置、用量查询与别名配置说明</h3>
            <p>点击底部 <strong>📋 常用部署</strong> -> <strong>⚙️ 账户设置</strong>，支持服务器组、账户信息、用量查询与项目别名及常用部署页用量展示：</p>
            <pre><code>1. 组标识与组说明：
   - 组标识名称与组说明平分宽度且保持展开，支持直接修改原组标识名称（不会新建残留旧标识）。

2. 账户信息、API Token 区与查询项目别名配置：
   - “账户信息”包含 CF 登录账号、CF 登录密码、对应邮箱登录密码、Account ID、API Key、API Token 区及默认收起的“绑定的域名区”。
   - API Token 区上方提供“部署使用”和“查询使用”下拉列表（含全部 Token 标识及“其它”，选“其它”时下方出现输入框可录入其它 Token）；Token 列表条目左侧按状态显示绿色 [部署]、绿色 [查询] 或灰色 [备用]。
   - API Token 区下方提供“查询项目别名配置”，列出该服务器有用量的项目原名（Worker 为项目名，Pages 为原始 ID），可在每个项目下方录入别名；未录别名则显示原名。

3. 常用部署页开关与用量进度条明细：
   - “在常用部署页显示此服务器组”勾选后，“显示本服务器用量”选项框才会激活；未勾选“显示本服务器用量”的服务器不请求也不显示用量。
   - 勾选“显示本服务器用量”时，使用“查询使用”Token 请求用量，并在常用部署页该服务器标签 CF域名状态右侧显示进度条（绿色表示 Worker 用量占比，蓝色表示 Pages 用量占比，白底表示剩余用量占比）。
   - 点击进度条展开/收起详情，分两列分别列出 Worker / Pages 各项目用量（按用量由多到少排列，用量 0 不显示；有别名显示别名，无别名显示原名）。</code></pre>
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

        const deployMode = targetAcc.deployTokenMode || 'selected';
        let activeTok = '';
        if (deployMode === 'other') {
          activeTok = targetAcc.deployOtherToken || '';
        } else if (deployMode !== 'selected' && Array.isArray(targetAcc.apiTokens)) {
          activeTok = targetAcc.apiTokens.find(t => t.id === deployMode)?.value || '';
        }
        if (!activeTok) {
          activeTok = (Array.isArray(targetAcc.apiTokens) && (targetAcc.apiTokens.find(t => t.active)?.value || targetAcc.apiTokens[0]?.value)) || targetAcc.token || '';
        }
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

// ==================== 常用部署页面（三列：项目分组列在最左 + Workers + Pages + 用量进度条与双列明细） ====================
function getDashboardPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>常用部署</title><style>${GLOBAL_STYLE}
    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; gap: 10px; }
    .account-header:hover { background: #f1f2f6; }
    .account-header-main { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; flex: 1; min-width: 0; }
    .account-name { font-size: 14px; font-weight: 600; color: #1e293b; }
    .account-desc-tag { font-size: 11px; color: #475569; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-domain-tag { font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-cf-tag { font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 500; }
    .account-cf-tag.on { color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; }
    .account-cf-tag.off { color: #64748b; background: #f1f5f9; }

    .usage-bar-wrap { display: inline-flex; align-items: center; gap: 6px; margin-left: 8px; vertical-align: middle; }
    .usage-progress-btn { position: relative; width: 132px; height: 18px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 999px; overflow: hidden; display: inline-flex; align-items: center; cursor: pointer; padding: 0; flex-shrink: 0; }
    .usage-progress-btn:hover { border-color: #94a3b8; }
    .usage-seg-worker { height: 100%; background: #10b981; transition: width 0.3s ease; }
    .usage-seg-pages { height: 100%; background: #3b82f6; transition: width 0.3s ease; }
    .usage-progress-text { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; color: #1e293b; pointer-events: none; line-height: 1; }
    .usage-progress-text.light { color: #ffffff; text-shadow: 0 1px 2px rgba(0,0,0,0.35); }
    .usage-status-note { font-size: 11px; color: #64748b; }

    .usage-detail-panel { display: none; padding: 10px 14px; background: #f8fafc; border-top: 1px dashed #cbd5e1; }
    .usage-detail-panel.active { display: block; }
    .usage-detail-meta { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 11px; color: #475569; margin-bottom: 8px; }
    .usage-legend { display: flex; align-items: center; gap: 10px; font-size: 11px; color: #475569; }
    .usage-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
    .usage-two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .usage-col-box { background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px 10px; min-width: 0; }
    .usage-col-title { font-size: 12px; font-weight: 600; color: #1e293b; margin-bottom: 6px; padding-bottom: 4px; border-bottom: 1px solid #f1f5f9; }
    .usage-proj-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 11.5px; padding: 3px 0; border-bottom: 1px dashed #f1f5f9; }
    .usage-proj-row:last-child { border-bottom: none; }
    .usage-proj-name { color: #334155; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .usage-proj-cnt { font-family: 'SF Mono', 'Fira Code', monospace; font-weight: 600; flex-shrink: 0; }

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
      .usage-two-col { grid-template-columns: 1fr; }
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
    const usageCacheByIdentifier = new Map();
    const usageDetailOpenSet = new Set();

    async function loadAccounts() {
      const res = await fetch('/api/accounts');
      const data = await res.json();
      if (data.success) {
        allAccounts = data.accounts || [];
        allWorkerProjects = data.workerProjects || [];
        allPageProjects = data.pageProjects || [];
        allProjectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
        renderAccounts();
        fetchEnabledAccountsUsage();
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

    function getDeployTokenForAccount(acc) {
      if (!acc) return '';
      const mode = acc.deployTokenMode || 'selected';
      if (mode === 'other') {
        return String(acc.deployOtherToken || '').trim();
      }
      if (mode && mode !== 'selected' && Array.isArray(acc.apiTokens)) {
        const specific = acc.apiTokens.find(t => t.id === mode);
        if (specific && specific.value) return specific.value;
      }
      if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
        const act = acc.apiTokens.find(t => t.active) || acc.apiTokens[0];
        if (act && act.value) return act.value;
      }
      return acc.token || '';
    }

    function getQueryTokenForAccount(acc) {
      if (!acc) return '';
      const mode = acc.queryTokenMode || 'selected';
      if (mode === 'other') {
        return String(acc.queryOtherToken || '').trim();
      }
      if (mode && mode !== 'selected' && Array.isArray(acc.apiTokens)) {
        const specific = acc.apiTokens.find(t => t.id === mode);
        if (specific && specific.value) return specific.value;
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

    function renderUsageProgressHtml(account) {
      if (!account || account.show === false || account.showUsage !== true) return '';
      const cached = usageCacheByIdentifier.get(account.identifier);
      if (!cached || cached.loading) {
        return '<span class="usage-bar-wrap" onclick="event.stopPropagation();"><span class="usage-status-note">用量加载中...</span></span>';
      }
      if (!cached.ok || !cached.data || cached.data.totalCount === null) {
        return '<span class="usage-bar-wrap" onclick="event.stopPropagation();"><span class="usage-status-note" style="color:#dc2626;" title="' + escapeHtml(cached.error || '查询失败') + '">用量查询失败</span></span>';
      }
      const u = cached.data;
      const quota = u.quota || 100000;
      const wPct = Math.min(Math.max(((u.workerCount || 0) / quota) * 100, 0), 100);
      const pPct = Math.min(Math.max(((u.pagesCount || 0) / quota) * 100, 0), 100);
      const totalPctNum = Math.min(((u.totalCount || 0) / quota) * 100, 100);
      const totalPctText = totalPctNum.toFixed(1) + '%';
      const isOpen = usageDetailOpenSet.has(account.identifier);

      return '<span class="usage-bar-wrap" onclick="event.stopPropagation();">' +
        '<button type="button" class="usage-progress-btn" data-acc-id-name="' + escapeHtml(account.identifier) + '" title="点击' + (isOpen ? '收起' : '展开') + '用量详情 (Worker: ' + (u.workerCount || 0).toLocaleString() + ' / Pages: ' + (u.pagesCount || 0).toLocaleString() + ' / 总额度: ' + quota.toLocaleString() + ')">' +
          '<span class="usage-seg-worker" style="width:' + wPct.toFixed(2) + '%;"></span>' +
          '<span class="usage-seg-pages" style="width:' + pPct.toFixed(2) + '%;"></span>' +
          '<span class="usage-progress-text ' + (totalPctNum > 55 ? 'light' : '') + '">' + totalPctText + '</span>' +
        '</button>' +
      '</span>';
    }

    function renderUsageDetailPanelHtml(account) {
      if (!account || account.show === false || account.showUsage !== true) return '';
      const isOpen = usageDetailOpenSet.has(account.identifier);
      const cached = usageCacheByIdentifier.get(account.identifier);
      if (!cached || !cached.ok || !cached.data || cached.data.totalCount === null) {
        return '<div class="usage-detail-panel' + (isOpen ? ' active' : '') + '" id="usagePanel_' + encodeURIComponent(account.identifier) + '">' +
          '<div style="font-size:12px; color:#dc2626;">' + escapeHtml(cached?.error || '暂无可用用量明细') + '</div>' +
        '</div>';
      }

      const u = cached.data;
      const wList = (u.workersDetails || []).filter(i => (i.count || 0) > 0).sort((a, b) => b.count - a.count);
      const pList = (u.pagesDetails || []).filter(i => (i.count || 0) > 0).sort((a, b) => b.count - a.count);

      const wRowsHtml = wList.length > 0
        ? wList.map(item =>
            '<div class="usage-proj-row">' +
              '<span class="usage-proj-name" title="原名: ' + escapeHtml(item.originalName || item.rawName) + '">' + escapeHtml(item.displayName || item.rawName) + '</span>' +
              '<span class="usage-proj-cnt" style="color:#047857;">' + Number(item.count || 0).toLocaleString() + '</span>' +
            '</div>'
          ).join('')
        : '<div style="font-size:11px; color:#94a3b8; padding:6px 0;">无用量大于 0 的 Worker 项目</div>';

      const pRowsHtml = pList.length > 0
        ? pList.map(item =>
            '<div class="usage-proj-row">' +
              '<span class="usage-proj-name" title="原名: ' + escapeHtml(item.originalName || item.rawName) + '">' + escapeHtml(item.displayName || item.rawName) + '</span>' +
              '<span class="usage-proj-cnt" style="color:#1d4ed8;">' + Number(item.count || 0).toLocaleString() + '</span>' +
            '</div>'
          ).join('')
        : '<div style="font-size:11px; color:#94a3b8; padding:6px 0;">无用量大于 0 的 Pages 项目</div>';

      return '<div class="usage-detail-panel' + (isOpen ? ' active' : '') + '" id="usagePanel_' + encodeURIComponent(account.identifier) + '">' +
        '<div class="usage-detail-meta">' +
          '<div class="usage-legend">' +
            '<span><i class="usage-dot" style="background:#10b981;"></i>Worker: <b>' + Number(u.workerCount || 0).toLocaleString() + '</b></span>' +
            '<span><i class="usage-dot" style="background:#3b82f6;"></i>Pages: <b>' + Number(u.pagesCount || 0).toLocaleString() + '</b></span>' +
            '<span><i class="usage-dot" style="background:#e2e8f0;"></i>合计 / 配额: <b>' + Number(u.totalCount || 0).toLocaleString() + ' / ' + Number(u.quota || 100000).toLocaleString() + '</b></span>' +
          '</div>' +
          '<span style="color:#94a3b8; font-size:11px;">再次点击进度条可收起</span>' +
        '</div>' +
        '<div class="usage-two-col">' +
          '<div class="usage-col-box">' +
            '<div class="usage-col-title" style="color:#047857;">🚀 Worker 项目 (' + wList.length + ')</div>' +
            wRowsHtml +
          '</div>' +
          '<div class="usage-col-box">' +
            '<div class="usage-col-title" style="color:#1d4ed8;">📄 Pages 项目 (' + pList.length + ')</div>' +
            pRowsHtml +
          '</div>' +
        '</div>' +
      '</div>';
    }

    async function fetchEnabledAccountsUsage() {
      const enabledAccounts = allAccounts.filter(acc => acc && acc.show !== false && acc.showUsage === true);
      if (enabledAccounts.length === 0) return;

      enabledAccounts.forEach(acc => {
        usageCacheByIdentifier.set(acc.identifier, { loading: true });
      });
      renderAccounts();

      await Promise.all(enabledAccounts.map(async (acc) => {
        try {
          const queryToken = getQueryTokenForAccount(acc);
          const res = await fetch('/api/usage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: acc.identifier,
              accountId: acc.accountId,
              queryToken,
              usageAliases: acc.usageAliases || {}
            })
          });
          const data = await res.json();
          if (data.success && data.usage) {
            usageCacheByIdentifier.set(acc.identifier, { loading: false, ok: true, data: data.usage, error: '' });
          } else {
            usageCacheByIdentifier.set(acc.identifier, { loading: false, ok: false, data: null, error: data.usage?.error || data.error || '查询失败' });
          }
        } catch (err) {
          usageCacheByIdentifier.set(acc.identifier, { loading: false, ok: false, data: null, error: err.message });
        }
        renderAccounts();
      }));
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
        const usageProgressHtml = renderUsageProgressHtml(account);
        const usageDetailHtml = renderUsageDetailPanelHtml(account);

        const accDiv = document.createElement('div');
        accDiv.className = 'account-item';
        accDiv.innerHTML =
          '<div class="account-header" data-acc-index="' + accIndex + '">' +
            '<div class="account-header-main"><input type="checkbox" class="account-checkbox" data-acc-index="' + accIndex + '"><span class="account-name">' + escapeHtml(account.identifier) + '</span>' + descBadge + domainBadge + cfBadge + usageProgressHtml + '</div>' +
            '<span class="arrow" style="color:#94a3b8; font-size:12px; flex-shrink:0;">▼</span>' +
          '</div>' +
          usageDetailHtml +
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

      document.querySelectorAll('.usage-progress-btn').forEach(btn => {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          const ident = this.dataset.accIdName;
          if (!ident) return;
          if (usageDetailOpenSet.has(ident)) {
            usageDetailOpenSet.delete(ident);
          } else {
            usageDetailOpenSet.add(ident);
          }
          const card = this.closest('.account-item');
          const panel = card ? card.querySelector('.usage-detail-panel') : null;
          if (panel) {
            panel.classList.toggle('active', usageDetailOpenSet.has(ident));
          }
        });
      });

      document.querySelectorAll('.account-header').forEach(h => h.addEventListener('click', function (e) {
        if (e.target.tagName === 'INPUT' || e.target.closest('.usage-bar-wrap')) return;
        const list = this.nextElementSibling && this.nextElementSibling.classList.contains('project-list')
          ? this.nextElementSibling
          : this.parentElement.querySelector('.project-list');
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
          const deployToken = getDeployTokenForAccount(item.account);

          const payload = {
            type: item.type, id: item.account.accountId, token: deployToken,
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

// ==================== 账户与项目模板设置页面 ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>账户设置</title><style>${GLOBAL_STYLE}
    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.02); overflow: hidden; }
    .account-header { background: #fafbfc; padding: 12px 15px; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    .account-title { font-weight: 600; font-size: 14px; color: #1e293b; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .desc-badge { font-size: 11px; color: #475569; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 2px 6px; border-radius: 4px; font-weight: normal; }
    .domain-badge { font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; font-weight: normal; }
    .cf-status-badge { font-size: 11px; padding: 2px 6px; border-radius: 4px; font-weight: 500; }
    .cf-status-badge.on { color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; }
    .cf-status-badge.off { color: #64748b; background: #f1f5f9; }
    .account-actions { display: flex; align-items: center; gap: 4px; }

    .account-body { display: none; padding: 14px 16px; border-top: 1px solid var(--border); background: #fff; }
    .account-body.active { display: block; }
    .acc-tabs { display: flex; gap: 8px; border-bottom: 1px solid var(--border); padding-bottom: 10px; margin-bottom: 14px; flex-wrap: wrap; }
    .acc-tab-btn { background: #f1f5f9; color: #475569; padding: 7px 14px; font-size: 12.5px; border-radius: 6px; }
    .acc-tab-btn.active { background: var(--primary); color: #fff; }
    .acc-tab-panel { display: none; }
    .acc-tab-panel.active { display: block; }

    .project-list { padding: 10px 15px 15px 15px; border-top: 1px solid var(--border); background: #fafbfc; display: none; }
    .project-list.active { display: block; }
    .project-item { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; margin-bottom: 8px; background: #fff; gap: 10px; }
    .project-info { flex: 1; min-width: 0; font-size: 12.5px; line-height: 1.55; }
    .project-name { font-weight: 600; color: #1e293b; font-size: 13px; }
    .project-meta { color: #64748b; font-size: 11.5px; word-break: break-all; }
    .project-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }

    .add-box { background: #fff; border: 1px solid var(--border); padding: 12px; border-radius: 8px; margin-top: 12px; }
    .add-box h4 { font-size: 13px; font-weight: 600; margin-bottom: 10px; color: #334155; }
    .row-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-bottom: 8px; }
    .kv-row-box, .env-row-box, .domain-row-box, .token-row-box { border: 1px dashed #cbd5e1; padding: 8px 10px; border-radius: 6px; background: #f8fafc; margin-bottom: 8px; }
    .kv-item-row, .env-item-row, .domain-item-row, .token-item-row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; flex-wrap: wrap; }
    .kv-item-row:last-child, .env-item-row:last-child, .domain-item-row:last-child, .token-item-row:last-child { margin-bottom: 0; }

    .token-role-badge { font-size: 11px; padding: 2px 7px; border-radius: 4px; font-weight: 600; flex-shrink: 0; }
    .token-role-badge.deploy { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
    .token-role-badge.query { background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
    .token-role-badge.standby { background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0; }

    .token-mode-bar { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; margin-bottom: 10px; }
    .alias-list-box { border: 1px dashed #cbd5e1; background: #f8fafc; border-radius: 8px; padding: 10px; margin-top: 10px; }
    .alias-item-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; }
    .alias-item-card:last-child { margin-bottom: 0; }
    .alias-raw-line { font-size: 11.5px; color: #475569; margin-bottom: 5px; font-family: 'SF Mono', 'Fira Code', monospace; word-break: break-all; }

    .add-account-box { border: 1px dashed #cbd5e1; padding: 15px; border-radius: 8px; background: #fafbfc; margin-bottom: 20px; }
    .add-account-box h3 { font-size: 14px; font-weight: 600; margin-bottom: 12px; color: #334155; }
    .two-col-equal { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
    .add-account-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin-bottom: 10px; }
    .checkbox-row { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; margin: 10px 0; font-size: 13px; color: #334155; }

    .section-divider { margin: 22px 0; border-top: 1px solid var(--border); padding-top: 18px; }
    .section-title { font-size: 15px; font-weight: 600; color: #1e293b; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }

    .prefix-box { border: 1px dashed #cbd5e1; padding: 14px; border-radius: 8px; background: #fafbfc; margin-bottom: 18px; }
    .prefix-list { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    .prefix-chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; font-size: 12px; }
    .prefix-chip.active { border-color: #10b981; background: #ecfdf5; color: #047857; font-weight: 600; }

    .group-card { border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; background: #fafbfc; }
    .group-header { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 8px; }
    .group-name { font-weight: 600; font-size: 13.5px; color: #1e293b; }
    .group-picker { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; background: #fff; border: 1px solid var(--border); border-radius: 6px; padding: 10px; }
    .picker-col-title { font-size: 12px; font-weight: 600; color: #334155; margin-bottom: 6px; }
    .picker-item { display: flex; align-items: center; font-size: 12px; padding: 3px 0; cursor: pointer; }

    .backup-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .backup-row select { flex: 1; min-width: 220px; }
    .backup-actions { display: flex; gap: 8px; flex-wrap: wrap; }

    .modal-form-group { margin-bottom: 10px; }
    .modal-form-group label { display: block; font-size: 12px; font-weight: 500; color: #475569; margin-bottom: 4px; }
    .modal-footer { display: flex; gap: 8px; margin-top: 14px; }
    .modal-footer button { flex: 1; padding: 10px; }

    @media (max-width: 720px) {
      .two-col-equal { grid-template-columns: 1fr; }
      .token-mode-bar { grid-template-columns: 1fr; }
      .group-picker { grid-template-columns: 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      <h2>⚙️ 账户、分组与部署模板设置</h2>

      <div class="prefix-box">
        <div style="font-size:13.5px; font-weight:600; color:#1e293b; margin-bottom:8px;">🔗 缺省源地址前缀管理（填写相对路径时自动拼接）</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <input type="text" id="newPrefixInput" placeholder="输入前缀地址，如 https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/" style="flex:1; min-width:240px;">
          <button type="button" id="btnAddPrefix" class="btn-primary" style="padding:0 16px;">➕ 添加并设为缺省</button>
        </div>
        <div id="prefixList" class="prefix-list"></div>
      </div>

      <div class="add-account-box">
        <h3>➕ 添加服务器组</h3>
        <div class="two-col-equal">
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">组标识名称 *</label>
            <input type="text" id="newAccId" placeholder="组标识名称 (如 账号1)">
          </div>
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">组说明（可选）</label>
            <input type="text" id="newAccDesc" placeholder="组说明 (如 主力生产/测试备用)">
          </div>
        </div>
        <div class="add-account-grid">
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">CF 登录账号</label>
            <input type="text" id="newCfAccount" placeholder="Cloudflare 邮箱/账号">
          </div>
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">CF 登录密码</label>
            <div class="pwd-wrap">
              <input type="password" id="newCfPassword" placeholder="Cloudflare 登录密码">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">对应邮箱登录密码</label>
            <div class="pwd-wrap">
              <input type="password" id="newEmailPassword" placeholder="邮箱登录密码">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">Account ID *</label>
            <input type="text" id="newAccountId" placeholder="Account ID">
          </div>
          <div>
            <label style="display:block; font-size:12px; color:#475569; margin-bottom:4px;">API Key</label>
            <div class="pwd-wrap">
              <input type="password" id="newApiKey" placeholder="Global API Key（可选）">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
        </div>

        <div class="token-row-box">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <span style="font-size:12px; font-weight:600; color:#334155;">API Token 列表（点击单选标记主选 Token，默认第一条为主选）</span>
            <button type="button" id="btnAddNewTokenRow" class="btn-primary" style="padding:4px 10px; font-size:12px;">➕ 添加 Token</button>
          </div>
          <div id="newTokensList"></div>
        </div>

        <div class="domain-row-box">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <span style="font-size:12px; font-weight:600; color:#334155;">绑定的域名区（勾选“显示”可在常用部署页展示，勾选“使用”可在部署时绑定子域）</span>
            <button type="button" id="btnAddNewDomainRow" class="btn-primary" style="padding:4px 10px; font-size:12px;">➕ 添加域名</button>
          </div>
          <div id="newDomainsList"></div>
        </div>

        <div class="checkbox-row">
          <label style="display:flex; align-items:center; cursor:pointer; margin:0;"><input type="checkbox" id="newCfDomain"> CF域名（开启 workers.dev：Production 开启、Preview 关闭）</label>
          <label style="display:flex; align-items:center; cursor:pointer; margin:0;"><input type="checkbox" id="newAccShow" checked> 在常用部署页显示此服务器组</label>
          <label id="newShowUsageLabel" style="display:flex; align-items:center; cursor:pointer; margin:0; opacity:1;"><input type="checkbox" id="newAccShowUsage"> 显示本服务器用量</label>
        </div>
        <button id="btnAddAccount" class="btn-primary" style="padding: 10px 18px;">保存并添加服务器组</button>
      </div>

      <div id="accountList"></div>

      <div class="section-divider">
        <div class="section-title">
          <span>📦 项目分组管理（组内包含 Workers 与 Pages，仅当某服务器组完整拥有该分组全部项目时，才在常用部署页显示该分组）</span>
          <button type="button" id="btnToggleCreateGroup" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 新建项目分组</button>
        </div>
        <div id="createGroupBox" style="display:none; background:#fafbfc; border:1px dashed #cbd5e1; border-radius:8px; padding:12px; margin-bottom:12px;">
          <div style="margin-bottom:8px;">
            <input type="text" id="newGroupName" placeholder="分组名称（例如：全套节点分组）">
          </div>
          <div id="newGroupPicker" class="group-picker"></div>
          <div style="display:flex; gap:8px; margin-top:10px;">
            <button type="button" id="btnSaveNewGroup" class="btn-primary" style="padding:8px 14px; font-size:12.5px;">保存分组</button>
            <button type="button" id="btnCancelNewGroup" style="background:#e2e8f0; color:#475569; padding:8px 14px; font-size:12.5px;">取消</button>
          </div>
        </div>
        <div id="projectGroupsList"></div>
      </div>

      <div class="section-divider">
        <div class="section-title">
          <span>🚀 全局 Worker 项目库</span>
          <button type="button" id="btnToggleAddWorkerProj" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 新建 Worker 项目</button>
        </div>
        <div id="addWorkerProjBox" class="add-box" style="display:none;">
          <h4>新建全局 Worker 项目</h4>
          <div class="row-grid">
            <input type="text" id="nwProjName" placeholder="Worker 名称 *">
            <input type="text" id="nwProjSubdomain" placeholder="项目子域名 (如 sub，留空不绑自定义域)">
            <input type="text" id="nwProjCodeUrl" placeholder="代码源地址 (支持相对路径或完整URL)">
          </div>
          <div class="kv-row-box">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span style="font-size:12px; font-weight:600; color:#334155;">KV 绑定列表（可多条）</span>
              <button type="button" id="nwBtnAddKv" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 KV</button>
            </div>
            <div id="nwKvRows"></div>
          </div>
          <div class="env-row-box">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span style="font-size:12px; font-weight:600; color:#334155;">项目独立环境变量 (ENV)</span>
              <button type="button" id="nwBtnAddEnv" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 ENV</button>
            </div>
            <div id="nwEnvRows"></div>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <label style="display:flex; align-items:center; font-size:12.5px; cursor:pointer; margin:0;"><input type="checkbox" id="nwProjShow" checked> 在常用部署显示</label>
            <div style="display:flex; gap:8px;">
              <button type="button" id="btnSaveNewWorkerProj" class="btn-primary" style="padding:8px 14px; font-size:12.5px;">保存项目</button>
              <button type="button" id="btnCancelNewWorkerProj" style="background:#e2e8f0; color:#475569; padding:8px 14px; font-size:12.5px;">取消</button>
            </div>
          </div>
        </div>
        <div id="globalWorkerProjList"></div>
      </div>

      <div class="section-divider">
        <div class="section-title">
          <span>📄 全局 Pages 项目库</span>
          <button type="button" id="btnToggleAddPageProj" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 新建 Pages 项目</button>
        </div>
        <div id="addPageProjBox" class="add-box" style="display:none;">
          <h4>新建全局 Pages 项目</h4>
          <div class="row-grid">
            <input type="text" id="npProjName" placeholder="Pages 名称 *">
            <input type="text" id="npProjSubdomain" placeholder="项目子域名 (如 app，留空不绑自定义域)">
            <input type="text" id="npProjZipUrl" placeholder="ZIP 地址 (支持相对路径或完整URL)">
          </div>
          <div class="kv-row-box">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span style="font-size:12px; font-weight:600; color:#334155;">KV 绑定列表（可多条）</span>
              <button type="button" id="npBtnAddKv" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 KV</button>
            </div>
            <div id="npKvRows"></div>
          </div>
          <div class="env-row-box">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
              <span style="font-size:12px; font-weight:600; color:#334155;">项目独立环境变量 (ENV)</span>
              <button type="button" id="npBtnAddEnv" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 ENV</button>
            </div>
            <div id="npEnvRows"></div>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <label style="display:flex; align-items:center; font-size:12.5px; cursor:pointer; margin:0;"><input type="checkbox" id="npProjShow" checked> 在常用部署显示</label>
            <div style="display:flex; gap:8px;">
              <button type="button" id="btnSaveNewPageProj" class="btn-primary" style="padding:8px 14px; font-size:12.5px;">保存项目</button>
              <button type="button" id="btnCancelNewPageProj" style="background:#e2e8f0; color:#475569; padding:8px 14px; font-size:12.5px;">取消</button>
            </div>
          </div>
        </div>
        <div id="globalPageProjList"></div>
      </div>

      <div class="section-divider">
        <div class="section-title"><span>💾 KV 数据备份与管理</span></div>
        <div class="backup-row">
          <select id="backupSelect"><option value="">选择备份快照...</option></select>
          <div class="backup-actions">
            <button id="btnCreateBackup" class="btn-primary" style="padding: 9px 14px; font-size: 13px;">创建备份</button>
            <button id="btnRestoreBackup" class="btn-primary" style="background: #10b981; padding: 9px 14px; font-size: 13px;">恢复选中</button>
            <button id="btnExportAll" class="btn-primary" style="background: #3b82f6; padding: 9px 14px; font-size: 13px;">导出JSON</button>
            <label class="btn-primary" style="background: #8b5cf6; padding: 9px 14px; font-size: 13px; cursor:pointer; margin:0;">导入JSON <input type="file" id="importFile" accept=".json" style="display:none;"></label>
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

  <!-- 编辑服务器组弹窗 -->
  <div id="editAccModal" class="modal">
    <div class="modal-content">
      <h3 style="margin-bottom:14px; font-size:16px;">✏️ 编辑服务器组</h3>
      <div class="two-col-equal">
        <div class="modal-form-group"><label>组标识名称 *</label><input type="text" id="editAccIdentifier"></div>
        <div class="modal-form-group"><label>组说明</label><input type="text" id="editAccDesc" placeholder="组说明（可选）"></div>
      </div>
      <div class="row-grid">
        <div class="modal-form-group"><label>CF 登录账号</label><input type="text" id="editCfAccount"></div>
        <div class="modal-form-group"><label>CF 登录密码</label>
          <div class="pwd-wrap">
            <input type="password" id="editCfPassword">
            <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
          </div>
        </div>
        <div class="modal-form-group"><label>对应邮箱登录密码</label>
          <div class="pwd-wrap">
            <input type="password" id="editEmailPassword">
            <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
          </div>
        </div>
      </div>
      <div class="row-grid">
        <div class="modal-form-group"><label>Account ID *</label><input type="text" id="editAccAccountId"></div>
        <div class="modal-form-group"><label>API Key</label>
          <div class="pwd-wrap">
            <input type="password" id="editAccApiKey">
            <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
          </div>
        </div>
      </div>

      <div class="token-row-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span style="font-size:12px; font-weight:600; color:#334155;">API Token 列表（单选决定默认选中 Token）</span>
          <button type="button" id="editBtnAddTokenRow" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 Token</button>
        </div>

        <div class="token-mode-bar">
          <div>
            <label style="display:block; font-size:11.5px; font-weight:600; color:#047857; margin-bottom:4px;">部署使用</label>
            <select id="editDeployTokenMode"></select>
            <input type="text" id="editDeployOtherToken" placeholder="输入其它部署 Token" style="display:none; margin-top:6px;">
          </div>
          <div>
            <label style="display:block; font-size:11.5px; font-weight:600; color:#1d4ed8; margin-bottom:4px;">查询使用</label>
            <select id="editQueryTokenMode"></select>
            <input type="text" id="editQueryOtherToken" placeholder="输入其它查询 Token" style="display:none; margin-top:6px;">
          </div>
        </div>

        <div id="editTokensList"></div>

        <div class="alias-list-box">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; gap:8px; flex-wrap:wrap;">
            <span style="font-size:12px; font-weight:600; color:#334155;">查询项目别名配置（未填别名则显示原名）</span>
            <button type="button" id="btnRefreshUsageAliases" class="btn-primary" style="padding:3px 9px; font-size:11.5px; background:#0284c7;">🔄 刷新有用量项目列表</button>
          </div>
          <div id="editUsageAliasesList" style="font-size:12px; color:#64748b;">点击“刷新有用量项目列表”或打开弹窗自动获取当前有用量的 Worker / Pages 项目原名。</div>
        </div>
      </div>

      <div class="domain-row-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <span style="font-size:12px; font-weight:600; color:#334155;">绑定的域名区</span>
          <button type="button" id="editBtnAddDomainRow" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加域名</button>
        </div>
        <div id="editDomainsList"></div>
      </div>

      <div class="checkbox-row">
        <label style="display:flex; align-items:center; cursor:pointer; margin:0;"><input type="checkbox" id="editAccCfDomain"> CF域名（开启 workers.dev：Production 开启、Preview 关闭）</label>
        <label style="display:flex; align-items:center; cursor:pointer; margin:0;"><input type="checkbox" id="editAccShow"> 在常用部署页显示此服务器组</label>
        <label id="editShowUsageLabel" style="display:flex; align-items:center; cursor:pointer; margin:0;"><input type="checkbox" id="editAccShowUsage"> 显示本服务器用量</label>
      </div>
      <div class="modal-footer">
        <button id="btnSaveEditAcc" class="btn-primary">保存修改</button>
        <button id="btnCancelEditAcc" style="background:#e2e8f0; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 编辑全局项目弹窗 -->
  <div id="editProjModal" class="modal">
    <div class="modal-content">
      <h3 id="editProjModalTitle" style="margin-bottom:14px; font-size:16px;">✏️ 编辑项目</h3>
      <div class="row-grid">
        <div class="modal-form-group"><label>项目名称 *</label><input type="text" id="editProjName"></div>
        <div class="modal-form-group"><label>项目子域名 (可选，如 app)</label><input type="text" id="editProjSubdomain" placeholder="留空则不绑定自定义域名"></div>
        <div class="modal-form-group"><label id="editProjSourceLabel">代码源地址</label><input type="text" id="editProjSourceUrl" placeholder="留空使用默认，支持相对路径"></div>
      </div>
      <div class="kv-row-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <span style="font-size:12px; font-weight:600; color:#334155;">KV 绑定列表（可多条）</span>
          <button type="button" id="editBtnAddKv" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 KV</button>
        </div>
        <div id="editProjKvRows"></div>
      </div>
      <div class="env-row-box">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <span style="font-size:12px; font-weight:600; color:#334155;">项目独立环境变量 (ENV)</span>
          <button type="button" id="editBtnAddEnv" class="btn-primary" style="padding:3px 9px; font-size:11.5px;">➕ 添加 ENV</button>
        </div>
        <div id="editProjEnvRows"></div>
      </div>
      <div class="checkbox-row">
        <label style="display:flex; align-items:center; cursor:pointer; margin:0;"><input type="checkbox" id="editProjShow"> 在常用部署页显示</label>
      </div>
      <div class="modal-footer">
        <button id="btnSaveEditProj" class="btn-primary">保存修改</button>
        <button id="btnCancelEditProj" style="background:#e2e8f0; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <!-- 编辑项目分组弹窗 -->
  <div id="editGroupModal" class="modal">
    <div class="modal-content">
      <h3 style="margin-bottom:14px; font-size:16px;">✏️ 编辑项目分组</h3>
      <div class="modal-form-group"><label>分组名称 *</label><input type="text" id="editGroupNameInput"></div>
      <div id="editGroupPicker" class="group-picker"></div>
      <div class="modal-footer">
        <button id="btnSaveEditGroup" class="btn-primary">保存分组</button>
        <button id="btnCancelEditGroup" style="background:#e2e8f0; color:#475569;">取消</button>
      </div>
    </div>
  </div>

  <script>
    ${GLOBAL_SCRIPT}
    let accountsData = [];
    let workerProjectsData = [];
    let pageProjectsData = [];
    let projectGroupsData = [];
    let prefixesData = [];
    let defaultPrefixData = "";

    let editingAccIndex = -1;
    let editingProjType = null;
    let editingProjId = null;
    let editingGroupId = null;
    let currentEditingUsageAliases = {};
    let currentEditingUsageProjects = [];

    const openAccountBodies = new Set();
    const openAccountTabs = new Map();
    const openAccountProjectLists = new Set();

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function normalizeSlash(s) {
      const t = String(s || '').trim();
      if (!t) return '';
      return t.endsWith('/') ? t : t + '/';
    }

    function bindUsageSwitchPair(showCbId, usageCbId, labelId) {
      const showCb = document.getElementById(showCbId);
      const usageCb = document.getElementById(usageCbId);
      const lbl = labelId ? document.getElementById(labelId) : null;
      if (!showCb || !usageCb) return;
      const sync = () => {
        if (!showCb.checked) {
          usageCb.checked = false;
          usageCb.disabled = true;
          if (lbl) lbl.style.opacity = '0.5';
        } else {
          usageCb.disabled = false;
          if (lbl) lbl.style.opacity = '1';
        }
      };
      showCb.addEventListener('change', sync);
      sync();
    }

    bindUsageSwitchPair('newAccShow', 'newAccShowUsage', 'newShowUsageLabel');
    bindUsageSwitchPair('editAccShow', 'editAccShowUsage', 'editShowUsageLabel');

    function createTokenRowEl(tok = {}, radioName = 'tok_active', onChangeCb = null) {
      const row = document.createElement('div');
      row.className = 'token-item-row';
      const idVal = tok.id || ('tok_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      row.dataset.tokId = idVal;
      row.innerHTML =
        '<span class="token-role-badge standby">备用</span>' +
        '<label style="display:flex; align-items:center; font-size:11.5px; color:#475569; cursor:pointer; margin:0; flex-shrink:0;" title="设为默认选中 Token">' +
          '<input type="radio" class="tok-active-radio" name="' + radioName + '" ' + (tok.active ? 'checked' : '') + '> 默认' +
        '</label>' +
        '<input type="text" class="tok-name" placeholder="Token标识 (如 主部署Token)" value="' + escapeHtml(tok.name || '') + '" style="flex:1.2; min-width:110px;">' +
        '<input type="text" class="tok-val" placeholder="API Token 值 (如 cfcut_...)" value="' + escapeHtml(tok.value || '') + '" style="flex:2.2; min-width:160px;">' +
        '<button type="button" class="btn-icon del-tok-btn" style="color:#ef4444;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>';
      row.querySelector('.del-tok-btn').addEventListener('click', () => {
        const container = row.parentElement;
        const wasChecked = row.querySelector('.tok-active-radio').checked;
        row.remove();
        if (wasChecked && container && container.firstElementChild) {
          container.firstElementChild.querySelector('.tok-active-radio').checked = true;
        }
        if (typeof onChangeCb === 'function') onChangeCb();
      });
      row.querySelector('.tok-active-radio').addEventListener('change', () => {
        if (typeof onChangeCb === 'function') onChangeCb();
      });
      row.querySelector('.tok-name').addEventListener('input', () => {
        if (typeof onChangeCb === 'function') onChangeCb();
      });
      row.querySelector('.tok-val').addEventListener('input', () => {
        if (typeof onChangeCb === 'function') onChangeCb();
      });
      return row;
    }

    function collectTokensFromContainer(containerId, fallbackSingleToken = '') {
      const rows = document.querySelectorAll('#' + containerId + ' .token-item-row');
      const list = [];
      rows.forEach((r, idx) => {
        const id = r.dataset.tokId || ('tok_' + idx);
        const name = r.querySelector('.tok-name').value.trim();
        const value = r.querySelector('.tok-val').value.trim();
        const active = r.querySelector('.tok-active-radio').checked;
        if (name || value) {
          list.push({ id, name: name || ('Token ' + (idx + 1)), value, active });
        }
      });
      if (list.length === 0 && fallbackSingleToken.trim()) {
        list.push({ id: 'tok_default', name: '默认 Token', value: fallbackSingleToken.trim(), active: true });
      }
      if (list.length > 0 && !list.some(t => t.active)) {
        list[0].active = true;
      }
      return list;
    }

    function refreshTokenBadgesAndSelectors() {
      const tokens = collectTokensFromContainer('editTokensList');
      const deploySel = document.getElementById('editDeployTokenMode');
      const querySel = document.getElementById('editQueryTokenMode');
      const deployOtherInput = document.getElementById('editDeployOtherToken');
      const queryOtherInput = document.getElementById('editQueryOtherToken');

      const curDeploy = deploySel.value || (editingAccIndex >= 0 ? (accountsData[editingAccIndex]?.deployTokenMode || 'selected') : 'selected');
      const curQuery = querySel.value || (editingAccIndex >= 0 ? (accountsData[editingAccIndex]?.queryTokenMode || 'selected') : 'selected');

      const buildOptions = (selectedVal) => {
        let html = '';
        tokens.forEach((t, i) => {
          const label = (t.name || ('Token ' + (i + 1))) + (t.active ? ' [默认]' : '');
          html += '<option value="' + escapeHtml(t.id) + '"' + (selectedVal === t.id ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
        });
        html += '<option value="other"' + (selectedVal === 'other' ? ' selected' : '') + '>其它</option>';
        return html;
      };

      deploySel.innerHTML = buildOptions(tokens.some(t => t.id === curDeploy) || curDeploy === 'other' ? curDeploy : (tokens[0]?.id || 'other'));
      querySel.innerHTML = buildOptions(tokens.some(t => t.id === curQuery) || curQuery === 'other' ? curQuery : (tokens[0]?.id || 'other'));

      deployOtherInput.style.display = deploySel.value === 'other' ? 'block' : 'none';
      queryOtherInput.style.display = querySel.value === 'other' ? 'block' : 'none';

      const effectiveDeployId = deploySel.value === 'other' ? '' : deploySel.value;
      const effectiveQueryId = querySel.value === 'other' ? '' : querySel.value;

      const rows = document.querySelectorAll('#editTokensList .token-item-row');
      rows.forEach(r => {
        const tid = r.dataset.tokId;
        const badge = r.querySelector('.token-role-badge');
        badge.className = 'token-role-badge';
        if (effectiveDeployId && tid === effectiveDeployId) {
          badge.classList.add('deploy');
          badge.textContent = '部署';
        } else if (effectiveQueryId && tid === effectiveQueryId) {
          badge.classList.add('query');
          badge.textContent = '查询';
        } else {
          badge.classList.add('standby');
          badge.textContent = '备用';
        }
      });
    }

    function createDomainRowEl(domObj = {}) {
      const row = document.createElement('div');
      row.className = 'domain-item-row';
      const idVal = domObj.id || ('dom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      row.dataset.domId = idVal;
      row.innerHTML =
        '<label style="display:flex; align-items:center; font-size:11.5px; color:#334155; cursor:pointer; margin:0; flex-shrink:0;" title="勾选后在常用部署页显示该域名">' +
          '<input type="checkbox" class="dom-show-cb" ' + (domObj.show === true ? 'checked' : '') + '> 显示' +
        '</label>' +
        '<input type="text" class="dom-val" placeholder="根域名 (如 example.com)" value="' + escapeHtml(domObj.domain || '') + '" style="flex:1; min-width:170px;">' +
        '<button type="button" class="btn-icon del-dom-btn" style="color:#ef4444;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>';
      row.querySelector('.del-dom-btn').addEventListener('click', () => row.remove());
      return row;
    }

    function collectDomainsFromContainer(containerId, fallbackDomainStr = '') {
      const rows = document.querySelectorAll('#' + containerId + ' .domain-item-row');
      const list = [];
      rows.forEach((r, idx) => {
        const id = r.dataset.domId || ('dom_' + idx);
        const domain = r.querySelector('.dom-val').value.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
        const show = r.querySelector('.dom-show-cb').checked === true;
        if (domain) list.push({ id, domain, show });
      });
      if (list.length === 0 && fallbackDomainStr.trim()) {
        fallbackDomainStr.split(/[\s,;，；]+/).map(s => s.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()).filter(Boolean).forEach((d, idx) => {
          list.push({ id: 'dom_fb_' + idx, domain: d, show: true });
        });
      }
      return list;
    }

    function addKvRowTo(containerId, kv = {}) {
      const container = document.getElementById(containerId);
      const row = document.createElement('div');
      row.className = 'kv-item-row';
      row.innerHTML =
        '<input type="text" class="kv-bind-input" placeholder="KV变量 (如 KV)" value="' + escapeHtml(kv.binding || '') + '" style="flex:1.2; min-width:95px;">' +
        '<input type="text" class="kv-repo-input" placeholder="KV仓库名" value="' + escapeHtml(kv.name || '') + '" style="flex:2; min-width:130px;">' +
        '<select class="kv-act-select" style="flex:0.8; min-width:75px;">' +
          '<option value="keep"' + (kv.action !== 'clear' ? ' selected' : '') + '>保留</option>' +
          '<option value="clear"' + (kv.action === 'clear' ? ' selected' : '') + '>清空</option>' +
        '</select>' +
        '<button type="button" class="btn-icon del-kv-row" style="color:#ef4444;" title="删除">✖</button>';
      row.querySelector('.del-kv-row').addEventListener('click', () => row.remove());
      container.appendChild(row);
    }

    function collectKvsFromContainer(containerId) {
      const rows = document.querySelectorAll('#' + containerId + ' .kv-item-row');
      const list = [];
      rows.forEach(r => {
        const binding = r.querySelector('.kv-bind-input').value.trim();
        const name = r.querySelector('.kv-repo-input').value.trim();
        const action = r.querySelector('.kv-act-select').value === 'clear' ? 'clear' : 'keep';
        if (binding || name) list.push({ binding, name, action });
      });
      return list;
    }

    function addEnvRowTo(containerId, env = {}) {
      const container = document.getElementById(containerId);
      const row = document.createElement('div');
      row.className = 'env-item-row';
      row.innerHTML =
        '<input type="text" class="env-name-input" placeholder="变量名 (大写)" value="' + escapeHtml(env.name || '') + '" style="flex:1.3; min-width:100px;">' +
        '<input type="text" class="env-val-input" placeholder="变量值" value="' + escapeHtml(env.value || '') + '" style="flex:2; min-width:130px;">' +
        '<select class="env-act-select" style="flex:0.9; min-width:95px;">' +
          '<option value="keep"' + (env.action !== 'replace' ? ' selected' : '') + '>同名保留原值</option>' +
          '<option value="replace"' + (env.action === 'replace' ? ' selected' : '') + '>同名使用新值</option>' +
        '</select>' +
        '<button type="button" class="btn-icon del-env-row" style="color:#ef4444;" title="删除">✖</button>';
      row.querySelector('.del-env-row').addEventListener('click', () => row.remove());
      container.appendChild(row);
    }

    function collectEnvsFromContainer(containerId) {
      const rows = document.querySelectorAll('#' + containerId + ' .env-item-row');
      const list = [];
      rows.forEach(r => {
        const name = r.querySelector('.env-name-input').value.trim();
        const value = r.querySelector('.env-val-input').value.trim();
        const action = r.querySelector('.env-act-select').value === 'replace' ? 'replace' : 'keep';
        if (name) list.push({ name, value, action });
      });
      return list;
    }

    function initNewAccountFormRows() {
      const tokBox = document.getElementById('newTokensList');
      tokBox.innerHTML = '';
      tokBox.appendChild(createTokenRowEl({ id: 'tok_new_1', name: '默认 Token', value: '', active: true }, 'new_tok_active'));

      const domBox = document.getElementById('newDomainsList');
      domBox.innerHTML = '';
      domBox.appendChild(createDomainRowEl({ id: 'dom_new_1', domain: '', show: true }));
    }
    initNewAccountFormRows();

    document.getElementById('btnAddNewTokenRow').addEventListener('click', () => {
      document.getElementById('newTokensList').appendChild(createTokenRowEl({}, 'new_tok_active'));
    });
    document.getElementById('btnAddNewDomainRow').addEventListener('click', () => {
      document.getElementById('newDomainsList').appendChild(createDomainRowEl({ show: true }));
    });

    async function loadAllData() {
      const res = await fetch('/api/accounts');
      const data = await res.json();
      if (data.success) {
        accountsData = data.accounts || [];
        workerProjectsData = data.workerProjects || [];
        pageProjectsData = data.pageProjects || [];
        projectGroupsData = data.projectGroups || [];
        prefixesData = data.prefixes || [];
        defaultPrefixData = data.defaultPrefix || "";
        renderPrefixes();
        renderAccounts();
        renderProjectGroups();
        renderGlobalProjects();
      }
      loadBackups();
    }

    function renderPrefixes() {
      const box = document.getElementById('prefixList');
      if (!prefixesData || prefixesData.length === 0) {
        box.innerHTML = '<span style="font-size:12px; color:#94a3b8;">暂无前缀，留空或填写完整 URL 均可</span>';
        return;
      }
      box.innerHTML = prefixesData.map(p => {
        const isDef = p === defaultPrefixData;
        return '<div class="prefix-chip ' + (isDef ? 'active' : '') + '">' +
          '<span style="cursor:pointer;" data-prefix="' + escapeHtml(p) + '" class="set-def-prefix" title="点击设为缺省前缀">' + (isDef ? '✅ ' : '') + escapeHtml(p) + '</span>' +
          '<span style="cursor:pointer; color:#ef4444; font-weight:bold;" data-prefix="' + escapeHtml(p) + '" class="del-prefix-btn" title="删除">✖</span>' +
        '</div>';
      }).join('');

      box.querySelectorAll('.set-def-prefix').forEach(el => {
        el.addEventListener('click', async () => {
          const p = el.dataset.prefix;
          await savePrefixConfig(p, prefixesData);
        });
      });

      box.querySelectorAll('.del-prefix-btn').forEach(el => {
        el.addEventListener('click', async () => {
          const p = el.dataset.prefix;
          const nextList = prefixesData.filter(item => item !== p);
          const nextDef = defaultPrefixData === p ? (nextList[0] || '') : defaultPrefixData;
          await savePrefixConfig(nextDef, nextList);
        });
      });
    }

    async function savePrefixConfig(defPref, listPref) {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPrefix: defPref, prefixes: listPref })
      });
      const r = await res.json();
      if (r.success) {
        defaultPrefixData = r.defaultPrefix || '';
        prefixesData = r.prefixes || [];
        renderPrefixes();
      } else {
        alert('保存前缀失败: ' + (r.error || ''));
      }
    }

    document.getElementById('btnAddPrefix').addEventListener('click', async () => {
      const val = normalizeSlash(document.getElementById('newPrefixInput').value);
      if (!val) return alert('请输入前缀地址');
      const nextList = Array.from(new Set([val, ...prefixesData]));
      await savePrefixConfig(val, nextList);
      document.getElementById('newPrefixInput').value = '';
    });

    function getAttachedProjects(account, type) {
      if (type === 'worker') {
        const ids = Array.isArray(account.attachedWorkers) ? account.attachedWorkers : [];
        return ids.map(id => workerProjectsData.find(w => w.id === id)).filter(Boolean);
      } else {
        const ids = Array.isArray(account.attachedPages) ? account.attachedPages : [];
        return ids.map(id => pageProjectsData.find(p => p.id === id)).filter(Boolean);
      }
    }

    function formatKvsSummary(proj) {
      let list = [];
      if (Array.isArray(proj.kvs) && proj.kvs.length > 0) {
        list = proj.kvs.filter(k => k && (k.name || k.binding));
      } else if ((proj.kvName && proj.kvName.trim()) || (proj.kvBinding && proj.kvBinding.trim())) {
        list = [{ binding: proj.kvBinding || '', name: proj.kvName || '', action: proj.kvAction || 'keep' }];
      }
      if (list.length === 0) return '无';
      return list.map(k => (k.binding || '(原KV变量)') + ' -> ' + (k.name || '(未填仓库)') + ' [' + (k.action === 'clear' ? '清空' : '保留') + ']').join(' ; ');
    }

    function renderAccounts() {
      const container = document.getElementById('accountList');
      container.innerHTML = '';
      if (accountsData.length === 0) {
        container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:20px 0;">暂无服务器组，请先在上方添加。</p>';
        return;
      }

      accountsData.forEach((account, index) => {
        const attWorkers = getAttachedProjects(account, 'worker');
        const attPages = getAttachedProjects(account, 'page');
        const allDomObjs = Array.isArray(account.customDomains) ? account.customDomains : [];
        const visibleDomObjs = allDomObjs.filter(d => d && d.show === true && d.domain);
        const selectedDoms = Array.isArray(account.selectedDomains) ? account.selectedDomains : [];

        const descBadge = account.description ? '<span class="desc-badge">' + escapeHtml(account.description) + '</span>' : '';
        const cfBadge = account.cfDomain === true
          ? '<span class="cf-status-badge on">CF域名: 开启(Prod开/Prev关)</span>'
          : '<span class="cf-status-badge off">CF域名: 关闭</span>';
        const usageBadge = (account.show !== false && account.showUsage === true)
          ? '<span class="domain-badge" style="color:#1d4ed8; background:#eff6ff; border-color:#bfdbfe;">用量统计: 开启</span>'
          : '';

        const isBodyOpen = openAccountBodies.has(index);
        const activeTab = openAccountTabs.get(index) || 'info';
        const isProjOpen = openAccountProjectLists.has(index);

        const domainCheckboxesHtml = visibleDomObjs.length > 0
          ? visibleDomObjs.map(dObj => {
              const checked = selectedDoms.includes(dObj.domain) ? 'checked' : '';
              return '<label style="display:inline-flex; align-items:center; font-size:12px; cursor:pointer; background:#fff; padding:4px 8px; border:1px solid #cbd5e1; border-radius:4px; margin:0;">' +
                '<input type="checkbox" class="acc-use-domain-cb" data-acc-index="' + index + '" data-dom="' + escapeHtml(dObj.domain) + '" ' + checked + '> 使用 ' + escapeHtml(dObj.domain) +
              '</label>';
            }).join('')
          : '<span style="font-size:12px; color:#94a3b8;">暂无勾选“显示”的域名（可在“账户信息”中配置）</span>';

        const accDiv = document.createElement('div');
        accDiv.className = 'account-item';
        accDiv.innerHTML =
          '<div class="account-header">' +
            '<div class="account-title">' +
              '<span>' + escapeHtml(account.identifier) + '</span>' +
              descBadge +
              cfBadge +
              usageBadge +
              (account.show === false ? '<span class="desc-badge" style="color:#ef4444; background:#fef2f2; border-color:#fecaca;">常用页隐藏</span>' : '') +
            '</div>' +
            '<div class="account-actions">' +
              '<button type="button" class="btn-icon toggle-acc-body" data-index="' + index + '" title="账户信息/域名">' + (isBodyOpen ? '▲' : '▼') + '</button>' +
              '<button type="button" class="btn-icon toggle-acc-proj" data-index="' + index + '" title="挂载项目 (' + (attWorkers.length + attPages.length) + ')">📦(' + (attWorkers.length + attPages.length) + ')</button>' +
              '<button type="button" class="btn-icon move-up" data-index="' + index + '" ' + (index === 0 ? 'disabled' : '') + ' title="上移">' + ${JSON.stringify(ICONS.up)} + '</button>' +
              '<button type="button" class="btn-icon move-down" data-index="' + index + '" ' + (index === accountsData.length - 1 ? 'disabled' : '') + ' title="下移">' + ${JSON.stringify(ICONS.down)} + '</button>' +
              '<button type="button" class="btn-icon edit-acc" data-index="' + index + '" title="编辑">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
              '<button type="button" class="btn-icon del-acc" data-index="' + index + '" style="color:#e74c3c" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="account-body ' + (isBodyOpen ? 'active' : '') + '">' +
            '<div class="acc-tabs">' +
              '<button type="button" class="acc-tab-btn ' + (activeTab === 'info' ? 'active' : '') + '" data-index="' + index + '" data-tab="info">🔑 账户信息</button>' +
              '<button type="button" class="acc-tab-btn ' + (activeTab === 'domain' ? 'active' : '') + '" data-index="' + index + '" data-tab="domain">🌐 域名使用</button>' +
            '</div>' +
            '<div class="acc-tab-panel ' + (activeTab === 'info' ? 'active' : '') + '" data-tab-panel="info">' +
              '<div style="font-size:12px; color:#475569; line-height:1.7;">' +
                '<div><b>Account ID:</b> <code>' + escapeHtml(account.accountId || '-') + '</code></div>' +
                '<div><b>CF 登录账号:</b> ' + escapeHtml(account.cfAccount || '-') + ' | <b>CF 密码:</b> ' + (account.cfPassword ? '已设置' : '未设置') + ' | <b>邮箱密码:</b> ' + (account.emailPassword ? '已设置' : '未设置') + '</div>' +
                '<div><b>API Key:</b> ' + (account.apiKey ? '已设置' : '未设置') + ' | <b>Token 数量:</b> ' + ((account.apiTokens && account.apiTokens.length) || (account.token ? 1 : 0)) + ' 个</div>' +
              '</div>' +
            '</div>' +
            '<div class="acc-tab-panel ' + (activeTab === 'domain' ? 'active' : '') + '" data-tab-panel="domain">' +
              '<div style="font-size:12px; font-weight:600; color:#334155; margin-bottom:6px;">选择部署时要绑定的域名（配合项目子域名生成子域）：</div>' +
              '<div style="display:flex; gap:8px; flex-wrap:wrap;">' + domainCheckboxesHtml + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="project-list ' + (isProjOpen ? 'active' : '') + '">' +
            '<div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">' +
              '<div style="background:#fff; border:1px solid var(--border); border-radius:6px; padding:10px;">' +
                '<div style="font-weight:600; font-size:12.5px; margin-bottom:6px;">🚀 已挂载 Worker (' + attWorkers.length + ')</div>' +
                renderAttachedList(attWorkers, 'worker', index) +
                '<div style="display:flex; gap:6px; margin-top:8px;">' +
                  '<select class="attach-select" data-index="' + index + '" data-type="worker" style="flex:1;">' + buildAttachOptions(workerProjectsData, account.attachedWorkers || []) + '</select>' +
                  '<button type="button" class="btn-primary attach-btn" data-index="' + index + '" data-type="worker" style="padding:0 12px; font-size:12px;">挂载</button>' +
                '</div>' +
              '</div>' +
              '<div style="background:#fff; border:1px solid var(--border); border-radius:6px; padding:10px;">' +
                '<div style="font-weight:600; font-size:12.5px; margin-bottom:6px;">📄 已挂载 Pages (' + attPages.length + ')</div>' +
                renderAttachedList(attPages, 'page', index) +
                '<div style="display:flex; gap:6px; margin-top:8px;">' +
                  '<select class="attach-select" data-index="' + index + '" data-type="page" style="flex:1;">' + buildAttachOptions(pageProjectsData, account.attachedPages || []) + '</select>' +
                  '<button type="button" class="btn-primary attach-btn" data-index="' + index + '" data-type="page" style="padding:0 12px; font-size:12px;">挂载</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>';
        container.appendChild(accDiv);
      });

      bindAccountRowEvents();
    }

    function renderAttachedList(items, type, accIndex) {
      if (!items || items.length === 0) return '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无挂载项目</div>';
      return items.map((proj, idx) =>
        '<div style="display:flex; justify-content:space-between; align-items:center; padding:5px 0; border-bottom:1px dashed #f1f5f9; font-size:12px;">' +
          '<span>' + escapeHtml(proj.name) + (proj.subdomain ? ' <small style="color:#10b981;">(' + escapeHtml(proj.subdomain) + ')</small>' : '') + '</span>' +
          '<span style="display:flex; gap:2px;">' +
            '<button type="button" class="btn-icon det-up" data-acc="' + accIndex + '" data-type="' + type + '" data-idx="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + '>' + ${JSON.stringify(ICONS.up)} + '</button>' +
            '<button type="button" class="btn-icon det-down" data-acc="' + accIndex + '" data-type="' + type + '" data-idx="' + idx + '" ' + (idx === items.length - 1 ? 'disabled' : '') + '>' + ${JSON.stringify(ICONS.down)} + '</button>' +
            '<button type="button" class="btn-icon det-rem" data-acc="' + accIndex + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" style="color:#ef4444;" title="取消挂载">✖</button>' +
          '</span>' +
        '</div>'
      ).join('');
    }

    function buildAttachOptions(allProjs, attachedIds) {
      const set = new Set(attachedIds || []);
      const avail = allProjs.filter(p => !set.has(p.id));
      if (avail.length === 0) return '<option value="">无可选项目</option>';
      return '<option value="">选择要挂载的项目...</option>' + avail.map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + '</option>').join('');
    }

    function bindAccountRowEvents() {
      document.querySelectorAll('.toggle-acc-body').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.index);
          if (openAccountBodies.has(idx)) openAccountBodies.delete(idx); else openAccountBodies.add(idx);
          renderAccounts();
        });
      });
      document.querySelectorAll('.toggle-acc-proj').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.index);
          if (openAccountProjectLists.has(idx)) openAccountProjectLists.delete(idx); else openAccountProjectLists.add(idx);
          renderAccounts();
        });
      });
      document.querySelectorAll('.acc-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.index);
          const tab = btn.dataset.tab;
          openAccountTabs.set(idx, tab);
          const card = btn.closest('.account-item');
          card.querySelectorAll('.acc-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
          card.querySelectorAll('.acc-tab-panel').forEach(p => p.classList.toggle('active', p.dataset.tabPanel === tab));
        });
      });
      document.querySelectorAll('.acc-use-domain-cb').forEach(cb => {
        cb.addEventListener('change', async () => {
          const idx = parseInt(cb.dataset.accIndex);
          const card = cb.closest('.account-item');
          const checkedList = Array.from(card.querySelectorAll('.acc-use-domain-cb:checked')).map(i => i.dataset.dom);
          accountsData[idx].selectedDomains = checkedList;
          accountsData[idx].domain = checkedList.join(', ');
          await saveAccountsOrder();
          renderAccounts();
        });
      });
      document.querySelectorAll('.attach-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idx = parseInt(btn.dataset.index);
          const type = btn.dataset.type;
          const sel = document.querySelector('.attach-select[data-index="' + idx + '"][data-type="' + type + '"]');
          const projId = sel.value;
          if (!projId) return;
          const key = type === 'worker' ? 'attachedWorkers' : 'attachedPages';
          if (!Array.isArray(accountsData[idx][key])) accountsData[idx][key] = [];
          if (!accountsData[idx][key].includes(projId)) accountsData[idx][key].push(projId);
          openAccountProjectLists.add(idx);
          await saveAccountsOrder();
          renderAccounts();
        });
      });
      document.querySelectorAll('.det-rem').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idx = parseInt(btn.dataset.acc);
          const type = btn.dataset.type;
          const pid = btn.dataset.projId;
          const key = type === 'worker' ? 'attachedWorkers' : 'attachedPages';
          accountsData[idx][key] = (accountsData[idx][key] || []).filter(id => id !== pid);
          openAccountProjectLists.add(idx);
          await saveAccountsOrder();
          renderAccounts();
        });
      });
      document.querySelectorAll('.det-up, .det-down').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idx = parseInt(btn.dataset.acc);
          const type = btn.dataset.type;
          const pIdx = parseInt(btn.dataset.idx);
          const key = type === 'worker' ? 'attachedWorkers' : 'attachedPages';
          const arr = accountsData[idx][key] || [];
          const targetIdx = btn.classList.contains('det-up') ? pIdx - 1 : pIdx + 1;
          if (targetIdx < 0 || targetIdx >= arr.length) return;
          [arr[pIdx], arr[targetIdx]] = [arr[targetIdx], arr[pIdx]];
          openAccountProjectLists.add(idx);
          await saveAccountsOrder();
          renderAccounts();
        });
      });
      document.querySelectorAll('.move-up, .move-down').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idx = parseInt(btn.dataset.index);
          const target = btn.classList.contains('move-up') ? idx - 1 : idx + 1;
          if (target < 0 || target >= accountsData.length) return;
          [accountsData[idx], accountsData[target]] = [accountsData[target], accountsData[idx]];
          await saveAccountsOrder();
          renderAccounts();
        });
      });
      document.querySelectorAll('.edit-acc').forEach(btn => {
        btn.addEventListener('click', () => openEditAccountModal(parseInt(btn.dataset.index)));
      });
      document.querySelectorAll('.del-acc').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idx = parseInt(btn.dataset.index);
          if (!confirm('确定删除服务器组 "' + accountsData[idx].identifier + '" 吗？')) return;
          await fetch('/api/accounts?identifier=' + encodeURIComponent(accountsData[idx].identifier), { method: 'DELETE' });
          loadAllData();
        });
      });
    }

    document.getElementById('btnAddAccount').addEventListener('click', async () => {
      const identifier = document.getElementById('newAccId').value.trim();
      const description = document.getElementById('newAccDesc').value.trim();
      const cfAccount = document.getElementById('newCfAccount').value.trim();
      const cfPassword = document.getElementById('newCfPassword').value;
      const emailPassword = document.getElementById('newEmailPassword').value;
      const accountId = document.getElementById('newAccountId').value.trim();
      const apiKey = document.getElementById('newApiKey').value.trim();
      const tokens = collectTokensFromContainer('newTokensList');
      const activeTok = tokens.find(t => t.active) || tokens[0];
      const domains = collectDomainsFromContainer('newDomainsList');
      const cfDomain = document.getElementById('newCfDomain').checked;
      const show = document.getElementById('newAccShow').checked;
      const showUsage = show && document.getElementById('newAccShowUsage').checked;

      if (!identifier || !accountId) return alert('请填写组标识名称和 Account ID');
      if (accountsData.some(a => a.identifier === identifier)) return alert('组标识名称已存在');

      const newAcc = {
        identifier,
        description,
        cfAccount,
        cfPassword,
        emailPassword,
        accountId,
        apiKey,
        token: activeTok ? activeTok.value : '',
        apiTokens: tokens,
        deployTokenMode: activeTok ? activeTok.id : 'selected',
        deployOtherToken: '',
        queryTokenMode: activeTok ? activeTok.id : 'selected',
        queryOtherToken: '',
        usageAliases: {},
        customDomains: domains,
        selectedDomains: domains.filter(d => d.show).map(d => d.domain),
        domain: domains.filter(d => d.show).map(d => d.domain).join(', '),
        cfDomain,
        show,
        showUsage,
        attachedWorkers: [],
        attachedPages: []
      };

      const res = await fetch('/api/accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(newAcc)
      });
      const r = await res.json();
      if (r.success) {
        document.getElementById('newAccId').value = '';
        document.getElementById('newAccDesc').value = '';
        document.getElementById('newCfAccount').value = '';
        document.getElementById('newCfPassword').value = '';
        document.getElementById('newEmailPassword').value = '';
        document.getElementById('newAccountId').value = '';
        document.getElementById('newApiKey').value = '';
        document.getElementById('newCfDomain').checked = false;
        document.getElementById('newAccShow').checked = true;
        document.getElementById('newAccShowUsage').checked = false;
        bindUsageSwitchPair('newAccShow', 'newAccShowUsage', 'newShowUsageLabel');
        initNewAccountFormRows();
        loadAllData();
      } else {
        alert('添加失败: ' + (r.error || ''));
      }
    });

    function renderUsageAliasesEditor(usageProjects = [], aliasMap = {}) {
      const box = document.getElementById('editUsageAliasesList');
      const list = Array.isArray(usageProjects) ? usageProjects : [];
      if (list.length === 0) {
        box.innerHTML = '<div style="color:#64748b; font-size:12px;">当前暂无用量大于 0 的项目，或请点击“刷新有用量项目列表”。</div>';
        return;
      }

      box.innerHTML = list.map((proj, idx) => {
        const rawKey = proj.rawName || proj.originalName || '';
        const origLabel = proj.originalName || proj.rawName || '';
        const typeLabel = proj.kind === 'pages' ? 'Pages' : 'Worker';
        const curAlias = aliasMap[rawKey] || '';
        return '<div class="alias-item-card" data-alias-idx="' + idx + '">' +
          '<div class="alias-raw-line">[' + typeLabel + '] 原名: <b>' + escapeHtml(origLabel) + '</b>（用量: ' + Number(proj.count || 0).toLocaleString() + '）</div>' +
          '<input type="text" class="alias-name-input" data-raw-name="' + escapeHtml(rawKey) + '" placeholder="输入别名（留空则显示原名）" value="' + escapeHtml(curAlias) + '">' +
        '</div>';
      }).join('');
    }

    function collectUsageAliasesFromEditor() {
      const merged = { ...(currentEditingUsageAliases || {}) };
      document.querySelectorAll('#editUsageAliasesList .alias-name-input').forEach(inp => {
        const rawName = inp.dataset.rawName;
        if (!rawName) return;
        const val = inp.value.trim();
        if (val) {
          merged[rawName] = val;
        } else {
          delete merged[rawName];
        }
      });
      return merged;
    }

    async function refreshEditUsageAliasesList(accSnapshot = null) {
      const box = document.getElementById('editUsageAliasesList');
      box.innerHTML = '<div style="color:#0284c7; font-size:12px;">正在查询该服务器有用量的项目列表...</div>';

      const accountId = document.getElementById('editAccAccountId').value.trim();
      const tokens = collectTokensFromContainer('editTokensList');
      const queryMode = document.getElementById('editQueryTokenMode').value || 'selected';
      const queryOtherToken = document.getElementById('editQueryOtherToken').value.trim();

      let queryToken = '';
      if (queryMode === 'other') {
        queryToken = queryOtherToken;
      } else {
        const found = tokens.find(t => t.id === queryMode) || tokens.find(t => t.active) || tokens[0];
        queryToken = found ? found.value : (accSnapshot?.token || '');
      }

      const aliases = collectUsageAliasesFromEditor();
      currentEditingUsageAliases = aliases;

      try {
        const res = await fetch('/api/usage', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: accSnapshot?.identifier || '',
            accountId,
            queryToken,
            usageAliases: aliases
          })
        });
        const data = await res.json();
        if (!data.success || !data.usage) {
          box.innerHTML = '<div style="color:#dc2626; font-size:12px;">获取用量项目失败: ' + escapeHtml(data.usage?.error || data.error || '请检查查询 Token 权限与 Account ID') + '</div>';
          return;
        }

        const wItems = (data.usage.workersDetails || [])
          .filter(d => (d.count || 0) > 0)
          .sort((a, b) => b.count - a.count)
          .map(d => ({
            kind: 'worker',
            rawName: d.rawName,
            originalName: d.originalName || d.rawName,
            count: d.count
          }));

        const pItems = (data.usage.pagesDetails || [])
          .filter(d => (d.count || 0) > 0)
          .sort((a, b) => b.count - a.count)
          .map(d => ({
            kind: 'pages',
            rawName: d.rawName,
            originalName: d.originalName || d.rawName,
            count: d.count
          }));

        currentEditingUsageProjects = [...wItems, ...pItems];
        renderUsageAliasesEditor(currentEditingUsageProjects, aliases);
      } catch (err) {
        box.innerHTML = '<div style="color:#dc2626; font-size:12px;">请求异常: ' + escapeHtml(err.message) + '</div>';
      }
    }

    function openEditAccountModal(index) {
      editingAccIndex = index;
      const acc = accountsData[index];
      document.getElementById('editAccIdentifier').value = acc.identifier || '';
      document.getElementById('editAccDesc').value = acc.description || '';
      document.getElementById('editCfAccount').value = acc.cfAccount || '';
      document.getElementById('editCfPassword').value = acc.cfPassword || '';
      document.getElementById('editEmailPassword').value = acc.emailPassword || '';
      document.getElementById('editAccAccountId').value = acc.accountId || '';
      document.getElementById('editAccApiKey').value = acc.apiKey || '';

      const tokens = (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0)
        ? acc.apiTokens
        : [{ id: 'tok_0', name: '默认 Token', value: acc.token || '', active: true }];

      const tokBox = document.getElementById('editTokensList');
      tokBox.innerHTML = '';
      tokens.forEach(t => tokBox.appendChild(createTokenRowEl(t, 'edit_tok_active', refreshTokenBadgesAndSelectors)));

      document.getElementById('editDeployOtherToken').value = acc.deployOtherToken || '';
      document.getElementById('editQueryOtherToken').value = acc.queryOtherToken || '';

      const deploySel = document.getElementById('editDeployTokenMode');
      const querySel = document.getElementById('editQueryTokenMode');
      deploySel.innerHTML = '';
      querySel.innerHTML = '';
      tokens.forEach((t, i) => {
        const optText = (t.name || ('Token ' + (i + 1))) + (t.active ? ' [默认]' : '');
        deploySel.add(new Option(optText, t.id));
        querySel.add(new Option(optText, t.id));
      });
      deploySel.add(new Option('其它', 'other'));
      querySel.add(new Option('其它', 'other'));

      deploySel.value = acc.deployTokenMode || tokens.find(t => t.active)?.id || tokens[0]?.id || 'other';
      querySel.value = acc.queryTokenMode || tokens.find(t => t.active)?.id || tokens[0]?.id || 'other';

      refreshTokenBadgesAndSelectors();

      currentEditingUsageAliases = { ...(acc.usageAliases || {}) };
      currentEditingUsageProjects = [];
      renderUsageAliasesEditor([], currentEditingUsageAliases);
      refreshEditUsageAliasesList(acc);

      const domBox = document.getElementById('editDomainsList');
      domBox.innerHTML = '';
      const doms = (Array.isArray(acc.customDomains) && acc.customDomains.length > 0)
        ? acc.customDomains
        : (acc.domain ? acc.domain.split(/[\s,;，；]+/).filter(Boolean).map((d, idx) => ({ id: 'dom_e_' + idx, domain: d, show: true })) : []);
      if (doms.length === 0) {
        domBox.appendChild(createDomainRowEl({ show: true }));
      } else {
        doms.forEach(d => domBox.appendChild(createDomainRowEl(d)));
      }

      document.getElementById('editAccCfDomain').checked = acc.cfDomain === true;
      document.getElementById('editAccShow').checked = acc.show !== false;
      document.getElementById('editAccShowUsage').checked = (acc.show !== false) && (acc.showUsage === true);
      bindUsageSwitchPair('editAccShow', 'editAccShowUsage', 'editShowUsageLabel');
      document.getElementById('editAccModal').classList.add('active');
    }

    document.getElementById('editBtnAddTokenRow').addEventListener('click', () => {
      document.getElementById('editTokensList').appendChild(createTokenRowEl({}, 'edit_tok_active', refreshTokenBadgesAndSelectors));
      refreshTokenBadgesAndSelectors();
    });
    document.getElementById('editDeployTokenMode').addEventListener('change', refreshTokenBadgesAndSelectors);
    document.getElementById('editQueryTokenMode').addEventListener('change', refreshTokenBadgesAndSelectors);
    document.getElementById('btnRefreshUsageAliases').addEventListener('click', () => {
      const acc = editingAccIndex >= 0 ? accountsData[editingAccIndex] : null;
      refreshEditUsageAliasesList(acc);
    });
    document.getElementById('editBtnAddDomainRow').addEventListener('click', () => {
      document.getElementById('editDomainsList').appendChild(createDomainRowEl({ show: true }));
    });
    document.getElementById('btnCancelEditAcc').addEventListener('click', () => {
      document.getElementById('editAccModal').classList.remove('active');
      editingAccIndex = -1;
    });

    document.getElementById('btnSaveEditAcc').addEventListener('click', async () => {
      if (editingAccIndex < 0) return;
      const origAcc = accountsData[editingAccIndex];
      const newIdent = document.getElementById('editAccIdentifier').value.trim();
      const newAccountId = document.getElementById('editAccAccountId').value.trim();
      if (!newIdent || !newAccountId) return alert('组标识名称和 Account ID 不能为空');

      const tokens = collectTokensFromContainer('editTokensList', origAcc.token || '');
      const activeTok = tokens.find(t => t.active) || tokens[0];
      const domains = collectDomainsFromContainer('editDomainsList', origAcc.domain || '');
      const visibleDomainSet = new Set(domains.filter(d => d.show).map(d => d.domain));
      const keptSelected = (origAcc.selectedDomains || []).filter(d => visibleDomainSet.has(d));
      const finalSelected = keptSelected.length > 0 ? keptSelected : domains.filter(d => d.show).map(d => d.domain);
      const show = document.getElementById('editAccShow').checked;
      const showUsage = show && document.getElementById('editAccShowUsage').checked;
      const usageAliases = collectUsageAliasesFromEditor();

      const updatedAcc = {
        ...origAcc,
        originalIdentifier: origAcc.identifier,
        identifier: newIdent,
        description: document.getElementById('editAccDesc').value.trim(),
        cfAccount: document.getElementById('editCfAccount').value.trim(),
        cfPassword: document.getElementById('editCfPassword').value,
        emailPassword: document.getElementById('editEmailPassword').value,
        accountId: newAccountId,
        apiKey: document.getElementById('editAccApiKey').value.trim(),
        apiTokens: tokens,
        token: activeTok ? activeTok.value : '',
        deployTokenMode: document.getElementById('editDeployTokenMode').value || 'selected',
        deployOtherToken: document.getElementById('editDeployOtherToken').value.trim(),
        queryTokenMode: document.getElementById('editQueryTokenMode').value || 'selected',
        queryOtherToken: document.getElementById('editQueryOtherToken').value.trim(),
        usageAliases,
        customDomains: domains,
        selectedDomains: finalSelected,
        domain: finalSelected.join(', '),
        cfDomain: document.getElementById('editAccCfDomain').checked,
        show,
        showUsage
      };

      const res = await fetch('/api/accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updatedAcc)
      });
      const r = await res.json();
      if (r.success) {
        document.getElementById('editAccModal').classList.remove('active');
        editingAccIndex = -1;
        loadAllData();
      } else {
        alert('保存失败: ' + (r.error || ''));
      }
    });

    function renderProjectGroups() {
      const box = document.getElementById('projectGroupsList');
      if (!projectGroupsData || projectGroupsData.length === 0) {
        box.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:8px 0;">暂无项目分组</div>';
        return;
      }
      box.innerHTML = projectGroupsData.map(grp => {
        const wNames = (grp.workerIds || []).map(id => workerProjectsData.find(w => w.id === id)?.name).filter(Boolean);
        const pNames = (grp.pageIds || []).map(id => pageProjectsData.find(p => p.id === id)?.name).filter(Boolean);
        return '<div class="group-card">' +
          '<div class="group-header">' +
            '<span class="group-name">📦 ' + escapeHtml(grp.name) + '</span>' +
            '<div style="display:flex; gap:4px;">' +
              '<button type="button" class="btn-icon edit-grp-btn" data-grp-id="' + escapeHtml(grp.id) + '" title="编辑">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
              '<button type="button" class="btn-icon del-grp-btn" data-grp-id="' + escapeHtml(grp.id) + '" style="color:#e74c3c;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>' +
            '</div>' +
          '</div>' +
          '<div style="font-size:12px; color:#475569;">Workers: ' + (wNames.length ? escapeHtml(wNames.join(', ')) : '<span style="color:#94a3b8;">无</span>') + '</div>' +
          '<div style="font-size:12px; color:#475569; margin-top:2px;">Pages: ' + (pNames.length ? escapeHtml(pNames.join(', ')) : '<span style="color:#94a3b8;">无</span>') + '</div>' +
        '</div>';
      }).join('');

      box.querySelectorAll('.edit-grp-btn').forEach(btn => {
        btn.addEventListener('click', () => openEditGroupModal(btn.dataset.grpId));
      });
      box.querySelectorAll('.del-grp-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const gid = btn.dataset.grpId;
          if (!confirm('确定删除该项目分组吗？')) return;
          projectGroupsData = projectGroupsData.filter(g => g.id !== gid);
          await saveGlobalProjects();
          renderProjectGroups();
        });
      });
    }

    function renderGroupPicker(containerId, selWIds = [], selPIds = []) {
      const wSet = new Set(selWIds || []);
      const pSet = new Set(selPIds || []);
      const box = document.getElementById(containerId);
      const wHtml = workerProjectsData.length
        ? workerProjectsData.map(w => '<label class="picker-item"><input type="checkbox" class="grp-pick-w" value="' + escapeHtml(w.id) + '" ' + (wSet.has(w.id) ? 'checked' : '') + '>' + escapeHtml(w.name) + '</label>').join('')
        : '<div style="font-size:12px; color:#94a3b8;">暂无 Worker 项目</div>';
      const pHtml = pageProjectsData.length
        ? pageProjectsData.map(p => '<label class="picker-item"><input type="checkbox" class="grp-pick-p" value="' + escapeHtml(p.id) + '" ' + (pSet.has(p.id) ? 'checked' : '') + '>' + escapeHtml(p.name) + '</label>').join('')
        : '<div style="font-size:12px; color:#94a3b8;">暂无 Pages 项目</div>';

      box.innerHTML =
        '<div><div class="picker-col-title">🚀 选择 Workers</div>' + wHtml + '</div>' +
        '<div><div class="picker-col-title">📄 选择 Pages</div>' + pHtml + '</div>';
    }

    document.getElementById('btnToggleCreateGroup').addEventListener('click', () => {
      const box = document.getElementById('createGroupBox');
      const next = box.style.display === 'none';
      box.style.display = next ? 'block' : 'none';
      if (next) {
        document.getElementById('newGroupName').value = '';
        renderGroupPicker('newGroupPicker', [], []);
      }
    });
    document.getElementById('btnCancelNewGroup').addEventListener('click', () => {
      document.getElementById('createGroupBox').style.display = 'none';
    });
    document.getElementById('btnSaveNewGroup').addEventListener('click', async () => {
      const name = document.getElementById('newGroupName').value.trim();
      if (!name) return alert('请填写分组名称');
      const wIds = Array.from(document.querySelectorAll('#newGroupPicker .grp-pick-w:checked')).map(c => c.value);
      const pIds = Array.from(document.querySelectorAll('#newGroupPicker .grp-pick-p:checked')).map(c => c.value);
      projectGroupsData.push({ id: 'grp_' + Date.now(), name, workerIds: wIds, pageIds: pIds });
      await saveGlobalProjects();
      document.getElementById('createGroupBox').style.display = 'none';
      renderProjectGroups();
    });

    function openEditGroupModal(gid) {
      const grp = projectGroupsData.find(g => g.id === gid);
      if (!grp) return;
      editingGroupId = gid;
      document.getElementById('editGroupNameInput').value = grp.name || '';
      renderGroupPicker('editGroupPicker', grp.workerIds || [], grp.pageIds || []);
      document.getElementById('editGroupModal').classList.add('active');
    }
    document.getElementById('btnCancelEditGroup').addEventListener('click', () => {
      document.getElementById('editGroupModal').classList.remove('active');
      editingGroupId = null;
    });
    document.getElementById('btnSaveEditGroup').addEventListener('click', async () => {
      if (!editingGroupId) return;
      const name = document.getElementById('editGroupNameInput').value.trim();
      if (!name) return alert('请填写分组名称');
      const wIds = Array.from(document.querySelectorAll('#editGroupPicker .grp-pick-w:checked')).map(c => c.value);
      const pIds = Array.from(document.querySelectorAll('#editGroupPicker .grp-pick-p:checked')).map(c => c.value);
      const idx = projectGroupsData.findIndex(g => g.id === editingGroupId);
      if (idx >= 0) {
        projectGroupsData[idx] = { ...projectGroupsData[idx], name, workerIds: wIds, pageIds: pIds };
        await saveGlobalProjects();
        document.getElementById('editGroupModal').classList.remove('active');
        editingGroupId = null;
        renderProjectGroups();
      }
    });

    function renderGlobalProjects() {
      const wBox = document.getElementById('globalWorkerProjList');
      const pBox = document.getElementById('globalPageProjList');

      wBox.innerHTML = workerProjectsData.length === 0
        ? '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无全局 Worker 项目</div>'
        : workerProjectsData.map((w, idx) =>
            '<div class="project-item">' +
              '<div class="project-info">' +
                '<div class="project-name">' + escapeHtml(w.name) + (w.show === false ? ' <span style="color:#ef4444; font-size:11px;">[隐藏]</span>' : '') + '</div>' +
                '<div class="project-meta">KV: ' + escapeHtml(formatKvsSummary(w)) + ' | 子域: ' + escapeHtml(w.subdomain || '无') + ' | 源: ' + escapeHtml(w.codeUrl || '默认') + '</div>' +
              '</div>' +
              '<div class="project-actions">' +
                '<button type="button" class="btn-icon gproj-up" data-type="worker" data-idx="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + '>' + ${JSON.stringify(ICONS.up)} + '</button>' +
                '<button type="button" class="btn-icon gproj-down" data-type="worker" data-idx="' + idx + '" ' + (idx === workerProjectsData.length - 1 ? 'disabled' : '') + '>' + ${JSON.stringify(ICONS.down)} + '</button>' +
                '<button type="button" class="btn-icon gproj-edit" data-type="worker" data-id="' + escapeHtml(w.id) + '">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
                '<button type="button" class="btn-icon gproj-del" data-type="worker" data-id="' + escapeHtml(w.id) + '" style="color:#e74c3c;">' + ${JSON.stringify(ICONS.del)} + '</button>' +
              '</div>' +
            '</div>'
          ).join('');

      pBox.innerHTML = pageProjectsData.length === 0
        ? '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无全局 Pages 项目</div>'
        : pageProjectsData.map((p, idx) =>
            '<div class="project-item">' +
              '<div class="project-info">' +
                '<div class="project-name">' + escapeHtml(p.name) + (p.show === false ? ' <span style="color:#ef4444; font-size:11px;">[隐藏]</span>' : '') + '</div>' +
                '<div class="project-meta">KV: ' + escapeHtml(formatKvsSummary(p)) + ' | 子域: ' + escapeHtml(p.subdomain || '无') + ' | 源: ' + escapeHtml(p.codeUrl || '默认') + '</div>' +
              '</div>' +
              '<div class="project-actions">' +
                '<button type="button" class="btn-icon gproj-up" data-type="page" data-idx="' + idx + '" ' + (idx === 0 ? 'disabled' : '') + '>' + ${JSON.stringify(ICONS.up)} + '</button>' +
                '<button type="button" class="btn-icon gproj-down" data-type="page" data-idx="' + idx + '" ' + (idx === pageProjectsData.length - 1 ? 'disabled' : '') + '>' + ${JSON.stringify(ICONS.down)} + '</button>' +
                '<button type="button" class="btn-icon gproj-edit" data-type="page" data-id="' + escapeHtml(p.id) + '">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
                '<button type="button" class="btn-icon gproj-del" data-type="page" data-id="' + escapeHtml(p.id) + '" style="color:#e74c3c;">' + ${JSON.stringify(ICONS.del)} + '</button>' +
              '</div>' +
            '</div>'
          ).join('');

      document.querySelectorAll('.gproj-edit').forEach(btn => {
        btn.addEventListener('click', () => openEditGlobalProjectModal(btn.dataset.type, btn.dataset.id));
      });
      document.querySelectorAll('.gproj-del').forEach(btn => {
        btn.addEventListener('click', async () => {
          const t = btn.dataset.type;
          const pid = btn.dataset.id;
          if (!confirm('确定删除该项目吗？')) return;
          if (t === 'worker') workerProjectsData = workerProjectsData.filter(x => x.id !== pid);
          else pageProjectsData = pageProjectsData.filter(x => x.id !== pid);
          await saveGlobalProjects();
          renderGlobalProjects();
          renderAccounts();
        });
      });
      document.querySelectorAll('.gproj-up, .gproj-down').forEach(btn => {
        btn.addEventListener('click', async () => {
          const t = btn.dataset.type;
          const idx = parseInt(btn.dataset.idx);
          const arr = t === 'worker' ? workerProjectsData : pageProjectsData;
          const target = btn.classList.contains('gproj-up') ? idx - 1 : idx + 1;
          if (target < 0 || target >= arr.length) return;
          [arr[idx], arr[target]] = [arr[target], arr[idx]];
          await saveGlobalProjects();
          renderGlobalProjects();
        });
      });
    }

    document.getElementById('btnToggleAddWorkerProj').addEventListener('click', () => {
      const box = document.getElementById('addWorkerProjBox');
      const next = box.style.display === 'none';
      box.style.display = next ? 'block' : 'none';
      if (next) {
        document.getElementById('nwKvRows').innerHTML = '';
        document.getElementById('nwEnvRows').innerHTML = '';
        addKvRowTo('nwKvRows', {});
      }
    });
    document.getElementById('btnCancelNewWorkerProj').addEventListener('click', () => {
      document.getElementById('addWorkerProjBox').style.display = 'none';
    });
    document.getElementById('nwBtnAddKv').addEventListener('click', () => addKvRowTo('nwKvRows', {}));
    document.getElementById('nwBtnAddEnv').addEventListener('click', () => addEnvRowTo('nwEnvRows', {}));

    document.getElementById('btnSaveNewWorkerProj').addEventListener('click', async () => {
      const name = document.getElementById('nwProjName').value.trim();
      if (!name) return alert('请填写 Worker 名称');
      const kvs = collectKvsFromContainer('nwKvRows');
      const envs = collectEnvsFromContainer('nwEnvRows');
      const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };
      workerProjectsData.push({
        id: 'w_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name,
        subdomain: document.getElementById('nwProjSubdomain').value.trim(),
        codeUrl: document.getElementById('nwProjCodeUrl').value.trim(),
        kvs,
        kvBinding: firstKv.binding,
        kvName: firstKv.name,
        kvAction: firstKv.action,
        envs,
        show: document.getElementById('nwProjShow').checked
      });
      await saveGlobalProjects();
      document.getElementById('nwProjName').value = '';
      document.getElementById('nwProjSubdomain').value = '';
      document.getElementById('nwProjCodeUrl').value = '';
      document.getElementById('addWorkerProjBox').style.display = 'none';
      renderGlobalProjects();
      renderAccounts();
    });

    document.getElementById('btnToggleAddPageProj').addEventListener('click', () => {
      const box = document.getElementById('addPageProjBox');
      const next = box.style.display === 'none';
      box.style.display = next ? 'block' : 'none';
      if (next) {
        document.getElementById('npKvRows').innerHTML = '';
        document.getElementById('npEnvRows').innerHTML = '';
        addKvRowTo('npKvRows', {});
      }
    });
    document.getElementById('btnCancelNewPageProj').addEventListener('click', () => {
      document.getElementById('addPageProjBox').style.display = 'none';
    });
    document.getElementById('npBtnAddKv').addEventListener('click', () => addKvRowTo('npKvRows', {}));
    document.getElementById('npBtnAddEnv').addEventListener('click', () => addEnvRowTo('npEnvRows', {}));

    document.getElementById('btnSaveNewPageProj').addEventListener('click', async () => {
      const name = document.getElementById('npProjName').value.trim();
      if (!name) return alert('请填写 Pages 名称');
      const kvs = collectKvsFromContainer('npKvRows');
      const envs = collectEnvsFromContainer('npEnvRows');
      const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };
      pageProjectsData.push({
        id: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name,
        subdomain: document.getElementById('npProjSubdomain').value.trim(),
        codeUrl: document.getElementById('npProjZipUrl').value.trim(),
        kvs,
        kvBinding: firstKv.binding,
        kvName: firstKv.name,
        kvAction: firstKv.action,
        envs,
        show: document.getElementById('npProjShow').checked
      });
      await saveGlobalProjects();
      document.getElementById('npProjName').value = '';
      document.getElementById('npProjSubdomain').value = '';
      document.getElementById('npProjZipUrl').value = '';
      document.getElementById('addPageProjBox').style.display = 'none';
      renderGlobalProjects();
      renderAccounts();
    });

    function openEditGlobalProjectModal(type, projId) {
      const arr = type === 'worker' ? workerProjectsData : pageProjectsData;
      const proj = arr.find(x => x.id === projId);
      if (!proj) return;
      editingProjType = type;
      editingProjId = projId;

      document.getElementById('editProjModalTitle').textContent = '✏️ 编辑 ' + (type === 'worker' ? 'Worker' : 'Pages') + ' 项目';
      document.getElementById('editProjSourceLabel').textContent = type === 'worker' ? '代码源地址' : 'ZIP 文件地址';
      document.getElementById('editProjName').value = proj.name || '';
      document.getElementById('editProjSubdomain').value = proj.subdomain || '';
      document.getElementById('editProjSourceUrl').value = proj.codeUrl || '';
      document.getElementById('editProjShow').checked = proj.show !== false;

      const kvBox = document.getElementById('editProjKvRows');
      kvBox.innerHTML = '';
      const kvs = (Array.isArray(proj.kvs) && proj.kvs.length > 0)
        ? proj.kvs
        : ((proj.kvName || proj.kvBinding) ? [{ binding: proj.kvBinding || '', name: proj.kvName || '', action: proj.kvAction || 'keep' }] : [{}]);
      kvs.forEach(k => addKvRowTo('editProjKvRows', k));

      const envBox = document.getElementById('editProjEnvRows');
      envBox.innerHTML = '';
      (proj.envs || []).forEach(e => addEnvRowTo('editProjEnvRows', e));

      document.getElementById('editProjModal').classList.add('active');
    }

    document.getElementById('editBtnAddKv').addEventListener('click', () => addKvRowTo('editProjKvRows', {}));
    document.getElementById('editBtnAddEnv').addEventListener('click', () => addEnvRowTo('editProjEnvRows', {}));
    document.getElementById('btnCancelEditProj').addEventListener('click', () => {
      document.getElementById('editProjModal').classList.remove('active');
      editingProjType = null;
      editingProjId = null;
    });

    document.getElementById('btnSaveEditProj').addEventListener('click', async () => {
      if (!editingProjType || !editingProjId) return;
      const name = document.getElementById('editProjName').value.trim();
      if (!name) return alert('项目名称不能为空');
      const kvs = collectKvsFromContainer('editProjKvRows');
      const envs = collectEnvsFromContainer('editProjEnvRows');
      const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

      const arr = editingProjType === 'worker' ? workerProjectsData : pageProjectsData;
      const idx = arr.findIndex(x => x.id === editingProjId);
      if (idx >= 0) {
        arr[idx] = {
          ...arr[idx],
          name,
          subdomain: document.getElementById('editProjSubdomain').value.trim(),
          codeUrl: document.getElementById('editProjSourceUrl').value.trim(),
          kvs,
          kvBinding: firstKv.binding,
          kvName: firstKv.name,
          kvAction: firstKv.action,
          envs,
          show: document.getElementById('editProjShow').checked
        };
        await saveGlobalProjects();
        document.getElementById('editProjModal').classList.remove('active');
        editingProjType = null;
        editingProjId = null;
        renderGlobalProjects();
        renderAccounts();
      }
    });

    async function saveGlobalProjects() {
      await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerProjects: workerProjectsData,
          pageProjects: pageProjectsData,
          projectGroups: projectGroupsData
        })
      });
    }

    async function saveAccountsOrder() {
      await fetch('/api/accounts/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accounts: accountsData })
      });
    }

    async function loadBackups() {
      try {
        const res = await fetch('/api/accounts/backup');
        const data = await res.json();
        const sel = document.getElementById('backupSelect');
        sel.innerHTML = '<option value="">选择备份快照...</option>';
        (data.backups || []).forEach(b => {
          const opt = document.createElement('option');
          opt.value = b;
          opt.textContent = b;
          sel.appendChild(opt);
        });
      } catch {}
    }

    document.getElementById('btnCreateBackup').addEventListener('click', async () => {
      const res = await fetch('/api/accounts/backup', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        alert('备份成功: ' + data.key);
        loadBackups();
      } else {
        alert('备份失败: ' + (data.error || ''));
      }
    });

    document.getElementById('btnRestoreBackup').addEventListener('click', async () => {
      const key = document.getElementById('backupSelect').value;
      if (!key) return alert('请先选择备份快照');
      if (!confirm('确定恢复备份 "' + key + '" 吗？当前数据将被覆盖。')) return;
      const res = await fetch('/api/accounts/restore', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key })
      });
      const data = await res.json();
      if (data.success) {
        alert('恢复成功');
        loadAllData();
      } else {
        alert('恢复失败');
      }
    });

    document.getElementById('btnExportAll').addEventListener('click', () => {
      window.location.href = '/api/accounts/export';
    });

    document.getElementById('importFile').addEventListener('change', async function () {
      const file = this.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        const res = await fetch('/api/accounts/import', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json)
        });
        const data = await res.json();
        if (data.success) {
          alert('导入成功');
          loadAllData();
        } else {
          alert('导入失败');
        }
      } catch (e) {
        alert('导入失败: ' + e.message);
      }
      this.value = '';
    });

    loadAllData();
  </script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录</title><style>${GLOBAL_STYLE}
    .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
    .toolbar-left { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; flex: 1; }
    .toolbar-left input, .toolbar-left select { width: auto; min-width: 140px; padding: 8px 12px; font-size: 12.5px; }
    .table-wrap { width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; background: #fff; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; min-width: 1220px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid #f1f5f9; text-align: left; vertical-align: top; word-break: break-all; }
    th { background: #f8fafc; font-weight: 600; color: #334155; position: sticky; top: 0; }
    tr:hover td { background: #fafbfc; }
    .badge-ok { display: inline-block; padding: 2px 7px; border-radius: 4px; background: #ecfdf5; color: #047857; font-weight: 600; font-size: 11px; }
    .badge-fail { display: inline-block; padding: 2px 7px; border-radius: 4px; background: #fef2f2; color: #dc2626; font-weight: 600; font-size: 11px; }
    .log-preview { max-width: 240px; max-height: 68px; overflow-y: auto; background: #0f172a; color: #86efac; padding: 6px 8px; border-radius: 4px; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 11px; white-space: pre-wrap; line-height: 1.4; }
    .sub-line { margin-bottom: 2px; }
    .sub-line:last-child { margin-bottom: 0; }
  </style></head><body>
  <div class="container" style="max-width: 1360px;">
    <div class="card">
      <h2>📜 部署历史记录</h2>
      <div class="toolbar">
        <div class="toolbar-left">
          <input type="text" id="filterKeyword" placeholder="搜索服务器 / 项目 / 域名 / KV / ENV...">
          <select id="filterMethod">
            <option value="">全部方式</option>
            <option value="Worker">Worker</option>
            <option value="Pages">Pages</option>
          </select>
          <select id="filterStatus">
            <option value="">全部状态</option>
            <option value="成功">成功</option>
            <option value="失败">失败</option>
          </select>
          <span id="recordCountText" style="font-size:12px; color:#64748b;">共 0 条记录</span>
        </div>
        <div style="display:flex; gap:8px;">
          <button type="button" id="btnRefreshRecords" class="btn-primary" style="padding:8px 14px; font-size:12.5px;">🔄 刷新</button>
          <button type="button" id="btnClearRecords" class="btn-danger" style="padding:8px 14px; font-size:12.5px;">🗑️ 清空记录</button>
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:135px;">时间</th>
              <th style="width:68px;">状态</th>
              <th style="width:155px;">部署服务器</th>
              <th style="width:74px;">部署方式</th>
              <th style="width:120px;">项目名称</th>
              <th style="width:155px;">KV 变量 / KV 仓库</th>
              <th style="width:155px;">环境变量 / 变量值</th>
              <th style="width:165px;">子域名 / 自定义域名 / CF域名</th>
              <th style="width:170px;">部署源地址</th>
              <th style="width:90px;">触发源 / 耗时</th>
              <th style="width:240px;">日志</th>
            </tr>
          </thead>
          <tbody id="recordsTbody">
            <tr><td colspan="11" style="text-align:center; color:#94a3b8; padding:24px;">加载中...</td></tr>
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

  <script>
    let allRecords = [];

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function renderKvCell(r) {
      if (Array.isArray(r.kvItems) && r.kvItems.length > 0) {
        return r.kvItems.map(k => {
          const vName = k.name || '(未命名变量)';
          const repo = k.repo ? (k.repo + (k.action ? ' (' + k.action + ')' : '')) : '(未绑定仓库)';
          return '<div class="sub-line"><b>' + escapeHtml(vName) + '</b>: ' + escapeHtml(repo) + '</div>';
        }).join('');
      }
      const vars = r.kvVar || '-';
      const repos = r.kvRepo || '-';
      return '<div class="sub-line"><b>变量:</b> ' + escapeHtml(vars) + '</div><div class="sub-line"><b>仓库:</b> ' + escapeHtml(repos) + '</div>';
    }

    function renderEnvCell(r) {
      if (Array.isArray(r.envItems) && r.envItems.length > 0) {
        return r.envItems.map(e => {
          const eName = e.name || '';
          const eVal = e.value ?? '';
          return '<div class="sub-line"><b>' + escapeHtml(eName) + '</b>: ' + escapeHtml(String(eVal)) + '</div>';
        }).join('');
      }
      const names = r.envVars || '-';
      const vals = r.envValues || '-';
      return '<div class="sub-line"><b>变量:</b> ' + escapeHtml(names) + '</div><div class="sub-line"><b>值:</b> ' + escapeHtml(vals) + '</div>';
    }

    function renderDomainCell(r) {
      const lines = [];
      if (r.subdomain) lines.push('<div class="sub-line"><b>子域:</b> ' + escapeHtml(r.subdomain) + '</div>');
      if (r.customDomains) lines.push('<div class="sub-line"><b>自定义:</b> ' + escapeHtml(r.customDomains) + '</div>');
      if (r.cfDomain) lines.push('<div class="sub-line"><b>CF域名:</b> ' + escapeHtml(r.cfDomain) + '</div>');
      return lines.length > 0 ? lines.join('') : '<span style="color:#94a3b8;">-</span>';
    }

    function renderRecords() {
      const kw = document.getElementById('filterKeyword').value.trim().toLowerCase();
      const method = document.getElementById('filterMethod').value;
      const status = document.getElementById('filterStatus').value;

      const filtered = allRecords.filter(r => {
        if (method && r.method !== method) return false;
        if (status && r.status !== status) return false;
        if (kw) {
          const hay = [
            r.time, r.status, r.server, r.method, r.projectName,
            r.kvVar, r.kvRepo, r.envVars, r.envValues,
            r.subdomain, r.customDomains, r.cfDomain,
            r.sourceUrl, r.triggerSource,
            JSON.stringify(r.kvItems || []), JSON.stringify(r.envItems || []),
            (r.logs || []).join('\n')
          ].join(' ').toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });

      document.getElementById('recordCountText').textContent = '显示 ' + filtered.length + ' / 共 ' + allRecords.length + ' 条记录';
      const tbody = document.getElementById('recordsTbody');

      if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="11" style="text-align:center; color:#94a3b8; padding:24px;">暂无符合条件的部署记录</td></tr>';
        return;
      }

      tbody.innerHTML = filtered.map(r => {
        const stBadge = r.status === '成功'
          ? '<span class="badge-ok">成功</span>'
          : '<span class="badge-fail">失败</span>';
        const logText = Array.isArray(r.logs) ? r.logs.join('\n') : (r.logs || '');
        return '<tr>' +
          '<td>' + escapeHtml(r.time || '') + '</td>' +
          '<td>' + stBadge + '</td>' +
          '<td>' + escapeHtml(r.server || '-') + '</td>' +
          '<td>' + escapeHtml(r.method || '-') + '</td>' +
          '<td><b>' + escapeHtml(r.projectName || '-') + '</b></td>' +
          '<td>' + renderKvCell(r) + '</td>' +
          '<td>' + renderEnvCell(r) + '</td>' +
          '<td>' + renderDomainCell(r) + '</td>' +
          '<td>' + escapeHtml(r.sourceUrl || '-') + '</td>' +
          '<td><div class="sub-line">' + escapeHtml(r.triggerSource || '-') + '</div><div class="sub-line" style="color:#64748b;">' + escapeHtml(r.duration || '') + '</div></td>' +
          '<td><div class="log-preview">' + escapeHtml(logText) + '</div></td>' +
        '</tr>';
      }).join('');
    }

    async function loadRecords() {
      try {
        const res = await fetch('/api/records');
        const data = await res.json();
        if (data.success) {
          allRecords = data.records || [];
          renderRecords();
        }
      } catch (e) {
        document.getElementById('recordsTbody').innerHTML = '<tr><td colspan="11" style="text-align:center; color:#dc2626; padding:24px;">加载失败: ' + escapeHtml(e.message) + '</td></tr>';
      }
    }

    document.getElementById('btnRefreshRecords').addEventListener('click', loadRecords);
    document.getElementById('btnClearRecords').addEventListener('click', async () => {
      if (!confirm('确定要清空全部部署记录吗？此操作不可恢复。')) return;
      const res = await fetch('/api/records', { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        allRecords = [];
        renderRecords();
      }
    });
    document.getElementById('filterKeyword').addEventListener('input', renderRecords);
    document.getElementById('filterMethod').addEventListener('change', renderRecords);
    document.getElementById('filterStatus').addEventListener('change', renderRecords);

    loadRecords();
  </script>
</body></html>`;
}
