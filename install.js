const CURRENT_VERSION = "1.6.202612141519"; // 当前版本号，置于顶部方便随时修改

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

    if (path === "/api/records") {
      if (request.method === "GET") return handleGetRecords(env);
      if (request.method === "DELETE") return handleClearRecords(env);
    }

    if (path === "/api/usage" && request.method === "GET") return handleGetUsage(url, env);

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

    // 页面路由：主页为“按项目部署”，/dashboard 为“服务器部署”，/single 为“单独部署”
    if (path === "/" || path === "/index.html" || path === "/projects") {
      return new Response(getProjectDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/dashboard") {
      return new Response(getDashboardPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/single") {
      return new Response(getSingleDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/accounts") {
      return new Response(getAccountsPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/records") {
      return new Response(getRecordsPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }

    return new Response(getProjectDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
  },
};

// ==================== 常量 ====================
const DEFAULT_WORKER_CODE_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/_worker.js";
const DEFAULT_PAGES_ZIP_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/worker.zip";
const ACCOUNTS_KEY = "accounts";
const DEPLOY_RECORDS_KEY = "deploy_records";
const MAX_DEPLOY_RECORDS = 200;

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

// ==================== 查询用量函数 ====================
async function fetchAccountCfUsage(accountId, apiToken) {
  const limit = 100000;
  if (!accountId || !apiToken) {
    return { workerCount: 0, pagesCount: 0, totalCount: 0, limit, percentage: "0.00" };
  }

  const now = new Date();
  const sinceIso = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const untilIso = now.toISOString();
  const gqlHeaders = {
    "Authorization": `Bearer ${apiToken}`,
    "Content-Type": "application/json"
  };

  let workerCount = 0;
  let pagesCount = 0;

  try {
    const workerQuery = {
      query: `query GetWorkerUsage($accountTag: String!, $since: Time!, $until: Time!) {
        viewer {
          accounts(filter: { accountTag: $accountTag }) {
            workersInvocationsAdaptive(
              limit: 1000
              filter: { datetime_geq: $since, datetime_leq: $until }
            ) {
              sum { requests }
            }
          }
        }
      }`,
      variables: { accountTag: accountId, since: sinceIso, until: untilIso }
    };
    const wRes = await fetchWithTimeout("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: gqlHeaders,
      body: JSON.stringify(workerQuery)
    }, 12000);
    if (wRes.ok) {
      const wData = await wRes.json();
      const rows = wData?.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive || [];
      workerCount = rows.reduce((acc, r) => acc + (Number(r?.sum?.requests) || 0), 0);
    }
  } catch {}

  try {
    const pagesQuery = {
      query: `query GetPagesUsage($accountTag: String!, $since: Time!, $until: Time!) {
        viewer {
          accounts(filter: { accountTag: $accountTag }) {
            pagesFunctionsInvocationsAdaptive(
              limit: 1000
              filter: { datetime_geq: $since, datetime_leq: $until }
            ) {
              sum { requests }
            }
          }
        }
      }`,
      variables: { accountTag: accountId, since: sinceIso, until: untilIso }
    };
    const pRes = await fetchWithTimeout("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: gqlHeaders,
      body: JSON.stringify(pagesQuery)
    }, 12000);
    if (pRes.ok) {
      const pData = await pRes.json();
      const rows = pData?.data?.viewer?.accounts?.[0]?.pagesFunctionsInvocationsAdaptive || [];
      pagesCount = rows.reduce((acc, r) => acc + (Number(r?.sum?.requests) || 0), 0);
    }
  } catch {}

  const totalCount = workerCount + pagesCount;
  const pctNum = Math.min(100, (totalCount / limit) * 100);
  return {
    workerCount,
    pagesCount,
    totalCount,
    limit,
    percentage: pctNum.toFixed(2)
  };
}

async function handleGetUsage(url, env) {
  const identifier = (url.searchParams.get("identifier") || "").trim();
  const accountIdParam = (url.searchParams.get("accountId") || "").trim();
  const data = await getStoredData(env);

  let acc = null;
  if (identifier) {
    acc = data.accounts.find(a => a.identifier === identifier) || null;
  }
  if (!acc && accountIdParam) {
    acc = data.accounts.find(a => a.accountId === accountIdParam) || null;
  }

  const targetAccId = acc ? acc.accountId : accountIdParam;
  const targetToken = acc ? getActiveApiToken(acc) : "";

  if (!targetAccId || !targetToken) {
    return new Response(JSON.stringify({
      success: false,
      error: "未找到对应账户或未配置有效 API Token"
    }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const usage = await fetchAccountCfUsage(targetAccId, targetToken);
  return new Response(JSON.stringify({ success: true, usage }), {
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
      triggerSource: record.triggerSource || "单独部署",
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

async function fetchZoneIdsForAccount(accountId, headers) {
  const zoneIds = [];
  let page = 1;
  while (page <= 10) {
    try {
      const res = await fetchWithTimeout(
        `https://api.cloudflare.com/client/v4/zones?account.id=${accountId}&per_page=50&page=${page}`,
        { headers },
        12000
      );
      if (!res.ok) break;
      const data = await res.json();
      if (!data.success || !Array.isArray(data.result)) break;
      data.result.forEach(z => {
        if (z && z.id && !zoneIds.includes(z.id)) zoneIds.push(z.id);
      });
      const totalPages = data.result_info?.total_pages || 1;
      if (page >= totalPages || data.result.length < 50) break;
      page++;
    } catch {
      break;
    }
  }
  return zoneIds;
}

function normalizeRoutePatternToUrl(pattern) {
  const raw = String(pattern || "").trim();
  if (!raw) return "";
  // 去掉末尾的 /* 或 *，若没有协议则补 https://
  const withoutWildcard = raw.replace(/\/\*$/, "").replace(/\*$/, "");
  const clean = withoutWildcard.replace(/\/+$/, "");
  if (!clean) return raw;
  return /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
}

async function fetchWorkerBoundRoutes(accountId, headers, workerName) {
  const routesFound = [];
  try {
    const zoneIds = await fetchZoneIdsForAccount(accountId, headers);
    for (const zoneId of zoneIds) {
      try {
        const res = await fetchWithTimeout(
          `https://api.cloudflare.com/client/v4/zones/${zoneId}/workers/routes`,
          { headers },
          12000
        );
        if (!res.ok) continue;
        const data = await res.json();
        if (data.success && Array.isArray(data.result)) {
          data.result.forEach(r => {
            if (r && r.script === workerName && r.pattern) {
              const formatted = normalizeRoutePatternToUrl(r.pattern);
              if (formatted && !routesFound.includes(formatted)) {
                routesFound.push(formatted);
              }
            }
          });
        }
      } catch {}
    }
  } catch {}
  return routesFound;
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
      return {
        ...a,
        description: String(a.description || "").trim(),
        cfAccount: String(a.cfAccount || "").trim(),
        cfPassword: String(a.cfPassword || ""),
        emailPassword: String(a.emailPassword || ""),
        apiKey: String(a.apiKey || "").trim(),
        apiTokens: tokens,
        token: activeTok ? activeTok.value : (a.token || ""),
        customDomains: domains,
        domain: domains.filter(d => d.show).map(d => d.domain).join(", "),
        cfDomain: a.cfDomain === true,
        showCfUsage: a.showCfUsage === true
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
    const boundRoutes = await fetchWorkerBoundRoutes(accountId, headers, workerName);

    newlyBoundCustomDomains.forEach(d => {
      if (!boundCustomDomains.includes(d)) boundCustomDomains.push(d);
    });
    boundRoutes.forEach(r => {
      if (!boundCustomDomains.includes(r)) boundCustomDomains.push(r);
    });

    if (boundCustomDomains.length > 0) {
      log(`[自定义域/路由] 已绑定域名/路由: ${boundCustomDomains.join(', ')}`);
    } else {
      log(`[自定义域/路由] 暂无绑定的自定义域名或路由`);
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
    triggerSource: b.triggerSource || "单独部署",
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
    triggerSource: b.triggerSource || "单独部署",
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

// ==================== 前端共享样式、导航、使用说明弹窗与版本检测 ====================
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
    min-height: 100vh; display: flex; align-items: flex-start; justify-content: center; padding: 15px;
    -webkit-font-smoothing: antialiased;
  }
  .container { width: 100%; max-width: 1060px; margin: auto 0; }
  .card { background: var(--card-bg); border-radius: var(--radius); box-shadow: var(--shadow); padding: 25px; position: relative; }
  .page-top-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; gap: 10px; }
  .page-top-spacer { width: 96px; flex-shrink: 0; }
  .page-top-bar h2 { margin-bottom: 0; flex: 1; text-align: center; }
  .guide-top-btn {
    padding: 7px 12px; font-size: 12.5px; background: #fff7ed; color: #c2410c;
    border: 1px solid #fed7aa; border-radius: 8px; text-decoration: none;
    font-weight: 500; white-space: nowrap; cursor: pointer; transition: 0.2s;
    display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;
  }
  .guide-top-btn:hover { background: var(--primary); color: #fff; border-color: var(--primary); }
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
  .nav-links a { display: inline-block; padding: 9px 16px; background: #fff; color: var(--text); border: 1px solid var(--border); border-radius: 8px; text-decoration: none; font-weight: 500; font-size: 13px; transition: 0.2s; box-shadow: 0 2px 4px rgba(0,0,0,0.02); }
  .nav-links a:hover { border-color: var(--primary); color: var(--primary); }
  .nav-links a.active-nav { border-color: var(--primary); background: #fff7ed; color: #c2410c; font-weight: 600; }
  .nav-links a.danger-link { color: #e74c3c; }
  .nav-links a.danger-link:hover { border-color: #e74c3c; background: #fff5f5; }

  .version-footer { text-align: center; margin-top: 12px; display: flex; justify-content: center; align-items: center; }
  .version-pill {
    display: inline-block; font-size: 12px; padding: 5px 14px; border-radius: 999px;
    border: 1px solid #eaedf1; background: #fafbfc; color: #7f8c8d; text-decoration: none;
    transition: 0.2s; cursor: default;
  }
  .version-pill.has-update { background: #10b981; color: #fff; border-color: #10b981; cursor: pointer; font-weight: 500; }
  .version-pill.has-update:hover { background: #059669; }

  textarea { width: 100%; height: 320px; background: #1e293b; color: #4ade80; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 12px; padding: 15px; border-radius: 8px; border: none; resize: vertical; outline: none; line-height: 1.5; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }

  .modal { display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(15,23,42,0.5); justify-content: center; align-items: center; z-index: 1000; padding: 15px; backdrop-filter: blur(2px); }
  .modal.active { display: flex; }
  .modal-content { background: #fff; padding: 20px; border-radius: 12px; width: 100%; max-width: 820px; max-height: 90vh; overflow-y: auto; box-shadow: 0 10px 25px rgba(0,0,0,0.1); }

  .pwd-wrap { position: relative; display: flex; align-items: center; width: 100%; }
  .pwd-wrap input { padding-right: 36px !important; }
  .pwd-toggle { position: absolute; right: 10px; cursor: pointer; color: var(--text-light); display: flex; align-items: center; justify-content: center; transition: 0.2s; }
  .pwd-toggle:hover { color: var(--primary); }

  .guide-section { margin-bottom: 16px; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; background: #fafbfc; }
  .guide-section h4 { font-size: 14px; font-weight: 600; color: #1e293b; margin-bottom: 8px; }
  .guide-section p, .guide-section li { font-size: 12.5px; color: #475569; line-height: 1.65; }
  .guide-section ul { padding-left: 18px; }
  .guide-section pre { background: #1e293b; color: #e2e8f0; padding: 10px 12px; border-radius: 6px; overflow-x: auto; font-size: 11.5px; line-height: 1.5; margin-top: 8px; }

  @media (max-width: 600px) {
    .page-top-spacer { display: none; }
    .page-top-bar h2 { text-align: left; font-size: 17px; }
  }
`;

const ICONS = {
  up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  down: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
  edit: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  del: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>'
};

const EYE_CLOSED_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>';
const EYE_OPEN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';

function renderPageHeader(titleHtml) {
  return `
    <div class="page-top-bar">
      <div class="page-top-spacer"></div>
      <h2>${titleHtml}</h2>
      <a href="javascript:void(0)" id="btnOpenGuide" class="guide-top-btn">📖 使用方法</a>
    </div>
  `;
}

function renderNavAndFooter(activeKey) {
  const navItems = [
    { key: "projects", href: "/", label: "📦 项目部署" },
    { key: "dashboard", href: "/dashboard", label: "📋 服务器部署" },
    { key: "single", href: "/single", label: "🚀 单独部署" },
    { key: "accounts", href: "/accounts", label: "⚙️ 账户设置" },
    { key: "records", href: "/records", label: "📜 部署记录" },
    { key: "logout", href: "/logout", label: "🚪 退出登录", danger: true }
  ];
  const linksHtml = navItems.map(item => {
    const cls = [];
    if (item.key === activeKey) cls.push("active-nav");
    if (item.danger) cls.push("danger-link");
    return `<a href="${item.href}"${cls.length ? ` class="${cls.join(" ")}"` : ""}>${item.label}</a>`;
  }).join("\n        ");

  return `
      <div class="nav-links">
        ${linksHtml}
      </div>
      <div class="version-footer">
        <a href="javascript:void(0)" id="versionBtn" class="version-pill">v${CURRENT_VERSION} (检测更新中...)</a>
      </div>
  `;
}

function renderCommonModals() {
  return `
  <!-- 使用方法弹窗 -->
  <div id="guideModal" class="modal" style="z-index: 1100;">
    <div class="modal-content" style="max-width: 780px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
        <h3 style="font-size:17px; color:#1e293b;">📖 系统功能与操作方法详细指南</h3>
        <button type="button" id="btnCloseGuideTop" class="btn-icon" style="font-size:16px;">✖</button>
      </div>

      <div class="guide-section">
        <h4>一、页面导航结构（共 6 个核心入口）</h4>
        <ul>
          <li><strong>1. 📦 项目部署（默认主页 /）</strong>：以“项目”为视角进行跨服务器批量分发部署。支持按项目组或“全部项目”多选，动态调整项目 KV/ENV/子域名并同时选择已绑定与未绑定服务器。</li>
          <li><strong>2. 📋 服务器部署（/dashboard）</strong>：以“服务器组”为视角批量部署。支持查看 24 小时 Cloudflare 请求额度进度条，按项目分组、Workers、Pages 三列勾选，并支持临时部署与组级 ENV 覆盖。</li>
          <li><strong>3. 🚀 单独部署（/single）</strong>：无需预先保存服务器组或项目配置，直接填写 Account ID、API Token、项目名与参数即可单次部署 Worker 或 Pages。</li>
          <li><strong>4. ⚙️ 账户设置（/accounts）</strong>：集中管理服务器组（多 Token 切换、域名管理、CF 域名开关、额度显示开关）、全局 Worker/Pages 项目库、项目分组、缺省源码前缀以及配置备份/恢复/导入导出。</li>
          <li><strong>5. 📜 部署记录（/records）</strong>：自动记录每次部署的耗时、状态、KV/ENV 变更颜色对比（绿色为本次新增/替换，蓝色为原有保留）、绑定域名与完整日志，支持导出 XLSX 与 JSON。</li>
          <li><strong>6. 🚪 退出登录（/logout）</strong>：清除当前浏览器登录会话 Cookie。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>二、📦 “项目部署”页操作流程（主页）</h4>
        <ul>
          <li><strong>第一步：展开项目组或“全部项目”</strong>：页面列出所有包含“显示”项目的<strong>项目组</strong>，以及汇总全部启用显示项目的<strong>全部项目</strong>标签（均默认收缩，点击标题栏展开/收起）。</li>
          <li><strong>第二步：勾选要部署的项目</strong>：
            <br>• 勾选项目组前方的复选框可全选/取消组内所有项目；<strong>项目组内的项目默认已勾选</strong>。
            <br>• <strong>“全部项目”内的项目默认不勾选</strong>，按需单独勾选即可（同一项目在多处勾选会自动去重，不会重复部署）。
          </li>
          <li><strong>第三步：点击项目标签展开 3 个详情配置卡片</strong>（项目标签默认收起，点击展开/收起）：
            <br>• <strong>卡片 1（项目详情）</strong>：展示该项目的 KV 绑定、独立 ENV 变量、项目子域名、源码地址，<strong>支持直接修改</strong>（支持增删 KV/ENV 行并点击“保存项目修改”持久化到 KV，或直接用于本次部署）。
            <br>• <strong>卡片 2（已绑定服务器列表）</strong>：列出在“账户设置”中已绑定该项目的服务器组，<strong>默认已勾选</strong>。
            <br>• <strong>卡片 3（未绑定服务器列表）</strong>：列出未绑定该项目的服务器组（包含显示状态为隐藏的服务器组），<strong>默认已勾选</strong>，方便一键将项目分发到新服务器。
          </li>
          <li><strong>第四步：执行部署与监视</strong>：点击底部 <strong>🚀 一键部署所选项目</strong>，系统将依次把每个勾选项目部署到其卡片 2 和卡片 3 中勾选的服务器，下方监视窗口实时输出日志与域名汇总，并自动写入“部署记录”。</li>
        </ul>
      </div>

      <div class="guide-section">
        <h4>三、⚙️ 账户设置、域名拼接与 API 调用说明</h4>
        <ul>
          <li><strong>自定义域名自动拼接规则</strong>：在“账户设置 -> 域名设置”中将已显示的根域名勾选为“使用”（如 <code>xxx.com</code>、<code>yyy.com</code>），并在项目中填写“项目子域名”（如 <code>abc</code>），部署时会自动拼接绑定 <code>abc.xxx.com</code> 与 <code>abc.yyy.com</code>；若项目子域名留空则跳过自定义域绑定。</li>
          <li><strong>外部 API 自动化触发（POST /api/deploy）</strong>：支持携带 <code>Authorization: Bearer 您的系统访问密码</code> 发送 JSON 请求自动触发部署：</li>
        </ul>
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

      <div style="text-align:right; margin-top:12px;">
        <button type="button" id="btnCloseGuideBottom" class="btn-primary" style="padding:8px 20px;">我知道了</button>
      </div>
    </div>
  </div>

  <!-- 系统更新弹窗 -->
  <div id="updateModal" class="modal" style="z-index: 1110;">
    <div class="modal-content" style="max-width: 340px; text-align: center;">
      <h3 style="margin-bottom:15px; font-size:16px;">🔔 发现系统新版本</h3>
      <p id="updateModalText" style="font-size: 13px; color: #475569; margin-bottom: 20px; white-space: pre-wrap; line-height: 1.6;"></p>
      <div style="display:flex; gap:10px;">
        <button id="btnConfirmUpdate" class="btn-primary" style="background:#10b981; flex:1; padding:9px;">🔄 更新</button>
        <button id="btnCancelUpdate" class="btn-danger" style="background:#f1f5f9; color:#475569; flex:1; padding:9px;">忽略</button>
      </div>
    </div>
  </div>
  `;
}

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

  (function initCommonUi() {
    const guideBtn = document.getElementById('btnOpenGuide');
    const guideModal = document.getElementById('guideModal');
    if (guideBtn && guideModal) {
      guideBtn.addEventListener('click', () => guideModal.classList.add('active'));
      document.getElementById('btnCloseGuideTop')?.addEventListener('click', () => guideModal.classList.remove('active'));
      document.getElementById('btnCloseGuideBottom')?.addEventListener('click', () => guideModal.classList.remove('active'));
      guideModal.addEventListener('click', (e) => { if (e.target === guideModal) guideModal.classList.remove('active'); });
    }

    const vBtn = document.getElementById('versionBtn');
    if (vBtn) {
      let cachedAccs = [];
      let cachedWProjs = [];
      fetch('/api/accounts').then(r => r.json()).then(d => {
        if (d.success) {
          cachedAccs = d.accounts || [];
          cachedWProjs = d.workerProjects || [];
        }
      }).catch(() => {});

      fetch('https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/version.json')
        .then(res => res.json())
        .then(data => {
          if (data && data.version) {
            const latestVersion = data.version;
            if (latestVersion !== '${CURRENT_VERSION}') {
              vBtn.textContent = '✨ 发现新版 v' + latestVersion + ' (当前 v${CURRENT_VERSION})';
              vBtn.classList.add('has-update');
              vBtn.addEventListener('click', () => {
                document.getElementById('updateModalText').innerText = '当前版本: v${CURRENT_VERSION}\\n最新版本: v' + latestVersion;
                document.getElementById('updateModal').classList.add('active');
              });
            } else {
              vBtn.textContent = 'v${CURRENT_VERSION} (已最新)';
            }
          }
        }).catch(() => {
          vBtn.textContent = 'v${CURRENT_VERSION}';
        });

      document.getElementById('btnCancelUpdate')?.addEventListener('click', () => {
        document.getElementById('updateModal').classList.remove('active');
      });

      document.getElementById('btnConfirmUpdate')?.addEventListener('click', async () => {
        document.getElementById('updateModal').classList.remove('active');
        const output = document.getElementById('logOutput');
        if (output) {
          output.value = '准备自动更新系统...\\n';
          output.scrollTop = output.scrollHeight;
        }

        const domain = window.location.hostname;
        const installProj = cachedWProjs.find(w => w.name === 'install');
        let targetAcc = cachedAccs.find(a => domain.includes(a.identifier) || (a.identifier && a.identifier.includes(domain)) || (a.domain && domain.endsWith(a.domain)));
        if (!targetAcc && installProj) {
          targetAcc = cachedAccs.find(a => Array.isArray(a.attachedWorkers) && a.attachedWorkers.includes(installProj.id));
        }
        if (!targetAcc && cachedAccs.length > 0) targetAcc = cachedAccs[0];

        if (!targetAcc) {
          alert('无法定位部署账户，请先在【账户设置】中配置相关 AccountID 及 Token。');
          return;
        }

        const activeTok = (Array.isArray(targetAcc.apiTokens) && (targetAcc.apiTokens.find(t => t.active)?.value || targetAcc.apiTokens[0]?.value)) || targetAcc.token || '';
        const payload = {
          accountId: targetAcc.accountId,
          apiToken: activeTok,
          kvs: [],
          workerName: 'install',
          codeUrl: 'https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/install.js',
          cfDomain: targetAcc.cfDomain === true,
          triggerSource: '系统在线更新'
        };

        try {
          const res = await fetch('/api/deploy-worker', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
          });
          const data = await res.json();
          if (output) {
            output.value += (data.logs || []).join('\\n') + '\\n';
            if (data.success) output.value += '\\n✅ 系统自动更新成功！请稍候刷新页面即可生效。';
            output.scrollTop = output.scrollHeight;
          } else {
            alert(data.success ? '✅ 系统自动更新成功！请稍候刷新页面生效。' : ('❌ 更新失败: ' + (data.error || '')));
          }
        } catch (err) {
          if (output) output.value += '[错误] ' + err.message + '\\n';
          else alert('更新异常: ' + err.message);
        }
      });
    }
  })();
`;

// ==================== 登录页面 ====================
function getLoginPage(errorMsg = "") {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>系统安全认证</title><style>${GLOBAL_STYLE}
    body { background: #f0f2f5; align-items: center; }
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

// ==================== 主页：按项目部署页面 ====================
function getProjectDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>按项目部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .group-section { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .group-header {
      background: #fafbfc; padding: 12px 16px; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s;
    }
    .group-header:hover { background: #f1f2f6; }
    .group-header-left { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; color: #1e293b; flex-wrap: wrap; }
    .group-badge { font-size: 11px; padding: 2px 8px; border-radius: 99px; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; font-weight: 500; }
    .group-badge.all-badge { background: #eff6ff; color: #1d4ed8; border-color: #dbeafe; }

    .group-body { display: none; padding: 12px 14px; border-top: 1px solid var(--border); background: #fcfcfd; }
    .group-body.active { display: block; }

    .proj-node { border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; }
    .proj-node:last-child { margin-bottom: 0; }
    .proj-node-header {
      padding: 10px 14px; background: #fff; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s; gap: 8px;
    }
    .proj-node-header:hover { background: #f8fafc; }
    .proj-node-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; flex-wrap: wrap; }
    .proj-name-title { font-size: 13.5px; font-weight: 600; color: #1e293b; }
    .type-pill { font-size: 11px; padding: 1px 7px; border-radius: 4px; font-weight: 500; }
    .type-pill.w { background: #fff7ed; color: #c2410c; border: 1px solid #ffedd5; }
    .type-pill.p { background: #eff6ff; color: #1d4ed8; border: 1px solid #dbeafe; }
    .meta-hint { font-size: 11.5px; color: #64748b; }

    .proj-node-body { display: none; padding: 12px; border-top: 1px solid #e2e8f0; background: #f8fafc; }
    .proj-node-body.active { display: block; }

    .three-cards-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
    .detail-subcard {
      background: #fff; border: 1px solid #e2e8f0; border-radius: 8px;
      padding: 12px; display: flex; flex-direction: column; min-width: 0;
    }
    .detail-subcard-title {
      font-size: 13px; font-weight: 600; color: #1e293b;
      padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid #f1f5f9;
      display: flex; justify-content: space-between; align-items: center;
    }
    .mini-label { display: block; font-size: 11.5px; font-weight: 500; color: #475569; margin-bottom: 4px; }
    .mini-input, .mini-select {
      padding: 6px 8px !important; font-size: 12px !important; border-radius: 5px !important;
    }
    .mini-row { display: flex; gap: 4px; align-items: center; margin-bottom: 6px; }
    .mini-add-btn {
      background: #e2e8f0; color: #475569; padding: 4px 9px; font-size: 11.5px;
      border-radius: 5px; margin-top: 2px;
    }
    .mini-add-btn:hover { background: #cbd5e1; }
    .mini-save-btn {
      background: #10b981; color: #fff; padding: 6px 12px; font-size: 12px;
      border-radius: 6px; width: 100%; margin-top: 8px;
    }
    .mini-save-btn:hover { background: #059669; }

    .srv-check-list { max-height: 240px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .srv-check-item {
      display: flex; align-items: flex-start; gap: 6px; padding: 6px 8px;
      border: 1px solid #eaedf1; border-radius: 6px; background: #fafbfc;
      font-size: 12px; color: #334155; cursor: pointer; transition: 0.15s;
    }
    .srv-check-item:hover { border-color: var(--primary); background: #fff; }
    .srv-hidden-flag { font-size: 10.5px; color: #dc2626; background: #fef2f2; border: 1px solid #fecaca; padding: 1px 5px; border-radius: 4px; }
    .srv-sub-line { font-size: 11px; color: #94a3b8; margin-top: 2px; word-break: break-all; }

    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }
    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 15px; }

    @media (max-width: 860px) {
      .three-cards-grid { grid-template-columns: 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📦 按项目部署")}

      <div id="projectGroupsContainer"></div>

      <button id="btnDeployByProject" class="btn-primary deploy-btn">🚀 一键部署所选项目</button>

      <div style="margin-top: 15px;">
        <label style="display:block; font-size:13px; font-weight:500; margin-bottom:6px; color:#475569;">监视窗口 / 部署日志</label>
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="监视窗口与部署日志将在此输出..."></textarea>
      </div>

      ${renderNavAndFooter("projects")}
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    (function () {
      let allAccounts = [];
      let allWorkerProjects = [];
      let allPageProjects = [];
      let allProjectGroups = [];
      const expandedGroups = new Set();
      const autoCheckedOnExpandGroups = new Set();
      const expandedProjectNodes = new Set();

      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
      }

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

      function computeFullDomainsForProject(subdomain, account) {
        const sub = String(subdomain || '').trim().replace(/^\\.+|\\.+$/g, '').toLowerCase();
        if (!sub) return [];
        const usedDomains = getUsedDomainsForAccount(account);
        const list = [];
        usedDomains.forEach(root => {
          const full = root.startsWith(sub + '.') ? root : (sub + '.' + root);
          if (!list.includes(full)) list.push(full);
        });
        return list;
      }

      function isAccountBoundToProject(acc, type, projId) {
        if (!acc) return false;
        if (type === 'worker') return Array.isArray(acc.attachedWorkers) && acc.attachedWorkers.includes(projId);
        return Array.isArray(acc.attachedPages) && acc.attachedPages.includes(projId);
      }

      function getShownEntries() {
        const entries = [];
        allWorkerProjects.forEach(w => {
          if (w && w.show !== false) entries.push({ type: 'worker', proj: w });
        });
        allPageProjects.forEach(p => {
          if (p && p.show !== false) entries.push({ type: 'page', proj: p });
        });
        return entries;
      }

      function buildSections() {
        const shownEntries = getShownEntries();
        const shownMap = new Map();
        shownEntries.forEach(e => shownMap.set(e.type + ':' + e.proj.id, e));

        const sections = [];
        (allProjectGroups || []).forEach(grp => {
          const items = [];
          (grp.workerIds || []).forEach(id => {
            const found = shownMap.get('worker:' + id);
            if (found) items.push(found);
          });
          (grp.pageIds || []).forEach(id => {
            const found = shownMap.get('page:' + id);
            if (found) items.push(found);
          });
          if (items.length > 0) {
            sections.push({
              key: 'grp:' + grp.id,
              title: '📦 ' + (grp.name || '未命名分组'),
              isAll: false,
              defaultChecked: false,
              items
            });
          }
        });

        sections.push({
          key: 'all_projects',
          title: '🗂️ 全部项目',
          isAll: true,
          defaultChecked: false,
          items: shownEntries
        });

        return sections;
      }

      function renderServerCheckboxItem(acc, accIdx, sectionKey, type, projId, bindStatus) {
        const isHidden = acc.show === false;
        const usedDoms = getUsedDomainsForAccount(acc);
        const infoParts = [];
        if (acc.description) infoParts.push(acc.description);
        if (usedDoms.length > 0) infoParts.push('域名: ' + usedDoms.join(', '));
        infoParts.push('CF域名: ' + (acc.cfDomain === true ? '开启' : '关闭'));

        return '<label class="srv-check-item">' +
          '<input type="checkbox" class="pdep-srv-cb" ' + (bindStatus === 'bound' ? 'checked ' : '') +
            'data-section="' + escapeHtml(sectionKey) + '" ' +
            'data-type="' + type + '" ' +
            'data-proj-id="' + escapeHtml(projId) + '" ' +
            'data-bind-status="' + bindStatus + '" ' +
            'data-acc-idx="' + accIdx + '">' +
          '<div style="min-width:0; flex:1;">' +
            '<div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">' +
              '<strong style="color:#1e293b;">' + escapeHtml(acc.identifier) + '</strong>' +
              (isHidden ? '<span class="srv-hidden-flag">隐藏</span>' : '') +
            '</div>' +
            '<div class="srv-sub-line">' + escapeHtml(infoParts.join(' · ')) + '</div>' +
          '</div>' +
        '</label>';
      }

      function renderProjectNode(section, entry) {
        const { type, proj } = entry;
        const uniqueId = section.key + '__' + type + ':' + proj.id;
        const isNodeOpen = expandedProjectNodes.has(uniqueId);
        const kvList = extractProjectKvs(proj);
        const envList = Array.isArray(proj.envs) ? proj.envs.filter(e => e && e.name) : [];

        const boundAccs = [];
        const unboundAccs = [];
        allAccounts.forEach((acc, idx) => {
          if (isAccountBoundToProject(acc, type, proj.id)) {
            boundAccs.push({ acc, idx });
          } else {
            unboundAccs.push({ acc, idx });
          }
        });

        const kvRowsHtml = (kvList.length > 0 ? kvList : [{ binding: '', name: '', action: 'keep' }]).map(k =>
          '<div class="mini-row pdep-kv-row">' +
            '<input type="text" class="mini-input pdep-kv-bind" placeholder="KV变量(如KV)" value="' + escapeHtml(k.binding) + '" style="flex:2;">' +
            '<input type="text" class="mini-input pdep-kv-repo" placeholder="KV仓库名" value="' + escapeHtml(k.name) + '" style="flex:2.5;">' +
            '<select class="mini-select pdep-kv-act" style="flex:1; padding:6px 4px !important;">' +
              '<option value="keep"' + (k.action === 'keep' ? ' selected' : '') + '>保留</option>' +
              '<option value="clear"' + (k.action === 'clear' ? ' selected' : '') + '>清空</option>' +
            '</select>' +
            '<button type="button" class="btn-icon pdep-rm-row" style="color:#ef4444; padding:4px;" title="删除">✖</button>' +
          '</div>'
        ).join('');

        const envRowsHtml = envList.map(e =>
          '<div class="mini-row pdep-env-row">' +
            '<input type="text" class="mini-input pdep-env-name" placeholder="变量名" value="' + escapeHtml(e.name) + '" style="flex:2;">' +
            '<input type="text" class="mini-input pdep-env-val" placeholder="变量值" value="' + escapeHtml(e.value ?? '') + '" style="flex:2.5;">' +
            '<select class="mini-select pdep-env-act" style="flex:1; padding:6px 4px !important;">' +
              '<option value="keep"' + ((e.action || 'keep') === 'keep' ? ' selected' : '') + '>保留</option>' +
              '<option value="replace"' + (e.action === 'replace' ? ' selected' : '') + '>替换</option>' +
            '</select>' +
            '<button type="button" class="btn-icon pdep-rm-row" style="color:#ef4444; padding:4px;" title="删除">✖</button>' +
          '</div>'
        ).join('');

        const boundHtml = boundAccs.length > 0
          ? boundAccs.map(({ acc, idx }) => renderServerCheckboxItem(acc, idx, section.key, type, proj.id, 'bound')).join('')
          : '<div style="font-size:12px; color:#94a3b8; padding:8px 0; text-align:center;">暂无已绑定服务器</div>';

        const unboundHtml = unboundAccs.length > 0
          ? unboundAccs.map(({ acc, idx }) => renderServerCheckboxItem(acc, idx, section.key, type, proj.id, 'unbound')).join('')
          : '<div style="font-size:12px; color:#94a3b8; padding:8px 0; text-align:center;">暂无未绑定服务器</div>';

        return '<div class="proj-node" data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" data-unique-id="' + escapeHtml(uniqueId) + '">' +
          '<div class="proj-node-header">' +
            '<div class="proj-node-left">' +
              '<input type="checkbox" class="pdep-proj-cb" ' + (section.defaultChecked ? 'checked' : '') + ' data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '">' +
              '<span class="type-pill ' + (type === 'worker' ? 'w' : 'p') + '">' + (type === 'worker' ? 'Worker' : 'Pages') + '</span>' +
              '<span class="proj-name-title">' + escapeHtml(proj.name) + '</span>' +
              '<span class="meta-hint">已绑 ' + boundAccs.length + ' 服 · 未绑 ' + unboundAccs.length + ' 服</span>' +
            '</div>' +
            '<span class="pnode-arrow" style="color:#94a3b8; font-size:11px;">' + (isNodeOpen ? '▲' : '▼') + '</span>' +
          '</div>' +
          '<div class="proj-node-body' + (isNodeOpen ? ' active' : '') + '">' +
            '<div class="three-cards-grid">' +
              '<div class="detail-subcard">' +
                '<div class="detail-subcard-title"><span>📝 1. 项目详情</span><span style="font-size:11px; color:#94a3b8; font-weight:normal;">可修改</span></div>' +
                '<div style="margin-bottom:8px;">' +
                  '<span class="mini-label">KV 绑定设置</span>' +
                  '<div class="pdep-kv-list">' + kvRowsHtml + '</div>' +
                  '<button type="button" class="mini-add-btn pdep-add-kv">➕ 添加 KV</button>' +
                '</div>' +
                '<div style="margin-bottom:8px;">' +
                  '<span class="mini-label">环境变量 (ENV)</span>' +
                  '<div class="pdep-env-list">' + envRowsHtml + '</div>' +
                  '<button type="button" class="mini-add-btn pdep-add-env">➕ 添加 ENV</button>' +
                '</div>' +
                '<div style="margin-bottom:8px;">' +
                  '<span class="mini-label">项目子域名（可选）</span>' +
                  '<input type="text" class="mini-input pdep-subdomain" placeholder="如：abc（留空不绑定自定义域）" value="' + escapeHtml(proj.subdomain || '') + '">' +
                '</div>' +
                '<div style="margin-bottom:4px;">' +
                  '<span class="mini-label">' + (type === 'worker' ? '代码源地址' : 'ZIP 文件地址') + '</span>' +
                  '<input type="text" class="mini-input pdep-source" placeholder="留空使用默认源或缺省前缀" value="' + escapeHtml(proj.codeUrl || '') + '">' +
                '</div>' +
                '<button type="button" class="mini-save-btn pdep-save-proj-edit" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '">💾 保存项目详情修改</button>' +
              '</div>' +
              '<div class="detail-subcard">' +
                '<div class="detail-subcard-title">' +
                  '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:13px;">' +
                    '<input type="checkbox" class="pdep-card-select-all" checked data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" data-bind-status="bound"> 🟢 2. 已绑定服务器' +
                  '</label>' +
                  '<span style="font-size:11px; color:#047857;">' + boundAccs.length + '</span>' +
                '</div>' +
                '<div class="srv-check-list">' + boundHtml + '</div>' +
              '</div>' +
              '<div class="detail-subcard">' +
                '<div class="detail-subcard-title">' +
                  '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:13px;">' +
                    '<input type="checkbox" class="pdep-card-select-all" data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" data-bind-status="unbound"> ⚪ 3. 未绑定服务器' +
                  '</label>' +
                  '<span style="font-size:11px; color:#64748b;">' + unboundAccs.length + '</span>' +
                '</div>' +
                '<div class="srv-check-list">' + unboundHtml + '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';
      }

      function renderSections() {
        const container = document.getElementById('projectGroupsContainer');
        const sections = buildSections();
        if (!sections.length) {
          container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:20px 0;">暂无可部署项目，请先前往“账户设置”添加并显示项目。</p>';
          return;
        }

        container.innerHTML = sections.map(sec => {
          const isSecOpen = expandedGroups.has(sec.key);
          const badgeCls = sec.isAll ? 'group-badge all-badge' : 'group-badge';
          return '<div class="group-section" data-section="' + escapeHtml(sec.key) + '">' +
            '<div class="group-header">' +
              '<div class="group-header-left">' +
                '<input type="checkbox" class="pdep-sec-cb" ' + (sec.defaultChecked ? 'checked' : '') + ' data-section="' + escapeHtml(sec.key) + '">' +
                '<span>' + escapeHtml(sec.title) + '</span>' +
                '<span class="' + badgeCls + '">' + sec.items.length + ' 项</span>' +
              '</div>' +
              '<span class="sec-arrow" style="color:#94a3b8; font-size:12px;">' + (isSecOpen ? '▲' : '▼') + '</span>' +
            '</div>' +
            '<div class="group-body' + (isSecOpen ? ' active' : '') + '">' +
              sec.items.map(entry => renderProjectNode(sec, entry)).join('') +
            '</div>' +
          '</div>';
        }).join('');

        bindSectionEvents();
      }

      function syncSectionCheckbox(secKey) {
        const secCb = document.querySelector('.pdep-sec-cb[data-section="' + secKey + '"]');
        const projCbs = Array.from(document.querySelectorAll('.pdep-proj-cb[data-section="' + secKey + '"]'));
        if (secCb && projCbs.length > 0) {
          secCb.checked = projCbs.every(c => c.checked);
        }
      }

      function bindSectionEvents() {
        document.querySelectorAll('.group-header').forEach(h => {
          h.addEventListener('click', function (e) {
            if (e.target.tagName === 'INPUT') return;
            const secEl = this.closest('.group-section');
            const secKey = secEl.dataset.section;
            const body = secEl.querySelector('.group-body');
            const next = !body.classList.contains('active');
            if (next) {
              expandedGroups.add(secKey);
              if (secKey.startsWith('grp:') && !autoCheckedOnExpandGroups.has(secKey)) {
                autoCheckedOnExpandGroups.add(secKey);
                document.querySelectorAll('.pdep-proj-cb[data-section="' + secKey + '"]').forEach(pcb => {
                  pcb.checked = true;
                });
                syncSectionCheckbox(secKey);
              }
            } else {
              expandedGroups.delete(secKey);
            }
            body.classList.toggle('active', next);
            this.querySelector('.sec-arrow').textContent = next ? '▲' : '▼';
          });
        });

        document.querySelectorAll('.pdep-sec-cb').forEach(cb => {
          cb.addEventListener('change', function (e) {
            e.stopPropagation();
            const secKey = this.dataset.section;
            document.querySelectorAll('.pdep-proj-cb[data-section="' + secKey + '"]').forEach(pcb => {
              pcb.checked = this.checked;
            });
          });
        });

        document.querySelectorAll('.proj-node-header').forEach(h => {
          h.addEventListener('click', function (e) {
            if (e.target.tagName === 'INPUT') return;
            const nodeEl = this.closest('.proj-node');
            const uid = nodeEl.dataset.uniqueId;
            const body = nodeEl.querySelector('.proj-node-body');
            const next = !body.classList.contains('active');
            if (next) expandedProjectNodes.add(uid); else expandedProjectNodes.delete(uid);
            body.classList.toggle('active', next);
            this.querySelector('.pnode-arrow').textContent = next ? '▲' : '▼';
          });
        });

        document.querySelectorAll('.pdep-proj-cb').forEach(cb => {
          cb.addEventListener('change', function (e) {
            e.stopPropagation();
            syncSectionCheckbox(this.dataset.section);
          });
        });

        document.querySelectorAll('.pdep-card-select-all').forEach(cb => {
          cb.addEventListener('change', function () {
            const nodeEl = this.closest('.proj-node');
            const status = this.dataset.bindStatus;
            nodeEl.querySelectorAll('.pdep-srv-cb[data-bind-status="' + status + '"]').forEach(scb => {
              scb.checked = this.checked;
            });
          });
        });

        document.querySelectorAll('.pdep-srv-cb').forEach(scb => {
          scb.addEventListener('change', function () {
            const nodeEl = this.closest('.proj-node');
            const status = this.dataset.bindStatus;
            const allInCard = Array.from(nodeEl.querySelectorAll('.pdep-srv-cb[data-bind-status="' + status + '"]'));
            const cardAllCb = nodeEl.querySelector('.pdep-card-select-all[data-bind-status="' + status + '"]');
            if (cardAllCb && allInCard.length > 0) {
              cardAllCb.checked = allInCard.every(c => c.checked);
            }
          });
        });

        document.querySelectorAll('.pdep-add-kv').forEach(btn => {
          btn.addEventListener('click', function () {
            const list = this.closest('.detail-subcard').querySelector('.pdep-kv-list');
            const row = document.createElement('div');
            row.className = 'mini-row pdep-kv-row';
            row.innerHTML =
              '<input type="text" class="mini-input pdep-kv-bind" placeholder="KV变量(如KV)" style="flex:2;">' +
              '<input type="text" class="mini-input pdep-kv-repo" placeholder="KV仓库名" style="flex:2.5;">' +
              '<select class="mini-select pdep-kv-act" style="flex:1; padding:6px 4px !important;"><option value="keep">保留</option><option value="clear">清空</option></select>' +
              '<button type="button" class="btn-icon pdep-rm-row" style="color:#ef4444; padding:4px;" title="删除">✖</button>';
            row.querySelector('.pdep-rm-row').addEventListener('click', () => row.remove());
            list.appendChild(row);
          });
        });

        document.querySelectorAll('.pdep-add-env').forEach(btn => {
          btn.addEventListener('click', function () {
            const list = this.closest('.detail-subcard').querySelector('.pdep-env-list');
            const row = document.createElement('div');
            row.className = 'mini-row pdep-env-row';
            row.innerHTML =
              '<input type="text" class="mini-input pdep-env-name" placeholder="变量名" style="flex:2;">' +
              '<input type="text" class="mini-input pdep-env-val" placeholder="变量值" style="flex:2.5;">' +
              '<select class="mini-select pdep-env-act" style="flex:1; padding:6px 4px !important;"><option value="keep">保留</option><option value="replace">替换</option></select>' +
              '<button type="button" class="btn-icon pdep-rm-row" style="color:#ef4444; padding:4px;" title="删除">✖</button>';
            row.querySelector('.pdep-rm-row').addEventListener('click', () => row.remove());
            list.appendChild(row);
          });
        });

        document.querySelectorAll('.pdep-rm-row').forEach(btn => {
          btn.addEventListener('click', function () {
            this.closest('.mini-row').remove();
          });
        });

        document.querySelectorAll('.pdep-save-proj-edit').forEach(btn => {
          btn.addEventListener('click', async function () {
            const type = this.dataset.type;
            const projId = this.dataset.projId;
            const nodeEl = this.closest('.proj-node');
            const edited = readEditedProjectFromNode(nodeEl, type, projId);
            if (!edited) return;

            const targetArr = type === 'worker' ? allWorkerProjects : allPageProjects;
            const idx = targetArr.findIndex(x => x.id === projId);
            if (idx < 0) return;

            targetArr[idx] = {
              ...targetArr[idx],
              kvs: edited.kvs,
              kvBinding: edited.kvBinding,
              kvName: edited.kvName,
              kvAction: edited.kvAction,
              envs: edited.envs,
              subdomain: edited.subdomain,
              codeUrl: edited.codeUrl
            };

            const res = await fetch('/api/projects', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                workerProjects: allWorkerProjects,
                pageProjects: allPageProjects,
                projectGroups: allProjectGroups
              })
            });
            const data = await res.json();
            if (data.success) {
              alert('✅ 项目详情已保存！');
            } else {
              alert('❌ 保存失败: ' + (data.error || '未知错误'));
            }
          });
        });
      }

      function readEditedProjectFromNode(nodeEl, type, projId) {
        const targetArr = type === 'worker' ? allWorkerProjects : allPageProjects;
        const baseProj = targetArr.find(x => x.id === projId);
        if (!baseProj) return null;

        const kvs = Array.from(nodeEl.querySelectorAll('.pdep-kv-row')).map(row => ({
          binding: row.querySelector('.pdep-kv-bind').value.trim(),
          name: row.querySelector('.pdep-kv-repo').value.trim(),
          action: row.querySelector('.pdep-kv-act').value
        })).filter(k => k.name || k.binding);

        const envs = Array.from(nodeEl.querySelectorAll('.pdep-env-row')).map(row => ({
          name: row.querySelector('.pdep-env-name').value.trim(),
          value: row.querySelector('.pdep-env-val').value.trim(),
          action: row.querySelector('.pdep-env-act').value
        })).filter(e => e.name);

        const subdomain = nodeEl.querySelector('.pdep-subdomain').value.trim();
        const codeUrl = nodeEl.querySelector('.pdep-source').value.trim();
        const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

        return {
          ...baseProj,
          kvs,
          kvBinding: firstKv.binding,
          kvName: firstKv.name,
          kvAction: firstKv.action,
          envs,
          subdomain,
          codeUrl
        };
      }

      document.getElementById('btnDeployByProject').addEventListener('click', async function () {
        const btn = this;
        const output = document.getElementById('logOutput');
        const cfBox = document.getElementById('cfMonitorBox');

        const checkedProjCbs = Array.from(document.querySelectorAll('.pdep-proj-cb:checked'));
        if (checkedProjCbs.length === 0) return alert('请先勾选需要部署的项目');

        const tasks = [];
        const seenProj = new Set();

        for (const pcb of checkedProjCbs) {
          const type = pcb.dataset.type;
          const projId = pcb.dataset.projId;
          const dedupProjKey = type + ':' + projId;
          if (seenProj.has(dedupProjKey)) continue;
          seenProj.add(dedupProjKey);

          const nodeEl = pcb.closest('.proj-node');
          const editedProj = readEditedProjectFromNode(nodeEl, type, projId);
          if (!editedProj) continue;

          const checkedSrvCbs = Array.from(nodeEl.querySelectorAll('.pdep-srv-cb:checked'));
          const seenAcc = new Set();
          checkedSrvCbs.forEach(scb => {
            const accIdx = parseInt(scb.dataset.accIdx);
            const acc = allAccounts[accIdx];
            if (!acc || seenAcc.has(accIdx)) return;
            seenAcc.add(accIdx);
            tasks.push({ type, proj: editedProj, account: acc });
          });
        }

        if (tasks.length === 0) return alert('已选项目下未勾选任何目标服务器');

        btn.disabled = true;
        output.value = '开始按项目批量部署（共 ' + tasks.length + ' 项任务）...\\n';
        cfBox.innerHTML = '';
        cfBox.classList.remove('active');
        const summaryItems = [];

        for (let i = 0; i < tasks.length; i++) {
          const t = tasks[i];
          output.value += '\\n[' + (i + 1) + '/' + tasks.length + '] 项目 [' + t.proj.name + '] -> 服务器 [' + t.account.identifier + ']\\n';
          output.scrollTop = output.scrollHeight;

          try {
            const kvs = extractProjectKvs(t.proj);
            const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };
            const fullDomains = computeFullDomainsForProject(t.proj.subdomain, t.account);
            const accCfEnabled = t.account.cfDomain === true;
            const activeToken = getActiveTokenForAccount(t.account);

            const payload = {
              type: t.type,
              id: t.account.accountId,
              token: activeToken,
              kvBinding: firstKv.binding,
              kv: firstKv.name,
              kvAction: firstKv.action,
              kvs,
              name: t.proj.name,
              source: t.proj.codeUrl || 'default',
              envs: t.proj.envs || [],
              customDomain: fullDomains,
              subdomain: t.proj.subdomain || '',
              cfDomain: accCfEnabled,
              serverLabel: t.account.identifier + (t.account.description ? ' - ' + t.account.description : '') + ' (' + t.account.accountId + ')',
              triggerSource: '按项目部署'
            };

            const res = await fetch('/api/deploy', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            const data = await res.json();
            output.value += (data.logs || []).join('\\n') + '\\n';

            if (data.success) {
              const parts = [];
              if (t.type === 'worker' && accCfEnabled && data.cfDomain) parts.push('CF域名: ' + data.cfDomain);
              if (Array.isArray(data.customDomains) && data.customDomains.length > 0) parts.push('自定义域名: ' + data.customDomains.join(', '));
              if (parts.length > 0) {
                summaryItems.push('[' + t.proj.name + ' @ ' + t.account.identifier + '] -> ' + parts.join(' | '));
              }
            }
          } catch (err) {
            output.value += '[错误] ' + err.message + '\\n';
          }
          output.scrollTop = output.scrollHeight;
        }

        if (summaryItems.length > 0) {
          cfBox.innerHTML = '<b>🌐 域名状态汇总：</b><br>' + summaryItems.map(escapeHtml).join('<br>');
          cfBox.classList.add('active');
        }

        output.value += '\\n========== 按项目部署结束 ==========\\n';
        output.scrollTop = output.scrollHeight;
        btn.disabled = false;
      });

      async function initProjectDeploy() {
        const res = await fetch('/api/accounts');
        const data = await res.json();
        if (data.success) {
          allAccounts = data.accounts || [];
          allWorkerProjects = data.workerProjects || [];
          allPageProjects = data.pageProjects || [];
          allProjectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
          renderSections();
        }
      }

      initProjectDeploy();
    })();
  </script>
</body></html>`;
}

// ==================== 服务器部署页面（原“常用部署”） ====================
function getDashboardPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>服务器部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .account-header:hover { background: #f1f2f6; }
    .account-name { font-size: 14px; font-weight: 600; color: #1e293b; }
    .account-desc-tag { font-size: 11px; color: #475569; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-domain-tag { font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: normal; }
    .account-cf-tag { font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 500; }
    .account-cf-tag.on { color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; }
    .account-cf-tag.off { color: #64748b; background: #f1f5f9; }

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

    .cf-usage-box { display: inline-flex; align-items: center; gap: 6px; vertical-align: middle; margin-left: 8px; }
    .cf-usage-inner { display: inline-flex; flex-direction: column; min-width: 148px; }
    .cf-usage-bar { width: 100%; height: 8px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 999px; overflow: hidden; display: flex; }
    .cf-usage-worker { height: 100%; background: #10b981; transition: width 0.3s ease; }
    .cf-usage-pages { height: 100%; background: #3b82f6; transition: width 0.3s ease; }
    .cf-usage-text { font-size: 10.5px; color: #475569; line-height: 1.3; margin-top: 2px; font-variant-numeric: tabular-nums; white-space: nowrap; }

    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 15px; }
    @media (max-width: 780px) {
      .project-columns { grid-template-columns: 1fr; gap: 8px; }
      .temp-deploy-block { grid-template-columns: 1fr 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📋 服务器部署清单")}
      <div id="accountList"></div>
      <button id="btnDeploySelected" class="btn-primary deploy-btn">一键部署所选项目</button>
      <div style="margin-top: 15px;">
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="监视窗口与日志将在此输出..."></textarea>
      </div>
      ${renderNavAndFooter("dashboard")}
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    let allAccounts = [];
    let allWorkerProjects = [];
    let allPageProjects = [];
    let allProjectGroups = [];

    function formatQuotaNumber(num) {
      const n = Math.max(0, Math.floor(Number(num) || 0));
      return String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');
    }

    async function loadCfUsagesForAccounts() {
      for (let accIndex = 0; accIndex < allAccounts.length; accIndex++) {
        const account = allAccounts[accIndex];
        if (account.show === false || account.showCfUsage !== true) continue;

        const box = document.querySelector('.cf-usage-box[data-usage-acc="' + accIndex + '"]');
        if (!box) continue;
        const workerEl = box.querySelector('.cf-usage-worker');
        const pagesEl = box.querySelector('.cf-usage-pages');
        const textEl = box.querySelector('.cf-usage-text');

        try {
          const qs = 'identifier=' + encodeURIComponent(account.identifier || '') +
                     '&accountId=' + encodeURIComponent(account.accountId || '');
          const res = await fetch('/api/usage?' + qs);
          const data = await res.json();
          if (!data.success || !data.usage) {
            if (textEl) textEl.textContent = '0/100,000(0.00%)';
            continue;
          }

          const u = data.usage;
          const limit = Number(u.limit) || 100000;
          const wCount = Number(u.workerCount) || 0;
          const pCount = Number(u.pagesCount) || 0;
          const totalCount = Number(u.totalCount) || (wCount + pCount);

          const wPct = Math.min(100, Math.max(0, (wCount / limit) * 100));
          const pPct = Math.min(100 - wPct, Math.max(0, (pCount / limit) * 100));
          const totalPct = Math.min(100, (totalCount / limit) * 100).toFixed(2);

          if (workerEl) workerEl.style.width = wPct.toFixed(2) + '%';
          if (pagesEl) pagesEl.style.width = pPct.toFixed(2) + '%';
          if (textEl) {
            textEl.textContent = formatQuotaNumber(totalCount) + '/' + formatQuotaNumber(limit) + '(' + totalPct + '%)';
            textEl.title = 'Worker: ' + formatQuotaNumber(wCount) + ' | Pages: ' + formatQuotaNumber(pCount) + ' | 总额度: ' + formatQuotaNumber(limit);
          }
        } catch {
          if (textEl) textEl.textContent = '0/100,000(0.00%)';
        }
      }
    }

    async function loadAccounts() {
      const res = await fetch('/api/accounts');
      const data = await res.json();
      if (data.success) {
        allAccounts = data.accounts || [];
        allWorkerProjects = data.workerProjects || [];
        allPageProjects = data.pageProjects || [];
        allProjectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
        renderAccounts();
        loadCfUsagesForAccounts();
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
        const domainBadge = usedDomains.length > 0 ? '<span class="account-domain-tag">' + escapeHtml(usedDomains.join(', ')) + '</span>' : '';
        const cfBadge = account.cfDomain === true
          ? '<span class="account-cf-tag on">CF域名: 开启(Prod开/Prev关)</span>'
          : '<span class="account-cf-tag off">CF域名: 关闭</span>';

        const usageHtml = account.showCfUsage === true
          ? '<span class="cf-usage-box" data-usage-acc="' + accIndex + '">' +
              '<span class="cf-usage-inner">' +
                '<span class="cf-usage-bar" title="绿: Worker用量 | 蓝: Pages用量 | 白: 剩余用量">' +
                  '<span class="cf-usage-worker" style="width:0%;"></span>' +
                  '<span class="cf-usage-pages" style="width:0%;"></span>' +
                '</span>' +
                '<span class="cf-usage-text">加载用量中...</span>' +
              '</span>' +
            '</span>'
          : '';

        const accDiv = document.createElement('div');
        accDiv.className = 'account-item';
        accDiv.innerHTML =
          '<div class="account-header" data-acc-index="' + accIndex + '">' +
            '<div style="display:flex; align-items:center; flex-wrap:wrap; gap:4px;"><input type="checkbox" class="account-checkbox" data-acc-index="' + accIndex + '"><span class="account-name">' + escapeHtml(account.identifier) + '</span>' + domainBadge + cfBadge + usageHtml + '</div>' +
            '<span class="arrow" style="color:#94a3b8; font-size:12px;">▼</span>' +
          '</div>' +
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

      document.querySelectorAll('.account-header').forEach(h => h.addEventListener('click', function (e) {
        if (e.target.closest('.cf-usage-box')) return;
        if (e.target.tagName === 'INPUT') return;
        const list = this.nextElementSibling;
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
            triggerSource: '服务器部署'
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

// ==================== 单独部署页面 ====================
function getSingleDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>单独部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .form-group { margin-bottom: 18px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; color: #475569; }
    select { cursor: pointer; }
    .kv-action-group { display: flex; gap: 15px; margin-top: 8px; font-size: 13px; color: #475569; }
    .kv-action-group label { display: flex; align-items: center; margin: 0; font-weight: normal; cursor: pointer; }
    .btn-row { display: flex; gap: 12px; margin-bottom: 20px; }
    .btn-row button { flex: 1; padding: 12px; font-size: 14px; }
    .btn-worker { background: var(--primary); color: #fff; }
    .btn-worker:hover { background: var(--primary-hover); transform: translateY(-1px); }
    .btn-pages { background: #3b82f6; color: #fff; }
    .btn-pages:hover { background: #2563eb; transform: translateY(-1px); }
    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("🚀 单独部署 Worker / Pages")}

      <div class="form-group">
        <label>Account ID</label>
        <input type="text" id="accountId" placeholder="32 位 Cloudflare Account ID">
      </div>
      <div class="form-group">
        <label>API Token</label>
        <div class="pwd-wrap">
          <input type="password" id="apiToken" placeholder="Cloudflare API Token">
          <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
        </div>
      </div>

      <div class="form-group">
        <label>项目名称</label>
        <input type="text" id="projectName" placeholder="Worker 或 Pages 项目名称">
      </div>
      <div class="form-group">
        <label>KV 绑定名称（可选）</label>
        <input type="text" id="kvBinding" placeholder="如：KV，留空则默认 KV 或沿用原有绑定">
      </div>
      <div class="form-group">
        <label>KV 命名空间仓库（可选）</label>
        <input type="text" id="kvName" placeholder="如：MY_KV，留空则不新建/修改 KV">
        <div class="kv-action-group" id="kvActionGroup" style="display: none;">
          <label><input type="radio" name="kvAction" value="keep" checked> 保留原有数据</label>
          <label><input type="radio" name="kvAction" value="clear"> 清空并重建</label>
        </div>
      </div>

      <div class="form-group">
        <label>代码 / ZIP 地址（可选）</label>
        <input type="text" id="sourceUrl" placeholder="留空或填 default 使用默认源">
      </div>
      <div class="form-group">
        <label class="temp-cb-wrap" style="cursor:pointer;"><input type="checkbox" id="singleCfDomain"> 开启 workers.dev 域名（仅 Worker 生效，Production 开启 / Preview 关闭）</label>
      </div>
      <div class="form-group">
        <label>自定义域名（可选，多个用逗号或空格分隔）</label>
        <input type="text" id="singleCustomDomain" placeholder="如：sub.example.com，留空则不绑定">
      </div>

      <div class="btn-row">
        <button id="btnWorker" class="btn-worker">部署 Worker</button>
        <button id="btnPages" class="btn-pages">部署 Pages</button>
      </div>

      <div id="cfMonitorBox" class="cf-monitor-box"></div>
      <textarea id="logOutput" readonly placeholder="部署日志将在此输出..."></textarea>

      ${renderNavAndFooter("single")}
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    const kvNameInput = document.getElementById('kvName');
    const kvActionGroup = document.getElementById('kvActionGroup');
    kvNameInput.addEventListener('input', () => {
      kvActionGroup.style.display = kvNameInput.value.trim() ? 'flex' : 'none';
    });

    function getSelectedKvAction() {
      const checked = document.querySelector('input[name="kvAction"]:checked');
      return checked ? checked.value : 'keep';
    }

    function parseDomainList(val) {
      return String(val || '').split(/[\\s,;，；]+/).map(s => s.trim()).filter(Boolean);
    }

    async function runDeploy(type) {
      const output = document.getElementById('logOutput');
      const cfBox = document.getElementById('cfMonitorBox');
      const btnW = document.getElementById('btnWorker');
      const btnP = document.getElementById('btnPages');

      const accountId = document.getElementById('accountId').value.trim();
      const apiToken = document.getElementById('apiToken').value.trim();
      const projectName = document.getElementById('projectName').value.trim();
      const kvBinding = document.getElementById('kvBinding').value.trim();
      const kvName = document.getElementById('kvName').value.trim();
      const sourceUrl = document.getElementById('sourceUrl').value.trim() || 'default';
      const cfDomain = document.getElementById('singleCfDomain').checked;
      const customDomain = parseDomainList(document.getElementById('singleCustomDomain').value);

      if (!accountId || !apiToken || !projectName) {
        alert('请填写 Account ID、API Token 和项目名称');
        return;
      }

      btnW.disabled = true; btnP.disabled = true;
      output.value = '正在执行 ' + type.toUpperCase() + ' 单独部署...\\n';
      cfBox.innerHTML = ''; cfBox.classList.remove('active');

      const endpoint = type === 'worker' ? '/api/deploy-worker' : '/api/deploy-pages';
      const payload = type === 'worker'
        ? {
            accountId, apiToken, kvBinding, kvName, workerName: projectName,
            codeUrl: sourceUrl, kvAction: getSelectedKvAction(),
            kvs: (kvName || kvBinding) ? [{ binding: kvBinding, name: kvName, action: getSelectedKvAction() }] : [],
            cfDomain, customDomain, triggerSource: '单独部署'
          }
        : {
            accountId, apiToken, kvBinding, kvName, projectName,
            zipUrl: sourceUrl, kvAction: getSelectedKvAction(),
            kvs: (kvName || kvBinding) ? [{ binding: kvBinding, name: kvName, action: getSelectedKvAction() }] : [],
            customDomain, triggerSource: '单独部署'
          };

      try {
        const res = await fetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
        });
        const data = await res.json();
        output.value += (data.logs || []).join('\\n') + '\\n';

        const domParts = [];
        if (type === 'worker' && cfDomain && data.cfDomain) domParts.push('CF域名: ' + data.cfDomain);
        if (Array.isArray(data.customDomains) && data.customDomains.length > 0) domParts.push('自定义域名: ' + data.customDomains.join(', '));
        if (domParts.length > 0) {
          cfBox.innerHTML = '<b>🌐 域名状态：</b>' + domParts.join(' | ');
          cfBox.classList.add('active');
        }
      } catch (e) {
        output.value += '[错误] ' + e.message + '\\n';
      } finally {
        output.scrollTop = output.scrollHeight;
        btnW.disabled = false; btnP.disabled = false;
      }
    }

    document.getElementById('btnWorker').addEventListener('click', () => runDeploy('worker'));
    document.getElementById('btnPages').addEventListener('click', () => runDeploy('pages'));
  </script>
</body></html>`;
}

// ==================== 账户与项目模板设置页面 ====================
// ==================== 账户与项目模板设置页面 ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>账户与项目设置 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .acc-panel { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .acc-panel-header {
      background: #fafbfc; padding: 12px 16px; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      user-select: none; transition: 0.2s; gap: 8px;
    }
    .acc-panel-header:hover { background: #f1f2f6; }
    .acc-panel-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; color: #1e293b; flex-wrap: wrap; }
    .acc-panel-count { font-size: 11px; padding: 2px 8px; border-radius: 99px; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; font-weight: 500; }
    .acc-panel-arrow { color: #94a3b8; font-size: 12px; }

    .acc-panel-body { display: none; padding: 14px 16px; border-top: 1px solid var(--border); background: #fcfcfd; }
    .acc-panel-body.active { display: block; }

    .form-group { margin-bottom: 12px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

    .table-wrap { width: 100%; overflow-x: auto; border-radius: 8px; border: 1px solid var(--border); background: #fff; }
    table { width: 100%; border-collapse: collapse; min-width: 680px; }
    th, td { padding: 10px 12px; border-bottom: 1px solid var(--border); text-align: left; font-size: 13px; vertical-align: middle; }
    th { background: #f8fafc; font-weight: 600; color: #475569; white-space: nowrap; }
    tr:last-child td { border-bottom: none; }
    tr:hover { background: #fafbfc; }

    .modal-footer { display: flex; gap: 10px; justify-content: flex-end; margin-top: 20px; }
    .modal-footer button { padding: 10px 18px; font-size: 14px; }

    .env-list { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; }
    .env-item { display: flex; gap: 8px; align-items: center; background: #f8fafc; padding: 8px; border-radius: 6px; border: 1px solid var(--border); flex-wrap: wrap; }
    .env-item input, .env-item select { flex: 1; min-width: 110px; padding: 8px; font-size: 12px; }
    .remove-env { color: #e74c3c; cursor: pointer; font-size: 16px; padding: 0 4px; user-select: none; }
    .add-env-btn { background: #e2e8f0; color: #475569; padding: 6px 12px; font-size: 12px; border-radius: 6px; border: none; cursor: pointer; margin-top: 5px; }
    .add-env-btn:hover { background: #cbd5e1; }

    .badge { display: inline-block; padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 500; white-space: nowrap; }
    .badge-show { background: #dcfce7; color: #166534; }
    .badge-hide { background: #fee2e2; color: #991b1b; }
    .badge-on { background: #e0f2fe; color: #0369a1; }
    .badge-off { background: #f1f5f9; color: #64748b; }

    .checkbox-group { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 8px; background: #fff; border: 1px solid var(--border); border-radius: 8px; padding: 10px; max-height: 165px; overflow-y: auto; }
    .checkbox-label { display: flex; align-items: center; font-size: 12.5px; color: #334155; cursor: pointer; padding: 4px 6px; border-radius: 5px; background: #f8fafc; margin: 0; font-weight: normal; }
    .checkbox-label:hover { background: #f1f5f9; }
    .checkbox-label input { margin-right: 6px; }

    .prefix-manage-box { background: #fff; border: 1px solid var(--border); border-radius: 8px; padding: 12px; margin-bottom: 12px; }
    .prefix-item-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 10px; border: 1px solid #f1f5f9; border-radius: 6px; background: #fafbfc; margin-bottom: 6px; font-size: 12.5px; }
    .prefix-item-row:last-child { margin-bottom: 0; }
    .prefix-default-badge { background: #dcfce7; color: #166534; border: 1px solid #bbf7d0; font-size: 11px; padding: 1px 6px; border-radius: 4px; margin-left: 6px; }
    .btn-mini { padding: 4px 8px; font-size: 11.5px; border-radius: 5px; }

    .acc-tabs { display: flex; gap: 6px; flex-wrap: wrap; border-bottom: 1px solid var(--border); padding-bottom: 10px; margin-bottom: 14px; }
    .acc-tab-btn { padding: 6px 12px; font-size: 12.5px; border-radius: 6px; background: #f1f5f9; color: #475569; }
    .acc-tab-btn.active { background: var(--primary); color: #fff; }
    .acc-tab-panel { display: none; }
    .acc-tab-panel.active { display: block; }

    @media (max-width: 600px) {
      .form-row { grid-template-columns: 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("⚙️ 账户与全局项目设置")}

      <!-- 全局系统配置（折叠面板） -->
      <div class="acc-panel">
        <div class="acc-panel-header" data-collapse="true">
          <div class="acc-panel-title">
            <span>🌐 全局系统配置（源码源前缀）</span>
            <span class="acc-panel-count" id="prefixCountBadge">0 项</span>
          </div>
          <span class="acc-panel-arrow">▼</span>
        </div>
        <div class="acc-panel-body">
          <div class="prefix-manage-box">
            <div style="font-size:12px; font-weight:600; color:#475569; margin-bottom:8px;">已保存的源码前缀列表（勾选单选设为缺省前缀，末尾自动补 /）：</div>
            <div id="prefixListContainer"></div>
            <div style="display:flex; gap:8px; margin-top:10px;">
              <input type="text" id="newPrefixInput" placeholder="输入新的源前缀，如：https://ghproxy.com/https://raw.githubusercontent.com/..." style="flex:1; padding:8px 10px; font-size:12.5px;">
              <button type="button" id="btnAddPrefix" class="btn-primary" style="padding:8px 14px; font-size:12.5px;">➕ 添加前缀</button>
            </div>
          </div>
          <div style="display:flex; gap:10px; align-items:center;">
            <input type="text" id="globalPrefix" placeholder="当前缺省前缀（可直接编辑或由上方单选自动填入）" style="flex:1;">
            <button id="btnSaveConfig" class="btn-primary" style="padding:10px 18px;">保存配置</button>
          </div>
        </div>
      </div>

      <!-- 服务器组管理（折叠面板） -->
      <div class="acc-panel">
        <div class="acc-panel-header" data-collapse="true">
          <div class="acc-panel-title">
            <span>🔑 服务器组管理（Cloudflare 账户）</span>
            <span class="acc-panel-count" id="accountCountBadge">0 组</span>
          </div>
          <span class="acc-panel-arrow">▼</span>
        </div>
        <div class="acc-panel-body">
          <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
            <button id="btnAddAccount" class="btn-primary" style="padding:8px 14px; font-size:13px;">➕ 添加服务器组</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th width="50">排序</th>
                  <th>标识名称</th>
                  <th>说明</th>
                  <th>Account ID</th>
                  <th>域名</th>
                  <th>项目数</th>
                  <th>CF域名</th>
                  <th>显示状态</th>
                  <th width="110">操作</th>
                </tr>
              </thead>
              <tbody id="accountTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 全局项目分组管理（折叠面板） -->
      <div class="acc-panel">
        <div class="acc-panel-header" data-collapse="true">
          <div class="acc-panel-title">
            <span>🗂️ 项目分组管理</span>
            <span class="acc-panel-count" id="groupCountBadge">0 组</span>
          </div>
          <span class="acc-panel-arrow">▼</span>
        </div>
        <div class="acc-panel-body">
          <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
            <button id="btnAddProjectGroup" class="btn-primary" style="padding:8px 14px; font-size:13px;">➕ 添加项目分组</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>分组名称</th>
                  <th>包含 Workers</th>
                  <th>包含 Pages</th>
                  <th width="110">操作</th>
                </tr>
              </thead>
              <tbody id="projectGroupTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 全局 Worker 项目库（折叠面板） -->
      <div class="acc-panel">
        <div class="acc-panel-header" data-collapse="true">
          <div class="acc-panel-title">
            <span>🚀 全局 Worker 项目库</span>
            <span class="acc-panel-count" id="workerCountBadge">0 项</span>
          </div>
          <span class="acc-panel-arrow">▼</span>
        </div>
        <div class="acc-panel-body">
          <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
            <button id="btnAddWorkerProj" class="btn-primary" style="padding:8px 14px; font-size:13px;">➕ 添加 Worker 项目</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>项目名称</th>
                  <th>KV 绑定与仓库</th>
                  <th>子域名</th>
                  <th>源地址</th>
                  <th>显示状态</th>
                  <th width="110">操作</th>
                </tr>
              </thead>
              <tbody id="workerProjTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 全局 Pages 项目库（折叠面板） -->
      <div class="acc-panel">
        <div class="acc-panel-header" data-collapse="true">
          <div class="acc-panel-title">
            <span>📄 全局 Pages 项目库</span>
            <span class="acc-panel-count" id="pageCountBadge">0 项</span>
          </div>
          <span class="acc-panel-arrow">▼</span>
        </div>
        <div class="acc-panel-body">
          <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
            <button id="btnAddPageProj" class="btn-primary" style="padding:8px 14px; font-size:13px;">➕ 添加 Pages 项目</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>项目名称</th>
                  <th>KV 绑定与仓库</th>
                  <th>子域名</th>
                  <th>ZIP 地址</th>
                  <th>显示状态</th>
                  <th width="110">操作</th>
                </tr>
              </thead>
              <tbody id="pageProjTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- 数据备份与恢复管理（折叠面板） -->
      <div class="acc-panel">
        <div class="acc-panel-header" data-collapse="true">
          <div class="acc-panel-title">
            <span>💾 数据备份与恢复管理</span>
          </div>
          <span class="acc-panel-arrow">▼</span>
        </div>
        <div class="acc-panel-body">
          <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom: 12px;">
            <button id="btnCreateBackup" class="btn-primary" style="padding:10px 16px;">立即备份到 KV</button>
            <button id="btnExportAll" class="btn-primary" style="background:#3b82f6; padding:10px 16px;">导出全量 JSON</button>
            <button id="btnImportTrigger" class="btn-primary" style="background:#10b981; padding:10px 16px;">导入 JSON 数据</button>
            <input type="file" id="importFile" accept=".json" style="display:none;">
          </div>
          <div style="display:flex; gap:10px; align-items:center;">
            <select id="backupSelect" style="flex:1; padding:10px; font-size:13px;">
              <option value="">-- 选择历史快照 --</option>
            </select>
            <button id="btnRestoreBackup" class="btn-danger" style="padding:10px 16px;">恢复所选快照</button>
          </div>
        </div>
      </div>

      ${renderNavAndFooter("accounts")}
    </div>
  </div>

  <!-- 模态框：服务器组编辑/添加 -->
  <div id="accountModal" class="modal">
    <div class="modal-content">
      <h3 id="accModalTitle" style="margin-bottom:14px;">服务器组配置</h3>
      <input type="hidden" id="accOriginalId">

      <div class="acc-tabs">
        <button type="button" class="acc-tab-btn active" data-tab="basic">基本与凭证</button>
        <button type="button" class="acc-tab-btn" data-tab="tokens">API Tokens</button>
        <button type="button" class="acc-tab-btn" data-tab="domains">域名设置</button>
        <button type="button" class="acc-tab-btn" data-tab="projects">关联项目</button>
        <button type="button" class="acc-tab-btn" data-tab="envs">组级 ENV</button>
      </div>

      <div id="tab-basic" class="acc-tab-panel active">
        <div class="form-row">
          <div class="form-group">
            <label>组标识名称 *</label>
            <input type="text" id="accIdentifier" placeholder="如：主号1">
          </div>
          <div class="form-group">
            <label>Account ID *</label>
            <input type="text" id="accId" placeholder="32 位 Account ID">
          </div>
        </div>
        <div class="form-group">
          <label>说明（可选）</label>
          <input type="text" id="accDescription" placeholder="如：主力节点 / 备用账号说明">
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>CF 账号（可选）</label>
            <input type="text" id="accCfAccount" placeholder="Cloudflare 登录邮箱或账号">
          </div>
          <div class="form-group">
            <label>CF 密码（可选）</label>
            <div class="pwd-wrap">
              <input type="password" id="accCfPassword" placeholder="Cloudflare 密码">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>邮箱密码（可选）</label>
            <div class="pwd-wrap">
              <input type="password" id="accEmailPassword" placeholder="对应邮箱密码">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
          <div class="form-group">
            <label>API Key（可选）</label>
            <div class="pwd-wrap">
              <input type="password" id="accApiKey" placeholder="Global API Key">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
        </div>
        <div class="form-row" style="margin-top:8px;">
          <div class="form-group">
            <label style="display:flex; align-items:center; cursor:pointer; font-weight:normal;">
              <input type="checkbox" id="accShow" checked> 启用显示该服务器组
            </label>
          </div>
          <div class="form-group">
            <label style="display:flex; align-items:center; cursor:pointer; font-weight:normal;">
              <input type="checkbox" id="accCfDomain"> 开启 workers.dev 域名
            </label>
          </div>
        </div>
        <div class="form-group">
          <label style="display:flex; align-items:center; cursor:pointer; font-weight:normal;">
            <input type="checkbox" id="accShowCfUsage"> 显示 CF 额度用量进度条（24小时 Workers + Pages 请求数 / 100,000）
          </label>
        </div>
      </div>

      <div id="tab-tokens" class="acc-tab-panel">
        <label>API Tokens 管理（勾选单选确定当前部署与用量查询使用的 Token）</label>
        <div id="accTokenList" class="env-list"></div>
        <button type="button" id="btnAddAccToken" class="add-env-btn">➕ 添加 Token</button>
      </div>

      <div id="tab-domains" class="acc-tab-panel">
        <label>自定义根域名列表（勾选“显示”可在域名选择与列表展示；勾选“使用”可在部署时自动拼接项目子域名）</label>
        <div id="accDomainList" class="env-list"></div>
        <button type="button" id="btnAddAccDomain" class="add-env-btn">➕ 添加域名</button>
      </div>

      <div id="tab-projects" class="acc-tab-panel">
        <div class="form-group">
          <label>关联 Worker 项目</label>
          <div id="accWorkerChecks" class="checkbox-group"></div>
        </div>
        <div class="form-group">
          <label>关联 Pages 项目</label>
          <div id="accPageChecks" class="checkbox-group"></div>
        </div>
      </div>

      <div id="tab-envs" class="acc-tab-panel">
        <label>附加组级 ENV 变量（可选）</label>
        <div id="accEnvList" class="env-list"></div>
        <button type="button" id="btnAddAccEnv" class="add-env-btn">➕ 添加变量</button>
      </div>

      <div class="modal-footer">
        <button id="btnSaveAccount" class="btn-primary">保存服务器组</button>
        <button type="button" class="btn-danger" style="background:#95a5a6;" onclick="closeModal('accountModal')">取消</button>
      </div>
    </div>
  </div>

  <!-- 模态框：全局项目编辑/添加 -->
  <div id="projModal" class="modal">
    <div class="modal-content" style="max-width: 560px;">
      <h3 id="projModalTitle" style="margin-bottom:15px;">项目配置</h3>
      <input type="hidden" id="projType">
      <input type="hidden" id="projId">
      <div class="form-group">
        <label>项目名称 *</label>
        <input type="text" id="projName" placeholder="如：my-worker-app">
      </div>

      <div class="form-group">
        <label>KV 绑定与仓库配置（可添加多个，留空则不新建/修改 KV）</label>
        <div id="projKvList" class="env-list"></div>
        <button type="button" id="btnAddProjKv" class="add-env-btn">➕ 添加 KV 绑定</button>
      </div>

      <div class="form-group">
        <label>项目子域名（可选，将与服务器组中勾选“使用”的根域名拼接为 子域名.根域名）</label>
        <input type="text" id="projSubdomain" placeholder="如：app（留空则不绑定自定义域名）">
      </div>
      <div class="form-group">
        <label id="projUrlLabel">源码 / ZIP 地址（可选）</label>
        <input type="text" id="projUrl" placeholder="留空或填 default 使用默认源">
      </div>
      <div class="form-group">
        <label>独立环境变量 ENV（可选，仅作用于当前项目）</label>
        <div id="projEnvList" class="env-list"></div>
        <button type="button" id="btnAddProjEnv" class="add-env-btn">➕ 添加项目变量</button>
      </div>
      <div class="form-group">
        <label style="display:flex; align-items:center; cursor:pointer; font-weight:normal;"><input type="checkbox" id="projShow" checked> 启用显示该项目</label>
      </div>
      <div class="modal-footer">
        <button id="btnSaveProj" class="btn-primary">保存项目</button>
        <button type="button" class="btn-danger" style="background:#95a5a6;" onclick="closeModal('projModal')">取消</button>
      </div>
    </div>
  </div>

  <!-- 模态框：项目分组编辑/添加 -->
  <div id="groupModal" class="modal">
    <div class="modal-content" style="max-width: 560px;">
      <h3 id="groupModalTitle" style="margin-bottom:15px;">项目分组配置</h3>
      <input type="hidden" id="groupId">
      <div class="form-group">
        <label>分组名称 *</label>
        <input type="text" id="groupName" placeholder="如：核心业务组">
      </div>
      <div class="form-group">
        <label>选择包含的 Worker 项目</label>
        <div id="groupWorkerChecks" class="checkbox-group"></div>
      </div>
      <div class="form-group">
        <label>选择包含的 Pages 项目</label>
        <div id="groupPageChecks" class="checkbox-group"></div>
      </div>
      <div class="modal-footer">
        <button id="btnSaveGroup" class="btn-primary">保存分组</button>
        <button type="button" class="btn-danger" style="background:#95a5a6;" onclick="closeModal('groupModal')">取消</button>
      </div>
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    (function () {
      let accounts = [];
      let workerProjects = [];
      let pageProjects = [];
      let projectGroups = [];
      let prefixes = [];
      let defaultPrefix = '';
      const ICONS_MAP = {
        up: ${JSON.stringify(ICONS.up)},
        down: ${JSON.stringify(ICONS.down)},
        edit: ${JSON.stringify(ICONS.edit)},
        del: ${JSON.stringify(ICONS.del)}
      };
      const EYE_CLOSED_STR = ${JSON.stringify(EYE_CLOSED_SVG)};

      document.querySelectorAll('.acc-panel-header[data-collapse="true"]').forEach(header => {
        header.addEventListener('click', function () {
          const panel = this.closest('.acc-panel');
          const body = panel.querySelector('.acc-panel-body');
          const next = !body.classList.contains('active');
          body.classList.toggle('active', next);
          this.querySelector('.acc-panel-arrow').textContent = next ? '▲' : '▼';
        });
      });

      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
      }

      function cleanDomainStr(raw) {
        return String(raw || '')
          .trim()
          .replace(/^https?:\\/\\//i, '')
          .replace(/\\/.*$/, '')
          .toLowerCase();
      }

      function normalizeSlash(str) {
        const s = String(str || '').trim();
        if (!s) return '';
        return s.endsWith('/') ? s : s + '/';
      }

      function updateCounts() {
        document.getElementById('prefixCountBadge').textContent = (prefixes || []).length + ' 项';
        document.getElementById('accountCountBadge').textContent = (accounts || []).length + ' 组';
        document.getElementById('groupCountBadge').textContent = (projectGroups || []).length + ' 组';
        document.getElementById('workerCountBadge').textContent = (workerProjects || []).length + ' 项';
        document.getElementById('pageCountBadge').textContent = (pageProjects || []).length + ' 项';
      }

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

      function normalizeTokensClient(acc) {
        if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
          const list = acc.apiTokens.map((t, idx) => ({
            id: t.id || ('tok_' + idx),
            name: String(t.name || ('Token ' + (idx + 1))).trim(),
            value: String(t.value || t.token || '').trim(),
            active: t.active === true
          }));
          if (!list.some(t => t.active)) list[0].active = true;
          return list;
        }
        if (acc.token && String(acc.token).trim()) {
          return [{ id: 'tok_def', name: '默认 Token', value: String(acc.token).trim(), active: true }];
        }
        return [{ id: 'tok_0', name: '主 Token', value: '', active: true }];
      }

      function normalizeDomainsClient(acc) {
        if (Array.isArray(acc.customDomains) && acc.customDomains.length > 0) {
          return acc.customDomains.map((d, idx) => ({
            id: d.id || ('dom_' + idx),
            domain: cleanDomainStr(d.domain || d.name || ''),
            show: d.show === true
          })).filter(d => d.domain);
        }
        if (acc.domain && String(acc.domain).trim()) {
          return String(acc.domain)
            .split(/[,，;；\\s]+/)
            .map(cleanDomainStr)
            .filter(Boolean)
            .map((dom, idx) => ({ id: 'dom_leg_' + idx, domain: dom, show: true }));
        }
        return [];
      }

      function getAccountDisplayDomains(acc) {
        const doms = normalizeDomainsClient(acc).filter(d => d.show === true);
        const selected = new Set((Array.isArray(acc.selectedDomains) ? acc.selectedDomains : []).map(cleanDomainStr));
        return doms.filter(d => selected.has(d.domain)).map(d => d.domain);
      }

      function openModal(id) { document.getElementById(id).classList.add('active'); }
      function closeModal(id) { document.getElementById(id).classList.remove('active'); }
      window.openModal = openModal;
      window.closeModal = closeModal;

      document.querySelectorAll('.acc-tab-btn').forEach(btn => {
        btn.addEventListener('click', function () {
          const targetTab = this.dataset.tab;
          document.querySelectorAll('.acc-tab-btn').forEach(b => b.classList.remove('active'));
          document.querySelectorAll('.acc-tab-panel').forEach(p => p.classList.remove('active'));
          this.classList.add('active');
          document.getElementById('tab-' + targetTab).classList.add('active');
        });
      });

      function resetAccountModalTabs() {
        document.querySelectorAll('.acc-tab-btn').forEach((b, i) => b.classList.toggle('active', i === 0));
        document.querySelectorAll('.acc-tab-panel').forEach((p, i) => p.classList.toggle('active', i === 0));
      }

      function renderPrefixList() {
        updateCounts();
        const box = document.getElementById('prefixListContainer');
        const defInput = document.getElementById('globalPrefix');
        if (!prefixes || prefixes.length === 0) {
          box.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:4px 0;">暂无已保存前缀，可在下方添加。</div>';
          defInput.value = defaultPrefix || '';
          return;
        }
        if (!defaultPrefix && prefixes.length > 0) defaultPrefix = prefixes[0];
        defInput.value = defaultPrefix;

        box.innerHTML = prefixes.map((p, idx) => {
          const isDef = normalizeSlash(p) === normalizeSlash(defaultPrefix);
          return '<div class="prefix-item-row">' +
            '<label style="display:flex; align-items:center; margin:0; cursor:pointer; flex:1; word-break:break-all; font-weight:normal;">' +
              '<input type="radio" name="defaultPrefixRadio" value="' + escapeHtml(p) + '"' + (isDef ? ' checked' : '') + '>' +
              '<span>' + escapeHtml(p) + '</span>' +
              (isDef ? '<span class="prefix-default-badge">缺省</span>' : '') +
            '</label>' +
            '<button type="button" class="btn-danger btn-mini" data-prefix-idx="' + idx + '">删除</button>' +
          '</div>';
        }).join('');

        box.querySelectorAll('input[name="defaultPrefixRadio"]').forEach(r => {
          r.addEventListener('change', function () {
            defaultPrefix = normalizeSlash(this.value);
            defInput.value = defaultPrefix;
            renderPrefixList();
          });
        });

        box.querySelectorAll('button[data-prefix-idx]').forEach(btn => {
          btn.addEventListener('click', function () {
            const idx = parseInt(this.dataset.prefixIdx, 10);
            const removed = prefixes[idx];
            prefixes.splice(idx, 1);
            if (normalizeSlash(removed) === normalizeSlash(defaultPrefix)) {
              defaultPrefix = prefixes[0] || '';
            }
            renderPrefixList();
          });
        });
      }

      document.getElementById('btnAddPrefix').addEventListener('click', function () {
        const inp = document.getElementById('newPrefixInput');
        const val = normalizeSlash(inp.value);
        if (!val) return alert('请输入源前缀地址');
        if (!prefixes.includes(val)) prefixes.push(val);
        if (!defaultPrefix) defaultPrefix = val;
        inp.value = '';
        renderPrefixList();
      });

      document.getElementById('btnSaveConfig').addEventListener('click', async function () {
        const manualDef = normalizeSlash(document.getElementById('globalPrefix').value);
        if (manualDef && !prefixes.includes(manualDef)) prefixes.unshift(manualDef);
        defaultPrefix = manualDef || (prefixes[0] || '');
        const res = await fetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ defaultPrefix, prefixes })
        });
        const data = await res.json();
        if (data.success) {
          defaultPrefix = data.defaultPrefix || '';
          prefixes = data.prefixes || [];
          renderPrefixList();
          alert('系统配置保存成功');
        }
      });

      async function persistGlobalProjects() {
        await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workerProjects, pageProjects, projectGroups })
        });
      }

      function renderAccountTable() {
        updateCounts();
        const tbody = document.getElementById('accountTableBody');
        tbody.innerHTML = '';
        if (!accounts || accounts.length === 0) {
          tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; color:#94a3b8; padding:20px;">暂无服务器组</td></tr>';
          return;
        }

        accounts.forEach((acc, idx) => {
          const wCount = (acc.attachedWorkers || []).length;
          const pCount = (acc.attachedPages || []).length;
          const usedDoms = getAccountDisplayDomains(acc);
          const tr = document.createElement('tr');
          tr.innerHTML =
            '<td><div style="display:flex; flex-direction:column; gap:2px;">' +
              '<button type="button" class="btn-icon acc-move-btn" data-idx="' + idx + '" data-dir="-1" ' + (idx === 0 ? 'disabled' : '') + ' title="上移">' + ICONS_MAP.up + '</button>' +
              '<button type="button" class="btn-icon acc-move-btn" data-idx="' + idx + '" data-dir="1" ' + (idx === accounts.length - 1 ? 'disabled' : '') + ' title="下移">' + ICONS_MAP.down + '</button>' +
            '</div></td>' +
            '<td><strong>' + escapeHtml(acc.identifier) + '</strong></td>' +
            '<td style="max-width:140px; word-break:break-all; color:#475569;">' + escapeHtml(acc.description || '-') + '</td>' +
            '<td style="font-family:monospace; font-size:12px;">' + escapeHtml(acc.accountId) + '</td>' +
            '<td style="color:#047857; font-size:12px; max-width:140px; word-break:break-all;">' + escapeHtml(usedDoms.length ? usedDoms.join(', ') : '-') + '</td>' +
            '<td>W: ' + wCount + ' / P: ' + pCount + '</td>' +
            '<td><span class="badge ' + (acc.cfDomain === true ? 'badge-on' : 'badge-off') + '">' + (acc.cfDomain === true ? '开启' : '关闭') + '</span></td>' +
            '<td><span class="badge ' + (acc.show !== false ? 'badge-show' : 'badge-hide') + '">' + (acc.show !== false ? '显示' : '隐藏') + '</span></td>' +
            '<td>' +
              '<button type="button" class="btn-icon acc-edit-btn" data-idx="' + idx + '" title="编辑">' + ICONS_MAP.edit + '</button>' +
              '<button type="button" class="btn-icon acc-del-btn" data-idx="' + idx + '" style="color:#e74c3c;" title="删除">' + ICONS_MAP.del + '</button>' +
            '</td>';
          tbody.appendChild(tr);
        });

        tbody.querySelectorAll('.acc-move-btn').forEach(btn => {
          btn.addEventListener('click', async function () {
            const idx = parseInt(this.dataset.idx, 10);
            const dir = parseInt(this.dataset.dir, 10);
            const target = idx + dir;
            if (target < 0 || target >= accounts.length) return;
            [accounts[idx], accounts[target]] = [accounts[target], accounts[idx]];
            renderAccountTable();
            await fetch('/api/accounts/reorder', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ accounts })
            });
          });
        });

        tbody.querySelectorAll('.acc-edit-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            editAccount(parseInt(this.dataset.idx, 10));
          });
        });

        tbody.querySelectorAll('.acc-del-btn').forEach(btn => {
          btn.addEventListener('click', async function () {
            const acc = accounts[parseInt(this.dataset.idx, 10)];
            if (!acc) return;
            if (!confirm('确定删除服务器组 [' + acc.identifier + '] 吗？')) return;
            const res = await fetch('/api/accounts?identifier=' + encodeURIComponent(acc.identifier), { method: 'DELETE' });
            const data = await res.json();
            if (data.success) loadAllData();
          });
        });
      }

      function addTokenRow(name = '', value = '', active = false) {
        const list = document.getElementById('accTokenList');
        const div = document.createElement('div');
        div.className = 'env-item';
        div.innerHTML =
          '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:12px; white-space:nowrap;">' +
            '<input type="radio" name="accActiveTokenRadio" ' + (active ? 'checked' : '') + '> 生效' +
          '</label>' +
          '<input type="text" class="tok-name" placeholder="Token 名称(如主Token)" value="' + escapeHtml(name) + '" style="flex:1.2;">' +
          '<div class="pwd-wrap" style="flex:2.5;">' +
            '<input type="password" class="tok-val" placeholder="输入 Cloudflare API Token" value="' + escapeHtml(value) + '">' +
            '<div class="pwd-toggle" onclick="togglePwd(this)">' + EYE_CLOSED_STR + '</div>' +
          '</div>' +
          '<span class="remove-env">✖</span>';
        div.querySelector('.remove-env').addEventListener('click', () => div.remove());
        list.appendChild(div);
      }

      function addDomainRow(domain = '', show = false, used = false) {
        const list = document.getElementById('accDomainList');
        const div = document.createElement('div');
        div.className = 'env-item';
        div.innerHTML =
          '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:12px; white-space:nowrap;">' +
            '<input type="checkbox" class="dom-show" ' + (show ? 'checked' : '') + '> 显示' +
          '</label>' +
          '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:12px; white-space:nowrap;">' +
            '<input type="checkbox" class="dom-used" ' + (used ? 'checked' : '') + '> 使用' +
          '</label>' +
          '<input type="text" class="dom-val" placeholder="根域名(如 example.com)" value="' + escapeHtml(domain) + '" style="flex:2.5;">' +
          '<span class="remove-env">✖</span>';
        div.querySelector('.remove-env').addEventListener('click', () => div.remove());
        list.appendChild(div);
      }

      function addEnvRow(listNode, name = '', val = '', action = 'keep') {
        const div = document.createElement('div');
        div.className = 'env-item';
        div.innerHTML =
          '<input type="text" class="e-name" placeholder="变量名" value="' + escapeHtml(name) + '">' +
          '<input type="text" class="e-val" placeholder="变量值" value="' + escapeHtml(val) + '">' +
          '<select class="e-act"><option value="keep" ' + (action === 'keep' ? 'selected' : '') + '>同名保留原值</option><option value="replace" ' + (action === 'replace' ? 'selected' : '') + '>同名使用新值</option></select>' +
          '<span class="remove-env">✖</span>';
        div.querySelector('.remove-env').addEventListener('click', () => div.remove());
        listNode.appendChild(div);
      }

      function renderProjectCheckboxes(wContainerId, pContainerId, selectedW = [], selectedP = []) {
        const wBox = document.getElementById(wContainerId);
        const pBox = document.getElementById(pContainerId);
        const wSet = new Set(selectedW || []);
        const pSet = new Set(selectedP || []);

        wBox.innerHTML = workerProjects.length
          ? workerProjects.map(w => '<label class="checkbox-label"><input type="checkbox" class="chk-w" value="' + escapeHtml(w.id) + '" ' + (wSet.has(w.id) ? 'checked' : '') + '><span>' + escapeHtml(w.name) + (w.show === false ? ' [隐藏]' : '') + '</span></label>').join('')
          : '<span style="font-size:12px; color:#94a3b8;">暂无 Worker 项目</span>';

        pBox.innerHTML = pageProjects.length
          ? pageProjects.map(p => '<label class="checkbox-label"><input type="checkbox" class="chk-p" value="' + escapeHtml(p.id) + '" ' + (pSet.has(p.id) ? 'checked' : '') + '><span>' + escapeHtml(p.name) + (p.show === false ? ' [隐藏]' : '') + '</span></label>').join('')
          : '<span style="font-size:12px; color:#94a3b8;">暂无 Pages 项目</span>';
      }

      document.getElementById('btnAddAccount').addEventListener('click', () => {
        document.getElementById('accModalTitle').innerText = '添加服务器组';
        document.getElementById('accOriginalId').value = '';
        document.getElementById('accIdentifier').value = '';
        document.getElementById('accId').value = '';
        document.getElementById('accDescription').value = '';
        document.getElementById('accCfAccount').value = '';
        document.getElementById('accCfPassword').value = '';
        document.getElementById('accEmailPassword').value = '';
        document.getElementById('accApiKey').value = '';
        document.getElementById('accShow').checked = true;
        document.getElementById('accCfDomain').checked = false;
        document.getElementById('accShowCfUsage').checked = false;

        document.getElementById('accTokenList').innerHTML = '';
        addTokenRow('主 Token', '', true);
        document.getElementById('accDomainList').innerHTML = '';
        document.getElementById('accEnvList').innerHTML = '';
        renderProjectCheckboxes('accWorkerChecks', 'accPageChecks', [], []);
        resetAccountModalTabs();
        openModal('accountModal');
      });

      function editAccount(idx) {
        const acc = accounts[idx];
        if (!acc) return;
        document.getElementById('accModalTitle').innerText = '编辑服务器组';
        document.getElementById('accOriginalId').value = acc.identifier;
        document.getElementById('accIdentifier').value = acc.identifier;
        document.getElementById('accId').value = acc.accountId;
        document.getElementById('accDescription').value = acc.description || '';
        document.getElementById('accCfAccount').value = acc.cfAccount || '';
        document.getElementById('accCfPassword').value = acc.cfPassword || '';
        document.getElementById('accEmailPassword').value = acc.emailPassword || '';
        document.getElementById('accApiKey').value = acc.apiKey || '';
        document.getElementById('accShow').checked = acc.show !== false;
        document.getElementById('accCfDomain').checked = acc.cfDomain === true;
        document.getElementById('accShowCfUsage').checked = acc.showCfUsage === true;

        const tList = document.getElementById('accTokenList');
        tList.innerHTML = '';
        normalizeTokensClient(acc).forEach(t => addTokenRow(t.name, t.value, t.active));

        const dList = document.getElementById('accDomainList');
        dList.innerHTML = '';
        const selSet = new Set((Array.isArray(acc.selectedDomains) ? acc.selectedDomains : []).map(cleanDomainStr));
        normalizeDomainsClient(acc).forEach(d => addDomainRow(d.domain, d.show === true, selSet.has(d.domain)));

        const envList = document.getElementById('accEnvList');
        envList.innerHTML = '';
        if (acc.envs && acc.envs.length > 0) {
          acc.envs.forEach(e => addEnvRow(envList, e.name, e.value, e.action));
        }

        renderProjectCheckboxes('accWorkerChecks', 'accPageChecks', acc.attachedWorkers || [], acc.attachedPages || []);
        resetAccountModalTabs();
        openModal('accountModal');
      }

      document.getElementById('btnAddAccToken').addEventListener('click', () => {
        const hasChecked = document.querySelector('#accTokenList input[name="accActiveTokenRadio"]:checked');
        addTokenRow('', '', !hasChecked);
      });
      document.getElementById('btnAddAccDomain').addEventListener('click', () => addDomainRow('', true, true));
      document.getElementById('btnAddAccEnv').addEventListener('click', () => addEnvRow(document.getElementById('accEnvList')));

      document.getElementById('btnSaveAccount').addEventListener('click', async function () {
        const originalIdentifier = document.getElementById('accOriginalId').value.trim();
        const identifier = document.getElementById('accIdentifier').value.trim();
        const accountId = document.getElementById('accId').value.trim();
        const description = document.getElementById('accDescription').value.trim();
        const cfAccount = document.getElementById('accCfAccount').value.trim();
        const cfPassword = document.getElementById('accCfPassword').value;
        const emailPassword = document.getElementById('accEmailPassword').value;
        const apiKey = document.getElementById('accApiKey').value.trim();

        if (!identifier || !accountId) return alert('标识名称和 Account ID 为必填项');

        const apiTokens = Array.from(document.querySelectorAll('#accTokenList .env-item')).map((row, idx) => ({
          id: 'tok_' + idx + '_' + Math.random().toString(36).slice(2, 6),
          name: row.querySelector('.tok-name').value.trim() || ('Token ' + (idx + 1)),
          value: row.querySelector('.tok-val').value.trim(),
          active: row.querySelector('input[name="accActiveTokenRadio"]').checked
        })).filter(t => t.value);

        if (apiTokens.length > 0 && !apiTokens.some(t => t.active)) apiTokens[0].active = true;
        const activeTokenVal = (apiTokens.find(t => t.active) || apiTokens[0] || {}).value || '';
        if (!activeTokenVal) return alert('请至少填写一个有效的 API Token');

        const customDomains = [];
        const selectedDomains = [];
        Array.from(document.querySelectorAll('#accDomainList .env-item')).forEach((row, idx) => {
          const domVal = cleanDomainStr(row.querySelector('.dom-val').value);
          if (!domVal) return;
          const isShow = row.querySelector('.dom-show').checked;
          const isUsed = row.querySelector('.dom-used').checked;
          customDomains.push({
            id: 'dom_' + idx + '_' + Math.random().toString(36).slice(2, 6),
            domain: domVal,
            show: isShow
          });
          if (isUsed && !selectedDomains.includes(domVal)) selectedDomains.push(domVal);
        });

        const envs = Array.from(document.querySelectorAll('#accEnvList .env-item')).map(row => ({
          name: row.querySelector('.e-name').value.trim(),
          value: row.querySelector('.e-val').value.trim(),
          action: row.querySelector('.e-act').value
        })).filter(e => e.name);

        const attachedWorkers = Array.from(document.querySelectorAll('#accWorkerChecks .chk-w:checked')).map(c => c.value);
        const attachedPages = Array.from(document.querySelectorAll('#accPageChecks .chk-p:checked')).map(c => c.value);

        const res = await fetch('/api/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            originalIdentifier,
            identifier,
            accountId,
            description,
            cfAccount,
            cfPassword,
            emailPassword,
            apiKey,
            apiTokens,
            token: activeTokenVal,
            customDomains,
            selectedDomains,
            domain: selectedDomains.filter(d => customDomains.some(x => x.domain === d && x.show)).join(', '),
            show: document.getElementById('accShow').checked,
            cfDomain: document.getElementById('accCfDomain').checked,
            showCfUsage: document.getElementById('accShowCfUsage').checked,
            attachedWorkers,
            attachedPages,
            envs
          })
        });
        const data = await res.json();
        if (data.success) { closeModal('accountModal'); loadAllData(); }
        else alert('保存失败: ' + (data.error || '请检查输入'));
      });

      function renderProjectGroupTable() {
        updateCounts();
        const tbody = document.getElementById('projectGroupTableBody');
        tbody.innerHTML = '';
        if (!projectGroups || projectGroups.length === 0) {
          tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#94a3b8; padding:16px;">暂无项目分组</td></tr>';
          return;
        }
        projectGroups.forEach((grp, idx) => {
          const wNames = (grp.workerIds || []).map(id => workerProjects.find(w => w.id === id)?.name).filter(Boolean);
          const pNames = (grp.pageIds || []).map(id => pageProjects.find(p => p.id === id)?.name).filter(Boolean);
          const tr = document.createElement('tr');
          tr.innerHTML =
            '<td><strong>' + escapeHtml(grp.name) + '</strong></td>' +
            '<td style="font-size:12px; color:#475569;">' + escapeHtml(wNames.length ? wNames.join(', ') : '-') + '</td>' +
            '<td style="font-size:12px; color:#475569;">' + escapeHtml(pNames.length ? pNames.join(', ') : '-') + '</td>' +
            '<td>' +
              '<button type="button" class="btn-icon grp-edit-btn" data-idx="' + idx + '" title="编辑">' + ICONS_MAP.edit + '</button>' +
              '<button type="button" class="btn-icon grp-del-btn" data-idx="' + idx + '" style="color:#e74c3c;" title="删除">' + ICONS_MAP.del + '</button>' +
            '</td>';
          tbody.appendChild(tr);
        });

        tbody.querySelectorAll('.grp-edit-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            const grp = projectGroups[parseInt(this.dataset.idx, 10)];
            if (!grp) return;
            document.getElementById('groupModalTitle').innerText = '编辑项目分组';
            document.getElementById('groupId').value = grp.id;
            document.getElementById('groupName').value = grp.name;
            renderProjectCheckboxes('groupWorkerChecks', 'groupPageChecks', grp.workerIds || [], grp.pageIds || []);
            openModal('groupModal');
          });
        });

        tbody.querySelectorAll('.grp-del-btn').forEach(btn => {
          btn.addEventListener('click', async function () {
            const idx = parseInt(this.dataset.idx, 10);
            const grp = projectGroups[idx];
            if (!grp) return;
            if (!confirm('确定删除项目分组 [' + grp.name + '] 吗？')) return;
            projectGroups.splice(idx, 1);
            await persistGlobalProjects();
            renderProjectGroupTable();
          });
        });
      }

      document.getElementById('btnAddProjectGroup').addEventListener('click', () => {
        document.getElementById('groupModalTitle').innerText = '添加项目分组';
        document.getElementById('groupId').value = '';
        document.getElementById('groupName').value = '';
        renderProjectCheckboxes('groupWorkerChecks', 'groupPageChecks', [], []);
        openModal('groupModal');
      });

      document.getElementById('btnSaveGroup').addEventListener('click', async function () {
        const id = document.getElementById('groupId').value.trim();
        const name = document.getElementById('groupName').value.trim();
        if (!name) return alert('请填写分组名称');
        const workerIds = Array.from(document.querySelectorAll('#groupWorkerChecks .chk-w:checked')).map(c => c.value);
        const pageIds = Array.from(document.querySelectorAll('#groupPageChecks .chk-p:checked')).map(c => c.value);

        if (id) {
          const idx = projectGroups.findIndex(g => g.id === id);
          if (idx >= 0) projectGroups[idx] = { id, name, workerIds, pageIds };
        } else {
          projectGroups.push({ id: 'grp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), name, workerIds, pageIds });
        }
        await persistGlobalProjects();
        closeModal('groupModal');
        renderProjectGroupTable();
      });

      function addProjKvRow(listNode, binding = '', name = '', action = 'keep') {
        const div = document.createElement('div');
        div.className = 'env-item';
        div.innerHTML =
          '<input type="text" class="pkv-bind" placeholder="KV变量(如KV)" value="' + escapeHtml(binding) + '" style="flex:1.2;">' +
          '<input type="text" class="pkv-name" placeholder="KV仓库名" value="' + escapeHtml(name) + '" style="flex:1.5;">' +
          '<select class="pkv-act" style="flex:1;"><option value="keep" ' + (action === 'keep' ? 'selected' : '') + '>保留</option><option value="clear" ' + (action === 'clear' ? 'selected' : '') + '>清空</option></select>' +
          '<span class="remove-env">✖</span>';
        div.querySelector('.remove-env').addEventListener('click', () => div.remove());
        listNode.appendChild(div);
      }

      document.getElementById('btnAddProjKv').addEventListener('click', () => {
        addProjKvRow(document.getElementById('projKvList'));
      });

      document.getElementById('btnAddProjEnv').addEventListener('click', () => {
        addEnvRow(document.getElementById('projEnvList'));
      });

      function openProjModal(type, index = -1) {
        document.getElementById('projType').value = type;
        const kvListEl = document.getElementById('projKvList');
        const envListEl = document.getElementById('projEnvList');
        kvListEl.innerHTML = '';
        envListEl.innerHTML = '';

        if (index >= 0) {
          const list = type === 'worker' ? workerProjects : pageProjects;
          const item = list[index];
          document.getElementById('projModalTitle').innerText = type === 'worker' ? '编辑 Worker 项目' : '编辑 Pages 项目';
          document.getElementById('projId').value = item.id;
          document.getElementById('projName').value = item.name;
          const kvs = extractProjectKvs(item);
          if (kvs.length > 0) kvs.forEach(k => addProjKvRow(kvListEl, k.binding, k.name, k.action));
          document.getElementById('projSubdomain').value = item.subdomain || '';
          document.getElementById('projUrl').value = item.codeUrl || '';
          document.getElementById('projShow').checked = item.show !== false;
          if (Array.isArray(item.envs)) item.envs.forEach(e => addEnvRow(envListEl, e.name, e.value, e.action));
        } else {
          document.getElementById('projModalTitle').innerText = type === 'worker' ? '添加 Worker 项目' : '添加 Pages 项目';
          document.getElementById('projId').value = '';
          document.getElementById('projName').value = '';
          document.getElementById('projSubdomain').value = '';
          document.getElementById('projUrl').value = '';
          document.getElementById('projShow').checked = true;
        }
        document.getElementById('projUrlLabel').innerText = type === 'worker' ? '代码源地址（可选）' : 'ZIP 文件地址（可选）';
        openModal('projModal');
      }

      function renderProjectTables() {
        updateCounts();
        const wBody = document.getElementById('workerProjTableBody');
        const pBody = document.getElementById('pageProjTableBody');
        wBody.innerHTML = '';
        pBody.innerHTML = '';

        if (workerProjects.length === 0) {
          wBody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#94a3b8; padding:16px;">暂无 Worker 项目</td></tr>';
        }
        workerProjects.forEach((w, i) => {
          const kvList = extractProjectKvs(w);
          const kvDisp = kvList.length > 0
            ? kvList.map(k => (k.binding || '(原KV变量)') + ' -> ' + (k.name || '(未填仓库)') + ' (' + (k.action === 'clear' ? '清空' : '保留') + ')').join(' ; ')
            : '-';
          const tr = document.createElement('tr');
          tr.innerHTML =
            '<td><strong>' + escapeHtml(w.name) + '</strong></td>' +
            '<td style="font-size:12px;">' + escapeHtml(kvDisp) + '</td>' +
            '<td style="font-size:12px;">' + escapeHtml(w.subdomain || '-') + '</td>' +
            '<td style="font-size:12px; color:#64748b; max-width:200px; word-break:break-all;">' + escapeHtml(w.codeUrl || '默认源') + '</td>' +
            '<td><span class="badge ' + (w.show !== false ? 'badge-show' : 'badge-hide') + '">' + (w.show !== false ? '显示' : '隐藏') + '</span></td>' +
            '<td>' +
              '<button type="button" class="btn-icon proj-edit-btn" data-ptype="worker" data-idx="' + i + '" title="编辑">' + ICONS_MAP.edit + '</button>' +
              '<button type="button" class="btn-icon proj-del-btn" data-ptype="worker" data-idx="' + i + '" style="color:#e74c3c;" title="删除">' + ICONS_MAP.del + '</button>' +
            '</td>';
          wBody.appendChild(tr);
        });

        if (pageProjects.length === 0) {
          pBody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:#94a3b8; padding:16px;">暂无 Pages 项目</td></tr>';
        }
        pageProjects.forEach((p, i) => {
          const kvList = extractProjectKvs(p);
          const kvDisp = kvList.length > 0
            ? kvList.map(k => (k.binding || '(原KV变量)') + ' -> ' + (k.name || '(未填仓库)') + ' (' + (k.action === 'clear' ? '清空' : '保留') + ')').join(' ; ')
            : '-';
          const tr = document.createElement('tr');
          tr.innerHTML =
            '<td><strong>' + escapeHtml(p.name) + '</strong></td>' +
            '<td style="font-size:12px;">' + escapeHtml(kvDisp) + '</td>' +
            '<td style="font-size:12px;">' + escapeHtml(p.subdomain || '-') + '</td>' +
            '<td style="font-size:12px; color:#64748b; max-width:200px; word-break:break-all;">' + escapeHtml(p.codeUrl || '默认源') + '</td>' +
            '<td><span class="badge ' + (p.show !== false ? 'badge-show' : 'badge-hide') + '">' + (p.show !== false ? '显示' : '隐藏') + '</span></td>' +
            '<td>' +
              '<button type="button" class="btn-icon proj-edit-btn" data-ptype="page" data-idx="' + i + '" title="编辑">' + ICONS_MAP.edit + '</button>' +
              '<button type="button" class="btn-icon proj-del-btn" data-ptype="page" data-idx="' + i + '" style="color:#e74c3c;" title="删除">' + ICONS_MAP.del + '</button>' +
            '</td>';
          pBody.appendChild(tr);
        });

        document.querySelectorAll('.proj-edit-btn').forEach(btn => {
          btn.addEventListener('click', function () {
            openProjModal(this.dataset.ptype, parseInt(this.dataset.idx, 10));
          });
        });

        document.querySelectorAll('.proj-del-btn').forEach(btn => {
          btn.addEventListener('click', async function () {
            const ptype = this.dataset.ptype;
            const idx = parseInt(this.dataset.idx, 10);
            const list = ptype === 'worker' ? workerProjects : pageProjects;
            const item = list[idx];
            if (!item) return;
            if (!confirm('确定删除项目 [' + item.name + '] 吗？')) return;
            list.splice(idx, 1);
            await persistGlobalProjects();
            renderProjectTables();
            renderProjectGroupTable();
          });
        });
      }

      document.getElementById('btnAddWorkerProj').addEventListener('click', () => openProjModal('worker', -1));
      document.getElementById('btnAddPageProj').addEventListener('click', () => openProjModal('page', -1));

      document.getElementById('btnSaveProj').addEventListener('click', async function () {
        const type = document.getElementById('projType').value;
        const id = document.getElementById('projId').value;
        const name = document.getElementById('projName').value.trim();
        const subdomain = document.getElementById('projSubdomain').value.trim();
        const codeUrl = document.getElementById('projUrl').value.trim();
        const show = document.getElementById('projShow').checked;

        if (!name) return alert('项目名称为必填项');

        const kvs = Array.from(document.querySelectorAll('#projKvList .env-item')).map(row => ({
          binding: row.querySelector('.pkv-bind').value.trim(),
          name: row.querySelector('.pkv-name').value.trim(),
          action: row.querySelector('.pkv-act').value
        })).filter(k => k.binding || k.name);
        const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

        const envs = Array.from(document.querySelectorAll('#projEnvList .env-item')).map(row => ({
          name: row.querySelector('.e-name').value.trim(),
          value: row.querySelector('.e-val').value.trim(),
          action: row.querySelector('.e-act').value
        })).filter(e => e.name);

        const targetList = type === 'worker' ? workerProjects : pageProjects;
        const obj = {
          id: id || (type + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          name,
          kvs,
          kvBinding: firstKv.binding,
          kvName: firstKv.name,
          kvAction: firstKv.action,
          subdomain,
          codeUrl,
          envs,
          show
        };
        if (id) {
          const idx = targetList.findIndex(x => x.id === id);
          if (idx >= 0) targetList[idx] = obj;
        } else {
          targetList.push(obj);
        }
        await persistGlobalProjects();
        closeModal('projModal');
        renderProjectTables();
        renderProjectGroupTable();
      });

      async function loadBackupsList() {
        try {
          const res = await fetch('/api/accounts/backup');
          const data = await res.json();
          const sel = document.getElementById('backupSelect');
          sel.innerHTML = '<option value="">-- 选择历史快照 --</option>';
          if (data.success && Array.isArray(data.backups)) {
            data.backups.slice().reverse().forEach(k => {
              const opt = document.createElement('option');
              opt.value = k;
              opt.innerText = k;
              sel.appendChild(opt);
            });
          }
        } catch {}
      }

      document.getElementById('btnCreateBackup').addEventListener('click', async function () {
        const res = await fetch('/api/accounts/backup', { method: 'POST' });
        const data = await res.json();
        if (data.success) { alert('备份成功: ' + data.key); loadBackupsList(); }
        else alert('备份失败: ' + data.error);
      });

      document.getElementById('btnRestoreBackup').addEventListener('click', async function () {
        const key = document.getElementById('backupSelect').value;
        if (!key) return alert('请选择快照');
        if (!confirm('确定恢复 [' + key + '] 吗？')) return;
        const res = await fetch('/api/accounts/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key })
        });
        const data = await res.json();
        if (data.success) { alert('恢复成功'); loadAllData(); }
      });

      document.getElementById('btnExportAll').addEventListener('click', () => { window.location.href = '/api/accounts/export'; });
      document.getElementById('btnImportTrigger').addEventListener('click', () => document.getElementById('importFile').click());
      document.getElementById('importFile').addEventListener('change', async function (e) {
        const file = e.target.files[0]; if (!file) return;
        const reader = new FileReader();
        reader.onload = async function (ev) {
          try {
            const json = JSON.parse(ev.target.result);
            const res = await fetch('/api/accounts/import', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(json)
            });
            const data = await res.json();
            if (data.success) { alert('导入成功'); loadAllData(); }
            else alert('导入失败');
          } catch { alert('文件格式错误'); }
        };
        reader.readAsText(file);
        e.target.value = '';
      });

      async function loadAllData() {
        try {
          const res = await fetch('/api/accounts');
          const data = await res.json();
          if (data.success) {
            accounts = data.accounts || [];
            workerProjects = data.workerProjects || [];
            pageProjects = data.pageProjects || [];
            projectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
            prefixes = Array.isArray(data.prefixes) ? data.prefixes : [];
            defaultPrefix = data.defaultPrefix || '';
          }
        } catch (err) {
          console.error('加载账户数据失败:', err);
        }
        renderPrefixList();
        renderAccountTable();
        renderProjectGroupTable();
        renderProjectTables();
        loadBackupsList();
      }

      loadAllData();
    })();
  </script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .container { max-width: 1180px; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 16px; flex-wrap: wrap; }
    .toolbar-left { font-size: 13px; color: #64748b; }
    .toolbar-right { display: flex; gap: 10px; flex-wrap: wrap; }
    .btn-export-xlsx { background: #10b981; color: #fff; padding: 9px 14px; font-size: 13px; }
    .btn-export-xlsx:hover { background: #059669; transform: translateY(-1px); }
    .btn-export-json { background: #3b82f6; color: #fff; padding: 9px 14px; font-size: 13px; }
    .btn-export-json:hover { background: #2563eb; transform: translateY(-1px); }
    .btn-clear { background: #e74c3c; color: #fff; padding: 9px 14px; font-size: 13px; }
    .btn-clear:hover { background: #c0392b; transform: translateY(-1px); }

    .table-wrap { overflow-x: auto; border-radius: 8px; border: 1px solid var(--border); background: #fff; }
    table { width: 100%; border-collapse: collapse; min-width: 1120px; }
    th, td { padding: 10px 10px; border-bottom: 1px solid var(--border); text-align: left; font-size: 12px; vertical-align: top; }
    th { background: #f8fafc; font-weight: 600; color: #475569; white-space: nowrap; }
    tr:last-child td { border-bottom: none; }
    tr:hover { background: #fafbfc; }

    .status-badge { display: inline-block; padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 600; white-space: nowrap; }
    .status-ok { background: #dcfce7; color: #166534; }
    .status-fail { background: #fee2e2; color: #991b1b; }

    .method-badge { display: inline-block; padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 500; white-space: nowrap; }
    .method-worker { background: #fff7ed; color: #c2410c; border: 1px solid #ffedd5; }
    .method-pages { background: #eff6ff; color: #1d4ed8; border: 1px solid #dbeafe; }

    .cfg-row { line-height: 1.55; margin-bottom: 3px; word-break: break-word; }
    .cfg-row:last-child { margin-bottom: 0; }
    .cfg-new { color: #15803d; font-weight: 500; }
    .cfg-old { color: #1d4ed8; }

    .btn-log { background: #f1f5f9; color: #334155; padding: 5px 9px; font-size: 11.5px; border-radius: 6px; white-space: nowrap; }
    .btn-log:hover { background: #e2e8f0; }

    .domain-link { color: #059669; text-decoration: none; word-break: break-all; display: block; margin-bottom: 2px; }
    .domain-link:hover { text-decoration: underline; }
    .url-text { color: #64748b; word-break: break-all; max-width: 180px; }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📜 部署历史记录")}

      <div class="toolbar">
        <div class="toolbar-left" id="recordCountText">正在加载部署记录...</div>
        <div class="toolbar-right">
          <button id="btnExportXlsx" class="btn-export-xlsx">📊 导出 XLSX</button>
          <button id="btnExportRecordsJson" class="btn-export-json">📥 导出 JSON</button>
          <button id="btnClearRecords" class="btn-clear">🗑️ 清空记录</button>
        </div>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th width="50">序号</th>
              <th width="135">部署时间</th>
              <th width="62">耗时</th>
              <th width="65">状态</th>
              <th width="130">服务器</th>
              <th width="72">方式</th>
              <th width="115">项目名称</th>
              <th width="165">KV</th>
              <th width="175">ENV</th>
              <th width="85">子域名</th>
              <th width="155">自定义域名</th>
              <th width="150">CF域名</th>
              <th width="170">源地址</th>
              <th width="85">触发来源</th>
              <th width="65">日志</th>
            </tr>
          </thead>
          <tbody id="recordsTableBody"></tbody>
        </table>
      </div>

      ${renderNavAndFooter("records")}
    </div>
  </div>

  <!-- 日志详情弹窗 -->
  <div id="logModal" class="modal">
    <div class="modal-content" style="max-width: 720px;">
      <h3 id="logModalTitle" style="margin-bottom: 12px; font-size: 16px;">部署执行日志</h3>
      <textarea id="modalLogText" readonly style="height: 360px;"></textarea>
      <div style="display:flex; justify-content:flex-end; gap:10px; margin-top: 14px;">
        <button id="btnCopyModalLog" class="btn-primary" style="padding: 8px 16px; font-size: 13px;">复制日志</button>
        <button class="btn-danger" style="background:#64748b; padding: 8px 16px; font-size: 13px;" onclick="closeLogModal()">关闭</button>
      </div>
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    let recordsList = [];

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function openLogModal(index) {
      const rec = recordsList[index];
      if (!rec) return;
      document.getElementById('logModalTitle').innerText = '部署日志 - ' + (rec.projectName || '') + ' (' + (rec.time || '') + ')';
      document.getElementById('modalLogText').value = Array.isArray(rec.logs) && rec.logs.length > 0 ? rec.logs.join('\\n') : '无日志内容';
      document.getElementById('logModal').classList.add('active');
    }

    function closeLogModal() {
      document.getElementById('logModal').classList.remove('active');
    }

    document.getElementById('btnCopyModalLog').addEventListener('click', function () {
      const txt = document.getElementById('modalLogText').value;
      navigator.clipboard?.writeText(txt).then(() => alert('日志已复制')).catch(() => alert('复制失败'));
    });

    function renderKvCellHtml(rec) {
      const items = Array.isArray(rec.kvItems) ? rec.kvItems : [];
      if (items.length > 0) {
        return items.map(k => {
          const cls = k.isNew ? 'cfg-new' : 'cfg-old';
          const tag = k.isNew ? ('[新/' + (k.action || '保留') + ']') : '[原]';
          const label = (k.name || '-') + ' -> ' + (k.repo || '-');
          return '<div class="cfg-row ' + cls + '">' + escapeHtml(tag + ' ' + label) + '</div>';
        }).join('');
      }
      const fallback = [rec.kvVar, rec.kvRepo].filter(Boolean).join(' / ');
      return '<div class="cfg-row cfg-old">' + escapeHtml(fallback || '-') + '</div>';
    }

    function renderEnvCellHtml(rec) {
      const items = Array.isArray(rec.envItems) ? rec.envItems : [];
      if (items.length > 0) {
        return items.map(e => {
          const cls = e.isNew ? 'cfg-new' : 'cfg-old';
          const tag = e.isNew ? '[新]' : '[原]';
          const valDisp = (e.value !== undefined && e.value !== null && String(e.value) !== '') ? (' = ' + e.value) : '';
          return '<div class="cfg-row ' + cls + '">' + escapeHtml(tag + ' ' + e.name + valDisp) + '</div>';
        }).join('');
      }
      const fallback = [rec.envVars, rec.envValues].filter(Boolean).join(' = ');
      return '<div class="cfg-row cfg-old">' + escapeHtml(fallback || '-') + '</div>';
    }

    function formatKvPlainText(rec) {
      const items = Array.isArray(rec.kvItems) ? rec.kvItems : [];
      if (items.length > 0) {
        return items.map(k => {
          const tag = k.isNew ? ('[新/' + (k.action || '保留') + ']') : '[原]';
          return tag + ' ' + (k.name || '-') + ' -> ' + (k.repo || '-');
        }).join(' ; ');
      }
      return [rec.kvVar, rec.kvRepo].filter(Boolean).join(' / ') || '-';
    }

    function formatEnvPlainText(rec) {
      const items = Array.isArray(rec.envItems) ? rec.envItems : [];
      if (items.length > 0) {
        return items.map(e => {
          const tag = e.isNew ? '[新]' : '[原]';
          const valDisp = (e.value !== undefined && e.value !== null && String(e.value) !== '') ? (' = ' + e.value) : '';
          return tag + ' ' + e.name + valDisp;
        }).join(' ; ');
      }
      return [rec.envVars, rec.envValues].filter(Boolean).join(' = ') || '-';
    }

    function renderDomainLinks(domainStr) {
      if (!domainStr) return '<span style="color:#94a3b8;">-</span>';
      const parts = String(domainStr).split(/[,，;；]+/).map(s => s.trim()).filter(Boolean);
      if (parts.length === 0) return '<span style="color:#94a3b8;">-</span>';
      return parts.map(d => {
        const href = d.startsWith('http') ? d : ('https://' + d);
        return '<a class="domain-link" href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(d) + '</a>';
      }).join('');
    }

    async function loadRecords() {
      const res = await fetch('/api/records');
      const data = await res.json();
      const tbody = document.getElementById('recordsTableBody');
      const countText = document.getElementById('recordCountText');

      if (!data.success) {
        tbody.innerHTML = '<tr><td colspan="15" style="text-align:center; color:#e74c3c; padding:20px;">加载部署记录失败</td></tr>';
        countText.innerText = '加载失败';
        return;
      }

      recordsList = data.records || [];
      countText.innerText = '共 ' + recordsList.length + ' 条记录（最多保留 200 条，绿色为本次新增/修改，蓝色为原有配置）';
      tbody.innerHTML = '';

      if (recordsList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="15" style="text-align:center; color:#94a3b8; padding:24px;">暂无部署记录</td></tr>';
        return;
      }

      recordsList.forEach((rec, idx) => {
        const isOk = rec.status === '成功';
        const isWorker = (rec.method || '').toLowerCase() === 'worker';
        const tr = document.createElement('tr');
        tr.innerHTML =
          '<td>' + (idx + 1) + '</td>' +
          '<td style="white-space:nowrap;">' + escapeHtml(rec.time || '-') + '</td>' +
          '<td style="white-space:nowrap; color:#475569;">' + escapeHtml(rec.duration || '-') + '</td>' +
          '<td><span class="status-badge ' + (isOk ? 'status-ok' : 'status-fail') + '">' + escapeHtml(rec.status || '-') + '</span></td>' +
          '<td style="word-break:break-all;">' + escapeHtml(rec.server || '-') + '</td>' +
          '<td><span class="method-badge ' + (isWorker ? 'method-worker' : 'method-pages') + '">' + escapeHtml(rec.method || '-') + '</span></td>' +
          '<td style="word-break:break-all;"><strong>' + escapeHtml(rec.projectName || '-') + '</strong></td>' +
          '<td>' + renderKvCellHtml(rec) + '</td>' +
          '<td>' + renderEnvCellHtml(rec) + '</td>' +
          '<td style="word-break:break-all;">' + escapeHtml(rec.subdomain || '-') + '</td>' +
          '<td>' + renderDomainLinks(rec.customDomains) + '</td>' +
          '<td>' + renderDomainLinks(rec.cfDomain) + '</td>' +
          '<td class="url-text">' + escapeHtml(rec.sourceUrl || '-') + '</td>' +
          '<td style="white-space:nowrap;">' + escapeHtml(rec.triggerSource || '-') + '</td>' +
          '<td><button class="btn-log" onclick="openLogModal(' + idx + ')">查看</button></td>';
        tbody.appendChild(tr);
      });
    }

    function buildExportRows() {
      return recordsList.map((rec, idx) => ({
        "序号": idx + 1,
        "部署时间": rec.time || "",
        "耗时": rec.duration || "",
        "状态": rec.status || "",
        "服务器": rec.server || "",
        "方式": rec.method || "",
        "项目名称": rec.projectName || "",
        "KV": formatKvPlainText(rec),
        "ENV": formatEnvPlainText(rec),
        "子域名": rec.subdomain || "",
        "自定义域名": rec.customDomains || "",
        "CF域名": rec.cfDomain || "",
        "源地址": rec.sourceUrl || "",
        "触发来源": rec.triggerSource || "",
        "日志": Array.isArray(rec.logs) ? rec.logs.join("\\n") : ""
      }));
    }

    function crc32(buf) {
      let c = -1;
      for (let i = 0; i < buf.length; i++) {
        c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
      }
      return (c ^ -1) >>> 0;
    }

    const CRC_TABLE = (() => {
      const t = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
      }
      return t;
    })();

    function xmlEscape(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
    }

    function colLetter(colIdx) {
      let s = '';
      let n = colIdx + 1;
      while (n > 0) {
        const rem = (n - 1) % 26;
        s = String.fromCharCode(65 + rem) + s;
        n = Math.floor((n - 1) / 26);
      }
      return s;
    }

    function buildXlsxBlob(rows) {
      const headers = ["序号", "部署时间", "耗时", "状态", "服务器", "方式", "项目名称", "KV", "ENV", "子域名", "自定义域名", "CF域名", "源地址", "触发来源", "日志"];
      const allRows = [headers].concat(rows.map(r => headers.map(h => r[h] ?? "")));

      let sheetRowsXml = '';
      allRows.forEach((r, rIdx) => {
        const rowNum = rIdx + 1;
        let cellsXml = '';
        r.forEach((val, cIdx) => {
          const ref = colLetter(cIdx) + rowNum;
          const strVal = String(val ?? '');
          const styleAttr = rIdx === 0 ? ' s="1"' : ' s="2"';
          if (rIdx > 0 && cIdx === 0 && /^\\d+$/.test(strVal)) {
            cellsXml += '<c r="' + ref + '"' + styleAttr + '><v>' + strVal + '</v></c>';
          } else {
            cellsXml += '<c r="' + ref + '" t="inlineStr"' + styleAttr + '><is><t xml:space="preserve">' + xmlEscape(strVal) + '</t></is></c>';
          }
        });
        sheetRowsXml += '<row r="' + rowNum + '">' + cellsXml + '</row>';
      });

      const worksheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetData>' + sheetRowsXml + '</sheetData>' +
        '</worksheet>';

      const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="3">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' +
        '</cellXfs>' +
        '</styleSheet>';

      const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>';

      const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>';

      const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/relationships" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:main="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<main:sheets><main:sheet name="部署记录" sheetId="1" r:id="rId1"/></main:sheets>' +
        '</workbook>'.replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/relationships" ', '');

      const wbRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>';

      const enc = new TextEncoder();
      const entries = [
        { name: "[Content_Types].xml", data: enc.encode(contentTypesXml) },
        { name: "_rels/.rels", data: enc.encode(relsXml) },
        { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
        { name: "xl/_rels/workbook.xml.rels", data: enc.encode(wbRelsXml) },
        { name: "xl/styles.xml", data: enc.encode(stylesXml) },
        { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheetRowsXml ? worksheetXml : worksheetXml) }
      ];

      const localParts = [];
      const centralParts = [];
      let offset = 0;

      for (const entry of entries) {
        const nameBytes = enc.encode(entry.name);
        const dataBytes = entry.data;
        const sum = crc32(dataBytes);

        const localHeader = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(localHeader.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, 0, true);
        lv.setUint16(10, 0, true);
        lv.setUint16(12, 0, true);
        lv.setUint32(14, sum, true);
        lv.setUint32(18, dataBytes.length, true);
        lv.setUint32(22, dataBytes.length, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        localHeader.set(nameBytes, 30);

        localParts.push(localHeader, dataBytes);

        const centralHeader = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(centralHeader.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, 0, true);
        cv.setUint16(14, 0, true);
        cv.setUint32(16, sum, true);
        cv.setUint32(20, dataBytes.length, true);
        cv.setUint32(24, dataBytes.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);
        centralHeader.set(nameBytes, 46);

        centralParts.push(centralHeader);
        offset += localHeader.length + dataBytes.length;
      }

      const centralDirSize = centralParts.reduce((acc, p) => acc + p.length, 0);
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, entries.length, true);
      ev.setUint16(10, entries.length, true);
      ev.setUint32(12, centralDirSize, true);
      ev.setUint32(16, offset, true);
      ev.setUint16(20, 0, true);

      return new Blob(localParts.concat(centralParts, [eocd]), {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      });
    }

    document.getElementById('btnExportXlsx').addEventListener('click', function () {
      if (!recordsList.length) return alert('暂无可导出的部署记录');
      const rows = buildExportRows();
      const blob = buildXlsxBlob(rows);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'deploy_records_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.xlsx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });

    document.getElementById('btnExportRecordsJson').addEventListener('click', function () {
      if (!recordsList.length) return alert('暂无可导出的部署记录');
      const rows = buildExportRows();
      const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'deploy_records_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });

    document.getElementById('btnClearRecords').addEventListener('click', async function () {
      if (!confirm('确定要清空所有部署记录吗？此操作不可恢复。')) return;
      const res = await fetch('/api/records', { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        alert('部署记录已清空');
        loadRecords();
      } else {
        alert('清空失败: ' + (data.error || '未知错误'));
      }
    });

    loadRecords();
  </script>
</body></html>`;
}
