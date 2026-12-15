const CURRENT_VERSION = "1.7.202612151513"; // 当前版本号，置于顶部方便随时修改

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

    // 自动部署设置与规则 API
    if (path === "/api/autodeploy") {
      if (request.method === "GET") return handleGetAutoDeploy(env);
      if (request.method === "POST") return handleSaveAutoDeployRules(request, env);
    }
    if (path === "/api/autodeploy/settings" && request.method === "POST") {
      return handleSaveAutoDeploySettings(request, env);
    }
    if (path === "/api/autodeploy/run" && request.method === "POST") {
      return handleManualTriggerAutoDeploy(env);
    }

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

    // 页面路由
    if (path === "/" || path === "/index.html" || path === "/projects") {
      return new Response(getProjectDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/dashboard") {
      return new Response(getDashboardPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
    }
    if (path === "/autodeploy") {
      return new Response(getAutoDeployPage(), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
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

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAutoDeployCheck(env, false));
  }
};

// ==================== 常量 ====================
const DEFAULT_WORKER_CODE_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/_worker.js";
const DEFAULT_PAGES_ZIP_URL = "https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/worker.zip";
const ACCOUNTS_KEY = "accounts";
const DEPLOY_RECORDS_KEY = "deploy_records";
const AUTO_DEPLOY_KEY = "auto_deploy_config";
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

// ==================== 自动部署配置存储与源码指纹侦测 ====================
async function getAutoDeployData(env) {
  try {
    const raw = await env.KV.get(AUTO_DEPLOY_KEY);
    if (!raw) {
      return {
        enabled: false,
        intervalMinutes: 30,
        lastCheckAt: 0,
        lastCheckTimeStr: "",
        tasks: [],
        hashes: {}
      };
    }
    const parsed = JSON.parse(raw);
    const interval = Math.max(1, parseInt(parsed.intervalMinutes, 10) || 30);
    return {
      enabled: parsed.enabled === true,
      intervalMinutes: interval,
      lastCheckAt: Number(parsed.lastCheckAt) || 0,
      lastCheckTimeStr: String(parsed.lastCheckTimeStr || ""),
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      hashes: (parsed.hashes && typeof parsed.hashes === "object") ? parsed.hashes : {}
    };
  } catch {
    return {
      enabled: false,
      intervalMinutes: 30,
      lastCheckAt: 0,
      lastCheckTimeStr: "",
      tasks: [],
      hashes: {}
    };
  }
}

async function saveAutoDeployData(env, autoData) {
  await env.KV.put(AUTO_DEPLOY_KEY, JSON.stringify(autoData));
}

async function computeSourceFingerprint(type, resolvedUrl) {
  const t = String(type || "").toLowerCase();
  if (t === "worker") {
    const res = await fetchWithTimeout(resolvedUrl, {}, 15000);
    if (!res.ok) throw new Error(`拉取 Worker 源码失败: HTTP ${res.status}`);
    const text = await res.text();
    if (!text || !text.trim()) throw new Error("拉取到的 Worker 源码为空");
    const normalized = text.replace(/\r\n/g, "\n");
    const bytes = new TextEncoder().encode(normalized);
    return await sha256Hex(bytes);
  } else {
    const res = await fetchWithTimeout(resolvedUrl, {}, 30000);
    if (!res.ok) throw new Error(`下载 Pages ZIP 失败: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) throw new Error("下载到的 Pages ZIP 为空");
    const files = await extractZip(buf);
    files.sort((a, b) => a.path.localeCompare(b.path));
    const manifestLines = [];
    for (const f of files) {
      const fHash = await sha256Hex(f.data);
      manifestLines.push(`${f.path}:${f.data.length}:${fHash}`);
    }
    const manifestBytes = new TextEncoder().encode(manifestLines.join("\n"));
    return await sha256Hex(manifestBytes);
  }
}

async function handleGetAutoDeploy(env) {
  const autoData = await getAutoDeployData(env);
  return new Response(JSON.stringify({ success: true, ...autoData }), {
    headers: { "Content-Type": "application/json" }
  });
}

async function handleSaveAutoDeploySettings(request, env) {
  try {
    const body = await request.json();
    const autoData = await getAutoDeployData(env);
    if (typeof body.enabled === "boolean") autoData.enabled = body.enabled;
    if (body.intervalMinutes !== undefined) {
      const mins = parseInt(body.intervalMinutes, 10);
      autoData.intervalMinutes = isNaN(mins) || mins < 1 ? 30 : mins;
    }
    await saveAutoDeployData(env, autoData);
    return new Response(JSON.stringify({
      success: true,
      enabled: autoData.enabled,
      intervalMinutes: autoData.intervalMinutes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

async function handleSaveAutoDeployRules(request, env) {
  try {
    const body = await request.json();
    const rawTasks = Array.isArray(body.tasks) ? body.tasks : [];
    const autoData = await getAutoDeployData(env);
    const stored = await getStoredData(env);
    const prefix = stored.defaultPrefix || "";

    const cleanedTasks = rawTasks.map(t => ({
      type: String(t.type || "worker").toLowerCase() === "page" ? "page" : "worker",
      projId: String(t.projId || "").trim(),
      projName: String(t.projName || "").trim(),
      kvs: normalizeKvConfigs(t.kvs, t.kvName, t.kvAction, t.kvBinding),
      envs: Array.isArray(t.envs) ? t.envs.filter(e => e && e.name) : [],
      subdomain: String(t.subdomain || "").trim(),
      codeUrl: String(t.codeUrl || "").trim(),
      accountIdentifiers: Array.from(new Set(Array.isArray(t.accountIdentifiers) ? t.accountIdentifiers.filter(Boolean) : []))
    })).filter(t => t.projId && t.accountIdentifiers.length > 0);

    // 为新加入的任务初始化当前源码指纹作为基线，避免首次保存后立即误判为变更
    const nextHashes = { ...(autoData.hashes || {}) };
    const initLogs = [];
    for (const task of cleanedTasks) {
      const projList = task.type === "worker" ? stored.workerProjects : stored.pageProjects;
      const latestProj = projList.find(p => p.id === task.projId) || {};
      const rawSrc = task.codeUrl || latestProj.codeUrl || (task.type === "worker" ? DEFAULT_WORKER_CODE_URL : DEFAULT_PAGES_ZIP_URL);
      const resolvedUrl = processSourceUrl(rawSrc === "default" ? (task.type === "worker" ? DEFAULT_WORKER_CODE_URL : DEFAULT_PAGES_ZIP_URL) : rawSrc, prefix);
      const fpKey = `${task.type}:${task.projId}:${resolvedUrl}`;
      if (!nextHashes[fpKey]) {
        try {
          const fp = await computeSourceFingerprint(task.type, resolvedUrl);
          nextHashes[fpKey] = fp;
          initLogs.push(`[基线已记录] ${task.projName} (${resolvedUrl}) -> ${fp.slice(0, 12)}...`);
        } catch (err) {
          initLogs.push(`[警告] ${task.projName} 初次获取指纹失败，将在下次侦测时重试: ${err.message}`);
        }
      } else {
        initLogs.push(`[已存在基线] ${task.projName} -> ${nextHashes[fpKey].slice(0, 12)}...`);
      }
    }

    autoData.tasks = cleanedTasks;
    autoData.hashes = nextHashes;
    await saveAutoDeployData(env, autoData);

    return new Response(JSON.stringify({
      success: true,
      tasks: cleanedTasks,
      logs: initLogs,
      enabled: autoData.enabled,
      intervalMinutes: autoData.intervalMinutes
    }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: e.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}

async function handleManualTriggerAutoDeploy(env) {
  const result = await runAutoDeployCheck(env, true);
  return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
}

async function runAutoDeployCheck(env, forceRun = false) {
  const logs = [];
  const log = (msg) => logs.push(msg);

  try {
    const autoData = await getAutoDeployData(env);
    if (!forceRun && !autoData.enabled) {
      return { success: true, skipped: true, reason: "全局自动部署开关已关闭", logs: ["[跳过] 全局自动部署开关已关闭"] };
    }

    const now = Date.now();
    const intervalMs = Math.max(1, autoData.intervalMinutes || 30) * 60 * 1000;
    // 预留 15 秒误差，兼容 Cloudflare Cron 触发的微小秒级抖动
    if (!forceRun && autoData.lastCheckAt > 0 && (now - autoData.lastCheckAt) < (intervalMs - 15000)) {
      return { success: true, skipped: true, reason: "未到设定侦测间隔", logs: ["[跳过] 未到设定侦测间隔"] };
    }

    autoData.lastCheckAt = now;
    autoData.lastCheckTimeStr = formatBeijingTime(new Date(now));

    if (!autoData.tasks || autoData.tasks.length === 0) {
      await saveAutoDeployData(env, autoData);
      return { success: true, skipped: false, deployedCount: 0, logs: ["[提示] 未配置任何自动部署项目"] };
    }

    const stored = await getStoredData(env);
    const prefix = stored.defaultPrefix || "";
    const fpCache = new Map();
    let deployedCount = 0;

    log(`[自动部署侦测] 时间: ${autoData.lastCheckTimeStr} | 任务数: ${autoData.tasks.length}`);

    for (const task of autoData.tasks) {
      const projList = task.type === "worker" ? stored.workerProjects : stored.pageProjects;
      const latestProj = projList.find(p => p.id === task.projId);
      const projName = task.projName || (latestProj ? latestProj.name : "");
      if (!projName) {
        log(`[跳过] 未找到项目 (${task.projId})`);
        continue;
      }

      const rawCodeUrl = (task.codeUrl && task.codeUrl.trim())
        ? task.codeUrl.trim()
        : (latestProj && latestProj.codeUrl ? latestProj.codeUrl.trim() : "default");

      const effectiveSource = rawCodeUrl === "default"
        ? (task.type === "worker" ? DEFAULT_WORKER_CODE_URL : DEFAULT_PAGES_ZIP_URL)
        : processSourceUrl(rawCodeUrl, prefix);

      const fpKey = `${task.type}:${task.projId}:${effectiveSource}`;
      let currentFp = "";
      try {
        if (fpCache.has(fpKey)) {
          currentFp = fpCache.get(fpKey);
        } else {
          currentFp = await computeSourceFingerprint(task.type, effectiveSource);
          fpCache.set(fpKey, currentFp);
        }
      } catch (err) {
        log(`[错误] 项目 [${projName}] 侦测源码失败 (${effectiveSource}): ${err.message}`);
        continue;
      }

      const prevFp = autoData.hashes[fpKey] || "";
      if (!prevFp) {
        autoData.hashes[fpKey] = currentFp;
        log(`[基线] 项目 [${projName}] 初次记录指纹: ${currentFp.slice(0, 12)}...`);
        continue;
      }

      if (prevFp === currentFp) {
        log(`[无变更] 项目 [${projName}] 源码未更新 (${currentFp.slice(0, 12)}...)`);
        continue;
      }

      log(`[发现更新] 项目 [${projName}] 源码已变化 (${prevFp.slice(0, 8)} -> ${currentFp.slice(0, 8)})，开始自动部署到 ${task.accountIdentifiers.length} 台服务器...`);

      const kvs = (task.kvs && task.kvs.length > 0)
        ? task.kvs
        : (latestProj ? normalizeKvConfigs(latestProj.kvs, latestProj.kvName, latestProj.kvAction, latestProj.kvBinding) : []);
      const firstKv = kvs[0] || { binding: "", name: "", action: "keep" };
      const envs = (task.envs && task.envs.length > 0)
        ? task.envs
        : (latestProj && Array.isArray(latestProj.envs) ? latestProj.envs : []);
      const subdomain = task.subdomain !== undefined && task.subdomain !== ""
        ? task.subdomain
        : (latestProj ? (latestProj.subdomain || "") : "");

      let allTargetsOk = true;
      for (const accIden of task.accountIdentifiers) {
        const acc = stored.accounts.find(a => a.identifier === accIden || a.accountId === accIden);
        if (!acc) {
          log(`  - [跳过] 未找到目标服务器: ${accIden}`);
          allTargetsOk = false;
          continue;
        }

        const startTime = Date.now();
        const activeToken = getActiveApiToken(acc);
        const visibleDomSet = new Set((acc.customDomains || []).filter(d => d && d.show && d.domain).map(d => d.domain.trim().toLowerCase()));
        const selectedDoms = Array.isArray(acc.selectedDomains) && acc.selectedDomains.length > 0
          ? acc.selectedDomains.filter(d => visibleDomSet.has(String(d).trim().toLowerCase()))
          : Array.from(visibleDomSet);
        const fullDomains = buildFullCustomDomains(subdomain, selectedDoms);
        const accCfEnabled = acc.cfDomain === true;
        const serverDisplay = `${acc.identifier}${acc.description ? ' - ' + acc.description : ''} (${acc.accountId})`;

        const result = await deployByType(
          task.type,
          acc.accountId,
          activeToken,
          firstKv.name,
          projName,
          effectiveSource,
          firstKv.action,
          envs,
          firstKv.binding,
          fullDomains,
          accCfEnabled,
          kvs
        );

        const boundDomainsStr = Array.isArray(result.customDomains) ? result.customDomains.join(", ") : "";
        await appendDeployRecord(env, {
          time: formatBeijingTime(),
          status: result.success ? "成功" : "失败",
          server: serverDisplay,
          method: task.type === "worker" ? "Worker" : "Pages",
          projectName: projName,
          kvItems: result.kvItems || [],
          envItems: result.envItems || [],
          subdomain: subdomain || "",
          customDomains: boundDomainsStr,
          cfDomain: result.cfDomain || "",
          sourceUrl: result.resolvedSourceUrl || effectiveSource,
          triggerSource: "自动部署",
          duration: `${((Date.now() - startTime) / 1000).toFixed(1)}s`,
          logs: result.logs || []
        });

        if (result.success) {
          deployedCount++;
          log(`  - [成功] ${projName} -> ${acc.identifier}`);
        } else {
          allTargetsOk = false;
          log(`  - [失败] ${projName} -> ${acc.identifier}: ${result.error || "未知错误"}`);
        }
      }

      // 全部目标服务器部署成功后更新指纹，若某台失败则保留旧指纹以便下次继续补发
      if (allTargetsOk) {
        autoData.hashes[fpKey] = currentFp;
      }
    }

    await saveAutoDeployData(env, autoData);
    log(`[侦测结束] 本轮共完成 ${deployedCount} 项自动部署`);
    return { success: true, skipped: false, deployedCount, logs };
  } catch (err) {
    log(`[异常] 自动部署侦测异常: ${err.message}`);
    return { success: false, error: err.message, logs };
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
    if (Array.isArray(body.accounts)) data.accounts = body.accounts;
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
    { key: "dashboard", href: "/dashboard", label: "☣️ 机房部署" },
    { key: "autodeploy", href: "/autodeploy", label: "⚡ 自动部署" },
    { key: "single", href: "/single", label: "🚀 单独部署" },
    { key: "records", href: "/records", label: "📋 部署记录" },
    { key: "accounts", href: "/accounts", label: "⚙️ 系统设置" },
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
        <h4>一、页面导航结构（共 7 个核心入口）</h4>
        <ul>
          <li><strong>1. 📦 项目部署（默认主页 /）</strong>：以“项目”为视角进行跨服务器批量分发部署。</li>
          <li><strong>2. ☣️ 机房部署（/dashboard）</strong>：以“服务器组”为视角批量部署，支持查看 24 小时 Cloudflare 请求额度进度条。</li>
          <li><strong>3. ⚡ 自动部署（/autodeploy）</strong>：参照“项目部署”勾选项目与服务器，点击“设置自动部署”保存规则，后台按设定“侦测频率”检测源码变更并自动部署，日志写入“部署记录”。</li>
          <li><strong>4. 🚀 单独部署（/single）</strong>：无需预先保存配置，直接填写参数单次部署 Worker 或 Pages。</li>
          <li><strong>5. 📋 部署记录（/records）</strong>：自动记录每次部署的耗时、状态、变更详情与日志，支持搜索、筛选、导出 JSON/XLSX。</li>
          <li><strong>6. ⚙️ 系统设置（/accounts）</strong>：管理服务器组、Worker/Pages 项目、项目分组、绑定服务器、缺省地址前缀与自动部署全局开关/侦测频率。</li>
          <li><strong>7. 🚪 退出登录（/logout）</strong>：清除当前浏览器登录会话 Cookie。</li>
        </ul>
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
          alert('无法定位部署账户，请先在【系统设置】中配置相关 AccountID 及 Token。');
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
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>项目部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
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
      ${renderPageHeader("📦 项目部署")}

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
          container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:20px 0;">暂无可部署项目，请先前往“系统设置”添加并显示项目。</p>';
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

// ==================== 机房部署页面（原“常用部署”） ====================
function getDashboardPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>机房部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .account-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: #fff; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
    .account-header { background: #fafbfc; padding: 12px 16px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; user-select: none; transition: 0.2s; }
    .account-header:hover { background: #f1f2f6; }
    .account-name { font-size: 14px; font-weight: 600; color: #1e293b; }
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
      ${renderPageHeader("☣️ 机房部署清单")}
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
            triggerSource: '机房部署'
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

// ==================== 自动部署页面（/autodeploy） ====================
function getAutoDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>自动部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .status-banner {
      display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
      padding: 12px 14px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; margin-bottom: 14px; font-size: 12.5px; color: #334155;
    }
    .status-pill-on { background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .status-pill-off { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; padding: 2px 8px; border-radius: 999px; font-weight: 600; }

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
    .auto-active-tag { font-size: 11px; padding: 1px 7px; border-radius: 4px; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-weight: 600; }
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

    .btn-row-auto { display: flex; gap: 10px; margin-top: 15px; flex-wrap: wrap; }
    .deploy-btn { flex: 2; min-width: 200px; padding: 12px; font-size: 15px; }
    .run-now-btn { flex: 1; min-width: 160px; padding: 12px; font-size: 14px; background: #3b82f6; color: #fff; }
    .run-now-btn:hover { background: #2563eb; transform: translateY(-1px); }

    @media (max-width: 860px) {
      .three-cards-grid { grid-template-columns: 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("⚡ 自动部署")}

      <div id="autoStatusBanner" class="status-banner">
        <div>正在加载自动部署状态...</div>
      </div>

      <div id="projectGroupsContainer"></div>

      <div class="btn-row-auto">
        <button id="btnSetAutoDeploy" class="btn-primary deploy-btn">⚙️ 设置自动部署</button>
        <button id="btnRunAutoNow" type="button" class="run-now-btn">🔍 立即侦测一次</button>
      </div>

      <div style="margin-top: 15px;">
        <label style="display:block; font-size:13px; font-weight:500; margin-bottom:6px; color:#475569;">自动部署日志</label>
        <textarea id="logOutput" readonly placeholder="设置自动部署与侦测执行日志将在此输出..."></textarea>
      </div>

      ${renderNavAndFooter("autodeploy")}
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
      let autoConfig = { enabled: false, intervalMinutes: 30, lastCheckTimeStr: '', tasks: [] };
      const expandedGroups = new Set();
      const autoCheckedOnExpandGroups = new Set();
      const expandedProjectNodes = new Set();

      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text == null ? '' : String(text);
        return div.innerHTML;
      }

      function renderStatusBanner() {
        const banner = document.getElementById('autoStatusBanner');
        const pill = autoConfig.enabled
          ? '<span class="status-pill-on">● 全局自动部署：已开启</span>'
          : '<span class="status-pill-off">○ 全局自动部署：已关闭</span>';
        const freqText = '侦测频率：<b>' + (autoConfig.intervalMinutes || 30) + '</b> 分钟';
        const savedCount = '已配置规则：<b>' + ((autoConfig.tasks || []).length) + '</b> 项';
        const lastCheck = autoConfig.lastCheckTimeStr ? ('上次侦测：' + escapeHtml(autoConfig.lastCheckTimeStr)) : '尚未执行过侦测';
        banner.innerHTML =
          '<div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">' + pill + '<span>' + freqText + '</span><span>' + savedCount + '</span></div>' +
          '<div style="color:#64748b; font-size:12px;">' + lastCheck + '</div>';
      }

      function getSavedTaskForProject(type, projId) {
        return (autoConfig.tasks || []).find(t => t.type === type && t.projId === projId) || null;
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

      function getUsedDomainsForAccount(acc) {
        if (!acc) return [];
        const allDomObjs = Array.isArray(acc.customDomains) ? acc.customDomains : [];
        const visibleSet = new Set(allDomObjs.filter(d => d && d.show === true && d.domain).map(d => d.domain.trim().toLowerCase()));
        const selected = Array.isArray(acc.selectedDomains) ? acc.selectedDomains : [];
        const used = selected.map(s => String(s || '').trim().toLowerCase()).filter(d => d && visibleSet.has(d));
        if (used.length > 0) return Array.from(new Set(used));
        if (acc.domain) return Array.from(new Set(String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean)));
        return [];
      }

      function isAccountBoundToProject(acc, type, projId) {
        if (!acc) return false;
        if (type === 'worker') return Array.isArray(acc.attachedWorkers) && acc.attachedWorkers.includes(projId);
        return Array.isArray(acc.attachedPages) && acc.attachedPages.includes(projId);
      }

      function getShownEntries() {
        const entries = [];
        allWorkerProjects.forEach(w => { if (w && w.show !== false) entries.push({ type: 'worker', proj: w }); });
        allPageProjects.forEach(p => { if (p && p.show !== false) entries.push({ type: 'page', proj: p }); });
        return entries;
      }

      function buildSections() {
        const shownEntries = getShownEntries();
        const shownMap = new Map();
        shownEntries.forEach(e => shownMap.set(e.type + ':' + e.proj.id, e));

        const sections = [];
        (allProjectGroups || []).forEach(grp => {
          const items = [];
          (grp.workerIds || []).forEach(id => { const found = shownMap.get('worker:' + id); if (found) items.push(found); });
          (grp.pageIds || []).forEach(id => { const found = shownMap.get('page:' + id); if (found) items.push(found); });
          if (items.length > 0) {
            sections.push({ key: 'grp:' + grp.id, title: '📦 ' + (grp.name || '未命名分组'), isAll: false, items });
          }
        });

        sections.push({ key: 'all_projects', title: '🗂️ 全部项目', isAll: true, items: shownEntries });
        return sections;
      }

      function renderServerCheckboxItem(acc, accIdx, sectionKey, type, projId, bindStatus, isChecked) {
        const isHidden = acc.show === false;
        const usedDoms = getUsedDomainsForAccount(acc);
        const infoParts = [];
        if (acc.description) infoParts.push(acc.description);
        if (usedDoms.length > 0) infoParts.push('域名: ' + usedDoms.join(', '));
        infoParts.push('CF域名: ' + (acc.cfDomain === true ? '开启' : '关闭'));

        return '<label class="srv-check-item">' +
          '<input type="checkbox" class="pdep-srv-cb" ' + (isChecked ? 'checked ' : '') +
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
        const savedTask = getSavedTaskForProject(type, proj.id);
        const isAutoEnabled = !!savedTask;

        const kvList = (savedTask && Array.isArray(savedTask.kvs) && savedTask.kvs.length > 0)
          ? savedTask.kvs
          : extractProjectKvs(proj);
        const envList = (savedTask && Array.isArray(savedTask.envs) && savedTask.envs.length > 0)
          ? savedTask.envs
          : (Array.isArray(proj.envs) ? proj.envs.filter(e => e && e.name) : []);
        const subVal = savedTask ? (savedTask.subdomain || '') : (proj.subdomain || '');
        const srcVal = savedTask ? (savedTask.codeUrl || '') : (proj.codeUrl || '');

        const boundAccs = [];
        const unboundAccs = [];
        allAccounts.forEach((acc, idx) => {
          if (isAccountBoundToProject(acc, type, proj.id)) boundAccs.push({ acc, idx });
          else unboundAccs.push({ acc, idx });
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
          ? boundAccs.map(({ acc, idx }) => {
              const checked = savedTask ? savedTask.accountIdentifiers.includes(acc.identifier) : false;
              return renderServerCheckboxItem(acc, idx, section.key, type, proj.id, 'bound', checked);
            }).join('')
          : '<div style="font-size:12px; color:#94a3b8; padding:8px 0; text-align:center;">暂无已绑定服务器</div>';

        const unboundHtml = unboundAccs.length > 0
          ? unboundAccs.map(({ acc, idx }) => {
              const checked = savedTask ? savedTask.accountIdentifiers.includes(acc.identifier) : false;
              return renderServerCheckboxItem(acc, idx, section.key, type, proj.id, 'unbound', checked);
            }).join('')
          : '<div style="font-size:12px; color:#94a3b8; padding:8px 0; text-align:center;">暂无未绑定服务器</div>';

        const boundAllChecked = boundAccs.length > 0 && boundAccs.every(({ acc }) => savedTask ? savedTask.accountIdentifiers.includes(acc.identifier) : false);
        const unboundAllChecked = unboundAccs.length > 0 && unboundAccs.every(({ acc }) => savedTask ? savedTask.accountIdentifiers.includes(acc.identifier) : false);

        return '<div class="proj-node" data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" data-unique-id="' + escapeHtml(uniqueId) + '">' +
          '<div class="proj-node-header">' +
            '<div class="proj-node-left">' +
              '<input type="checkbox" class="pdep-proj-cb" ' + (isAutoEnabled ? 'checked ' : '') + 'data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '">' +
              '<span class="type-pill ' + (type === 'worker' ? 'w' : 'p') + '">' + (type === 'worker' ? 'Worker' : 'Pages') + '</span>' +
              '<span class="proj-name-title">' + escapeHtml(proj.name) + '</span>' +
              (isAutoEnabled ? '<span class="auto-active-tag">自动部署中 (' + savedTask.accountIdentifiers.length + '服)</span>' : '') +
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
                  '<input type="text" class="mini-input pdep-subdomain" placeholder="如：abc（留空不绑定自定义域）" value="' + escapeHtml(subVal) + '">' +
                '</div>' +
                '<div style="margin-bottom:4px;">' +
                  '<span class="mini-label">' + (type === 'worker' ? '代码源地址' : 'ZIP 文件地址') + '</span>' +
                  '<input type="text" class="mini-input pdep-source" placeholder="留空使用默认源或缺省前缀" value="' + escapeHtml(srcVal) + '">' +
                '</div>' +
                '<button type="button" class="mini-save-btn pdep-save-proj-edit" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '">💾 保存项目详情修改</button>' +
              '</div>' +
              '<div class="detail-subcard">' +
                '<div class="detail-subcard-title">' +
                  '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:13px;">' +
                    '<input type="checkbox" class="pdep-card-select-all" ' + (boundAllChecked ? 'checked ' : '') + 'data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" data-bind-status="bound"> 🟢 2. 已绑定服务器' +
                  '</label>' +
                  '<span style="font-size:11px; color:#047857;">' + boundAccs.length + '</span>' +
                '</div>' +
                '<div class="srv-check-list">' + boundHtml + '</div>' +
              '</div>' +
              '<div class="detail-subcard">' +
                '<div class="detail-subcard-title">' +
                  '<label style="display:flex; align-items:center; margin:0; cursor:pointer; font-size:13px;">' +
                    '<input type="checkbox" class="pdep-card-select-all" ' + (unboundAllChecked ? 'checked ' : '') + 'data-section="' + escapeHtml(section.key) + '" data-type="' + type + '" data-proj-id="' + escapeHtml(proj.id) + '" data-bind-status="unbound"> ⚪ 3. 未绑定服务器' +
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
          container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:20px 0;">暂无可选项目，请先前往“系统设置”添加并显示项目。</p>';
          return;
        }

        container.innerHTML = sections.map(sec => {
          const isSecOpen = expandedGroups.has(sec.key);
          const badgeCls = sec.isAll ? 'group-badge all-badge' : 'group-badge';
          const allSecChecked = sec.items.length > 0 && sec.items.every(e => !!getSavedTaskForProject(e.type, e.proj.id));
          return '<div class="group-section" data-section="' + escapeHtml(sec.key) + '">' +
            '<div class="group-header">' +
              '<div class="group-header-left">' +
                '<input type="checkbox" class="pdep-sec-cb" ' + (allSecChecked ? 'checked ' : '') + 'data-section="' + escapeHtml(sec.key) + '">' +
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
          btn.addEventListener('click', function () { this.closest('.mini-row').remove(); });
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
              kvs: edited.kvs, kvBinding: edited.kvBinding, kvName: edited.kvName, kvAction: edited.kvAction,
              envs: edited.envs, subdomain: edited.subdomain, codeUrl: edited.codeUrl
            };
            const res = await fetch('/api/projects', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ workerProjects: allWorkerProjects, pageProjects: allPageProjects, projectGroups: allProjectGroups })
            });
            const data = await res.json();
            alert(data.success ? '✅ 项目详情已保存！' : ('❌ 保存失败: ' + (data.error || '未知错误')));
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

        return { ...baseProj, kvs, kvBinding: firstKv.binding, kvName: firstKv.name, kvAction: firstKv.action, envs, subdomain, codeUrl };
      }

      document.getElementById('btnSetAutoDeploy').addEventListener('click', async function () {
        const btn = this;
        const output = document.getElementById('logOutput');
        const checkedProjCbs = Array.from(document.querySelectorAll('.pdep-proj-cb:checked'));

        const tasks = [];
        const seenProj = new Set();

        for (const pcb of checkedProjCbs) {
          const type = pcb.dataset.type;
          const projId = pcb.dataset.projId;
          const key = type + ':' + projId;
          if (seenProj.has(key)) continue;
          seenProj.add(key);

          const nodeEl = pcb.closest('.proj-node');
          const editedProj = readEditedProjectFromNode(nodeEl, type, projId);
          if (!editedProj) continue;

          const checkedSrvCbs = Array.from(nodeEl.querySelectorAll('.pdep-srv-cb:checked'));
          const accIdentifiers = [];
          const seenAcc = new Set();
          checkedSrvCbs.forEach(scb => {
            const accIdx = parseInt(scb.dataset.accIdx);
            const acc = allAccounts[accIdx];
            if (!acc || seenAcc.has(acc.identifier)) return;
            seenAcc.add(acc.identifier);
            accIdentifiers.push(acc.identifier);
          });

          if (accIdentifiers.length > 0) {
            tasks.push({
              type,
              projId,
              projName: editedProj.name,
              kvs: editedProj.kvs,
              kvBinding: editedProj.kvBinding,
              kvName: editedProj.kvName,
              kvAction: editedProj.kvAction,
              envs: editedProj.envs,
              subdomain: editedProj.subdomain,
              codeUrl: editedProj.codeUrl,
              accountIdentifiers: accIdentifiers
            });
          }
        }

        btn.disabled = true;
        output.value = '正在保存自动部署设置并初始化源码指纹...\\n';
        output.scrollTop = output.scrollHeight;

        try {
          const res = await fetch('/api/autodeploy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tasks })
          });
          const data = await res.json();
          if (data.success) {
            autoConfig.enabled = data.enabled === true;
            autoConfig.intervalMinutes = data.intervalMinutes || 30;
            autoConfig.tasks = data.tasks || tasks;
            renderStatusBanner();
            renderSections();
            output.value += (data.logs || []).join('\\n') + '\\n';
            output.value += '\\n✅ 自动部署规则已保存（共 ' + autoConfig.tasks.length + ' 项）。' +
              (autoConfig.enabled ? '全局自动部署已开启，将按每 ' + autoConfig.intervalMinutes + ' 分钟侦测源码变更。' : '提示：当前【系统设置 -> 自动部署设置】全局开关处于关闭状态，开启后才会自动执行。') + '\\n';
          } else {
            output.value += '[错误] 保存失败: ' + (data.error || '未知错误') + '\\n';
          }
        } catch (err) {
          output.value += '[异常] ' + err.message + '\\n';
        } finally {
          output.scrollTop = output.scrollHeight;
          btn.disabled = false;
        }
      });

      document.getElementById('btnRunAutoNow').addEventListener('click', async function () {
        const btn = this;
        const output = document.getElementById('logOutput');
        btn.disabled = true;
        output.value = '正在立即执行一次源码侦测...\\n';
        output.scrollTop = output.scrollHeight;
        try {
          const res = await fetch('/api/autodeploy/run', { method: 'POST' });
          const data = await res.json();
          output.value += (data.logs || []).join('\\n') + '\\n';
          await initAutoDeployPage();
        } catch (err) {
          output.value += '[异常] ' + err.message + '\\n';
        } finally {
          output.scrollTop = output.scrollHeight;
          btn.disabled = false;
        }
      });

      async function initAutoDeployPage() {
        const [accRes, autoRes] = await Promise.all([fetch('/api/accounts'), fetch('/api/autodeploy')]);
        const accData = await accRes.json();
        const autoData = await autoRes.json();
        if (accData.success) {
          allAccounts = accData.accounts || [];
          allWorkerProjects = accData.workerProjects || [];
          allPageProjects = accData.pageProjects || [];
          allProjectGroups = Array.isArray(accData.projectGroups) ? accData.projectGroups : [];
        }
        if (autoData.success) {
          autoConfig = {
            enabled: autoData.enabled === true,
            intervalMinutes: autoData.intervalMinutes || 30,
            lastCheckTimeStr: autoData.lastCheckTimeStr || '',
            tasks: Array.isArray(autoData.tasks) ? autoData.tasks : []
          };
        }
        renderStatusBanner();
        renderSections();
      }

      initAutoDeployPage();
    })();
  </script>
</body></html>`;
}
// ==================== 单独部署页面 ====================
function getSingleDeployPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>单独部署 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .form-group { margin-bottom: 14px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .radio-group { display: flex; gap: 20px; align-items: center; padding: 4px 0; }
    .radio-label { display: inline-flex; align-items: center; cursor: pointer; font-size: 13px; margin-bottom: 0; }
    .env-row { display: flex; gap: 8px; margin-bottom: 8px; align-items: center; }
    .env-row input { flex: 2; padding: 8px 10px !important; font-size: 12px !important; }
    .env-row select { flex: 1; padding: 8px 6px !important; font-size: 12px !important; }
    .remove-env-btn { background: #ef4444; color: #fff; border: none; border-radius: 6px; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; font-size: 12px; }
    .remove-env-btn:hover { background: #dc2626; }
    .add-env-btn { background: #e2e8f0; color: #475569; border: none; border-radius: 6px; padding: 6px 12px; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; margin-top: 2px; }
    .add-env-btn:hover { background: #cbd5e1; }
    .cf-monitor-box { display: none; margin-bottom: 10px; padding: 10px 12px; border-radius: 8px; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-size: 12px; line-height: 1.6; word-break: break-all; }
    .cf-monitor-box.active { display: block; }
    .deploy-btn { width: 100%; padding: 12px; font-size: 15px; margin-top: 10px; }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("🚀 单独部署")}
      <div class="form-group">
        <label>部署方式</label>
        <div class="radio-group">
          <label class="radio-label"><input type="radio" name="deployType" value="worker" checked> Worker</label>
          <label class="radio-label"><input type="radio" name="deployType" value="pages"> Pages</label>
        </div>
      </div>
      <div class="form-group"><label>Account ID</label><input type="text" id="accountId" placeholder="32位账户 ID" required></div>
      <div class="form-group">
        <label>API Token</label>
        <div class="pwd-wrap">
          <input type="password" id="apiToken" placeholder="具备编辑权限的 Token" required>
          <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
        </div>
      </div>
      <div class="form-group"><label id="projectNameLabel">Worker 名称</label><input type="text" id="projectName" placeholder="如 my-worker" required></div>
      <div class="form-group">
        <label>绑定 KV（可选）</label>
        <div style="display:flex; gap:8px; align-items:center;">
          <input type="text" id="kvBinding" placeholder="KV 变量名(如KV)" style="flex:2;">
          <input type="text" id="kvName" placeholder="KV 仓库名" style="flex:2.5;">
          <select id="kvAction" disabled style="flex:1;"><option value="keep">保留</option><option value="clear">清空</option></select>
        </div>
      </div>
      <div class="form-group">
        <label>环境变量 (ENV)（可选）</label>
        <div id="singleEnvList"></div>
        <button type="button" id="addSingleEnvBtn" class="add-env-btn">➕ 添加环境变量</button>
      </div>
      <div class="form-group"><label id="sourceUrlLabel">代码源地址（可选）</label><input type="text" id="sourceUrl" placeholder="默认使用预设"></div>
      <button id="btnDeploy" class="btn-primary deploy-btn">🚀 立即部署</button>
      <div style="margin-top: 20px;">
        <div id="cfMonitorBox" class="cf-monitor-box"></div>
        <textarea id="logOutput" readonly placeholder="部署日志输出..."></textarea>
      </div>
      ${renderNavAndFooter("single")}
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    document.querySelectorAll('input[name="deployType"]').forEach(r => {
      r.addEventListener('change', e => {
        const isW = e.target.value === 'worker';
        document.getElementById('projectNameLabel').textContent = isW ? 'Worker 名称' : 'Pages 项目名称';
        document.getElementById('projectName').placeholder = isW ? '如 my-worker' : '如 my-pages';
        document.getElementById('sourceUrlLabel').textContent = isW ? '代码源地址（可选）' : 'ZIP 文件地址（可选）';
      });
    });

    const kvInput = document.getElementById('kvName');
    const kvActionSelect = document.getElementById('kvAction');
    kvInput.addEventListener('input', () => {
      kvActionSelect.disabled = !kvInput.value.trim();
    });

    function addSingleEnvRow(name = '', val = '', action = 'keep') {
      const list = document.getElementById('singleEnvList');
      const div = document.createElement('div');
      div.className = 'env-row';
      div.innerHTML = '<input type="text" class="e-name" placeholder="变量名(如API_KEY)" value="' + name.replace(/"/g, '&quot;') + '">' +
                      '<input type="text" class="e-val" placeholder="变量值" value="' + val.replace(/"/g, '&quot;') + '">' +
                      '<select class="e-act"><option value="keep" ' + (action === 'keep' ? 'selected' : '') + '>同名保留原值</option><option value="replace" ' + (action === 'replace' ? 'selected' : '') + '>同名使用新值</option></select>' +
                      '<button type="button" class="remove-env-btn" title="删除">✖</button>';
      div.querySelector('.remove-env-btn').addEventListener('click', () => div.remove());
      list.appendChild(div);
    }
    document.getElementById('addSingleEnvBtn').addEventListener('click', () => addSingleEnvRow());

    document.getElementById('btnDeploy').addEventListener('click', async function() {
      const btn = this, output = document.getElementById('logOutput'), cfBox = document.getElementById('cfMonitorBox');
      const type = document.querySelector('input[name="deployType"]:checked').value;
      const accountId = document.getElementById('accountId').value.trim();
      const apiToken = document.getElementById('apiToken').value.trim();
      const kvBinding = document.getElementById('kvBinding').value.trim();
      const kvName = kvInput.value.trim();
      const kvAction = kvActionSelect.value;
      const projectName = document.getElementById('projectName').value.trim();
      const sourceUrl = document.getElementById('sourceUrl').value.trim();

      const envs = [];
      document.querySelectorAll('#singleEnvList .env-row').forEach(row => {
        const name = row.querySelector('.e-name').value.trim();
        const value = row.querySelector('.e-val').value.trim();
        const action = row.querySelector('.e-act').value;
        if (name) envs.push({ name, value, action });
      });

      if (!accountId || !apiToken || !projectName) return alert('请填写必填字段 (Account ID, API Token, 项目名称)');
      btn.disabled = true; output.value = '正在提交部署任务...\\n';
      cfBox.innerHTML = ''; cfBox.classList.remove('active');

      const endpoint = type === 'worker' ? '/api/deploy-worker' : '/api/deploy-pages';
      const kvs = (kvName || kvBinding) ? [{ binding: kvBinding, name: kvName, action: kvAction }] : [];
      const payload = type === 'worker'
        ? { accountId, apiToken, kvBinding, kvName, kvAction, kvs, workerName: projectName, codeUrl: sourceUrl, envs, triggerSource: '单独部署' }
        : { accountId, apiToken, kvBinding, kvName, kvAction, kvs, projectName, zipUrl: sourceUrl, envs, triggerSource: '单独部署' };

      try {
        const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        const data = await res.json();
        output.value = (data.logs || []).join('\\n');
        if (data.success) {
          output.value += '\\n\\n✅ 任务执行完毕！';
          const parts = [];
          if (type === 'worker' && data.cfDomain) parts.push('CF域名: ' + data.cfDomain);
          if (Array.isArray(data.customDomains) && data.customDomains.length > 0) parts.push('自定义域名: ' + data.customDomains.join(', '));
          if (parts.length > 0) {
            cfBox.innerHTML = '<b>🌐 域名状态：</b> ' + parts.join(' | ');
            cfBox.classList.add('active');
          }
        }
      } catch (err) { output.value = '请求异常: ' + err.message; }
      finally { btn.disabled = false; output.scrollTop = output.scrollHeight; }
    });
  </script>
</body></html>`;
}

// ==================== 系统设置页面（原“账户管理”） ====================
function getAccountsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>系统设置 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .form-group { margin-bottom: 12px; }
    label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 5px; color: #475569; }
    .account-item { border: 1px solid var(--border); border-radius: 8px; padding: 12px 15px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; background: #fff; transition: 0.2s; }
    .account-item:hover { border-color: #cbd5e1; box-shadow: 0 2px 5px rgba(0,0,0,0.03); }
    .account-info { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; padding-right: 10px; }
    .account-name-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .account-name { font-weight: 600; font-size: 14px; color: #1e293b; }
    .account-desc-badge { font-size: 11px; color: #475569; background: #f1f5f9; border: 1px solid #cbd5e1; padding: 1px 6px; border-radius: 4px; font-weight: normal; }
    .account-domain-badge { font-size: 11px; color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 1px 6px; border-radius: 4px; font-weight: normal; }
    .account-cf-badge { font-size: 11px; padding: 1px 6px; border-radius: 4px; font-weight: 500; }
    .account-cf-badge.on { color: #047857; background: #ecfdf5; border: 1px solid #a7f3d0; }
    .account-cf-badge.off { color: #64748b; background: #f1f5f9; }
    .account-id { font-size: 12px; color: #64748b; font-family: monospace; word-break: break-all; }
    .account-actions { display: flex; gap: 4px; align-items: center; flex-shrink: 0; }

    .section-card { background: #f8fafc; border: 1px solid var(--border); border-radius: 10px; padding: 15px; margin-bottom: 18px; }
    .section-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px; }
    .section-title { font-size: 15px; font-weight: 600; color: #1e293b; margin: 0; }

    .auto-settings-grid { display: grid; grid-template-columns: 1fr 1fr auto; gap: 12px; align-items: end; }
    .switch-box { display: flex; align-items: center; gap: 8px; padding: 9px 12px; background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; cursor: pointer; font-size: 13px; color: #1e293b; font-weight: 500; }

    .prefix-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 6px; flex-wrap: wrap; }
    .prefix-row:last-child { margin-bottom: 0; }
    .prefix-radio-label { display: inline-flex; align-items: center; gap: 6px; margin: 0; cursor: pointer; font-size: 12.5px; color: #1e293b; word-break: break-all; flex: 1; }
    .prefix-badge { font-size: 11px; padding: 1px 7px; border-radius: 4px; background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; font-weight: 500; }

    .global-proj-item { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 8px; background: #fff; }
    .global-proj-item:last-child { margin-bottom: 0; }
    .global-proj-info { font-size: 12.5px; color: #334155; min-width: 0; flex: 1; padding-right: 10px; }
    .global-proj-meta { font-size: 11px; color: #94a3b8; margin-top: 2px; word-break: break-all; }
    .hidden-badge { font-size: 11px; color: #ef4444; background: #fef2f2; border: 1px solid #fecaca; padding: 1px 6px; border-radius: 4px; margin-left: 6px; }
    .shown-badge { font-size: 11px; color: #10b981; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 1px 6px; border-radius: 4px; margin-left: 6px; }

    .sub-modal-box { margin-top: 12px; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; background: #f8fafc; }
    .sub-modal-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; gap: 8px; flex-wrap: wrap; }
    .sub-modal-title { font-size: 13.5px; font-weight: 600; color: #1e293b; }

    .bind-srv-section { margin-top: 8px; border: 1px solid #e2e8f0; border-radius: 6px; background: #fff; overflow: hidden; }
    .bind-srv-sec-hdr {
      padding: 8px 10px; background: #f1f5f9; cursor: pointer;
      display: flex; justify-content: space-between; align-items: center;
      font-size: 12.5px; font-weight: 600; color: #334155; user-select: none;
    }
    .bind-srv-sec-hdr:hover { background: #e2e8f0; }
    .bind-srv-sec-body { display: none; padding: 8px 10px; border-top: 1px solid #e2e8f0; max-height: 180px; overflow-y: auto; }
    .bind-srv-sec-body.active { display: block; }
    .bind-srv-item { display: flex; align-items: center; justify-content: space-between; padding: 5px 4px; border-bottom: 1px dashed #f1f5f9; font-size: 12px; }
    .bind-srv-item:last-child { border-bottom: none; }

    .item-row { display: flex; gap: 6px; margin-bottom: 8px; align-items: center; }
    .item-row input { flex: 1; padding: 8px 10px !important; font-size: 12px !important; }
    .item-row select { padding: 8px 6px !important; font-size: 12px !important; }
    .remove-item-btn { background: #ef4444; color: #fff; border: none; border-radius: 6px; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; font-size: 12px; }
    .remove-item-btn:hover { background: #dc2626; }
    .add-item-btn { background: #e2e8f0; color: #475569; border: none; border-radius: 6px; padding: 6px 12px; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
    .add-item-btn:hover { background: #cbd5e1; }

    .btn-save { background: #10b981; color: #fff; padding: 10px 16px; }
    .btn-save:hover { background: #059669; }
    .btn-backup { background: #3b82f6; color: #fff; padding: 10px 14px; }
    .btn-backup:hover { background: #2563eb; }
    .btn-restore { background: #8b5cf6; color: #fff; padding: 10px 14px; }
    .btn-restore:hover { background: #7c3aed; }
    .btn-export { background: #f59e0b; color: #fff; padding: 10px 14px; }
    .btn-export:hover { background: #d97706; }
    .btn-import { background: #06b6d4; color: #fff; padding: 10px 14px; }
    .btn-import:hover { background: #0891b2; }

    .button-grid { display: flex; flex-wrap: wrap; gap: 8px; }
    .button-grid button { flex: 1; min-width: 110px; font-size: 12px; }

    .modal-footer-btns { display: flex; justify-content: flex-end; gap: 8px; margin-top: 15px; }
    .modal-footer-btns button { width: auto; padding: 9px 18px; }

    @media (max-width: 640px) {
      .auto-settings-grid { grid-template-columns: 1fr; }
    }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("⚙️ 系统设置")}

      <div class="section-card">
        <div class="section-header">
          <h3 class="section-title">🔗 缺省地址前缀管理</h3>
        </div>
        <div style="display:flex; gap:8px; margin-bottom:10px;">
          <input type="text" id="newPrefixInput" placeholder="输入前缀地址，如 https://raw.githubusercontent.com/Agedmonk/cfcode/refs/heads/main/">
          <button id="btnAddPrefix" class="btn-primary" style="white-space:nowrap; padding:9px 14px; font-size:12.5px;">➕ 添加前缀</button>
        </div>
        <div id="prefixListContainer"></div>
      </div>

      <div class="section-card">
        <div class="section-header">
          <h3 class="section-title">⚡ 自动部署设置</h3>
          <span id="autoLastCheckLabel" style="font-size:11.5px; color:#64748b;"></span>
        </div>
        <div class="auto-settings-grid">
          <label class="switch-box">
            <input type="checkbox" id="autoDeployEnabledSwitch">
            <span>自动部署总开关（开启后按设定频率自动侦测并部署）</span>
          </label>
          <div>
            <label style="margin-bottom:4px;">侦测频率（分钟，默认 30）</label>
            <input type="number" id="autoDetectIntervalInput" min="1" max="10080" value="30" placeholder="30">
          </div>
          <button id="btnSaveAutoSettings" type="button" class="btn-save" style="padding:10px 16px; white-space:nowrap;">💾 保存自动部署设置</button>
        </div>
      </div>

      <div class="section-card">
        <div class="section-header">
          <h3 class="section-title">📁 项目分组管理</h3>
          <button id="btnAddProjectGroup" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 添加项目分组</button>
        </div>
        <div id="projectGroupsList"></div>
      </div>

      <div class="section-card">
        <div class="section-header">
          <h3 class="section-title">🚀 Worker 项目库</h3>
          <button id="btnAddWorkerProj" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 添加 Worker 项目</button>
        </div>
        <div id="workerProjectsList"></div>
      </div>

      <div class="section-card">
        <div class="section-header">
          <h3 class="section-title">📄 Pages 项目库</h3>
          <button id="btnAddPageProj" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 添加 Pages 项目</button>
        </div>
        <div id="pageProjectsList"></div>
      </div>

      <div class="section-card">
        <div class="section-header">
          <h3 class="section-title">🖥️ 服务器管理</h3>
          <button id="btnAddAccount" class="btn-primary" style="padding:6px 12px; font-size:12px;">➕ 添加服务器</button>
        </div>
        <div id="accountList"></div>
      </div>

      <div class="section-card">
        <h3 class="section-title" style="margin-bottom: 10px;">💾 备份与还原</h3>
        <div class="button-grid">
          <button id="btnBackup" class="btn-backup">备份数据</button>
          <button id="btnRestore" class="btn-restore">还原备份</button>
          <button id="btnExport" class="btn-export">导出 JSON</button>
          <button id="btnImport" class="btn-import">导入 JSON</button>
        </div>
        <input type="file" id="importFileInput" accept=".json" style="display:none;">
      </div>

      <div style="margin-top: 15px;">
        <textarea id="logOutput" readonly placeholder="操作日志与提示信息..."></textarea>
      </div>

      ${renderNavAndFooter("accounts")}
    </div>
  </div>

  <!-- 添加/编辑服务器模态框 -->
  <div id="accountModal" class="modal">
    <div class="modal-content">
      <h3 id="modalTitle" style="margin-bottom: 14px; font-size: 16px;">添加服务器</h3>
      <form id="accountForm">
        <input type="hidden" id="originalIdentifier" value="">
        <div class="form-group"><label>服务器名称</label><input type="text" id="identifier" placeholder="如：机房1" required></div>
        <div class="form-group"><label>说明（可选）</label><input type="text" id="accDescription" placeholder="如：主力账号 / 备用节点"></div>
        <div class="form-group"><label>Account ID</label><input type="text" id="accountId" placeholder="32位账户 ID" required></div>

        <div class="form-group">
          <label>API Token（支持多个，勾选“启用”作为当前部署 Token）</label>
          <div id="apiTokensList"></div>
          <button type="button" id="addApiTokenBtn" class="add-item-btn">➕ 添加 Token</button>
        </div>

        <div class="form-group">
          <label>CF 域名设置</label>
          <div style="display:flex; gap:18px; align-items:center; flex-wrap:wrap; padding:4px 0;">
            <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; font-size:13px;">
              <input type="checkbox" id="accCfDomain" checked> 开启 CF 域名 (Worker: Production开启/Preview关闭)
            </label>
            <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; font-size:13px;">
              <input type="checkbox" id="accShowCfUsage"> 显示用量
            </label>
          </div>
        </div>

        <div class="form-group">
          <label>绑定自定义域名（可添加多个，勾选“使用”的域名将在部署时绑定）</label>
          <div id="customDomainsList"></div>
          <button type="button" id="addDomainBtn" class="add-item-btn">➕ 添加自定义域名</button>
        </div>

        <div class="form-group">
          <label>组环境变量 (ENV)（可选）</label>
          <div id="accEnvList"></div>
          <button type="button" id="addAccEnvBtn" class="add-item-btn">➕ 添加组环境变量</button>
        </div>

        <div class="form-group" style="display:flex; gap:18px; align-items:center; flex-wrap:wrap;">
          <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer;">
            <input type="checkbox" id="showInList" checked> 在部署列表中显示
          </label>
          <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer;">
            <input type="checkbox" id="showAccLoginInfo"> 显示CF账号信息
          </label>
        </div>

        <div id="accLoginInfoBox" style="display:none; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px; margin-bottom:12px;">
          <div class="form-group"><label>CF账号</label><input type="text" id="cfAccount" placeholder="Cloudflare 登录邮箱或账号"></div>
          <div class="form-group">
            <label>CF密码</label>
            <div class="pwd-wrap">
              <input type="password" id="cfPassword" placeholder="Cloudflare 登录密码">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
          <div class="form-group">
            <label>邮箱密码</label>
            <div class="pwd-wrap">
              <input type="password" id="emailPassword" placeholder="对应邮箱密码（可选）">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label>API KEY</label>
            <div class="pwd-wrap">
              <input type="password" id="apiKey" placeholder="Global API Key（可选）">
              <div class="pwd-toggle" onclick="togglePwd(this)">${EYE_CLOSED_SVG}</div>
            </div>
          </div>
        </div>

        <div class="modal-footer-btns">
          <button type="button" class="btn-danger" id="btnCancelModal">取消</button>
          <button type="submit" class="btn-save">保存服务器</button>
        </div>
      </form>
    </div>
  </div>

  <!-- 备份列表模态框 -->
  <div id="backupModal" class="modal">
    <div class="modal-content" style="max-width:450px;">
      <h3 style="margin-bottom: 12px;">选择要还原的备份</h3>
      <div id="backupList" style="max-height: 250px; overflow-y: auto; margin-bottom: 12px;"></div>
      <div style="text-align:right;"><button class="btn-danger" id="btnCloseBackupModal" style="padding:7px 14px; font-size:12px;">关闭</button></div>
    </div>
  </div>

  <!-- 添加/编辑全局项目（Worker / Pages）模态框 -->
  <div id="projectModal" class="modal">
    <div class="modal-content">
      <h3 id="projModalTitle" style="margin-bottom: 14px; font-size: 16px;">添加项目</h3>
      <form id="projectForm">
        <input type="hidden" id="projType" value="worker">
        <input type="hidden" id="projId" value="">
        <div class="form-group"><label id="projNameInputLabel">项目名称</label><input type="text" id="projNameInput" placeholder="如：my-worker" required></div>

        <div class="form-group">
          <label>KV 绑定配置（支持多个）</label>
          <div id="projKvList"></div>
          <button type="button" id="addProjKvBtn" class="add-item-btn">➕ 添加 KV 绑定</button>
        </div>

        <div class="form-group">
          <label>附加环境变量 (ENV)（可选）</label>
          <div id="projEnvList"></div>
          <button type="button" id="addProjEnvBtn" class="add-item-btn">➕ 添加环境变量</button>
        </div>

        <div class="form-group"><label>项目子域名（可选）</label><input type="text" id="projSubdomainInput" placeholder="如：abc（将与服务器“使用”的根域名拼接为 abc.根域名）"></div>
        <div class="form-group"><label id="projSourceInputLabel">代码源地址（可选）</label><input type="text" id="projSourceInput" placeholder="留空或填 default 使用默认源，或填相对路径拼接缺省前缀"></div>

        <div class="form-group">
          <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer;"><input type="checkbox" id="projShowInput" checked> 在部署列表中显示</label>
        </div>

        <div class="form-group">
          <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer;"><input type="checkbox" id="projBindGroupCb"> 绑定分组</label>
          <div id="projBindGroupBox" class="sub-modal-box" style="display:none;">
            <div class="sub-modal-top">
              <span class="sub-modal-title">选择要绑定的项目分组</span>
            </div>
            <div id="projGroupCheckboxList"></div>
          </div>
        </div>

        <div class="form-group">
          <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer;"><input type="checkbox" id="projBindServerCb"> 绑定服务器</label>
          <div id="projBindServerBox" class="sub-modal-box" style="display:none;">
            <div class="sub-modal-top">
              <span class="sub-modal-title">选择要绑定的服务器</span>
            </div>
            <div class="bind-srv-section">
              <div class="bind-srv-sec-hdr" data-toggle-target="projSrvShownBody">
                <span>🟢 已设为“显示”的服务器 <span id="projSrvShownCount"></span></span>
                <span class="b-arrow">▼</span>
              </div>
              <div id="projSrvShownBody" class="bind-srv-sec-body"></div>
            </div>
            <div class="bind-srv-section">
              <div class="bind-srv-sec-hdr" data-toggle-target="projSrvHiddenBody">
                <span>⚪ 已设为“隐藏”的服务器 <span id="projSrvHiddenCount"></span></span>
                <span class="b-arrow">▼</span>
              </div>
              <div id="projSrvHiddenBody" class="bind-srv-sec-body"></div>
            </div>
          </div>
        </div>

        <div class="modal-footer-btns">
          <button type="button" class="btn-danger" id="btnCancelProjModal">取消</button>
          <button type="submit" class="btn-save">保存项目</button>
        </div>
      </form>
    </div>
  </div>

  <!-- 添加/编辑项目分组模态框 -->
  <div id="groupModal" class="modal">
    <div class="modal-content">
      <h3 id="groupModalTitle" style="margin-bottom: 14px; font-size: 16px;">添加项目分组</h3>
      <form id="groupForm">
        <input type="hidden" id="groupEditId" value="">
        <div class="form-group"><label>分组名称</label><input type="text" id="groupNameInput" placeholder="如：核心节点组" required></div>

        <div class="form-group">
          <label>绑定 Worker 项目</label>
          <div id="groupWorkerChecks" style="max-height:150px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:6px; padding:8px; background:#fff;"></div>
        </div>

        <div class="form-group">
          <label>绑定 Pages 项目</label>
          <div id="groupPageChecks" style="max-height:150px; overflow-y:auto; border:1px solid #e2e8f0; border-radius:6px; padding:8px; background:#fff;"></div>
        </div>

        <div class="form-group">
          <label style="display:inline-flex; align-items:center; margin:0; cursor:pointer;"><input type="checkbox" id="grpBindServerCb"> 绑定服务器</label>
          <div id="grpBindServerBox" class="sub-modal-box" style="display:none;">
            <div class="sub-modal-top">
              <span class="sub-modal-title">将该分组绑定的项目同步绑定至已勾选服务器</span>
            </div>
            <div class="bind-srv-section">
              <div class="bind-srv-sec-hdr" data-toggle-target="grpSrvShownBody">
                <span>🟢 已设为“显示”的服务器 <span id="grpSrvShownCount"></span></span>
                <span class="b-arrow">▼</span>
              </div>
              <div id="grpSrvShownBody" class="bind-srv-sec-body"></div>
            </div>
            <div class="bind-srv-section">
              <div class="bind-srv-sec-hdr" data-toggle-target="grpSrvHiddenBody">
                <span>⚪ 已设为“隐藏”的服务器 <span id="grpSrvHiddenCount"></span></span>
                <span class="b-arrow">▼</span>
              </div>
              <div id="grpSrvHiddenBody" class="bind-srv-sec-body"></div>
            </div>
          </div>
        </div>

        <div class="modal-footer-btns">
          <button type="button" class="btn-danger" id="btnCancelGroupModal">取消</button>
          <button type="submit" class="btn-save">保存分组</button>
        </div>
      </form>
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    let accounts = [], workerProjects = [], pageProjects = [], projectGroups = [];
    let defaultPrefix = "", prefixes = [];
    let autoDeploySettings = { enabled: false, intervalMinutes: 30, lastCheckTimeStr: '' };

    function escapeHtml(text) { const div = document.createElement('div'); div.textContent = text == null ? '' : String(text); return div.innerHTML; }
    function escapeAttr(text) { return escapeHtml(text).replace(/"/g, '&quot;'); }

    function normalizePrefixInput(val) {
      const s = String(val || '').trim();
      if (!s) return '';
      return s.endsWith('/') ? s : (s + '/');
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

    function normalizeDomainsForUi(acc) {
      if (Array.isArray(acc.customDomains) && acc.customDomains.length > 0) {
        return acc.customDomains.map((d, i) => ({
          id: d.id || ('dom_' + i),
          domain: String(d.domain || '').trim().toLowerCase(),
          show: d.show === true
        })).filter(d => d.domain);
      }
      if (acc.domain) {
        return String(acc.domain).split(/[,，;；\\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean).map((d, i) => ({
          id: 'dom_' + i,
          domain: d,
          show: true
        }));
      }
      return [];
    }

    function normalizeTokensForUi(acc) {
      if (Array.isArray(acc.apiTokens) && acc.apiTokens.length > 0) {
        const list = acc.apiTokens.map((t, i) => ({
          id: t.id || ('tok_' + i),
          name: t.name || ('Token ' + (i + 1)),
          value: t.value || '',
          active: t.active === true
        }));
        if (!list.some(t => t.active)) list[0].active = true;
        return list;
      }
      if (acc.token) {
        return [{ id: 'tok_0', name: '默认 Token', value: acc.token, active: true }];
      }
      return [{ id: 'tok_0', name: 'Token 1', value: '', active: true }];
    }

    function renderAutoDeploySettings() {
      document.getElementById('autoDeployEnabledSwitch').checked = autoDeploySettings.enabled === true;
      document.getElementById('autoDetectIntervalInput').value = autoDeploySettings.intervalMinutes || 30;
      document.getElementById('autoLastCheckLabel').textContent = autoDeploySettings.lastCheckTimeStr
        ? ('上次侦测: ' + autoDeploySettings.lastCheckTimeStr)
        : '';
    }

    document.getElementById('btnSaveAutoSettings').addEventListener('click', async function () {
      const enabled = document.getElementById('autoDeployEnabledSwitch').checked;
      let mins = parseInt(document.getElementById('autoDetectIntervalInput').value, 10);
      if (isNaN(mins) || mins < 1) mins = 30;
      document.getElementById('autoDetectIntervalInput').value = mins;

      const res = await fetch('/api/autodeploy/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, intervalMinutes: mins })
      });
      const data = await res.json();
      if (data.success) {
        autoDeploySettings.enabled = data.enabled === true;
        autoDeploySettings.intervalMinutes = data.intervalMinutes || 30;
        renderAutoDeploySettings();
        alert('✅ 自动部署设置已保存！状态: ' + (autoDeploySettings.enabled ? '已开启' : '已关闭') + '，侦测频率: 每 ' + autoDeploySettings.intervalMinutes + ' 分钟');
      } else {
        alert('❌ 保存失败: ' + (data.error || '未知错误'));
      }
    });

    function renderPrefixList() {
      const container = document.getElementById('prefixListContainer');
      if (!prefixes || prefixes.length === 0) {
        container.innerHTML = '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂未添加缺省地址前缀</div>';
        return;
      }
      container.innerHTML = prefixes.map((p, idx) => {
        const isCurrent = p === defaultPrefix;
        return '<div class="prefix-row">' +
          '<label class="prefix-radio-label">' +
            '<input type="radio" name="defaultPrefixRadio" value="' + escapeAttr(p) + '"' + (isCurrent ? ' checked' : '') + '>' +
            '<span>' + escapeHtml(p) + '</span>' +
            (isCurrent ? '<span class="prefix-badge">当前生效</span>' : '') +
          '</label>' +
          '<button type="button" class="btn-icon del-prefix-btn" data-idx="' + idx + '" style="color:#ef4444;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>' +
        '</div>';
      }).join('');

      container.querySelectorAll('input[name="defaultPrefixRadio"]').forEach(radio => {
        radio.addEventListener('change', async function () {
          defaultPrefix = this.value;
          await persistPrefixConfig();
          renderPrefixList();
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
          await persistPrefixConfig();
          renderPrefixList();
        });
      });
    }

    async function persistPrefixConfig() {
      await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPrefix, prefixes })
      });
    }

    document.getElementById('btnAddPrefix').addEventListener('click', async function () {
      const input = document.getElementById('newPrefixInput');
      const norm = normalizePrefixInput(input.value);
      if (!norm) return alert('请输入有效的前缀地址');
      if (!prefixes.includes(norm)) {
        prefixes.unshift(norm);
      }
      defaultPrefix = norm;
      input.value = '';
      await persistPrefixConfig();
      renderPrefixList();
      alert('✅ 已添加并设为当前缺省地址前缀');
    });

    async function loadAllData() {
      const [accRes, autoRes] = await Promise.all([fetch('/api/accounts'), fetch('/api/autodeploy')]);
      const data = await accRes.json();
      const autoData = await autoRes.json();
      if (data.success) {
        accounts = data.accounts || [];
        workerProjects = data.workerProjects || [];
        pageProjects = data.pageProjects || [];
        projectGroups = Array.isArray(data.projectGroups) ? data.projectGroups : [];
        prefixes = Array.isArray(data.prefixes) ? data.prefixes : [];
        defaultPrefix = data.defaultPrefix || (prefixes[0] || '');
        renderPrefixList();
        renderProjectGroups();
        renderGlobalProjects();
        renderAccountsList();
      }
      if (autoData.success) {
        autoDeploySettings = {
          enabled: autoData.enabled === true,
          intervalMinutes: autoData.intervalMinutes || 30,
          lastCheckTimeStr: autoData.lastCheckTimeStr || ''
        };
        renderAutoDeploySettings();
      }
    }

    function renderBindServerAccordion(shownContainerId, hiddenContainerId, shownCountId, hiddenCountId, selectedIdentifiersSet) {
      const shownAccs = [];
      const hiddenAccs = [];
      accounts.forEach(acc => {
        if (acc.show === false) hiddenAccs.push(acc);
        else shownAccs.push(acc);
      });

      document.getElementById(shownCountId).textContent = '(' + shownAccs.length + ')';
      document.getElementById(hiddenCountId).textContent = '(' + hiddenAccs.length + ')';

      const makeRow = (acc) => {
        const checked = selectedIdentifiersSet.has(acc.identifier) ? 'checked' : '';
        return '<label class="bind-srv-item" style="cursor:pointer; margin:0;">' +
          '<span style="display:flex; align-items:center; gap:6px; min-width:0;">' +
            '<input type="checkbox" class="bind-srv-cb" value="' + escapeAttr(acc.identifier) + '" ' + checked + '>' +
            '<strong style="color:#1e293b;">' + escapeHtml(acc.identifier) + '</strong>' +
            (acc.description ? '<span style="color:#64748b; font-size:11px;">- ' + escapeHtml(acc.description) + '</span>' : '') +
          '</span>' +
          '<span style="font-size:11px; color:#94a3b8; font-family:monospace;">' + escapeHtml((acc.accountId || '').slice(0, 8)) + '...</span>' +
        '</label>';
      };

      document.getElementById(shownContainerId).innerHTML = shownAccs.length
        ? shownAccs.map(makeRow).join('')
        : '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无“显示”状态的服务器</div>';

      document.getElementById(hiddenContainerId).innerHTML = hiddenAccs.length
        ? hiddenAccs.map(makeRow).join('')
        : '<div style="font-size:12px; color:#94a3b8; padding:6px 0;">暂无“隐藏”状态的服务器</div>';
    }

    document.querySelectorAll('.bind-srv-sec-hdr').forEach(hdr => {
      hdr.addEventListener('click', function () {
        const targetId = this.dataset.toggleTarget;
        const body = document.getElementById(targetId);
        if (!body) return;
        const next = !body.classList.contains('active');
        body.classList.toggle('active', next);
        const arrow = this.querySelector('.b-arrow');
        if (arrow) arrow.textContent = next ? '▲' : '▼';
      });
    });

    // ==================== 项目分组 CRUD ====================
    function getServersBoundToGroup(grp) {
      const wIds = Array.isArray(grp.workerIds) ? grp.workerIds : [];
      const pIds = Array.isArray(grp.pageIds) ? grp.pageIds : [];
      const set = new Set();
      accounts.forEach(acc => {
        const attW = new Set(Array.isArray(acc.attachedWorkers) ? acc.attachedWorkers : []);
        const attP = new Set(Array.isArray(acc.attachedPages) ? acc.attachedPages : []);
        const hasAny = wIds.length > 0 || pIds.length > 0;
        if (!hasAny) return;
        const allW = wIds.every(id => attW.has(id));
        const allP = pIds.every(id => attP.has(id));
        if (allW && allP) set.add(acc.identifier);
      });
      return set;
    }

    function renderProjectGroups() {
      const container = document.getElementById('projectGroupsList');
      if (!projectGroups || projectGroups.length === 0) {
        container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:12px; margin:8px 0;">暂无项目分组，点击右上角添加</p>';
        return;
      }
      container.innerHTML = projectGroups.map((grp, idx) => {
        const wNames = (grp.workerIds || []).map(id => workerProjects.find(w => w.id === id)?.name).filter(Boolean);
        const pNames = (grp.pageIds || []).map(id => pageProjects.find(p => p.id === id)?.name).filter(Boolean);
        const srvSet = getServersBoundToGroup(grp);
        const srvText = srvSet.size > 0 ? Array.from(srvSet).join(', ') : '无';
        return '<div class="global-proj-item">' +
          '<div class="global-proj-info">' +
            '<div><strong>📦 ' + escapeHtml(grp.name) + '</strong></div>' +
            '<div class="global-proj-meta">Worker: ' + (wNames.length ? escapeHtml(wNames.join(', ')) : '无') + ' | Pages: ' + (pNames.length ? escapeHtml(pNames.join(', ')) : '无') + '</div>' +
            '<div class="global-proj-meta">绑定服务器: ' + escapeHtml(srvText) + '</div>' +
          '</div>' +
          '<div class="account-actions">' +
            '<button class="btn-icon edit-group-btn" data-idx="' + idx + '" title="编辑">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
            '<button class="btn-icon del-group-btn" data-idx="' + idx + '" style="color:#ef4444;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>' +
          '</div>' +
        '</div>';
      }).join('');

      container.querySelectorAll('.edit-group-btn').forEach(btn => btn.addEventListener('click', () => openGroupModal(parseInt(btn.dataset.idx))));
      container.querySelectorAll('.del-group-btn').forEach(btn => btn.addEventListener('click', async function () {
        if (!confirm('确定删除该项目分组？')) return;
        projectGroups.splice(parseInt(this.dataset.idx), 1);
        await saveProjectsAndGroups();
        renderProjectGroups();
      }));
    }

    function openGroupModal(editIdx = null) {
      const grp = editIdx !== null ? projectGroups[editIdx] : null;
      document.getElementById('groupModalTitle').textContent = grp ? '编辑项目分组' : '添加项目分组';
      document.getElementById('groupEditId').value = grp ? grp.id : '';
      document.getElementById('groupNameInput').value = grp ? grp.name : '';

      const selW = new Set(grp ? (grp.workerIds || []) : []);
      const selP = new Set(grp ? (grp.pageIds || []) : []);

      document.getElementById('groupWorkerChecks').innerHTML = workerProjects.length
        ? workerProjects.map(w => '<label style="display:flex; align-items:center; padding:4px 2px; cursor:pointer; font-size:12.5px; margin:0;"><input type="checkbox" class="grp-w-cb" value="' + escapeAttr(w.id) + '" ' + (selW.has(w.id) ? 'checked' : '') + '><span>' + escapeHtml(w.name) + (w.show === false ? ' (隐藏)' : '') + '</span></label>').join('')
        : '<div style="font-size:12px; color:#94a3b8;">暂无 Worker 项目</div>';

      document.getElementById('groupPageChecks').innerHTML = pageProjects.length
        ? pageProjects.map(p => '<label style="display:flex; align-items:center; padding:4px 2px; cursor:pointer; font-size:12.5px; margin:0;"><input type="checkbox" class="grp-p-cb" value="' + escapeAttr(p.id) + '" ' + (selP.has(p.id) ? 'checked' : '') + '><span>' + escapeHtml(p.name) + (p.show === false ? ' (隐藏)' : '') + '</span></label>').join('')
        : '<div style="font-size:12px; color:#94a3b8;">暂无 Pages 项目</div>';

      const boundSrvSet = grp ? getServersBoundToGroup(grp) : new Set();
      document.getElementById('grpBindServerCb').checked = false;
      document.getElementById('grpBindServerBox').style.display = 'none';
      document.getElementById('grpSrvShownBody').classList.remove('active');
      document.getElementById('grpSrvHiddenBody').classList.remove('active');
      renderBindServerAccordion('grpSrvShownBody', 'grpSrvHiddenBody', 'grpSrvShownCount', 'grpSrvHiddenCount', boundSrvSet);

      document.getElementById('groupModal').classList.add('active');
    }

    document.getElementById('grpBindServerCb').addEventListener('change', function () {
      document.getElementById('grpBindServerBox').style.display = this.checked ? 'block' : 'none';
    });

    document.getElementById('btnAddProjectGroup').addEventListener('click', () => openGroupModal(null));
    document.getElementById('btnCancelGroupModal').addEventListener('click', () => document.getElementById('groupModal').classList.remove('active'));

    document.getElementById('groupForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      const name = document.getElementById('groupNameInput').value.trim();
      if (!name) return alert('请填写分组名称');
      const id = document.getElementById('groupEditId').value || ('grp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      const workerIds = Array.from(document.querySelectorAll('.grp-w-cb:checked')).map(c => c.value);
      const pageIds = Array.from(document.querySelectorAll('.grp-p-cb:checked')).map(c => c.value);

      const newObj = { id, name, workerIds, pageIds };
      const idx = projectGroups.findIndex(g => g.id === id);
      if (idx >= 0) projectGroups[idx] = newObj;
      else projectGroups.push(newObj);

      if (document.getElementById('grpBindServerCb').checked) {
        const checkedSrvNames = new Set(Array.from(document.querySelectorAll('#grpBindServerBox .bind-srv-cb:checked')).map(c => c.value));
        accounts.forEach(acc => {
          if (!Array.isArray(acc.attachedWorkers)) acc.attachedWorkers = [];
          if (!Array.isArray(acc.attachedPages)) acc.attachedPages = [];
          const shouldBind = checkedSrvNames.has(acc.identifier);
          workerIds.forEach(wid => {
            const pos = acc.attachedWorkers.indexOf(wid);
            if (shouldBind && pos < 0) acc.attachedWorkers.push(wid);
            if (!shouldBind && pos >= 0) acc.attachedWorkers.splice(pos, 1);
          });
          pageIds.forEach(pid => {
            const pos = acc.attachedPages.indexOf(pid);
            if (shouldBind && pos < 0) acc.attachedPages.push(pid);
            if (!shouldBind && pos >= 0) acc.attachedPages.splice(pos, 1);
          });
        });
      }

      await saveProjectsAndGroups();
      document.getElementById('groupModal').classList.remove('active');
      renderProjectGroups();
      renderGlobalProjects();
      renderAccountsList();
    });

    // ==================== 全局项目（Worker / Pages）CRUD ====================
    function addProjKvRow(kv = { binding: '', name: '', action: 'keep' }) {
      const list = document.getElementById('projKvList');
      const div = document.createElement('div');
      div.className = 'item-row';
      div.innerHTML =
        '<input type="text" class="pk-bind" placeholder="KV变量(如KV)" value="' + escapeAttr(kv.binding || '') + '" style="flex:2;">' +
        '<input type="text" class="pk-repo" placeholder="KV仓库名" value="' + escapeAttr(kv.name || '') + '" style="flex:2.5;">' +
        '<select class="pk-act" style="flex:1;"><option value="keep"' + (kv.action === 'keep' ? ' selected' : '') + '>保留</option><option value="clear"' + (kv.action === 'clear' ? ' selected' : '') + '>清空</option></select>' +
        '<button type="button" class="remove-item-btn" title="删除">✖</button>';
      div.querySelector('.remove-item-btn').addEventListener('click', () => div.remove());
      list.appendChild(div);
    }

    function addProjEnvRow(env = { name: '', value: '', action: 'keep' }) {
      const list = document.getElementById('projEnvList');
      const div = document.createElement('div');
      div.className = 'item-row';
      div.innerHTML =
        '<input type="text" class="pe-name" placeholder="变量名" value="' + escapeAttr(env.name || '') + '" style="flex:2;">' +
        '<input type="text" class="pe-val" placeholder="变量值" value="' + escapeAttr(env.value ?? '') + '" style="flex:2.5;">' +
        '<select class="pe-act" style="flex:1;"><option value="keep"' + ((env.action || 'keep') === 'keep' ? ' selected' : '') + '>同名保留原值</option><option value="replace"' + (env.action === 'replace' ? ' selected' : '') + '>同名使用新值</option></select>' +
        '<button type="button" class="remove-item-btn" title="删除">✖</button>';
      div.querySelector('.remove-item-btn').addEventListener('click', () => div.remove());
      list.appendChild(div);
    }

    document.getElementById('addProjKvBtn').addEventListener('click', () => addProjKvRow());
    document.getElementById('addProjEnvBtn').addEventListener('click', () => addProjEnvRow());

    document.getElementById('projBindGroupCb').addEventListener('change', function () {
      document.getElementById('projBindGroupBox').style.display = this.checked ? 'block' : 'none';
    });

    document.getElementById('projBindServerCb').addEventListener('change', function () {
      document.getElementById('projBindServerBox').style.display = this.checked ? 'block' : 'none';
    });

    function openProjectModal(type, editId = null) {
      const isW = type === 'worker';
      const arr = isW ? workerProjects : pageProjects;
      const proj = editId ? arr.find(x => x.id === editId) : null;

      document.getElementById('projModalTitle').textContent = (proj ? '编辑' : '添加') + (isW ? ' Worker 项目' : ' Pages 项目');
      document.getElementById('projType').value = type;
      document.getElementById('projId').value = proj ? proj.id : '';
      document.getElementById('projNameInputLabel').textContent = isW ? 'Worker 名称' : 'Pages 项目名称';
      document.getElementById('projNameInput').value = proj ? proj.name : '';
      document.getElementById('projSourceInputLabel').textContent = isW ? '代码源地址（可选）' : 'ZIP 文件地址（可选）';
      document.getElementById('projSourceInput').value = proj ? (proj.codeUrl || '') : '';
      document.getElementById('projSubdomainInput').value = proj ? (proj.subdomain || '') : '';
      document.getElementById('projShowInput').checked = proj ? (proj.show !== false) : true;

      const kvListNode = document.getElementById('projKvList');
      kvListNode.innerHTML = '';
      const kvs = proj ? extractProjectKvs(proj) : [];
      if (kvs.length > 0) kvs.forEach(k => addProjKvRow(k));
      else addProjKvRow();

      const envListNode = document.getElementById('projEnvList');
      envListNode.innerHTML = '';
      if (proj && Array.isArray(proj.envs) && proj.envs.length > 0) {
        proj.envs.forEach(env => addProjEnvRow(env));
      }

      // 绑定分组选项（默认折叠，点击展开）
      const grpBox = document.getElementById('projGroupCheckboxList');
      grpBox.innerHTML = projectGroups.length
        ? projectGroups.map(g => {
            const ids = isW ? (g.workerIds || []) : (g.pageIds || []);
            const checked = proj && ids.includes(proj.id) ? 'checked' : '';
            return '<label style="display:flex; align-items:center; padding:4px 2px; cursor:pointer; font-size:12.5px; margin:0;"><input type="checkbox" class="pmodal-grp-cb" value="' + escapeAttr(g.id) + '" ' + checked + '><span>' + escapeHtml(g.name) + '</span></label>';
          }).join('')
        : '<div style="font-size:12px; color:#94a3b8;">暂无项目分组</div>';
      document.getElementById('projBindGroupCb').checked = false;
      document.getElementById('projBindGroupBox').style.display = 'none';

      // 绑定服务器选项（默认折叠，点击展开）
      const boundSrvSet = new Set();
      if (proj) {
        accounts.forEach(acc => {
          const list = isW ? (acc.attachedWorkers || []) : (acc.attachedPages || []);
          if (list.includes(proj.id)) boundSrvSet.add(acc.identifier);
        });
      }
      document.getElementById('projBindServerCb').checked = false;
      document.getElementById('projBindServerBox').style.display = 'none';
      document.getElementById('projSrvShownBody').classList.remove('active');
      document.getElementById('projSrvHiddenBody').classList.remove('active');
      renderBindServerAccordion('projSrvShownBody', 'projSrvHiddenBody', 'projSrvShownCount', 'projSrvHiddenCount', boundSrvSet);

      document.getElementById('projectModal').classList.add('active');
    }

    document.getElementById('btnAddWorkerProj').addEventListener('click', () => openProjectModal('worker', null));
    document.getElementById('btnAddPageProj').addEventListener('click', () => openProjectModal('page', null));
    document.getElementById('btnCancelProjModal').addEventListener('click', () => document.getElementById('projectModal').classList.remove('active'));

    document.getElementById('projectForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      const type = document.getElementById('projType').value;
      const isW = type === 'worker';
      const targetArr = isW ? workerProjects : pageProjects;
      const name = document.getElementById('projNameInput').value.trim();
      if (!name) return alert('请填写项目名称');

      const kvs = Array.from(document.querySelectorAll('#projKvList .item-row')).map(row => ({
        binding: row.querySelector('.pk-bind').value.trim(),
        name: row.querySelector('.pk-repo').value.trim(),
        action: row.querySelector('.pk-act').value
      })).filter(k => k.name || k.binding);

      const envs = Array.from(document.querySelectorAll('#projEnvList .item-row')).map(row => ({
        name: row.querySelector('.pe-name').value.trim(),
        value: row.querySelector('.pe-val').value.trim(),
        action: row.querySelector('.pe-act').value
      })).filter(x => x.name);

      const subdomain = document.getElementById('projSubdomainInput').value.trim();
      const codeUrl = document.getElementById('projSourceInput').value.trim();
      const show = document.getElementById('projShowInput').checked;
      const firstKv = kvs[0] || { binding: '', name: '', action: 'keep' };

      let id = document.getElementById('projId').value;
      if (id) {
        const idx = targetArr.findIndex(x => x.id === id);
        if (idx >= 0) {
          targetArr[idx] = { ...targetArr[idx], name, kvs, kvBinding: firstKv.binding, kvName: firstKv.name, kvAction: firstKv.action, envs, subdomain, codeUrl, show };
        }
      } else {
        id = (isW ? 'w_' : 'p_') + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        targetArr.push({ id, name, kvs, kvBinding: firstKv.binding, kvName: firstKv.name, kvAction: firstKv.action, envs, subdomain, codeUrl, show });
      }

      if (document.getElementById('projBindGroupCb').checked) {
        const checkedGroupIds = new Set(Array.from(document.querySelectorAll('.pmodal-grp-cb:checked')).map(c => c.value));
        projectGroups.forEach(g => {
          const listKey = isW ? 'workerIds' : 'pageIds';
          if (!Array.isArray(g[listKey])) g[listKey] = [];
          const pos = g[listKey].indexOf(id);
          if (checkedGroupIds.has(g.id) && pos < 0) g[listKey].push(id);
          if (!checkedGroupIds.has(g.id) && pos >= 0) g[listKey].splice(pos, 1);
        });
      }

      if (document.getElementById('projBindServerCb').checked) {
        const checkedSrvNames = new Set(Array.from(document.querySelectorAll('#projBindServerBox .bind-srv-cb:checked')).map(c => c.value));
        accounts.forEach(acc => {
          const listKey = isW ? 'attachedWorkers' : 'attachedPages';
          if (!Array.isArray(acc[listKey])) acc[listKey] = [];
          const pos = acc[listKey].indexOf(id);
          if (checkedSrvNames.has(acc.identifier) && pos < 0) acc[listKey].push(id);
          if (!checkedSrvNames.has(acc.identifier) && pos >= 0) acc[listKey].splice(pos, 1);
        });
      }

      await saveProjectsAndGroups();
      document.getElementById('projectModal').classList.remove('active');
      renderGlobalProjects();
      renderProjectGroups();
      renderAccountsList();
    });

    async function saveProjectsAndGroups() {
      await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workerProjects, pageProjects, projectGroups, accounts })
      });
    }

    function renderGlobalProjects() {
      const renderList = (list, type, containerId) => {
        const el = document.getElementById(containerId);
        if (!list || list.length === 0) {
          el.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:12px; margin:8px 0;">暂无项目</p>';
          return;
        }
        el.innerHTML = list.map((p, idx) => {
          const kvs = extractProjectKvs(p);
          const kvSummary = kvs.length
            ? kvs.map(k => (k.binding || '(原KV)') + '->' + (k.name || '(未填)') + '(' + (k.action === 'clear' ? '清空' : '保留') + ')').join(', ')
            : '无';
          const boundSrvs = accounts.filter(acc => {
            const arr = type === 'worker' ? (acc.attachedWorkers || []) : (acc.attachedPages || []);
            return arr.includes(p.id);
          }).map(a => a.identifier);

          return '<div class="global-proj-item">' +
            '<div class="global-proj-info">' +
              '<div><strong>' + escapeHtml(p.name) + '</strong>' + (p.show !== false ? '<span class="shown-badge">显示</span>' : '<span class="hidden-badge">隐藏</span>') + '</div>' +
              '<div class="global-proj-meta">KV: ' + escapeHtml(kvSummary) + (p.subdomain ? ' | 子域: ' + escapeHtml(p.subdomain) : '') + ' | 源: ' + escapeHtml(p.codeUrl || '默认') + '</div>' +
              '<div class="global-proj-meta">绑定服务器: ' + (boundSrvs.length ? escapeHtml(boundSrvs.join(', ')) : '无') + '</div>' +
            '</div>' +
            '<div class="account-actions">' +
              '<button class="btn-icon move-proj-btn" data-type="' + type + '" data-idx="' + idx + '" data-dir="-1" ' + (idx === 0 ? 'disabled' : '') + ' title="上移">' + ${JSON.stringify(ICONS.up)} + '</button>' +
              '<button class="btn-icon move-proj-btn" data-type="' + type + '" data-idx="' + idx + '" data-dir="1" ' + (idx === list.length - 1 ? 'disabled' : '') + ' title="下移">' + ${JSON.stringify(ICONS.down)} + '</button>' +
              '<button class="btn-icon edit-proj-btn" data-type="' + type + '" data-id="' + escapeAttr(p.id) + '" title="编辑">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
              '<button class="btn-icon del-proj-btn" data-type="' + type + '" data-id="' + escapeAttr(p.id) + '" style="color:#ef4444;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>' +
            '</div>' +
          '</div>';
        }).join('');

        el.querySelectorAll('.edit-proj-btn').forEach(b => b.addEventListener('click', () => openProjectModal(b.dataset.type, b.dataset.id)));
        el.querySelectorAll('.del-proj-btn').forEach(b => b.addEventListener('click', async function () {
          if (!confirm('确定删除该项目？')) return;
          const t = this.dataset.type;
          const pid = this.dataset.id;
          if (t === 'worker') workerProjects = workerProjects.filter(x => x.id !== pid);
          else pageProjects = pageProjects.filter(x => x.id !== pid);
          await saveProjectsAndGroups();
          renderGlobalProjects();
          renderProjectGroups();
        }));
        el.querySelectorAll('.move-proj-btn').forEach(b => b.addEventListener('click', async function () {
          const t = this.dataset.type;
          const idx = parseInt(this.dataset.idx);
          const dir = parseInt(this.dataset.dir);
          const arr = t === 'worker' ? workerProjects : pageProjects;
          const ni = idx + dir;
          if (ni < 0 || ni >= arr.length) return;
          [arr[idx], arr[ni]] = [arr[ni], arr[idx]];
          await saveProjectsAndGroups();
          renderGlobalProjects();
        }));
      };

      renderList(workerProjects, 'worker', 'workerProjectsList');
      renderList(pageProjects, 'page', 'pageProjectsList');
    }

    // ==================== 服务器模态框与列表 ====================
    function addApiTokenRow(tok = { name: '', value: '', active: false }) {
      const list = document.getElementById('apiTokensList');
      const div = document.createElement('div');
      div.className = 'item-row';
      div.innerHTML =
        '<label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; font-size:12px; white-space:nowrap;" title="启用此 Token">' +
          '<input type="radio" name="activeTokenRadio" class="tok-active-radio" ' + (tok.active ? 'checked' : '') + '>启用' +
        '</label>' +
        '<input type="text" class="tok-name" placeholder="Token 名称" value="' + escapeAttr(tok.name || '') + '" style="flex:1.2;">' +
        '<input type="password" class="tok-val" placeholder="API Token 值" value="' + escapeAttr(tok.value || '') + '" style="flex:2.5;">' +
        '<button type="button" class="remove-item-btn" title="删除">✖</button>';
      div.querySelector('.remove-item-btn').addEventListener('click', () => {
        const wasChecked = div.querySelector('.tok-active-radio').checked;
        div.remove();
        if (wasChecked) {
          const firstRadio = document.querySelector('#apiTokensList .tok-active-radio');
          if (firstRadio) firstRadio.checked = true;
        }
      });
      list.appendChild(div);
      if (!document.querySelector('#apiTokensList .tok-active-radio:checked')) {
        div.querySelector('.tok-active-radio').checked = true;
      }
    }

    function addCustomDomainRow(dom = { domain: '', show: false }) {
      const list = document.getElementById('customDomainsList');
      const div = document.createElement('div');
      div.className = 'item-row';
      div.innerHTML =
        '<label style="display:inline-flex; align-items:center; margin:0; cursor:pointer; font-size:12px; white-space:nowrap;">' +
          '<input type="checkbox" class="dom-show-cb" ' + (dom.show === true ? 'checked' : '') + '>使用' +
        '</label>' +
        '<input type="text" class="dom-val" placeholder="如：example.com" value="' + escapeAttr(dom.domain || '') + '" style="flex:3;">' +
        '<button type="button" class="remove-item-btn" title="删除">✖</button>';
      div.querySelector('.remove-item-btn').addEventListener('click', () => div.remove());
      list.appendChild(div);
    }

    function addAccEnvRow(env = { name: '', value: '', action: 'keep' }) {
      const list = document.getElementById('accEnvList');
      const div = document.createElement('div');
      div.className = 'item-row';
      div.innerHTML =
        '<input type="text" class="ae-name" placeholder="变量名" value="' + escapeAttr(env.name || '') + '" style="flex:2;">' +
        '<input type="text" class="ae-val" placeholder="变量值" value="' + escapeAttr(env.value ?? '') + '" style="flex:2.5;">' +
        '<select class="ae-act" style="flex:1;"><option value="keep"' + ((env.action || 'keep') === 'keep' ? ' selected' : '') + '>同名保留原值</option><option value="replace"' + (env.action === 'replace' ? ' selected' : '') + '>同名使用新值</option></select>' +
        '<button type="button" class="remove-item-btn" title="删除">✖</button>';
      div.querySelector('.remove-item-btn').addEventListener('click', () => div.remove());
      list.appendChild(div);
    }

    document.getElementById('addApiTokenBtn').addEventListener('click', () => addApiTokenRow());
    document.getElementById('addDomainBtn').addEventListener('click', () => addCustomDomainRow());
    document.getElementById('addAccEnvBtn').addEventListener('click', () => addAccEnvRow());

    document.getElementById('showAccLoginInfo').addEventListener('change', function () {
      document.getElementById('accLoginInfoBox').style.display = this.checked ? 'block' : 'none';
    });

    function openAccountModal(acc = null) {
      document.getElementById('modalTitle').textContent = acc ? '编辑服务器' : '添加服务器';
      document.getElementById('originalIdentifier').value = acc ? acc.identifier : '';
      document.getElementById('identifier').value = acc ? acc.identifier : '';
      document.getElementById('accDescription').value = acc ? (acc.description || '') : '';
      document.getElementById('accountId').value = acc ? acc.accountId : '';
      document.getElementById('accCfDomain').checked = acc ? (acc.cfDomain === true) : true;
      document.getElementById('accShowCfUsage').checked = acc ? (acc.showCfUsage === true) : false;
      document.getElementById('showInList').checked = acc ? (acc.show !== false) : true;

      const tokList = document.getElementById('apiTokensList');
      tokList.innerHTML = '';
      normalizeTokensForUi(acc || {}).forEach(t => addApiTokenRow(t));

      const domList = document.getElementById('customDomainsList');
      domList.innerHTML = '';
      const doms = normalizeDomainsForUi(acc || {});
      if (doms.length > 0) doms.forEach(d => addCustomDomainRow(d));
      else addCustomDomainRow();

      const envList = document.getElementById('accEnvList');
      envList.innerHTML = '';
      if (acc && Array.isArray(acc.envs) && acc.envs.length > 0) {
        acc.envs.forEach(e => addAccEnvRow(e));
      }

      const hasLoginInfo = !!(acc && (acc.cfAccount || acc.cfPassword || acc.emailPassword || acc.apiKey));
      document.getElementById('showAccLoginInfo').checked = hasLoginInfo;
      document.getElementById('accLoginInfoBox').style.display = hasLoginInfo ? 'block' : 'none';
      document.getElementById('cfAccount').value = acc ? (acc.cfAccount || '') : '';
      document.getElementById('cfPassword').value = acc ? (acc.cfPassword || '') : '';
      document.getElementById('emailPassword').value = acc ? (acc.emailPassword || '') : '';
      document.getElementById('apiKey').value = acc ? (acc.apiKey || '') : '';

      document.getElementById('accountModal').classList.add('active');
    }

    document.getElementById('btnAddAccount').addEventListener('click', () => openAccountModal(null));
    document.getElementById('btnCancelModal').addEventListener('click', () => document.getElementById('accountModal').classList.remove('active'));

    document.getElementById('accountForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      const origIden = document.getElementById('originalIdentifier').value.trim();
      const identifier = document.getElementById('identifier').value.trim();
      const description = document.getElementById('accDescription').value.trim();
      const accountId = document.getElementById('accountId').value.trim();
      const cfDomain = document.getElementById('accCfDomain').checked;
      const showCfUsage = document.getElementById('accShowCfUsage').checked;
      const show = document.getElementById('showInList').checked;

      const apiTokens = Array.from(document.querySelectorAll('#apiTokensList .item-row')).map((row, i) => ({
        id: 'tok_' + i,
        name: row.querySelector('.tok-name').value.trim() || ('Token ' + (i + 1)),
        value: row.querySelector('.tok-val').value.trim(),
        active: row.querySelector('.tok-active-radio').checked
      })).filter(t => t.value);
      if (apiTokens.length > 0 && !apiTokens.some(t => t.active)) apiTokens[0].active = true;
      const activeTok = apiTokens.find(t => t.active) || apiTokens[0];
      const token = activeTok ? activeTok.value : '';

      const customDomains = Array.from(document.querySelectorAll('#customDomainsList .item-row')).map((row, i) => ({
        id: 'dom_' + i,
        domain: row.querySelector('.dom-val').value.trim().replace(/^https?:\\/\\//i, '').replace(/\\/.*$/, '').toLowerCase(),
        show: row.querySelector('.dom-show-cb').checked === true
      })).filter(d => d.domain);
      const selectedDomains = customDomains.filter(d => d.show).map(d => d.domain);
      const domain = selectedDomains.join(', ');

      const envs = Array.from(document.querySelectorAll('#accEnvList .item-row')).map(row => ({
        name: row.querySelector('.ae-name').value.trim(),
        value: row.querySelector('.ae-val').value.trim(),
        action: row.querySelector('.ae-act').value
      })).filter(x => x.name);

      const showLogin = document.getElementById('showAccLoginInfo').checked;
      const cfAccount = showLogin ? document.getElementById('cfAccount').value.trim() : '';
      const cfPassword = showLogin ? document.getElementById('cfPassword').value : '';
      const emailPassword = showLogin ? document.getElementById('emailPassword').value : '';
      const apiKey = showLogin ? document.getElementById('apiKey').value.trim() : '';

      const existing = accounts.find(a => a.identifier === (origIden || identifier));
      const payload = {
        originalIdentifier: origIden,
        identifier,
        description,
        accountId,
        token,
        apiTokens,
        domain,
        customDomains,
        selectedDomains,
        cfDomain,
        showCfUsage,
        envs,
        show,
        cfAccount,
        cfPassword,
        emailPassword,
        apiKey,
        attachedWorkers: existing ? (existing.attachedWorkers || []) : [],
        attachedPages: existing ? (existing.attachedPages || []) : []
      };

      const res = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        document.getElementById('accountModal').classList.remove('active');
        await loadAllData();
      } else {
        alert('❌ 保存失败: ' + (data.error || '未知错误'));
      }
    });

    function renderAccountsList() {
      const container = document.getElementById('accountList');
      if (!accounts.length) {
        container.innerHTML = '<p style="text-align:center; color:#94a3b8; font-size:13px; margin:15px 0;">暂无服务器，请点击右上角添加</p>';
        return;
      }
      container.innerHTML = '';
      accounts.forEach((acc, i) => {
        const isShown = acc.show !== false;
        const doms = normalizeDomainsForUi(acc).filter(d => d.show).map(d => d.domain);
        const cfBadge = acc.cfDomain === true
          ? '<span class="account-cf-badge on">CF域名: 开</span>'
          : '<span class="account-cf-badge off">CF域名: 关</span>';
        const div = document.createElement('div');
        div.className = 'account-item';
        div.innerHTML =
          '<div class="account-info">' +
            '<div class="account-name-row">' +
              '<span class="account-name">' + escapeHtml(acc.identifier) + '</span>' +
              (acc.description ? '<span class="account-desc-badge">' + escapeHtml(acc.description) + '</span>' : '') +
              (doms.length ? '<span class="account-domain-badge">' + escapeHtml(doms.join(', ')) + '</span>' : '') +
              cfBadge +
              (isShown ? '<span class="shown-badge">显示</span>' : '<span class="hidden-badge">隐藏</span>') +
            '</div>' +
            '<div class="account-id">' + escapeHtml(acc.accountId) + '</div>' +
          '</div>' +
          '<div class="account-actions">' +
            '<button class="btn-icon move-btn" data-index="' + i + '" data-dir="-1" ' + (i === 0 ? 'disabled' : '') + ' title="上移">' + ${JSON.stringify(ICONS.up)} + '</button>' +
            '<button class="btn-icon move-btn" data-index="' + i + '" data-dir="1" ' + (i === accounts.length - 1 ? 'disabled' : '') + ' title="下移">' + ${JSON.stringify(ICONS.down)} + '</button>' +
            '<button class="btn-icon edit-btn" data-index="' + i + '" title="编辑">' + ${JSON.stringify(ICONS.edit)} + '</button>' +
            '<button class="btn-icon delete-btn" data-index="' + i + '" style="color:#ef4444;" title="删除">' + ${JSON.stringify(ICONS.del)} + '</button>' +
          '</div>';
        container.appendChild(div);
      });

      document.querySelectorAll('.edit-btn').forEach(b => b.addEventListener('click', () => openAccountModal(accounts[parseInt(b.dataset.index)])));
      document.querySelectorAll('.delete-btn').forEach(b => b.addEventListener('click', async function () {
        if (!confirm('确定删除该服务器？')) return;
        const acc = accounts[parseInt(this.dataset.index)];
        await fetch('/api/accounts?identifier=' + encodeURIComponent(acc.identifier), { method: 'DELETE' });
        await loadAllData();
      }));
      document.querySelectorAll('.move-btn').forEach(b => b.addEventListener('click', async function () {
        const idx = parseInt(this.dataset.index), dir = parseInt(this.dataset.dir), ni = idx + dir;
        if (ni < 0 || ni >= accounts.length) return;
        [accounts[idx], accounts[ni]] = [accounts[ni], accounts[idx]];
        await fetch('/api/accounts/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accounts }) });
        await loadAllData();
      }));
    }

    // ==================== 备份与还原 ====================
    document.getElementById('btnBackup').addEventListener('click', async function () {
      const btn = this, output = document.getElementById('logOutput'); btn.disabled = true; output.value = '正在创建备份...\\n';
      try {
        const d = await (await fetch('/api/accounts/backup', { method: 'POST' })).json();
        output.value = d.success ? '✅ 备份成功！存档标识: ' + d.key : '❌ 备份失败: ' + d.error;
      } catch (e) { output.value = '❌ 备份异常: ' + e.message; } finally { btn.disabled = false; }
    });

    document.getElementById('btnRestore').addEventListener('click', async function () {
      const listEl = document.getElementById('backupList'); listEl.innerHTML = '加载中...';
      document.getElementById('backupModal').classList.add('active');
      try {
        const d = await (await fetch('/api/accounts/backup')).json();
        listEl.innerHTML = '';
        if (!d.success || !d.backups.length) { listEl.innerHTML = '<p style="text-align:center;color:#94a3b8;font-size:12px;">暂无备份</p>'; return; }
        d.backups.reverse().forEach(k => {
          const item = document.createElement('div');
          item.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #f1f2f6;font-size:12px;';
          item.innerHTML = '<span>' + k + '</span><button class="btn-primary do-restore" data-key="' + k + '" style="padding:4px 10px;font-size:11px;">还原</button>';
          listEl.appendChild(item);
        });
        document.querySelectorAll('.do-restore').forEach(b => b.addEventListener('click', async function () {
          if (!confirm('确认还原为 ' + this.dataset.key + '？当前数据将被覆盖。')) return;
          document.getElementById('backupModal').classList.remove('active');
          const rd = await (await fetch('/api/accounts/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: this.dataset.key }) })).json();
          if (rd.success) { alert('✅ 还原成功！'); await loadAllData(); } else alert('❌ 还原失败');
        }));
      } catch (e) { listEl.innerHTML = '加载失败'; }
    });

    document.getElementById('btnCloseBackupModal').addEventListener('click', () => document.getElementById('backupModal').classList.remove('active'));
    document.getElementById('btnExport').addEventListener('click', () => window.location.href = '/api/accounts/export');
    document.getElementById('btnImport').addEventListener('click', () => document.getElementById('importFileInput').click());
    document.getElementById('importFileInput').addEventListener('change', async function (e) {
      const f = e.target.files[0]; if (!f) return;
      if (!confirm('确认导入 ' + f.name + ' 并覆盖/合并数据？')) { e.target.value = ''; return; }
      const output = document.getElementById('logOutput'); output.value = '正在导入...\\n';
      try {
        const rd = await (await fetch('/api/accounts/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await f.text() })).json();
        if (rd.success) { output.value = '✅ 导入成功！'; await loadAllData(); } else output.value = '❌ 导入失败: ' + rd.error;
      } catch (err) { output.value = '❌ 导入异常: ' + err.message; } finally { e.target.value = ''; }
    });

    loadAllData();
  </script>
</body></html>`;
}

// ==================== 部署记录页面 ====================
function getRecordsPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"><title>部署记录 - Cloudflare 部署工具</title><style>${GLOBAL_STYLE}
    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; align-items: center; }
    .toolbar input[type="text"] { flex: 1; min-width: 180px; }
    .toolbar select { width: auto; min-width: 120px; }
    .btn-sm { padding: 8px 12px; font-size: 12px; border-radius: 6px; }
    .btn-refresh { background: #3b82f6; color: #fff; }
    .btn-refresh:hover { background: #2563eb; }
    .btn-export-xlsx { background: #10b981; color: #fff; }
    .btn-export-xlsx:hover { background: #059669; }
    .btn-export-json { background: #f59e0b; color: #fff; }
    .btn-export-json:hover { background: #d97706; }
    .btn-clear { background: #ef4444; color: #fff; }
    .btn-clear:hover { background: #dc2626; }

    .summary-bar { font-size: 12px; color: #64748b; margin-bottom: 10px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }

    .record-item { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 10px; background: #fff; overflow: hidden; transition: 0.2s; }
    .record-item:hover { border-color: #cbd5e1; }
    .record-header { padding: 11px 14px; background: #fafbfc; cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 10px; user-select: none; }
    .record-header:hover { background: #f1f5f9; }
    .record-main-left { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; min-width: 0; }
    .badge { font-size: 11px; padding: 2px 7px; border-radius: 4px; font-weight: 600; }
    .badge-success { background: #ecfdf5; color: #059669; border: 1px solid #a7f3d0; }
    .badge-fail { background: #fef2f2; color: #dc2626; border: 1px solid #fecaca; }
    .badge-method { background: #eff6ff; color: #2563eb; border: 1px solid #bfdbfe; }
    .badge-source { background: #f8fafc; color: #475569; border: 1px solid #e2e8f0; }
    .badge-auto { background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; }
    .record-title { font-size: 13px; font-weight: 600; color: #1e293b; word-break: break-all; }
    .record-sub { font-size: 12px; color: #64748b; }
    .record-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; font-size: 12px; color: #64748b; }

    .record-body { display: none; padding: 12px 14px; border-top: 1px solid var(--border); background: #fff; font-size: 12px; }
    .record-body.active { display: block; }
    .detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; margin-bottom: 10px; background: #f8fafc; padding: 10px; border-radius: 6px; border: 1px solid #e2e8f0; }
    .detail-row { word-break: break-all; line-height: 1.5; color: #334155; }
    .detail-label { color: #64748b; font-weight: 500; }
    .record-logs { width: 100%; height: 210px; background: #1e293b; color: #4ade80; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 11.5px; padding: 10px; border-radius: 6px; border: none; resize: vertical; line-height: 1.45; }
    .empty-tip { text-align: center; color: #94a3b8; font-size: 13px; padding: 30px 0; }
  </style></head><body>
  <div class="container">
    <div class="card">
      ${renderPageHeader("📋 部署记录")}

      <div class="toolbar">
        <input type="text" id="searchInput" placeholder="搜索服务器、项目名称、KV、ENV 或域名...">
        <select id="statusFilter">
          <option value="all">全部状态</option>
          <option value="成功">仅成功</option>
          <option value="失败">仅失败</option>
        </select>
        <select id="methodFilter">
          <option value="all">全部方式</option>
          <option value="Worker">Worker</option>
          <option value="Pages">Pages</option>
        </select>
        <button id="btnRefresh" class="btn-refresh btn-sm">🔄 刷新</button>
        <button id="btnExportXlsx" class="btn-export-xlsx btn-sm">📊 导出 XLSX</button>
        <button id="btnExportJson" class="btn-export-json btn-sm">📄 导出 JSON</button>
        <button id="btnClear" class="btn-clear btn-sm">🗑️ 清空记录</button>
      </div>

      <div class="summary-bar">
        <span id="recordCountText">共 0 条记录</span>
        <span>注：最多保留最近 ${MAX_DEPLOY_RECORDS} 条部署记录</span>
      </div>

      <div id="recordsContainer"></div>

      ${renderNavAndFooter("records")}
    </div>
  </div>

  ${renderCommonModals()}

  <script>
    ${GLOBAL_SCRIPT}
    let allRecords = [];

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text == null ? '' : String(text);
      return div.innerHTML;
    }

    function xmlEscape(text) {
      return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
    }

    function formatKvSummary(r) {
      if (Array.isArray(r.kvItems) && r.kvItems.length > 0) {
        return r.kvItems.map(k => {
          const v = k.name || '';
          const rp = k.repo || '';
          const act = k.action ? ' (' + k.action + ')' : '';
          return (v && rp) ? (v + ' -> ' + rp + act) : (v || rp || '');
        }).filter(Boolean).join(' ; ');
      }
      if (r.kvVar || r.kvRepo) {
        return ((r.kvVar || '') + (r.kvRepo ? ' -> ' + r.kvRepo : '')).trim();
      }
      return '无';
    }

    function formatEnvSummary(r) {
      if (Array.isArray(r.envItems) && r.envItems.length > 0) {
        return r.envItems.map(e => (e.name || '') + '=' + (e.value ?? '')).filter(s => s !== '=').join(' ; ');
      }
      if (r.envVars || r.envValues) {
        const vars = String(r.envVars || '').split(',').map(s => s.trim()).filter(Boolean);
        const vals = String(r.envValues || '').split(',').map(s => s.trim());
        if (vars.length > 0) {
          return vars.map((k, idx) => k + '=' + (vals[idx] ?? '')).join(' ; ');
        }
      }
      return '无';
    }

    function getFilteredRecords() {
      const kw = document.getElementById('searchInput').value.trim().toLowerCase();
      const st = document.getElementById('statusFilter').value;
      const mt = document.getElementById('methodFilter').value;

      return allRecords.filter(r => {
        if (st !== 'all' && r.status !== st) return false;
        if (mt !== 'all' && r.method !== mt) return false;
        if (kw) {
          const kvStr = formatKvSummary(r).toLowerCase();
          const envStr = formatEnvSummary(r).toLowerCase();
          const hay = [
            r.time, r.server, r.method, r.projectName,
            kvStr, envStr,
            r.subdomain, r.customDomains, r.cfDomain, r.sourceUrl, r.triggerSource
          ].join(' ').toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });
    }

    function renderRecords() {
      const list = getFilteredRecords();
      const container = document.getElementById('recordsContainer');
      document.getElementById('recordCountText').textContent = '显示 ' + list.length + ' / 共 ' + allRecords.length + ' 条记录';

      if (list.length === 0) {
        container.innerHTML = '<div class="empty-tip">暂无符合条件的部署记录</div>';
        return;
      }

      container.innerHTML = list.map((r) => {
        const isOk = r.status === '成功';
        const isAuto = r.triggerSource === '自动部署';
        const kvDisplay = formatKvSummary(r);
        const envDisplay = formatEnvSummary(r);

        return '<div class="record-item">' +
          '<div class="record-header">' +
            '<div class="record-main-left">' +
              '<span class="badge ' + (isOk ? 'badge-success' : 'badge-fail') + '">' + escapeHtml(r.status) + '</span>' +
              '<span class="badge badge-method">' + escapeHtml(r.method) + '</span>' +
              '<span class="record-title">' + escapeHtml(r.projectName || '(未命名)') + '</span>' +
              '<span class="record-sub">@ ' + escapeHtml(r.server || '-') + '</span>' +
              (r.triggerSource ? '<span class="badge ' + (isAuto ? 'badge-auto' : 'badge-source') + '">' + escapeHtml(r.triggerSource) + '</span>' : '') +
            '</div>' +
            '<div class="record-right">' +
              '<span>' + escapeHtml(r.duration || '') + '</span>' +
              '<span>' + escapeHtml(r.time || '') + '</span>' +
              '<span class="r-arrow">▼</span>' +
            '</div>' +
          '</div>' +
          '<div class="record-body">' +
            '<div class="detail-grid">' +
              '<div class="detail-row"><span class="detail-label">部署时间：</span>' + escapeHtml(r.time || '-') + '</div>' +
              '<div class="detail-row"><span class="detail-label">耗时：</span>' + escapeHtml(r.duration || '-') + '</div>' +
              '<div class="detail-row"><span class="detail-label">触发方式：</span>' + escapeHtml(r.triggerSource || '-') + '</div>' +
              '<div class="detail-row"><span class="detail-label">服务器：</span>' + escapeHtml(r.server || '-') + '</div>' +
              '<div class="detail-row"><span class="detail-label">KV：</span>' + escapeHtml(kvDisplay) + '</div>' +
              '<div class="detail-row"><span class="detail-label">ENV：</span>' + escapeHtml(envDisplay) + '</div>' +
              '<div class="detail-row"><span class="detail-label">子域名：</span>' + escapeHtml(r.subdomain || '无') + '</div>' +
              '<div class="detail-row"><span class="detail-label">自定义域名：</span>' + escapeHtml(r.customDomains || '无') + '</div>' +
              '<div class="detail-row"><span class="detail-label">CF域名：</span>' + escapeHtml(r.cfDomain || '无') + '</div>' +
              '<div class="detail-row" style="grid-column: 1 / -1;"><span class="detail-label">源码地址：</span>' + escapeHtml(r.sourceUrl || '-') + '</div>' +
            '</div>' +
            '<textarea class="record-logs" readonly>' + escapeHtml((r.logs || []).join('\\n')) + '</textarea>' +
          '</div>' +
        '</div>';
      }).join('');

      document.querySelectorAll('.record-header').forEach(h => {
        h.addEventListener('click', function () {
          const body = this.nextElementSibling;
          body.classList.toggle('active');
          this.querySelector('.r-arrow').textContent = body.classList.contains('active') ? '▲' : '▼';
        });
      });
    }

    async function loadRecords() {
      const container = document.getElementById('recordsContainer');
      container.innerHTML = '<div class="empty-tip">正在加载部署记录...</div>';
      try {
        const res = await fetch('/api/records');
        const data = await res.json();
        if (data.success) {
          allRecords = Array.isArray(data.records) ? data.records : [];
          renderRecords();
        } else {
          container.innerHTML = '<div class="empty-tip">加载失败</div>';
        }
      } catch (e) {
        container.innerHTML = '<div class="empty-tip">加载异常: ' + escapeHtml(e.message) + '</div>';
      }
    }

    function downloadFile(content, filename, mimeType) {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function getBeijingDateStamp() {
      const d = new Date(Date.now() + 8 * 3600000);
      const pad = n => String(n).padStart(2, '0');
      return '' + d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + '_' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds());
    }

    document.getElementById('btnExportJson').addEventListener('click', function () {
      const list = getFilteredRecords();
      if (list.length === 0) return alert('当前没有可导出的部署记录');
      downloadFile(JSON.stringify(list, null, 2), 'deploy_records_' + getBeijingDateStamp() + '.json', 'application/json;charset=utf-8');
    });

    document.getElementById('btnExportXlsx').addEventListener('click', function () {
      const list = getFilteredRecords();
      if (list.length === 0) return alert('当前没有可导出的部署记录');

      const headers = ['部署时间', '状态', '方式', '项目名称', '服务器', 'KV', 'ENV', '子域名', '自定义域名', 'CF域名', '源码地址', '触发方式', '耗时', '日志'];
      const rowsXml = list.map(r => {
        const cells = [
          r.time || '',
          r.status || '',
          r.method || '',
          r.projectName || '',
          r.server || '',
          formatKvSummary(r),
          formatEnvSummary(r),
          r.subdomain || '',
          r.customDomains || '',
          r.cfDomain || '',
          r.sourceUrl || '',
          r.triggerSource || '',
          r.duration || '',
          (r.logs || []).join('\\n')
        ];
        return '<Row>' + cells.map(c => '<Cell><Data ss:Type="String">' + xmlEscape(c) + '</Data></Cell>').join('') + '</Row>';
      }).join('');

      const headerRowXml = '<Row>' + headers.map(h => '<Cell><Data ss:Type="String">' + xmlEscape(h) + '</Data></Cell>').join('') + '</Row>';
      const workbookXml =
        '<?xml version="1.0" encoding="UTF-8"?>\\n' +
        '<?mso-application progid="Excel.Sheet"?>\\n' +
        '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" ' +
        'xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\\n' +
        '<Worksheet ss:Name="部署记录">\\n' +
        '<Table>\\n' +
        headerRowXml + '\\n' +
        rowsXml + '\\n' +
        '</Table>\\n' +
        '</Worksheet>\\n' +
        '</Workbook>';

      downloadFile(workbookXml, 'deploy_records_' + getBeijingDateStamp() + '.xlsx', 'application/vnd.ms-excel;charset=utf-8');
    });

    document.getElementById('searchInput').addEventListener('input', renderRecords);
    document.getElementById('statusFilter').addEventListener('change', renderRecords);
    document.getElementById('methodFilter').addEventListener('change', renderRecords);
    document.getElementById('btnRefresh').addEventListener('click', loadRecords);

    document.getElementById('btnClear').addEventListener('click', async function () {
      if (!confirm('确定清空所有部署记录？此操作不可恢复。')) return;
      const res = await fetch('/api/records', { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        allRecords = [];
        renderRecords();
      } else {
        alert('清空失败');
      }
    });

    loadRecords();
  </script>
</body></html>`;
}
